import assert from "node:assert/strict";
import test from "node:test";
import { BOT_CAP_CORE, BOT_CAP_THREADS, encodeBotFrame } from "@dsh-mobile/protocol";
import { replyTurnId } from "../src/store/bot-store.ts";
import { createTaskHarness, sha256Hex, waitFor } from "./support/bot-task-harness.mjs";

async function open(t, history = () => []) {
  const h = await createTaskHarness(t, { history, caps: [BOT_CAP_CORE, BOT_CAP_THREADS], markers: {} });
  await h.store.openBot(h.nodeId, h.botId);
  const active = () => h.store.getSnapshot().active;
  assert.equal(active().connectionState, "connected");
  const push = frame => [...h.activeSockets][0].send(encodeBotFrame(frame));
  return { ...h, active, push, revision: () => active().replyBodyRevision ?? 0 };
}

function delta(seq, text, extra = {}) {
  return { t: "bot/turn/delta", turnId: "turn_a", threadId: "thr_main", seq, kind: "text", delta: text, at: Date.now(), ...extra };
}

function terminal(seq, extra = {}) {
  return { t: "bot/turn/terminal", turnId: "turn_a", threadId: "thr_main", requestId: "req_a",
    seq, status: "completed", assistantMessageId: "msg_a", finishedAt: Date.now(), ...extra };
}

test("only a terminal binds its assistant message and same-thread history replacement", async t => {
  const row = { role: "assistant", messageId: "msg_a", text: "相同", createdAt: 1000 };
  const { active, push, store, revision } = await open(t, () => [row, { ...row, messageId: "turn:turn_a" }]);
  const first = active().messages[0];
  push(terminal(1, { text: row.text }));
  await waitFor(() => active().completedTurnId === "turn_a");
  assert.equal(replyTurnId(first), undefined);
  assert.deepEqual(active().messages.map(replyTurnId), ["turn_a", undefined]);
  assert.equal(replyTurnId({ ...active().messages[0] }), undefined);
  assert.equal(revision(), 0);
  assert.ok(await store.selectThread("thr_second"));
  assert.equal(replyTurnId(active().messages[0]), undefined);
  assert.ok(await store.selectThread("thr_main"));
  assert.equal(replyTurnId(active().messages[0]), "turn_a");
  assert.equal(revision(), 0);
});

test("live visible text advances once, preserves raw text and ignores late deltas after a stop", async t => {
  const { active, push, revision } = await open(t);
  push(delta(1, "内部", { kind: "reasoning" }));
  await waitFor(() => active().streaming?.thinking);
  assert.equal(active().streaming.lastSeq, 1);
  assert.doesNotMatch(JSON.stringify(active()), /内部/);
  assert.equal(revision(), 0);
  push(delta(2, " \n"));
  push(delta(3, "正文"));
  push(delta(3, "重复"));
  push(delta(2, "过期"));
  push(delta(4, "跨话题", { threadId: "thr_second" }));
  push(terminal(5, { status: "cancelled" }));
  push(delta(4, "迟到"));
  push(terminal(1, { turnId: "turn_b", assistantMessageId: "msg_b", text: "最终" }));
  await waitFor(() => active().completedTurnId === "turn_b");
  assert.deepEqual(active().messages.map(m => m.text), [" \n正文", "最终"]);
  assert.equal(active().streaming, null);
  assert.equal(revision(), 2);
  push(terminal(1, { turnId: "turn_b", assistantMessageId: "msg_b", text: "最终" }));
  push(delta(1, "草稿", { turnId: "turn_c" }));
  push(terminal(2, { turnId: "turn_c", text: "", status: "failed", error: { code: "transport/internal", message: "失败", retryable: false } }));
  await waitFor(() => active().lastError === "失败");
  assert.equal(active().streaming, null);
  assert.equal(active().messages.length, 2);
  assert.equal(revision(), 3);
  const file = { deliverableId: "file_a", fileName: "a.txt", mimeType: "text/plain", bytes: 1,
    sha256: sha256Hex(Buffer.from("a")), createdAt: Date.now() };
  push(terminal(1, { turnId: "turn_d", assistantMessageId: "msg_d", text: "", deliverables: [file] }));
  await waitFor(() => active().completedTurnId === "turn_d");
  assert.equal(active().messages.at(-1).text, "");
  assert.deepEqual(active().messages.at(-1).deliverables, [file]);
  assert.equal(replyTurnId(active().messages.at(-1)), "turn_d");
  assert.equal(revision(), 3);
});

