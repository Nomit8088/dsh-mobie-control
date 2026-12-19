import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { BOT_CAP_COORD_VIEW, BOT_CAP_PENDING_DISPATCH, BOT_CAP_CORE, BOT_CAP_DSH_DISPATCH, BOT_CAP_THREADS,
  BotError, encodeBotFrame } from "@dsh-mobile/protocol";
import { BotCoordStore } from "../src/store/bot-coord.ts";
import { createTaskHarness, HOST_1, waitFor } from "./support/bot-task-harness.mjs";

const caps = [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_DSH_DISPATCH, BOT_CAP_COORD_VIEW, BOT_CAP_PENDING_DISPATCH];
const markers = { dshDispatch: true, coordView: true, pendingDispatch: true };
const row = { confirmId: "confirm1", turnId: "turn1", toolCallId: "call1", argsDigest: "a".repeat(64), revision: 1,
  expiresAt: Date.now() + 60_000, preview: { title: "原请求", summary: "摘要", action: "create_and_send", hostId: HOST_1,
    hostName: "甲", workspaceName: "开发", instruction: "检查首页" } };
const goal = { goalId: "goal1", title: "核对首页", revision: 1, originThreadId: "thr_main", updatedAt: 1, hold: false };
const event = seq => ({ eventId: `event${seq}`, itemId: "item1", seq, kind: "progress", occurredAt: seq, revision: seq });
const changed = { t: "bot/coord/changed", goalId: goal.goalId, revision: 2, lastSeq: 2 };
function fixture(t, override = {}, options = {}) {
  const ctx = { ...markers, nodeId: "node", botId: "bot", threadId: "thr_main", negotiatedCaps: caps,
    leaseExpiresAt: Date.now() + 300_000, policyExpiresAt: Date.now() + 300_000, authEpoch: { account: 1, registration: 1, botGrant: 1, node: 1 } };
  const active = { context: ctx, nodeId: ctx.nodeId, botId: ctx.botId, activeThreadId: ctx.threadId,
    dshAccess: { context: ctx, hosts: new Set([HOST_1]) }, connectionState: "connected" };
  const calls = [];
  const handlers = {
    "bot/coord/watch": ({ enabled }) => ({ enabled }),
    "bot/dispatch/pending": () => ({ items: [row] }),
    "bot/coord/list": () => ({ goals: [goal], syncedAt: 1 }),
    "bot/coord/get": () => ({ goal, items: [], lastSeq: 1, syncedAt: 1 }),
    "bot/coord/events": () => ({ goalId: goal.goalId, events: [event(1)], nextSeq: 1, hasMore: false, resetRequired: false }),
    ...override,
  };
  const conn = { context: ctx, isOpen: () => true, async rpc(method, args) {
    calls.push({ method, args });
    return handlers[method](args);
  } };
  const store = new BotCoordStore({ now: Date.now, operationId: async () => "op_1", current: () => true, ...options });
  t.after(() => store.clear());
  const snapshot = store.getSnapshot;
  const idle = () => waitFor(() => snapshot()?.busy === false);
  return { active, conn, ctx, store, calls, handlers, snapshot, idle };
}

test("T12 旧端只回显能力、群聊、过期和撤权均不展示协调视图，待办与观察分别协商", async t => {
  const { store, active, ctx, conn, calls, snapshot, idle } = fixture(t);
  ctx.pendingDispatch = ctx.coordView = undefined;
  store.bind(active, conn);
  assert.equal(snapshot(), null);
  ctx.pendingDispatch = true;
  store.bind({ ...active, activeThreadId: "group:team" }, conn);
  assert.deepEqual(calls, []);
  store.bind(active, conn);
  await idle();
  assert.deepEqual(calls.map(c => c.method), ["bot/dispatch/pending"]);
  store.bind({ ...active, connectionState: "revoked" }, null);
  assert.equal(snapshot(), null);
  ctx.coordView = true;
  ctx.negotiatedCaps = [BOT_CAP_COORD_VIEW];
  store.bind(active, conn);
  await idle();
  assert.equal(snapshot().pending.length, 0);
  assert.equal(snapshot().goals.length, 1);
  ctx.policyExpiresAt = 1;
  store.bind(active, conn);
  assert.equal(snapshot(), null);
});

