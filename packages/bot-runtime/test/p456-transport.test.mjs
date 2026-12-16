import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BOT_CAP_CORE,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_MANAGED_SKILLS,
  BOT_CAP_SKILLS,
  BOT_CAP_TASKS,
  BOT_CAP_TASKS_EXECUTE,
  BOT_CAP_TASKS_VIEW,
  BOT_CAP_TASK_QUEUE, BOT_CAP_TASK_REFUSAL,
  BOT_CAP_THREADS,
  parseBotTaskEventItem,
  parseBotTaskQueueItemResponse,
  parseBotTaskQueueListResponse,
  parseBotTaskQueueSubmitResponse,
} from "@dsh-mobile/protocol";
import { dshTaskQueueEnabled, validateBotRuntimeConfig } from "../lib/config.js";
import { appClientFor, connectWs, createTaskServerFixture } from "./p456-transport-fixture.mjs";

const BASE_CAPS = [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_SKILLS, BOT_CAP_MANAGED_SKILLS, BOT_CAP_DSH_DISPATCH, BOT_CAP_TASKS, BOT_CAP_TASKS_VIEW];

async function open(t, f, caps) {
  const ws = connectWs(f.url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const accepted = await ws.handshake(appClientFor(f), caps);
  assert.equal(accepted.t, "bot/accepted", JSON.stringify(accepted));
  return { ws, context: accepted.context };
}

async function setup(t, options = {}) {
  const counts = { sends: 0, statusOnly: 0, lookups: 0 };
  let f;
  f = await createTaskServerFixture(t, {
    ...options,
    callHandler: async ({ command, statusOnly }) => {
      if (statusOnly) counts.statusOnly++; else counts.sends++;
      const { requestId } = f.ledger.tasks.journal.status(command);
      if (options.refuse) {
        const { taskRefusal } = await import('@dsh-mobile/protocol/task-journal');
        return taskRefusal(command, requestId, 's_q1', 1, 'busy');
      }
      return { requestId, phase: "running", sessionId: "s_q1", turnId: "t1", sourceSeq: 1 };
    },
    lookupHandler: async ({ requestId }) => {
      counts.lookups++;
      return { requestId, phase: "completed", sessionId: "s_q1", turnId: "t0", sourceSeq: 9 };
    },
  });
  f.setCandidates([{
    hostId: f.hostId, projectId: "demo", versionFamily: "default", workspaceId: "ws_1", sessionId: "s_q1",
    title: "Queue WS", registered: true, archived: false, online: true, running: false,
    environmentRevision: 0, catalogRevision: 0, grantEpoch: 5, policyRevision: 1, switchRevision: 1,
    enforceableActions: ["inspect"], skillIds: [], connectorRevisions: {}, expiresAt: f.now + 300_000,
  }]);
  f.rememberMessage("m1", "Inspect the build");
  f.rememberMessage("m2", "Also look at the failing tests");
  return { f, counts };
}

async function confirmTask(ws, f) {
  const threadId = f.threadId;
  const resolved = await ws.rpc("bot/task/resolve", { threadId, messageIds: ["m1"] });
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  const routeId = resolved.value.routes[0].routeId;
  const built = await ws.rpc("bot/task/context/build", { threadId, operationId: "op_b", routeId, messageIds: ["m1"] });
  const prep = await ws.rpc("bot/task/prepare", { threadId, operationId: "op_p", routeId, contextId: built.value.contextId, actions: ["inspect"] });
  assert.equal(prep.ok, true, JSON.stringify(prep));
  const conf = await ws.rpc("bot/task/confirm", { threadId, operationId: "op_c", taskId: prep.value.taskId,
    previewId: prep.value.previewId, digest: prep.value.digest, decision: "allow" });
  assert.equal(conf.ok, true, JSON.stringify(conf));
  return { taskId: prep.value.taskId, revision: conf.value.revision };
}

test("P456 config: dshDispatch.taskQueue defaults off and must be a boolean", () => {
  const base = { nodeId: "bn_0123456789abcdef0123456789abcdef", platformId: "plat_t", platformOrigin: "https://platform.example.com",
    dataDir: "/tmp/p456", listenPort: 0 };
  assert.equal(dshTaskQueueEnabled(validateBotRuntimeConfig({ ...base, dshDispatch: { enabled: true } })), false);
  assert.equal(dshTaskQueueEnabled(validateBotRuntimeConfig({ ...base, dshDispatch: { enabled: false, taskQueue: true } })), false);
  assert.equal(dshTaskQueueEnabled(validateBotRuntimeConfig({ ...base, dshDispatch: { enabled: true, taskQueue: true } })), true);
  assert.throws(() => validateBotRuntimeConfig({ ...base, dshDispatch: { enabled: true, taskQueue: "yes" } }), { code: "protocol/args-invalid" });
});

test("P456 WSS: node option off withholds the queue cap and marker; queue RPCs are unavailable", async t => {
  const { f } = await setup(t);
  const { ws, context } = await open(t, f, [...BASE_CAPS, BOT_CAP_TASK_QUEUE]);
  assert.equal(context.taskQueue, undefined);
  assert.equal(context.negotiatedCaps.includes(BOT_CAP_TASK_QUEUE), false);
  const res = await ws.rpc("bot/task/queue/list", { threadId: f.threadId, taskId: "task_x" });
  assert.equal(res.error?.code, "capability/unavailable");
});

test("P456 WSS: queue cap requires tasksView; stage/list/review offline, old session never sees queue events", async t => {
  const { f, counts } = await setup(t, { taskQueue: true });
  const noView = await open(t, f, [...BASE_CAPS.filter(c => c !== BOT_CAP_TASKS_VIEW), BOT_CAP_TASK_QUEUE]);
  assert.equal(noView.context.taskQueue, undefined);
  noView.ws.close();

  const { ws, context } = await open(t, f, [...BASE_CAPS, BOT_CAP_TASK_QUEUE]);
  assert.equal(context.taskQueue, true);
  assert.equal(context.negotiatedCaps.includes(BOT_CAP_TASK_QUEUE), true);
  const threadId = f.threadId;
  const { taskId, revision } = await confirmTask(ws, f);
  const before = (await ws.rpc("bot/task/get", { threadId, taskId })).value.task.lastSeq;

  const stage = await ws.rpc("bot/task/queue/stage", { threadId, operationId: "op_s", taskId, expectedRevision: revision,
    messageId: "m2", expiresAt: Date.now() + 120_000 });
  assert.equal(stage.ok, true, JSON.stringify(stage));
  assert.deepEqual(parseBotTaskQueueItemResponse(stage.value), stage.value);
  assert.deepEqual([stage.value.item.state, stage.value.item.reason], ["staged", "await-host"]);
  // Identical retry replays; same message again is rejected; group threads are refused.
  const again = await ws.rpc("bot/task/queue/stage", { threadId, operationId: "op_s", taskId, expectedRevision: revision,
    messageId: "m2", expiresAt: stage.value.item.expiresAt });
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.value.item.itemId, stage.value.item.itemId);
  const dup = await ws.rpc("bot/task/queue/stage", { threadId, operationId: "op_s2", taskId, expectedRevision: revision,
    messageId: "m2", expiresAt: stage.value.item.expiresAt });
  assert.equal(dup.ok, false);
  const missing = await ws.rpc("bot/task/queue/stage", { threadId, operationId: "op_s3", taskId, expectedRevision: revision,
    messageId: "never_written", expiresAt: stage.value.item.expiresAt });
  assert.equal(missing.error?.code, "permission/denied");

  const list = await ws.rpc("bot/task/queue/list", { threadId, taskId });
  assert.deepEqual(parseBotTaskQueueListResponse(list.value), list.value);
  assert.deepEqual(list.value.items.map(i => [i.ordinal, i.state, i.reason]), [[1, "staged", "await-host"]]);
  // No execute path: review stays node-local; submit is unavailable.
  const review = await ws.rpc("bot/task/queue/review", { threadId, taskId, itemId: stage.value.item.itemId });
  assert.equal(review.value.item.reason, "await-host");
  const submit = await ws.rpc("bot/task/queue/submit", { threadId, operationId: "op_x", taskId, itemId: stage.value.item.itemId, expectedRevision: 1 });
  assert.equal(submit.error?.code, "capability/unavailable");

  const events = await ws.rpc("bot/task/events", { threadId, taskId, afterSeq: before, limit: 50 });
  assert.deepEqual(events.value.events.map(e => [e.kind, e.queueState]), [["queue_item_updated", "staged"]]);
  assert.ok(events.value.events.every(e => parseBotTaskEventItem(e)));
  ws.close();

  const old = await open(t, f, BASE_CAPS);
  assert.equal(old.context.taskQueue, undefined);
  const oldGet = await old.ws.rpc("bot/task/get", { threadId, taskId });
  const oldEvents = await old.ws.rpc("bot/task/events", { threadId, taskId, afterSeq: before, limit: 50 });
  assert.deepEqual([oldEvents.value.events.length, oldEvents.value.nextSeq, oldEvents.value.hasMore],
    [0, oldGet.value.task.lastSeq, false]);
  assert.equal((await old.ws.rpc("bot/task/queue/list", { threadId, taskId })).error?.code, "capability/unavailable");
  old.ws.close();
  // Private threads only: a group thread argument is refused at the frame boundary.
  const groupWs = await open(t, f, [...BASE_CAPS, BOT_CAP_TASK_QUEUE]);
  const group = await groupWs.ws.rpc("bot/task/queue/list", { threadId: "group:g1", taskId }).catch(error => ({ ok: false, error }));
  assert.equal(group.ok, false);
  assert.deepEqual(counts, { sends: 0, statusOnly: 0, lookups: 0 });
});

