/**
 * P5 node-held follow-ups in the App store (`bot/task/queue/*`, `queue_item_updated`), over real WSS.
 * Capability fallback, request shapes, response validation, event-driven refresh, reconnect fencing and
 * the guarantee that viewing / refreshing / reconnecting never writes.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { BOT_CAP_TASK_QUEUE, BOT_CAP_TASK_REFUSAL, BOT_CAP_TASKS_EXECUTE } from "@dsh-mobile/protocol";
import { reconcileTaskCommandView } from "../src/store/bot-tasks.ts";
import { BotTaskSnapshotCache } from "../src/store/bot-task-cache.ts";
import {
  TASK_QUEUE_MESSAGE_REJECTED_TEXT,
  TASK_QUEUE_SUBMIT_UNSUPPORTED_TEXT,
  TASK_QUEUE_UNKNOWN_TEXT,
  TASK_QUEUE_UNSUPPORTED_TEXT,
  currentTaskQueueState,
  taskQueueStageCandidates,
} from "../src/store/bot-task-queue.ts";
import { BOT_CLIENT_CAPS, supportsBotTaskQueue, supportsBotTaskQueueSubmit } from "../src/transport/bot-connection.ts";
import { CMD_1, REQ_1, CMD_2, REQ_2, SPACE_1, createTaskHarness, makeTaskView, waitFor } from "./support/bot-task-harness.mjs";
import {
  QUEUE_CAPS,
  QUEUE_MARKERS,
  QUEUE_WRITE_METHODS,
  makeQueueItem,
  newQueueState,
  queueEvent,
  queueHistory,
  queueNode,
} from "./support/p456-queue-node.mjs";

const queueCalls = calls => calls.filter(c => c.method.startsWith("bot/task/queue/"));
const writeCalls = calls => calls.filter(c => QUEUE_WRITE_METHODS.includes(c.method));
const methodsOf = calls => calls.map(c => c.method);
const queueOf = h => currentTaskQueueState(h.store.getSnapshot().active.tasks);

async function openQueue(t, state, extra = {}) {
  const h = await createTaskHarness(t, {
    caps: QUEUE_CAPS,
    markers: QUEUE_MARKERS,
    handleTask: queueNode(state),
    history: () => queueHistory(),
    taskCache: storage => new BotTaskSnapshotCache(storage),
    ...extra,
  });
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.tasks.loaded === true
    && h.store.getSnapshot().active?.messages.some(m => m.messageId === "m_follow_2"));
  await h.store.openTaskDetail("task_1");
  await waitFor(() => h.store.getSnapshot().active?.tasks.detail?.loading === false);
  if (supportsBotTaskQueue(h.store.getSnapshot().active.context)) {
    await waitFor(() => queueOf(h)?.loaded === true && queueOf(h)?.loading === false);
  }
  return h;
}

// ---------------------------------------------------------------------------
// Capability negotiation
// ---------------------------------------------------------------------------

test("client advertises BOT_CAP_TASK_QUEUE; support needs cap + marker + tasks view, submit also needs execute", () => {
  assert.ok(BOT_CLIENT_CAPS.includes(BOT_CAP_TASK_QUEUE));
  const ctx = { negotiatedCaps: QUEUE_CAPS, ...QUEUE_MARKERS };
  assert.equal(supportsBotTaskQueue(ctx), true);
  assert.equal(supportsBotTaskQueueSubmit(ctx), true);
  assert.equal(supportsBotTaskQueue({ ...ctx, taskQueue: undefined }), false, "echoed cap without marker");
  assert.equal(supportsBotTaskQueue({ ...ctx, negotiatedCaps: QUEUE_CAPS.filter(c => c !== BOT_CAP_TASK_QUEUE) }), false);
  assert.equal(supportsBotTaskQueue({ ...ctx, tasksView: undefined }), false);
  assert.equal(supportsBotTaskQueue(null), false);
  const noExec = { ...ctx, tasksExecute: undefined, negotiatedCaps: QUEUE_CAPS.filter(c => c !== BOT_CAP_TASKS_EXECUTE) };
  assert.equal(supportsBotTaskQueue(noExec), true);
  assert.equal(supportsBotTaskQueueSubmit(noExec), false);
});

test("old node without the cap: P4 path unchanged and zero queue RPCs from every entry point", async t => {
  const state = newQueueState({ items: [makeQueueItem({ reason: "confirm" })] });
  const caps = QUEUE_CAPS.filter(c => c !== BOT_CAP_TASK_QUEUE);
  const { taskQueue: _marker, ...markers } = QUEUE_MARKERS;
  const h = await openQueue(t, state, { caps, markers });
  assert.equal(supportsBotTaskQueue(h.store.getSnapshot().active.context), false);
  assert.deepEqual(methodsOf(h.rpcCalls.filter(c => c.method.startsWith("bot/task/"))).sort(),
    ["bot/task/context/read", "bot/task/events", "bot/task/get", "bot/task/list"]);

  const results = [
    await h.store.loadTaskQueue("task_1"),
    await h.store.stageTaskQueueItem("task_1", "m_follow_1"),
    await h.store.editTaskQueueItem("task_1", "qi_1", "m_follow_2"),
    await h.store.withdrawTaskQueueItem("task_1", "qi_1"),
    await h.store.reviewTaskQueueItem("task_1", "qi_1"),
    await h.store.submitTaskQueueItem("task_1", "qi_1", { confirmed: true }),
  ];
  for (const res of results) assert.equal(res.ok, false);
  assert.equal(results[0].message, TASK_QUEUE_UNSUPPORTED_TEXT);
  assert.deepEqual(h.store.taskQueueStageCandidates("task_1"), []);
  await h.store.refreshTaskDetail("task_1");
  assert.deepEqual(queueCalls(h.rpcCalls), []);
  assert.equal(h.store.getSnapshot().active.tasks.queue ?? null, null);
});

test("reconnecting to a view-only node drops the old queue and queue events without any queue RPC", async t => {
  const item = makeQueueItem({ reason: "confirm" });
  const state = newQueueState({ items: [item], events: [queueEvent(3, item)] });
  const h = await openQueue(t, state);
  const before = h.rpcCalls.length;
  h.dropSockets();
  await waitFor(() => h.store.getSnapshot().active?.connectionState === "offline");
  h.setCaps(QUEUE_CAPS.filter(c => c !== BOT_CAP_TASK_QUEUE));
  const { taskQueue: _marker, ...markers } = QUEUE_MARKERS;
  h.setMarkers(markers);
  state.events = [];
  await h.store.reconnectActive();
  await waitFor(() => h.rpcCalls.slice(before).some(c => c.method === "bot/task/events")
    && h.store.getSnapshot().active?.tasks.detail?.loading === false);
  assert.equal(queueOf(h), null);
  assert.deepEqual(h.store.getSnapshot().active.tasks.detail.events.events, []);
  assert.deepEqual(h.store.taskQueueStageCandidates("task_1"), []);
  assert.deepEqual(queueCalls(h.rpcCalls.slice(before)), []);
});

test("node echoing the cap without the taskQueue marker gets zero queue RPCs", async t => {
  const { taskQueue: _marker, ...markers } = QUEUE_MARKERS;
  const h = await openQueue(t, newQueueState(), { markers });
  await h.store.loadTaskQueue("task_1");
  assert.deepEqual(queueCalls(h.rpcCalls), []);
});

// ---------------------------------------------------------------------------
// Read paths never write
// ---------------------------------------------------------------------------

test("opening, refreshing and reconnecting only list; never stage, edit, withdraw, submit or review", async t => {
  const state = newQueueState({ items: [makeQueueItem({ reason: "confirm" })] });
  const h = await openQueue(t, state);
  assert.deepEqual(methodsOf(queueCalls(h.rpcCalls)), ["bot/task/queue/list"]);
  assert.deepEqual(h.rpcCalls.find(c => c.method === "bot/task/queue/list").args, { taskId: "task_1", threadId: "thr_main" });
  assert.equal(queueOf(h).items[0].reason, "confirm");

  await h.store.refreshTaskDetail("task_1");
  await h.store.loadTaskQueue("task_1");
  h.dropSockets();
  await waitFor(() => h.store.getSnapshot().active?.connectionState === "offline");
  assert.equal(queueOf(h).items.length, 1, "offline keeps the last reading");
  await h.store.reconnectActive();
  await waitFor(() => h.store.getSnapshot().active?.connectionState === "connected");
  await waitFor(() => queueOf(h)?.stale === false && queueOf(h)?.loading === false);
  assert.deepEqual(writeCalls(h.rpcCalls), []);
  assert.equal(h.rpcCalls.some(c => c.method === "bot/task/queue/review" || c.method === "bot/task/send"), false);
});

// ---------------------------------------------------------------------------
// Stage source and request shapes
// ---------------------------------------------------------------------------

test("stage candidates: own sent messages in the origin thread, excluding evidence, queued, local echoes and assistant text", async t => {
  const state = newQueueState({ items: [makeQueueItem({ messageId: "m_follow_1" })] });
  const h = await openQueue(t, state);
  assert.deepEqual(h.store.taskQueueStageCandidates("task_1").map(c => c.messageId), ["m_follow_2"]);

  const task = makeTaskView();
  const messages = [
    { messageId: "local:req_1", role: "user", text: "未回执", createdAt: 1 },
    { messageId: "m_a", role: "assistant", text: "bot", createdAt: 2 },
    { messageId: "m_ok", role: "user", text: "ok", createdAt: 3 },
    { messageId: "m_other", role: "user", text: "其他任务", createdAt: 4 },
    { messageId: "bad id/with slash", role: "user", text: "bad", createdAt: 5 },
  ];
  const base = { task, messages, items: [], evidence: [] };
  assert.deepEqual(taskQueueStageCandidates({ ...base, activeThreadId: "thr_main", usedElsewhere: new Set(["m_other"]) })
    .map(c => c.messageId), ["m_ok"]);
  assert.deepEqual(taskQueueStageCandidates({ ...base, activeThreadId: "thr_second" }), [], "other thread");

  const before = h.rpcCalls.length;
  for (const id of ["m_ctx", "m_bot", "m_follow_1", "nope"]) {
    const res = await h.store.stageTaskQueueItem("task_1", id);
    assert.equal(res.ok, false, id);
  }
  assert.equal(h.rpcCalls.length, before, "refused locally with zero RPC");
});

test("each action sends the exact request shape with a fresh operationId per user action", async t => {
  const state = newQueueState();
  const h = await openQueue(t, state);
  const task = h.store.getSnapshot().active.tasks.detail.task;

  const staged = await h.store.stageTaskQueueItem("task_1", "m_follow_1");
  assert.equal(staged.ok, true);
  const stage = h.rpcCalls.filter(c => c.method === "bot/task/queue/stage").at(-1).args;
  assert.deepEqual(Object.keys(stage).sort(), ["expectedRevision", "expiresAt", "messageId", "operationId", "taskId", "threadId"]);
  assert.equal(stage.taskId, "task_1");
  assert.equal(stage.expectedRevision, task.revision);
  assert.equal(stage.messageId, "m_follow_1");
  assert.ok(stage.expiresAt > Date.now() && stage.expiresAt <= task.expiresAt);
  assert.match(stage.operationId, /^qop_[\w-]+$/);
  assert.equal(queueOf(h).items[0].itemId, "qi_1");
  assert.equal(queueOf(h).notice, "已暂存到节点，等待复核后再提交");

  await h.store.stageTaskQueueItem("task_1", "m_follow_2");
  const second = h.rpcCalls.filter(c => c.method === "bot/task/queue/stage").at(-1).args;
  assert.notEqual(second.operationId, stage.operationId);

  const editRefused = await h.store.editTaskQueueItem("task_1", "qi_1", "m_follow_2");
  assert.equal(editRefused.ok, false, "a message already used by another item is never offered");

  state.items[0] = { ...state.items[0], reason: "host-busy" };
  const withdrawn = await h.store.withdrawTaskQueueItem("task_1", "qi_1");
  assert.equal(withdrawn.ok, true);
  assert.equal(withdrawn.value.state, "withdrawn");
  const withdraw = h.rpcCalls.filter(c => c.method === "bot/task/queue/withdraw").at(-1).args;
  assert.deepEqual(Object.keys(withdraw).sort(), ["expectedRevision", "itemId", "operationId", "taskId", "threadId"]);
  assert.equal(withdraw.expectedRevision, 1);
  assert.notEqual(withdraw.operationId, second.operationId);

  const review = await h.store.reviewTaskQueueItem("task_1", "qi_2");
  assert.equal(review.ok, true);
  assert.deepEqual(h.rpcCalls.filter(c => c.method === "bot/task/queue/review").at(-1).args, { taskId: "task_1", itemId: "qi_2", threadId: "thr_main" });
  assert.equal(queueOf(h).reviewed.qi_2, true);
  // Terminal items cannot be withdrawn again; zero RPC.
  const before = h.rpcCalls.length;
  assert.equal((await h.store.withdrawTaskQueueItem("task_1", "qi_1")).ok, false);
  assert.equal(h.rpcCalls.length, before);
});

test("edit uses the item queueRevision; revoked and context-changed items can only be withdrawn", async t => {
  const state = newQueueState({
    items: [
      makeQueueItem({ itemId: "qi_1", ordinal: 1, messageId: "m_follow_1", queueRevision: 3, reason: "earlier-item" }),
      makeQueueItem({ itemId: "qi_r", ordinal: 2, messageId: "m_x", reason: "revoked" }),
      makeQueueItem({ itemId: "qi_c", ordinal: 3, messageId: "m_y", reason: "context-changed" }),
    ],
  });
  const h = await openQueue(t, state);
  const edited = await h.store.editTaskQueueItem("task_1", "qi_1", "m_follow_2");
  assert.equal(edited.ok, true);
  const edit = h.rpcCalls.filter(c => c.method === "bot/task/queue/edit").at(-1).args;
  assert.deepEqual(Object.keys(edit).sort(), ["expectedRevision", "itemId", "messageId", "operationId", "taskId", "threadId"]);
  assert.equal(edit.expectedRevision, 3);
  assert.equal(edit.messageId, "m_follow_2");
  assert.equal(queueOf(h).items[0].queueRevision, 4);

  const before = h.rpcCalls.length;
  assert.equal((await h.store.editTaskQueueItem("task_1", "qi_r", "m_follow_1")).ok, false);
  assert.equal((await h.store.editTaskQueueItem("task_1", "qi_c", "m_follow_1")).ok, false);
  assert.equal(h.rpcCalls.length, before);
  assert.equal((await h.store.withdrawTaskQueueItem("task_1", "qi_r")).ok, true);
});

test("submit needs explicit confirmation, a confirm reason and the execute path; then refreshes the command view", async t => {
  const state = newQueueState({ items: [makeQueueItem({ reason: "confirm", queueRevision: 2 }), makeQueueItem({ itemId: "qi_w", ordinal: 2, messageId: "m_w", reason: "host-busy" })] });
  const h = await openQueue(t, state);
  const before = h.rpcCalls.length;
  assert.equal((await h.store.submitTaskQueueItem("task_1", "qi_1")).code, "confirmation/required");
  assert.equal((await h.store.submitTaskQueueItem("task_1", "qi_w", { confirmed: true })).ok, false, "not confirm");
  assert.equal(h.rpcCalls.length, before, "refused locally");

  const getsBefore = h.rpcCalls.filter(c => c.method === "bot/task/get").length;
  const res = await h.store.submitTaskQueueItem("task_1", "qi_1", { confirmed: true });
  assert.equal(res.ok, true);
  assert.equal(res.value.state, "submitted");
  const submit = h.rpcCalls.filter(c => c.method === "bot/task/queue/submit").at(-1).args;
  assert.deepEqual(Object.keys(submit).sort(), ["expectedRevision", "itemId", "operationId", "taskId", "threadId"]);
  assert.equal(submit.expectedRevision, 2);
  assert.ok(h.rpcCalls.filter(c => c.method === "bot/task/get").length > getsBefore, "read-only refresh for commandId");
  await waitFor(() => h.store.getSnapshot().active.tasks.detail.commands.some(c => c.commandId === res.value.commandId));
  assert.equal(h.rpcCalls.some(c => c.method === "bot/task/send"), false, "submit is the node's single send path");
});

test("submit refreshes remaining reasons even with no new queue event or item revision", async t => {
  const state = newQueueState({ items: [makeQueueItem({ reason: "confirm" }),
    makeQueueItem({ itemId: "qi_2", ordinal: 2, messageId: "m_follow_2", reason: "earlier-item" })] });
  const h = await openQueue(t, state);
  state.items[1].reason = "context-changed";
  const res = await h.store.submitTaskQueueItem("task_1", "qi_1", { confirmed: true });
  assert.equal(res.value.state, "submitted");
  await waitFor(() => !queueOf(h).loading);
  assert.equal(queueOf(h).items[1].reason, "context-changed");
  assert.deepEqual(methodsOf(writeCalls(h.rpcCalls)), ["bot/task/queue/submit"]);
  assert.equal((await h.store.withdrawTaskQueueItem("task_1", "qi_2")).value.state, "withdrawn");
});

test("regression M4: an unconsumed claim (claimed + revoked) can be withdrawn at its claimed revision", async t => {
  const state = newQueueState({ items: [makeQueueItem({ state: "claimed", reason: "revoked", queueRevision: 2 })] });
  const h = await openQueue(t, state);
  assert.equal((await h.store.editTaskQueueItem("task_1", "qi_1", "m_follow_2")).ok, false, "never edited");
  const res = await h.store.withdrawTaskQueueItem("task_1", "qi_1");
  assert.equal(res.ok, true);
  assert.equal(res.value.state, "withdrawn");
  assert.equal(h.rpcCalls.filter(c => c.method === "bot/task/queue/withdraw").at(-1).args.expectedRevision, 2);
  assert.equal(queueOf(h).items[0].state, "withdrawn");
  assert.deepEqual(queueOf(h).unknown, {});
});

test("regression m2: the submit result text follows the returned item state; a decline is not reported as submitted", async t => {
  const state = newQueueState({ items: [makeQueueItem({ reason: "confirm" })], declineSubmit: "host-busy" });
  const h = await openQueue(t, state);
  const gets = () => h.rpcCalls.filter(c => c.method === "bot/task/get").length;
  const before = gets();
  const declined = await h.store.submitTaskQueueItem("task_1", "qi_1", { confirmed: true });
  assert.equal(declined.ok, true, "valid answer");
  assert.equal(declined.value.state, "staged");
  assert.equal(queueOf(h).notice, null);
  assert.match(queueOf(h).error, /^未提交：目标会话仍在运行/);
  assert.equal(queueOf(h).items[0].reason, "host-busy");
  assert.equal(gets(), before, "no command refresh for a decline");

  // Claimed but not consumed: says so; a real submit says 已提交.
  state.declineSubmit = null;
  state.items[0] = { ...state.items[0], reason: "confirm" };
  await h.store.loadTaskQueue("task_1");
  state.override["bot/task/queue/submit"] = (frame, replyOk) => replyOk({
    item: { ...state.items[0], state: "claimed", queueRevision: 2 }, syncedAt: 2_300,
  });
  await h.store.submitTaskQueueItem("task_1", "qi_1", { confirmed: true });
  assert.match(queueOf(h).error, /节点已领取，尚未提交到目标电脑/);
  delete state.override["bot/task/queue/submit"];
  state.items[0] = { ...state.items[0], state: "claimed", queueRevision: 2, reason: "confirm" };
  const ok = await h.store.submitTaskQueueItem("task_1", "qi_1", { confirmed: true });
  assert.equal(ok.value.state, "submitted");
  assert.equal(queueOf(h).notice, "已提交，正在等待宿主回执");
  assert.equal(queueOf(h).error, null);
});

const refusal = { requestId: REQ_1, phase: "cancelled", sessionId: "sess_1", sourceSeq: 1, refusal: "busy" };

test("only an unknown original command can acquire a refusal, never an accepted or queued one", () => {
  const task = makeTaskView();
  const result = reconcileTaskCommandView(task, [task.latestCommand], CMD_1, refusal, 2000);
  assert.equal(result.consistent, true);
  assert.equal(result.task.latestCommand.refusal, "busy");
  assert.equal(result.commands[0].refusal, "busy");
  assert.equal(result.task.state, "cancelled");
  for (const phase of ["accepted", "queued", "running"]) {
    const command = { ...task.latestCommand, phase, sourceSeq: 1 };
    const conflict = reconcileTaskCommandView({ ...task, latestCommand: command }, [command], CMD_1, { ...refusal, sourceSeq: 2 }, 2001);
    assert.equal(conflict.consistent, false);
    assert.equal(conflict.task.state, "verifying");
    assert.equal(conflict.commands[0].refusal, undefined);
    assert.equal(conflict.commands[0].needsVerification, true);
  }
});

test("status accepts refusal only with negotiation and matching request, never sends a command", async t => {
  assert.ok(BOT_CLIENT_CAPS.includes(BOT_CAP_TASK_REFUSAL));
  for (const negotiated of [false, true]) {
    const state = newQueueState({ task: makeTaskView() });
    const h = await openQueue(t, state, { caps: negotiated ? [...QUEUE_CAPS, BOT_CAP_TASK_REFUSAL] : QUEUE_CAPS });
    state.override["bot/task/status"] = (_, ok) => ok({ ...refusal, requestId: REQ_2 });
    assert.equal(await h.store.reconcileTaskStatus("task_1", CMD_1, REQ_1), null);
    state.override["bot/task/status"] = (_, ok) => {
      state.task = makeTaskView({ state: "cancelled", needsVerification: false, verificationReason: undefined,
        latestCommand: { commandId: CMD_1, kind: "message", revision: 1, ...refusal, needsVerification: false } });
      return ok(refusal);
    };
    const response = await h.store.reconcileTaskStatus("task_1", CMD_1, REQ_1);
    assert.equal(response?.refusal, negotiated ? "busy" : undefined);
    assert.equal(h.store.getSnapshot().active.tasks.detail.task.state, negotiated ? "cancelled" : "verifying");
    assert.equal(h.rpcCalls.some(c => c.method === "bot/task/send"), false);
    assert.deepEqual(writeCalls(h.rpcCalls), []);
  }
});

test("queue submit displays a matching pre-turn refusal without retrying or calling status", async t => {
  const state = newQueueState({ items: [makeQueueItem({ reason: "confirm" })] });
  const h = await openQueue(t, state, { caps: [...QUEUE_CAPS, BOT_CAP_TASK_REFUSAL] });
  const receipt = { ...refusal, requestId: REQ_2, refusal: "unverified" };
  state.override["bot/task/queue/submit"] = (_, ok) => {
    const item = makeQueueItem({ state: "submitted", queueRevision: 2, commandId: CMD_2 });
    state.items = [item];
    state.commands = [{ commandId: CMD_2, kind: "message", revision: 2, ...receipt, needsVerification: false }];
    ok({ item, receipt, syncedAt: 2300 });
    return true;
  };
  await h.store.submitTaskQueueItem("task_1", "qi_1", { confirmed: true });
  assert.match(queueOf(h).error, /资源核验未通过.*未执行.*重新确认/);
  assert.equal(queueOf(h).notice, null);
  assert.equal(h.rpcCalls.some(c => ["bot/task/send", "bot/task/status"].includes(c.method)), false);
  assert.deepEqual(methodsOf(writeCalls(h.rpcCalls)), ["bot/task/queue/submit"]);
});

test("submit without the execute path is refused with zero RPC", async t => {
  const caps = QUEUE_CAPS.filter(c => c !== BOT_CAP_TASKS_EXECUTE);
  const { tasksExecute: _exec, ...markers } = QUEUE_MARKERS;
  const h = await openQueue(t, newQueueState({ items: [makeQueueItem({ reason: "confirm" })] }), { caps, markers });
  const res = await h.store.submitTaskQueueItem("task_1", "qi_1", { confirmed: true });
  assert.equal(res.ok, false);
  assert.equal(res.message, TASK_QUEUE_SUBMIT_UNSUPPORTED_TEXT);
  assert.equal(h.rpcCalls.some(c => c.method === "bot/task/queue/submit"), false);
});

// ---------------------------------------------------------------------------
// Retry, unknown outcome, reconnect fencing
// ---------------------------------------------------------------------------

test("lost stage response: retry after reconnect re-sends the same operationId and args; node replays one item", async t => {
  const state = newQueueState();
  const h = await openQueue(t, state);
  /** Swallow the next stage response; `apply` decides whether the node had applied it. */
  const loseNext = apply => new Promise(resolve => {
    state.override["bot/task/queue/stage"] = frame => {
      delete state.override["bot/task/queue/stage"];
      if (apply) queueNode(state)(frame, () => {}, () => {});
      resolve();
      return true;
    };
  });
  const reconnect = async () => {
    h.dropSockets();
    await waitFor(() => h.store.getSnapshot().active?.connectionState === "offline");
    await h.store.reconnectActive();
    await waitFor(() => h.store.getSnapshot().active?.connectionState === "connected"
      && queueOf(h)?.loaded === true && queueOf(h)?.stale === false && queueOf(h)?.loading === false);
  };

  // 1. Applied on the node, response lost: the re-read after reconnect shows the item; nothing left to retry.
  let lost = loseNext(true);
  const pending = h.store.stageTaskQueueItem("task_1", "m_follow_1");
  await lost;
  await reconnect();
  assert.equal((await pending).ok, false);
  assert.equal(state.items.length, 1);
  assert.deepEqual(queueOf(h).unknown, {});
  assert.equal(queueOf(h).items.length, 1);
  const first = h.rpcCalls.filter(c => c.method === "bot/task/queue/stage")[0].args;

  // 2. Lost before the node applied it: the retry reuses the exact operation.
  lost = loseNext(false);
  const pending2 = h.store.stageTaskQueueItem("task_1", "m_follow_2");
  await lost;
  await reconnect();
  assert.equal((await pending2).ok, false);
  assert.equal(queueOf(h).unknown.stage, "stage");
  const retry = await h.store.stageTaskQueueItem("task_1", "m_follow_2");
  assert.equal(retry.ok, true);
  const stages = h.rpcCalls.filter(c => c.method === "bot/task/queue/stage").map(c => c.args);
  assert.deepEqual(stages.at(-1), stages.at(-2), "same operationId, identical args");
  assert.notEqual(stages.at(-1).operationId, first.operationId, "a different user action got a fresh id");
  assert.equal(state.items.length, 2);
  assert.deepEqual(queueOf(h).unknown, {});
  assert.deepEqual(writeCalls(h.rpcCalls).map(c => c.method), ["bot/task/queue/stage", "bot/task/queue/stage", "bot/task/queue/stage"],
    "reconnect and re-read never wrote");
});

