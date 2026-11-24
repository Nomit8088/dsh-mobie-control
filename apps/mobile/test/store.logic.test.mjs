/**
 * Pure UI-logic tests (`node --test apps/mobile/test/store.logic.test.mjs`).
 * Covers the managed shell's pure helpers: friendly error descriptions without
 * secrets, the pending card state machine (no fake success) and formatting.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  activePendingCount,
  allQuestionsAnswerable,
  applyClosedToPending,
  applyRespondResult,
  buildQuestionAnswers,
  formatOutcome,
  makeRequestId,
  mergePendingList,
  pendingCardFromApproval,
  pendingCardFromQuestion,
  pendingStatusLabel,
  pendingStatusTone,
  redactSensitive,
  summarizeQuestionAnswers,
  toggleQuestionOption,
} from "../src/store/logic.ts";

function approvalFrame(overrides = {}) {
  return {
    t: "approval/request",
    pendingId: "p_1",
    sessionId: "s_1",
    agentId: "a_1",
    toolName: "bash",
    callId: "call_1",
    reason: "需要执行：pnpm test",
    displayReason: "运行测试",
    createdAt: 1_760_000_000_000,
    answerable: true,
    ...overrides,
  };
}

function questionFrame(overrides = {}) {
  return {
    t: "question/request",
    pendingId: "q_1",
    sessionId: "s_1",
    agentId: "a_1",
    callId: "call_2",
    phase: "open",
    answerPath: "waterfall",
    questions: [
      { id: "q1", question: "选哪组测试？", options: [{ label: "单元" }, { label: "端到端" }], multiSelect: false, allowCustom: true },
    ],
    createdAt: 1_760_000_000_000,
    answerable: true,
    ...overrides,
  };
}

test("redactSensitive hides bearer tokens and platform enrollment keys", () => {
  const raw = "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig and key tskey-auth-abc123";
  const redacted = redactSensitive(raw);
  assert.ok(!redacted.includes("eyJhbGciOiJIUzI1NiJ9.payload.sig"));
  assert.ok(!redacted.includes("tskey-auth-abc123"));
  assert.match(redacted, /Bearer \[已隐藏凭据\]/);
  assert.equal(redactSensitive("a\n\n b   c"), "a b c");
});

test("approval card: commandText/diffText/displayReason pass through", () => {
  const card = pendingCardFromApproval(
    approvalFrame({
      commandText: "pnpm test --filter mobile",
      diffText: "--- a\n+++ b\n",
    }),
  );
  assert.equal(card.approval.displayReason, "运行测试");
  assert.equal(card.approval.commandText, "pnpm test --filter mobile");
  assert.equal(card.approval.diffText, "--- a\n+++ b\n");
});

test("approval card: submitted is not success, settled is", () => {
  const card = pendingCardFromApproval(approvalFrame());
  assert.equal(card.status, "pending");
  assert.equal(card.kind, "approval");
  assert.equal(pendingStatusLabel(card), "待处理");
  assert.equal(pendingStatusTone(card), "accent");

  const submitted = applyRespondResult(card, { submitted: true, settleState: "submitted" }, 1);
  assert.equal(submitted.status, "submitted");
  assert.equal(submitted.outcomeText, undefined);
  assert.match(submitted.statusDetail, /等待电脑端确认/);

  const duplicate = applyRespondResult(card, { submitted: true, settleState: "submitted", duplicate: true }, 1);
  assert.match(duplicate.statusDetail, /重复提交/);

  const settled = applyRespondResult(card, { submitted: true, settleState: "settled", outcome: { value: "allowed-once" } }, 1);
  assert.equal(settled.status, "settled");
  assert.match(settled.outcomeText, /允许一次/);

  const queued = applyRespondResult(card, { submitted: true, settleState: "queued" }, 1);
  assert.match(queued.statusDetail, /已入队/);
});

test("interaction/closed mapping never fakes success", () => {
  const card = pendingCardFromApproval(approvalFrame());
  const unconfirmed = applyClosedToPending(card, {
    t: "interaction/closed",
    pendingId: "p_1",
    kind: "approval",
    reason: "closed-unconfirmed",
    external: true,
    at: 5,
  });
  assert.equal(unconfirmed.status, "closed-unconfirmed");
  assert.equal(unconfirmed.outcomeText, undefined);
  assert.match(unconfirmed.statusDetail, /结果未知/);

  const settled = applyClosedToPending(card, {
    t: "interaction/closed",
    pendingId: "p_1",
    kind: "approval",
    reason: "settled",
    outcome: { value: "rejected" },
    outcomeSource: "durable",
    at: 6,
  });
  assert.equal(settled.status, "settled");
  assert.match(settled.outcomeText, /拒绝/);

  const revoked = applyClosedToPending(card, {
    t: "interaction/closed",
    pendingId: "p_1",
    kind: "approval",
    reason: "revoked",
    at: 7,
  });
  assert.equal(revoked.status, "invalid");
  assert.match(revoked.statusDetail, /授权/);
  assert.equal(revoked.answerable, false);
});

test("formatOutcome covers protocol outcome values", () => {
  assert.match(formatOutcome("allowed-once"), /允许一次/);
  assert.match(formatOutcome("rejected"), /拒绝/);
  assert.match(formatOutcome({ answers: [] }), /已回答/);
  assert.match(formatOutcome("cancelled"), /取消/);
});

test("mergePendingList ignores stale revisions and invalidates vanished cards", () => {
  const card = pendingCardFromApproval(approvalFrame());
  const first = mergePendingList({}, 0, 3, [approvalFrame()], 1);
  assert.equal(first.revision, 3);
  assert.ok(first.cards.p_1);

  const stale = mergePendingList(first.cards, 3, 2, [], 2);
  assert.equal(stale.changed, false);
  assert.ok(stale.cards.p_1);

  const missing = mergePendingList(first.cards, 3, 4, [], 3);
  assert.equal(missing.cards.p_1.status, "invalid");
  assert.match(missing.cards.p_1.statusDetail, /不在待处理列表/);

  const submittedCard = applyRespondResult(first.cards.p_1, { submitted: true, settleState: "submitted" }, 1);
  const merged = mergePendingList({ p_1: submittedCard }, 3, 5, [approvalFrame({ answerable: true })], 4);
  assert.equal(merged.cards.p_1.status, "submitted");

  const question = mergePendingList({}, 0, 1, [
    {
      kind: "question",
      pendingId: "q_1",
      sessionId: "s_1",
      agentId: "a_1",
      callId: "call_2",
      phase: "continued",
      answerPath: "answer",
      questions: [{ id: "q1", question: "继续吗？", options: [{ label: "是" }] }],
      createdAt: 1,
      answerable: true,
    },
  ], 1);
  assert.equal(question.cards.q_1.kind, "question");
  assert.equal(question.cards.q_1.question.phase, "continued");
  assert.equal(activePendingCount(Object.values(question.cards)), 1);
});

test("question drafts: single/multi select and custom answers", () => {
  const question = {
    id: "q1",
    question: "选哪组？",
    options: [{ label: "单元" }, { label: "端到端" }],
    multiSelect: true,
    allowCustom: true,
  };
  let draft = { selected: [], custom: "" };
  draft = toggleQuestionOption(question, draft, "单元");
  draft = toggleQuestionOption(question, draft, "端到端");
  assert.deepEqual(draft.selected, ["单元", "端到端"]);
  draft = toggleQuestionOption(question, draft, "单元");
  assert.deepEqual(draft.selected, ["端到端"]);

  const single = { id: "q2", question: "单选", options: [{ label: "A" }, { label: "B" }], multiSelect: false };
  let singleDraft = { selected: [], custom: "" };
  singleDraft = toggleQuestionOption(single, singleDraft, "A");
  singleDraft = toggleQuestionOption(single, singleDraft, "B");
  assert.deepEqual(singleDraft.selected, ["B"]);

  const questions = [question];
  assert.equal(allQuestionsAnswerable(questions, { q1: draft }), true);
  assert.equal(allQuestionsAnswerable(questions, { q1: { selected: [], custom: "  " } }), false);
  assert.equal(allQuestionsAnswerable(questions, { q1: { selected: [], custom: "自定义" } }), true);
  const answers = buildQuestionAnswers(questions, { q1: { selected: ["端到端"], custom: " 只跑 src " } });
  assert.deepEqual(answers, [{ id: "q1", selected: ["端到端"], custom: "只跑 src" }]);
  assert.match(summarizeQuestionAnswers(answers), /端到端/);
});

test("optionless host questions accept typed answers without allowCustom", () => {
  const question = { id: "path", question: "请输入路径" };
  const drafts = { path: { selected: [], custom: "  /tmp/example  " } };
  assert.equal(allQuestionsAnswerable([question], drafts), true);
  assert.equal(allQuestionsAnswerable([{ ...question, options: [] }], drafts), true);
  assert.equal(allQuestionsAnswerable([{ ...question, allowCustom: false }], drafts), false);
  assert.equal(allQuestionsAnswerable([{ ...question, options: [{ label: "继续" }] }], drafts), false);
  assert.equal(allQuestionsAnswerable([question], { path: { selected: [], custom: "  " } }), false);
  assert.deepEqual(buildQuestionAnswers([question], drafts), [{ id: "path", selected: [], custom: "/tmp/example" }]);
});

test("question card keeps open/continued semantics", () => {
  const openCard = pendingCardFromQuestion(questionFrame());
  assert.equal(openCard.question.phase, "open");
  assert.equal(openCard.question.answerPath, "waterfall");
  const continued = pendingCardFromQuestion(questionFrame({ phase: "continued", answerPath: "answer" }));
  assert.equal(continued.question.phase, "continued");
  assert.equal(continued.question.answerPath, "answer");
  const unavailable = pendingCardFromQuestion(
    questionFrame({ answerable: false, unavailableReason: "turn-ended" }),
  );
  assert.match(unavailable.statusDetail, /回合已结束/);
});

test("request ids stay within the protocol character budget", () => {
  const requestId = makeRequestId(1_760_000_000_000, () => 0.5);
  assert.match(requestId, /^[A-Za-z0-9._-]{8,128}$/);
  assert.equal(makeRequestId(1, () => 0).length, makeRequestId(1, () => 0).length);
  assert.notEqual(makeRequestId(1, () => 0.1), makeRequestId(1, () => 0.2));
});
