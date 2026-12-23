/**
 * P6/P7 spaces and knowledge in the App store over real WSS: capability fallback, topic binding and temporary
 * spaces, route recording, cache isolation (topic, reconnect, logout, revoke, late responses), owner memory
 * management, knowledge libraries and the cross-space transfer confirmation.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { BOT_CAP_KNOWLEDGE, BOT_CAP_SPACES } from "@dsh-mobile/protocol";
import {
  SPACES_DENIED_TEXT,
  SPACES_TRANSFER_EXPIRED_TEXT,
  SPACES_TRANSFER_STALE_TEXT,
  SPACES_UNKNOWN_TEXT,
  spaceRouteForMessage,
} from "../src/store/bot-spaces.ts";
import { KNOWLEDGE_REASON_TEXT } from "../src/store/bot-knowledge.ts";
import { BOT_CLIENT_CAPS, supportsBotKnowledge, supportsBotSpaces } from "../src/transport/bot-connection.ts";
import { createTaskHarness, waitFor } from "./support/bot-task-harness.mjs";
import {
  LIB_NOTION,
  LIB_OBSIDIAN,
  SPACES_CAPS,
  SPACES_MARKERS,
  SPACE_METHOD,
  SPACE_PERSONAL,
  SPACE_TECH,
  deferred,
  newSpacesState,
  spacesNode,
} from "./support/bot-spaces-node.mjs";

const spaceCalls = h => h.rpcCalls.filter(c => SPACE_METHOD.test(c.method));
const sends = h => h.rpcCalls.filter(c => c.method === "bot/turn/send");
const spacesOf = h => h.store.spaces.getSnapshot();
const knowledgeOf = h => h.store.knowledge.getSnapshot();

async function openSpaces(t, state = newSpacesState(), extra = {}) {
  const h = await createTaskHarness(t, {
    caps: SPACES_CAPS,
    markers: SPACES_MARKERS,
    handle: spacesNode(state),
    history: threadId => state.messages[threadId] ?? [],
    ...extra,
  });
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.connectionState === "connected" && h.store.getSnapshot().active.historyLoaded);
  if (supportsBotSpaces(h.store.getSnapshot().active.context)) await waitFor(() => spacesOf(h).loaded);
  return { h, state };
}

async function send(h, text) {
  const res = await h.store.sendMessage(text);
  assert.equal(res.ok, true, JSON.stringify(res));
  await waitFor(() => h.store.getSnapshot().active.inFlightRequest === null && h.store.getSnapshot().active.streaming === null);
  return res;
}

// ---------------------------------------------------------------------------
// Negotiation
// ---------------------------------------------------------------------------

test("client advertises spaces and knowledge; support needs the context marker and the negotiated cap", () => {
  assert.ok(BOT_CLIENT_CAPS.includes(BOT_CAP_SPACES));
  assert.ok(BOT_CLIENT_CAPS.includes(BOT_CAP_KNOWLEDGE));
  const ctx = { negotiatedCaps: SPACES_CAPS, spaces: true, knowledge: true };
  assert.equal(supportsBotSpaces(ctx), true);
  assert.equal(supportsBotKnowledge(ctx), true);
  assert.equal(supportsBotSpaces({ ...ctx, spaces: undefined }), false, "echoed cap without marker");
  assert.equal(supportsBotSpaces({ ...ctx, negotiatedCaps: SPACES_CAPS.filter(c => c !== BOT_CAP_SPACES) }), false);
  assert.equal(supportsBotKnowledge({ ...ctx, knowledge: undefined }), false);
  assert.equal(supportsBotKnowledge({ ...ctx, spaces: undefined }), false, "knowledge requires spaces");
  assert.equal(supportsBotKnowledge({ ...ctx, negotiatedCaps: SPACES_CAPS.filter(c => c !== BOT_CAP_KNOWLEDGE) }), false);
  assert.equal(supportsBotSpaces(null), false);
});

for (const [name, extra] of [
  ["old node without the caps", { caps: SPACES_CAPS.filter(c => c !== BOT_CAP_SPACES && c !== BOT_CAP_KNOWLEDGE), markers: {} }],
  ["node echoing the caps without markers", { markers: {} }],
]) {
  test(`${name}: plain chat unchanged, zero space RPCs and no spaceTarget`, async t => {
    const { h } = await openSpaces(t, newSpacesState(), extra);
    assert.equal(spacesOf(h).supported, false);
    assert.equal(knowledgeOf(h).supported, false);
    const results = [
      await h.store.spaces.list(),
      h.store.spaces.choose(SPACE_PERSONAL),
      await h.store.spaces.loadMemory("unclassified"),
      await h.store.spaces.resolve("user:turn_old"),
      await h.store.spaces.prepareTransfer({ sourceRefs: [{ messageId: "user:turn_old" }], toSpaceId: SPACE_PERSONAL, targetRef: { libraryId: LIB_NOTION, rootRef: "r_1" } }),
      await h.store.knowledge.list(SPACE_PERSONAL),
    ];
    for (const res of results) assert.equal(res.ok, false);
    await send(h, "你好");
    assert.equal(Object.hasOwn(sends(h)[0].args, "spaceTarget"), false);
    assert.deepEqual(spaceCalls(h), []);
  });
}

// ---------------------------------------------------------------------------
// Topic routing
// ---------------------------------------------------------------------------

test("an empty topic binds the chosen space with its first message; later messages carry no spaceTarget", async t => {
  const { h, state } = await openSpaces(t);
  assert.deepEqual(spaceCalls(h).map(c => [c.method, c.args]), [["bot/space/list", { threadId: "thr_main" }]]);
  const created = await h.store.createThread("健身");
  await waitFor(() => spacesOf(h).threadId === created.threadId && spacesOf(h).loaded);
  assert.equal(h.store.spaces.bindable(created.threadId), true);
  const chosen = h.store.spaces.choose(SPACE_PERSONAL);
  assert.deepEqual(chosen.value, { threadId: created.threadId, spaceId: SPACE_PERSONAL, mode: "bind" });

  await send(h, "明天的健身计划");
  assert.equal(sends(h)[0].args.spaceTarget, SPACE_PERSONAL);
  assert.equal(sends(h)[0].args.threadId, created.threadId);
  await waitFor(() => spacesOf(h).threadRoutes[created.threadId]?.spaceId === SPACE_PERSONAL);
  assert.equal(spacesOf(h).selection, null, "binding choice consumed");
  assert.equal(h.store.spaces.threadSpace(created.threadId).item.kind, "personal");
  assert.deepEqual(state.bindings[created.threadId], { spaceId: SPACE_PERSONAL, contextId: created.threadId });

  await send(h, "继续");
  assert.equal(Object.hasOwn(sends(h)[1].args, "spaceTarget"), false);
  assert.equal(h.store.spaces.bindable(created.threadId), false);
});

test("a temporary space applies to one message only and never changes the topic's primary space", async t => {
  const state = newSpacesState({ bindings: { thr_main: { spaceId: SPACE_TECH, contextId: "thr_main" } } });
  const { h } = await openSpaces(t, state);
  await send(h, "研发问题");
  await waitFor(() => spacesOf(h).threadRoutes.thr_main?.spaceId === SPACE_TECH);
  assert.equal(Object.hasOwn(sends(h)[0].args, "spaceTarget"), false);

  assert.equal(h.store.spaces.choose(SPACE_PERSONAL).value.mode, "temporary");
  const res = await send(h, "把健身计划记到个人库");
  assert.equal(sends(h)[1].args.spaceTarget, SPACE_PERSONAL);
  await waitFor(() => spacesOf(h).turnRoutes[res.turnId]);
  const route = spacesOf(h).turnRoutes[res.turnId];
  assert.equal(route.mode, "temporary");
  assert.equal(route.spaceId, SPACE_PERSONAL);
  assert.match(route.contextId, /^ctx_/);
  assert.equal(spacesOf(h).threadRoutes.thr_main.spaceId, SPACE_TECH, "primary unchanged");
  assert.equal(spaceRouteForMessage(spacesOf(h), `user:${res.turnId}`).mode, "temporary");
  assert.equal(h.store.spaces.messageRoute(`assistant:${res.turnId}`).spaceId, SPACE_PERSONAL);
  assert.equal(spacesOf(h).selection, null);

  await send(h, "继续研发");
  assert.equal(Object.hasOwn(sends(h)[2].args, "spaceTarget"), false);
  // Choosing the primary space clears the choice instead of sending a redundant target.
  assert.equal(h.store.spaces.choose(SPACE_TECH).value, null);
});

test("two empty topics of one Bot bind different spaces and record each route separately", async t => {
  const { h } = await openSpaces(t);
  const personal = await h.store.createThread("个人");
  await waitFor(() => spacesOf(h).threadId === personal.threadId && spacesOf(h).loaded);
  h.store.spaces.choose(SPACE_PERSONAL);
  await send(h, "个人");
  const tech = await h.store.createThread("研发");
  await waitFor(() => spacesOf(h).threadId === tech.threadId && spacesOf(h).loaded);
  h.store.spaces.choose(SPACE_TECH);
  await send(h, "研发");
  await waitFor(() => spacesOf(h).threadRoutes[tech.threadId]);
  assert.equal(spacesOf(h).threadRoutes[personal.threadId].spaceId, SPACE_PERSONAL, "routes of other topics are kept");
  assert.equal(spacesOf(h).threadRoutes[tech.threadId].spaceId, SPACE_TECH);
  assert.deepEqual(sends(h).map(c => [c.args.threadId, c.args.spaceTarget]), [[personal.threadId, SPACE_PERSONAL], [tech.threadId, SPACE_TECH]]);
  // Every space call names the topic it was issued on.
  for (const call of spaceCalls(h)) assert.ok([personal.threadId, tech.threadId, "thr_main"].includes(call.args.threadId));
});

test("resolve offers choices on an unbound topic and never resolves phone echoes; labels are compare-and-set", async t => {
  const { h, state } = await openSpaces(t);
  assert.equal((await h.store.spaces.resolve("local:req_x")).ok, false, "phone echoes are never resolved");
  const choose = await h.store.spaces.resolve("user:turn_old");
  assert.equal(choose.value.mode, "choose");

  const ok = await h.store.spaces.configureLabel(SPACE_PERSONAL, "  生活  ");
  assert.equal(ok.ok, true);
  assert.deepEqual(spaceCalls(h).at(-1).args, { threadId: "thr_main", spaceId: SPACE_PERSONAL, label: "生活", expectedRevision: 0 });
  assert.equal(spacesOf(h).items.find(i => i.spaceId === SPACE_PERSONAL).labelRevision, 1);
  state.items.find(i => i.spaceId === SPACE_TECH).labelRevision = 5; // changed elsewhere
  const conflict = await h.store.spaces.configureLabel(SPACE_TECH, "新名");
  assert.equal(conflict.ok, false);
  assert.match(conflict.message, /别名已在其他地方修改/);
  await waitFor(() => spacesOf(h).items.find(i => i.spaceId === SPACE_TECH).labelRevision === 5, 2_000);
});

// ---------------------------------------------------------------------------
// Isolation
// ---------------------------------------------------------------------------

test("scope denial wipes space and knowledge caches; later sends carry no target", async t => {
  const { h, state } = await openSpaces(t);
  await h.store.spaces.loadMemory("unclassified");
  await h.store.knowledge.list(SPACE_PERSONAL);
  h.store.spaces.choose(SPACE_PERSONAL);
  assert.ok(knowledgeOf(h).spaces[SPACE_PERSONAL]);
  state.denied = true;
  const res = await h.store.spaces.loadMemory("global");
  assert.equal(res.code, "permission/denied");
  assert.equal(spacesOf(h).error, SPACES_DENIED_TEXT);
  assert.deepEqual(spacesOf(h).items, []);
  assert.deepEqual(spacesOf(h).memory.lists, {});
  assert.equal(spacesOf(h).selection, null);
  assert.deepEqual(knowledgeOf(h).spaces, {});
  const { PRIVATE_CHAT_V2 } = await import("../src/chat/private-chat-variant.ts");
  if (PRIVATE_CHAT_V2) {
    assert.equal((await h.store.sendMessage("不得降级成普通消息")).code, "permission/denied");
    assert.equal(sends(h).length, 0);
  }
  state.denied = false;
  if (PRIVATE_CHAT_V2) assert.equal((await h.store.spaces.list()).ok, true);
  await send(h, "继续");
  assert.equal(Object.hasOwn(sends(h)[0].args, "spaceTarget"), false);
});

test("a refused spaceTarget on send wipes the space caches and the choice", async t => {
  const { h, state } = await openSpaces(t);
  await h.store.spaces.loadMemory("global");
  h.store.spaces.choose(SPACE_PERSONAL);
  state.denySpaceTarget = true;
  const res = await h.store.sendMessage("个人");
  assert.equal(res.ok, false);
  assert.equal(res.code, "permission/denied");
  assert.equal(sends(h)[0].args.spaceTarget, SPACE_PERSONAL);
  assert.equal(spacesOf(h).error, SPACES_DENIED_TEXT);
  assert.equal(spacesOf(h).selection, null);
  assert.deepEqual(spacesOf(h).memory.lists, {});
});

test("knowledge scope denial also wipes the space caches; provider reasons do not", async t => {
  const { h, state } = await openSpaces(t);
  await h.store.knowledge.list(SPACE_TECH);
  state.failNext = { method: "bot/knowledge/query", code: "permission/denied", message: "knowledge/rate-limited" };
  const limited = await h.store.knowledge.query(SPACE_TECH, LIB_OBSIDIAN, { query: "排查" });
  assert.equal(limited.code, "knowledge/rate-limited");
  assert.equal(limited.message, KNOWLEDGE_REASON_TEXT["rate-limited"]);
  assert.equal(spacesOf(h).items.length, 2, "provider failure keeps the spaces");
  state.failNext = { method: "bot/knowledge/sync", code: "permission/denied", message: "scope/denied" };
  assert.equal((await h.store.knowledge.sync(SPACE_TECH, LIB_OBSIDIAN)).code, "permission/denied");
  assert.deepEqual(spacesOf(h).items, []);
  assert.deepEqual(knowledgeOf(h).spaces, {});
});

test("late responses after a topic switch or reconnect are dropped and the caches cleared", async t => {
  const { h, state } = await openSpaces(t);
  const gate = deferred();
  state.hold = { method: "bot/space/memory/list", release: gate.promise };
  const pending = h.store.spaces.loadMemory("unclassified");
  await waitFor(() => spaceCalls(h).some(c => c.method === "bot/space/memory/list"));
  await h.store.selectThread("thr_second");
  await waitFor(() => spacesOf(h).threadId === "thr_second");
  gate.resolve();
  assert.equal((await pending).code, "turn/cancelled");
  assert.deepEqual(spacesOf(h).memory.lists, {}, "late list never lands in the new topic");

  await h.store.spaces.loadMemory("global");
  assert.ok(spacesOf(h).memory.lists.global);
  const gate2 = deferred();
  state.hold = { method: "bot/space/memory/list", release: gate2.promise };
  const late = h.store.spaces.loadMemory("unclassified");
  await waitFor(() => spaceCalls(h).filter(c => c.method === "bot/space/memory/list").length === 3);
  const before = spacesOf(h).connKey;
  await h.store.reconnectActive();
  await waitFor(() => spacesOf(h).connKey !== null && spacesOf(h).connKey !== before && spacesOf(h).loaded);
  gate2.resolve();
  assert.equal((await late).ok, false);
  assert.deepEqual(spacesOf(h).memory.lists, {}, "reconnect clears memory lists");
});

test("logout and account switch reset spaces, knowledge and Gateway policy state synchronously", async t => {
  const { h } = await openSpaces(t);
  await h.store.knowledge.list(SPACE_PERSONAL);
  h.store.invalidate();
  assert.equal(spacesOf(h).connKey, null);
  assert.equal(spacesOf(h).items.length, 0);
  assert.equal(knowledgeOf(h).connKey, null);
  assert.deepEqual(knowledgeOf(h).spaces, {});
  assert.equal(h.store.spacePolicies.getSnapshot().target, null);

  const { h: h2 } = await openSpaces(t);
  h2.replaceLogin();
  h2.store.syncSession();
  assert.equal(spacesOf(h2).connKey, null);
  assert.equal((await h2.store.spaces.list()).ok, false);
});

test("socket loss detaches; disconnected calls fail without RPC", async t => {
  const { h } = await openSpaces(t);
  h.dropSockets();
  await waitFor(() => h.store.getSnapshot().active?.connectionState === "offline");
  assert.equal(spacesOf(h).connKey, null);
  const before = h.rpcCalls.length;
  assert.equal((await h.store.spaces.loadMemory("global")).ok, false);
  assert.equal(h.rpcCalls.length, before);
});

// ---------------------------------------------------------------------------
// Owner memory management
// ---------------------------------------------------------------------------

test("three memory lists, batch preview with exact entries, classification into a space, idempotent undo", async t => {
  const { h, state } = await openSpaces(t);
  const s = h.store.spaces;
  for (const [level, spaceId] of [["global"], ["space", SPACE_TECH], ["unclassified"]]) {
    const res = await s.loadMemory(level, spaceId);
    assert.equal(res.ok, true);
  }
  const listArgs = spaceCalls(h).filter(c => c.method === "bot/space/memory/list").map(c => c.args);
  assert.deepEqual(listArgs, [
    { threadId: "thr_main", level: "global", limit: 100 },
    { threadId: "thr_main", level: "space", spaceId: SPACE_TECH, limit: 100 },
    { threadId: "thr_main", level: "unclassified", limit: 100 },
  ]);
  assert.equal(s.memoryList("unclassified").items.length, 3);
  assert.equal(s.memoryList("space", SPACE_TECH).items[0].memoryId, "s_1");

  assert.equal((await s.previewClassify({ level: "space", spaceId: SPACE_TECH })).ok, false, "nothing selected");
  s.toggleMemory("u_1");
  s.toggleMemory("u_2");
  s.toggleMemory("nope");
  assert.deepEqual(spacesOf(h).memory.selected, ["u_1", "u_2"]);
  const preview = await s.previewClassify({ level: "space", spaceId: SPACE_TECH });
  assert.deepEqual(preview.value.entries.map(e => e.memoryId), ["u_1", "u_2"]);
  assert.equal(preview.value.ownerActionId, undefined);
  const before = h.rpcCalls.length;
  assert.equal((await s.confirmClassify(preview.value.batchId)).code, "confirmation/required");
  assert.equal((await s.confirmClassify("mb_other", { confirmed: true })).ok, false);
  assert.equal(h.rpcCalls.length, before, "preview and refusals are zero-RPC");

  const done = await s.confirmClassify(preview.value.batchId, { confirmed: true });
  assert.equal(done.ok, true);
  const classify = spaceCalls(h).find(c => c.method === "bot/space/memory/classify");
  assert.deepEqual(classify.args, { threadId: "thr_main", batchId: preview.value.batchId, memoryIds: ["u_1", "u_2"], targetLevel: "space", spaceId: SPACE_TECH });
  assert.equal(done.value.changed, 2);
  await waitFor(() => s.memoryList("unclassified")?.items.length === 1 && s.memoryList("space", SPACE_TECH)?.items.length === 3);
  assert.deepEqual(spacesOf(h).memory.selected, []);

  const undo = await s.undoBatch(preview.value.batchId);
  assert.equal(undo.ok, true);
  assert.equal(undo.value.undone, true);
  const undoCalls = () => spaceCalls(h).filter(c => c.method === "bot/space/memory/undo");
  assert.deepEqual(undoCalls()[0].args, { threadId: "thr_main", batchId: preview.value.batchId });
  assert.equal((await s.undoBatch(preview.value.batchId)).ok, true);
  assert.equal(undoCalls().length, 1, "an undone batch is not sent again");
  await waitFor(() => s.memoryList("unclassified")?.items.length === 3);
  assert.equal(state.batches.get(preview.value.batchId).undone, true);
});

test("promotion to global carries the owner action ID; a lost response re-sends the same batch", async t => {
  const { h, state } = await openSpaces(t);
  const s = h.store.spaces;
  await s.loadMemory("unclassified");
  s.selectMemories(["u_3", "u_3", "zzz"]);
  assert.deepEqual(spacesOf(h).memory.selected, ["u_3"]);
  const preview = await s.previewClassify({ level: "global" });
  assert.match(preview.value.ownerActionId, /^own_/);
  state.failNext = { method: "bot/space/memory/classify", code: "transport/idle-timeout", message: "lost" };
  const lost = await s.confirmClassify(preview.value.batchId, { confirmed: true });
  assert.equal(lost.message, SPACES_UNKNOWN_TEXT);
  assert.equal(spacesOf(h).memory.preview.unknown, true);
  const again = await s.confirmClassify(preview.value.batchId, { confirmed: true });
  assert.equal(again.ok, true);
  const calls = spaceCalls(h).filter(c => c.method === "bot/space/memory/classify").map(c => c.args);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], calls[1], "same batchId and explicitSourceId on retry");
  assert.deepEqual(calls[0], { threadId: "thr_main", batchId: preview.value.batchId, memoryIds: ["u_3"], targetLevel: "global", explicitSourceId: preview.value.ownerActionId });
});

test("a target space revision change invalidates the preview; delete needs confirmation", async t => {
  const { h, state } = await openSpaces(t);
  const s = h.store.spaces;
  await s.loadMemory("unclassified");
  await s.loadMemory("global");
  s.toggleMemory("u_1");
  const preview = await s.previewClassify({ level: "space", spaceId: SPACE_TECH });
  state.items.find(i => i.spaceId === SPACE_TECH).revision = 2;
  await s.list();
  assert.equal(spacesOf(h).memory.preview, null);
  assert.equal((await s.confirmClassify(preview.value.batchId, { confirmed: true })).ok, false);
  assert.equal(spaceCalls(h).some(c => c.method === "bot/space/memory/classify"), false);

  const entry = s.memoryList("global").items[0];
  assert.equal((await s.deleteMemory(entry)).code, "confirmation/required");
  assert.equal((await s.deleteMemory({ ...entry, level: "unclassified" }, { confirmed: true })).ok, false);
  const deleted = await s.deleteMemory(entry, { confirmed: true });
  assert.equal(deleted.value, true);
  assert.deepEqual(spaceCalls(h).at(-1).args, { threadId: "thr_main", level: "global", memoryId: "g_1" });
  assert.equal(s.memoryList("global").items.length, 0);
});

// ---------------------------------------------------------------------------
// Knowledge libraries
// ---------------------------------------------------------------------------

test("Notion connect returns the authUrl, foreground re-reads the view; roots are paged and selected with expectedRevision", async t => {
  const { h, state } = await openSpaces(t);
  const k = h.store.knowledge;
  const listed = await k.list(SPACE_PERSONAL);
  assert.equal(listed.value[0].state, "unconnected");
  const connect = await k.connect(SPACE_PERSONAL, LIB_NOTION);
  assert.match(connect.value.authUrl, /^https:\/\//);
  assert.deepEqual(knowledgeOf(h).pendingAuth, { spaceId: SPACE_PERSONAL, libraryId: LIB_NOTION });

  state.libraries[SPACE_PERSONAL][0] = { ...state.libraries[SPACE_PERSONAL][0], state: "awaiting_roots", reason: "select-roots" };
  h.store.setForeground(false);
  h.store.setForeground(true);
  await waitFor(() => knowledgeOf(h).pendingAuth === null);
  assert.equal(k.library(SPACE_PERSONAL, LIB_NOTION).state, "awaiting_roots");
  assert.deepEqual(spaceCalls(h).filter(c => c.method === "bot/knowledge/connection").map(c => c.args.action), ["connect", "view"]);

  await k.loadRoots(SPACE_PERSONAL, LIB_NOTION);
  assert.equal(knowledgeOf(h).roots.nextCursor, "page2");
  await k.loadRoots(SPACE_PERSONAL, LIB_NOTION, { more: true });
  assert.deepEqual(knowledgeOf(h).roots.items.map(r => r.rootId), ["r_1", "r_2", "r_3"]);
  assert.equal(spaceCalls(h).filter(c => c.method === "bot/knowledge/roots").at(-1).args.cursor, "page2");
  assert.equal((await k.selectRoots(SPACE_PERSONAL, LIB_NOTION)).ok, false, "no default whole-workspace selection");
  k.toggleRoot("r_1");
  k.toggleRoot("r_3");
  const selected = await k.selectRoots(SPACE_PERSONAL, LIB_NOTION);
  assert.equal(selected.value.state, "ready");
  assert.deepEqual(spaceCalls(h).find(c => c.method === "bot/knowledge/roots/select").args, {
    threadId: "thr_main", spaceId: SPACE_PERSONAL, libraryId: LIB_NOTION, rootIds: ["r_1", "r_3"], expectedRevision: 1,
  });
  assert.equal(k.library(SPACE_PERSONAL, LIB_NOTION).revision, 2);

  assert.equal((await k.disconnect(SPACE_PERSONAL, LIB_NOTION)).code, "confirmation/required");
  const disconnected = await k.disconnect(SPACE_PERSONAL, LIB_NOTION, { confirmed: true });
  assert.equal(disconnected.value.state, "unconnected");
});

test("Obsidian sync and query; template cancel writes nothing, approve needs confirmation", async t => {
  const { h, state } = await openSpaces(t);
  const k = h.store.knowledge;
  await k.list(SPACE_TECH);
  assert.equal(k.library(SPACE_TECH, LIB_OBSIDIAN).state, "stale");
  const synced = await k.sync(SPACE_TECH, LIB_OBSIDIAN);
  assert.equal(synced.value.status, "updated");
  assert.equal(k.library(SPACE_TECH, LIB_OBSIDIAN).lastSyncedAt, 9_000);
  const query = await k.query(SPACE_TECH, LIB_OBSIDIAN, { query: " 排查方法 " });
  assert.equal(query.value.freshness, "stale");
  assert.equal(spaceCalls(h).find(c => c.method === "bot/knowledge/query").args.query, "排查方法");

  await k.list(SPACE_PERSONAL);
  const preview = await k.previewTemplate(SPACE_PERSONAL, LIB_NOTION, "r_1", "inbox");
  assert.equal(preview.value.title, "收集箱");
  assert.equal(knowledgeOf(h).template.preview.text, "# 收集箱\n- 待整理");
  assert.equal((await k.confirmTemplate(preview.value.previewId, "approve")).code, "confirmation/required");
  const cancelled = await k.confirmTemplate(preview.value.previewId, "cancel");
  assert.equal(cancelled.value.state, "cancelled");
  assert.deepEqual(state.writes, [], "cancel creates nothing");
  assert.equal((await k.confirmTemplate(preview.value.previewId, "approve", { confirmed: true })).ok, false, "a decided preview is not reused");

  const second = await k.previewTemplate(SPACE_PERSONAL, LIB_NOTION, "r_1", "plans");
  const written = await k.confirmTemplate(second.value.previewId, "approve", { confirmed: true });
  assert.equal(written.value.pageId, "page_new");
  assert.deepEqual(state.writes, [{ kind: "template", previewId: second.value.previewId }]);
});

test("knowledge views are keyed by the space revision", async t => {
  const { h, state } = await openSpaces(t);
  await h.store.knowledge.list(SPACE_TECH);
  assert.ok(h.store.knowledge.libraries(SPACE_TECH));
  state.items.find(i => i.spaceId === SPACE_TECH).revision = 3;
  await h.store.spaces.list();
  assert.equal(h.store.knowledge.libraries(SPACE_TECH), null, "a changed grant hides the old reading");
});

// ---------------------------------------------------------------------------
// Cross-space transfer
// ---------------------------------------------------------------------------

test("transfer confirmation sends the digest verbatim; a replaced or expired preview needs a new prepare", async t => {
  const { h, state } = await openSpaces(t);
  const s = h.store.spaces;
  const request = { sourceRefs: [{ messageId: "user:turn_old", excerpt: "排查方法" }], toSpaceId: SPACE_PERSONAL, targetRef: { libraryId: LIB_NOTION, rootRef: "r_1" }, title: "排查笔记" };
  assert.equal((await s.prepareTransfer({ ...request, sourceRefs: [{ messageId: "local:req_1" }] })).ok, false);
  const first = await s.prepareTransfer(request);
  assert.equal(first.value.preview.text, "排查方法");
  assert.equal(first.value.preview.bytes, Buffer.byteLength("排查笔记排查方法"));
  assert.equal((await s.confirmTransfer(first.value.transferId, "approve")).code, "confirmation/required");

  const second = await s.prepareTransfer({ ...request, targetRef: { libraryId: LIB_NOTION, rootRef: "r_2" } });
  const before = h.rpcCalls.length;
  const stale = await s.confirmTransfer(first.value.transferId, "approve", { confirmed: true });
  assert.equal(stale.message, SPACES_TRANSFER_STALE_TEXT);
  assert.equal(h.rpcCalls.length, before, "old confirmation refused locally");

  const done = await s.confirmTransfer(second.value.transferId, "approve", { confirmed: true });
  assert.equal(done.value.state, "written");
  assert.deepEqual(spaceCalls(h).find(c => c.method === "bot/space/transfer/confirm").args, {
    threadId: "thr_main", transferId: second.value.transferId, digest: second.value.digest, decision: "approve",
  });
  assert.equal((await s.confirmTransfer(second.value.transferId, "approve", { confirmed: true })).ok, false, "decided once");
  assert.deepEqual(state.writes, [{ kind: "transfer", transferId: second.value.transferId }]);

  state.transferExpiresAt = Date.now() + 30;
  const short = await s.prepareTransfer(request);
  await new Promise(resolve => setTimeout(resolve, 60));
  const count = h.rpcCalls.length;
  const expired = await s.confirmTransfer(short.value.transferId, "reject");
  assert.equal(expired.message, SPACES_TRANSFER_EXPIRED_TEXT);
  assert.equal(h.rpcCalls.length, count);
  assert.equal(spacesOf(h).transfer.state, "expired");

  delete state.transferExpiresAt;
  const third = await s.prepareTransfer(request);
  const rejected = await s.confirmTransfer(third.value.transferId, "reject");
  assert.equal(rejected.value.state, "rejected");
  assert.equal(state.writes.length, 1, "reject writes nothing");
});
