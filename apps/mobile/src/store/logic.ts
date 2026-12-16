/**
 * Pure UI logic shared by the managed App shell and screens.
 *
 * Deliberately free of React / React Native / zustand imports so it can be
 * unit-tested with `node --test` (Node 24 type stripping): error description,
 * log redaction and the approval/question card rules live here.
 */
import type { ApprovalRequestFrame, InteractionClosedFrame, PendingItem, QuestionAnswerItem, QuestionItem, QuestionRequestFrame, RespondValue } from "@dsh-mobile/protocol";
// ---------------------------------------------------------------------------
// Error description (never leak pairing codes / URIs)
// ---------------------------------------------------------------------------

export function redactSensitive(text: string): string {
  return clampText(
    text
      .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 [已隐藏凭据]")
      .replace(/\btskey-[A-Za-z0-9-]+/g, "[已隐藏凭据]")
      .replace(/[?&](c|hk|fp)=[A-Za-z0-9_-]+/gi, "")
      .replace(/\s+/g, " ")
      .trim(),
    180,
  );
}

export function errorCodeOf(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null) {
    const candidate = (error as { code?: unknown }).code;
    if (typeof candidate === "string" && candidate.length > 0) return candidate;
  }
  return undefined;
}

export interface DescribedError {
  title: string;
  hint: string;
  code?: string;
}

function errorName(error: unknown): string {
  if (error instanceof Error) return error.name;
  if (typeof error === "object" && error !== null) {
    const name = (error as { name?: unknown }).name;
    if (typeof name === "string") return name;
  }
  return "";
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "";
}

/** Generic error text for toasts/banners (already logged-safe). */
export function describeError(error: unknown): string {
  const code = errorCodeOf(error);
  const message = errorMessage(error);
  const base = message.length > 0 ? redactSensitive(message) : "未知错误";
  // The bridge reuses the wire code as the close reason, so a close-carried
  // error can arrive with `message === code`; printing "code: code" reads like
  // a bug report rather than a diagnosis.
  if (code !== undefined && base !== code && base.length > 0) return `${code}: ${base}`;
  return code !== undefined ? code : base;
}

// ---------------------------------------------------------------------------
// Pending (approval / question) cards
// ---------------------------------------------------------------------------

export type PendingKind = "approval" | "question";
export type PendingStatus = "pending" | "submitting" | "submitted" | "settled" | "failed" | "closed-unconfirmed" | "invalid";

export interface PendingApprovalDetail {
  toolName: string;
  reason?: string;
  displayReason?: string;
  commandText?: string;
  diffText?: string;
  callId?: string;
}

export interface PendingQuestionDetail {
  phase: "open" | "continued";
  answerPath: "waterfall" | "answer";
  questions: QuestionItem[];
}

export interface PendingCard {
  pendingId: string;
  kind: PendingKind;
  sessionId: string;
  agentId: string;
  createdAt: number;
  updatedAt: number;
  expiresAt?: number;
  answerable: boolean;
  unavailableReason?: string;
  status: PendingStatus;
  statusDetail?: string;
  outcomeText?: string;
  closedReason?: InteractionClosedFrame["reason"];
  closedAt?: number;
  external?: boolean;
  approval?: PendingApprovalDetail;
  question?: PendingQuestionDetail;
  answeredSummary?: string;
  /** Filled in by the store when the session list is available. */
  sessionTitle?: string;
  /**
   * Owning Workspace, forwarded by the bridge on the pending frame
   * (protocol §5.8/§7.6). Absent means Ungrouped or a host without workspace
   * support (implementation-facts.md §L9).
   */
  workspaceId?: string;
}

/**
 * Card sources are pending frames minus their discriminant, so both live push
 * frames (ApprovalRequestFrame) and pending/list items (PendingItemApproval)
 * can be normalised by the same function.
 */
export type ApprovalCardSource = Omit<ApprovalRequestFrame, "t">;
export type QuestionCardSource = Omit<QuestionRequestFrame, "t"> & {
  questions: QuestionItem[];
  unavailableReason?: "unavailable" | "expired" | "turn-ended" | "revoked";
};