test("unknown submit only reads the original item and never submits twice", async t => {
  const state = newQueueState({ items: [makeQueueItem({ reason: "confirm" })] });
  const h = await openQueue(t, state);
  let calls = 0;
  state.override["bot/task/queue/submit"] = (frame, replyOk, replyErr) => {
    calls++;
    if (calls === 1) {
      // Applied on the node, but the App sees an unknown result.
      const saved = state.override;
      state.override = {};
      queueNode(state)(frame, () => {}, () => {});
      state.override = saved;
      return replyErr("transport/internal", "lost");
    }
    return undefined;
  };
  const first = await h.store.submitTaskQueueItem("task_1", "qi_1", { confirmed: true });
  assert.equal(first.ok, false);
  assert.equal(first.message, TASK_QUEUE_UNKNOWN_TEXT);
  assert.equal(queueOf(h).unknown.qi_1, "submit");
  const retry = await h.store.submitTaskQueueItem("task_1", "qi_1", { confirmed: true });
  assert.equal(retry.ok, false);
  await h.store.loadTaskQueue("task_1");
  assert.equal(queueOf(h).items[0].state, "submitted");
  const submits = h.rpcCalls.filter(c => c.method === "bot/task/queue/submit").map(c => c.args);
  assert.equal(submits.length, 1);
  assert.deepEqual(queueOf(h).unknown, {});
});

