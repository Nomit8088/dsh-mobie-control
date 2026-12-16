/**
 * P4 × P5 joint run: REAL protocol, REAL Bot node (`BotWssServer`, `BotLedger`, `TaskService`, `TaskQueue`,
 * `TaskCommands`) and REAL App store (`BotStore`) over loopback WSS, with a synthetic DSH host (call/lookup fakes)
 * and temporary SQLite. Cross-checks the App view, node task events, durable rows and external call counts.
 *
 *   node --test tools/bridge-probe/p456-queue-e2e.test.mjs
 */
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import test from "node:test";
import { currentTaskQueueState } from "../../apps/mobile/src/store/bot-task-queue.ts";
import { describeTaskQueueItem, taskQueueItemActions } from "../../apps/mobile/src/ui/codex/bot-task-queue-view.ts";
import { createP4aIsolatedStack } from "./p4a-task-center-demo.mjs";

async function waitFor(predicate, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error("Timed out waiting for condition");
}

const FOLLOW_1 = "user:p456_follow_1";
const FOLLOW_2 = "user:p456_follow_2";

async function openStack() {
  const history = [];
  const stack = await createP4aIsolatedStack({ taskWrites: true, taskQueue: true, history: () => history });
  const ctx = () => stack.store.getSnapshot().active?.context;
  await stack.store.openBot(stack.nodeId, stack.botId);
  await waitFor(() => stack.store.getSnapshot().active?.connectionState === "connected");
  assert.equal(ctx().taskQueue, true, "node negotiated the queue marker");
  const taskId = await stack.seedLegitP3Task({
    hostId: stack.hostMac, msgId: "user:p456_base", text: "分析 Kingeye 4.5 日志延迟，只读", dispatch: true,
  });
  // The owner's own follow-ups, already sent in the origin thread and readable by the node as task sources.
  for (const [id, text, at] of [[FOLLOW_1, "顺便检查采集端时钟", 2_000], [FOLLOW_2, "改为检查最近一次发布的变更", 2_100]]) {
    stack.rememberInput(id, text);
    history.push({ messageId: id, role: "user", text, createdAt: at });
  }
  const reopen = async () => {
    stack.store.closeBot();
    await stack.startServer(true);
    await stack.store.openBot(stack.nodeId, stack.botId);
    await waitFor(() => stack.store.getSnapshot().active?.connectionState === "connected"
      && stack.store.getSnapshot().active?.messages.some(m => m.messageId === FOLLOW_2));
    await openDetail();
  };
  const openDetail = async () => {
    await stack.store.openTaskDetail(taskId);
    await waitFor(() => {
      const q = queue();
      return stack.store.getSnapshot().active?.tasks.detail?.loading === false && q?.loaded === true && q.loading === false;
    });
  };
  const queue = () => currentTaskQueueState(stack.store.getSnapshot().active.tasks);
  const rows = () => {
    const db = new DatabaseSync(join(stack.dir, "ledger.sqlite"), { readOnly: true });
    try {
      const count = sql => Number(db.prepare(sql).get().n);
      return {
        facts: count("SELECT COUNT(*) AS n FROM task_queue_facts"),
        items: count("SELECT COUNT(*) AS n FROM task_queue_items"),
        queueEvents: count("SELECT COUNT(*) AS n FROM task_events WHERE kind='queue_item_updated'"),
        eventSources: count("SELECT COUNT(*) AS n FROM task_records WHERE kind='eventSource'"),
        commands: count("SELECT COUNT(*) AS n FROM task_commands"),
      };
    } finally {
      db.close();
    }
  };
  const queueEvents = () => (stack.store.getSnapshot().active.tasks.detail?.events?.events ?? [])
    .filter(event => event.kind === "queue_item_updated");
  await reopen();
  return { stack, taskId, queue, rows, reopen, openDetail, queueEvents };
}