export function pendingCardFromApproval(frame: ApprovalCardSource): PendingCard {
  return {
    pendingId: frame.pendingId,
    kind: "approval",
    sessionId: frame.sessionId,
    agentId: frame.agentId,
    createdAt: frame.createdAt,
    updatedAt: frame.createdAt,
    ...(frame.expiresAt === undefined ? {} : { expiresAt: frame.expiresAt }),
    answerable: frame.answerable,
    status: "pending",
    ...(frame.answerable ? {} : { statusDetail: "不可回答（电脑端标记为不可用）" }),
    ...(frame.workspaceId === undefined ? {} : { workspaceId: frame.workspaceId }),
    approval: {
      toolName: frame.toolName,
      ...(frame.reason === undefined ? {} : { reason: frame.reason }),
      ...(frame.displayReason === undefined ? {} : { displayReason: frame.displayReason }),
      ...(frame.commandText === undefined ? {} : { commandText: frame.commandText }),
      ...(frame.diffText === undefined ? {} : { diffText: frame.diffText }),
      ...(frame.callId === undefined ? {} : { callId: frame.callId }),
    },
  };
}

export function pendingCardFromQuestion(frame: QuestionCardSource): PendingCard {
  return {
    pendingId: frame.pendingId,
    kind: "question",
    sessionId: frame.sessionId,
    agentId: frame.agentId,
    createdAt: frame.createdAt,
    updatedAt: frame.createdAt,
    ...(frame.expiresAt === undefined ? {} : { expiresAt: frame.expiresAt }),
    answerable: frame.answerable,
    status: "pending",
    ...(frame.answerable || frame.unavailableReason === undefined
      ? {}
      : { statusDetail: unavailableReasonText(frame.unavailableReason) }),
    ...(frame.workspaceId === undefined ? {} : { workspaceId: frame.workspaceId }),
    question: {
      phase: frame.phase,
      answerPath: frame.answerPath,
      questions: frame.questions,
    },
  };
}

export function unavailableReasonText(reason: string): string {
  switch (reason) {
    case "unavailable":
      return "电脑端暂时无法回答";
    case "expired":
      return "已过期";
    case "turn-ended":
      return "回合已结束，无法再回答";
    case "revoked":
      return "授权已失效";
    default:
      return redactSensitive(reason);
  }
}

/** outcome.value from interaction/closed settled frames. */
export function formatOutcome(outcome: unknown): string {
  if (typeof outcome === "string") {
    switch (outcome) {
      case "allowed-once":
        return "已允许一次（allowed-once）";
      case "rejected":
        return "已拒绝";
      case "cancelled":
        return "已取消（电脑端）";
      case "unavailable":
        return "不可用（电脑端）";
      case "expired":
        return "已过期";
      default:
        return clampText(redactSensitive(outcome), 80);
    }
  }
  if (typeof outcome === "object" && outcome !== null) {
    const record = outcome as Record<string, unknown>;
    if (record.value !== undefined) return formatOutcome(record.value);
    if (Array.isArray(record.answers) || record.answered === true) return "已回答";
  }
  return "已结算";
}

export function applyClosedToPending(card: PendingCard, frame: InteractionClosedFrame): PendingCard {
  const next: PendingCard = {
    ...card,
    closedReason: frame.reason,
    closedAt: frame.at,
    updatedAt: frame.at,
    answerable: false,
    external: frame.external === true,
  };
  switch (frame.reason) {
    case "settled":
      return {
        ...next,
        status: "settled",
        outcomeText: formatOutcome(frame.outcome?.value),
        statusDetail: frame.outcomeSource === "durable" ? "已由电脑端证据确认" : "已由连接组件确认",
      };
    case "failed":
      return { ...next, status: "failed", statusDetail: "提交失败，可刷新后重试" };
    case "closed-unconfirmed":
      return {
        ...next,
        status: "closed-unconfirmed",
        statusDetail: frame.external === true ? "已在其他端处理或已关闭，结果未知" : "已关闭，结果未知",
      };
    case "cancelled":
      return { ...next, status: "invalid", statusDetail: "已取消" };
    case "turn-ended":
      return { ...next, status: "invalid", statusDetail: "回合已结束" };
    case "host-restarted":
      return { ...next, status: "invalid", statusDetail: "电脑端已重启，请刷新" };
    case "bridge-restarted":
      return { ...next, status: "invalid", statusDetail: "连接组件已重启，请刷新" };
    case "revoked":
      return { ...next, status: "invalid", statusDetail: "授权已失效" };
    case "expired":
      return { ...next, status: "invalid", statusDetail: "已过期" };
    default:
      return { ...next, status: "invalid", statusDetail: "已关闭" };
  }
}