test("T07/T31 重复和迟到失效只补读，离线仅看原快照，重连按序补齐，缺口退回快照", async t => {
  const { store, active, conn, calls, handlers, snapshot, idle } = fixture(t);
  store.bind(active, conn);
  await idle();
  assert.equal(snapshot().watching, true);
  const old = snapshot().pending[0];
  store.bind({ ...active, connectionState: "offline" }, null);
  assert.equal(snapshot().online, false);
  assert.equal(snapshot().goals[0].events.length, 1);
  await store.decide(old, true);
  handlers["bot/coord/get"] = () => ({ goal, items: [], lastSeq: 3, syncedAt: 2 });
  handlers["bot/coord/events"] = ({ afterSeq }) => ({ goalId: goal.goalId, events: [event(afterSeq + 1)], nextSeq: afterSeq + 1,
    hasMore: afterSeq < 2, resetRequired: false });
  store.bind(active, { ...conn });
  await idle();
  await store.decide(old, true);
  store.changed(changed);
  store.changed(changed);
  await idle();
  assert.deepEqual(snapshot().goals[0].events.map(e => e.seq), [1, 2, 3]);
  assert.deepEqual(calls.filter(c => c.method === "bot/coord/events").map(c => c.args.afterSeq), [0, 1, 2]);
  handlers["bot/coord/get"] = () => ({ goal, items: [], lastSeq: 5, syncedAt: 5 });
  handlers["bot/coord/events"] = () => ({ goalId: goal.goalId, events: [event(5)], nextSeq: 5, hasMore: false, resetRequired: false });
  await store.refresh();
  assert.equal(snapshot().goals[0].lastSeq, 5);
  assert.equal(snapshot().goals[0].truncated, true);
  assert.deepEqual(snapshot().goals[0].events, []);
  assert.equal(calls.some(c => !c.method.startsWith("bot/coord/") && c.method !== "bot/dispatch/pending"), false);
});

test("T30 只提交原绑定一次，多端冲突及丢回执只刷新，过期不写", async t => {
  let now = Date.now();
  const { store, active, conn, handlers, calls, snapshot, idle } = fixture(t, {}, { now: () => now });
  store.bind(active, conn);
  await idle();
  handlers["bot/dispatch/decide"] = () => { handlers["bot/dispatch/pending"] = () => ({ items: [] }); throw Error("conflict"); };
  const original = snapshot().pending[0];
  await store.decide({ ...original }, true);
  await Promise.all([store.decide(original, false), store.decide(original, true)]);
  assert.deepEqual(snapshot().pending, []);
  assert.equal(snapshot().decision.state, "check");
  handlers["bot/dispatch/pending"] = () => ({ items: [row] });
  await store.refresh();
  now = row.expiresAt;
  await store.decide(snapshot().pending[0], true);
  assert.deepEqual(calls.filter(c => c.method === "bot/dispatch/decide").map(c => c.args), [{
    threadId: "thr_main", confirmId: row.confirmId, turnId: row.turnId, toolCallId: row.toolCallId,
    argsDigest: row.argsDigest, operationId: "op_1", approved: false, expectedRevision: 1,
  }]);
});