test("P4×P5 demo: offline stage → edit → restart → reconnect review only reminds → withdraw → back-fill keeps withdrawn", async () => {
  const { stack, taskId, queue, rows, reopen, queueEvents } = await openStack();
  try {
    const sendsBefore = stack.counters.sendCalls;
    // Host offline: staging is node-local and never dials the host.
    stack.hostState.macOnline = false;
    const discoverBefore = stack.counters.discoverCalls;
    const staged = await stack.store.stageTaskQueueItem(taskId, FOLLOW_1);
    assert.equal(staged.ok, true, JSON.stringify(staged));
    let item = queue().items[0];
    assert.equal(item.state, "staged");
    // The base task's last trusted receipt is `running`: the original command must be verified first.
    assert.equal(item.reason, "verify-original");
    assert.equal(item.original?.phase, "running");
    assert.equal(describeTaskQueueItem(item, []).label, "节点暂存");
    assert.equal(stack.counters.discoverCalls, discoverBefore, "stage does not dial the host");

    const edited = await stack.store.editTaskQueueItem(taskId, item.itemId, FOLLOW_2);
    assert.equal(edited.ok, true, JSON.stringify(edited));
    item = queue().items[0];
    assert.equal(item.queueRevision, 2);
    assert.equal(item.messageId, FOLLOW_2);

    // Node restart over the same SQLite ledger; the phone reconnects and only re-reads.
    stack.hostState.macOnline = true;
    await reopen();
    assert.equal(queue().items[0].queueRevision, 2);
    assert.equal(stack.counters.sendCalls, sendsBefore, "reconnect sends nothing");

    // Reconnect review: exact status lookup of the predecessor, then a reminder. No new command.
    const lookupsBefore = stack.counters.statusLookupCalls;
    const reviewed = await stack.store.reviewTaskQueueItem(taskId, item.itemId);
    assert.equal(reviewed.ok, true, JSON.stringify(reviewed));
    item = queue().items[0];
    assert.equal(item.reason, "confirm", "predecessor verified completed, host idle → owner may confirm");
    assert.ok(stack.counters.statusLookupCalls >= lookupsBefore + 1);
    assert.equal(stack.counters.sendCalls, sendsBefore, "review never sends");
    assert.equal(taskQueueItemActions(item, { connected: true, supported: true, submitSupported: true, stale: false, reviewed: true }).submit, true);

    const withdrawn = await stack.store.withdrawTaskQueueItem(taskId, item.itemId);
    assert.equal(withdrawn.ok, true, JSON.stringify(withdrawn));
    assert.equal(queue().items[0].state, "withdrawn");

    // Second back-fill after another restart keeps withdrawn and adds no event.
    const before = rows();
    await reopen();
    await stack.store.refreshTasks();
    assert.equal(queue().items[0].state, "withdrawn");
    const after = rows();
    assert.deepEqual(after, before, "re-projection after restart is idempotent");
    assert.equal(after.facts, 3);
    assert.equal(after.queueEvents, 3);
    const events = queueEvents();
    assert.deepEqual(events.map(e => e.queueState), ["staged", "staged", "withdrawn"]);
    assert.deepEqual(events.map(e => e.queueRevision), [1, 2, 3]);
    assert.equal(new Set(events.map(e => e.seq)).size, 3);
    assert.ok(events.every((e, i) => i === 0 || e.seq > events[i - 1].seq));
    assert.equal(stack.counters.sendCalls, sendsBefore);
    console.log(JSON.stringify({
      demo: "p456-queue", states: events.map(e => e.queueState), seqs: events.map(e => e.seq), rows: after,
      calls: { sends: stack.counters.sendCalls - sendsBefore, lookups: stack.counters.statusLookupCalls - lookupsBefore },
    }));
  } finally {
    await stack.close();
  }
});