test("an obsolete terminal cannot clear newer text, and duplicate terminals cannot overwrite it", async t => {
  const { push, active, revision } = await open(t);
  push(delta(3, "甲"));
  push(terminal(2, { text: "过期" }));
  push(delta(4, "乙"));
  push(terminal(5));
  push(terminal(5, { text: "重复" }));
  push(terminal(6, { text: "已结束" }));
  push(terminal(1, { turnId: "turn_b", assistantMessageId: "msg_b", text: "下一轮" }));
  await waitFor(() => active().completedTurnId === "turn_b");
  assert.deepEqual(active().messages.map(m => m.text), ["甲乙", "下一轮"]);
  assert.equal(revision(), 3);
});

test("an obsolete terminal cannot dismiss an approval and another turn's cursor cannot block it", async t => {
  const { active, push, store } = await open(t);
  push(terminal(100, { turnId: "turn_b", assistantMessageId: "msg_b", text: "上轮" }));
  push(delta(1, "待确认"));
  const confirmation = { confirmId: "cfm_a", turnId: "turn_a", toolCallId: "tc_a", toolName: "browser_submit",
    title: "提交", summary: "确认", argsDigest: "a".repeat(64), argsPreview: {}, createdAt: Date.now(), expiresAt: Date.now() + 60_000 };
  push({ t: "bot/confirm/request", turnId: "turn_a", threadId: "thr_main", seq: 3, confirmation });
  push(terminal(2, { text: "旧结果" }));
  await store.refreshThreads();
  assert.equal(active().pendingConfirmations.length, 1);
  assert.equal(active().streaming.text, "待确认");
  push(terminal(4, { text: "完成" }));
  await store.refreshThreads();
  assert.equal(active().pendingConfirmations.length, 0);
  assert.equal(active().messages.at(-1).text, "完成");
});

const a = { turnId: "turn_a", threadId: "thr_main" };
const b = { turnId: "turn_b", threadId: "thr_main" };
const started = turn => ({ ...turn, t: "bot/turn/started", seq: 1, model: "deepseek-chat", startedAt: Date.now(), requestId: `req_${turn.turnId}` });
const request = (turn = a, seq = 3, confirmId = `cfm_${turn.turnId}`) => ({ ...turn, t: "bot/confirm/request", seq,
  confirmation: { confirmId, turnId: turn.turnId, toolCallId: `tc_${confirmId}`, toolName: "browser_submit",
    title: "提交", summary: "确认", argsDigest: "a".repeat(64), argsPreview: {}, createdAt: Date.now(), expiresAt: Date.now() + 60_000 } });
const closed = (seq, turn = a) => ({ ...turn, t: "bot/confirm/closed", seq, confirmId: `cfm_${turn.turnId}`, reason: "declined", at: Date.now() });
const cards = h => h.active().pendingConfirmations.map(e => e.confirmation.confirmId);

async function reconnect(h, handler) {
  const at = h.rpcCalls.length;
  h.setHandler((frame, reply, _error, socket) => {
    if (frame.method !== "bot/turn/subscribe") return false;
    if (handler) handler(reply, event => socket.send(encodeBotFrame(event)));
    else reply({ active: true, lastSeq: frame.args.afterSeq });
    return true;
  });
  await h.store.reconnectActive();
  await h.store.refreshThreads();
  return h.rpcCalls.slice(at).filter(c => c.method === "bot/turn/subscribe").map(c => c.args);
}

