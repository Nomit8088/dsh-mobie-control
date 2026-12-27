import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { TABLE_MESSAGES } from "@mastra/core/storage";
import {
  BOT_CAP_DISPATCH_CONFIG,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_PERSONAL,
  BOT_CAP_PRIVATE_APPROVAL,
  BOT_CAP_PRIVATE_RECORDS,
  BOT_CAP_THREADS,
  BOT_DSH_CONFIG,
  BOT_DSH_CONFIG_PERSONAL_METHODS,
  botResourceId,
  platformCanonicalJson,
} from "@dsh-mobile/protocol";
import { nodeSha256Hex } from "../lib/admission.js";
import { validateBotRuntimeConfig } from "../lib/config.js";
import { DispatchConfigService } from "../lib/dispatch-config-service.js";
import { MastraEngine } from "../lib/engine/mastra-engine.js";
import { BotLedger } from "../lib/ledger.js";
import {
  DispatchConfigService as BridgeDispatchConfig,
  personalConfigOwnerKey,
} from "../../dsh-mobile-bridge/lib/dispatch-config.js";
import { PersonalHost } from "../../dsh-mobile-bridge/lib/personal-host.js";
import { dispatchWorkspaces } from "./dispatch-config-round.fixture.mjs";

const sha256 = v => nodeSha256Hex(Buffer.from(v));
const ACC_A = "acc_QQQQQQQQQQQQQQQQQQQQQQ";
const BOT_A = "bot_alpha";
const NODE_A = "bn_11111111111111111111111111111111";
const HOST_1 = "h_11111111111111111111111111111111";
const THREAD = "th_main_001";
const opId = tag => `op_${Buffer.from(sha256(tag).slice(0, 32), "hex").toString("base64url")}`;

function makeSession() {
  return {
    nodeId: NODE_A,
    botId: BOT_A,
    accountId: ACC_A,
    registrationId: "reg_QQQQQQQQQQQQQQQQQQQQQQ",
    deviceId: "dev_1",
    loginSessionId: "login_1",
    deviceKeyFingerprint: "f".repeat(43),
    leaseId: "lease_1",
    bindingId: "bind_1",
    authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
    leaseExpiresAt: 10_000_000,
    loginAbsoluteExpiresAt: 10_000_000,
    scope: {
      nodeId: NODE_A,
      botId: BOT_A,
      accountId: ACC_A,
      threadId: THREAD,
      botGrantEpoch: 1,
      personalDefinitionRevision: 1,
      accountPolicyRevision: 1,
      allowedModels: ["m1"],
      defaultModel: "m1",
      permissions: { search: false, browser: false, schedules: false, connectors: false, dshDispatch: true },
      capabilityPacks: ["core"],
      quotas: { maxDailyTokens: 1000, maxDailyTurns: 10, maxDailySearches: 0, maxDailyBrowserPages: 0, maxBrowserMinutesPerTurn: 0, maxActiveSchedules: 0, minScheduleIntervalSec: 60 },
    },
    context: {
      botId: BOT_A,
      threadId: THREAD,
      authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
      negotiatedCaps: [BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_DSH_DISPATCH, BOT_CAP_PERSONAL, BOT_CAP_DISPATCH_CONFIG],
      capabilityPacks: ["core"],
      modelCatalog: ["m1"],
      selectedModel: "m1",
      activeTurn: null,
      pendingConfirmations: [],
      dshDispatch: true,
      personal: true,
      privateRecords: true,
      privateApproval: true,
      dispatchConfig: true,
    },
  };
}

