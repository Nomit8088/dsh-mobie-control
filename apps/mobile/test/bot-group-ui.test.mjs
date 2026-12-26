/**
 * Group chat additions: live tool progress in the transcript, personal-group attachments and memory undo through
 * the route anchor, owner-only collaboration clearing, and reply settings applied after collaboration creation.
 * The store runs against in-memory connections by replacing its dial seams; wire validation stays real.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as yieldImmediate } from "node:timers/promises";
import {
  BOT_CAP_ATTACHMENTS, BOT_CAP_CHAT_FEATURES, BOT_CAP_GROUPS, BOT_CAP_MEMORY, BOT_DEFAULT_LIMITS, BOT_GROUP_MAX_ATTACHMENTS, BotError, b64urlEncode,
} from "@dsh-mobile/protocol";
import { applyGroupFrame } from "../src/store/bot-group-transcript.ts";
import { BotGroupStore, canUndoGroupMemoryEvent, groupSendAttachments } from "../src/store/bot-group-store.ts";

const nodeId = "bn_" + "c".repeat(32);
const accountId = "acc_" + b64urlEncode(new Uint8Array(16).fill(7));
const otherAccount = "acc_" + b64urlEncode(new Uint8Array(16).fill(9));
const generation = { bootId: "boot", connectionGeneration: 1, taskGeneration: 1 };
const groupCaps = { enabled: true, maxGroupsPerAccount: 32, maxBotsPerGroup: 8, maxChainReplies: 5 };
const now = 1_700_000_000_000;

async function waitFor(predicate, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error("Timed out waiting for condition");
}

// ----- Transcript ---------------------------------------------------------------------------------------------

const speaker = { speakerBotId: "writer", botName: "Writer", turnId: "turn_a" };
const chainBase = { groupId: "grp_tools", chainId: "chain_a" };

function runningTurn() {
  return {
    messages: [],
    cursor: { chainId: "chain_a", seq: 2 },
    chain: { chainId: "chain_a", requestId: "req_a", seq: 2, plannedBotIds: ["writer"], queuedBotIds: [], startedAt: now,
      activeTurn: { ...speaker, text: "", confirmations: [] } },
  };
}

const progress = (seq, patch) => ({ t: "bot/group/tool/progress", ...chainBase, ...speaker, seq, toolCallId: "call_1",
  toolName: "web_search", phase: "started", at: now + seq, ...patch });

test("tool progress merges by toolCallId, skips stale or foreign frames and clears with the turn", () => {
  let state = runningTurn();
  state = applyGroupFrame(state, progress(3, { summary: "查询天气" }));
  state = applyGroupFrame(state, progress(4, { toolCallId: "call_2", toolName: "web_read" }));
  state = applyGroupFrame(state, progress(5, { phase: "completed" }));
  assert.deepEqual(state.chain.activeTurn.tools.map(tool => [tool.toolCallId, tool.phase, tool.summary]),
    [["call_1", "completed", "查询天气"], ["call_2", "started", undefined]], "summary survives a later frame without one");
  assert.equal(state.cursor.seq, 5);

  assert.equal(applyGroupFrame(state, progress(5, { phase: "failed" })), state, "duplicate seq is ignored");
  assert.equal(applyGroupFrame(state, progress(4, { phase: "failed" })), state, "older seq is ignored");
  assert.equal(applyGroupFrame(state, progress(6, { turnId: "turn_other" })), state, "other turn is ignored");
  assert.equal(applyGroupFrame(state, progress(6, { speakerBotId: "research" })), state, "other speaker is ignored");
  assert.equal(applyGroupFrame(state, progress(6, { chainId: "chain_other" })), state, "other chain is ignored");

  const message = { groupId: "grp_tools", seq: 1, messageId: "m_writer", senderKind: "bot", senderId: "writer", senderName: "Writer",
    chainId: "chain_a", turnId: "turn_a", text: "完成", createdAt: now };
  const finished = applyGroupFrame(state, { t: "bot/group/turn/terminal", ...chainBase, ...speaker, seq: 6, status: "completed",
    finishedAt: now, queuedBotIds: ["research"], message });
  assert.equal(finished.chain.activeTurn, undefined);
  assert.deepEqual(finished.messages, [message]);

  const next = applyGroupFrame(finished, { t: "bot/group/turn/started", ...chainBase, seq: 7, speakerBotId: "research", botName: "Research",
    turnId: "turn_b", model: "deepseek-chat", queuedBotIds: [], startedAt: now });
  assert.equal(next.chain.activeTurn.tools, undefined, "a new speaker starts without tool activity");
  assert.equal(applyGroupFrame(state, { t: "bot/group/chain/terminal", ...chainBase, seq: 6, status: "completed", finishedAt: now }).chain, null);
});

// ----- Store harness --------------------------------------------------------------------------------------------

function createCache() {
  return {
    getGroups: () => [],
    recordGroup() {},
    retireGroup() {},
    reconcileNodeGroups() {},
    retireBot() {},
  };
}

function createAccount(shared = {}) {
  const owner = { platformId: "plat", platformOrigin: "https://p.example", accountId, loginSessionId: "ls_1", deviceId: "dev_1", deviceKeyFingerprint: "f".repeat(64) };
  return {
    getAuthorizedSession: () => owner,
    currentGeneration: () => generation,
    listBots: async () => ({ ok: true, value: [] }),
    connectBot: async () => { throw new Error("dial is replaced in tests"); },
    ensureBusinessTime: async () => ({ ok: true }),
    sampleTrustedTime: () => ({ now: Date.now(), lastTrustedNow: Date.now(), trusted: true }),
    listSharedBotGroups: async () => ({ ok: true, value: { schemaVersion: 1, canCreate: true, canJoin: true, groups: shared.views?.() ?? [] } }),
    saveSharedBotGroup: async (_registration, input) => shared.save(input),
  };
}

let randomCounter = 0;
const crypto = { randomBytes: async length => new Uint8Array(length).fill(++randomCounter % 250) };

function createStore(shared) {
  const store = new BotGroupStore({ account: createAccount(shared), crypto, cache: createCache(), publicTransport: {} });
  store.reset({ registrationId: "reg_1", epoch: 1 });
  return store;
}

function connection({ botId, caps = [], handle, extra = {} }) {
  let open = true;
  const conn = {
    calls: [],
    generation,
    context: {
      botId, negotiatedCaps: [BOT_CAP_GROUPS, ...caps], groups: groupCaps, authEpoch: { botGrant: 1 },
      limits: { ...BOT_DEFAULT_LIMITS, maxAttachmentChunkBytes: 4 }, ...extra,
    },
    isOpen: () => open,
    close() { open = false; },
    async rpc(method, args) {
      conn.calls.push({ method, args });
      return handle(method, args);
    },
  };
  return conn;
}

function groupRecord(patch) {
  return { groupId: "grp_personal", nodeId, ownerAccountId: accountId, title: "项目群", visibilityMode: "single_account",
    routingMode: "auto", maxChainReplies: 3, quotaMode: "trigger_account", status: "active", revision: 1, createdAt: now, updatedAt: now, ...patch };
}

const bots = [
  { botId: "research", displayName: "研究 Bot", status: "active", ready: true },
  { botId: "writer", displayName: "写作 Bot", status: "active", ready: true },
];

function groupHandler({ record, history = [], extra = () => undefined }) {
  return (method, args) => {
    const custom = extra(method, args);
    if (custom !== undefined) return custom;
    switch (method) {
      case "bot/group/get": return { group: record(), members: bots, latestMessage: null, running: false, activeChain: null };
      case "bot/group/turn/subscribe": return { activeChain: null };
      case "bot/group/history": return { groupId: record().groupId, items: history, nextCursor: null, hasMore: false };
      default: throw new Error(`Unexpected ${method}`);
    }
  };
}

async function openPersonal(t, { caps, extra, history, handle } = {}) {
  const store = createStore();
  t.after(() => store.reset(null));
  const record = () => groupRecord();
  const conn = connection({ botId: "research", caps, extra: { chatFeatures: { webSearch: "enabled", webRead: "enabled", defaultModel: null,
    imageModels: [], attachmentMimeTypes: ["text/plain"] }, memory: { enabled: true, maxPerScope: 100 } },
    handle: groupHandler({ record, history, extra: handle }) });
  let push;
  store.dial = async (_anchor, _signal, onPush, onClosed) => {
    if (onClosed) push = onPush;
    return conn;
  };
  store.setForeground(true);
  store.syncDirectory(
    [{ nodeId, grantEpoch: 1, nodeDisplayName: "节点", presence: "online", bot: { botId: "research" } },
      { nodeId, grantEpoch: 1, nodeDisplayName: "节点", presence: "online", bot: { botId: "writer" } }],
    [{ nodeId, botId: "research", displayName: "研究 Bot", state: "ready" }, { nodeId, botId: "writer", displayName: "写作 Bot", state: "ready" }],
  );
  const target = { nodeId, groupId: "grp_personal" };
  store.open(target, store.getSnapshot().scope);
  await waitFor(() => store.getSnapshot().active?.state === "online");
  return { store, conn, target, push };
}

test("a failed reply chain keeps the message and shows a reply failure while connected", async t => {
  const { store, target, push } = await openPersonal(t);
  const chain = { groupId: target.groupId, chainId: "chain_failed" };
  const message = { ...chain, messageId: "m_saved", seq: 1, senderKind: "account", senderId: accountId,
    senderName: "群主", text: "查项目进展", createdAt: now };
  push({ t: "bot/group/chain/started", ...chain, seq: 1, requestId: "req_failed", plannedBotIds: ["research"],
    startedAt: now, message });
  push({ t: "bot/group/chain/terminal", ...chain, seq: 2, status: "failed", finishedAt: now,
    error: new BotError("turn/failed").toWire() });
  const active = store.getSnapshot().active;
  assert.equal(active.state, "online");
  assert.equal(active.chain, null);
  assert.deepEqual(active.messages, [message]);
  assert.equal(active.notice, "消息已保存，但 Bot 未能完成回复。");
});

// ----- Attachments ----------------------------------------------------------------------------------------------

test("personal groups upload through the anchor connection and send deduplicated attachment refs", async t => {
  const uploads = [];
  const { store, conn, target } = await openPersonal(t, {
    caps: [BOT_CAP_ATTACHMENTS, BOT_CAP_CHAT_FEATURES, BOT_CAP_MEMORY],
    handle(method, args) {
      if (method === "bot/attachment/begin") { uploads.push(args); return { uploadId: args.uploadId }; }
      if (method === "bot/attachment/chunk") return { received: true };
      if (method === "bot/attachment/commit") {
        const begin = uploads.find(item => item.uploadId === args.uploadId);
        return { attachment: { attachmentId: `att_${uploads.length}`, fileName: begin.fileName, mimeType: begin.mimeType, bytes: begin.totalBytes, sha256: begin.sha256 } };
      }
      if (method === "bot/group/turn/send") return { chainId: "chain_send", status: "running", duplicate: false };
      return undefined;
    },
  });
  const active = store.getSnapshot().active;
  assert.deepEqual(active.anchorBot, { botId: "research", displayName: "研究 Bot" });
  assert.deepEqual(active.attachmentPolicy.mimeTypes, ["text/plain"]);
  await assert.rejects(store.uploadAttachment(target, { fileName: "a.png", mimeType: "image/png", bytes: new Uint8Array([1]) }),
    { code: "attachment/mime-not-allowed" });

  const progress = [];
  const ref = await store.uploadAttachment(target, { fileName: "notes.txt", mimeType: "text/plain", bytes: new TextEncoder().encode("hello world"),
    onProgress: sent => progress.push(sent) });
  assert.deepEqual(progress, [4, 8, 11], "chunks follow the anchor connection limit");
  assert.equal(conn.calls.filter(call => call.method === "bot/attachment/chunk").length, 3);

  const cancelled = new AbortController();
  await assert.rejects(store.uploadAttachment(target, { fileName: "later.txt", mimeType: "text/plain", bytes: new Uint8Array([1, 2, 3, 4, 5]),
    signal: cancelled.signal, onProgress: () => cancelled.abort() }), { code: "turn/cancelled" });
  assert.equal(conn.calls.filter(call => call.method === "bot/attachment/commit").length, 1, "the cancelled upload never commits");
  assert.ok(conn.calls.some(call => call.method === "bot/attachment/abort"), "a cancelled upload is aborted on the node");

  assert.equal(await store.send(target, "", [], [ref, ref]), true, "attachment-only send is allowed");
  const sent = conn.calls.find(call => call.method === "bot/group/turn/send");
  assert.equal(sent.args.text, "");
  assert.deepEqual(sent.args.attachments, [ref], "duplicates are removed");

  await waitFor(() => store.getSnapshot().active?.state === "online");
  const stranger = { ...ref, attachmentId: "att_elsewhere" };
  await assert.rejects(store.send(target, "x", [], [stranger]), { code: "attachment/expired" });
  const many = Array.from({ length: BOT_GROUP_MAX_ATTACHMENTS + 1 }, (_, index) => ({ ...ref, attachmentId: `att_many_${index}` }));
  assert.throws(() => groupSendAttachments({}, many), { code: "protocol/args-invalid" });
  assert.throws(() => groupSendAttachments({ shared: true }, [ref]), { code: "permission/denied" });
  assert.deepEqual(groupSendAttachments({}, []), []);
});

// ----- Memory capsule -------------------------------------------------------------------------------------------

const memoryEvent = (eventId, scope, action = "created") => ({ eventId, action, scope, memoryId: `mem_${eventId}`, summary: "偏好中文", at: now });

test("memory undo is limited to account memory or the anchor Bot and uses the anchor connection", async t => {
  const anchorMessage = { groupId: "grp_personal", seq: 1, messageId: "m_research", senderKind: "bot", senderId: "research", senderName: "研究 Bot",
    text: "记住了", createdAt: now, metadata: { memoryEvents: [memoryEvent("ev_bot", "bot"), memoryEvent("ev_acc", "account")] } };
  const otherMessage = { ...anchorMessage, seq: 2, messageId: "m_writer", senderId: "writer", senderName: "写作 Bot",
    metadata: { memoryEvents: [memoryEvent("ev_writer", "bot"), memoryEvent("ev_writer_acc", "account")] } };
  const { store, conn, target } = await openPersonal(t, {
    caps: [BOT_CAP_MEMORY], history: [anchorMessage, otherMessage],
    handle(method, args) {
      if (method === "bot/memory/delete") return { scope: args.scope, memoryId: args.memoryId, deleted: true };
      return undefined;
    },
  });
  const active = () => store.getSnapshot().active;
  const [botEvent, accountEvent] = anchorMessage.metadata.memoryEvents;
  const [writerEvent, writerAccountEvent] = otherMessage.metadata.memoryEvents;
  assert.equal(canUndoGroupMemoryEvent(active(), anchorMessage, botEvent), true);
  assert.equal(canUndoGroupMemoryEvent(active(), anchorMessage, accountEvent), true);
  assert.equal(canUndoGroupMemoryEvent(active(), otherMessage, writerEvent), false, "another speaker's Bot memory is not reachable");
  assert.equal(canUndoGroupMemoryEvent(active(), otherMessage, writerAccountEvent), true);
  assert.equal(canUndoGroupMemoryEvent({ ...active(), shared: true }, anchorMessage, accountEvent), false);
  assert.equal(canUndoGroupMemoryEvent({ ...active(), memoryEnabled: false }, anchorMessage, accountEvent), false);

  await assert.rejects(store.undoMemoryEvent(target, otherMessage.messageId, writerEvent.eventId), { code: "permission/denied" });
  assert.equal(conn.calls.some(call => call.method === "bot/memory/delete"), false);
  await store.undoMemoryEvent(target, anchorMessage.messageId, botEvent.eventId);
  await store.undoMemoryEvent(target, otherMessage.messageId, writerAccountEvent.eventId);
  await store.undoMemoryEvent(target, anchorMessage.messageId, botEvent.eventId);
  assert.deepEqual(conn.calls.filter(call => call.method === "bot/memory/delete").map(call => call.args),
    [{ scope: "bot", memoryId: "mem_ev_bot" }, { scope: "account", memoryId: "mem_ev_writer_acc" }], "repeat undo is a no-op");
  assert.deepEqual(active().undoneMemoryEventIds, ["ev_bot", "ev_writer_acc"]);
});

// ----- Collaboration groups -------------------------------------------------------------------------------------

function sharedView({ owner, groupId = "grp_shared" }) {
  const ownerAccountId = owner ? accountId : otherAccount;
  return {
    groupId, nodeId, ownerAccountId, title: "协作群", groupEpoch: 1, membershipRevision: 1, revision: 1,
    members: [
      { accountId: ownerAccountId, role: "owner", displayName: "群主", accountEpoch: 1, memberEpoch: 1 },
      { accountId: owner ? otherAccount : accountId, role: "member", displayName: "成员", accountEpoch: 1, memberEpoch: 1 },
    ],
    botIds: ["research"], bots: [bots[0]],
  };
}

async function openShared(t, { owner, record, handle, views }) {
  let push = () => {};
  const shared = { views: () => views ?? [sharedView({ owner })], save: () => assert.fail("unexpected save") };
  const store = createStore(shared);
  t.after(() => store.reset(null));
  const conn = connection({ botId: "shared-group", handle: groupHandler({ record, extra: handle }) });
  store.dialShared = async (_view, _signal, onPush) => { push = onPush; return conn; };
  store.setForeground(true);
  await waitFor(() => store.getSnapshot().sharedGroups.length === (views?.length ?? 1));
  return { store, conn, shared, push: frame => push(frame) };
}

test("collaboration clear is owner-only, keeps delete on Gateway and refreshes every member", async t => {
  const target = { nodeId, groupId: "grp_shared", shared: true };
  const sharedRecord = () => groupRecord({ groupId: "grp_shared", ownerAccountId: accountId, visibilityMode: "multi_account", routingMode: "mention_only" });
  let history = [{ groupId: "grp_shared", seq: 1, messageId: "m_1", senderKind: "account", senderId: otherAccount, senderName: "成员", text: "旧消息", createdAt: now }];
  const owner = await openShared(t, { owner: true, record: sharedRecord, handle(method) {
    if (method === "bot/group/history") return { groupId: "grp_shared", items: history, nextCursor: null, hasMore: false };
    if (method === "bot/group/clear") { history = []; return { cleared: true }; }
    return undefined;
  } });
  owner.store.open(target, owner.store.getSnapshot().scope);
  await waitFor(() => owner.store.getSnapshot().active?.state === "online");
  assert.equal(owner.store.getSnapshot().active.messages.length, 1);
  await assert.rejects(owner.store.remove(target, "bot/group/delete"), { code: "permission/denied" });
  await owner.store.remove(target, "bot/group/clear");
  assert.deepEqual(owner.conn.calls.filter(call => call.method === "bot/group/clear").map(call => call.args), [{ groupId: "grp_shared" }]);
  await waitFor(() => owner.store.getSnapshot().active?.state === "online" && owner.store.getSnapshot().active.messages.length === 0);
  assert.equal(owner.conn.calls.some(call => call.method === "bot/group/delete"), false);
  await assert.rejects(owner.store.send(target, "附件", [], [{ attachmentId: "att_1", fileName: "a.txt", mimeType: "text/plain", bytes: 1, sha256: "a".repeat(64) }]),
    { code: "permission/denied" }, "collaboration groups never send attachments");
  await assert.rejects(owner.store.uploadAttachment(target, { fileName: "a.txt", mimeType: "text/plain", bytes: new Uint8Array([1]) }),
    { code: "permission/denied" });

  const memberRecord = () => groupRecord({ groupId: "grp_shared", ownerAccountId: otherAccount, visibilityMode: "multi_account", routingMode: "mention_only" });
  let memberHistory = [{ groupId: "grp_shared", seq: 1, messageId: "m_1", senderKind: "account", senderId: otherAccount, senderName: "群主", text: "旧消息", createdAt: now }];
  const member = await openShared(t, { owner: false, record: memberRecord, handle(method) {
    if (method === "bot/group/history") return { groupId: "grp_shared", items: memberHistory, nextCursor: null, hasMore: false };
    return undefined;
  } });
  member.store.open(target, member.store.getSnapshot().scope);
  await waitFor(() => member.store.getSnapshot().active?.state === "online");
  assert.equal(member.store.getSnapshot().active.sharedRole, "member");
  await assert.rejects(member.store.remove(target, "bot/group/clear"), { code: "permission/denied" });
  assert.equal(member.conn.calls.some(call => call.method === "bot/group/clear"), false);
  memberHistory = [];
  member.push({ t: "bot/group/changed", groupId: "grp_shared", change: "cleared" });
  await waitFor(() => member.store.getSnapshot().active?.state === "online" && member.store.getSnapshot().active.messages.length === 0);
  assert.equal(member.store.getSnapshot().active.retired, undefined, "a clear keeps the member in the group");
});

test("reply settings chosen at creation apply once the new group is online, with explicit failure", async t => {
  const scopeOf = store => store.getSnapshot().scope;
  const view = { ...sharedView({ owner: true, groupId: "grp_new" }) };

  // Success: queued before entering, applied with the runtime revision after hydrate.
  const store = createStore({ views: () => [], save: async () => ({ ok: true, value: view }) });
  t.after(() => store.reset(null));
  let record = groupRecord({ groupId: "grp_new", visibilityMode: "multi_account", routingMode: "mention_only", revision: 4 });
  let failUpdate = false;
  const conn = connection({ botId: "shared-group", handle: groupHandler({ record: () => record, extra(method, args) {
    if (method !== "bot/group/update") return undefined;
    if (failUpdate) throw new BotError("group/conflict");
    assert.equal(args.expectedRevision, record.revision);
    record = { ...record, routingMode: args.routingMode, maxChainReplies: args.maxChainReplies, revision: record.revision + 1 };
    return { group: record, members: bots, latestMessage: null, running: false, activeChain: null };
  } }) });
  store.dialShared = async () => conn;
  store.setForeground(true);
  await waitFor(() => store.getSnapshot().canCreateShared);
  const created = await store.saveShared({ action: "create", nodeId, title: "新协作群", botIds: ["research"] }, scopeOf(store));
  const target = { nodeId: created.nodeId, groupId: created.groupId, shared: true };
  const applied = store.queueSharedReplySettings(target, { routingMode: "all", maxChainReplies: 9 }, scopeOf(store));
  store.open(target, scopeOf(store));
  assert.equal(await applied, true);
  const update = conn.calls.find(call => call.method === "bot/group/update");
  assert.deepEqual(update.args, { groupId: "grp_new", expectedRevision: 4, routingMode: "all", maxChainReplies: groupCaps.maxChainReplies },
    "the count is clamped to the node limit");
  await waitFor(() => store.getSnapshot().active?.summary?.group.routingMode === "all");

  // Matching values settle without an RPC.
  const updates = () => conn.calls.filter(call => call.method === "bot/group/update").length;
  assert.equal(await store.queueSharedReplySettings(target, { routingMode: "all", maxChainReplies: 5 }, scopeOf(store)), true);
  assert.equal(updates(), 1);

  // Failure: the RPC error resolves false so the screen can tell the user.
  failUpdate = true;
  assert.equal(await store.queueSharedReplySettings(target, { routingMode: "auto", maxChainReplies: 2 }, scopeOf(store)), false);

  // Leaving before the connection is online drops the pending settings.
  store.close(target);
  let dialed = false;
  store.dialShared = (_view, signal) => { dialed = true; return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new BotError("transport/internal")))); };
  const pending = store.queueSharedReplySettings(target, { routingMode: "auto", maxChainReplies: 2 }, scopeOf(store));
  store.open(target, scopeOf(store));
  await waitFor(() => dialed);
  assert.equal(store.getSnapshot().active.state, "connecting");
  store.close(target);
  assert.equal(await pending, false);

  // A stale scope is refused immediately, and a reset settles whatever is pending.
  assert.equal(await store.queueSharedReplySettings(target, { routingMode: "auto", maxChainReplies: 2 }, (scopeOf(store) ?? 0) + 1), false);
  const beforeReset = store.queueSharedReplySettings(target, { routingMode: "auto", maxChainReplies: 2 }, scopeOf(store));
  store.reset(null);
  assert.equal(await beforeReset, false);
  await yieldImmediate();
});

test("CET-13: deleting the last personal Bot keeps the group visible offline and reconnects cleanly when a new Bot arrives", async t => {
  const saved = { groupId: "grp_personal", seq: 1, messageId: "m_1", senderKind: "bot", senderId: "research",
    senderName: "研究 Bot", text: "保留的历史记录", createdAt: now };
  let currentMembers = [
    { botId: "research", displayName: "研究 Bot", status: "active", ready: true },
    { botId: "writer", displayName: "写作 Bot", status: "active", ready: true },
  ];
  const { store, target } = await openPersonal(t, {
    history: [saved],
    handle(method) {
      if (method === "bot/group/list") return { items: [{ group: groupRecord(), members: currentMembers, latestMessage: saved, running: false }] };
      if (method === "bot/group/get") return { group: groupRecord(), members: currentMembers, latestMessage: saved, running: false, activeChain: null };
      return undefined;
    },
  });
  store.setHomeVisible(true);
  await waitFor(() => store.getSnapshot().groups.length === 1);
  assert.equal(store.getSnapshot().active.state, "online");
  assert.equal(store.getSnapshot().active.messages[0]?.senderName, "研究 Bot");

  // Delete both personal Bots — no anchor left on this node, but the group must stay visible & offline with readable history.
  store.syncDirectory(
    [],
    [
      { nodeId, botId: "research", displayName: "研究 Bot", state: "deleted" },
      { nodeId, botId: "writer", displayName: "写作 Bot", state: "deleted" },
    ],
  );
  assert.equal(store.getSnapshot().groups.length, 1, "group summary stays visible in memory after deleting last Bot");
  assert.equal(store.getSnapshot().groups[0].running, false);
  assert.equal(store.getSnapshot().groups[0].members.every(m => m.status === "removed" && !m.ready), true);
  assert.equal(store.getSnapshot().active.state, "offline", "open personal group turns offline instead of unavailable");
  assert.equal(store.getSnapshot().active.messages.length, 1, "loaded history remains visible");
  assert.match(store.getSnapshot().active.error ?? "", /历史/);

  // Recreate a same-name Bot (new botId): App reconnects using it as anchor, sees old Bots as removed and new Bot not a member.
  currentMembers = [
    { botId: "research", displayName: "研究 Bot", status: "removed", ready: false },
    { botId: "writer", displayName: "写作 Bot", status: "removed", ready: false },
  ];
  const makeFreshConn = anchor => connection({
    botId: anchor.botId,
    handle: groupHandler({
      record: () => groupRecord(),
      history: [saved],
      extra(method) {
        if (method === "bot/group/list") return { items: [{ group: groupRecord(), members: currentMembers, latestMessage: saved, running: false }] };
        if (method === "bot/group/get") return { group: groupRecord(), members: currentMembers, latestMessage: saved, running: false, activeChain: null };
        return undefined;
      },
    }),
  });
  store.dial = async anchor => makeFreshConn(anchor);
  store.syncDirectory(
    [{ nodeId, grantEpoch: 1, nodeDisplayName: "节点", presence: "online", bot: { botId: "personal_new_same" } }],
    [
      { nodeId, botId: "research", displayName: "研究 Bot", state: "deleted" },
      { nodeId, botId: "writer", displayName: "写作 Bot", state: "deleted" },
      { nodeId, botId: "personal_new_same", displayName: "研究 Bot", state: "ready" },
    ],
  );
  await waitFor(() => store.getSnapshot().active?.state === "online");
  assert.equal(store.getSnapshot().active.groupId, target.groupId);
  assert.equal(store.getSnapshot().active.summary.members.some(m => m.botId === "personal_new_same"), false);
  assert.equal(store.getSnapshot().active.messages[0]?.senderName, "研究 Bot");

  // Account-level revocation must still wipe the group and mark the active route unavailable.
  store.retireAnchor(nodeId, "personal_new_same", "account_disabled");
  assert.equal(store.getSnapshot().groups.length, 0);
  assert.equal(store.getSnapshot().active.state, "unavailable");
  assert.equal(store.getSnapshot().active.messages.length, 0);
});