export function applyRespondStarted(card: PendingCard): PendingCard {
  return { ...card, status: "submitting", statusDetail: "正在提交…", updatedAt: Date.now() };
}

/**
 * RespondValue semantics (protocol §7.3): submitted/queued NEVER mean settled;
 * only settleState:"settled" may render a final outcome (no fake success).
 */
export function applyRespondResult(card: PendingCard, value: RespondValue, now: number = Date.now()): PendingCard {
  const duplicateSuffix = value.duplicate === true ? "（重复提交，已按幂等处理）" : "";
  if (value.settleState === "settled") {
    return {
      ...card,
      status: "settled",
      answerable: false,
      updatedAt: now,
      outcomeText: formatOutcome(value.outcome),
      statusDetail: `已结算${duplicateSuffix}`,
    };
  }
  if (value.settleState === "queued") {
    return {
      ...card,
      status: "submitted",
      updatedAt: now,
      statusDetail: `回答已入队，等待电脑端在后续回合处理${duplicateSuffix}`,
    };
  }
  return {
    ...card,
    status: "submitted",
    updatedAt: now,
    statusDetail: `已提交，等待电脑端确认${duplicateSuffix}`,
  };
}

export function pendingStatusLabel(card: PendingCard): string {
  switch (card.status) {
    case "pending":
      return card.answerable ? "待处理" : "不可回答";
    case "submitting":
      return "提交中";
    case "submitted":
      return "已提交";
    case "settled":
      return "已结算";
    case "failed":
      return "提交失败";
    case "closed-unconfirmed":
      return "结果未知";
    case "invalid":
    default:
      return "已失效";
  }
}

export function pendingStatusTone(card: PendingCard): "accent" | "muted" | "success" | "info" | "warn" | "danger" {
  switch (card.status) {
    case "pending":
      return card.answerable ? "accent" : "muted";
    case "submitting":
    case "submitted":
      return "warn";
    case "settled":
      return "success";
    case "failed":
      return "danger";
    case "closed-unconfirmed":
      return "warn";
    case "invalid":
    default:
      return "muted";
  }
}

/** A card may be answered only while live and not already submitted. */
export function isPendingActionable(card: PendingCard): boolean {
  return card.answerable && card.status === "pending";
}

/**
 * A transient submit failure (network timeout / offline) leaves the card
 * answerable on the host side: the user must be able to retry the same card
 * instead of waiting for a reconnect that re-pushes it (A8).
 */
export function isPendingRetryable(card: PendingCard): boolean {
  return card.answerable && card.status === "failed";
}

/**
 * The card can be answered right now: either it was never submitted, or its
 * last submit failed transiently and may be retried. Submitted / settled
 * cards are never included (protocol §7.5: no fake retry, no fake success).
 */
export function isPendingRespondable(card: PendingCard): boolean {
  return isPendingActionable(card) || isPendingRetryable(card);
}

export function pendingCardTitle(card: PendingCard): string {
  if (card.kind === "approval") return `审批 · ${card.approval?.toolName ?? "工具"}`;
  const count = card.question?.questions.length ?? 0;
  const phase = card.question?.phase === "continued" ? "后续回答" : "当前回合";
  return `提问 · ${count} 个问题（${phase}）`;
}

/** Cards the user can or must still act on (a retryable failure included, A8). */
export function isPendingActive(card: PendingCard): boolean {
  return (
    card.status === "pending" ||
    card.status === "submitting" ||
    card.status === "submitted" ||
    isPendingRetryable(card)
  );
}