test("dsh/target-changed on submit re-reads the list so 提交 is offered from the current revision", async t => {
  const state = newQueueState({ items: [makeQueueItem({ reason: "confirm" })] });
  const h = await openQueue(t, state);
  // Another operation already claimed it.
  state.items[0] = { ...state.items[0], state: "claimed", queueRevision: 2, reason: "confirm" };
  const lists = () => h.rpcCalls.filter(c => c.method === "bot/task/queue/list").length;
  const before = lists();
  const res = await h.store.submitTaskQueueItem("task_1", "qi_1", { confirmed: true });
  assert.equal(res.ok, false);
  assert.equal(res.code, "dsh/target-changed");
  await waitFor(() => lists() === before + 1 && queueOf(h).loading === false);
  assert.equal(queueOf(h).items[0].state, "claimed");
  assert.deepEqual(queueOf(h).unknown, {});
  const again = await h.store.submitTaskQueueItem("task_1", "qi_1", { confirmed: true });
  assert.equal(again.ok, true);
  assert.equal(h.rpcCalls.filter(c => c.method === "bot/task/queue/submit").at(-1).args.expectedRevision, 2);
});

test("stale responses after a generation change are dropped", async t => {
  const state = newQueueState({ items: [makeQueueItem()] });
  const h = await openQueue(t, state);
  let arrived;
  const reached = new Promise(resolve => { arrived = resolve; });
  const hold = { method: "bot/task/queue/list", arrived: () => arrived() };
  state.hold = hold;
  const pending = h.store.loadTaskQueue("task_1");
  await reached;
  state.items[0] = { ...state.items[0], reason: "confirm", queueRevision: 5 };
  h.bumpGeneration();
  hold.reply();
  const res = await pending;
  assert.equal(res.ok, false);
  assert.equal(queueOf(h).items[0].queueRevision, 1, "late list never applied");
});

