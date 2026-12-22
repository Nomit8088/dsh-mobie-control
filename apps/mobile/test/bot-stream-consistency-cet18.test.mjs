import assert from "node:assert/strict";
import test from "node:test";
import { BOT_CAP_CORE, BOT_CAP_THREADS, encodeBotFrame } from "@dsh-mobile/protocol";
import { planReply } from "../src/chat/bot-reply-plan.ts";
import { replyPaintStore, replyRows } from "../src/chat/bot-reply-view.ts";
import { replyTurnId } from "../src/store/bot-store.ts";
import { createTaskHarness, waitFor } from "./support/bot-task-harness.mjs";

async function open(t, history = () => [], onRpc = undefined) {
  const h = await createTaskHarness(t, { history, caps: [BOT_CAP_CORE, BOT_CAP_THREADS], markers: {}, onRpc });
  await h.store.openBot(h.nodeId, h.botId);
  const active = () => h.store.getSnapshot().active;
  assert.equal(active().connectionState, "connected");
  const push = frame => [...h.activeSockets][0].send(encodeBotFrame(frame));
  return { ...h, active, push };
}

test("CET-18 App: same turnId normal & multi-step tool deltas match terminal, history, paint flush, and reply plan", async t => {
  const fullText = "先查一下资料。\n\n再核对第二项。\n\n结论如下：\n\n| 项 | 值 |\n| --- | --- |\n| A | 1 |";
  const persisted = [];
  const { active, push, store } = await open(t, () => persisted);

  const paint = replyPaintStore(store);
  const paints = [];
  const unsub = paint.subscribe(() => paints.push(paint.getSnapshot()));
  t.after(unsub);

  const turnId = "turn_cet18_multi";
  const msgId = "msg_cet18_multi";
  const chunks = [
    "先查一下资料。\n\n",
    "再核对第二项。\n\n",
    "结论如下：\n\n",
    "| 项 | 值 |\n| --- | --- |\n| A | 1 |",
  ];
  push({ t: "bot/turn/started", turnId, requestId: "req_1", threadId: "thr_main", seq: 1, model: "m", startedAt: 100 });
  push({ t: "bot/turn/delta", turnId, threadId: "thr_main", seq: 2, kind: "text", delta: chunks[0], at: 101 });
  push({ t: "bot/tool/progress", turnId, threadId: "thr_main", seq: 3, toolCallId: "tc1", toolName: "bot_web_search", phase: "started", at: 102 });
  push({ t: "bot/tool/progress", turnId, threadId: "thr_main", seq: 4, toolCallId: "tc1", toolName: "bot_web_search", phase: "completed", at: 103 });
  push({ t: "bot/turn/delta", turnId, threadId: "thr_main", seq: 5, kind: "text", delta: chunks[1], at: 104 });
  push({ t: "bot/tool/progress", turnId, threadId: "thr_main", seq: 6, toolCallId: "tc2", toolName: "bot_web_search", phase: "started", at: 105 });
  push({ t: "bot/tool/progress", turnId, threadId: "thr_main", seq: 7, toolCallId: "tc2", toolName: "bot_web_search", phase: "completed", at: 106 });
  push({ t: "bot/turn/delta", turnId, threadId: "thr_main", seq: 8, kind: "text", delta: chunks[2], at: 107 });
  push({ t: "bot/turn/delta", turnId, threadId: "thr_main", seq: 9, kind: "text", delta: chunks[3], at: 108 });

  await waitFor(() => active().streaming?.text === fullText);
  const streamingPlan = planReply(
    { scope: "s", turnId, text: active().streaming.text, sourceRevision: active().streaming.lastSeq },
    undefined,
    "append",
  );

  // Terminal arrives with identical fullText and flushes immediately through replyPaintStore.
  push({
    t: "bot/turn/terminal",
    turnId,
    requestId: "req_1",
    threadId: "thr_main",
    seq: 10,
    status: "completed",
    text: fullText,
    assistantMessageId: msgId,
    finishedAt: 200,
  });
  await waitFor(() => active().completedTurnId === turnId);
  assert.equal(paint.getSnapshot().active.streaming, null);
  const terminalMsg = active().messages.find(m => m.messageId === msgId);
  assert.equal(terminalMsg?.text, fullText);
  assert.equal(replyTurnId(terminalMsg), turnId);

  const finalPlan = planReply({ scope: "s", turnId, messageId: msgId, text: terminalMsg.text, sourceRevision: terminalMsg.text }, streamingPlan, "final");
  const staticPlan = planReply({ scope: "s", turnId, messageId: msgId, text: fullText, sourceRevision: fullText });
  assert.deepEqual(finalPlan, staticPlan);
  assert.deepEqual(
    replyRows({ kind: "message", key: msgId, messageId: msgId }, finalPlan).map(r => r.key),
    replyRows({ kind: "message", key: msgId, messageId: msgId }, staticPlan).map(r => r.key),
  );
  // Cold history reload without turnId produces identical parts/nodes/ranges/layouts.
  const coldPlan = planReply({ scope: "s", messageId: msgId, text: fullText, sourceRevision: fullText });
  assert.deepEqual(
    finalPlan.parts.map(({ kind, start, end, layout, nodes }) => ({ kind, start, end, layout, nodes })),
    coldPlan.parts.map(({ kind, start, end, layout, nodes }) => ({ kind, start, end, layout, nodes })),
  );

  // Reloading persisted history preserves exact text and turn binding with no duplication or rewrite.
  persisted.push({ messageId: "user:1", role: "user", text: "查一下", createdAt: 99 });
  persisted.push({ messageId: msgId, role: "assistant", text: fullText, createdAt: 200 });
  assert.ok(await store.selectThread("thr_second"));
  assert.ok(await store.selectThread("thr_main"));
  const historyMsg = active().messages.find(m => m.messageId === msgId);
  assert.equal(historyMsg?.text, fullText);
});