test("T12/T30 换话题、撤权、后台或连接代次切换后丢弃迟到响应与决定", async t => {
  const late = Promise.withResolvers();
  const op = Promise.withResolvers();
  const { store, active, conn, calls, handlers, snapshot, idle } = fixture(t, {
    "bot/dispatch/pending": ({ threadId }) => threadId === "thr_main" ? late.promise : { items: [row] },
    "bot/coord/list": () => ({ goals: [], syncedAt: 1 }),
  }, { operationId: () => op.promise });
  store.bind(active, conn);
  await waitFor(() => calls.length === 2);
  const next = { ...active, activeThreadId: "thr_second" };
  store.bind(next, conn);
  await idle();
  late.resolve({ items: [] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(snapshot().threadId, "thr_second");
  assert.equal(snapshot().pending.length, 1);
  const result = store.decide(snapshot().pending[0], true);
  store.bind({ ...next, dshAccess: { context: active.context, hosts: new Set() } }, conn);
  op.resolve("op_2");
  await result;
  assert.equal(snapshot(), null);
  assert.equal(calls.some(c => c.method === "bot/dispatch/decide"), false);
  handlers["bot/coord/list"] = () => ({ goals: [goal], syncedAt: 1 });
  store.bind(next, conn);
  await idle();
  assert.equal(snapshot().goals.length, 0);
  assert.ok(snapshot().error);
  assert.equal(calls.some(c => c.method === "bot/coord/get"), false);
});

test("T07 get 后新增事件，严格分页与越过旧快照的相连事件均不丢失，下次从已读位置恢复", async t => {
  for (const strict of [true, false]) {
    let seq = 1;
    const { store, active, conn, snapshot, idle, calls } = fixture(t, {
      "bot/coord/get": () => ({ goal, items: [], lastSeq: seq, syncedAt: 1 }),
      "bot/coord/events": ({ afterSeq, limit }) => {
        if (!afterSeq) seq = 2;
        const nextSeq = strict ? Math.min(seq, afterSeq + limit) : seq;
        return { goalId: goal.goalId, events: Array.from({ length: nextSeq - afterSeq }, (_, i) => event(i + afterSeq + 1)),
          nextSeq, hasMore: nextSeq < seq, resetRequired: false };
      },
    });
    store.bind(active, conn);
    await idle();
    assert.deepEqual(snapshot().goals[0].events.map(e => e.seq), [1, 2]);
    seq = 3;
    await store.refresh();
    assert.equal(calls.filter(c => c.method === "bot/coord/events").at(-1).args.afterSeq, 2);
    assert.deepEqual(snapshot().goals[0].events.map(e => e.seq), [1, 2, 3]);
  }
});

test("T12 分页分别使用原游标，失效回到最新首屏，撤权不残留摘要和数量", async t => {
  const { store, active, conn, snapshot, idle, handlers } = fixture(t, {
    "bot/dispatch/pending": ({ cursor }) => cursor === "p2" ? { items: [{ ...row, confirmId: "confirm2" }] } : { items: [row], nextCursor: "p2" },
    "bot/coord/list": ({ cursor }) => cursor === "g2" ? { goals: [{ ...goal, goalId: "goal2" }], syncedAt: 1 } : { goals: [goal], nextCursor: "g2", syncedAt: 1 },
    "bot/coord/get": ({ goalId }) => ({ goal: { ...goal, goalId }, items: [], lastSeq: 0, syncedAt: 1 }),
  });
  store.bind(active, conn);
  await idle();
  await store.refresh("pending");
  await store.refresh("goals");
  assert.equal(snapshot().pending.length, 2);
  assert.equal(snapshot().goals.length, 2);
  await store.refresh();
  handlers["bot/coord/list"] = ({ cursor }) => {
    if (cursor) throw Error("cursor");
    return { goals: [{ ...goal, goalId: "latest" }], syncedAt: 2 };
  };
  await store.refresh("goals");
  assert.deepEqual(snapshot().goals.map(g => g.goal.goalId), ["latest"]);
  handlers["bot/coord/get"] = () => { throw new BotError("permission/denied"); };
  await store.refresh();
  assert.equal(snapshot(), null);
});

test("T08 通知点击与首次同步重叠时等待失效后的实际补读，后台代次变化清空未提交决定", async t => {
  const first = Promise.withResolvers();
  let current = true, reads = 0;
  const { store, active, conn, snapshot, calls } = fixture(t, {
    "bot/dispatch/pending": () => ++reads === 1 ? first.promise : { items: [row] },
  }, { current: () => current });
  store.bind(active, conn);
  await waitFor(() => reads === 1);
  const refreshed = store.refresh();
  first.resolve({ items: [] });
  await refreshed;
  assert.equal(snapshot().pending.length, 1);
  current = false;
  await store.decide(snapshot().pending[0], true);
  assert.equal(snapshot(), null);
  assert.equal(calls.some(c => c.method === "bot/dispatch/decide"), false);
});

test("T29/T30 签名握手后可继续聊天、停止新回复、跨话题聊天，回到原卡仅决定一次", async t => {
  let turn, count = 0, pending = true, seq = 1;
  const h = await createTaskHarness(t, { caps, markers, handle({ method, args }, reply, _fail, ws) {
    switch (method) {
      case "bot/dsh/connection": reply({ botEnabled: true, hosts: [{ hostId: HOST_1, displayName: "甲", displayAlias: null, online: true }] }); break;
      case "bot/coord/watch": reply({ enabled: args.enabled }); break;
      case "bot/coord/list": reply({ goals: args.threadId === "thr_main" ? [goal] : [], syncedAt: 1 }); break;
      case "bot/coord/get": reply({ goal, items: [], lastSeq: seq, syncedAt: 1 }); break;
      case "bot/coord/events": reply({ goalId: goal.goalId, events: Array.from({ length: seq - args.afterSeq }, (_, i) => event(args.afterSeq + i + 1)),
        nextSeq: seq, hasMore: false, resetRequired: false }); break;
      case "bot/dispatch/pending": reply({ items: pending && args.threadId === "thr_main" ? [row] : [] }); break;
      case "bot/dispatch/decide": pending = false; reply({ confirmId: row.confirmId, revision: 2, state: "claimed" }); break;
      case "bot/turn/send":
        turn = { threadId: args.threadId, turnId: `chat_${++count}`, requestId: args.requestId };
        reply({ turnId: turn.turnId, status: "started" });
        ws.send(encodeBotFrame({ t: "bot/turn/started", ...turn, seq: 1, model: "deepseek-chat", startedAt: Date.now() }));
        break;
      case "bot/turn/cancel":
        reply({});
        ws.send(encodeBotFrame({ t: "bot/turn/terminal", ...turn, seq: 2, status: "cancelled", finishedAt: Date.now() }));
        break;
      default: return false;
    }
    return true;
  } });
  const { store, rpcCalls } = h;
  const active = () => store.getSnapshot().active;
  await store.openBot(h.nodeId, h.botId);
  assert.equal(active().connectionState, "connected");
  const view = store.coord.getSnapshot;
  const ready = () => waitFor(() => view()?.busy === false && view().pending.length === 1);
  await ready();
  await store.dshConnection(active().context, { action: "list" });
  const original = view().pending[0];
  assert.deepEqual(active().pendingConfirmations, []);
  assert.equal(view().goals[0].events.length, 1);
  seq = 2;
  [...h.activeSockets][0].send(encodeBotFrame(changed));
  await waitFor(() => view()?.goals[0]?.events.length === 2);
  assert.equal(count, 0);
  for (const threadId of ["thr_main", "thr_second"]) {
    if (threadId === "thr_second") {
      assert.ok(await store.selectThread(threadId));
      await waitFor(() => view()?.threadId === threadId && !view().busy);
      assert.deepEqual(view().pending, []);
      assert.deepEqual(view().goals, []);
      await store.coord.decide(original, true);
    }
    assert.equal((await store.sendMessage(`聊天 ${threadId}`)).ok, true);
    await waitFor(() => active().streaming?.turnId === turn.turnId);
    assert.equal(await store.cancelActiveTurn(), true);
    await waitFor(() => !active().streaming);
  }
  assert.equal(rpcCalls.some(c => c.method === "bot/dispatch/decide"), false);
  assert.ok(await store.selectThread("thr_main"));
  await ready();
  const latest = view().pending[0];
  await Promise.all([store.coord.decide(latest, true), store.coord.decide(latest, true)]);
  assert.equal(view().decision, undefined, "复查后不再展示临时认领");
  assert.equal(view().pending.length, 0);
  const decisions = rpcCalls.filter(c => c.method === "bot/dispatch/decide");
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].args.threadId, "thr_main");
  assert.equal(decisions[0].args.turnId, row.turnId);
  assert.equal(rpcCalls.some(c => c.method === "bot/confirm/respond" || c.method === "bot/thread/create"), false);
  assert.deepEqual(rpcCalls.filter(c => c.method === "bot/turn/send").map(c => c.args.text), ["聊天 thr_main", "聊天 thr_second"]);
  h.dropSockets();
  await waitFor(() => active().connectionState === "offline");
  assert.equal(view()?.online, false);
  seq = 3;
  await store.reconnectActive();
  await waitFor(() => view()?.online && !view()?.busy);
  assert.equal(rpcCalls.filter(c => c.method === "bot/coord/events").at(-1).args.afterSeq, 2);
  assert.equal(rpcCalls.filter(c => c.method === "bot/dispatch/decide").length, 1);
  store.setForeground(false);
  assert.equal(view(), null);
});