test("late queue response after switching to another task detail is dropped", async t => {
  const state = newQueueState({ items: [makeQueueItem()] });
  const h = await openQueue(t, state);
  let arrived;
  const reached = new Promise(resolve => { arrived = resolve; });
  const hold = { method: "bot/task/queue/review", arrived: () => arrived() };
  state.hold = hold;
  const pending = h.store.reviewTaskQueueItem("task_1", "qi_1");
  await reached;
  h.store.closeTaskDetail();
  hold.reply();
  assert.equal((await pending).ok, false);
  assert.equal(h.store.getSnapshot().active.tasks.detail, null);
});

// ---------------------------------------------------------------------------
// Response validation
// ---------------------------------------------------------------------------

test("responses are validated with the protocol parsers and taskId / itemId matching", async t => {
  const state = newQueueState({ items: [makeQueueItem({ reason: "confirm" })] });
  const h = await openQueue(t, state);

  state.override["bot/task/queue/list"] = (frame, replyOk) => replyOk({ taskId: "task_other", items: [], syncedAt: 1 });
  const wrongTask = await h.store.loadTaskQueue("task_1");
  assert.equal(wrongTask.ok, false);
  assert.equal(queueOf(h).items.length, 1, "items unchanged");

  state.override["bot/task/queue/list"] = (frame, replyOk) => replyOk({
    taskId: "task_1", items: [{ ...makeQueueItem(), state: "submitted", reason: undefined }], syncedAt: 1,
  });
  assert.equal((await h.store.loadTaskQueue("task_1")).ok, false, "submitted without commandId");

  state.override["bot/task/queue/list"] = (frame, replyOk) => replyOk({
    taskId: "task_1", items: [{ ...makeQueueItem(), text: "节点不应返回正文" }], syncedAt: 1,
  });
  assert.equal((await h.store.loadTaskQueue("task_1")).ok, false, "unknown fields rejected");
  delete state.override["bot/task/queue/list"];

  state.override["bot/task/queue/review"] = (frame, replyOk) => replyOk({ item: makeQueueItem({ itemId: "qi_other" }), syncedAt: 1 });
  assert.equal((await h.store.reviewTaskQueueItem("task_1", "qi_1")).ok, false);
  assert.equal(queueOf(h).reviewed.qi_1, undefined);

  state.override["bot/task/queue/withdraw"] = (frame, replyOk) => replyOk({ item: makeQueueItem({ itemId: "qi_other", state: "withdrawn", reason: undefined }), syncedAt: 1 });
  const mismatch = await h.store.withdrawTaskQueueItem("task_1", "qi_1");
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.message, TASK_QUEUE_UNKNOWN_TEXT, "a write with an invalid answer is treated as unknown");
  assert.equal(queueOf(h).unknown.qi_1, "withdraw");
  assert.equal(queueOf(h).items[0].state, "staged");
});

