// P7 over the real `/bot/v1` protocol: App → WSS → BotWssServer → BotSpaceRuntime/MastraEngine → scripted model.
// Synthetic signed policy, loopback listener, temp ledger; the knowledge service is a structural double.
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { BOT_CAP_KNOWLEDGE, BOT_CAP_SPACES } from "@dsh-mobile/protocol";
import { LEGACY_CAPS, LIBS, MARK, SPACES, createSpaceTransportFixture, toolOutputs, visible } from "./p7-transport-fixture.mjs";

function assertNone(text, markers, label) {
  for (const marker of markers) assert.equal(text.includes(marker), false, `${label} leaked ${marker}`);
}

async function newTopic(client, title) {
  const res = await client.rpc("bot/thread/create", { title });
  assert.equal(res.ok, true, JSON.stringify(res.error));
  return res.value.thread.threadId;
}

async function twoSpaceTopics(t) {
  const f = await createSpaceTransportFixture(t);
  const { client, accepted } = await f.connect();
  assert.equal(accepted.t, "bot/accepted");
  const personal = await newTopic(client, "个人话题");
  const dev = await newTopic(client, "研发话题");
  const p = await f.turn(client, { threadId: personal, text: `健身计划 ${MARK.personal}`, spaceTarget: SPACES.personal });
  assert.equal(p.terminal?.status, "completed", JSON.stringify(p.res.error ?? p.terminal?.error));
  const d = await f.turn(client, { threadId: dev, text: `发布排查 ${MARK.dev}`, spaceTarget: SPACES.dev });
  assert.equal(d.terminal?.status, "completed", JSON.stringify(d.res.error ?? d.terminal?.error));
  return { f, client, accepted, personal, dev, first: { p, d } };
}

test("two empty topics bind to personal and dev spaces through spaceTarget; requests stay in their space", { timeout: 90_000 }, async t => {
  const { f, client, accepted, personal, dev, first } = await twoSpaceTopics(t);
  assert.ok(accepted.context.negotiatedCaps.includes(BOT_CAP_SPACES) && accepted.context.negotiatedCaps.includes(BOT_CAP_KNOWLEDGE));
  assert.equal(accepted.context.spaces, true);
  assert.equal(accepted.context.knowledge, true);
  assert.equal(f.runtime.admission.getNodeCapabilities().spaces, true);

  // Binding happened on the node and is reported on bot/turn/started.
  assert.deepEqual(first.p.started.space, { mode: "primary", spaceId: SPACES.personal, contextId: personal });
  assert.deepEqual(first.d.started.space, { mode: "primary", spaceId: SPACES.dev, contextId: dev });
  assert.equal(f.ledger.spaces.threadScope(f.botId, f.accountId, personal).spaceId, SPACES.personal);
  assert.equal(f.ledger.spaces.threadScope(f.botId, f.accountId, dev).spaceId, SPACES.dev);

  // bot/space/list and resolve over the wire.
  const list = await client.rpc("bot/space/list", { threadId: personal });
  assert.equal(list.ok, true, JSON.stringify(list.error));
  assert.deepEqual(list.value.items.map(item => item.spaceId).sort(), [SPACES.dev, SPACES.personal].sort());
  const resolved = await client.rpc("bot/space/resolve", { threadId: dev, messageId: "user:any" });
  assert.deepEqual(resolved.value, { mode: "primary", spaceId: SPACES.dev, contextId: dev });
  const empty = await newTopic(client, "空话题");
  const choose = await client.rpc("bot/space/resolve", { threadId: empty, messageId: "user:none" });
  assert.equal(choose.value.mode, "choose");
  assert.equal(choose.value.choices.length, 2);

  // Further turns: each model request carries only its own space's markers, tools and connector statuses.
  const p2 = await f.turn(client, { threadId: personal, text: "继续个人计划" }, { plan: [["bot_knowledge_probe", { query: "计划" }]] });
  const d2 = await f.turn(client, { threadId: dev, text: "继续排查" }, { plan: [["bot_knowledge_probe", { query: "排查" }]] });
  assert.equal(p2.terminal.status, "completed", JSON.stringify(p2.terminal.error));
  assert.equal(d2.terminal.status, "completed", JSON.stringify(d2.terminal.error));
  const pText = visible(p2.calls);
  const dText = visible(d2.calls);
  assert.ok(pText.includes(MARK.personal) && pText.includes(MARK.knowledgePersonal));
  assert.ok(dText.includes(MARK.dev) && dText.includes(MARK.knowledgeDev));
  assertNone(pText, [MARK.dev, MARK.knowledgeDev, MARK.gitlabStatus, MARK.obsidianStatus, MARK.mcpStatus], "personal request");
  assertNone(dText, [MARK.personal, MARK.knowledgePersonal, MARK.obsidianStatus, MARK.mcpStatus], "dev request");
  // Space binding alone does not establish a live account connection.
  assertNone(dText, [MARK.gitlabStatus], "dev without connected instance");
  // Generic extension/MCP tools are not mounted in routed turns; knowledge tools are.
  for (const call of [...p2.calls, ...d2.calls].filter(c => c.kind === "stream")) {
    assert.equal(call.tools.includes(MARK.extraTool), false, "extension tool mounted in a routed turn");
    assert.ok(call.tools.includes("bot_knowledge_probe"));
    assert.equal(call.tools.some(name => /^bot_(obsidian|gitlab|cteam)_|^mcp_|^bot_dsh_/.test(name)), false, call.tools.join(","));
  }

  // The unassigned main topic of a spaces session offers general capabilities only (design 09): no
  // extension tools, connectors, MCP or knowledge, and no connector statuses in the prompt.
  const main = await f.turn(client, { text: "普通聊天" });
  assert.equal(main.terminal.status, "completed", JSON.stringify(main.terminal.error));
  assert.equal(main.started.space, undefined);
  const mainStream = main.calls.find(c => c.kind === "stream");
  assert.equal(mainStream.tools.includes(MARK.extraTool), false);
  assert.equal(mainStream.tools.includes("bot_knowledge_probe"), false);
  assertNone(visible(main.calls), [MARK.personal, MARK.dev, MARK.obsidianStatus, MARK.mcpStatus, MARK.gitlabStatus], "main request");

  // History search with currentThreadOnly=false never crosses into the other space.
  const search = await f.turn(client, { threadId: personal, text: "查一下之前的记录" }, {
    plan: [["bot_history_search", { query: MARK.dev, currentThreadOnly: false }], ["bot_history_search", { query: MARK.personal, currentThreadOnly: false }]],
  });
  assert.equal(search.terminal.status, "completed", JSON.stringify(search.terminal.error));
  // The request also replays this topic's earlier tool results (the knowledge probe); keep the two searches.
  const outputs = toolOutputs([search.calls.find(call => call.kind === "stream" && call.afterTool)])
    .filter(output => Array.isArray(output?.matches));
  assert.equal(outputs.length, 2);
  assert.deepEqual(outputs[0].matches, []);
  assert.ok(outputs[1].matches.length > 0 && outputs[1].matches.every(m => m.excerpt.includes(MARK.personal)));
});