test("Round 3 Issue 1: real PersonalHost.observe correlates CET-055 sendRequestId across two consecutive items, restart, error, and cancel", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cetus-r3-pqueue-"));
  const bridgeDir = join(dir, "bridge");
  mkdirSync(join(bridgeDir, "ws_1"), { recursive: true });
  const nowBox = { now: 10_000 };
  const ledgerPath = join(dir, "ledger.sqlite");
  let ledger = new BotLedger(ledgerPath, { now: () => nowBox.now });
  const now = () => nowBox.now;
  // Build shared bridge synchronously using realpath (macOS /var -> /private/var)
  const events = [];
  const promptCalls = [];
  const wsDir = realpathSync.native(join(bridgeDir, "ws_1"));
  const sessionObj = {
    id: "sess_a",
    seq: 0,
    inheritedEventCount: 0,
    header: { cwd: wsDir },
    append(type, data) {
      const ev = { seq: sessionObj.seq++, type, data, time: nowBox.now };
      events.push(ev);
      return ev;
    },
    listEvents: () => [...events],
    snapshotEvents: () => [...events],
    getEvent: seq => events[seq],
  };
  let currentModel = { provider: "openai", model: "gpt-5", reasoningEffort: "medium" };
  const agent = {
    id: "sess_a",
    status: "idle",
    session: sessionObj,
    inbox: { nextTurn: [], nextStep: [] },
    model: {
      current: () => ({ ...currentModel }),
      select(sel) { currentModel = { ...sel }; sessionObj.append("model/selection", { ...sel }); },
    },
  };
  let bridgeCfg = new BridgeDispatchConfig(bridgeDir, now);
  let personalHost = new PersonalHost(bridgeDir);
  const ownerIdentity = JSON.stringify([ACC_A, NODE_A, HOST_1, 1]);
  const ownerKey = personalConfigOwnerKey(ACC_A, NODE_A, BOT_A, HOST_1, 1);
  const scope = {
    accountId: ACC_A, nodeId: NODE_A, hostId: HOST_1, grantEpoch: 1,
    authorize() {}, trustedNow: now, leaseRemainingMs: () => 600_000,
    configScope: "cfg_scope_1",
    configLease: { payload: { botId: BOT_A, hostId: HOST_1, route: "personal", botHostGrantEpoch: 1, allowedMethods: [...BOT_DSH_CONFIG_PERSONAL_METHODS] } },
  };
  const workspaces = dispatchWorkspaces([["ws_1", sessionObj]]);
  const controller = {
    list: async () => ({ items: [{ sessionId: "sess_a", running: agent.status === "running", projections: { values: { workingDirectory: wsDir } } }] }),
    projections: async () => ({ kind: "sequenced", asOfSeq: sessionObj.seq - 1, values: { workingDirectory: wsDir, modelSelection: { next: currentModel }, sessionListMetadata: { blank: false } } }),
    state: async () => ({ active: true, running: agent.status === "running", cursor: sessionObj.seq - 1, queue: [...agent.inbox.nextTurn, ...agent.inbox.nextStep], pendingInput: [] }),
  };
  const modelController = {
    catalog: async () => ({
      default: { provider: "openai", model: "gpt-5", reasoningEffort: "medium" },
      groups: [{ id: "openai", models: [
        { id: "gpt-5", name: "GPT-5", reasoning: { efforts: ["low", "medium", "high"], defaultEffort: "medium" } },
        { id: "gpt-5-mini", name: "GPT-5 Mini", reasoning: { efforts: ["low", "medium"], defaultEffort: "low" } },
      ] }],
      failures: [],
    }),
  };
  const sessions = {
    resolveAgent: async id => { if (id !== "sess_a") throw new Error("missing"); return agent; },
    prompt: async req => {
      promptCalls.push(req);
      const msg = { id: `m_${promptCalls.length}`, role: "user", content: req.content, source: { kind: "user", rpcId: req.requestId } };
      sessionObj.append("agent/inbox/spliced", { target: "next-turn", start: 0, inserted: [msg] });
      agent.inbox.nextTurn.push(msg);
      return { accepted: true };
    },
    cancel: async () => {},
    create: async () => { throw new Error("unexpected create"); },
  };
  const personalDeps = () => ({
    sessions, controller, workspaces,
    agent: id => (id === "sess_a" ? agent : undefined),
    agents: () => [agent],
    jobs: () => [],
    pending: () => false,
    approval: () => true,
    flush: async () => true,
    lookupConfigIntent: (sendRequestId, sessionId, identity) => bridgeCfg.lookupPersonalIntent(ownerKey, sessionId, sendRequestId, identity),
    authorize() {},
  });
  const cfgDeps = {
    ctx: { get: name => name === "modelController" ? modelController : undefined }, sessions, controller, workspaces,
    agent: id => (id === "sess_a" ? agent : undefined),
    pending: () => false, jobs: () => [], flush: async () => true, approval: () => true,
    readPersonalCursor: async (_s, sessionId) => {
      const r = await personalHost.control(ownerIdentity, { botId: BOT_A, hostId: HOST_1 }, { botId: BOT_A, action: "observe", sessionId }, personalDeps());
      return "observation" in r ? r.observation.cursor : undefined;
    },
    authorize() {}, now,
  };
  const finishTurn = (turnNum, reasonKind) => {
    const msg = agent.inbox.nextTurn.shift();
    assert.ok(msg);
    agent.status = "running";
    sessionObj.append("turn/start", { turn: turnNum });
    sessionObj.append("agent/inbox/spliced", { target: "next-turn", start: 0, removedCount: 1, inserted: [] });
    sessionObj.append("user/message", msg);
    sessionObj.append("step/start", { turn: turnNum, step: 1 });
    sessionObj.append("request/header", { header: { config: agent.model.current() } });
    sessionObj.append("assistant/message", { turn: turnNum, step: 1 });
    sessionObj.append("turn/end", { turn: turnNum, reason: { kind: reasonKind } });
    agent.status = "idle";
  };

  t.after(() => {
    try { bridgeCfg.close(); } catch {}
    try { personalHost.close(); } catch {}
    try { ledger.close(); } catch {}
    rmSync(dir, { recursive: true, force: true });
  });

  const makeDsh = () => ({
    supportsDispatchConfig: true,
    authorizedHosts: () => [{ hostId: HOST_1, displayName: "Mac", displayAlias: null, grantEpoch: 1 }],
    canSee: (_s, h) => h === HOST_1,
    usable: () => true,
    switchRevision: () => ({ enabled: true, revision: 1 }),
    resolveTimelineSpaceId: () => "space_11111111111111111111111111111111",
    personalEpoch: (_s, h) => sha256(platformCanonicalJson([h, 1, 1])),
    read: async (_s, q) => q.action === "list_workspaces"
      ? { workspaces: [{ workspaceId: "ws_1", title: "Work" }] }
      : { sessions: [{ sessionId: "sess_a", title: "A" }] },
    configCatalog: async (_s, args) => ({ catalog: await bridgeCfg.catalog(scope, args, cfgDeps), policyRevision: 1, grantEpoch: 1, switchRevision: 1 }),
    configOpen: (_s, args) => bridgeCfg.open(scope, args, cfgDeps),
    configSend: (_s, args) => bridgeCfg.send(scope, args, cfgDeps),
    configInspect: (_s, _h, _r, args) => bridgeCfg.inspect(scope, args, cfgDeps),
    personal: async (_s, _h, req) => {
      const { botId: _b, ...body } = req;
      return personalHost.control(ownerIdentity, { botId: BOT_A, hostId: HOST_1 }, { botId: BOT_A, ...body }, personalDeps());
    },
  });
  let dsh = makeDsh();
  ledger.personal.attach(dsh);
  const admission = { checkRuntimeAccess: () => ({ allowed: true, policy: { policyRevision: 1, expiresAt: 5_000_000 } }), getBotConfig: () => ({ ownerAccountId: ACC_A }) };
  let service = new DispatchConfigService({ ledger, dsh, admission, now, accountDispatchConfigEnabled: a => a === ACC_A });
  const session = makeSession();
  const rpc = (m, args) => service.rpc(session, `bot/dispatch/${m}`, { schemaVersion: 1, threadId: THREAD, ...args }, AbortSignal.timeout(5000));

  const enqueueDirect = async (tag, text) => {
    const o = await rpc("origin", { kind: "direct", text, operationId: opId(`${tag}_o`) });
    const ws = await rpc("options", { originRef: o.originRef, parentOptionId: HOST_1 });
    const page = await rpc("options", { originRef: o.originRef, parentOptionId: ws.items[0].optionId });
    const target = page.items.find(i => i.route === "personal" && i.mode === "continue" && i.sessionId === "sess_a");
    const { preview } = await rpc("prepare", { originRef: o.originRef, originRevision: o.originRevision, targetRef: target.targetRef, optionsRevision: page.revision, operationId: opId(`${tag}_p`) });
    return rpc("confirm", { previewId: preview.previewId, confirmId: preview.confirmId, expectedRevision: preview.revision, bindingDigest: preview.bindingDigest, choice: preview.choice, scope: "session", secondCheckConfirmed: true, operationId: opId(`${tag}_c`) });
  };

  // Enqueue item 1, tick -> prompt #1
  const c1 = await enqueueDirect("i1", "First item");
  nowBox.now += 1100;
  await ledger.personal.tick();
  assert.equal(promptCalls.length, 1);

  // Restart BOTH Bridge (PersonalHost + DispatchConfigService) AND Bot Runtime while item 1 is in flight!
  bridgeCfg.close();
  personalHost.close();
  bridgeCfg = new BridgeDispatchConfig(bridgeDir, now);
  personalHost = new PersonalHost(bridgeDir);
  ledger.close();
  ledger = new BotLedger(ledgerPath, { now });
  ledger.dispatchConfig.recover(now());
  dsh = makeDsh();
  ledger.personal.attach(dsh);
  service = new DispatchConfigService({ ledger, dsh, admission, now, accountDispatchConfigEnabled: a => a === ACC_A });

  // Finish item 1 with real host events (NO mocked completedId!) -> PersonalHost correlates sendRequestId!
  finishTurn(1, "completed");
  const insp1 = await rpc("inspect", { dispatchId: c1.dispatchId, attemptId: c1.attemptId });
  assert.equal(insp1.task.result, "succeeded");
  nowBox.now += 1500;
  await ledger.personal.tick();
  const q1 = await rpc("personal/inspect", { hostId: HOST_1, sessionId: "sess_a" });
  assert.equal(q1.paused, false);
  assert.equal(q1.items.length, 0);

  // Enqueue item 2, tick -> prompt #2, fail it via real host event -> queue MUST pause with item 2 ended!
  const c2 = await enqueueDirect("i2", "Second item");
  nowBox.now += 1500;
  await ledger.personal.tick();
  assert.equal(promptCalls.length, 2);
  finishTurn(2, "error");
  nowBox.now += 1500;
  await ledger.personal.tick();
  const q2 = await rpc("personal/inspect", { hostId: HOST_1, sessionId: "sess_a" });
  assert.equal(q2.paused, true);
  assert.equal(q2.items.length, 0);
  // Queue stays paused even after extra ticks (no auto-retry/resend)
  nowBox.now += 5000;
  await ledger.personal.tick();
  assert.equal(promptCalls.length, 2);
  // Verify item 2 via inspect so failed terminal state releases occupancy before item 3
  const insp2 = await rpc("inspect", { dispatchId: c2.dispatchId, attemptId: c2.attemptId });
  assert.equal(insp2.task.result, "failed");
  // Cancel scenario: enqueue item 3, resume queue, send prompt #3, abort turn -> pauses cleanly!
  await ledger.personal.request(session, { action: "resume", hostId: HOST_1, sessionId: "sess_a", revision: q2.queueRevision });
  const c3 = await enqueueDirect("i3", "Third item");
  nowBox.now += 1500;
  await ledger.personal.tick();
  assert.equal(promptCalls.length, 3);
  finishTurn(3, "aborted");
  nowBox.now += 1500;
  await ledger.personal.tick();
  const q3 = await rpc("personal/inspect", { hostId: HOST_1, sessionId: "sess_a" });
  assert.equal(q3.paused, true);
  assert.equal(q3.items.length, 0);
  const insp3 = await rpc("inspect", { dispatchId: c3.dispatchId, attemptId: c3.attemptId });
  assert.equal(insp3.task.result, "cancelled");
});