test("node rejection codes map to plain Chinese text; message rejection does not retire the task", async t => {
  const state = newQueueState({ rejectMessage: id => id === "m_follow_1" });
  const h = await openQueue(t, state);
  const rejected = await h.store.stageTaskQueueItem("task_1", "m_follow_1");
  assert.equal(rejected.ok, false);
  assert.equal(rejected.message, TASK_QUEUE_MESSAGE_REJECTED_TEXT);
  assert.equal(h.store.getSnapshot().active.tasks.detail?.taskId, "task_1", "task kept");

  state.override["bot/task/queue/stage"] = (frame, replyOk, replyErr) => replyErr("protocol/args-invalid", "used elsewhere: secret");
  const used = await h.store.stageTaskQueueItem("task_1", "m_follow_2");
  assert.match(used.message, /已被其他任务或暂存项使用|100 条上限/);
  assert.doesNotMatch(used.message, /secret/);

  state.override["bot/task/queue/stage"] = (frame, replyOk, replyErr) => replyErr("turn/request-id-conflict", "x");
  const conflict = await h.store.stageTaskQueueItem("task_1", "m_follow_2");
  assert.match(conflict.message, /操作编号/);
});

// ---------------------------------------------------------------------------
// Event-driven refresh
// ---------------------------------------------------------------------------