export function sortPendingCards(cards: ReadonlyArray<PendingCard>): PendingCard[] {
  return [...cards].sort((left, right) => {
    const leftActive = isPendingActive(left);
    const rightActive = isPendingActive(right);
    if (leftActive !== rightActive) return leftActive ? -1 : 1;
    return right.createdAt - left.createdAt;
  });
}

export function activePendingCount(cards: ReadonlyArray<PendingCard>): number {
  return cards.filter((card) => card.status === "pending" || card.status === "submitting" || isPendingRetryable(card)).length;
}

export interface PendingMergeResult {
  cards: Record<string, PendingCard>;
  revision: number;
  /** True when new/changed cards arrived (used to trigger re-render/logging). */
  changed: boolean;
}

export interface PendingMergeOptions {
  /**
   * The host restarted: its pending/list revision sequence started over, so
   * the local watermark must not reject the lower revision (A5).
   */
  scopeReset?: boolean;
}

/**
 * Merge pending/list (protocol §7.6): only accept a larger revision (unless the
 * host boot scope was reset); cards that vanish from the active list become
 * read-only ("已失效") instead of being silently deleted (the centre keeps a
 * short history, protocol §7.8).
 */
export function mergePendingList(
  cards: Record<string, PendingCard>,
  currentRevision: number,
  revision: number,
  items: ReadonlyArray<PendingItem>,
  now: number = Date.now(),
  options: PendingMergeOptions = {},
): PendingMergeResult {
  if (revision < currentRevision && options.scopeReset !== true) {
    return { cards, revision: currentRevision, changed: false };
  }
  /**
   * A card whose submit failed transiently can be retried while the host still
   * lists it as answerable (A8). Never resurrect settled / submitted / invalid
   * cards: their outcome is already authoritative.
   */
  const reviveFailed = (existing: PendingCard, fresh: PendingCard): PendingCard | null => {
    if (!isPendingRetryable(existing) || !fresh.answerable) return null;
    return { ...fresh, updatedAt: now };
  };
  const next: Record<string, PendingCard> = { ...cards };
  const seen = new Set<string>();
  let changed = revision !== currentRevision;
  for (const item of items) {
    seen.add(item.pendingId);
    const existing = next[item.pendingId];
    if (item.kind === "approval") {
      const fresh = pendingCardFromApproval(item);
      const revived = existing === undefined ? null : reviveFailed(existing, fresh);
      if (existing === undefined) {
        next[item.pendingId] = fresh;
        changed = true;
      } else if (revived !== null) {
        next[item.pendingId] = revived;
        changed = true;
      } else if (existing.status === "settled" || existing.status === "invalid" || existing.status === "failed") {
        continue;
      } else if (existing.status === "submitting" || existing.status === "submitted") {
        next[item.pendingId] = {
          ...existing,
          answerable: item.answerable,
          approval: fresh.approval,
          updatedAt: now,
        };
      } else {
        next[item.pendingId] = { ...fresh, statusDetail: fresh.statusDetail, updatedAt: now };
        changed = true;
      }
    } else {
      // pending/list item questions are typed `unknown[]` in the protocol
      // package; normalise defensively (the bridge contract guarantees the
      // QuestionItem shape, but the UI must not crash on malformed data).
      const questions = Array.isArray(item.questions)
        ? (item.questions.filter((question): question is QuestionItem => typeof question === "object" && question !== null && typeof (question as QuestionItem).id === "string") as QuestionItem[])
        : [];
      const fresh = pendingCardFromQuestion({
        pendingId: item.pendingId,
        sessionId: item.sessionId,
        agentId: item.agentId,
        callId: item.callId,
        phase: item.phase,
        answerPath: item.answerPath,
        questions,
        createdAt: item.createdAt,
        ...(item.expiresAt === undefined ? {} : { expiresAt: item.expiresAt }),
        answerable: item.answerable,
        ...(item.workspaceId === undefined ? {} : { workspaceId: item.workspaceId }),
      });
      const revived = existing === undefined ? null : reviveFailed(existing, fresh);
      if (existing === undefined) {
        next[item.pendingId] = fresh;
        changed = true;
      } else if (revived !== null) {
        next[item.pendingId] = revived;
        changed = true;
      } else if (existing.status === "settled" || existing.status === "invalid" || existing.status === "failed") {
        continue;
      } else if (existing.status === "submitting" || existing.status === "submitted") {
        next[item.pendingId] = { ...existing, answerable: item.answerable, question: fresh.question, updatedAt: now };
      } else {
        next[item.pendingId] = { ...fresh, updatedAt: now };
        changed = true;
      }
    }
  }
  for (const [pendingId, card] of Object.entries(next)) {
    if (seen.has(pendingId)) continue;
    // A retryable failure vanishes with the interaction as well: the retry
    // button must not survive an authoritative list that no longer has it.
    if (isPendingActive(card)) {
      next[pendingId] = {
        ...card,
        status: "invalid",
        answerable: false,
        statusDetail: "已不在待处理列表（可能已在其他端处理）",
        updatedAt: now,
      };
      changed = true;
    }
  }
  return { cards: next, revision, changed };
}