test("Round 3 Issue 2: message withdrawn, revised, attached, or quoted between prepare and confirm (or during async open) never enqueues or prompts", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cetus-r3-withdraw-"));
  const mastraDbPath = join(dir, "mastra.sqlite");
  const ledger = new BotLedger(join(dir, "ledger.sqlite"), { now: () => 10_000 });
  const mdb = new DatabaseSync(mastraDbPath);
  mdb.exec(`
    CREATE TABLE ${TABLE_MESSAGES} (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      "resourceId" TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      "createdAt" TEXT NOT NULL
    );
  `);
  const config = validateBotRuntimeConfig({ nodeId: NODE_A, platformId: "plat_1", platformOrigin: "https://example.test", dataDir: dir, models: [{ id: "m1" }] });
  const engine = new MastraEngine({ config, ledger, mastraDbPath, modelResolver: () => ({ specificationVersion: "v2", provider: "mock", modelId: "m1", supportedUrls: {} }) });
  t.after(async () => {
    await engine.stop();
    try { mdb.close(); } catch {}
    try { ledger.close(); } catch {}
    rmSync(dir, { recursive: true, force: true });
  });

  const session = makeSession();
  const resource = botResourceId(BOT_A, ACC_A);
  const setupTurn = (turnId, text) => {
    ledger.setGrantStatus(BOT_A, ACC_A, "enabled", 1, 1);
    ledger.beginTurnIntent({ ...session.scope, turnId, requestId: `req_${turnId}`, argsDigest: `d_${turnId}`, now: 1000 });
    ledger.settleTurn(turnId, "completed", {}, 2000);
    mdb.prepare(`INSERT INTO ${TABLE_MESSAGES}(id, thread_id, "resourceId", role, content, "createdAt") VALUES(?,?,?,?,?,?)`)
      .run(`user:${turnId}`, THREAD, resource, "user", JSON.stringify({ format: 2, parts: [{ type: "text", text }] }), "2026-12-23T00:00:05.000Z");
  };

  let opens = 0;
  let sends = 0;
  let onOpenHook;
  const dsh = {
    supportsDispatchConfig: true,
    authorizedHosts: () => [{ hostId: HOST_1, displayName: "Mac", displayAlias: null, grantEpoch: 1 }],
    canSee: (_s, h) => h === HOST_1,
    usable: () => true,
    switchRevision: () => ({ enabled: true, revision: 1 }),
    resolveTimelineSpaceId: () => "space_11111111111111111111111111111111",
    personalEpoch: (_s, h) => sha256(platformCanonicalJson([h, 1, 1])),
    read: async (_s, q) => q.action === "list_workspaces" ? { workspaces: [{ workspaceId: "ws_1", title: "Work" }] } : { sessions: [] },
    configCatalog: async () => ({
      catalog: {
        catalogRevision: "a".repeat(64), configRevision: "b".repeat(64),
        models: [{ provider: "openai", model: "gpt-5", name: "GPT-5", efforts: ["low", "high"], defaultEffort: "low", effortSupport: "selectable" }],
        selected: { provider: "openai", model: "gpt-5", effortMode: "default", effectiveDefault: "low" },
        origin: "host_default", partial: false, busy: false, expiresAt: 2_000_000,
      },
      policyRevision: 1, grantEpoch: 1, switchRevision: 1,
    }),
    configOpen: async (_s, args) => {
      opens++;
      if (onOpenHook) onOpenHook();
      return { dispatchId: args.bound.dispatchId, sessionId: `sess_new_${opens}`, workspaceId: "ws_1", revision: 1, boundConfigRevision: "c".repeat(64) };
    },
    configSend: async () => { sends++; throw new Error("must not send"); },
    personal: async () => ({ observation: { state: "idle", cursor: "c1", nativePending: false } }),
  };
  ledger.personal.attach(dsh);
  const service = new DispatchConfigService({
    ledger, dsh, now: () => 10_000,
    admission: { checkRuntimeAccess: () => ({ allowed: true, policy: { policyRevision: 1, expiresAt: 5_000_000 } }), getBotConfig: () => ({ ownerAccountId: ACC_A }) },
    readUserMessage: (sc, tid, mid) => engine.readDispatchOriginMessage(sc, tid, mid),
    accountDispatchConfigEnabled: a => a === ACC_A,
  });
  const rpc = (m, args) => service.rpc(session, `bot/dispatch/${m}`, { schemaVersion: 1, threadId: THREAD, ...args }, AbortSignal.timeout(5000));
  const prepPersonalCreate = async turnId => {
    const o = await rpc("origin", { kind: "message", turnId, userMessageId: `user:${turnId}`, operationId: opId(`${turnId}_o`) });
    const ws = await rpc("options", { originRef: o.originRef, parentOptionId: HOST_1 });
    const targets = await rpc("options", { originRef: o.originRef, parentOptionId: ws.items[0].optionId });
    const tCreate = targets.items.find(i => i.route === "personal" && i.mode === "create");
    const { preview } = await rpc("prepare", { originRef: o.originRef, originRevision: o.originRevision, targetRef: tCreate.targetRef, optionsRevision: targets.revision, operationId: opId(`${turnId}_p`) });
    return preview;
  };

  // Case A: withdrawn (deleted) before confirm -> private/stale, 0 opens, 0 enqueues
  setupTurn("t_del", "Delete me");
  const pDel = await prepPersonalCreate("t_del");
  mdb.prepare(`DELETE FROM ${TABLE_MESSAGES} WHERE id = ?`).run("user:t_del");
  await assert.rejects(
    rpc("confirm", { previewId: pDel.previewId, confirmId: pDel.confirmId, expectedRevision: pDel.revision, bindingDigest: pDel.bindingDigest, choice: pDel.choice, scope: "session", secondCheckConfirmed: true, operationId: opId("t_del_c") }),
    { code: "private/stale" },
  );
  assert.equal(opens, 0);

  // Case B: modified with attachment before confirm -> private/stale, 0 opens
  setupTurn("t_att", "Attach later");
  const pAtt = await prepPersonalCreate("t_att");
  mdb.prepare(`UPDATE ${TABLE_MESSAGES} SET content = ? WHERE id = ?`)
    .run(JSON.stringify({ format: 2, parts: [{ type: "text", text: "Attach later" }, { type: "file", mimeType: "image/png" }] }), "user:t_att");
  await assert.rejects(
    rpc("confirm", { previewId: pAtt.previewId, confirmId: pAtt.confirmId, expectedRevision: pAtt.revision, bindingDigest: pAtt.bindingDigest, choice: pAtt.choice, scope: "session", secondCheckConfirmed: true, operationId: opId("t_att_c") }),
    { code: "private/stale" },
  );
  assert.equal(opens, 0);

  // Case C: modified with quote envelope before confirm -> private/stale, 0 opens
  setupTurn("t_quo", "Quote later");
  const pQuo = await prepPersonalCreate("t_quo");
  mdb.prepare(`UPDATE ${TABLE_MESSAGES} SET content = ? WHERE id = ?`)
    .run(JSON.stringify({ format: 2, metadata: { quote: { id: "m0" } }, parts: [{ type: "text", text: "Quote later" }] }), "user:t_quo");
  await assert.rejects(
    rpc("confirm", { previewId: pQuo.previewId, confirmId: pQuo.confirmId, expectedRevision: pQuo.revision, bindingDigest: pQuo.bindingDigest, choice: pQuo.choice, scope: "session", secondCheckConfirmed: true, operationId: opId("t_quo_c") }),
    { code: "private/stale" },
  );
  assert.equal(opens, 0);

  // Case D: revision changed before confirm -> private/stale, 0 opens
  setupTurn("t_rev", "Revision changed");
  const pRev = await prepPersonalCreate("t_rev");
  mdb.prepare(`UPDATE ${TABLE_MESSAGES} SET "createdAt" = ? WHERE id = ?`).run("2026-12-23T00:05:00.000Z", "user:t_rev");
  await assert.rejects(
    rpc("confirm", { previewId: pRev.previewId, confirmId: pRev.confirmId, expectedRevision: pRev.revision, bindingDigest: pRev.bindingDigest, choice: pRev.choice, scope: "session", secondCheckConfirmed: true, operationId: opId("t_rev_c") }),
    { code: "private/stale" },
  );
  assert.equal(opens, 0);

  // Case E: withdrawn DURING async configOpen -> session bound (not orphaned), denied/not_sent, ZERO queue items!
  setupTurn("t_mid", "Mid flight delete");
  const pMid = await prepPersonalCreate("t_mid");
  onOpenHook = () => { mdb.prepare(`DELETE FROM ${TABLE_MESSAGES} WHERE id = ?`).run("user:t_mid"); };
  const midRes = await rpc("confirm", { previewId: pMid.previewId, confirmId: pMid.confirmId, expectedRevision: pMid.revision, bindingDigest: pMid.bindingDigest, choice: pMid.choice, scope: "session", secondCheckConfirmed: true, operationId: opId("t_mid_c") });
  assert.equal(opens, 1);
  assert.equal(midRes.task.delivery, "denied");
  assert.equal(midRes.task.result, "not_sent");
  const qMid = await rpc("personal/inspect", { hostId: HOST_1, sessionId: midRes.task.boundSessionId });
  assert.equal(qMid.items.length, 0);
  assert.equal(sends, 0);
});