test("queue_item_updated events refresh the view once, never double-apply, and the cursor advances", async t => {
  const item = makeQueueItem();
  const state = newQueueState({ items: [item], events: [queueEvent(3, item)] });
  const h = await openQueue(t, state);
  const lists = () => h.rpcCalls.filter(c => c.method === "bot/task/queue/list").length;
  assert.equal(lists(), 1, "open: one list, the already-seen event does not re-list");
  assert.equal(queueOf(h).lastEventSeq, 3);

  // The node changes the item and appends one event.
  const next = { ...item, queueRevision: 2, reason: "confirm" };
  state.items[0] = next;
  state.events.push(queueEvent(5, next));
  await h.store.refreshTaskDetail("task_1");
  await waitFor(() => lists() === 2 && queueOf(h).loading === false);
  assert.equal(queueOf(h).items[0].reason, "confirm");
  assert.equal(queueOf(h).lastEventSeq, 5);
  assert.equal(h.store.getSnapshot().active.tasks.detail.events.nextSeq, 5);

  // The same events again (full replay) and an older revision never re-list.
  await h.store.loadMoreTaskEvents("task_1");
  await h.store.refreshTaskDetail("task_1");
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(lists(), 2);
  state.events.push(queueEvent(6, item));
  await h.store.refreshTaskDetail("task_1");
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(lists(), 2, "older queueRevision is already accounted for");
  assert.equal(queueOf(h).lastEventSeq, 6);
  assert.equal(h.store.getSnapshot().active.tasks.detail.events.nextSeq, 6);
  assert.deepEqual(writeCalls(h.rpcCalls), []);
});

