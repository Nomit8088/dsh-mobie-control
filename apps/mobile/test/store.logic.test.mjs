/**
 * Pure UI-logic tests (`node --test apps/mobile/test/store.logic.test.mjs`).
 * Covers: pairing input safety, friendly error descriptions without secrets,
 * pending card state machine (no fake success), banner derivation, formatting
 * and self-test summaries.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  activePendingCount,
  allQuestionsAnswerable,
  applyClosedToPending,
  applyRespondResult,
  buildQuestionAnswers,
  checkPairingRaw,
  closeCodeMeaning,
  deriveConnectionBanner,
  describePairingError,
  formatFingerprint,
  formatOutcome,
  formatRelativeTime,
  isPairingPayloadExpired,
  makeRequestId,
  paletteMatches,
  skillInvocationDraft,
  mergePendingList,
  normalizePairCode,
  pendingCardFromApproval,
  pendingCardFromQuestion,
  pendingStatusLabel,
  pendingStatusTone,
  redactSensitive,
  selfTestStatusLabel,
  summarizeQuestionAnswers,
  summarizeSelfTest,
  toggleQuestionOption,
  validateManualPairing,
} from "../src/store/logic.ts";

const HOST_ID = "h_0123456789abcdef0123456789abcdef";
const FP = "A".repeat(43);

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

test("checkPairingRaw rejects http/https and foreign schemes", () => {
  assert.equal(checkPairingRaw("https://evil.example/pair").ok, false);
  assert.equal(checkPairingRaw("http://192.168.1.8:3780/").ok, false);
  assert.equal(checkPairingRaw("dshmobilex://pair/v2?v=mobile%2Fv1").ok, false);
  assert.equal(checkPairingRaw("   ").ok, false);
  const long = "dshmobile://pair/v2?" + "a".repeat(3000);
  const longResult = checkPairingRaw(long);
  assert.equal(longResult.ok, false);
  assert.match(longResult.title, /过长/);
  assert.equal(checkPairingRaw("dshmobile://pair/v2?v=mobile%2Fv1").ok, true);
});

test("checkPairingRaw rejects embedded whitespace", () => {
  const result = checkPairingRaw("dshmobile://pair/v2?u=wss://a b");
  assert.equal(result.ok, false);
  assert.match(result.title, /空白/);
});

test("normalizePairCode accepts Crockford with separators", () => {
  assert.equal(normalizePairCode("k7q2-m4xz"), "K7Q2-M4XZ");
  assert.equal(normalizePairCode(" K7Q2 M4XZ "), "K7Q2-M4XZ");
  assert.equal(normalizePairCode("K7Q2-M4X"), null);
  assert.equal(normalizePairCode("K7Q2-M4XI"), null); // I not in Crockford
  assert.equal(normalizePairCode(""), null);
});

test("validateManualPairing enforces wss and field formats", () => {
  const bad = validateManualPairing({ wsUrl: "http://192.168.1.8:3780/mobile/v2", pairCode: "K7Q2-M4XZ" });
  assert.match(bad.wsUrl, /wss/);
  const bad2 = validateManualPairing({ wsUrl: "ws://192.168.1.8:3780/mobile/v2", pairCode: "K7Q2-M4XZ" });
  assert.match(bad2.wsUrl, /加密|wss/);
  const bad3 = validateManualPairing({
    wsUrl: "wss://192.168.1.8:3780/mobile/v2",
    pairCode: "k7q2-m4xz",
    hostId: "not-a-host",
    hostPubKey: "short",
    tlsFp: "short",
  });
  assert.ok(bad3.hostId);
  assert.ok(bad3.hostPubKey);
  assert.ok(bad3.tlsFp);
  const good = validateManualPairing({
    wsUrl: "wss://192.168.1.8:3780/mobile/v2",
    pairCode: "K7Q2-M4XZ",
    hostId: HOST_ID,
    hostPubKey: FP,
    tlsFp: FP,
  });
  assert.deepEqual(good, {});
});

test("isPairingPayloadExpired compares against clock", () => {
  assert.equal(isPairingPayloadExpired({ exp: 1000 }, 999), false);
  assert.equal(isPairingPayloadExpired({ exp: 1000 }, 1000), true);
});

test("redactSensitive hides pairing URIs and codes", () => {
  const text = redactSensitive("failed for dshmobile://pair/v2?c=K7Q2-M4XZ and code K7Q2-M4XZ");
  assert.ok(!text.includes("dshmobile://"));
  assert.ok(!text.includes("K7Q2-M4XZ"));
});

test("describePairingError maps pin mismatch, code, rate limit and network errors", () => {
  const pinError = Object.assign(new Error("TLS SPKI pin mismatch: expected A, got B"), { name: "TlsPinMismatchError" });
  const pin = describePairingError(pinError);
  assert.match(pin.title, /指纹/);
  assert.match(pin.hint, /没有向电脑发送/);

  const codeError = Object.assign(new Error("pairing code invalid, expired or already used"), {
    code: "auth/pairing-code-invalid",
  });
  assert.match(describePairingError(codeError).title, /配对码/);

  const limited = Object.assign(new Error("too many"), { code: "auth/pairing-rate-limited" });
  assert.match(describePairingError(limited).title, /限速/);

  const offline = describePairingError(new Error("connect ECONNREFUSED 192.168.1.8:3780"));
  assert.match(offline.title, /无法连接/);

  const parseFail = describePairingError(new TypeError("pairing URI missing field hk"));
  assert.match(parseFail.title, /缺少必要字段/);

  const leaky = describePairingError(new TypeError("pairing URI must use the dshmobile:// scheme for dshmobile://pair/v2?c=ABCD-EFGH"));
  assert.ok(!leaky.hint.includes("ABCD-EFGH"));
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

test("deriveConnectionBanner covers ready/reconnecting/revoked/fatal/offline", () => {
  assert.equal(deriveConnectionBanner({ kind: "ready", generation: 1, hostBootId: "b", since: 0 }).visible, false);

  const reconnecting = deriveConnectionBanner(
    { kind: "reconnecting", attempt: 2, nextRetryInMs: 5000, lastCloseCode: 4009 },
    { hasHost: true, now: 2000, receivedAt: 0 },
  );
  assert.equal(reconnecting.visible, true);
  assert.equal(reconnecting.action, "retry");
  assert.match(reconnecting.detail, /3 秒后重试/);
  assert.match(reconnecting.detail, /4009/);

  const revoked = deriveConnectionBanner({ kind: "revoked", reason: "binding revoked" });
  assert.equal(revoked.action, "pair");
  assert.equal(revoked.sticky, true);

  const fatal = deriveConnectionBanner({ kind: "fatal", code: "tls", message: "pin mismatch" });
  assert.equal(fatal.tone, "danger");

  const offline = deriveConnectionBanner({ kind: "offline" }, { hasHost: false });
  assert.match(offline.title, /还没有配对电脑/);
  assert.equal(offline.action, "none");
});

test("diagnostics and formatting helpers", () => {
  assert.match(closeCodeMeaning(4001), /吊销/);
  assert.match(closeCodeMeaning(4009), /重启/);
  assert.equal(formatFingerprint("ABCDEFGH"), "ABCD EFGH");
  assert.equal(formatRelativeTime(0, 30_000), "刚刚");
  assert.equal(formatRelativeTime(0, -1000), "刚刚");
  assert.match(formatRelativeTime(3_600_000 * 2, 0), /小时前/);
  const requestId = makeRequestId(1_760_000_000_000, () => 0.5);
  assert.match(requestId, /^[A-Za-z0-9._-]{8,128}$/);
});

test("skill gestures and palette filtering", () => {
  assert.equal(skillInvocationDraft("", "obsidian-sync"), "/obsidian-sync ");
  assert.equal(skillInvocationDraft("  帮我记一下  ", "obsidian-sync"), "/obsidian-sync 帮我记一下");
  assert.equal(skillInvocationDraft("请用 /obsidian-sync 记一下", "obsidian-sync"), "请用 /obsidian-sync 记一下");
  assert.equal(paletteMatches({ name: "compact", description: "压缩会话" }, "压"), true);
  assert.equal(paletteMatches({ name: "compact", description: "压缩会话" }, "goal"), false);
  assert.equal(paletteMatches({ name: "goal", description: "目标" }, "  "), true);
});

test("self test summaries", () => {
  const summary = summarizeSelfTest([
    { id: "a", label: "A", status: "pass" },
    { id: "b", label: "B", status: "fail" },
    { id: "c", label: "C", status: "skip" },
  ]);
  assert.deepEqual(summary, { ok: false, passed: 1, failed: 1, skipped: 1 });
  assert.equal(selfTestStatusLabel("pass"), "PASS");
  assert.equal(summarizeSelfTest([{ id: "a", label: "A", status: "pass" }]).ok, true);
  assert.equal(summarizeSelfTest([]).ok, false);
});
