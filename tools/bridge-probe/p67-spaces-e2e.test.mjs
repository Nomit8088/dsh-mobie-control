/**
 * P6 × P7 cross-product isolation run (E08 / E09 / E10, M2 evidence).
 *
 * REAL Gateway (`startPlatform`, temp SQLite, loopback) ↔ REAL Bot node (`createBotRuntimeServer` + `BotPlatformSync`,
 * `spaces.enabled`, `spaces.knowledge`, `BotKnowledgeService` with an in-memory Notion upstream and a local bare Git
 * repository) ↔ REAL App (`PlatformAccountClient` → Gateway, `BotStore` → `/bot/v1`). Raw protocol clients use
 * Gateway-issued leases with `BotAppHandshakeClient` where a step needs explicit caps or frames.
 *
 *   node --test tools/bridge-probe/p67-spaces-e2e.test.mjs
 *
 * The last line on stdout is one JSON summary with the counts of every step.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import {
  BOT_CAP_CORE, BOT_CAP_KNOWLEDGE, BOT_CAP_MEMORY, BOT_CAP_PERSONAL_SETTINGS, BOT_CAP_SPACES, BOT_CAP_THREADS, b64urlEncode,
} from "../../packages/mobile-protocol/lib/index.js";
import { redactTransferText } from "../../packages/bot-runtime/lib/index.js";
import { getKnowledgeGitRoot } from "../../packages/bot-runtime/lib/knowledge-git.js";
import {
  draftFromGrant, knowledgeResource, newSpacePolicyDraft, withResource,
} from "../../apps/mobile/src/store/bot-space-policy.ts";
import {
  MARK, NOTION_LIB, OBS_LIB, createSpacesStack, fixtureGit, hitText, sqliteBytesContain, sqliteRowsContaining, toolResults, visible, visibleContent, waitFor,
} from "./p67-spaces-stack.mjs";

const SPACE_CAPS = [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_MEMORY, BOT_CAP_PERSONAL_SETTINGS, BOT_CAP_SPACES, BOT_CAP_KNOWLEDGE];
const LEGACY_CAPS = [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_MEMORY, BOT_CAP_PERSONAL_SETTINGS];
const ALL_MARKS = [MARK.chatP, MARK.chatD, MARK.memP, MARK.memD, MARK.notion, MARK.obsidian];
const REPLY_MARK = "ZQP67REPLYINFLIGHT";
const LATE_MARK = "ZQP67LATE";
const DEV_FIRST = `发布排查 ${MARK.chatD} 内部地址 10.2.3.4 见 https://ops.example.com/runbook`;

const includesAll = (text, markers) => markers.every(marker => text.includes(marker));
const includesNone = (text, markers) => markers.filter(marker => text.includes(marker));
const within = (promise, ms, label) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out: ${label}`)), ms); })])
    .finally(() => clearTimeout(timer));
};
/**
 * Spy (no control): every re-dial of an open App connection passes through `reconnecting`. Records who asked for it
 * only by order, so an extra background dial after the policy is already in effect shows up as a count mismatch.
 */
const storeRedials = store => {
  const log = [];
  let last = store.getSnapshot().active?.connectionState;
  store.subscribe(() => {
    const state = store.getSnapshot().active?.connectionState;
    if (state === "reconnecting" && last !== "reconnecting") log.push(state);
    last = state;
  });
  return log;
};
const deferred = () => {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
};