test("an event for an unknown item re-lists; old nodes never see queue events", async t => {
  const state = newQueueState();
  const h = await openQueue(t, state);
  const lists = () => h.rpcCalls.filter(c => c.method === "bot/task/queue/list").length;
  const fresh = makeQueueItem({ itemId: "qi_9", ordinal: 1, messageId: "m_follow_2" });
  state.items.push(fresh);
  state.events.push(queueEvent(7, fresh));
  await h.store.refreshTaskDetail("task_1");
  await waitFor(() => lists() === 2 && queueOf(h).items.length === 1);
  assert.equal(queueOf(h).items[0].itemId, "qi_9");
});

test("reconnect marks the preserved queue view stale until it is re-read", async t => {
  const state = newQueueState({ items: [makeQueueItem({ reason: "confirm" })] });
  const h = await openQueue(t, state);
  // Keep the re-read from completing so the stale mark is observable.
  let arrived;
  const reached = new Promise(resolve => { arrived = resolve; });
  const hold = { method: "bot/task/queue/list", arrived: () => arrived() };
  h.dropSockets();
  await waitFor(() => h.store.getSnapshot().active?.connectionState === "offline");
  state.hold = hold;
  await h.store.reconnectActive();
  await reached;
  assert.equal(queueOf(h).stale, true);
  const blocked = await h.store.submitTaskQueueItem("task_1", "qi_1", { confirmed: true });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "stale");
  hold.reply();
  await waitFor(() => queueOf(h).stale === false);
  assert.deepEqual(writeCalls(h.rpcCalls), []);
});