test("Round 3 Issue 6: server validates page-2 models from bot/dispatch/models during revise and rejects drifted catalogRevision", async t => {
  const dir = mkdtempSync(join(tmpdir(), "cetus-r3-models-"));
  const ledger = new BotLedger(join(dir, "ledger.sqlite"), { now: () => 10_000 });
  t.after(() => { ledger.close(); rmSync(dir, { recursive: true, force: true }); });
  let catRev = "a".repeat(64);
  const models = [
    { provider: "openai", model: "m1", name: "Model 1", efforts: ["low", "high"], defaultEffort: "low", effortSupport: "selectable" },
    { provider: "anthropic", model: "m2", name: "Model 2", efforts: ["medium"], defaultEffort: "medium", effortSupport: "selectable" },
  ];
  const dsh = {
    supportsDispatchConfig: true,
    authorizedHosts: () => [{ hostId: HOST_1, displayName: "Mac", displayAlias: null, grantEpoch: 1 }],
    canSee: (_s, h) => h === HOST_1,
    usable: () => true,
    switchRevision: () => ({ enabled: true, revision: 1 }),
    read: async (_s, q) => q.action === "list_workspaces" ? { workspaces: [{ workspaceId: "ws_1", title: "Work" }] } : { sessions: [] },
    configCatalog: async (_s, args) => {
      const start = args.cursor === "p_1" ? 1 : 0;
      const slice = models.slice(start, start + 1);
      return {
        catalog: {
          catalogRevision: catRev, configRevision: "b".repeat(64),
          models: slice,
          ...(start === 0 ? { selected: { provider: "openai", model: "m1", effortMode: "default", effectiveDefault: "low" }, nextCursor: "p_1" } : {}),
          origin: "host_default", partial: false, busy: false, expiresAt: 2_000_000,
        },
        policyRevision: 1, grantEpoch: 1, switchRevision: 1,
      };
    },
  };
  ledger.personal.attach(dsh);
  const service = new DispatchConfigService({
    ledger, dsh, now: () => 10_000,
    admission: { checkRuntimeAccess: () => ({ allowed: true, policy: { policyRevision: 1, expiresAt: 5_000_000 } }), getBotConfig: () => ({ ownerAccountId: ACC_A }) },
    accountDispatchConfigEnabled: a => a === ACC_A,
  });
  const session = makeSession();
  const rpc = (m, args) => service.rpc(session, `bot/dispatch/${m}`, { schemaVersion: 1, threadId: THREAD, ...args }, AbortSignal.timeout(5000));
  const o = await rpc("origin", { kind: "direct", text: "Page 2 model", operationId: opId("pm_o") });
  const ws = await rpc("options", { originRef: o.originRef, parentOptionId: HOST_1 });
  const tPage = await rpc("options", { originRef: o.originRef, parentOptionId: ws.items[0].optionId });
  const ord = tPage.items.find(i => i.route === "ordinary" && i.mode === "create");
  const { preview } = await rpc("prepare", { originRef: o.originRef, originRevision: o.originRevision, targetRef: ord.targetRef, optionsRevision: tPage.revision, operationId: opId("pm_p") });
  assert.equal(preview.catalog.models.length, 1);
  assert.equal(preview.catalog.nextCursor, "p_1");
  const m2Page = await rpc("models", { previewId: preview.previewId, expectedRevision: preview.revision, catalogRevision: preview.catalog.catalogRevision, cursor: "p_1" });
  assert.equal(m2Page.catalog.models[0].model, "m2");
  // Selecting page-2 model succeeds when catalogRevision matches
  const revised = await rpc("revise", {
    previewId: preview.previewId, expectedRevision: preview.revision, operationId: opId("pm_r1"),
    pick: { provider: "anthropic", model: "m2", choice: { provider: "anthropic", model: "m2", effortMode: "explicit", reasoningEffort: "medium" } },
  });
  assert.equal(revised.preview.choice.model, "m2");
  // Drifting catalogRevision causes revise for unloaded model to fail closed
  catRev = "d".repeat(64);
  const { preview: p2 } = await rpc("prepare", { originRef: o.originRef, originRevision: o.originRevision, targetRef: ord.targetRef, optionsRevision: tPage.revision, operationId: opId("pm_p2") });
  void p2;
  // Use fresh origin and its own options page so catalogRevision check fires on page 2
  const o2 = await rpc("origin", { kind: "direct", text: "Page 2 drift", operationId: opId("pm_o2") });
  const ws2 = await rpc("options", { originRef: o2.originRef, parentOptionId: HOST_1 });
  const tPage2 = await rpc("options", { originRef: o2.originRef, parentOptionId: ws2.items[0].optionId });
  const ord2 = tPage2.items.find(i => i.route === "ordinary" && i.mode === "create");
  const { preview: pDrift } = await rpc("prepare", { originRef: o2.originRef, originRevision: o2.originRevision, targetRef: ord2.targetRef, optionsRevision: tPage2.revision, operationId: opId("pm_p3") });
  catRev = "e".repeat(64);
  await assert.rejects(
    rpc("revise", { previewId: pDrift.previewId, expectedRevision: pDrift.revision, operationId: opId("pm_r2"), pick: { provider: "anthropic", model: "m2" } }),
    { code: "dsh/target-changed" },
  );
});