test("P67 cross-space isolation: Gateway policy → node routing → App store; revoke, legacy, device switch, transfer, E09, E10", { timeout: 180_000 }, async t => {
  const started = Date.now();
  const s = await createSpacesStack();
  t.after(async () => {
    const closing = Date.now();
    await s.close();
    console.log(JSON.stringify({ demo: "p67-spaces-e2e", teardownMs: Date.now() - closing }));
  });
  const summary = { demo: "p67-spaces-e2e", steps: {} };
  const step = (name, value) => { summary.steps[name] = { ...(summary.steps[name] ?? {}), ...value }; };
  const { model, notion } = s;
  const aliceId = s.accounts.alice;
  let A, B, botId, pId, dId, personal, dev, turnD, revokedView, redials, policyFlow, policyFlowDials;

  /** One turn through the App store on its current topic; waits for the node's terminal. */
  async function storeTurn(device, text, { plan = [], reply = "好的。" } = {}) {
    model.plan = plan;
    model.reply = reply;
    const start = model.calls.length;
    const res = await device.store.sendMessage(text);
    if (!res.ok) return { res, calls: [] };
    await waitFor(() => {
      const active = device.store.getSnapshot().active;
      return active && active.completedTurnId === res.turnId && !active.inFlightRequest && !active.streaming;
    }, `store turn ${res.turnId}`, 30_000);
    return { res, turnId: res.turnId, calls: model.calls.slice(start) };
  }
  let rawSeq = 0;
  async function rawTurn(client, args, { plan = [] } = {}) {
    model.plan = plan;
    model.reply = "好的。";
    const start = model.calls.length;
    const res = await client.rpc("bot/turn/send", { requestId: `req_p67_${++rawSeq}`, ...args });
    if (!res.ok || res.value.status !== "started") return { res, calls: [] };
    const terminal = await client.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === res.value.turnId, 30_000);
    return { res, terminal, calls: model.calls.slice(start) };
  }
  const conn = device => device.store["connection"];
  async function connRpc(device, method, args) {
    try {
      return { ok: true, value: await conn(device).rpc(method, args) };
    } catch (error) {
      return { ok: false, code: error.code, message: error.message };
    }
  }
  const nodeSpaces = () => s.accountPolicy(aliceId)?.spaces;

  await t.test("1. owner creates personal (Notion) and dev (Obsidian) spaces via App → Gateway; signed policy reaches the node", async () => {
    assert.equal(s.nodeCaps.spaces, true, "node reported spaces before any space was configured");
    A = await s.device("a", "alice");
    const created = await A.account.mutatePersonalBot(A.registrationId, { operationId: `op_${b64urlEncode(randomBytes(16))}`, type: "create", displayName: "P67 助手", avatar: "star:teal" });
    assert.equal(created.ok, true, JSON.stringify(created));
    botId = created.value.botId;
    await waitFor(async () => (await A.account.listPersonalBots(A.registrationId)).value?.bots.some(b => b.botId === botId && b.state === "ready"), "personal Bot ready");
    const before = nodeSpaces();
    assert.equal(before, undefined, "no spaces section before the owner configured one");

    // A connection opened before any space exists negotiates no spaces.
    await A.store.openBot(s.nodeId, botId);
    await waitFor(() => A.store.getSnapshot().active?.connectionState === "connected", "App connected before spaces");
    redials = storeRedials(A.store);
    const preContext = A.store.getSnapshot().active.context.spaces;

    await A.store.spacePolicies.open({ nodeId: s.nodeId, botId });
    assert.equal(A.store.spacePolicies.getSnapshot().status, "ready");
    pId = await A.store.spacePolicies.newSpaceId();
    dId = await A.store.spacePolicies.newSpaceId();
    const savedP = await A.store.spacePolicies.save(withResource(newSpacePolicyDraft("personal", pId), knowledgeResource(NOTION_LIB, "notion", ["read", "write", "manage"])));
    assert.equal(savedP.ok, true, savedP.message);
    const savedD = await A.store.spacePolicies.save({ ...withResource(newSpacePolicyDraft("technical", dId), knowledgeResource(OBS_LIB, "obsidian", ["read", "sync"])), egress: true });
    assert.equal(savedD.ok, true, savedD.message);
    // The save starts the App's own backoff re-dial; it keeps running while the following steps use the connection.
    policyFlow = A.store.pendingSpacesReconnect();
    policyFlowDials = redials.length;
    const gw = A.store.spacePolicies.getSnapshot();
    assert.deepEqual(gw.items.map(item => item.spaceId).sort(), [pId, dId].sort());
    const signed = await waitFor(() => nodeSpaces()?.items.length === 2 ? nodeSpaces() : null, "signed spaces on node");
    const derived = s.runtime.spaces.policy(aliceId, botId);
    // The open connection keeps its handshake context until the App reconnects.
    const keptContext = A.store.getSnapshot().active.context.spaces;
    await A.store.reconnectActive();
    await waitFor(() => A.store.getSnapshot().active?.connectionState === "connected" && A.store.getSnapshot().active.context.spaces === true, "reconnect negotiates spaces");
    assert.deepEqual(derived.bindings.map(b => [b.spaceId, b.libraryId, b.provider, [...b.actions]]).sort(), [
      [pId, NOTION_LIB, "notion", ["read", "write", "manage"]], [dId, OBS_LIB, "obsidian", ["read", "sync"]],
    ].sort());
    // Gateway never ships note titles, tokens or repository addresses in the signed section.
    assert.equal(/kb-p67|notion\.com|secret_/.test(JSON.stringify(signed)), false);
    step("1-policy", {
      nodeReportedSpaces: true, spacesBeforeConfig: before === undefined ? 0 : before.items.length,
      gatewayPolicyRevision: gw.policyRevision, nodeSpacesRevision: signed.revision,
      spaceRevisions: Object.fromEntries(signed.items.map(item => [item.kind, item.revision])), bindings: derived.bindings.length,
      contextSpaces: { beforePolicy: preContext ?? null, openConnectionAfterPolicy: keptContext ?? null, afterReconnect: true },
    });
  });

  await t.test("2. App binds two empty topics via spaceTarget; Notion over loopback OAuth with a root; dev library synced manually", async () => {
    const ctx = A.store.getSnapshot().active.context;
    assert.equal(ctx.spaces, true);
    assert.equal(ctx.knowledge, true);

    personal = (await A.store.createThread("个人")).threadId;
    await waitFor(() => A.store.spaces.getSnapshot().loaded && A.store.spaces.getSnapshot().items.length === 2, "space list on personal topic");
    assert.equal(A.store.spaces.choose(pId).value.mode, "bind");
    const p = await storeTurn(A, `今天的个人计划 ${MARK.chatP}`);
    assert.equal(p.res.ok, true, JSON.stringify(p.res));
    dev = (await A.store.createThread("研发")).threadId;
    await waitFor(() => A.store.spaces.getSnapshot().loaded && A.store.spaces.getSnapshot().threadId === dev, "space list on dev topic");
    assert.equal(A.store.spaces.choose(dId).value.mode, "bind");
    turnD = await storeTurn(A, DEV_FIRST);
    assert.equal(turnD.res.ok, true, JSON.stringify(turnD.res));
    const routes = A.store.spaces.getSnapshot().threadRoutes;
    assert.equal(routes[personal]?.spaceId, pId);
    assert.equal(routes[dev]?.spaceId, dId);
    assert.equal(s.runtime.ledger.spaces.threadScope(botId, aliceId, personal).spaceId, pId);
    assert.equal(s.runtime.ledger.spaces.threadScope(botId, aliceId, dev).spaceId, dId);

    // E10: Notion not connected yet → reads and template previews refused, nothing written.
    const listed = await A.store.knowledge.list(pId);
    assert.equal(listed.ok, true, JSON.stringify(listed));
    assert.equal(listed.value[0].state, "unconnected");
    // Raw frames on the App connection: the node answers `scope/denied` here (see report), which the App store would
    // treat as a scope revocation and wipe every space cache, so this probe bypasses the store.
    const unconnected = await connRpc(A, "bot/knowledge/query", { threadId: dev, spaceId: pId, libraryId: NOTION_LIB, query: "Plan" });
    assert.equal(unconnected.code, "permission/denied", JSON.stringify(unconnected));
    const tplUnconnected = await connRpc(A, "bot/knowledge/template/preview", { threadId: dev, spaceId: pId, libraryId: NOTION_LIB, parentId: "root-a", template: "inbox" });
    assert.equal(tplUnconnected.code, "permission/denied", JSON.stringify(tplUnconnected));
    assert.equal(notion.calls.create.length, 0);
    step("10-E10", { unconnectedQuery: `${unconnected.code}:${unconnected.message}`, unconnectedTemplate: `${tplUnconnected.code}:${tplUnconnected.message}`,
      createsWhileUnconnected: notion.calls.create.length });

    // Real loopback HTTP OAuth callback on the node listener.
    const connected = await A.store.knowledge.connect(pId, NOTION_LIB);
    assert.equal(connected.ok, true, JSON.stringify(connected));
    // The browser opens the node start link (loopback), receives the flow cookie and is sent to the consent page.
    const startLink = new URL(connected.value.authUrl);
    assert.equal(startLink.pathname, "/oauth/notion/start");
    const started = await fetch(`${s.nodeOrigin}${startLink.pathname}${startLink.search}`, { redirect: "manual" });
    await started.text();
    assert.equal(started.status, 302);
    const consent = new URL(started.headers.get("location"));
    const cookie = started.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie, "start route sets the flow cookie");
    const state = consent.searchParams.get("state");
    const code = notion.issueCode("code-p67-oauth-1", consent.searchParams.get("code_challenge"));
    const callbackUrl = `${s.nodeOrigin}/oauth/notion/callback?state=${encodeURIComponent(state)}&code=${encodeURIComponent(code)}`;
    const callback = await fetch(callbackUrl, { headers: { cookie } });
    const html = await callback.text();
    assert.equal(callback.status, 200, html);
    assert.equal(html.includes(state) || html.includes(code) || html.includes("secret_synthetic"), false);
    const replay = await fetch(`${s.nodeOrigin}/oauth/notion/callback?state=${encodeURIComponent(state)}&code=${encodeURIComponent(notion.issueCode("code-p67-replay"))}`, { headers: { cookie } });
    await replay.text();
    assert.equal(replay.status, 400);
    await A.store.knowledge.onForeground();
    assert.equal(A.store.knowledge.library(pId, NOTION_LIB).state, "awaiting_roots");
    const roots = await A.store.knowledge.loadRoots(pId, NOTION_LIB);
    assert.equal(roots.ok, true, JSON.stringify(roots));
    assert.deepEqual(roots.value.items.map(r => r.rootId).sort(), ["root-a", "root-b", "side"]);
    const selected = await A.store.knowledge.selectRoots(pId, NOTION_LIB, ["root-a"]);
    assert.equal(selected.ok, true, JSON.stringify(selected));
    assert.equal(selected.value.state, "ready");

    assert.equal((await A.store.knowledge.list(dId)).ok, true);
    const synced = await A.store.knowledge.sync(dId, OBS_LIB);
    assert.equal(synced.ok, true, JSON.stringify(synced));
    assert.equal(synced.value.status, "updated");
    step("2-bind", {
      personalRoute: routes[personal].spaceId === pId, devRoute: routes[dev].spaceId === dId,
      oauthStartStatus: started.status, consentHost: consent.host, oauthCallbackStatus: callback.status, oauthReplayStatus: replay.status, notionExchanges: notion.calls.exchange,
      rootsOffered: roots.value.items.length, notionState: selected.value.state, obsidianSync: synced.value.status,
    });
  });

  await t.test("3. planted markers: each topic's model request and tools hit only its own space; owner RPCs zero-hit across", async () => {
    const view = spaceId => ({ accountId: aliceId, botId, spaceId, includeGlobal: true });
    s.runtime.ledger.spaceMemory.saveSpace(view(pId), { content: `个人偏好 ${MARK.memP}`, category: "preference", pinned: true, actor: "user" });
    s.runtime.ledger.spaceMemory.saveSpace(view(dId), { content: `研发偏好 ${MARK.memD}`, category: "preference", pinned: true, actor: "user" });

    // Dev topic (current): knowledge, history (whole space, not just this topic), memory and a Notion read attempt.
    const d = await storeTurn(A, "查发布手册", { plan: [
      ["bot_knowledge_search", { query: MARK.obsidian }],
      ["bot_history_search", { query: MARK.chatP, currentThreadOnly: false }],
      ["bot_history_search", { query: MARK.chatD, currentThreadOnly: false }],
      ["bot_memory_search", { query: MARK.memP }],
      ["bot_memory_search", { query: MARK.memD }],
      ["bot_knowledge_read", { ref: `${NOTION_LIB}/note-p67` }],
    ] });
    assert.equal(d.res.ok, true, JSON.stringify(d.res));
    const dFirst = visible([d.calls[0]]);
    const dOut = toolResults(d.calls);
    const dAll = visibleContent(d.calls);
    const dOutRaw = () => Object.values(dOut).map(r => hitText(r).slice(0, 400));
    assert.ok(d.calls[0].tools.includes("bot_knowledge_search"), d.calls[0].tools.join(","));
    assert.ok(dFirst.includes(MARK.chatD), "dev request carries its own topic history");
    assert.deepEqual(includesNone(dAll, [MARK.chatP, MARK.memP, MARK.notion]), [], `dev request leaked personal markers: ${JSON.stringify(dOutRaw())}`);
    assert.ok(hitText(dOut[0]).includes(MARK.obsidian), JSON.stringify(dOut[0]));
    assert.equal(hitText(dOut[1]).includes(MARK.chatP), false);
    assert.ok(hitText(dOut[2]).includes(MARK.chatD), JSON.stringify(dOut[2]));
    assert.equal(hitText(dOut[3]).includes(MARK.memP), false);
    assert.ok(hitText(dOut[4]).includes(MARK.memD), JSON.stringify(dOut[4]));
    assert.equal(hitText(dOut[5]).includes(MARK.notion), false);

    assert.equal(await A.store.selectThread(personal), true);
    const p = await storeTurn(A, "今天怎么安排", { plan: [
      ["bot_knowledge_read", { ref: `${NOTION_LIB}/note-p67` }],
      ["bot_knowledge_search", { query: MARK.obsidian }],
      ["bot_history_search", { query: MARK.chatD, currentThreadOnly: false }],
      ["bot_history_search", { query: MARK.chatP, currentThreadOnly: false }],
      ["bot_memory_search", { query: MARK.memD }],
      ["bot_memory_search", { query: MARK.memP }],
    ] });
    assert.equal(p.res.ok, true, JSON.stringify(p.res));
    const pFirst = visible([p.calls[0]]);
    const pOut = toolResults(p.calls);
    const pAll = visibleContent(p.calls);
    assert.ok(pFirst.includes(MARK.chatP));
    assert.deepEqual(includesNone(pAll, [MARK.chatD, MARK.memD, MARK.obsidian]), [], "personal request leaked dev markers");
    assert.ok(hitText(pOut[0]).includes(MARK.notion), JSON.stringify(pOut[0]));
    assert.equal(hitText(pOut[1]).includes(MARK.obsidian), false);
    assert.equal(hitText(pOut[2]).includes(MARK.chatD), false);
    assert.ok(hitText(pOut[3]).includes(MARK.chatP));
    assert.equal(hitText(pOut[4]).includes(MARK.memD), false);
    assert.ok(hitText(pOut[5]).includes(MARK.memP));

    // Owner RPCs through the App store.
    const qNotion = await A.store.knowledge.query(pId, NOTION_LIB, { ref: "note-p67" });
    const qObs = await A.store.knowledge.query(dId, OBS_LIB, { query: MARK.obsidian });
    const qObsCross = await A.store.knowledge.query(dId, OBS_LIB, { query: MARK.notion });
    const qNotionCross = await A.store.knowledge.query(pId, NOTION_LIB, { query: MARK.obsidian });
    // Each owner query must succeed before its hits are judged: a cancel or error is never an empty result.
    for (const q of [qNotion, qObs, qObsCross, qNotionCross]) assert.equal(q.ok, true, JSON.stringify(q));
    assert.ok(hitText(qNotion.value).includes(MARK.notion), JSON.stringify(qNotion));
    assert.ok(hitText(qObs.value).includes(MARK.obsidian), JSON.stringify(qObs));
    assert.equal(qObsCross.value.items.length, 0);
    assert.equal(qNotionCross.value.items.length, 0);
    const memP = await A.store.spaces.loadMemory("space", pId);
    const memD = await A.store.spaces.loadMemory("space", dId);
    assert.ok(memP.ok && memD.ok, JSON.stringify({ memP, memD }));
    const memPText = JSON.stringify(memP.value.items);
    const memDText = JSON.stringify(memD.value.items);
    assert.ok(memPText.includes(MARK.memP) && !memPText.includes(MARK.memD));
    assert.ok(memDText.includes(MARK.memD) && !memDText.includes(MARK.memP));
    const hP = await connRpc(A, "bot/history", { threadId: personal });
    const hD = await connRpc(A, "bot/history", { threadId: dev });
    assert.ok(hP.ok && hD.ok, JSON.stringify({ hP, hD }));
    const hPText = JSON.stringify(hP.value.items);
    const hDText = JSON.stringify(hD.value.items);
    assert.ok(hPText.includes(MARK.chatP) && !hPText.includes(MARK.chatD));
    assert.ok(hDText.includes(MARK.chatD) && !hDText.includes(MARK.chatP));
    // A library of the other space through a granted spaceId is refused (no widening).
    const crossLib = await connRpc(A, "bot/knowledge/query", { threadId: personal, spaceId: dId, libraryId: NOTION_LIB, query: "Plan" });
    assert.equal(crossLib.code, "permission/denied");

    const count = (out, marker) => Object.values(out).filter(r => hitText(r).includes(marker)).length;
    step("3-isolation", {
      dev: { ownHits: { obsidian: count(dOut, MARK.obsidian), chatD: count(dOut, MARK.chatD), memD: count(dOut, MARK.memD) },
        crossHits: { chatP: count(dOut, MARK.chatP), memP: count(dOut, MARK.memP), notion: count(dOut, MARK.notion) },
        promptLeaks: includesNone(dAll, [MARK.chatP, MARK.memP, MARK.notion]).length, pinnedMemoryInPrompt: dFirst.includes(MARK.memD) },
      personal: { ownHits: { notion: count(pOut, MARK.notion), chatP: count(pOut, MARK.chatP), memP: count(pOut, MARK.memP) },
        crossHits: { chatD: count(pOut, MARK.chatD), memD: count(pOut, MARK.memD), obsidian: count(pOut, MARK.obsidian) },
        promptLeaks: includesNone(pAll, [MARK.chatD, MARK.memD, MARK.obsidian]).length, pinnedMemoryInPrompt: pFirst.includes(MARK.memP) },
      ownerRpc: { knowledgeCrossItems: qObsCross.value.items.length + qNotionCross.value.items.length,
        memoryCrossHits: Number(memPText.includes(MARK.memD)) + Number(memDText.includes(MARK.memP)),
        historyCrossHits: Number(hPText.includes(MARK.chatD)) + Number(hDText.includes(MARK.chatP)), crossLibrary: crossLib.code },
    });
  });

  await t.test("4a. forged spaceTarget / spaceId to unauthorized spaces are refused", async () => {
    assert.equal(A.store.spaces.choose("sp_forged_p67").ok, false, "App refuses an unknown space locally");
    const empty = (await A.store.createThread("伪造")).threadId;
    const forgedBind = await connRpc(A, "bot/turn/send", { requestId: "req_p67_forged_1", threadId: empty, text: "hi", spaceTarget: "sp_forged_p67" });
    const forgedTemp = await connRpc(A, "bot/turn/send", { requestId: "req_p67_forged_2", threadId: personal, text: "hi", spaceTarget: "sp_forged_p67" });
    const forgedMemory = await connRpc(A, "bot/space/memory/list", { threadId: empty, level: "space", spaceId: "sp_forged_p67" });
    const forgedKnowledge = await connRpc(A, "bot/knowledge/list", { threadId: empty, spaceId: "sp_forged_p67" });
    const foreignThread = await connRpc(A, "bot/space/list", { threadId: "thread_not_mine_p67" });
    for (const r of [forgedBind, forgedTemp, forgedMemory, forgedKnowledge]) assert.equal(r.code, "permission/denied", JSON.stringify(r));
    assert.equal(foreignThread.ok, false);
    assert.equal(s.runtime.ledger.spaces.threadScope(botId, aliceId, empty), null);
    step("4a-forged", { bind: forgedBind.code, temporary: forgedTemp.code, memoryList: forgedMemory.code, knowledgeList: forgedKnowledge.code,
      foreignThread: foreignThread.code, emptyTopicBound: false });
  });

  await t.test("7. transfer: redacted preview, target root change invalidates, re-preview writes exactly once, cancel writes nothing", async () => {
    assert.equal(await A.store.selectThread(dev), true);
    await waitFor(() => A.store.spaces.getSnapshot().threadId === dev && A.store.spaces.getSnapshot().loaded, "dev space list");
    const request = root => ({ sourceRefs: [{ messageId: `user:${turnD.turnId}` }], toSpaceId: pId, targetRef: { libraryId: NOTION_LIB, rootRef: root }, title: "排查方法" });
    const first = await A.store.spaces.prepareTransfer(request("root-a"));
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(first.value.preview.text, redactTransferText(DEV_FIRST));
    assert.equal(/10\.2\.3\.4|ops\.example\.com/.test(first.value.preview.text), false);

    await A.store.knowledge.list(pId);
    const moved = await A.store.knowledge.selectRoots(pId, NOTION_LIB, ["root-b"]);
    assert.equal(moved.ok, true, JSON.stringify(moved));
    const stale = await A.store.spaces.confirmTransfer(first.value.transferId, "approve", { confirmed: true });
    const staleOutcome = stale.ok ? stale.value.state : stale.code;
    assert.ok(["invalidated", "permission/denied"].includes(staleOutcome), JSON.stringify(stale));
    assert.equal(notion.calls.create.length, 0);

    if (!A.store.spaces.getSnapshot().items.length) await A.store.spaces.list();
    const second = await A.store.spaces.prepareTransfer(request("root-b"));
    assert.equal(second.ok, true, JSON.stringify(second));
    const written = await A.store.spaces.confirmTransfer(second.value.transferId, "approve", { confirmed: true });
    assert.equal(written.ok, true, JSON.stringify(written));
    assert.equal(written.value.state, "written");
    assert.equal(notion.calls.create.length, 1);
    assert.deepEqual(notion.calls.create[0], { parentId: "root-b", title: second.value.preview.title, text: second.value.preview.text });
    const [row] = s.ledgerRows("SELECT state, target_page_id, library_id, root_ref FROM space_transfers WHERE transfer_id = ?", second.value.transferId);
    assert.equal(row.state, "written");
    const page = notion.items.get(row.target_page_id);
    assert.equal(page?.parentId, "root-b", "receipt page exists under the bound root in the upstream");
    const replay = await connRpc(A, "bot/space/transfer/confirm", { threadId: dev, transferId: second.value.transferId, digest: second.value.digest, decision: "approve" });
    assert.equal(replay.ok, false);
    assert.equal(notion.calls.create.length, 1);

    const third = await A.store.spaces.prepareTransfer(request("root-b"));
    assert.equal(third.ok, true, JSON.stringify(third));
    const cancelled = await A.store.spaces.confirmTransfer(third.value.transferId, "cancel");
    assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
    assert.equal(cancelled.value.state, "cancelled");
    assert.equal(notion.calls.create.length, 1);
    step("7-transfer", {
      redacted: first.value.preview.text !== DEV_FIRST, staleConfirm: staleOutcome, writes: notion.calls.create.length,
      receiptPageId: row.target_page_id, receiptParent: page.parentId, replay: replay.code, cancel: cancelled.value.state,
      writesAfterCancel: notion.calls.create.length,
    });
  });

  await t.test("10. E10 Notion: outside-root page, moved page and template cancel never write or widen", async () => {
    const before = notion.calls.create.length;
    const outsideOld = await A.store.knowledge.query(pId, NOTION_LIB, { ref: "note-p67" });
    const hidden = await A.store.knowledge.query(pId, NOTION_LIB, { ref: "hidden" });
    const side = await A.store.knowledge.query(pId, NOTION_LIB, { ref: "side" });
    for (const r of [outsideOld, hidden, side]) assert.equal(r.code, "knowledge/denied", JSON.stringify(r));
    notion.add("moved-p67", "root-b", "page", "Moved");
    notion.add("moved-p67-1", "moved-p67", "text", `${MARK.moved} 将被移走`);
    const inTree = await A.store.knowledge.query(pId, NOTION_LIB, { ref: "moved-p67" });
    assert.ok(hitText(inTree.value).includes(MARK.moved));
    notion.items.get("moved-p67").parentId = "hidden";
    const afterMove = await A.store.knowledge.query(pId, NOTION_LIB, { ref: "moved-p67" });
    const tplMoved = await A.store.knowledge.previewTemplate(pId, NOTION_LIB, "moved-p67", "inbox");
    assert.equal(afterMove.code, "knowledge/denied");
    assert.equal(tplMoved.ok, false);
    const tpl = await A.store.knowledge.previewTemplate(pId, NOTION_LIB, "root-b", "inbox");
    assert.equal(tpl.ok, true, JSON.stringify(tpl));
    const tplCancel = await A.store.knowledge.confirmTemplate(tpl.value.previewId, "cancel");
    assert.equal(tplCancel.ok, true, JSON.stringify(tplCancel));
    assert.equal(tplCancel.value.state, "cancelled");
    assert.equal(notion.calls.create.length, before);
    step("10-E10", { outsideRoot: [outsideOld.code, hidden.code, side.code], movedBefore: "hit", movedAfter: afterMove.code,
      movedTemplate: tplMoved.code, templateCancel: tplCancel.value.state, createsDuringE10: notion.calls.create.length - before });
  });

  await t.test("4b. owner revokes the dev space via Gateway: in-flight turn and sync are refused and write nothing; App caches cleared", async () => {
    // The step-1 backoff re-dial found the policy already in effect after the manual reconnect: no second dial.
    const policyOutcome = await within(policyFlow, 30_000, "step-1 space re-dial settles");
    assert.equal(policyOutcome, "skipped");
    assert.equal(redials.length - policyFlowDials, 1, "only the manual reconnect re-dialed after the step-1 saves");
    step("R3-redial", { afterSaves: policyOutcome, dialsAfterSaves: redials.length - policyFlowDials });
    const { client: R } = await s.rawClient(A, botId, SPACE_CAPS);
    // In-flight turn on the dev topic, held inside the model call.
    const entered = deferred();
    const release = deferred();
    model.entered = entered.resolve;
    model.gate = release.promise;
    model.plan = [];
    model.reply = REPLY_MARK;
    const sent = await R.rpc("bot/turn/send", { requestId: "req_p67_inflight", threadId: dev, text: `长回合 ${MARK.inflight}` });
    assert.equal(sent.ok, true, JSON.stringify(sent));
    await within(entered.promise, 10_000, "model gate entered");
    // In-flight manual sync, held at `git fetch`.
    const gitEntered = deferred();
    const gitRelease = deferred();
    s.gitGate.command = "fetch";
    s.gitGate.entered = gitEntered.resolve;
    s.gitGate.wait = gitRelease.promise;
    await A.store.knowledge.list(dId);
    const syncing = A.store.knowledge.sync(dId, OBS_LIB);
    const syncHeld = await within(gitEntered.promise.then(() => true), 10_000, "git fetch gate").catch(() => false);
    assert.equal(syncHeld, true, "the manual sync is in flight at git fetch when the revocation lands");

    await A.store.spacePolicies.refresh();
    const grant = A.store.spacePolicies.getSnapshot().items.find(item => item.spaceId === dId);
    const revoked = await A.store.spacePolicies.save({ ...draftFromGrant(grant), enabled: false });
    assert.equal(revoked.ok, true, revoked.message);
    const revokeFlow = A.store.pendingSpacesReconnect();
    const revokeFlowDials = redials.length;
    const signed = await waitFor(() => {
      const item = nodeSpaces()?.items.find(entry => entry.spaceId === dId);
      return !item || item.enabled === false ? nodeSpaces() : null;
    }, "revocation signed to node");
    model.gate = null;
    release.resolve();
    s.gitGate.wait = null;
    gitRelease.resolve();
    const terminal = await R.waitForFrame(f => f.t === "bot/turn/terminal" && f.turnId === sent.value.turnId, 30_000);
    assert.equal(terminal.status, "failed", JSON.stringify(terminal));
    assert.equal(terminal.error?.code, "permission/denied");
    revokedView = { terminalText: terminal.text ?? null, modelAbortedAtRelease: model.gateReleases.at(-1) };
    const syncResult = await syncing;
    assert.equal(syncResult.ok, false, JSON.stringify(syncResult));
    // Refused by the node's revocation, not cancelled by an App re-dial.
    assert.equal(syncResult.code, "permission/denied", JSON.stringify(syncResult));

    // New turn, knowledge query and history restore of the dev topic are refused.
    const newTurn = await rawTurn(R, { threadId: dev, text: "再试一次" });
    assert.equal(newTurn.res.error?.code, "permission/denied");
    const query = await R.rpc("bot/knowledge/query", { threadId: dev, spaceId: dId, libraryId: OBS_LIB, query: MARK.obsidian });
    assert.equal(query.error?.code, "permission/denied");
    const history = await R.rpc("bot/history", { threadId: dev });
    assert.equal(history.error?.code, "permission/denied");
    assert.equal(await A.store.selectThread(personal), true);
    const restored = await A.store.selectThread(dev);
    assert.equal(restored, false, "App history restore of the revoked topic fails");
    const afterRestore = A.store.getSnapshot().active;
    assert.ok(afterRestore.lastError, "App shows the refusal");
    revokedView = { ...revokedView, messagesShown: afterRestore.messages.length, devMarkerShown: JSON.stringify(afterRestore.messages).includes(MARK.chatD) };
    const storeSend = await A.store.sendMessage("撤权后发送");
    assert.equal(storeSend.ok, false);
    assert.equal(storeSend.code, "permission/denied");
    // App: the topic switch re-listed the spaces under the new policy; the dev space, its knowledge views and memory
    // lists are gone, so a knowledge call on it is refused locally (zero RPC) or by the node.
    await waitFor(() => !A.store.spaces.getSnapshot().loading && !A.store.spaces.getSnapshot().items.some(i => i.spaceId === dId), "App space cache without dev");
    const spacesAfter = A.store.spaces.getSnapshot();
    revokedView.spacesCache = { items: spacesAfter.items.length, loaded: spacesAfter.loaded, error: spacesAfter.error, devRoute: spacesAfter.threadRoutes[dev]?.spaceId ?? null };
    const storeQuery = await A.store.knowledge.query(dId, OBS_LIB, { query: MARK.obsidian });
    assert.ok(["not-found", "permission/denied"].includes(storeQuery.code), JSON.stringify(storeQuery));
    assert.equal(A.store.knowledge.getSnapshot().spaces[dId], undefined);
    assert.equal(A.store.spaces.memoryList("space", dId), null);
    assert.equal(revokedView.devMarkerShown, false, "revoked topic's cached history is not shown");
    assert.equal(await A.store.selectThread(personal), true);
    const relisted = await A.store.spaces.list();
    assert.deepEqual(relisted.value.map(item => item.spaceId), [pId]);
    // Nothing of the in-flight turn reached any node SQLite file.
    const leakedRows = sqliteRowsContaining(s.dataDir, REPLY_MARK);
    const leakedFiles = sqliteBytesContain(s.dataDir, REPLY_MARK);
    revokedView.inflightReply = { rows: leakedRows, files: leakedFiles.map(file => file.slice(s.dataDir.length + 1)) };
    // The node's own history index never receives the in-flight exchange; Mastra memory is checked in 4c.
    assert.equal(leakedRows.some(row => row.startsWith("ledger.sqlite")), false, JSON.stringify(revokedView));
    // The personal space is untouched.
    const ok = await storeTurn(A, "个人仍可用");
    assert.equal(ok.res.ok, true, JSON.stringify(ok.res));
    // The node applies a revocation on the open connection; the App does not re-dial for it.
    const revokeOutcome = await within(revokeFlow, 30_000, "revocation re-dial settles");
    assert.equal(revokeOutcome, "skipped");
    assert.equal(redials.length, revokeFlowDials, "no App re-dial for the revocation");
    step("R3-redial", { afterRevoke: revokeOutcome, dialsAfterRevoke: redials.length - revokeFlowDials });
    step("4b-revoke", {
      gatewayPolicyRevision: A.store.spacePolicies.getSnapshot().policyRevision, nodeSpacesRevision: signed.revision,
      devSpaceRevision: signed.items.find(i => i.spaceId === dId)?.revision ?? "omitted",
      inflightTurn: `${terminal.status}:${terminal.error?.code}`, inflightSyncHeldAtFetch: syncHeld, inflightSync: syncResult.code,
      newTurn: newTurn.res.error?.code, knowledgeQuery: query.error?.code, history: history.error?.code,
      appHistoryRestore: restored ? "ok" : "denied", appView: revokedView, appSend: storeSend.code, appKnowledgeQuery: storeQuery.code,
      appSpacesAfter: relisted.value.length,
    });
    s.gitGate.command = null;
  });

  await t.test("8. E09: re-granted dev library; replica with a local commit → manual sync conflict; zero commit/push", async () => {
    await A.store.spacePolicies.refresh();
    const grant = A.store.spacePolicies.getSnapshot().items.find(item => item.spaceId === dId);
    const regrant = await A.store.spacePolicies.save({ ...draftFromGrant(grant), enabled: true });
    assert.equal(regrant.ok, true, regrant.message);
    const regrantFlow = A.store.pendingSpacesReconnect();
    const regrantFlowDials = redials.length;
    const signed = await waitFor(() => nodeSpaces()?.items.find(i => i.spaceId === dId && i.enabled) ? nodeSpaces() : null, "re-grant signed");
    const devRevisions = { ...summary.steps["1-policy"].spaceRevisions, regranted: signed.items.find(i => i.spaceId === dId).revision };
    assert.ok(devRevisions.regranted > summary.steps["1-policy"].spaceRevisions.technical);
    const regrantHistory = await connRpc(A, "bot/history", { threadId: dev });
    assert.equal(regrantHistory.ok, true, JSON.stringify(regrantHistory));
    if (revokedView) revokedView.historyAfterRegrant = JSON.stringify(regrantHistory.value.items).includes(REPLY_MARK);
    await A.store.spaces.list();
    await waitFor(() => A.store.spaces.getSnapshot().items.length === 2, "two spaces again");
    await A.store.knowledge.list(dId);
    const synced = await A.store.knowledge.sync(dId, OBS_LIB);
    assert.equal(synced.ok, true, JSON.stringify(synced));
    const [replica] = s.knowledgeRows("SELECT * FROM knowledge_replicas WHERE library_id = ? AND status = 'active'", OBS_LIB);
    const replicaRoot = getKnowledgeGitRoot({ dataDir: s.dataDir, storageKey: replica.binding_key,
      remote: { url: replica.remote_url, branch: replica.branch, pinnedIp: "192.0.2.1" }, notesSubdir: replica.notes_subdir ?? undefined });
    await writeFile(join(replicaRoot, "notes", "release.md"), "local work on the node replica");
    await fixtureGit(replicaRoot, "add", "notes/release.md");
    await fixtureGit(replicaRoot, "commit", "-m", "fixture-only local commit");
    const local = await fixtureGit(replicaRoot, "rev-parse", "HEAD");
    await s.advanceRemote(`# 发布手册\n${MARK.obsidian} 远端已更新\n`);
    const refsBefore = await s.bareRefs();
    const conflict = await A.store.knowledge.sync(dId, OBS_LIB);
    assert.equal(conflict.ok, true, JSON.stringify(conflict));
    assert.equal(conflict.value.status, "conflict");
    assert.equal(await s.bareRefs(), refsBefore, "bare repository refs unchanged");
    assert.equal(await fixtureGit(replicaRoot, "rev-parse", "HEAD"), local, "local work kept, not reset");
    assert.equal(s.counters.git.push ?? 0, 0);
    assert.equal(s.counters.git.commit ?? 0, 0);
    const regrantOutcome = await within(regrantFlow, 30_000, "re-grant re-dial settles");
    assert.equal(regrantOutcome, "skipped");
    assert.equal(redials.length, regrantFlowDials, "no App re-dial for the re-grant on a spaces connection");
    step("R3-redial", { afterRegrant: regrantOutcome, dialsAfterRegrant: redials.length - regrantFlowDials });
    step("8-E09", { refusedReplyInHistoryAfterRegrant: revokedView?.historyAfterRegrant ?? null, regrantSync: synced.value.status, conflictSync: conflict.value.status, libraryState: conflict.value.library.state,
      bareRefsChangedByNode: 0, nodeGitPush: s.counters.git.push ?? 0, nodeGitCommit: s.counters.git.commit ?? 0, devRevisions });
  });

  // Regression for the defect first found by this probe: Mastra memory saved the reply of a routed turn revoked mid-stream.
  await t.test("4c. the in-flight turn refused by the revocation leaves no reply in any node store", () => {
    assert.ok(revokedView?.inflightReply, "4b did not run");
    assert.deepEqual(revokedView.inflightReply.rows, [], JSON.stringify(revokedView.inflightReply));
    assert.equal(revokedView.historyAfterRegrant ?? false, false, "the refused reply shows up in the re-granted topic history");
  });

  await t.test("5. legacy client without bot/v1/spaces: ordinary chat works, bound topics refused, no restricted content", async () => {
    const { client: L, accepted } = await s.rawClient(A, botId, LEGACY_CAPS);
    assert.equal(accepted.t, "bot/accepted");
    assert.equal(accepted.context.spaces, undefined);
    assert.equal(accepted.context.knowledge, undefined);
    const chat = await rawTurn(L, { text: `普通聊天 ${MARK.legacy}` });
    assert.equal(chat.terminal?.status, "completed", JSON.stringify(chat.terminal ?? chat.res));
    const chatText = visible(chat.calls);
    assert.deepEqual(includesNone(chatText, ALL_MARKS), []);
    assert.equal(chat.calls.some(call => call.tools.some(name => name.startsWith("bot_knowledge_"))), false);
    const bound = await rawTurn(L, { threadId: personal, text: "读个人话题" });
    const history = await L.rpc("bot/history", { threadId: personal });
    const target = await rawTurn(L, { threadId: personal, text: "x", spaceTarget: pId });
    const list = await L.rpc("bot/space/list", { threadId: personal });
    const knowledge = await L.rpc("bot/knowledge/list", { threadId: personal, spaceId: pId });
    assert.equal(bound.res.error?.code, "permission/denied");
    assert.equal(history.error?.code, "permission/denied");
    assert.equal(target.res.error?.code, "capability/unavailable");
    assert.equal(list.error?.code, "capability/unavailable");
    assert.equal(knowledge.error?.code, "capability/unavailable");
    step("5-legacy", { chat: chat.terminal.status, markerLeaks: includesNone(chatText, ALL_MARKS).length, boundTopic: bound.res.error.code,
      history: history.error.code, spaceTarget: target.res.error.code, spaceList: list.error.code, knowledgeList: knowledge.error.code });
  });

  await t.test("6. device switch: second device sees the same spaces; logged-out device's late response is dropped; other account denied", async () => {
    B = await s.device("b", "alice");
    await B.store.openBot(s.nodeId, botId);
    await waitFor(() => B.store.getSnapshot().active?.connectionState === "connected", "device B connected");
    assert.equal(await B.store.selectThread(personal), true);
    const bHistory = JSON.stringify(B.store.getSnapshot().active.messages);
    assert.ok(bHistory.includes(MARK.chatP));
    await waitFor(() => B.store.spaces.getSnapshot().loaded && B.store.spaces.getSnapshot().items.length === 2, "device B space list");
    await B.store.knowledge.list(pId);

    // Device A: a knowledge read in flight when A logs out.
    notion.add("late-p67", "root-b", "page", "Late");
    notion.add("late-p67-1", "late-p67", "text", `${LATE_MARK} 迟到的正文`);
    assert.equal(await A.store.selectThread(personal), true);
    await A.store.knowledge.list(pId);
    const { client: R } = await s.rawClient(A, botId, SPACE_CAPS);
    const entered = deferred();
    const release = deferred();
    notion.calls.upstream = 0;
    s.notionGate.operation = "inspect";
    s.notionGate.entered = entered.resolve;
    s.notionGate.wait = release.promise;
    const late = A.store.knowledge.query(pId, NOTION_LIB, { ref: "late-p67" });
    await within(entered.promise, 10_000, "notion gate entered");
    const logout = await A.account.logout();
    A.store.syncSession();
    s.notionGate.wait = null;
    s.notionGate.operation = null;
    release.resolve();
    const lateResult = await late;
    assert.equal(lateResult.ok, false, JSON.stringify(lateResult));
    assert.equal(JSON.stringify(A.store.knowledge.getSnapshot()).includes(LATE_MARK), false);
    assert.equal(A.store.getSnapshot().active, null);
    // The node closes device A's sessions after the Gateway's login revocation.
    const closed = await waitFor(async () => {
      try {
        const res = await R.rpc("bot/space/list", { threadId: personal });
        return res.ok ? null : res.error.code;
      } catch {
        return "closed";
      }
    }, "device A session closed on node", 10_000);
    // Device B keeps working and reads the same page.
    const bRead = await B.store.knowledge.query(pId, NOTION_LIB, { ref: "late-p67" });
    assert.equal(bRead.ok, true, JSON.stringify(bRead));
    assert.ok(hitText(bRead.value).includes(LATE_MARK), JSON.stringify(bRead));

    // Another account cannot read or change this Bot's spaces, nor connect to it.
    const C = await s.device("c", "bob");
    const bobList = await C.account.listBotSpacePolicies({ registrationId: C.registrationId, nodeId: s.nodeId, botId });
    const bobSet = await C.account.setBotSpacePolicy({ registrationId: C.registrationId, nodeId: s.nodeId, botId, spaceId: "sp_bob_p67",
      kind: "personal", enabled: true, egress: false, resources: [], expectedRevision: 0 });
    const bobConnect = await C.account.connectBot({ nodeId: s.nodeId, botId, registrationId: C.registrationId });
    assert.equal(bobList.ok, false);
    assert.equal(bobSet.ok, false);
    assert.equal(bobConnect.ok, false);
    assert.equal(s.runtime.spaces.policy(C.accountId, botId), undefined);
    step("6-devices", {
      deviceBSpaces: B.store.spaces.getSnapshot().items.length, deviceBHistoryHit: bHistory.includes(MARK.chatP),
      logout: logout.ok, lateResponse: lateResult.code, lateWritten: false, deviceANodeSession: closed, deviceBRead: "hit",
      otherAccount: { list: bobList.status ?? bobList.code, set: bobSet.status ?? bobSet.code, connect: bobConnect.status ?? bobConnect.code },
    });
  });

  await t.test("10b. E10 upstream revocation (401): reads refused, token cleared, no write, other library untouched", async () => {
    const refs = await s.bareRefs();
    const creates = notion.calls.create.length;
    notion.state.fail = { status: 401 };
    const failed = await B.store.knowledge.query(pId, NOTION_LIB, { query: "Late" });
    notion.state.fail = undefined;
    assert.equal(failed.code, "knowledge/denied", JSON.stringify(failed));
    const listed = await B.store.knowledge.list(pId);
    assert.equal(listed.value[0].state, "revoked");
    const [connection] = s.knowledgeRows("SELECT sealed FROM knowledge_connections WHERE library_id = ?", NOTION_LIB);
    assert.equal(connection.sealed, null);
    const again = await B.store.knowledge.query(pId, NOTION_LIB, { ref: "late-p67" });
    assert.equal(again.ok, false);
    assert.equal(notion.calls.create.length, creates);
    assert.equal(await s.bareRefs(), refs);
    assert.ok(notion.calls.create.every(entry => entry.parentId === "root-b"));
    step("10-E10", { upstream401: failed.code, stateAfter401: listed.value[0].state, tokenCleared: connection.sealed === null,
      readAfterRevoked: again.code, createsAfter401: notion.calls.create.length - creates, otherLibraryRefsChanged: 0 });
  });

  summary.totals = {
    notionCreates: notion.calls.create.length, notionCreateParents: notion.calls.create.map(c => c.parentId),
    nodeGit: s.counters.git, nodeGitPush: s.counters.git.push ?? 0, nodeGitCommit: s.counters.git.commit ?? 0,
    modelRequests: model.calls.length, gatewayAppCalls: Object.fromEntries([...s.proxy.counts].filter(([path]) => /bot-spaces|bot-connect|personal-bots/.test(path))),
    durationMs: Date.now() - started,
  };
  console.log(JSON.stringify(summary));
});
