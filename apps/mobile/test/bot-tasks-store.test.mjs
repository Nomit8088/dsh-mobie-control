/**
 * Comprehensive tests for P4-B mobile managed task capabilities, pure task helpers,
 * and `BotStore` managed task lifecycle & RPC fencing.
 *
 * Uses a real `ws` WebSocketServer + Ed25519 4-step mutual handshake + `BotStore`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createHash, generateKeyPairSync, sign as nodeSign } from "node:crypto";
import { WebSocketServer } from "ws";
import {
  BOT_CAP_CORE,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_MANAGED_SKILLS,
  BOT_CAP_TASKS,
  BOT_CAP_TASKS_EXECUTE,
  BOT_CAP_TASKS_VIEW,
  BOT_CAP_THREADS,
  BOT_DEFAULT_LIMITS,
  BOT_PROTOCOL_PATH,
  BOT_PROTOCOL_VERSION,
  b64urlEncode,
  botSigningBytes,
  computeBotBindingId,
  computeBotOfferDigest,
  encodeBotFrame,
  parseBotClientFrame,
  parseBotHandshakeFrame,
  randomBytes,
  verifyBotAppProof,
} from "@dsh-mobile/protocol";
import { platformEd25519Verify } from "../src/agent/platform-verify.ts";
import { BotCache } from "../src/store/bot-cache.ts";
import { BotStore } from "../src/store/bot-store.ts";
import {
  botTaskScopeKey,
  createEmptyBotTasksState,
  deriveTaskDegradedReason,
  mergeEvidenceMessages,
  mergeTaskEvents,
  mergeTaskViewIntoList,
  reconcileTaskCommandView,
} from "../src/store/bot-tasks.ts";
import {
  BOT_CLIENT_CAPS,
  supportsBotTasks,
  supportsBotTasksExecute,
  supportsBotTasksView,
} from "../src/transport/bot-connection.ts";
import { createNodePublicWssTransport } from "../src/transport/public-wss-node.ts";
import { createNodeDeviceCrypto } from "./support/node.ts";

import {
  DIGEST_A,
  DIGEST_B,
  SPACE_1,
  SPACE_2,
  HOST_1,
  HOST_2,
  CMD_1,
  REQ_1,
  CMD_2,
  REQ_2,
  rawPublicKey,
  sha256Hex,
  sampleTrustedTime,
  createMemoryStore,
  signBotEnvelope,
  waitFor,
  makeTaskView,
  makeEvent,
  makeEvidence,
  createTaskHarness,
} from "./support/bot-task-harness.mjs";


// ---------------------------------------------------------------------------
// Pure helper & capability tests
// ---------------------------------------------------------------------------

test("capability helpers and pure bot-tasks helpers enforce strict markers, scope isolation, merging, and receipt consistency", () => {
  assert.ok(BOT_CLIENT_CAPS.includes(BOT_CAP_TASKS));
  assert.ok(BOT_CLIENT_CAPS.includes(BOT_CAP_TASKS_VIEW));
  assert.ok(BOT_CLIENT_CAPS.includes(BOT_CAP_TASKS_EXECUTE));

  const fullCtx = {
    schemaVersion: 1,
    protocolVersion: BOT_PROTOCOL_VERSION,
    nodeId: "bn_" + "1".repeat(32),
    botId: "bot_a",
    accountId: "acc_1",
    registrationId: "reg_1",
    deviceId: "d_1",
    leaseId: "lease_1",
    bindingId: "bb_" + "2".repeat(32),
    threadId: "thr_main",
    negotiatedCaps: [BOT_CAP_CORE, BOT_CAP_DSH_DISPATCH, BOT_CAP_MANAGED_SKILLS, BOT_CAP_TASKS, BOT_CAP_TASKS_VIEW, BOT_CAP_TASKS_EXECUTE],
    limits: { ...BOT_DEFAULT_LIMITS },
    authEpoch: { account: 1, node: 2, registration: 3, botGrant: 4 },
    policyRevision: 1,
    leaseExpiresAt: 2000,
    policyExpiresAt: 2000,
    selectedModel: "m1",
    modelCatalog: ["m1"],
    capabilityPacks: ["core"],
    activeTurn: null,
    pendingConfirmations: [],
    dshDispatch: true,
    managedSkillSpaceId: SPACE_1,
    tasks: true,
    tasksView: true,
    tasksExecute: true,
  };

  assert.equal(supportsBotTasks(null), false);
  assert.equal(supportsBotTasks(fullCtx), true);
  assert.equal(supportsBotTasksView(fullCtx), true);
  assert.equal(supportsBotTasksExecute(fullCtx), true);

  // Echoed caps without markers must fail closed.
  assert.equal(supportsBotTasksView({ ...fullCtx, tasksView: undefined }), false);
  assert.equal(supportsBotTasksExecute({ ...fullCtx, tasksExecute: undefined }), false);
  assert.equal(supportsBotTasks({ ...fullCtx, managedSkillSpaceId: "" }), false);
  assert.equal(supportsBotTasks({ ...fullCtx, dshDispatch: undefined }), false);

  // Scope key changes on every single identity/thread/space/epoch dimension.
  const baseKey = botTaskScopeKey(fullCtx, "thr_main");
  const mutations = [
    [fullCtx, "thr_other"],
    [{ ...fullCtx, nodeId: "bn_" + "9".repeat(32) }, "thr_main"],
    [{ ...fullCtx, botId: "bot_b" }, "thr_main"],
    [{ ...fullCtx, accountId: "acc_2" }, "thr_main"],
    [{ ...fullCtx, registrationId: "reg_2" }, "thr_main"],
    [{ ...fullCtx, deviceId: "d_2" }, "thr_main"],
    [{ ...fullCtx, bindingId: "bb_" + "9".repeat(32) }, "thr_main"],
    [{ ...fullCtx, managedSkillSpaceId: SPACE_2 }, "thr_main"],
    [{ ...fullCtx, authEpoch: { ...fullCtx.authEpoch, account: 9 } }, "thr_main"],
    [{ ...fullCtx, authEpoch: { ...fullCtx.authEpoch, node: 9 } }, "thr_main"],
    [{ ...fullCtx, authEpoch: { ...fullCtx.authEpoch, registration: 9 } }, "thr_main"],
    [{ ...fullCtx, authEpoch: { ...fullCtx.authEpoch, botGrant: 9 } }, "thr_main"],
  ];
  for (const [ctx, thr] of mutations) {
    assert.notEqual(botTaskScopeKey(ctx, thr), baseKey);
  }

  // Degraded reasons
  assert.equal(deriveTaskDegradedReason({ context: fullCtx, connectionState: "revoked", offlineReadOnly: false }), "revoked");
  assert.equal(deriveTaskDegradedReason({ context: fullCtx, connectionState: "offline", offlineReadOnly: false }), "offline");
  assert.equal(deriveTaskDegradedReason({ context: fullCtx, connectionState: "connected", offlineReadOnly: true }), "offline");
  assert.equal(deriveTaskDegradedReason({ context: null, connectionState: "connected", offlineReadOnly: false }), "no_permission");
  assert.equal(deriveTaskDegradedReason({ context: fullCtx, connectionState: "connected", offlineReadOnly: false }), "none");
  assert.equal(deriveTaskDegradedReason({ context: { ...fullCtx, tasksExecute: undefined }, connectionState: "connected", offlineReadOnly: false }), "write_disabled");
  assert.equal(deriveTaskDegradedReason({ context: { ...fullCtx, tasksView: undefined, tasksExecute: undefined }, connectionState: "connected", offlineReadOnly: false }), "old_node");
  assert.equal(deriveTaskDegradedReason({ context: { ...fullCtx, dshDispatch: undefined, tasks: undefined, tasksView: undefined, tasksExecute: undefined }, connectionState: "connected", offlineReadOnly: false }), "no_permission");

  // Empty state & merge helpers
  const empty = createEmptyBotTasksState({ supported: true, degradedReason: "none" });
  assert.equal(empty.supported, true);
  assert.equal(empty.stateFilter, "all");
  assert.deepEqual(empty.items, []);

  const t1 = makeTaskView({ taskId: "task_1", revision: 1 });
  const t2 = makeTaskView({ taskId: "task_2", revision: 1 });
  const t1Updated = makeTaskView({ taskId: "task_1", revision: 3, state: "completed" });
  const t3 = makeTaskView({ taskId: "task_3", revision: 1 });
  assert.deepEqual(mergeTaskViewIntoList([t1, t2], t1Updated).map(x => [x.taskId, x.revision]), [["task_1", 3], ["task_2", 1]]);
  assert.deepEqual(mergeTaskViewIntoList([t1, t2], t3).map(x => x.taskId), ["task_3", "task_1", "task_2"]);

  const mergedEvents = mergeTaskEvents(
    [makeEvent(2, { summary: "old2" }), makeEvent(1)],
    [makeEvent(4), makeEvent(2, { summary: "new2" }), makeEvent(3)],
  );
  assert.deepEqual(mergedEvents.map(e => [e.seq, e.summary]), [
    [1, "event #1"],
    [2, "new2"],
    [3, "event #3"],
    [4, "event #4"],
  ]);

  const mergedEvidence = mergeEvidenceMessages(
    [makeEvidence("m1", { text: "a" }), makeEvidence("m2", { text: "b" })],
    [makeEvidence("m2", { text: "b2" }), makeEvidence("m3", { text: "c" })],
  );
  assert.deepEqual(mergedEvidence.map(m => [m.messageId, m.text]), [["m1", "a"], ["m2", "b2"], ["m3", "c"]]);

  // reconcileTaskCommandView invariants
  const verifyingTask = makeTaskView();
  const cmdUnknown = verifyingTask.latestCommand;

  // 1) unknown receipt preserves verifying + receipt_unknown
  const rUnknown = reconcileTaskCommandView(verifyingTask, [cmdUnknown], CMD_1, { requestId: REQ_1, phase: "unknown" }, 2000);
  assert.equal(rUnknown.matched, true);
  assert.equal(rUnknown.consistent, true);
  assert.equal(rUnknown.task.state, "verifying");
  assert.equal(rUnknown.task.needsVerification, true);
  assert.equal(rUnknown.task.verificationReason, "receipt_unknown");

  // 2) valid completed receipt advances cleanly
  const rCompleted = reconcileTaskCommandView(
    verifyingTask,
    [cmdUnknown],
    CMD_1,
    { requestId: REQ_1, phase: "completed", sessionId: "sess_1", turnId: "turn_1", sourceSeq: 7 },
    2100,
  );
  assert.equal(rCompleted.consistent, true);
  assert.equal(rCompleted.task.state, "completed");
  assert.equal(rCompleted.task.needsVerification, false);
  assert.equal(rCompleted.commands[0].phase, "completed");
  assert.equal(rCompleted.commands[0].turnId, "turn_1");
  assert.equal(rCompleted.commands[0].sourceSeq, 7);

  // 3) completed stays completed on unknown, failed, or turnId/sourceSeq conflict
  const rCompUnknown = reconcileTaskCommandView(rCompleted.task, rCompleted.commands, CMD_1, { requestId: REQ_1, phase: "unknown" }, 2200);
  assert.equal(rCompUnknown.task.state, "completed");
  assert.equal(rCompUnknown.commands[0].phase, "completed");

  const rCompFailed = reconcileTaskCommandView(
    rCompleted.task,
    rCompleted.commands,
    CMD_1,
    { requestId: REQ_1, phase: "failed", sessionId: "sess_1", turnId: "turn_1", sourceSeq: 7 },
    2300,
  );
  assert.equal(rCompFailed.consistent, false);
  assert.equal(rCompFailed.task.state, "completed");
  assert.equal(rCompFailed.commands[0].phase, "completed");

  const rCompTurnMismatch = reconcileTaskCommandView(
    rCompleted.task,
    rCompleted.commands,
    CMD_1,
    { requestId: REQ_1, phase: "completed", sessionId: "sess_1", turnId: "turn_OTHER", sourceSeq: 7 },
    2400,
  );
  assert.equal(rCompTurnMismatch.consistent, false);
  assert.equal(rCompTurnMismatch.task.state, "completed");

  // 4) failed stays failed
  const failedRes = reconcileTaskCommandView(
    verifyingTask,
    [cmdUnknown],
    CMD_1,
    { requestId: REQ_1, phase: "failed", sessionId: "sess_1", turnId: "turn_1", sourceSeq: 4 },
    2500,
  );
  assert.equal(failedRes.task.state, "failed");
  const failedToCompleted = reconcileTaskCommandView(
    failedRes.task,
    failedRes.commands,
    CMD_1,
    { requestId: REQ_1, phase: "completed", sessionId: "sess_1", turnId: "turn_1", sourceSeq: 5 },
    2600,
  );
  assert.equal(failedToCompleted.consistent, false);
  assert.equal(failedToCompleted.task.state, "failed");

  // 5) running -> conflicting turnId or same sourceSeq with different phase is rejected as inconsistent
  const runningCmd = { ...cmdUnknown, phase: "running", turnId: "turn_1", sourceSeq: 5, needsVerification: false };
  delete runningCmd.verificationReason;
  const runningTask = makeTaskView({ state: "running", latestCommand: runningCmd, needsVerification: false, verificationReason: undefined });
  const badTurn = reconcileTaskCommandView(
    runningTask,
    [runningCmd],
    CMD_1,
    { requestId: REQ_1, phase: "completed", sessionId: "sess_1", turnId: "turn_2", sourceSeq: 6 },
    2700,
  );
  assert.equal(badTurn.consistent, false);
  assert.equal(badTurn.task.needsVerification, true);
  assert.equal(badTurn.commands[0].phase, "running");

  const badSeq = reconcileTaskCommandView(
    runningTask,
    [runningCmd],
    CMD_1,
    { requestId: REQ_1, phase: "completed", sessionId: "sess_1", turnId: "turn_1", sourceSeq: 5 },
    2800,
  );
  assert.equal(badSeq.consistent, false);
  assert.equal(badSeq.task.needsVerification, true);
  assert.equal(badSeq.commands[0].phase, "running");
});

// ---------------------------------------------------------------------------
// Scenario 1: Old P3 node echoing bot/v1/tasks-view without tasksView: true
// ---------------------------------------------------------------------------

test("Scenario 1: Old P3 node echoing bot/v1/tasks-view without tasksView marker degrades to old_node with ZERO view/execute RPCs", async t => {
  const h = await createTaskHarness(t, {
    caps: [BOT_CAP_CORE, BOT_CAP_DSH_DISPATCH, BOT_CAP_MANAGED_SKILLS, BOT_CAP_TASKS, BOT_CAP_TASKS_VIEW, BOT_CAP_TASKS_EXECUTE],
    markers: { dshDispatch: true, managedSkillSpaceId: SPACE_1, tasks: true },
    handleTask: (frame, replyOk) => {
      if (frame.method === "bot/task/resolve") return replyOk({ routes: [] });
      if (frame.method === "bot/task/context/read") return replyOk({ items: [], digest: DIGEST_A, revision: 1, deniedActions: [] });
      assert.fail(`unexpected RPC sent to old P3 node: ${frame.method}`);
    },
  });

  await h.store.openBot(h.nodeId, h.botId);
  const active = h.store.getSnapshot().active;
  assert.ok(h.observedOffers[0].caps.includes(BOT_CAP_TASKS_VIEW));
  assert.ok(h.observedOffers[0].caps.includes(BOT_CAP_TASKS_EXECUTE));
  assert.equal(active.tasks.baseSupported, true);
  assert.equal(active.tasks.supported, false);
  assert.equal(active.tasks.executeSupported, false);
  assert.equal(active.tasks.degradedReason, "old_node");

  // Public task view / reconcile methods must not send any view/execute RPCs.
  await h.store.refreshTasks();
  await h.store.openTaskDetail("task_1");
  assert.equal(await h.store.reconcileTaskStatus("task_1", CMD_1, REQ_1), null);

  const ctx = active.context;
  for (const [method, args] of [
    ["bot/task/list", {}],
    ["bot/task/get", { taskId: "task_1" }],
    ["bot/task/events", { taskId: "task_1", afterSeq: 0 }],
    ["bot/task/context/read", { contextId: "ctx_1", taskId: "task_1" }],
    ["bot/task/send", { taskId: "task_1" }],
    ["bot/task/status", { taskId: "task_1", commandId: CMD_1, requestId: REQ_1 }],
  ]) {
    await assert.rejects(h.store.taskRequest(ctx, method, args), { code: "capability/unavailable" });
  }

  // Base P3 methods (resolve + non-taskId context/read) remain functional.
  assert.deepEqual(await h.store.taskRequest(ctx, "bot/task/resolve", { messageIds: ["m1"] }), { routes: [] });
  assert.deepEqual(await h.store.taskRequest(ctx, "bot/task/context/read", { contextId: "ctx_1" }), {
    items: [],
    digest: DIGEST_A,
    revision: 1,
    deniedActions: [],
  });

  const forbidden = new Set(["bot/task/list", "bot/task/get", "bot/task/events", "bot/task/send", "bot/task/status"]);
  assert.equal(h.rpcCalls.some(call => forbidden.has(call.method)), false);
});

// ---------------------------------------------------------------------------
// Scenario 2: Write-disabled node (tasks + tasksView, NO tasksExecute)
// ---------------------------------------------------------------------------

test("Scenario 2: Write-disabled node supports full read-only view/pagination and blocks bot/task/send and bot/task/status", async t => {
  const task1 = makeTaskView({ canExecute: false, canReconcileStatus: false });
  const h = await createTaskHarness(t, {
    caps: [BOT_CAP_CORE, BOT_CAP_DSH_DISPATCH, BOT_CAP_MANAGED_SKILLS, BOT_CAP_TASKS, BOT_CAP_TASKS_VIEW],
    markers: { dshDispatch: true, managedSkillSpaceId: SPACE_1, tasks: true, tasksView: true },
    handleTask: (frame, replyOk) => {
      switch (frame.method) {
        case "bot/task/list":
          return replyOk({ items: [task1], syncedAt: 1_500 });
        case "bot/task/get":
          return replyOk({ task: task1, commands: [task1.latestCommand], pendingHints: [], files: [], syncedAt: 1_500 });
        case "bot/task/events":
          return replyOk({
            taskId: "task_1",
            revision: 2,
            events: [makeEvent(1)],
            nextSeq: 1,
            hasMore: false,
            resetRequired: false,
            syncedAt: 1_500,
          });
        case "bot/task/context/read":
          return replyOk({
            items: [makeEvidence("m1", { text: "evidence line 1" })],
            digest: DIGEST_A,
            revision: 1,
            deniedActions: ["publishMR"],
          });
        default:
          assert.fail(`write/execute method must never be called on write-disabled node: ${frame.method}`);
      }
    },
  });

  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.tasks.loaded === true);

  let tasks = h.store.getSnapshot().active.tasks;
  assert.equal(tasks.supported, true);
  assert.equal(tasks.baseSupported, true);
  assert.equal(tasks.executeSupported, false);
  assert.equal(tasks.degradedReason, "write_disabled");
  assert.equal(tasks.items.length, 1);

  await h.store.openTaskDetail("task_1");
  tasks = h.store.getSnapshot().active.tasks;
  assert.equal(tasks.detail?.taskId, "task_1");
  assert.equal(tasks.detail?.events?.events.length, 1);
  assert.equal(tasks.detail?.evidence?.items.length, 1);

  // Reconcile & execute RPCs must refuse with ZERO send/status calls.
  assert.equal(await h.store.reconcileTaskStatus("task_1", CMD_1, REQ_1), null);
  assert.ok(h.store.getSnapshot().active.tasks.detail?.reconcileMessage);

  const ctx = h.store.getSnapshot().active.context;
  await assert.rejects(h.store.taskRequest(ctx, "bot/task/send", { taskId: "task_1" }), { code: "capability/unavailable" });
  await assert.rejects(
    h.store.taskRequest(ctx, "bot/task/status", { taskId: "task_1", commandId: CMD_1, requestId: REQ_1 }),
    { code: "capability/unavailable" },
  );
  assert.equal(h.rpcCalls.some(c => c.method === "bot/task/send" || c.method === "bot/task/status"), false);
});

// ---------------------------------------------------------------------------
// Scenario 3: Normal full flow (list, filters, shared view sync, evidence, events, cursors)
// ---------------------------------------------------------------------------

test("Scenario 3: Full read-only flow handles filters, list cursor reset, shared list/detail sync, UTF-8 evidence pagination, event dedup & resetRequired", async t => {
  let listPage1 = makeTaskView({ taskId: "task_1", revision: 2, syncedAt: 1_200, state: "running" });
  const task2 = makeTaskView({
    taskId: "task_2",
    revision: 1,
    syncedAt: 1_100,
    state: "completed",
    needsVerification: false,
    verificationReason: undefined,
    target: { ...listPage1.target, hostId: HOST_2, hostName: "Linux Box" },
  });
  let detailTask = makeTaskView({ taskId: "task_1", revision: 3, lastSeq: 3, syncedAt: 1_900, state: "waiting_answer" });
  let listCursorInvalidatedOnce = false;
  let evidenceCursorInvalidatedOnce = false;
  let eventsCallCount = 0;

  const exactUtf8Text = "  保留前后空格\r\n```ts\nconst x = 'e\u0301';\n```\n禁止自动推送  ";
  const evidencePage1 = makeEvidence("m1", {
    text: exactUtf8Text,
    replyTo: "m0",
    options: [{ id: "opt_a", text: "方案 A" }, { id: "opt_b", text: "方案 B" }],
    selectedIds: ["opt_a"],
    items: [{ id: "it_1", text: "条目 1" }],
    selectedItemId: "it_1",
    supersedes: "m_old",
    nonAnswer: "restriction",
    deniedActions: ["writeCode", "publishMR"],
  });
  const evidencePage2 = makeEvidence("m2", { text: "第二页证据\n含换行" });

  const h = await createTaskHarness(t, {
    handleTask: (frame, replyOk, replyErr) => {
      switch (frame.method) {
        case "bot/task/list": {
          if (frame.args.cursor === "cur_stale" && !listCursorInvalidatedOnce) {
            listCursorInvalidatedOnce = true;
            return replyErr("dsh/target-changed", "list version changed");
          }
          if (frame.args.cursor === "cur_page2") {
            return replyOk({ items: [task2], syncedAt: 1_600 });
          }
          let items = [listPage1, task2];
          if (frame.args.hostId) items = items.filter(x => x.target.hostId === frame.args.hostId);
          if (frame.args.state === "active") items = items.filter(x => x.state !== "completed");
          return replyOk({
            items: frame.args.hostId || frame.args.state ? items : [listPage1],
            ...(frame.args.hostId || frame.args.state
              ? {}
              : { nextCursor: listCursorInvalidatedOnce ? "cur_page2" : "cur_stale" }),
            syncedAt: 1_500,
          });
        }
        case "bot/task/get":
          return replyOk({
            task: detailTask,
            commands: [detailTask.latestCommand],
            pendingHints: [{
              taskId: "task_1",
              sessionId: "sess_1",
              kind: "question",
              interactionKey: "q_1",
              state: "open",
            }],
            files: [{
              snapshotId: "snap_1",
              taskId: "task_1",
              hostId: HOST_1,
              name: "report.md",
              bytes: 128,
              digest: DIGEST_A,
              state: "ready",
              pinned: false,
              updatedAt: 1_000,
            }],
            syncedAt: detailTask.syncedAt,
          });
        case "bot/task/events": {
          eventsCallCount++;
          if (eventsCallCount === 1) {
            // Initial load from afterSeq 0
            return replyOk({
              taskId: "task_1",
              revision: 3,
              events: [makeEvent(1, { revision: 3 }), makeEvent(2, { revision: 3, summary: "v1_seq2" })],
              nextSeq: 2,
              hasMore: true,
              resetRequired: false,
              syncedAt: 1_900,
            });
          }
          if (eventsCallCount === 2) {
            // Out-of-order + duplicate seq 2 with updated payload
            assert.equal(frame.args.afterSeq, 2);
            return replyOk({
              taskId: "task_1",
              revision: 3,
              events: [
                makeEvent(4, { revision: 3, summary: "seq4" }),
                makeEvent(2, { revision: 3, summary: "v2_seq2" }),
                makeEvent(3, { revision: 3, summary: "seq3" }),
              ],
              nextSeq: 4,
              hasMore: true,
              resetRequired: false,
              syncedAt: 1_950,
            });
          }
          if (eventsCallCount === 3) {
            // Signal resetRequired: true -> store must reset & refetch afterSeq: 0 + bot/task/get!
            assert.equal(frame.args.afterSeq, 4);
            detailTask = makeTaskView({
              taskId: "task_1",
              revision: 4,
              lastSeq: 2,
              syncedAt: 2_100,
              state: "running",
              contextId: "ctx_2",
              contextDigest: DIGEST_B,
              contextRevision: 2,
            });
            return replyOk({
              taskId: "task_1",
              revision: 4,
              events: [],
              nextSeq: 0,
              hasMore: false,
              resetRequired: true,
              syncedAt: 2_100,
            });
          }
          if (eventsCallCount === 4) {
            // Full refetch after resetRequired: must ask for afterSeq: 0!
            assert.equal(frame.args.afterSeq, 0);
            return replyOk({
              taskId: "task_1",
              revision: 4,
              events: [makeEvent(1, { revision: 4, summary: "reset_1" }), makeEvent(2, { revision: 4, summary: "reset_2" })],
              nextSeq: 2,
              hasMore: false,
              resetRequired: false,
              syncedAt: 2_100,
            });
          }
          // Subsequent refreshTaskDetail catches up incrementally from nextSeq even after revision bump.
          assert.equal(frame.args.afterSeq, 2);
          if (detailTask.revision === 4) {
            return replyOk({
              taskId: "task_1",
              revision: 4,
              events: [],
              nextSeq: 2,
              hasMore: false,
              resetRequired: false,
              syncedAt: 2_150,
            });
          }
          return replyOk({
            taskId: "task_1",
            revision: detailTask.revision,
            events: [makeEvent(3, { revision: detailTask.revision, summary: "rev5_3" })],
            nextSeq: 3,
            hasMore: false,
            resetRequired: false,
            syncedAt: detailTask.syncedAt,
          });
        }
        case "bot/task/context/read": {
          if (frame.args.contextId === "ctx_2") {
            return replyOk({
              items: [makeEvidence("m_rev2", { text: "修订后上下文" })],
              digest: DIGEST_B,
              revision: 2,
              deniedActions: ["publishMR"],
            });
          }
          if (frame.args.cursor === "ev_c1") {
            if (!evidenceCursorInvalidatedOnce) {
              return replyOk({
                items: [evidencePage2],
                digest: DIGEST_A,
                revision: 1,
                deniedActions: ["writeCode", "publishMR"],
              });
            }
            return replyErr("dsh/target-changed", "context revised");
          }
          return replyOk({
            items: [evidencePage1],
            nextCursor: "ev_c1",
            digest: DIGEST_A,
            revision: 1,
            deniedActions: ["writeCode", "publishMR"],
          });
        }
        default:
          return replyErr("protocol/unknown-method", frame.method);
      }
    },
  });

  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.tasks.loaded === true);
  assert.equal(h.store.getSnapshot().active.tasks.degradedReason, "none");
  assert.equal(h.store.getSnapshot().active.tasks.nextCursor, "cur_stale");

  // loadMoreTasks hits dsh/target-changed -> auto-resets cursor and reloads page 1 with fresh cursor "cur_page2"
  await h.store.loadMoreTasks();
  assert.equal(listCursorInvalidatedOnce, true);
  assert.equal(h.store.getSnapshot().active.tasks.nextCursor, "cur_page2");
  assert.deepEqual(h.store.getSnapshot().active.tasks.items.map(x => x.taskId), ["task_1"]);

  // Next loadMoreTasks paginates page 2 cleanly
  await h.store.loadMoreTasks();
  assert.deepEqual(h.store.getSnapshot().active.tasks.items.map(x => x.taskId), ["task_1", "task_2"]);
  assert.equal(h.store.getSnapshot().active.tasks.nextCursor, null);

  // Filters send exact hostId & state
  await h.store.setTaskFilters({ hostId: HOST_1, state: "active" });
  let listCalls = h.rpcCalls.filter(c => c.method === "bot/task/list");
  assert.deepEqual(listCalls.at(-1).args, { threadId: "thr_main", hostId: HOST_1, state: "active", limit: 30 });
  assert.equal(h.store.getSnapshot().active.tasks.hostFilter, HOST_1);
  assert.equal(h.store.getSnapshot().active.tasks.stateFilter, "active");

  // Open detail: syncs updated BotTaskView back into list[] so list & detail share the same BotTaskView!
  await h.store.openTaskDetail("task_1");
  let activeTasks = h.store.getSnapshot().active.tasks;
  assert.equal(activeTasks.detail?.task.revision, 3);
  assert.equal(activeTasks.detail?.task.state, "waiting_answer");
  assert.strictEqual(activeTasks.items.find(x => x.taskId === "task_1"), activeTasks.detail?.task);

  // Evidence preserves exact UTF-8 whitespace, newlines, replyTo, options, deniedActions
  const ev0 = activeTasks.detail?.evidence?.items[0];
  assert.equal(ev0.text, exactUtf8Text);
  assert.equal(ev0.replyTo, "m0");
  assert.deepEqual(ev0.options, [{ id: "opt_a", text: "方案 A" }, { id: "opt_b", text: "方案 B" }]);
  assert.deepEqual(ev0.selectedIds, ["opt_a"]);
  assert.deepEqual(ev0.deniedActions, ["writeCode", "publishMR"]);
  assert.deepEqual(activeTasks.detail?.evidence?.deniedActions, ["writeCode", "publishMR"]);

  // Evidence pagination merges cleanly in order
  await h.store.loadMoreTaskEvidence();
  assert.deepEqual(h.store.getSnapshot().active.tasks.detail?.evidence?.items.map(m => m.messageId), ["m1", "m2"]);
  assert.equal(h.store.getSnapshot().active.tasks.detail?.evidence?.nextCursor, null);

  // Event stream incremental merge: deduplicates seq 2 with latest payload & sorts ascending [1, 2, 3, 4]
  await h.store.loadMoreTaskEvents();
  assert.deepEqual(
    h.store.getSnapshot().active.tasks.detail?.events?.events.map(e => [e.seq, e.summary]),
    [[1, "event #1"], [2, "v2_seq2"], [3, "seq3"], [4, "seq4"]],
  );
  assert.equal(h.store.getSnapshot().active.tasks.detail?.events?.nextSeq, 4);

  // Event stream resetRequired: true -> triggers full bot/task/get + events(afterSeq: 0) + context/read (digest changed!)
  await h.store.loadMoreTaskEvents();
  activeTasks = h.store.getSnapshot().active.tasks;
  assert.equal(activeTasks.detail?.task.revision, 4);
  assert.strictEqual(activeTasks.items.find(x => x.taskId === "task_1"), activeTasks.detail?.task);
  assert.deepEqual(
    activeTasks.detail?.events?.events.map(e => [e.seq, e.summary]),
    [[1, "reset_1"], [2, "reset_2"]],
  );
  assert.equal(activeTasks.detail?.evidence?.contextId, "ctx_2");
  assert.equal(activeTasks.detail?.evidence?.digest, DIGEST_B);
  assert.deepEqual(activeTasks.detail?.evidence?.items.map(m => m.messageId), ["m_rev2"]);

  // Evidence dsh/target-changed resets cursor and reloads fresh detail + evidence
  evidenceCursorInvalidatedOnce = true;
  detailTask = makeTaskView({ taskId: "task_1", revision: 4, syncedAt: 2_150, contextId: "ctx_1", contextDigest: DIGEST_A, contextRevision: 1 });
  await h.store.refreshTaskDetail();
  assert.equal(h.store.getSnapshot().active.tasks.detail?.evidence?.nextCursor, "ev_c1");
  detailTask = makeTaskView({ taskId: "task_1", revision: 5, syncedAt: 2_200, contextId: "ctx_2", contextDigest: DIGEST_B, contextRevision: 2 });
  await h.store.loadMoreTaskEvidence();
  assert.equal(h.store.getSnapshot().active.tasks.detail?.evidence?.contextId, "ctx_2");
  assert.equal(h.store.getSnapshot().active.tasks.detail?.task.revision, 5);

  // closeTaskDetail closes detail cleanly without altering messages/thread or calling send/status
  const msgCountBefore = h.store.getSnapshot().active.messages.length;
  h.store.closeTaskDetail();
  assert.equal(h.store.getSnapshot().active.tasks.selectedTaskId, null);
  assert.equal(h.store.getSnapshot().active.tasks.detail, null);
  assert.equal(h.store.getSnapshot().active.messages.length, msgCountBefore);
  assert.equal(h.rpcCalls.some(c => c.method === "bot/task/send" || c.method === "bot/task/status"), false);
});

// ---------------------------------------------------------------------------
// Scenario 4: Cross-thread / cross-space / cross-task rejection & late response fencing
// ---------------------------------------------------------------------------

test("Scenario 4: Rejects cross-thread/cross-space/cross-task payloads and fences late responses across thread switch, generation bump, and registration epoch change", async t => {
  let listMode = "normal";
  let getMode = "normal";
  let evidenceMode = "normal";
  let deferredListReply = null;

  const h = await createTaskHarness(t, {
    handleTask: (frame, replyOk) => {
      if (frame.method === "bot/task/list") {
        const thr = frame.args.threadId;
        if (listMode === "defer") {
          deferredListReply = () => replyOk({ items: [makeTaskView({ taskId: "task_late", originThreadId: thr })], syncedAt: 3_000 });
          return;
        }
        if (listMode === "wrong_thread") {
          return replyOk({ items: [makeTaskView({ taskId: "task_bad_thr", originThreadId: "thr_other" })], syncedAt: 2_000 });
        }
        if (listMode === "wrong_space") {
          return replyOk({ items: [makeTaskView({ taskId: "task_bad_space", originThreadId: thr, spaceId: SPACE_2 })], syncedAt: 2_000 });
        }
        return replyOk({ items: [makeTaskView({ taskId: `task_${thr}`, originThreadId: thr })], syncedAt: 1_500 });
      }
      if (frame.method === "bot/task/get") {
        const thr = frame.args.threadId;
        if (getMode === "wrong_task_id") {
          return replyOk({ task: makeTaskView({ taskId: "task_other", originThreadId: thr }), commands: [], pendingHints: [], files: [], syncedAt: 2_000 });
        }
        if (getMode === "wrong_thread") {
          return replyOk({ task: makeTaskView({ taskId: frame.args.taskId, originThreadId: "thr_other" }), commands: [], pendingHints: [], files: [], syncedAt: 2_000 });
        }
        if (getMode === "wrong_space") {
          return replyOk({ task: makeTaskView({ taskId: frame.args.taskId, originThreadId: thr, spaceId: SPACE_2 }), commands: [], pendingHints: [], files: [], syncedAt: 2_000 });
        }
        const task = makeTaskView({ taskId: frame.args.taskId, originThreadId: thr });
        return replyOk({ task, commands: [task.latestCommand], pendingHints: [], files: [], syncedAt: 1_500 });
      }
      if (frame.method === "bot/task/events") {
        return replyOk({ taskId: frame.args.taskId, revision: 2, events: [], nextSeq: 0, hasMore: false, resetRequired: false, syncedAt: 1_500 });
      }
      if (frame.method === "bot/task/context/read") {
        const thr = frame.args.threadId;
        if (evidenceMode === "wrong_space") {
          return replyOk({ items: [makeEvidence("m_bad", { threadId: thr, spaceId: SPACE_2 })], digest: DIGEST_A, revision: 1, deniedActions: [] });
        }
        return replyOk({ items: [makeEvidence("m_ok", { threadId: thr })], digest: DIGEST_A, revision: 1, deniedActions: [] });
      }
    },
  });

  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.tasks.items[0]?.taskId === "task_thr_main");

  // Cross-thread & cross-space list responses are rejected without overwriting existing items
  listMode = "wrong_thread";
  await h.store.refreshTasks();
  assert.deepEqual(h.store.getSnapshot().active.tasks.items.map(x => x.taskId), ["task_thr_main"]);
  assert.ok(h.store.getSnapshot().active.tasks.error);

  listMode = "wrong_space";
  await h.store.refreshTasks();
  assert.deepEqual(h.store.getSnapshot().active.tasks.items.map(x => x.taskId), ["task_thr_main"]);
  assert.ok(h.store.getSnapshot().active.tasks.error);

  // Cross-task / cross-thread / cross-space detail responses are rejected
  listMode = "normal";
  for (const mode of ["wrong_task_id", "wrong_thread", "wrong_space"]) {
    getMode = mode;
    await h.store.openTaskDetail("task_reject");
    assert.equal(h.store.getSnapshot().active.tasks.detail, null);
    assert.ok(h.store.getSnapshot().active.tasks.error);
  }
  getMode = "normal";

  // Cross-space evidence response is rejected
  evidenceMode = "wrong_space";
  await h.store.openTaskDetail("task_thr_main");
  assert.equal(h.store.getSnapshot().active.tasks.detail?.evidence?.items.length, 0);
  assert.ok(h.store.getSnapshot().active.tasks.detail?.evidence?.error);
  evidenceMode = "normal";

  // Thread switch fences late response from previous thread!
  listMode = "defer";
  const staleRefresh = h.store.refreshTasks();
  await waitFor(() => typeof deferredListReply === "function");
  const releaseOldThreadReply = deferredListReply;
  deferredListReply = null;
  listMode = "normal";

  await h.store.selectThread("thr_second");
  await waitFor(() => h.store.getSnapshot().active?.tasks.items[0]?.taskId === "task_thr_second");
  assert.equal(h.store.getSnapshot().active.tasks.detail, null);

  // Now release stale thr_main reply -> MUST be discarded!
  releaseOldThreadReply();
  await staleRefresh;
  assert.deepEqual(h.store.getSnapshot().active.tasks.items.map(x => x.taskId), ["task_thr_second"]);

  // createThread, clearThread, deleteThread reset tasks cleanly
  const created = await h.store.createThread("新任务话题");
  await waitFor(() => h.store.getSnapshot().active?.tasks.items[0]?.taskId === `task_${created.threadId}`);
  await h.store.clearThread(created.threadId);
  await waitFor(() => h.store.getSnapshot().active?.tasks.loaded === true);
  await h.store.deleteThread(created.threadId);
  await waitFor(() => h.store.getSnapshot().active?.tasks.items[0]?.taskId === "task_thr_main");

  // Account/connection generation bump discards late task response!
  listMode = "defer";
  const genStale = h.store.refreshTasks();
  await waitFor(() => typeof deferredListReply === "function");
  const releaseGenStale = deferredListReply;
  deferredListReply = null;
  h.bumpGeneration();
  releaseGenStale();
  await genStale;
  assert.equal(h.store.getSnapshot().active.tasks.items.some(x => x.taskId === "task_late"), false);

  // Registration epoch bump IMMEDIATELY wipes all task state!
  await h.store.openBot(h.nodeId, h.botId);
  h.setRegEpoch(2);
  h.store.confirmRegistration({ registrationId: h.registrationId, epoch: 2 });
  assert.deepEqual(h.store.getSnapshot().active.tasks.items, []);
  assert.equal(h.store.getSnapshot().active.tasks.detail, null);
  assert.equal(h.store.getSnapshot().active.tasks.selectedTaskId, null);
});

// ---------------------------------------------------------------------------
// Scenario 5: Revocation (bot/access/revoked and permission/denied)
// ---------------------------------------------------------------------------

test("Scenario 5: bot/access/revoked and permission/denied immediately wipe items, detail, evidence, and events", async t => {
  let denyGet = false;
  let denyList = false;
  const task1 = makeTaskView({ taskId: "task_1" });
  const task2 = makeTaskView({ taskId: "task_2" });

  const h = await createTaskHarness(t, {
    handleTask: (frame, replyOk, replyErr) => {
      if (frame.method === "bot/task/list") {
        if (denyList) return replyErr("permission/denied", "task access revoked");
        return replyOk({ items: [task1, task2], syncedAt: 1_500 });
      }
      if (frame.method === "bot/task/get") {
        if (denyGet) return replyErr("permission/denied", "task grant revoked");
        const task = frame.args.taskId === "task_2" ? task2 : task1;
        return replyOk({ task, commands: [task.latestCommand], pendingHints: [], files: [], syncedAt: 1_500 });
      }
      if (frame.method === "bot/task/events") {
        return replyOk({ taskId: frame.args.taskId, revision: 2, events: [makeEvent(1, { taskId: frame.args.taskId })], nextSeq: 1, hasMore: false, resetRequired: false, syncedAt: 1_500 });
      }
      if (frame.method === "bot/task/context/read") {
        return replyOk({ items: [makeEvidence("m1")], digest: DIGEST_A, revision: 1, deniedActions: [] });
      }
    },
  });

  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.tasks.items.length === 2);
  await h.store.openTaskDetail("task_1");
  assert.ok(h.store.getSnapshot().active.tasks.detail?.evidence?.items.length === 1);
  assert.ok(h.store.getSnapshot().active.tasks.detail?.events?.events.length === 1);

  // 5a: permission/denied on openTaskDetail removes that task from items & closes detail (wiping evidence/events)
  denyGet = true;
  await h.store.openTaskDetail("task_1");
  assert.deepEqual(h.store.getSnapshot().active.tasks.items.map(x => x.taskId), ["task_2"]);
  assert.equal(h.store.getSnapshot().active.tasks.selectedTaskId, null);
  assert.equal(h.store.getSnapshot().active.tasks.detail, null);
  assert.ok(h.store.getSnapshot().active.tasks.error);

  // 5b: permission/denied on refreshTasks wipes ALL items, detail, evidence, events
  denyGet = false;
  await h.store.openTaskDetail("task_2");
  assert.equal(h.store.getSnapshot().active.tasks.detail?.taskId, "task_2");
  denyList = true;
  await h.store.refreshTasks();
  assert.deepEqual(h.store.getSnapshot().active.tasks.items, []);
  assert.equal(h.store.getSnapshot().active.tasks.selectedTaskId, null);
  assert.equal(h.store.getSnapshot().active.tasks.detail, null);
  assert.equal(h.store.getSnapshot().active.tasks.degradedReason, "no_permission");

  // 5c: bot/access/revoked push IMMEDIATELY wipes everything and marks degradedReason: "revoked"
  denyList = false;
  await h.store.refreshTasks();
  await h.store.openTaskDetail("task_1");
  assert.equal(h.store.getSnapshot().active.tasks.items.length, 2);
  assert.ok(h.store.getSnapshot().active.tasks.detail);

  for (const sock of h.activeSockets) {
    sock.send(encodeBotFrame({
      t: "bot/access/revoked",
      nodeId: h.nodeId,
      botId: h.botId,
      accountId: h.accountId,
      reason: "grant_revoked",
      at: Date.now(),
    }));
  }
  await waitFor(() => h.store.getSnapshot().active?.connectionState === "revoked");
  const wiped = h.store.getSnapshot().active.tasks;
  assert.equal(wiped.degradedReason, "revoked");
  assert.deepEqual(wiped.items, []);
  assert.equal(wiped.selectedTaskId, null);
  assert.equal(wiped.detail, null);
  assert.equal(wiped.syncedAt, null);
});

// ---------------------------------------------------------------------------
// Scenario 6: Disconnect -> offline snapshot -> reconnect read-only refresh (ZERO send/status)
// ---------------------------------------------------------------------------

test("Scenario 6: Disconnect retains read-only offline snapshot and reconnect refreshes strictly read-only with ZERO send/status calls", async t => {
  let version = 1;
  const h = await createTaskHarness(t, {
    handleTask: (frame, replyOk) => {
      const syncedAt = version === 1 ? 1_500 : 2_500;
      const task = makeTaskView({
        taskId: "task_1",
        revision: version + 1,
        syncedAt,
        state: version === 1 ? "running" : "completed",
        needsVerification: false,
        verificationReason: undefined,
      });
      switch (frame.method) {
        case "bot/task/list":
          return replyOk({ items: [task], syncedAt });
        case "bot/task/get":
          return replyOk({ task, commands: [task.latestCommand], pendingHints: [], files: [], syncedAt });
        case "bot/task/events":
          return replyOk({
            taskId: "task_1",
            revision: task.revision,
            events: [makeEvent(version, { revision: task.revision })],
            nextSeq: version,
            hasMore: false,
            resetRequired: false,
            syncedAt,
          });
        case "bot/task/context/read":
          return replyOk({ items: [makeEvidence("m1")], digest: DIGEST_A, revision: 1, deniedActions: [] });
        default:
          assert.fail(`forbidden method during connect/reconnect: ${frame.method}`);
      }
    },
  });

  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.tasks.loaded === true);
  await h.store.openTaskDetail("task_1");
  assert.equal(h.store.getSnapshot().active.tasks.syncedAt, 1_500);
  assert.equal(h.store.getSnapshot().active.tasks.detail?.task.state, "running");

  // Drop socket -> offline read-only snapshot retained with last syncedAt
  h.dropSockets();
  await waitFor(() => h.store.getSnapshot().active?.connectionState === "offline");
  const offlineTasks = h.store.getSnapshot().active.tasks;
  assert.equal(offlineTasks.degradedReason, "offline");
  assert.equal(offlineTasks.loading, false);
  assert.equal(offlineTasks.loadingMore, false);
  assert.equal(offlineTasks.syncedAt, 1_500);
  assert.equal(offlineTasks.items.length, 1);
  assert.equal(offlineTasks.detail?.taskId, "task_1");
  assert.equal(offlineTasks.detail?.loading, false);
  assert.equal(offlineTasks.detail?.reconciling, false);
  assert.equal(offlineTasks.detail?.evidence?.items.length, 1);

  // Reconnect with same scope -> keeps snapshot momentarily, then strictly read-only refreshes list & open detail!
  version = 2;
  await h.store.reconnectActive();
  await waitFor(() => h.store.getSnapshot().active?.tasks.syncedAt === 2_500
    && h.store.getSnapshot().active?.tasks.detail?.task.state === "completed");
  assert.equal(h.store.getSnapshot().active.tasks.degradedReason, "none");
  assert.strictEqual(
    h.store.getSnapshot().active.tasks.items[0],
    h.store.getSnapshot().active.tasks.detail?.task,
  );

  // Assert ZERO send/status calls across connect, list refresh, detail open, disconnect, and reconnect!
  assert.equal(h.rpcCalls.some(c => c.method === "bot/task/send" || c.method === "bot/task/status"), false);

  // Reconnect with a DIFFERENT managedSkillSpaceId resets old tasks instead of preserving them!
  h.setSpaceId(SPACE_2);
  h.setTaskHandler((frame, replyOk) => {
    if (frame.method === "bot/task/list") {
      return replyOk({ items: [makeTaskView({ taskId: "task_space2", spaceId: SPACE_2, syncedAt: 3_500 })], syncedAt: 3_500 });
    }
    assert.fail(`detail from previous space should NOT be auto-refreshed: ${frame.method}`);
  });
  h.dropSockets();
  await waitFor(() => h.store.getSnapshot().active?.connectionState === "offline");
  await h.store.reconnectActive();
  await waitFor(() => h.store.getSnapshot().active?.tasks.items[0]?.taskId === "task_space2");
  assert.equal(h.store.getSnapshot().active.tasks.selectedTaskId, null);
  assert.equal(h.store.getSnapshot().active.tasks.detail, null);
});

// ---------------------------------------------------------------------------
// Scenario 7: Explicit reconcileTaskStatus (with tasksExecute: true)
// ---------------------------------------------------------------------------

test("Scenario 7: Explicit reconcileTaskStatus enforces coordinates, deduplicates concurrent calls, handles unknown/failed/completed, and NEVER calls bot/task/send", async t => {
  let currentTask = makeTaskView({ taskId: "task_1", state: "verifying" });
  let statusBehavior = "unknown";
  let deferredStatusReply = null;

  const h = await createTaskHarness(t, {
    handleTask: (frame, replyOk, replyErr) => {
      switch (frame.method) {
        case "bot/task/list":
          return replyOk({ items: [currentTask], syncedAt: currentTask.syncedAt });
        case "bot/task/get":
          return replyOk({ task: currentTask, commands: [currentTask.latestCommand], pendingHints: [], files: [], syncedAt: currentTask.syncedAt });
        case "bot/task/events":
          return replyOk({
            taskId: "task_1",
            revision: currentTask.revision,
            events: [makeEvent(1, { revision: currentTask.revision })],
            nextSeq: 1,
            hasMore: false,
            resetRequired: false,
            syncedAt: currentTask.syncedAt,
          });
        case "bot/task/context/read":
          return replyOk({ items: [makeEvidence("m1")], digest: DIGEST_A, revision: 1, deniedActions: [] });
        case "bot/task/status": {
          assert.deepEqual(frame.args, {
            threadId: "thr_main",
            taskId: "task_1",
            commandId: CMD_1,
            requestId: REQ_1,
          });
          if (statusBehavior === "defer_unknown") {
            deferredStatusReply = () => replyOk({ requestId: REQ_1, phase: "unknown" });
            return;
          }
          if (statusBehavior === "err_result_unknown") {
            return replyErr("dsh/result-unknown", "unknown host outcome");
          }
          if (statusBehavior === "wrong_req_id") {
            return replyOk({ requestId: REQ_2, phase: "completed", sessionId: "sess_1", turnId: "turn_1", sourceSeq: 7 });
          }
          if (statusBehavior === "failed") {
            const failedCmd = {
              ...currentTask.latestCommand,
              phase: "failed",
              turnId: "turn_1",
              sourceSeq: 5,
              needsVerification: false,
            };
            delete failedCmd.verificationReason;
            currentTask = makeTaskView({
              taskId: "task_1",
              state: "failed",
              revision: 3,
              syncedAt: 2_000,
              latestCommand: failedCmd,
              needsVerification: false,
              verificationReason: undefined,
            });
            return replyOk({ requestId: REQ_1, phase: "failed", sessionId: "sess_1", turnId: "turn_1", sourceSeq: 5 });
          }
          if (statusBehavior === "completed") {
            const completedCmd = {
              ...currentTask.latestCommand,
              phase: "completed",
              turnId: "turn_9",
              sourceSeq: 8,
              needsVerification: false,
            };
            delete completedCmd.verificationReason;
            currentTask = makeTaskView({
              taskId: "task_1",
              state: "completed",
              revision: 4,
              syncedAt: 3_000,
              latestCommand: completedCmd,
              needsVerification: false,
              verificationReason: undefined,
            });
            return replyOk({ requestId: REQ_1, phase: "completed", sessionId: "sess_1", turnId: "turn_9", sourceSeq: 8 });
          }
          return replyOk({ requestId: REQ_1, phase: "unknown" });
        }
        default:
          assert.fail(`unexpected method: ${frame.method}`);
      }
    },
  });

  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.tasks.loaded === true);
  await h.store.openTaskDetail("task_1");

  // 7a: Missing / empty / mismatched coordinates refused WITHOUT sending any RPC
  for (const [cmdId, reqId] of [["", REQ_1], [CMD_1, ""], [CMD_2, REQ_1], [CMD_1, REQ_2]]) {
    const res = await h.store.reconcileTaskStatus("task_1", cmdId, reqId);
    assert.equal(res, null);
    assert.equal(h.store.getSnapshot().active.tasks.detail?.reconcileMessage, "缺少原命令坐标，请前往工作台核对");
  }
  assert.equal(h.rpcCalls.filter(c => c.method === "bot/task/status").length, 0);

  // 7b: Concurrent double-click sends bot/task/status EXACTLY ONCE; unknown keeps verifying + exact message
  statusBehavior = "defer_unknown";
  const p1 = h.store.reconcileTaskStatus("task_1", CMD_1, REQ_1);
  const p2 = h.store.reconcileTaskStatus("task_1", CMD_1, REQ_1);
  assert.equal(await p2, null);
  await waitFor(() => typeof deferredStatusReply === "function");
  assert.equal(h.store.getSnapshot().active.tasks.detail?.reconciling, true);
  deferredStatusReply();
  const r1 = await p1;
  assert.deepEqual(r1, { requestId: REQ_1, phase: "unknown" });
  assert.equal(h.rpcCalls.filter(c => c.method === "bot/task/status").length, 1);
  assert.equal(h.store.getSnapshot().active.tasks.detail?.reconciling, false);
  assert.equal(h.store.getSnapshot().active.tasks.detail?.task.state, "verifying");
  assert.equal(h.store.getSnapshot().active.tasks.detail?.task.needsVerification, true);
  assert.equal(h.store.getSnapshot().active.tasks.detail?.task.verificationReason, "receipt_unknown");
  assert.equal(
    h.store.getSnapshot().active.tasks.detail?.reconcileMessage,
    "结果待核实，未自动重发；请检查原主机或前往工作台核对",
  );

  // 7c: dsh/result-unknown error shows verifying message, never retries, returns null
  statusBehavior = "err_result_unknown";
  assert.equal(await h.store.reconcileTaskStatus("task_1", CMD_1, REQ_1), null);
  assert.equal(
    h.store.getSnapshot().active.tasks.detail?.reconcileMessage,
    "结果待核实，未自动重发；请检查原主机或前往工作台核对",
  );
  assert.equal(h.rpcCalls.filter(c => c.method === "bot/task/status").length, 2);

  // 7d: Receipt with wrong requestId is rejected cleanly
  statusBehavior = "wrong_req_id";
  assert.equal(await h.store.reconcileTaskStatus("task_1", CMD_1, REQ_1), null);
  assert.equal(h.store.getSnapshot().active.tasks.detail?.task.state, "verifying");

  // 7e: completed receipt reconciles both detail and list[], pulls fresh detail
  statusBehavior = "completed";
  const rComp = await h.store.reconcileTaskStatus("task_1", CMD_1, REQ_1);
  assert.equal(rComp?.phase, "completed");
  assert.equal(h.store.getSnapshot().active.tasks.detail?.task.state, "completed");
  assert.equal(h.store.getSnapshot().active.tasks.detail?.task.needsVerification, false);
  assert.equal(h.store.getSnapshot().active.tasks.items[0].state, "completed");
  assert.strictEqual(
    h.store.getSnapshot().active.tasks.items[0],
    h.store.getSnapshot().active.tasks.detail?.task,
  );

  // 7f: failed receipt on a verifying task transitions to failed cleanly
  currentTask = makeTaskView({ taskId: "task_1", state: "verifying", revision: 5, syncedAt: 3_500 });
  await h.store.refreshTaskDetail("task_1");
  assert.equal(h.store.getSnapshot().active.tasks.detail?.task.state, "verifying");
  statusBehavior = "failed";
  const rFail = await h.store.reconcileTaskStatus("task_1", CMD_1, REQ_1);
  assert.equal(rFail?.phase, "failed");
  assert.equal(h.store.getSnapshot().active.tasks.detail?.task.state, "failed");
  assert.equal(h.store.getSnapshot().active.tasks.items[0].state, "failed");

  // Assert ZERO calls to bot/task/send across entire test!
  assert.equal(h.rpcCalls.some(c => c.method === "bot/task/send"), false);
});

test("P4-A review regressions: receipt invariants, concurrent refresh+reconcile, monotonic events across revision, clock-skew guard, host revoke eviction, dshConnection toggle-off", async t => {
  // 1) Pure reconcileTaskCommandView invariants:
  // accepted stays verifying; bound maps to binding without mutating target.sessionId; cancelled dropping turnId conflicts.
  const baseTask = makeTaskView({
    taskId: "task_r1",
    state: "verifying",
    target: {
      hostId: HOST_1, hostName: "Mac Studio", projectId: "proj_1", versionFamily: "4.5",
      workspaceId: "ws_1", title: "Demo Workspace", hostOnline: true,
    },
    latestCommand: {
      commandId: CMD_1, requestId: REQ_1, kind: "message", revision: 1,
      phase: "unknown", needsVerification: true, verificationReason: "receipt_unknown",
    },
  });
  const accRes = reconcileTaskCommandView(baseTask, [baseTask.latestCommand], CMD_1, {
    requestId: REQ_1, phase: "accepted", sessionId: "sess_1",
  }, 2_000);
  assert.equal(accRes.consistent, true);
  assert.equal(accRes.task.state, "verifying");
  assert.equal(accRes.task.needsVerification, true);
  assert.equal(accRes.task.verificationReason, "receipt_unknown");
  assert.equal(accRes.commands[0].needsVerification, true);

  const bindCmd = {
    commandId: CMD_2, requestId: REQ_2, kind: "bind", revision: 1,
    phase: "unknown", needsVerification: true, verificationReason: "receipt_unknown",
  };
  const bindTask = makeTaskView({
    taskId: "task_r2",
    state: "verifying",
    target: {
      hostId: HOST_1, hostName: "Mac Studio", projectId: "proj_1", versionFamily: "4.5",
      workspaceId: "ws_1", title: "Unbound", hostOnline: true,
    },
    latestCommand: bindCmd,
  });
  const boundRes = reconcileTaskCommandView(bindTask, [bindCmd], CMD_2, {
    requestId: REQ_2, phase: "bound", sessionId: "sess_new",
  }, 2_000);
  assert.equal(boundRes.consistent, true);
  assert.equal(boundRes.task.state, "binding");
  assert.equal(boundRes.task.target.sessionId, undefined, "reconcile must not adopt unbound target.sessionId");

  const runningCmd = {
    commandId: CMD_1, requestId: REQ_1, kind: "message", revision: 1,
    phase: "running", sessionId: "sess_1", turnId: "turn_bound", sourceSeq: 5, needsVerification: false,
  };
  const runTask = makeTaskView({ taskId: "task_r3", state: "running", latestCommand: runningCmd });
  const badCancel = reconcileTaskCommandView(runTask, [runningCmd], CMD_1, {
    requestId: REQ_1, phase: "cancelled", sessionId: "sess_1", sourceSeq: 6,
  }, 2_000);
  assert.equal(badCancel.consistent, false, "cancelled dropping an already-bound turnId must flag conflict");

  const termCmd = {
    commandId: CMD_1, requestId: REQ_1, kind: "message", revision: 1,
    phase: "cancelled", sessionId: "sess_1", sourceSeq: 6, needsVerification: false,
  };
  const termTask = makeTaskView({ taskId: "task_r4", state: "cancelled", latestCommand: termCmd });
  const badTerm = reconcileTaskCommandView(termTask, [termCmd], CMD_1, {
    requestId: REQ_1, phase: "cancelled", sessionId: "sess_1", turnId: "turn_unexpected", sourceSeq: 6,
  }, 2_000);
  assert.equal(badTerm.consistent, false, "terminal command must reject newly injected turnId");

  // 2) Store regressions: concurrent refreshTaskDetail during reconcileTaskStatus + monotonic events across revision + clock skew + eviction + toggle-off
  let currentTask = makeTaskView({
    taskId: "task_1",
    revision: 2,
    lastSeq: 35,
    state: "verifying",
    syncedAt: 5_000,
  });
  let listTasks = [currentTask];
  let listClockSkew = false;
  let releaseStatus = null;
  let failGetTask = false;
  const h = await createTaskHarness(t, {
    handleTask: (frame, replyOk, replyErr) => {
      switch (frame.method) {
        case "bot/task/list":
          if (listClockSkew) {
            // Simulate an older in-flight verifying list response with higher server clock.
            return replyOk({
              items: [makeTaskView({ taskId: "task_1", revision: 2, lastSeq: 35, state: "verifying", syncedAt: 999_999 })],
              syncedAt: 999_999,
            });
          }
          return replyOk({ items: listTasks, syncedAt: 5_500 });
        case "bot/task/get":
          if (failGetTask) return replyErr("dsh/host-offline", "offline");
          return replyOk({
            task: currentTask,
            commands: currentTask.latestCommand ? [currentTask.latestCommand] : [],
            pendingHints: [],
            files: [],
            syncedAt: 5_500,
          });
        case "bot/task/events": {
          const afterSeq = frame.args.afterSeq;
          if (afterSeq === 0) {
            const page = Array.from({ length: 30 }, (_, i) => makeEvent(i + 1, { revision: currentTask.revision }));
            return replyOk({ taskId: "task_1", revision: currentTask.revision, events: page, nextSeq: 30, hasMore: true, resetRequired: false, syncedAt: 5_500 });
          }
          if (afterSeq === 30) {
            const page = Array.from({ length: 5 }, (_, i) => makeEvent(31 + i, { revision: currentTask.revision }));
            return replyOk({ taskId: "task_1", revision: currentTask.revision, events: page, nextSeq: 35, hasMore: false, resetRequired: false, syncedAt: 5_500 });
          }
          return replyOk({
            taskId: "task_1",
            revision: currentTask.revision,
            events: [makeEvent(afterSeq + 1, { revision: currentTask.revision })],
            nextSeq: afterSeq + 1,
            hasMore: false,
            resetRequired: false,
            syncedAt: 5_500,
          });
        }
        case "bot/task/context/read":
          return replyOk({ items: [makeEvidence("m_1")], digest: DIGEST_A, revision: 1, deniedActions: [] });
        case "bot/task/status":
          return new Promise(resolve => {
            releaseStatus = () => {
              const doneCmd = {
                commandId: CMD_1, requestId: REQ_1, kind: "message", revision: 1,
                phase: "completed", sessionId: "sess_1", turnId: "turn_7", sourceSeq: 9, needsVerification: false,
              };
              currentTask = makeTaskView({
                taskId: "task_1", revision: 2, lastSeq: 36, state: "completed",
                latestCommand: doneCmd, needsVerification: false, verificationReason: undefined, syncedAt: 6_000,
              });
              listTasks = [currentTask];
              replyOk({ requestId: REQ_1, phase: "completed", sessionId: "sess_1", turnId: "turn_7", sourceSeq: 9 });
              resolve();
            };
          });
        case "bot/dsh/connection":
          return replyOk({ botEnabled: false, hosts: [] });
        default:
          return replyErr("protocol/unknown-method", frame.method);
      }
    },
  });

  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.tasks.loaded === true);
  await h.store.openTaskDetail("task_1");
  await h.store.loadMoreTaskEvents("task_1");
  assert.equal(h.store.getSnapshot().active.tasks.detail?.events?.events.length, 35);

  // Task revision bumps (2 -> 3) while 35 events are loaded -> refreshTaskDetail catches up incrementally to 36 without discarding 31..35!
  currentTask = { ...currentTask, revision: 3 };
  await h.store.refreshTaskDetail("task_1");
  assert.equal(h.store.getSnapshot().active.tasks.detail?.events?.events.length, 36);
  assert.equal(h.store.getSnapshot().active.tasks.detail?.events?.nextSeq, 36);

  // Concurrent refreshTaskDetail during in-flight reconcileTaskStatus MUST NOT strand detail.reconciling === true!
  const recPromise = h.store.reconcileTaskStatus("task_1", CMD_1, REQ_1);
  await waitFor(() => typeof releaseStatus === "function");
  assert.equal(h.store.getSnapshot().active.tasks.detail?.reconciling, true);
  await h.store.refreshTaskDetail("task_1");
  releaseStatus();
  const receipt = await recPromise;
  assert.equal(receipt?.phase, "completed");
  assert.equal(h.store.getSnapshot().active.tasks.detail?.reconciling, false);
  assert.equal(h.store.getSnapshot().active.tasks.detail?.task.state, "completed");

  // Clock skew guard: older verifying list with higher server syncedAt MUST NOT downgrade completed task!
  listClockSkew = true;
  await h.store.refreshTasks();
  assert.equal(h.store.getSnapshot().active.tasks.detail?.task.state, "completed");
  assert.equal(h.store.getSnapshot().active.tasks.items[0].state, "completed");
  listClockSkew = false;

  // Complete unfiltered list omitting open task (e.g. host revoked) closes open detail immediately!
  listTasks = [];
  await h.store.refreshTasks();
  assert.equal(h.store.getSnapshot().active.tasks.detail, null);
  assert.equal(h.store.getSnapshot().active.tasks.selectedTaskId, null);

  // openTaskDetail error on uncached task clears selectedTaskId!
  failGetTask = true;
  await h.store.openTaskDetail("task_missing");
  assert.equal(h.store.getSnapshot().active.tasks.selectedTaskId, null);
  assert.equal(h.store.getSnapshot().active.tasks.detail, null);
  failGetTask = false;

  // Toggle Bot DSH dispatch OFF via dshConnection clears active.tasks immediately!
  listTasks = [currentTask];
  await h.store.refreshTasks();
  assert.equal(h.store.getSnapshot().active.tasks.items.length, 1);
  const ctx = h.store.getSnapshot().active.context;
  await h.store.dshConnection(ctx, { action: "toggle", botEnabled: false });
  assert.equal(h.store.getSnapshot().active.tasks.items.length, 0);
  assert.equal(h.store.getSnapshot().active.tasks.degradedReason, "no_permission");
});