test("a temporary context keeps the primary space and stays out of the topic history", { timeout: 60_000 }, async t => {
  const { f, client, personal } = await twoSpaceTopics(t);
  const tmp = await f.turn(client, { threadId: personal, text: `临时研发问题 ${MARK.temp}`, spaceTarget: SPACES.dev });
  assert.equal(tmp.terminal.status, "completed", JSON.stringify(tmp.res.error ?? tmp.terminal.error));
  assert.equal(tmp.started.space.mode, "temporary");
  assert.equal(tmp.started.space.spaceId, SPACES.dev);
  assert.match(tmp.started.space.contextId, /^ctx_/);
  // The temporary request has none of the personal topic's history.
  assertNone(visible(tmp.calls), [MARK.personal, MARK.knowledgePersonal], "temporary request");
  // Primary space unchanged; the topic history does not contain the temporary exchange.
  assert.equal(f.ledger.spaces.threadScope(f.botId, f.accountId, personal).spaceId, SPACES.personal);
  const resolved = await client.rpc("bot/space/resolve", { threadId: personal, messageId: "user:later" });
  assert.deepEqual(resolved.value, { mode: "primary", spaceId: SPACES.personal, contextId: personal });
  const history = await client.rpc("bot/history", { threadId: personal });
  assert.equal(history.ok, true, JSON.stringify(history.error));
  const historyText = JSON.stringify(history.value.items);
  assert.ok(historyText.includes(MARK.personal));
  assert.equal(historyText.includes(MARK.temp), false);
  // The next personal turn does not see the temporary exchange either.
  const next = await f.turn(client, { threadId: personal, text: "回到个人计划" });
  assertNone(visible(next.calls), [MARK.temp, MARK.dev], "personal request after temporary context");
});