for (const [name, replay] of [["control"], ["request", request()], ["closed", closed(4)], ["legacy closed", closed()],
  ["late terminal", terminal(5, { text: "结算" })], ["different thread", terminal(5)]]) {
  test(`B6 reconnect after ${name} keeps B/2 and zero stale approvals`, async t => {
    const h = await open(t);
    const turn = name === "different thread" ? { ...b, threadId: "thr_second" } : b;
    for (const event of [started(a), delta(2, "A"), request()]) h.push(event);
    await h.store.refreshThreads();
    assert.equal(cards(h).length, 1);
    h.push(closed(4));
    if (replay?.t !== "bot/turn/terminal") h.push(terminal(5));
    await h.store.refreshThreads();
    if (turn !== b) assert.ok(await h.store.selectThread(turn.threadId));
    h.push(started(turn));
    h.push(delta(2, "B", turn));
    await h.store.refreshThreads();
    assert.equal(cards(h).length, 0);
    if (replay) h.push(replay);
    await h.store.refreshThreads();
    if (name === "late terminal") assert.equal(h.active().messages.at(-1).text, "结算");
    const count = cards(h).length;
    const stream = h.active().streaming.text;
    const calls = await reconnect(h);
    assert.deepEqual({ count, stream, calls }, { count: 0, stream: "B", calls: [{ ...turn, afterSeq: 2 }] });
  });
}

for (const seq of [4, undefined]) test(`B6 same-turn replay after close ${seq} cannot reopen the card`, async t => {
  const h = await open(t);
  for (const event of [started(a), delta(2, "A"), request(), closed(seq), delta(5, "B"), request()]) h.push(event);
  await h.store.refreshThreads();
  const count = cards(h).length;
  assert.deepEqual([count, await reconnect(h)], [0, [{ ...a, afterSeq: 5 }]]);
});

test("B6 late events settle only their own turn and never take over the next stream", async t => {
  const h = await open(t);
  for (const event of [started(a), delta(2, "A"), request(), started(b), delta(2, "B", b), request(b),
    started(a), delta(4, "late"), { ...a, t: "bot/tool/progress", toolName: "search", toolCallId: "tc_a", phase: "started", seq: 5, at: Date.now() },
    terminal(6, { text: "已结算" })]) h.push(event);
  await h.store.refreshThreads();
  assert.deepEqual(cards(h), ["cfm_turn_b"]);
  assert.equal(h.active().messages.at(-1).text, "已结算");
  assert.equal(h.active().streaming?.text, "B");
  assert.deepEqual(await reconnect(h), [{ ...b, afterSeq: 3 }]);
});

test("B6 delayed subscribe cannot restore a closed card or drop a new stream and its approval", async t => {
  const h = await open(t);
  h.push(started(a));
  h.push(request());
  await h.store.refreshThreads();
  assert.deepEqual(await reconnect(h, (reply, push) => {
    for (const event of [closed(4), started(b), delta(2, "B", b), request(b)]) push(event);
    reply({ active: false, lastSeq: 3, pendingConfirmations: [request().confirmation] });
  }), [{ ...a, afterSeq: 3 }]);
  assert.deepEqual([cards(h), h.active().streaming?.text], [["cfm_turn_b"], "B"]);
  assert.deepEqual(await reconnect(h), [{ ...b, afterSeq: 3 }]);
});

test("B6 authoritative approval snapshot survives replay and omits obsolete requests", async t => {
  const h = await open(t);
  h.push(started(a));
  await h.store.refreshThreads();
  const fresh = request(a, 5, "cfm_fresh");
  const seen = new Set();
  t.after(h.store.subscribe(() => cards(h).forEach(id => seen.add(id))));
  await reconnect(h, (reply, push) => {
    reply({ active: true, lastSeq: 5, pendingConfirmations: [fresh.confirmation] });
    setImmediate(() => { push(request()); push(closed(4)); push(fresh); });
  });
  await h.store.refreshThreads();
  assert.deepEqual([...seen], ["cfm_fresh"]);
  assert.deepEqual(cards(h), ["cfm_fresh"]);
  assert.deepEqual(await reconnect(h), [{ ...a, afterSeq: 5 }]);
});