async function clearHarness(t) {
  const state = { present: true, fail: false };
  const h = await createTaskHarness(t, { caps, markers, history: () => [], handle({ method, args }, reply, fail) {
    switch (method) {
      case "bot/dsh/connection": reply({ botEnabled: true, hosts: [{ hostId: HOST_1, displayName: "甲", displayAlias: null, online: true }] }); break;
      case "bot/coord/watch": reply({ enabled: args.enabled }); break;
      case "bot/coord/list": reply({ goals: state.present ? [goal] : [], syncedAt: 1 }); break;
      case "bot/coord/get": reply({ goal, items: [], lastSeq: 1, syncedAt: 1 }); break;
      case "bot/coord/events": reply({ goalId: goal.goalId, events: [event(1)], nextSeq: 1, hasMore: false, resetRequired: false }); break;
      case "bot/dispatch/pending": {
        const result = { items: state.present ? [row] : [] };
        if (state.pause) { state.pause = false; state.resume = () => reply(result); }
        else reply(result);
        break;
      }
      case "bot/dispatch/decide": state.finish = () => reply({ confirmId: args.confirmId, revision: 2, state: "claimed" }); break;
      case "bot/thread/clear":
        if (state.fail) { fail("turn/busy", "busy"); break; }
        if (args.threadId === "thr_main") state.present = false;
        return false;
      default: return false;
    }
    return true;
  } });
  const { store } = h, view = store.coord.getSnapshot;
  await store.openBot(h.nodeId, h.botId);
  await store.dshConnection(store.getSnapshot().active.context, { action: "list" });
  await waitFor(() => view()?.watching && !view().busy && view().pending.length === 1 && view().goals[0].events.length === 1);
  const empty = () => assert.deepEqual([view()?.pending.length ?? 0, view()?.goals.length ?? 0,
    view()?.goals.flatMap(g => g.events).length ?? 0, view()?.decision?.state, JSON.stringify(view()).includes(row.preview.instruction)],
  [0, 0, 0, undefined, false]);
  const writes = () => h.rpcCalls.filter(c => ["bot/dispatch/decide", "bot/turn/send", "bot/confirm/respond"].includes(c.method));
  return { ...h, state, view, empty, writes };
}