test("P456 WSS: execute path reviews with a status-only lookup and submits once on explicit request", async t => {
  const { f, counts } = await setup(t, { taskQueue: true, taskWrites: true });
  const { ws, context } = await open(t, f, [...BASE_CAPS, BOT_CAP_TASK_QUEUE, BOT_CAP_TASKS_EXECUTE]);
  assert.equal(context.taskQueue, true);
  assert.equal(context.tasksExecute, true);
  const threadId = f.threadId;
  const { taskId, revision } = await confirmTask(ws, f);
  const stage = await ws.rpc("bot/task/queue/stage", { threadId, operationId: "op_s", taskId, expectedRevision: revision,
    messageId: "m2", expiresAt: Date.now() + 120_000 });
  const { itemId } = stage.value.item;
  for (let i = 0; i < 2; i++) {
    const review = await ws.rpc("bot/task/queue/review", { threadId, taskId, itemId });
    assert.equal(review.value.item.reason, "confirm", JSON.stringify(review));
    await ws.rpc("bot/task/queue/list", { threadId, taskId });
    await ws.rpc("bot/task/get", { threadId, taskId });
  }
  assert.deepEqual(counts, { sends: 0, statusOnly: 0, lookups: 0 });
  const args = { threadId, operationId: "op_sub", taskId, itemId, expectedRevision: 1 };
  const submit = await ws.rpc("bot/task/queue/submit", args);
  assert.equal(submit.ok, true, JSON.stringify(submit));
  assert.deepEqual(parseBotTaskQueueSubmitResponse(submit.value), submit.value);
  assert.deepEqual([submit.value.item.state, submit.value.receipt.phase], ["submitted", "running"]);
  assert.equal(counts.sends, 1);
  const replay = await ws.rpc("bot/task/queue/submit", args);
  assert.deepEqual(replay.value, submit.value);
  assert.equal(counts.sends, 1);
  const detail = await ws.rpc("bot/task/get", { threadId, taskId });
  assert.equal(detail.value.task.latestCommand.commandId, submit.value.item.commandId);
});

