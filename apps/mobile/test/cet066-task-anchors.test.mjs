import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BOT_CAP_DISPATCH_CONFIG, BOT_CAP_DISPATCH_RECEIPTS, BOT_CAP_DSH_DISPATCH, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_THREADS } from "@dsh-mobile/protocol";
import { resolveTaskAnchors } from "../src/chat/bot-task-anchors.ts";
import { PrivateDispatchController } from "../src/store/private-dispatch.ts";
import { PrivateRequests } from "../src/store/private-requests.ts";

const makeTask = (overrides = {}) => ({
  dispatchId: "dsp_1",
  attemptId: "att_1",
  sendRequestId: `bot_${"a".repeat(32)}`,
  source: {
    threadId: "th_a",
    requestId: "r1",
    turnId: "turn_1",
    sourceMessageId: "user:turn_1",
    sourceKind: "user",
    sourceRevision: 1,
  },
  target: { hostId: `h_${"1".repeat(32)}`, workspaceId: "ws_1", route: "ordinary", mode: "create" },
  boundSessionId: "sess_1",
  revision: 2,
  title: "测试任务",
  hostName: "Mac mini",
  workspaceName: "dsh-mobie-control",
  origin: "host_default",
  statusText: "已完成",
  actualTruncated: false,
  requested: { provider: "deepseek", model: "deepseek-reasoner", effortMode: "default", effectiveDefault: "high" },
  verification: "matched",
  delivery: "accepted",
  result: "succeeded",
  freshness: "current",
  updatedAt: 200,
  files: [],
  canOpenWorkbench: true,
  ...overrides,
});

test("CET-066 App: resolveTaskAnchors pins task below Bot reply on cold history (privateOperations & turnId)", () => {
  const userMsg = { messageId: "user:turn_1", role: "user", text: "派发任务", createdAt: 100 };
  const asst1 = { messageId: "msg_asst_1", role: "assistant", text: "正在准备配置", createdAt: 120 };
  const asst2 = { messageId: "msg_asst_2", role: "assistant", text: "已打开确认卡", createdAt: 140 };
  const receiptMsg = {
    messageId: "drec:att_1:succeeded",
    role: "assistant",
    text: "电脑任务已完成",
    createdAt: 500,
    dispatchReceipt: {
      dispatchId: "dsp_1",
      attemptId: "att_1",
      milestone: "succeeded",
      hostId: `h_${"1".repeat(32)}`,
      hostName: "Mac mini",
      workspaceName: "dsh-mobie-control",
      sessionId: "sess_1",
    },
  };
  const messages = [userMsg, asst1, asst2, receiptMsg];
  const located = new Map(messages.map(m => [m.messageId, m]));

  // Case 1: cold history with empty WeakMap (`turnIdFor` returns undefined), only `privateOperations` binds assistant.
  const viaOps = resolveTaskAnchors({
    messages,
    locatedMessages: located,
    tasks: [makeTask()],
    threadId: "th_a",
    privateOperations: [
      {
        operationId: "op_1",
        revision: 1,
        at: 140,
        label: "dispatch",
        steps: [],
        total: 0,
        truncated: false,
        source: { threadId: "th_a", requestId: "r1", turnId: "turn_1", sourceMessageId: "msg_asst_2", sourceKind: "assistant", sourceRevision: 1 },
      },
      // Cross-topic operation must be ignored!
      {
        operationId: "op_other",
        revision: 1,
        at: 150,
        label: "dispatch",
        steps: [],
        total: 0,
        truncated: false,
        source: { threadId: "th_other", requestId: "r2", turnId: "turn_1", sourceMessageId: "msg_asst_1", sourceKind: "assistant", sourceRevision: 1 },
      },
    ],
    turnIdFor: () => undefined,
  });
  assert.deepEqual(viaOps.byMessageId.get("msg_asst_2")?.map(t => t.attemptId), ["att_1"]);
  assert.equal(viaOps.byMessageId.has("user:turn_1"), false);
  assert.equal(viaOps.byMessageId.has("drec:att_1:succeeded"), false);

  // Case 2: server `BotHistoryItem.turnId` binds both assistant messages -> pins to LAST non-receipt reply (`msg_asst_2`).
  const turnMap = new Map([["msg_asst_1", "turn_1"], ["msg_asst_2", "turn_1"], ["drec:att_1:succeeded", "turn_1"]]);
  const viaTurn = resolveTaskAnchors({
    messages,
    locatedMessages: located,
    tasks: [makeTask()],
    threadId: "th_a",
    turnIdFor: m => turnMap.get(m.messageId),
  });
  assert.deepEqual(viaTurn.byMessageId.get("msg_asst_2")?.map(t => t.attemptId), ["att_1"]);
  assert.equal(viaTurn.byMessageId.has("drec:att_1:succeeded"), false);

  // No authenticated assistant reply yet. Never attach a live card to a user bubble.
  const noReply = resolveTaskAnchors({
    messages: [userMsg],
    locatedMessages: new Map([[userMsg.messageId, userMsg]]),
    tasks: [makeTask()],
    threadId: "th_a",
    turnIdFor: () => undefined,
  });
  assert.equal(noReply.byMessageId.size, 0);
  assert.deepEqual(noReply.unanchored.map(t => t.attemptId), ["att_1"]);

  // Case 4: multi-topic task isolation — tasks from another thread are skipped.
  const otherTopicTask = makeTask({ attemptId: "att_other", source: { ...makeTask().source, threadId: "th_b" } });
  const isolated = resolveTaskAnchors({
    messages,
    locatedMessages: located,
    tasks: [otherTopicTask],
    threadId: "th_a",
    turnIdFor: m => turnMap.get(m.messageId),
  });
  assert.equal(isolated.byMessageId.size, 0);
  assert.equal(isolated.unanchored.length, 0);

  // Case 5: missing/empty threadId fails closed instead of matching cross-topic tasks.
  const noThread = resolveTaskAnchors({
    messages,
    locatedMessages: located,
    tasks: [makeTask()],
    threadId: null,
    turnIdFor: m => turnMap.get(m.messageId),
  });
  assert.equal(noThread.byMessageId.size, 0);
  assert.equal(noThread.unanchored.length, 0);
});