test("B 清空成功即没有预览、目标和事件，原卡不可决定，断线重连不复活", async t => {
  const { store, view, empty, writes, dropSockets } = await clearHarness(t);
  const original = view().pending[0];
  await store.clearThread();
  empty();
  await store.coord.decide(original, true);
  dropSockets();
  await waitFor(() => store.getSnapshot().active.connectionState === "offline");
  empty();
  await store.reconnectActive();
  await waitFor(() => view()?.online && !view().busy);
  empty();
  assert.deepEqual(writes(), []);
});

test("B 同连接在途读取迟到不得恢复已清空预览，清空后仍能收到新变化", async t => {
  const { store, state, empty, activeSockets, view, writes } = await clearHarness(t);
  state.pause = true;
  const read = store.coord.refresh();
  await waitFor(() => state.resume);
  await store.clearThread();
  state.resume();
  await read;
  empty();
  await waitFor(() => view()?.watching && !view().busy);
  state.present = true;
  [...activeSockets][0].send(encodeBotFrame(changed));
  await waitFor(() => view()?.pending.length === 1 && !view().busy);
  assert.deepEqual(writes(), []);
});

test("B 异端清空失效通知抵达后，迟到的旧读取不能再发布可操作卡片", async t => {
  const { store, state, empty, activeSockets, view, writes } = await clearHarness(t);
  state.pause = true;
  const read = store.coord.refresh();
  await waitFor(() => state.resume);
  state.present = false;
  const published = [];
  const stop = store.coord.subscribe(() => { if (view() && !view().busy) published.push(view().pending.length); });
  const notice = Promise.withResolvers();
  const changedHandler = store.coord.changed.bind(store.coord);
  t.mock.method(store.coord, "changed", frame => { changedHandler(frame); notice.resolve(); });
  [...activeSockets][0].send(encodeBotFrame(changed));
  await notice.promise;
  state.resume();
  await read;
  stop();
  empty();
  assert.deepEqual(published, [0]);
  assert.deepEqual(writes(), []);
});

test("B 在途决定晚于清空返回，不复活旧目标和决定，不重发", async t => {
  const { store, state, empty, view, writes } = await clearHarness(t);
  const write = store.coord.decide(view().pending[0], true);
  await waitFor(() => state.finish);
  await store.clearThread();
  state.finish();
  await write;
  empty();
  assert.deepEqual(writes().map(c => c.method), ["bot/dispatch/decide"]);
});