test('P5 WSS: denied queue submit, legacy replay and original status share one attempt', async t => {
  const { f, counts } = await setup(t, { taskQueue: true, taskWrites: true, refuse: true });
  const caps = [...BASE_CAPS, BOT_CAP_TASK_QUEUE, BOT_CAP_TASKS_EXECUTE];
  const { ws, context } = await open(t, f, [...caps, BOT_CAP_TASK_REFUSAL]);
  assert.ok(context.negotiatedCaps.includes(BOT_CAP_TASK_REFUSAL));
  const threadId = f.threadId;
  const { taskId, revision } = await confirmTask(ws, f);
  const stage = await ws.rpc('bot/task/queue/stage', { threadId, operationId: 's', taskId, expectedRevision: revision,
    messageId: 'm2', expiresAt: Date.now() + 120_000 });
  const args = { threadId, operationId: 'submit', taskId, itemId: stage.value.item.itemId, expectedRevision: 1 };
  const submit = await ws.rpc('bot/task/queue/submit', args);
  assert.ok(submit.ok, JSON.stringify(submit));
  assert.deepEqual(parseBotTaskQueueSubmitResponse(submit.value), submit.value);
  assert.equal(submit.value.receipt.refusal, 'busy');
  const status = {threadId, taskId, commandId: submit.value.item.commandId, requestId: submit.value.receipt.requestId};
  assert.deepEqual((await ws.rpc('bot/task/status', status)).value, submit.value.receipt);
  ws.close();
  const old = await open(t, f, caps);
  const {refusal, ...legacy} = submit.value.receipt;
  assert.deepEqual((await old.ws.rpc('bot/task/queue/submit', args)).value.receipt, legacy);
  assert.deepEqual((await old.ws.rpc('bot/task/status', status)).value, legacy);
  assert.deepEqual(counts, {sends: 1, statusOnly: 0, lookups: 0});
});