test("CET-066 App: PrivateDispatchController emits before onTaskUpdated and suppresses duplicate receipt notifications", async () => {
  const store = new Map();
  const requests = new PrivateRequests({
    get: async k => store.get(k) ?? null,
    set: async (k, v) => { store.set(k, v); },
    delete: async k => { store.delete(k); },
  });
  const events = [];
  const taskV1 = makeTask({ revision: 1, result: "running" });
  const taskV2 = makeTask({ revision: 2, result: "succeeded", receiptMessageId: "drec:att_1:succeeded" });
  let nextTask = taskV2;
  const conn = {
    context: {
      nodeId: "bn_1", botId: "bot_1", accountId: "acc_1",
      threadId: "th_a", threadsSummary: { activeThreadId: "th_a", totalCount: 1 },
      privateRecords: true, privateApproval: true, replyActions: true, dshDispatch: true, dispatchConfig: true,
      negotiatedCaps: [BOT_CAP_THREADS, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_DSH_DISPATCH, BOT_CAP_DISPATCH_CONFIG],
    },
    isOpen: () => true,
    rpc: async method => {
      if (method === "bot/dispatch/inspect") return { task: nextTask };
      throw new Error(`unexpected ${method}`);
    },
  };
  const controller = new PrivateDispatchController({
    requests,
    getConnection: () => conn,
    getOwnerKeys: () => ({ scope: "s".repeat(64), login: "l".repeat(64) }),
    getTopic: () => ({ threadId: "th_a" }),
    onTaskUpdated: task => {
      events.push(`notify:${task.revision}:${task.receiptMessageId ?? "none"}:busy=${controller.getSnapshot().inspectingTaskIds.length}`);
    },
  });
  controller.subscribe(() => {
    const snap = controller.getSnapshot();
    const t = snap.tasks["att_1"];
    events.push(`emit:${t?.revision ?? 0}:${t?.receiptMessageId ?? "none"}:busy=${snap.inspectingTaskIds.length}`);
  });
  controller.ingestTasks([taskV1]);
  assert.deepEqual(events, ["emit:1:none:busy=0", "notify:1:none:busy=0"]);
  events.length = 0;

  await controller.inspectTask(taskV1.dispatchId, taskV1.attemptId, { silent: true });
  assert.deepEqual(events, ["emit:2:drec:att_1:succeeded:busy=0", "notify:2:drec:att_1:succeeded:busy=0"]);
  events.length = 0;

  // Same revision and same receiptMessageId must NOT re-trigger onTaskUpdated.
  nextTask = { ...taskV2 };
  await controller.inspectTask(taskV1.dispatchId, taskV1.attemptId, { silent: true });
  assert.deepEqual(events, ["emit:2:drec:att_1:succeeded:busy=0"]);
});

test("CET-066 App: BotChatScreen wires resolveTaskAnchors, space guard on receipts, needs_user polling, and offers receipts cap", () => {
  const src = readFileSync(new URL("../src/screens/BotChatScreen.tsx", import.meta.url), "utf8");
  assert.match(src, /resolveTaskAnchors\(/);
  assert.match(src, /task\.result === "needs_user"/);
  assert.match(src, /!msg\.dispatchReceipt && msg\.messageId === latestId/);
  assert.match(src, /msg\.dispatchReceipt\?\.sessionId && dshAuthorized && dshHosts\?\.has\(msg\.dispatchReceipt\.hostId\)\s*&& \(!botStore\.spaces\.messageRoute\(msg\.messageId\)/);
  const connSrc = readFileSync(new URL("../src/transport/bot-connection.ts", import.meta.url), "utf8");
  assert.match(connSrc, /BOT_CAP_DISPATCH_CONFIG,\s*BOT_CAP_DISPATCH_RECEIPTS/);
  assert.ok(BOT_CAP_DISPATCH_RECEIPTS === "bot/v1/dispatch-receipts");
});