test("B6 empty snapshot prevents transient approval during buffered replay and permits live approvals", async t => {
  const h = await open(t);
  h.push(started(a));
  await h.store.refreshThreads();
  const seen = new Set();
  t.after(h.store.subscribe(() => cards(h).forEach(id => seen.add(id))));
  await reconnect(h, (reply, push) => {
    reply({ active: true, lastSeq: 4, pendingConfirmations: [] });
    setImmediate(() => { push(request()); push(closed(4)); push(request(a, 5, "cfm_live")); });
  });
  await waitFor(() => cards(h).includes("cfm_live"));
  assert.deepEqual([...seen], ["cfm_live"]);
});

test("B6 multi-device close without seq retires its own card while B is active", async t => {
  const h = await open(t);
  for (const frame of [started(a), request(), started(b), delta(2, "B", b), request(b)]) h.push(frame);
  await h.store.refreshThreads();
  assert.deepEqual(cards(h), ["cfm_turn_a", "cfm_turn_b"]);
  h.push(closed());
  h.push(request(a, 4));
  await h.store.refreshThreads();
  assert.deepEqual(cards(h), ["cfm_turn_b"]);
  assert.deepEqual(await reconnect(h), [{ ...b, afterSeq: 3 }]);
});

for (const outcome of ["accepted", "confirm/already-consumed", "confirm/expired", "confirm/closed", "confirm/not-found"]) {
  test(`B6 ${outcome} without a closed push fences approval replay`, async t => {
    const h = await open(t);
    h.push(request());
    await h.store.refreshThreads();
    h.setHandler((frame, reply, error) => {
      if (frame.method !== "bot/confirm/respond") return false;
      if (outcome === "accepted") reply({ accepted: true });
      else error(outcome, "closed");
      return true;
    });
    assert.equal(await h.store.respondConfirmation("cfm_turn_a", { approved: false }), outcome === "accepted");
    assert.deepEqual(cards(h), []);
    h.push(request());
    await h.store.refreshThreads();
    assert.deepEqual(cards(h), []);
  });
}

test("B6 a different topic cannot advance the visible turn's cursor even with a matching id", async t => {
  const h = await open(t);
  h.push(started(a));
  h.push(delta(2, "A"));
  h.push(delta(10, "wrong", { threadId: "thr_second" }));
  h.push(delta(3, "B"));
  await h.store.refreshThreads();
  assert.deepEqual([h.active().streaming.text, await reconnect(h)], ["AB", [{ ...a, afterSeq: 3 }]]);
});

test("B6 unknown can settle after another turn starts without stealing its cursor", async t => {
  const h = await open(t);
  for (const event of [started(a), request(), terminal(4, { status: "unknown", text: "核对" }),
    started(b), delta(2, "B", b), request(), terminal(5, { text: "已核实" }), request(a, 6)]) h.push(event);
  await h.store.refreshThreads();
  assert.deepEqual(h.active().messages.map(m => m.text), ["已核实"]);
  assert.deepEqual(cards(h), []);
  assert.deepEqual(await reconnect(h), [{ ...b, afterSeq: 2 }]);
});

test("B6 replay across threads settles an outstanding approval without overwriting B", async t => {
  const h = await open(t);
  h.push(started(a));
  h.push(request());
  await h.store.refreshThreads();
  assert.ok(await h.store.selectThread("thr_second"));
  const other = { ...b, threadId: "thr_second" };
  for (const event of [started(other), delta(2, "B", other), started(a), closed(4), request()]) h.push(event);
  await h.store.refreshThreads();
  assert.deepEqual(cards(h), []);
  assert.deepEqual(await reconnect(h), [{ ...other, afterSeq: 2 }]);
});

test("an old started frame cannot rewind the subscription cursor", async t => {
  const { active, push, store, rpcCalls, setHandler } = await open(t);
  push(delta(4, "正文"));
  push({ t: "bot/turn/started", turnId: "turn_a", threadId: "thr_main", requestId: "req_a",
    seq: 1, model: "deepseek-chat", startedAt: Date.now() });
  // The response to a later RPC is an ordered barrier for both pushes.
  await store.refreshThreads();
  assert.equal(active().streaming.text, "正文");
  setHandler((frame, reply) => {
    if (frame.method !== "bot/turn/subscribe") return false;
    reply({ active: true, lastSeq: 4 });
    return true;
  });
  await store.reconnectActive();
  assert.equal(rpcCalls.find(c => c.method === "bot/turn/subscribe").args.afterSeq, 4);
});