export function sessionPendingCards(
  cards: Record<string, PendingCard>,
  sessionId: string,
): PendingCard[] {
  return sortPendingCards(Object.values(cards).filter((card) => card.sessionId === sessionId));
}

// ---------------------------------------------------------------------------
// Question answers
// ---------------------------------------------------------------------------

export interface QuestionDraft {
  selected: string[];
  custom: string;
}

export type QuestionDrafts = Record<string, QuestionDraft>;

export function emptyQuestionDraft(question: QuestionItem): QuestionDraft {
  return { selected: [], custom: "" };
}

export function emptyQuestionDrafts(questions: ReadonlyArray<QuestionItem>): QuestionDrafts {
  const drafts: QuestionDrafts = {};
  for (const question of questions) drafts[question.id] = emptyQuestionDraft(question);
  return drafts;
}

/** Toggle an option label; single-select keeps only the newest choice. */
export function toggleQuestionOption(question: QuestionItem, draft: QuestionDraft, label: string): QuestionDraft {
  const multi = question.multiSelect === true;
  if (multi) {
    const selected = draft.selected.includes(label)
      ? draft.selected.filter((item) => item !== label)
      : [...draft.selected, label];
    return { ...draft, selected };
  }
  const selected = draft.selected.includes(label) && draft.selected.length === 1 ? [] : [label];
  return { ...draft, selected };
}

/** DSH sends optionless text questions without an explicit allowCustom field. */
export function acceptsQuestionText(question: QuestionItem): boolean {
  return question.allowCustom ?? (question.options?.length ?? 0) === 0;
}

export function isQuestionDraftAnswerable(question: QuestionItem, draft: QuestionDraft): boolean {
  if (draft.selected.length > 0) {
    if (question.multiSelect !== true && draft.selected.length > 1) return false;
    const allowedLabels = new Set((question.options ?? []).map((option) => option.label));
    if (allowedLabels.size === 0 || !draft.selected.every((label) => allowedLabels.has(label))) return false;
    if (new Set(draft.selected).size !== draft.selected.length) return false;
    return true;
  }
  return acceptsQuestionText(question) && draft.custom.trim().length > 0;
}

export function allQuestionsAnswerable(questions: ReadonlyArray<QuestionItem>, drafts: QuestionDrafts): boolean {
  if (questions.length === 0) return false;
  return questions.every((question) => {
    const draft = drafts[question.id];
    return draft !== undefined && isQuestionDraftAnswerable(question, draft);
  });
}

/** Build question/respond answers; selected values are option labels (§7.2). */
export function buildQuestionAnswers(
  questions: ReadonlyArray<QuestionItem>,
  drafts: QuestionDrafts,
  options?: { preserveWhitespace?: boolean },
): Array<{ id: string; selected: string[]; custom?: string }> {
  const preserveWhitespace = options?.preserveWhitespace === true;
  return questions.map((question) => {
    const draft = drafts[question.id] ?? emptyQuestionDraft(question);
    const trimmed = draft.custom.trim();
    const answer: { id: string; selected: string[]; custom?: string } = {
      id: question.id,
      selected: question.multiSelect === true ? [...draft.selected] : draft.selected.slice(0, 1),
    };
    if (acceptsQuestionText(question) && trimmed.length > 0) {
      answer.custom = preserveWhitespace ? draft.custom : trimmed;
    }
    return answer;
  });
}