test("forged or invalid space targets are refused; group topics have no space", { timeout: 60_000 }, async t => {
  const { f, client, personal } = await twoSpaceTopics(t);
  const empty = await newTopic(client, "伪造");
  const forged = await f.turn(client, { threadId: empty, text: "hi", spaceTarget: "space_not_granted" });
  assert.equal(forged.res.ok, false);
  assert.equal(forged.res.error.code, "permission/denied");
  assert.equal(f.ledger.spaces.threadScope(f.botId, f.accountId, empty), null);
  const forgedTemp = await f.turn(client, { threadId: personal, text: "hi", spaceTarget: "space_not_granted" });
  assert.equal(forgedTemp.res.error?.code, "permission/denied");
  // A topic the session does not own is refused.
  const foreign = await client.rpc("bot/space/list", { threadId: "thread_not_mine" });
  assert.equal(foreign.ok, false);
  // Group topics never carry a space: the shared frame parser rejects them (and closes that connection).
  for (const [method, args] of [
    ["bot/turn/send", { requestId: "req_group", text: "hi", threadId: "group:g1", spaceTarget: SPACES.dev }],
    ["bot/space/list", { threadId: "group:g1" }],
  ]) {
    const { client: probe } = await f.connect();
    probe.send({ t: "req", id: "r_group", method, args });
    const frame = await probe.waitForFrame(fr => fr.t === "error" || (fr.t === "res" && fr.id === "r_group"));
    assert.equal(frame.error?.code, "protocol/args-invalid", method);
  }
});

test("a client without bot/v1/spaces keeps ordinary chat and is refused bound topics", { timeout: 60_000 }, async t => {
  const { f, personal } = await twoSpaceTopics(t);
  const { client: legacy, accepted } = await f.connect(LEGACY_CAPS);
  assert.equal(accepted.t, "bot/accepted");
  assert.equal(accepted.context.negotiatedCaps.includes(BOT_CAP_SPACES), false);
  assert.equal(accepted.context.spaces, undefined);
  assert.equal(accepted.context.knowledge, undefined);
  const chat = await f.turn(legacy, { text: "普通聊天" });
  assert.equal(chat.terminal.status, "completed", JSON.stringify(chat.terminal.error));
  assert.equal(chat.started.space, undefined);
  // A legacy session keeps independent extensions but cannot inject management statuses.
  assert.ok(chat.calls.find(c => c.kind === "stream").tools.includes(MARK.extraTool));
  assertNone(visible(chat.calls), [MARK.obsidianStatus, MARK.gitlabStatus, MARK.mcpStatus], "legacy statuses");
  assertNone(visible(chat.calls), [MARK.personal, MARK.dev, MARK.knowledgePersonal], "legacy request");
  assert.equal(chat.calls.find(c => c.kind === "stream").tools.includes("bot_knowledge_probe"), false);
  const bound = await f.turn(legacy, { threadId: personal, text: "读个人话题" });
  assert.equal(bound.res.error?.code, "permission/denied");
  const history = await legacy.rpc("bot/history", { threadId: personal });
  assert.equal(history.error?.code, "permission/denied");
  const target = await f.turn(legacy, { threadId: personal, text: "x", spaceTarget: SPACES.personal });
  assert.equal(target.res.error?.code, "capability/unavailable");
  for (const [method, args] of [["bot/space/list", { threadId: personal }], ["bot/knowledge/list", { threadId: personal, spaceId: SPACES.personal }]]) {
    const res = await legacy.rpc(method, args);
    assert.equal(res.error?.code, "capability/unavailable", method);
  }
});