const resetFrame = threadId => ({ t: "bot/coord/changed", goalId: createHash('sha256').update(threadId).digest('hex'), revision: 0, lastSeq: 0 });

for (const mode of ["读取", "决定"]) test(`B 签名异端清空打断在途${mode}，立即离线也无残留，重连只读`, async t => {
  const { store, state, empty, activeSockets, view, writes, dropSockets } = await clearHarness(t);
  const original = view().pending[0];
  state.pause = true;
  const deciding = mode === "决定";
  const work = deciding ? store.coord.decide(original, true) : store.coord.refresh();
  await waitFor(() => deciding ? state.finish : state.resume);
  state.present = false;
  const processed = Promise.withResolvers();
  const changedHandler = store.coord.changed.bind(store.coord);
  t.mock.method(store.coord, "changed", frame => { changedHandler(frame); processed.resolve(); });
  [...activeSockets][0].send(encodeBotFrame(resetFrame("thr_main")));
  await processed.promise;
  empty();
  await store.coord.decide(original, true);
  dropSockets();
  await work;
  await waitFor(() => store.getSnapshot().active.connectionState === "offline");
  empty();
  state.pause = false; // The socket may close before the first replacement read reaches the fixture.
  await store.reconnectActive();
  await waitFor(() => view()?.online && !view().busy);
  empty();
  assert.equal(writes().length, Number(deciding));
});

test("B 长话题 reset 只作用于已观察的长话题，切题后丢弃其他话题的清空帧", async t => {
  const { store, active, conn, snapshot, idle, calls, handlers } = fixture(t);
  store.bind(active, conn);
  await idle();
  const before = snapshot(), n = calls.length;
  const long = "x".repeat(65);
  store.changed(resetFrame("thr_other"));
  store.changed(resetFrame(long));
  assert.equal(snapshot(), before);
  assert.equal(calls.length, n);
  handlers["bot/coord/list"] = () => ({ goals: [], syncedAt: 1 });
  store.bind({ ...active, activeThreadId: long }, conn);
  await idle();
  const prior = snapshot();
  store.changed(resetFrame(long + 'other'));
  assert.equal(snapshot(), prior);
  assert.equal(snapshot().pending.length, 1);
  handlers["bot/dispatch/pending"] = () => ({ items: [] });
  store.changed(resetFrame(long));
  assert.equal(snapshot().pending.length, 0);
  await idle();
  assert.equal(snapshot().watching, true);
});

test("B 决定期间普通 changed 不再短暂发布其他旧卡供操作", async t => {
  const gate = Promise.withResolvers();
  const { store, active, conn, snapshot, idle, calls, handlers } = fixture(t, {
    "bot/dispatch/pending": () => ({ items: [row, { ...row, confirmId: "second" }] }),
    "bot/dispatch/decide": () => gate.promise,
  });
  store.bind(active, conn);
  await idle();
  const published = [];
  const stop = store.subscribe(() => { if (snapshot() && !snapshot().busy) published.push(snapshot().pending.length); });
  const work = store.decide(snapshot().pending[0], true);
  await waitFor(() => calls.some(c => c.method === "bot/dispatch/decide"));
  handlers["bot/dispatch/pending"] = () => ({ items: [] });
  store.changed(changed);
  gate.resolve({ confirmId: row.confirmId, revision: 2, state: "claimed" });
  await work;
  stop();
  assert.deepEqual(published, [0]);
  assert.equal(calls.filter(c => c.method === "bot/dispatch/decide").length, 1);
});

test("B 清空别的话题与清空失败不丢合法卡，另一设备清空时 changed 只读同步", async t => {
  const { store, state, view, activeSockets, empty, writes } = await clearHarness(t);
  const original = view().pending[0];
  await store.clearThread("thr_second");
  assert.equal(view().pending[0], original);
  state.fail = true;
  await assert.rejects(store.clearThread(), { code: "turn/busy" });
  assert.deepEqual(view().pending, [row]);
  state.present = false;
  [...activeSockets][0].send(encodeBotFrame(changed));
  await waitFor(() => view()?.pending.length === 0 && !view().busy);
  empty();
  assert.deepEqual(writes(), []);
});