test("a newer definitive terminal reconciles an unknown request once without resending", async t => {
  const { active, push, store, rpcCalls, setHandler } = await open(t);
  setHandler((frame, reply) => {
    if (frame.method !== "bot/turn/send") return false;
    reply({ status: "unknown", turnId: "turn_a" });
    return true;
  });
  assert.equal((await store.sendMessage("核实")).code, "turn/result-unknown");
  const requestId = active().inFlightRequest.requestId;
  push(terminal(2, { requestId, status: "unknown" }));
  push(terminal(2, { requestId, text: "重复序号" }));
  await store.refreshThreads();
  assert.equal(active().inFlightRequest?.outcome, "unknown");
  push(terminal(3, { requestId, text: "已核实" }));
  await waitFor(() => active().inFlightRequest === null);
  assert.equal(active().turnRecovery?.status, "completed");
  assert.equal(active().messages.at(-1).text, "已核实");
  assert.equal(rpcCalls.filter(c => c.method === "bot/turn/send").length, 1);
});

test("a settled turn replaces only its trusted provisional row, preserving omitted text and cards", async t => {
  const { active, push, store, revision } = await open(t);
  const file = { deliverableId: "file_a", fileName: "a.txt", mimeType: "text/plain", bytes: 1,
    sha256: sha256Hex(Buffer.from("a")), createdAt: Date.now() };
  for (const [turnId, text, deliverables] of [["rewrite", "final"], ["clear", ""], ["fallback"], ["card", "", [file]]]) {
    push(delta(4, "live", { turnId }));
    push(terminal(5, { turnId, status: "unknown", assistantMessageId: undefined, deliverables }));
    push(terminal(6, { turnId, text, assistantMessageId: `m_${turnId}` }));
  }
  await store.refreshThreads();
  assert.deepEqual(active().messages.map(m => [m.messageId, m.text, replyTurnId(m)]), [
    ["m_rewrite", "final", "rewrite"], ["m_fallback", "live", "fallback"], ["m_card", "", "card"],
  ]);
  assert.deepEqual(active().messages.at(-1).deliverables, [file]);
  assert.equal(revision(), 5);
});

test("buffered deltas and rewritten terminal never notify readers even transiently", async t => {
  const { active, push, revision, store, setHandler } = await open(t);
  push(delta(1, "前"));
  await waitFor(() => active().streaming?.text === "前");
  const revisions = new Set();
  t.after(store.subscribe(() => revisions.add(revision())));
  setHandler((frame, reply, _error, socket) => {
    if (frame.method !== "bot/turn/subscribe") return false;
    reply({ active: true, lastSeq: 3 });
    socket.send(encodeBotFrame(delta(2, "后")));
    socket.send(encodeBotFrame(terminal(3, { text: "权威终帧" })));
    return true;
  });
  await store.reconnectActive();
  await waitFor(() => active().messages[0]?.text === "权威终帧");
  assert.deepEqual([...revisions], [1]);
  assert.equal(active().completedTurnId, null);
  assert.equal(replyTurnId(active().messages[0]), "turn_a");
});

test("subscribe boundary separates buffered text from simultaneous live pushes on a new socket", async t => {
  const { active, push, revision, store, setHandler } = await open(t);
  const serial = active().connectionSerial;
  push(delta(1, "前"));
  await waitFor(() => active().streaming?.text === "前");
  setHandler((frame, reply, _error, socket) => {
    if (frame.method !== "bot/turn/subscribe") return false;
    assert.equal(frame.args.afterSeq, 1);
    socket.send(encodeBotFrame(delta(2, "回放")));
    socket.send(encodeBotFrame(delta(3, "实时")));
    reply({ active: true, lastSeq: 2 });
    return true;
  });
  await store.reconnectActive();
  assert.equal(active().streaming.text, "前回放实时");
  assert.ok(active().connectionSerial > serial);
  assert.equal(revision(), 2);
  push(terminal(4, { text: "改写" }));
  await waitFor(() => active().completedTurnId === "turn_a");
  assert.equal(active().messages[0].text, "改写");
  assert.equal(revision(), 3);
});