test("revoking a space in the signed policy denies in-flight and new requests and clears derived caches", { timeout: 60_000 }, async t => {
  const { f, client, dev, personal } = await twoSpaceTopics(t);
  const before = f.runtime.spaces.policy(f.accountId, f.botId);
  assert.equal(before.bindings.length, 2);

  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const REPLY = "ZQXWINFLIGHTREPLY7";
  const ASKED = "ZQXWINFLIGHTASK7";
  f.model.plan = [];
  f.model.gate = gate;
  f.model.replyText = `迟到回复 ${REPLY}`;
  const res = await client.rpc("bot/turn/send", { requestId: "req_inflight", threadId: dev, text: `长回合 ${ASKED}` });
  assert.equal(res.ok, true, JSON.stringify(res.error));
  // The model call is blocked; revoking the space aborts the turn right away (not on the next chunk).
  await f.resign(state => { state.dev = false; });
  const terminal = await client.waitForFrame(frame => frame.t === "bot/turn/terminal" && frame.turnId === res.value.turnId, 30_000);
  release();
  assert.equal(terminal.status, "failed");
  assert.equal(terminal.error?.code, "permission/denied");
  f.model.gate = null;
  f.model.replyText = "好的。";
  // Neither mastra.sqlite nor the ledger index keeps anything of the revoked turn.
  await new Promise(resolve => setTimeout(resolve, 300));
  const mastra = new DatabaseSync(join(f.dir, "mastra.sqlite"), { readOnly: true });
  const leaked = mastra.prepare("SELECT COUNT(*) AS n FROM mastra_messages WHERE content LIKE ? OR content LIKE ?").get(`%${REPLY}%`, `%${ASKED}%`).n;
  mastra.close();
  assert.equal(leaked, 0, "revoked turn persisted in mastra.sqlite");
  const ledgerDb = new DatabaseSync(join(f.dir, "ledger.sqlite"), { readOnly: true });
  const indexed = ledgerDb.prepare("SELECT COUNT(*) AS n FROM thread_history_index WHERE content LIKE ? OR content LIKE ?").get(`%${REPLY}%`, `%${ASKED}%`).n;
  ledgerDb.close();
  assert.equal(indexed, 0, "revoked turn indexed in the ledger");

  const after = f.runtime.spaces.policy(f.accountId, f.botId);
  assert.notEqual(after, before);
  assert.deepEqual(after.spaces.map(s => s.spaceId), [SPACES.personal]);
  assert.deepEqual(f.port.applied.at(-1).flatMap(p => p.bindings.map(b => b.libraryId)), [LIBS.notion]);

  const again = await f.turn(client, { threadId: dev, text: "再试" });
  assert.equal(again.res.error?.code, "permission/denied");
  const list = await client.rpc("bot/space/list", { threadId: personal });
  assert.deepEqual(list.value.items.map(item => item.spaceId), [SPACES.personal]);
  const knowledge = await client.rpc("bot/knowledge/list", { threadId: personal, spaceId: SPACES.dev });
  assert.equal(knowledge.error?.code, "permission/denied");
  const history = await client.rpc("bot/history", { threadId: dev });
  assert.equal(history.error?.code, "permission/denied");
  // The personal space is untouched.
  const ok = await f.turn(client, { threadId: personal, text: "个人仍可用" });
  assert.equal(ok.terminal.status, "completed", JSON.stringify(ok.terminal.error));
  // Re-granting the space (new revision) shows the topic again, without the revoked turn.
  await f.resign(state => { state.dev = true; state.devRevision += 1; });
  const regranted = await client.rpc("bot/history", { threadId: dev });
  assert.equal(regranted.ok, true, JSON.stringify(regranted.error));
  const regrantedText = JSON.stringify(regranted.value.items);
  assert.ok(regrantedText.includes(MARK.dev));
  assert.equal(regrantedText.includes(REPLY) || regrantedText.includes(ASKED), false);
});