/** Validate question/respond answers strictly against live host question definitions before RPC submit. */
export function validateQuestionAnswers(
  questions: readonly QuestionItem[],
  answers: readonly QuestionAnswerItem[],
): { ok: true } | { ok: false; reason: string } {
  if (!Array.isArray(questions) || questions.length === 0) {
    return { ok: false, reason: "no questions available to answer" };
  }
  if (!Array.isArray(answers)) {
    return { ok: false, reason: "answers must be an array" };
  }
  const questionById = new Map<string, QuestionItem>();
  for (const question of questions) {
    if (!question || typeof question.id !== "string" || question.id.length === 0 || questionById.has(question.id)) {
      return { ok: false, reason: "invalid question catalog" };
    }
    questionById.set(question.id, question);
  }
  const seenIds = new Set<string>();
  for (const answer of answers) {
    if (!answer || typeof answer !== "object" || typeof answer.id !== "string") {
      return { ok: false, reason: "malformed question answer item" };
    }
    const question = questionById.get(answer.id);
    if (!question) {
      return { ok: false, reason: `unknown question id: ${answer.id}` };
    }
    if (seenIds.has(answer.id)) {
      return { ok: false, reason: `duplicate question id: ${answer.id}` };
    }
    seenIds.add(answer.id);
    if (!Array.isArray(answer.selected)) {
      return { ok: false, reason: `selected must be an array for question ${question.id}` };
    }
    if (question.multiSelect !== true && answer.selected.length > 1) {
      return { ok: false, reason: `single-select question ${question.id} accepts at most one option` };
    }
    const allowedLabels = new Set((question.options ?? []).map((option) => option.label));
    const seenLabels = new Set<string>();
    for (const label of answer.selected) {
      if (typeof label !== "string" || !allowedLabels.has(label)) {
        return { ok: false, reason: `option label not present in question ${question.id}` };
      }
      if (seenLabels.has(label)) {
        return { ok: false, reason: `duplicate option label in question ${question.id}` };
      }
      seenLabels.add(label);
    }
    const hasCustom = answer.custom !== undefined;
    if (hasCustom) {
      if (typeof answer.custom !== "string") {
        return { ok: false, reason: `custom answer must be a string for question ${question.id}` };
      }
      if (!acceptsQuestionText(question)) {
        return { ok: false, reason: `question ${question.id} does not accept custom text` };
      }
      if (answer.custom.trim().length === 0) {
        return { ok: false, reason: `custom text for question ${question.id} must not be blank` };
      }
    }
    if (answer.selected.length === 0 && !hasCustom) {
      return { ok: false, reason: `question ${question.id} requires a selected option or custom text` };
    }
  }
  if (seenIds.size !== questionById.size) {
    return { ok: false, reason: "missing answers for one or more questions" };
  }
  return { ok: true };
}

export function summarizeQuestionAnswers(answers: ReadonlyArray<{ selected: string[]; custom?: string }>): string {
  const parts: string[] = [];
  for (const answer of answers) {
    if (answer.selected.length > 0) parts.push(answer.selected.join(" / "));
    if (answer.custom !== undefined && answer.custom.length > 0) parts.push(`“${answer.custom}”`);
  }
  return parts.length === 0 ? "（未提供文字答案）" : clampText(parts.join("；"), 120);
}

// ---------------------------------------------------------------------------

export function clampText(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, Math.max(0, max - 1)) + "…";
}

/** URL-safe requestId for session/send (protocol §5.3: 8-128 chars). */
export function makeRequestId(now: number = Date.now(), random: () => number = Math.random): string {
  const time = Math.floor(now).toString(36);
  const noise = Math.floor(random() * 0xffffffff)
    .toString(36)
    .padStart(7, "0");
  return `r_${time}${noise}`;
}

/** Request ids must stay stable for retries; timeout/error surfaces keep them. */
export function isRequestId(value: string): boolean {
  return /^[A-Za-z0-9._-]{8,128}$/.test(value);
}