test("lease or policy expiry blocks DSH, cached files and late reads before the socket closes", async t => {
  let now = Date.now();
  const { store, nodeId, botId, setHandler, rpcCalls } = await createTaskHarness(t, { storeOptions: { now: () => now } });
  await store.openBot(nodeId, botId);
  const context = store.getSnapshot().active.context;
  assert.equal(store.isCurrentDshConnection(context), true);
  assert.equal(store.isCurrentDeliverableConnection(context), true);
  const bytes = Buffer.from("a");
  setHandler((frame, reply) => {
    if (frame.method !== "bot/deliverable/read") return false;
    const { deliverableId } = frame.args;
    if (deliverableId === "late") now = context.leaseExpiresAt;
    reply({ deliverableId, fileName: "expired.txt", mimeType: "text/plain", bytes: 1,
      sha256: sha256Hex(bytes), offset: 0, length: 1, data: bytes.toString("base64"), eof: true });
    return true;
  });
  assert.equal((await store.readDeliverable("cached")).fileName, "expired.txt");
  const late = await store.readDeliverable("late").catch(error => error.code);
  assert.equal(store.getSnapshot().active.connectionState, "connected");
  const cached = await store.readDeliverable("cached").catch(error => error.code);
  assert.deepEqual([store.isCurrentDshConnection(context), store.isCurrentDeliverableConnection(context), late, cached],
    [false, false, "turn/cancelled", "transport/internal"]);
  await assert.rejects(store.readDeliverable("fresh"), { code: "transport/internal" });
  assert.equal(rpcCalls.filter(c => c.method === "bot/deliverable/read").length, 2);
});

test("deliverable actions require the original authorized connection through save or share", async t => {
  const { store, active, push, nodeId, botId, accountId } = await open(t);
  const original = active().context;
  assert.equal(store.isCurrentDeliverableConnection(original), true);
  assert.equal(store.isCurrentDeliverableConnection({ ...original }), false);
  await store.reconnectActive();
  const current = active().context;
  assert.equal(store.isCurrentDeliverableConnection(original), false);
  assert.equal(store.isCurrentDeliverableConnection(current), true);
  push({ t: "bot/access/revoked", nodeId, botId, accountId, reason: "grant_revoked", at: Date.now() });
  await waitFor(() => active().connectionState === "revoked");
  assert.equal(store.isCurrentDeliverableConnection(current), false);
  await assert.rejects(store.readDeliverable("file_a"), { code: "transport/internal" });
});

test("a late file chunk cannot seed the cache after changing thread or cancelling", async t => {
  const { store, setHandler, dropSockets, active } = await open(t);
  let finish;
  const bytes = Buffer.from("a");
  setHandler((frame, reply) => {
    if (frame.method !== "bot/deliverable/read") return false;
    finish = () => reply({ deliverableId: "file_a", fileName: "a.txt", mimeType: "text/plain", bytes: 1,
      sha256: sha256Hex(bytes), offset: 0, length: 1, data: bytes.toString("base64"), eof: true });
    return true;
  });
  const stale = store.readDeliverable("file_a");
  await waitFor(() => finish);
  assert.ok(await store.selectThread("thr_second"));
  finish();
  await assert.rejects(stale, { code: "turn/cancelled" });
  finish = undefined;
  const fresh = store.readDeliverable("file_a");
  await waitFor(() => finish);
  finish();
  assert.equal((await fresh).byteLength, 1);
  await assert.rejects(store.readDeliverable("file_a", AbortSignal.abort()), { code: "turn/cancelled" });
  dropSockets();
  await waitFor(() => active().connectionState !== "connected");
  await assert.rejects(store.readDeliverable("file_a"), { code: "transport/internal" });
});