test("CET-18 App: duplicate seq and reconnect replay never duplicate or drop deltas across terminal and history", async t => {
  const { active, push } = await open(t);
  const turnId = "turn_cet18_replay";
  push({ t: "bot/turn/started", turnId, requestId: "req_r", threadId: "thr_main", seq: 1, model: "m", startedAt: 10 });
  push({ t: "bot/turn/delta", turnId, threadId: "thr_main", seq: 2, kind: "text", delta: "第一段", at: 11 });
  // Duplicate seq 2 and stale seq 1 must be ignored.
  push({ t: "bot/turn/delta", turnId, threadId: "thr_main", seq: 2, kind: "text", delta: "重复段", at: 12 });
  push({ t: "bot/turn/delta", turnId, threadId: "thr_main", seq: 1, kind: "text", delta: "旧段", at: 13 });
  // Ordered continuation after replay.
  push({ t: "bot/turn/delta", turnId, threadId: "thr_main", seq: 3, kind: "text", delta: "第二段", at: 14 });
  push({ t: "bot/turn/delta", turnId, threadId: "thr_main", seq: 4, kind: "text", delta: "第三段", at: 15 });
  await waitFor(() => active().streaming?.lastSeq === 4);
  assert.equal(active().streaming.text, "第一段第二段第三段");

  // Replaying terminal with identical text seals turn with zero text mutation.
  push({
    t: "bot/turn/terminal",
    turnId,
    requestId: "req_r",
    threadId: "thr_main",
    seq: 5,
    status: "completed",
    text: "第一段第二段第三段",
    assistantMessageId: "msg_r",
    finishedAt: 20,
  });
  // Late delta after terminal must be ignored.
  push({ t: "bot/turn/delta", turnId, threadId: "thr_main", seq: 6, kind: "text", delta: "迟到段", at: 21 });
  await waitFor(() => active().completedTurnId === turnId);
  assert.equal(active().messages.find(m => m.messageId === "msg_r")?.text, "第一段第二段第三段");
  assert.equal(active().streaming, null);
});