test("memory list, classify, undo and delete round-trip; unclassified memory is never injected", { timeout: 60_000 }, async t => {
  const { f, client, personal } = await twoSpaceTopics(t);
  const legacy = f.ledger.memories.upsert({
    scope: "account", accountId: f.accountId, category: "preference", content: `旧偏好 ${MARK.legacyMemory}`, pinned: true, actor: "user",
  }).item;
  const unclassified = await client.rpc("bot/space/memory/list", { threadId: personal, level: "unclassified" });
  assert.equal(unclassified.ok, true, JSON.stringify(unclassified.error));
  assert.deepEqual(unclassified.value.items.map(item => [item.memoryId, item.legacyLevel]), [[legacy.memoryId, "account"]]);
  const p = await f.turn(client, { threadId: personal, text: "今天怎么安排" });
  assertNone(visible(p.calls), [MARK.legacyMemory], "routed request");

  const classify = await client.rpc("bot/space/memory/classify", {
    threadId: personal, batchId: "batch_1", memoryIds: [legacy.memoryId], targetLevel: "space", spaceId: SPACES.dev,
  });
  assert.equal(classify.ok, true, JSON.stringify(classify.error));
  assert.equal(classify.value.changed, 1);
  const inDev = await client.rpc("bot/space/memory/list", { threadId: personal, level: "space", spaceId: SPACES.dev });
  assert.deepEqual(inDev.value.items.map(item => [item.memoryId, item.spaceId]), [[legacy.memoryId, SPACES.dev]]);
  const inPersonal = await client.rpc("bot/space/memory/list", { threadId: personal, level: "space", spaceId: SPACES.personal });
  assert.deepEqual(inPersonal.value.items, []);

  const undo = await client.rpc("bot/space/memory/undo", { threadId: personal, batchId: "batch_1" });
  assert.equal(undo.ok, true, JSON.stringify(undo.error));
  const back = await client.rpc("bot/space/memory/list", { threadId: personal, level: "unclassified" });
  assert.equal(back.value.total, 1);

  const global = await client.rpc("bot/space/memory/classify", {
    threadId: personal, batchId: "batch_2", memoryIds: [legacy.memoryId], targetLevel: "global", explicitSourceId: "owner_action_1",
  });
  assert.equal(global.ok, true, JSON.stringify(global.error));
  const globals = await client.rpc("bot/space/memory/list", { threadId: personal, level: "global" });
  assert.deepEqual(globals.value.items.map(item => [item.memoryId, item.evidence]), [[legacy.memoryId, "owner_classify"]]);
  const deleted = await client.rpc("bot/space/memory/delete", { threadId: personal, level: "global", memoryId: legacy.memoryId });
  assert.deepEqual(deleted.value, { deleted: true });
  const none = await client.rpc("bot/space/memory/list", { threadId: personal, level: "global" });
  assert.equal(none.value.total, 0);
  // Space memory of a space outside the policy is refused.
  const foreign = await client.rpc("bot/space/memory/list", { threadId: personal, level: "space", spaceId: "space_not_granted" });
  assert.equal(foreign.error?.code, "permission/denied");
});

test("knowledge RPCs reach the port with a node-built session; spaceId cannot widen the grant", { timeout: 60_000 }, async t => {
  const { f, client, dev } = await twoSpaceTopics(t);
  const list = await client.rpc("bot/knowledge/list", { threadId: dev, spaceId: SPACES.personal });
  assert.equal(list.ok, true, JSON.stringify(list.error));
  assert.deepEqual(list.value.items.map(item => item.libraryId), [LIBS.notion]);
  const call = f.port.handled.at(-1);
  assert.equal(call.method, "bot/knowledge/list");
  assert.equal(call.live.spaceId, SPACES.personal);
  assert.equal(call.live.threadId, `manage:${SPACES.personal}`);
  assert.equal(call.live.owner, true);
  assert.equal(call.live.capability, true);
  assert.ok(call.live.bindings.every(binding => binding.spaceId === SPACES.personal && binding.accountId === f.accountId));
  assert.match(call.live.sessionId, /^sess_[0-9a-f]{64}$/);

  const handled = f.port.handled.length;
  const widened = await client.rpc("bot/knowledge/list", { threadId: dev, spaceId: "space_not_granted" });
  assert.equal(widened.error?.code, "permission/denied");
  assert.equal(f.port.handled.length, handled, "port must not be called for an unauthorized space");
});

test("transfer confirm writes once in the same request through the knowledge writer", { timeout: 60_000 }, async t => {
  const { f, client, dev, first } = await twoSpaceTopics(t);
  const prepared = await client.rpc("bot/space/transfer/prepare", {
    threadId: dev, sourceRefs: [{ messageId: `user:${first.d.terminal.turnId}` }], toSpaceId: SPACES.personal,
    targetRef: { libraryId: LIBS.notion, rootRef: "root_a" }, title: "排查方法",
  });
  assert.equal(prepared.ok, true, JSON.stringify(prepared.error));
  assert.equal(prepared.value.preview.fromSpaceId, SPACES.dev);
  const confirm = { threadId: dev, transferId: prepared.value.transferId, digest: prepared.value.digest, decision: "approve" };
  const written = await client.rpc("bot/space/transfer/confirm", confirm);
  assert.deepEqual(written.value, { state: "written" });
  assert.equal(f.port.writes.length, 1);
  assert.equal(f.port.writes[0].text, prepared.value.preview.text);
  const replay = await client.rpc("bot/space/transfer/confirm", confirm);
  assert.equal(replay.error?.code, "permission/denied");
  assert.equal(f.port.writes.length, 1);
  // The personal space forbids egress: no preview at all.
  const back = await client.rpc("bot/space/transfer/prepare", {
    threadId: dev, sourceRefs: [{ messageId: `user:${first.p.terminal.turnId}` }], toSpaceId: SPACES.dev,
    targetRef: { libraryId: LIBS.obsidian, rootRef: "root_a" },
  });
  assert.equal(back.error?.code, "permission/denied");
});