test("P4×P5 explicit owner submit: success sends exactly once; replay and refresh send nothing", async () => {
  const { stack, taskId, queue, rows } = await openStack();
  try {
    const staged = await stack.store.stageTaskQueueItem(taskId, FOLLOW_1);
    assert.equal(staged.ok, true, JSON.stringify(staged));
    const itemId = queue().items[0].itemId;
    assert.equal((await stack.store.reviewTaskQueueItem(taskId, itemId)).ok, true);
    assert.equal(queue().items[0].reason, "confirm");
    // Unconfirmed submit is refused by the App before any RPC.
    const sendsBefore = stack.counters.sendCalls;
    const refused = await stack.store.submitTaskQueueItem(taskId, itemId);
    assert.equal(refused.ok, false);
    assert.equal(stack.counters.sendCalls, sendsBefore);
    const submitted = await stack.store.submitTaskQueueItem(taskId, itemId, { confirmed: true });
    assert.equal(submitted.ok, true, JSON.stringify(submitted));
    const item = queue().items[0];
    assert.equal(item.state, "submitted");
    assert.ok(item.commandId);
    assert.equal(stack.counters.sendCalls, sendsBefore + 1, "exactly one host submission");
    await stack.store.refreshTasks();
    await stack.store.openTaskDetail(taskId);
    await waitFor(() => stack.store.getSnapshot().active?.tasks.detail?.loading === false);
    const detail = stack.store.getSnapshot().active.tasks.detail;
    const command = detail.commands.find(c => c.commandId === item.commandId);
    assert.ok(command, "submitted item links to the task command view");
    assert.equal(command.phase, "running");
    assert.equal(describeTaskQueueItem(currentTaskQueueState(stack.store.getSnapshot().active.tasks).items[0], detail.commands).label, "运行中");
    assert.equal(stack.counters.sendCalls, sendsBefore + 1, "refresh and detail reads send nothing");
    assert.equal(rows().commands, 3, "journal: base bind + base message + exactly one follow-up message");
  } finally {
    await stack.close();
  }
});

test("P4×P5 host lost mid-submit: verifying, then exact original-command lookup settles; no resend", async () => {
  const { stack, taskId, queue } = await openStack();
  try {
    assert.equal((await stack.store.stageTaskQueueItem(taskId, FOLLOW_1)).ok, true);
    const itemId = queue().items[0].itemId;
    assert.equal((await stack.store.reviewTaskQueueItem(taskId, itemId)).ok, true);
    let lost = 0;
    stack.setCallImpl(async (command, _payload, statusOnly) => {
      if (statusOnly) { stack.counters.statusLookupCalls++; return null; }
      stack.counters.sendCalls++;
      lost++;
      throw new Error("synthetic disconnect after host accepted");
    });
    const sendsBefore = stack.counters.sendCalls;
    const result = await stack.store.submitTaskQueueItem(taskId, itemId, { confirmed: true });
    assert.equal(lost, 1);
    assert.equal(stack.counters.sendCalls, sendsBefore + 1);
    await stack.store.loadTaskQueue(taskId);
    const item = queue().items[0];
    assert.equal(item.state, "submitted", JSON.stringify({ result, item }));
    await stack.store.openTaskDetail(taskId);
    await waitFor(() => stack.store.getSnapshot().active?.tasks.detail?.loading === false);
    let detail = stack.store.getSnapshot().active.tasks.detail;
    assert.equal(detail.task.state, "verifying");
    const command = detail.commands.find(c => c.commandId === item.commandId);
    assert.ok(command?.needsVerification);
    assert.equal(describeTaskQueueItem(currentTaskQueueState(stack.store.getSnapshot().active.tasks).items[0], detail.commands).label, "结果待核实");
    stack.setLookupImpl(async (cmd, requestId) => {
      stack.counters.statusLookupCalls++;
      return { requestId, phase: "completed", sessionId: `sess_${cmd.taskId}`, turnId: "turn_follow_1", sourceSeq: 40 };
    });
    const receipt = await stack.store.reconcileTaskStatus(taskId, command.commandId, command.requestId);
    assert.equal(receipt?.phase, "completed");
    detail = stack.store.getSnapshot().active.tasks.detail;
    assert.equal(detail.task.state, "completed");
    assert.equal(stack.counters.sendCalls, sendsBefore + 1, "lookup never resends");
  } finally {
    await stack.close();
  }
});

test("P4×P5 revocation: host grant removed → queue unreadable, no lookups or sends; review and submit refused", async () => {
  const { stack, taskId, queue } = await openStack();
  try {
    assert.equal((await stack.store.stageTaskQueueItem(taskId, FOLLOW_1)).ok, true);
    const itemId = queue().items[0].itemId;
    const calls = { ...stack.counters };
    await stack.revokeHostMac();
    const review = await stack.store.reviewTaskQueueItem(taskId, itemId);
    assert.equal(review.ok, false);
    const submit = await stack.store.submitTaskQueueItem(taskId, itemId, { confirmed: true });
    assert.equal(submit.ok, false);
    assert.equal(stack.counters.sendCalls, calls.sendCalls);
    assert.equal(stack.counters.statusLookupCalls, calls.statusLookupCalls);
  } finally {
    await stack.close();
  }
});