test("while a reconnect list is pending, only a reviewed item can be withdrawn", async t => {
  const state = newQueueState({ items: [makeQueueItem()], reason: "context-changed" });
  const h = await openQueue(t, state);
  h.dropSockets();
  await waitFor(() => h.store.getSnapshot().active?.connectionState === "offline");
  const hold = { method: "bot/task/queue/list" };
  state.hold = hold;
  await h.store.reconnectActive();
  await waitFor(() => !!hold.reply);
  assert.equal((await h.store.stageTaskQueueItem("task_1", "m_follow_2")).code, "stale");
  assert.equal((await h.store.withdrawTaskQueueItem("task_1", "qi_1")).code, "stale");
  assert.equal((await h.store.reviewTaskQueueItem("task_1", "qi_1")).value.reason, "context-changed");
  assert.equal((await h.store.withdrawTaskQueueItem("task_1", "qi_1")).value.state, "withdrawn");
  hold.reply();
  await waitFor(() => !queueOf(h).stale);
  assert.deepEqual(methodsOf(writeCalls(h.rpcCalls)), ["bot/task/queue/withdraw"]);
});

test("isolation: a queue view read under another space or binding is never shown", async t => {
  const state = newQueueState({ items: [makeQueueItem()] });
  const h = await openQueue(t, state);
  assert.equal(queueOf(h).items.length, 1);
  const tasks = h.store.getSnapshot().active.tasks;
  const otherBinding = { ...tasks, detail: { ...tasks.detail, task: { ...tasks.detail.task, bindingRevision: 9 } } };
  assert.equal(currentTaskQueueState(otherBinding), null);
  const otherHost = { ...tasks, detail: { ...tasks.detail, task: { ...tasks.detail.task, target: { ...tasks.detail.task.target, hostId: `h_${"9".repeat(32)}` } } } };
  assert.equal(currentTaskQueueState(otherHost), null);
  assert.equal(currentTaskQueueState({ ...tasks, scopeKey: JSON.stringify(["other", SPACE_1]) }), null);
});

test("expired item and missing phone original cannot submit", async t => {
  const h = await openQueue(t, newQueueState({ items: [makeQueueItem({ reason: "confirm", expiresAt: 8000 }),
    makeQueueItem({ reason: "confirm", messageId: "missing", itemId: "qi_2", ordinal: 2 })] }));
  for (const id of ["qi_1", "qi_2"]) assert.equal((await h.store.submitTaskQueueItem("task_1", id, { confirmed: true })).ok, false);
  assert.ok(!h.rpcCalls.some(c => c.method === "bot/task/queue/submit"));
});
