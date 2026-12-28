/**
 * Pending interaction registry: approvals and questions forwarded from the
 * loopback owner client, broadcast to every online operator device, settled
 * only from durable evidence, with honest submitted / settled /
 * closed-unconfirmed states (docs/shared/protocol.md §7).
 *
 * Question settlement sources (P1):
 *  - timed questions: session events tool/result (pending -> continued, answers
 *    -> settled) matched by toolCallId, plus a projection poll fallback so a
 *    phone that is not subscribing to the session still gets a result;
 *  - continued answers: user/message with source kind user-question-reply;
 *  - RC1 blocking questions without a wait handle are not tracked by userQuestions
 *    projection; they settle from the ask_user_question tool/result answers
 *    event when a subscription forwards it, otherwise they close unconfirmed.
 */
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  BridgeError,
  PUSH_EVENT_LIFETIME_MS,
  makeApprovalFrame,
  makeInteractionClosed,
  makeQuestionFrame,
  parseBotTaskPendingResponse,
  type AnswerValue,
  type BotTaskPendingHintWire,
  type BotTaskPendingResponseWire,
  type BotTaskPendingStateWire,
  type InteractionClosedFrame,
  type OutboundFrame,
  type PendingItem,
  type QuestionAnswerItem,
  type QuestionItem,
  type QuestionPhase,
  type RawSessionEvent,
  type RespondValue,
} from "@dsh-mobile/protocol";
import type { MobileSink, SessionService } from "./sessions.ts";
import type { OwnerEventClient, WaterfallFrame } from "./owner-client.ts";
import { fingerprint } from "./pending-freshness.ts";

export type PendingSettleState = "pending" | "submitted" | "queued" | "settled" | "closed-unconfirmed" | "failed";
type AnswerPayload = { value?: AnswerValue; answers?: QuestionAnswerItem[] };

export interface PendingRecord {
  pendingId: string;
  interactionKey: string;
  kind: "approval" | "question";
  eventId?: string;
  requestFingerprint?: string;
  sessionId: string;
  agentId: string;
  callId?: string;
  toolName?: string;
  reason?: string;
  displayReason?: string;
  commandText?: string;
  diffText?: string;
  phase?: QuestionPhase;
  answerPath?: "waterfall" | "answer";
  questions?: QuestionItem[];
  waitTimed?: boolean;
  createdAt: number;
  expiresAt?: number;
  answerable: boolean;
  settleState: PendingSettleState;
  /** A host call may have executed without returning an acknowledgement. */
  answerUnknown?: boolean;
  guardedAnswer?: boolean;
  callIdVerified?: boolean;
  questionSeq?: number;
  answer?: { value: unknown; deviceId: string; bindingId?: string; at: number; acknowledged: boolean };
  attempt?: { operationId: string; payload: AnswerPayload };
  outcomeExact?: boolean;
  outcome?: unknown;
  outcomeSource?: "durable" | "bridge";
  closedReason?: InteractionClosedFrame["reason"];
  closedAt?: number;
  external?: boolean;
  lastGeneration?: number;
  cancelSeen?: boolean;
  cancelTimer?: NodeJS.Timeout;
  settleTimer?: NodeJS.Timeout;
  settledAt?: number;
}

export interface PendingManagerDeps {
  owner: OwnerEventClient;
  userQuestions: { answer(agent: unknown, callId: string, answer: unknown): boolean };
  activeAgent(sessionId: string): { readonly id: string; readonly session: { readonly id: string } } | undefined;
  sessions: SessionService;
  broadcast(frame: OutboundFrame, sessionId: string): void;
  /** Enable strict correlation when approval cards are exposed through platform authorization. */
  strictApprovalEvidence?: boolean;
  /** Only the direct personal listener captures an originating Agent and live waterfall claim. */
  personal?: boolean;
  sendTo(connection: MobileSink, frame: OutboundFrame): void;
  log(level: "info" | "warn" | "error", message: string): void;
  /**
   * Session → Workspace id, so a pending card can be grouped/filtered by
   * Workspace like the session list (protocol §5.8). Optional: hosts without a
   * workspace controller simply omit the field.
   */
  workspaceIdForSession?: (sessionId: string) => string | undefined;
  /**
   * Ensure the bridge is forwarding durable events for this session, so an
   * answer given elsewhere (desktop web) can still be resolved to a real
   * outcome through `approval/decided` / `tool/result` (protocol §7.5).
   */
  watchSession?: (sessionId: string) => void;
  claimFreshRequest?: (frame: WaterfallFrame) => (() => boolean) | undefined;
  onReminder?: (record: PendingRecord, state: "opened" | "closed", expiresAt: number) => void;
  /** Lightweight session-level pending-interaction transition hook (zero content). */
  onSessionPendingChange?: (sessionId: string, state: "needs_user" | "pending_resolved") => void;
  now?: () => number;
  retentionMs?: number;
  /** Cancel-frame grace before closed-unconfirmed; test hook (default 3000ms). */
  cancelGraceMs?: number;
}

interface DurableApprovalAsked {
  id: string;
  sessionId: string;
  toolName?: string;
  callId?: string;
  seq: number;
}

const QUESTION_EVIDENCE_POLL_MS = 1500;
const OPEN_QUESTION_SETTLE_GRACE_MS = 12_000;
const CONTINUED_QUESTION_SETTLE_GRACE_MS = 20_000;

export function enrichFromToolArguments(raw: unknown): { commandText?: string; diffText?: string } {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return { commandText: raw.slice(0, 8000) };
    }
  }
  if (value === null || value === undefined) return {};
  if (typeof value !== "object") return { commandText: String(value).slice(0, 8000) };
  const rec = value as Record<string, unknown>;
  const command = rec.command ?? rec.cmd ?? rec.script ?? rec.code ?? rec.input;
  const diff = rec.diff ?? rec.patch ?? rec.edits;
  const commandText = typeof command === "string"
    ? command
    : command !== undefined
      ? JSON.stringify(command)
      : JSON.stringify(rec);
  const diffText = typeof diff === "string" ? diff : diff !== undefined ? JSON.stringify(diff) : undefined;
  return {
    commandText: commandText.slice(0, 8000),
    ...(diffText === undefined ? {} : { diffText: diffText.slice(0, 8000) }),
  };
}

function textBlocks(content: unknown): string {
  if (!Array.isArray(content)) return "";
  for (const block of content) {
    if (block !== null && typeof block === "object" && (block as { type?: unknown }).type === "text" && typeof (block as { text?: unknown }).text === "string") {
      return (block as { text: string }).text;
    }
  }
  return "";
}

export function parseToolResultJson(content: unknown): Record<string, unknown> | undefined {
  const text = textBlocks(content);
  if (text.length === 0) return undefined;
  try {
    const parsed = JSON.parse(text);
    return parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function parseAnswers(value: unknown): QuestionAnswerItem[] | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const answers = (value as { answers?: unknown }).answers;
  if (!Array.isArray(answers)) return undefined;
  const out: QuestionAnswerItem[] = [];
  for (const item of answers) {
    if (item === null || typeof item !== "object") return undefined;
    const candidate = item as { id?: unknown; selected?: unknown; custom?: unknown };
    if (typeof candidate.id !== "string" || !Array.isArray(candidate.selected) || !candidate.selected.every((label) => typeof label === "string") ||
        (candidate.custom !== undefined && typeof candidate.custom !== "string")) return undefined;
    out.push({
      id: candidate.id,
      selected: candidate.selected as string[],
      ...(typeof candidate.custom === "string" ? { custom: candidate.custom } : {}),
    });
  }
  return out;
}

export function matchesQuestions(questions: QuestionItem[], answers: QuestionAnswerItem[]): boolean {
  if (!questions.length || answers.length !== questions.length) return false;
  const remaining = new Map(answers.map(answer => [answer.id, answer]));
  for (const question of questions) {
    const answer = remaining.get(question.id);
    if (!answer || !question.id || (!question.multiSelect && answer.selected.length > 1) ||
        new Set(answer.selected).size !== answer.selected.length ||
        (question.options && !answer.selected.every(label => question.options?.some(option => option.label === label)))) return false;
    remaining.delete(question.id);
  }
  return remaining.size === 0;
}

function approvalAsked(sessionId: string, event: RawSessionEvent): DurableApprovalAsked | undefined {
  if (event.type !== "approval/asked") return undefined;
  const data = event.data as { id?: unknown; toolName?: unknown; callId?: unknown } | undefined;
  if (!data || typeof data.id !== "string" || !data.id) return undefined;
  return { id: data.id, sessionId, seq: event.seq,
    toolName: typeof data.toolName === "string" ? data.toolName : undefined,
    callId: typeof data.callId === "string" ? data.callId : undefined };
}

function decidedOutcome(event: RawSessionEvent, asked: DurableApprovalAsked): string | undefined {
  if (event.type !== "approval/decided" || !(event.seq > asked.seq)) return undefined;
  const data = event.data as { id?: unknown; outcome?: unknown } | undefined;
  const outcome = data?.outcome;
  if (data?.id !== asked.id) return undefined;
  return outcome === "allowed-once" || outcome === "rejected" || outcome === "cancelled" || outcome === "unavailable" ? outcome : undefined;
}

/** One mobile pending identity per occurrence. */
export class PendingManager {
  private readonly deps: PendingManagerDeps;
  private readonly now: () => number;
  private readonly live = new Map<string, PendingRecord>();
  private readonly byEventId = new Map<string, string>();
  private readonly retained = new Map<string, PendingRecord>();
  private revision = 0;
  private readonly scopedRevisions = new Map<string, { signature: string; revision: number }>();
  private ownerGeneration = 0;
  private readonly reminders = new Map<string, { record: PendingRecord; expiresAt: number; alive: () => boolean; timer: NodeJS.Timeout }>();
  private readonly asked = new Map<string, DurableApprovalAsked>();
  private readonly toolCalls = new Map<string, Array<{ callId: string; seq: number; name?: string; arguments?: unknown; at: number; used?: boolean }>>();
  private redeliveryTimer: NodeJS.Timeout | undefined;
  private evidenceTimer: NodeJS.Timeout | undefined;
  private retentionTimer: NodeJS.Timeout | undefined;
  private readonly awaitingRedelivery = new Set<string>();
  private readonly deletedSessions = new Set<string>();
  private polling = false;
  private disposed = false;
  private readonly submitting = new Map<string, { value: string; promise: Promise<RespondValue> }>();
  private readonly personalClaims = new WeakMap<PendingRecord, {
    token: object; agent: WeakRef<object>; session: WeakRef<object>; alive: () => boolean; generation: number;
  }>();

  constructor(deps: PendingManagerDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.evidenceTimer = setInterval(() => {
      void this.pollQuestionEvidence();
    }, QUESTION_EVIDENCE_POLL_MS);
    this.evidenceTimer.unref?.();
  }

  get currentRevision(): number {
    return this.revision;
  }

  get personalReady(): boolean {
    return !this.disposed && this.deps.personal === true && this.deps.strictApprovalEvidence === true
      && !!this.deps.claimFreshRequest && this.deps.owner.ready && this.ownerGeneration > 0
      && typeof this.deps.owner.respond === 'function';
  }

  private capturePersonal(record: PendingRecord, alive?: () => boolean): void {
    if (!this.personalReady || !alive?.()) return;
    const agent = this.deps.activeAgent(record.sessionId);
    if (agent?.id !== record.agentId || agent.session.id !== record.sessionId) return;
    this.personalClaims.set(record, { token: {}, agent: new WeakRef(agent), session: new WeakRef(agent.session), alive, generation: this.ownerGeneration });
  }

  personalTarget(pendingId: string) {
    const record = this.live.get(pendingId);
    if (!this.personalReady || !record || !this.canAnswer(record) || !record.callId || !record.eventId
      || (record.kind === 'question' && !record.callIdVerified)) return;
    const claim = this.personalClaims.get(record);
    const agent = this.deps.activeAgent(record.sessionId);
    if (!claim || claim.generation !== this.ownerGeneration || !agent || claim.agent.deref() !== agent
      || claim.session.deref() !== agent.session || agent.id !== record.agentId || agent.session.id !== record.sessionId
      || (record.phase !== 'continued' && !claim.alive())) return;
    for (const other of this.live.values()) {
      if (other !== record && other.sessionId === record.sessionId && other.kind === record.kind && other.callId === record.callId) return;
    }
    return { item: this.listItem(record), session: agent.session, timed: record.waitTimed === true, token: claim.token };
  }

  /** A reconnect may query a retained decision, never inherit another Agent or owner's attempt. */
  personalSettlement(bindingId: string, operationId: string) {
    if (!this.personalReady) return;
    let match: PendingRecord | undefined;
    for (const record of this.retained.values()) {
      if (record.answer?.bindingId !== bindingId || record.attempt?.operationId !== operationId) continue;
      if (match) return;
      match = record;
    }
    if (!match || match.closedReason !== 'settled' || match.closedAt === undefined
      || this.now() - match.closedAt >= (this.deps.retentionMs ?? 3_600_000)
      || !this.personalAcknowledged(match.pendingId, bindingId, operationId)) return;
    const claim = this.personalClaims.get(match);
    const agent = this.deps.activeAgent(match.sessionId);
    if (!claim || claim.generation !== this.ownerGeneration || !agent || agent !== claim.agent.deref()
      || agent.id !== match.agentId || agent.session !== claim.session.deref() || agent.session.id !== match.sessionId) return;
    return { token: claim.token, session: agent.session };
  }

  personalAcknowledged(pendingId: string, bindingId: string, operationId: string): boolean {
    const record = this.live.get(pendingId) ?? this.retained.get(pendingId);
    return !!record && record.answer?.bindingId === bindingId && record.answer.acknowledged
      && record.attempt?.operationId === operationId && !record.external && !record.cancelSeen
      && !record.answerUnknown && (!record.closedReason || record.closedReason === 'settled');
  }

  private nextPendingId(): string { return "p_" + randomUUID(); }
  private nextInteractionKey(): string { return "ik_" + randomUUID(); }

  reminderCurrent(pendingId: string): boolean {
    const reminder = this.reminders.get(pendingId);
    return !!reminder && !this.disposed && reminder.expiresAt > this.now() && reminder.alive()
      && reminder.record.settleState === "pending" && reminder.record.answerable;
  }

  private openReminder(record: PendingRecord, alive: (() => boolean) | undefined): void {
    if (!alive?.() || !this.deps.onReminder || this.disposed) return;
    const expiresAt = Math.min(record.createdAt + PUSH_EVENT_LIFETIME_MS, record.expiresAt ?? Infinity);
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= this.now()) return;
    const timer = setTimeout(() => this.closeReminder(record.pendingId), expiresAt - this.now());
    timer.unref?.();
    this.reminders.set(record.pendingId, { record, expiresAt, alive, timer });
    this.deps.onReminder(record, "opened", expiresAt);
  }

  private closeReminder(pendingId: string): void {
    const reminder = this.reminders.get(pendingId);
    if (!reminder) return;
    this.reminders.delete(pendingId);
    clearTimeout(reminder.timer);
    this.deps.onReminder?.(reminder.record, "closed", reminder.expiresAt);
  }

  private bumpRevision(): void {
    this.revision += 1;
  }

  onOwnerReady(info: { clientId: string; generation: number }): void {
    this.ownerGeneration = info.generation;
    this.awaitingRedelivery.clear();
    for (const record of this.live.values()) {
      if (record.eventId !== undefined && record.phase !== "continued") this.awaitingRedelivery.add(record.pendingId);
    }
    if (this.redeliveryTimer !== undefined) clearTimeout(this.redeliveryTimer);
    if (!this.awaitingRedelivery.size) return;
    this.redeliveryTimer = setTimeout(() => {
      this.redeliveryTimer = undefined;
      for (const pendingId of [...this.awaitingRedelivery]) {
        const record = this.live.get(pendingId);
        if (record === undefined) continue;
        void this.closeAfterEvidenceCheck(record, "host-restarted", { external: true });
      }
    }, 2000);
    this.redeliveryTimer.unref?.();
  }

  onOwnerDisconnect(reason: string): void {
    if (this.redeliveryTimer !== undefined) clearTimeout(this.redeliveryTimer);
    for (const record of this.live.values()) {
      if (record.phase !== "continued") this.awaitingRedelivery.add(record.pendingId);
    }
    this.bumpRevision();
    for (const pendingId of this.reminders.keys()) this.closeReminder(pendingId);
    this.deps.log("warn", "owner event client disconnected: " + reason);
  }

  private canAnswer(record: PendingRecord): boolean {
    return record.answerable && !record.answer && !record.answerUnknown && !record.cancelSeen &&
      !this.awaitingRedelivery.has(record.pendingId) && (record.expiresAt === undefined || this.now() < record.expiresAt);
  }

  private assignRecentAskCall(sessionId: string, questions: QuestionItem[]): string | undefined {
    const calls = this.toolCalls.get(sessionId);
    if (!calls || !questions.length) return undefined;
    const cutoff = this.now() - 10_000;
    const matches = calls.filter(entry => {
      if (entry.used || entry.at < cutoff || entry.name !== "ask_user_question" || typeof entry.arguments !== "string") return false;
      try {
        const args = JSON.parse(entry.arguments) as { questions?: Record<string, unknown>[] };
        const projected = args.questions?.map(({ multi_select, ...question }) =>
          multi_select === undefined ? question : { ...question, multiSelect: multi_select });
        return isDeepStrictEqual(projected, questions);
      } catch { return false; }
    });
    if (matches.length !== 1) return undefined;
    matches[0].used = true;
    return matches[0].callId;
  }

  onWaterfall(frame: WaterfallFrame): void {
    if (this.disposed || this.deletedSessions.has(frame.agentId)) return;
    const eventName = frame.event;
    const isApproval = eventName === "approval/request";
    const isQuestion = eventName === "user-questions/request";
    if (!isApproval && !isQuestion) return;
    const fresh = this.deps.claimFreshRequest?.(frame);
    const sessionId = frame.agentId;
    const requestFingerprint = fingerprint(frame.event, frame.agentId, frame.request);
    const existingId = this.byEventId.get(frame.eventId);
    if (existingId !== undefined) {
      const existing = this.live.get(existingId);
      if (existing !== undefined) {
        if (existing.requestFingerprint === requestFingerprint && this.awaitingRedelivery.delete(existingId)) {
          existing.lastGeneration = this.ownerGeneration;
          this.bumpRevision();
          this.broadcastRecord(existing);
        }
        return;
      }
      const retained = this.retained.get(existingId);
      if (retained !== undefined && (retained.requestFingerprint === requestFingerprint || retained.lastGeneration !== this.ownerGeneration)) return;
    }
    // Ask the bridge to forward this session's durable events. Settlement
    // evidence lives in the session log, so without this an answer given on the
    // desktop would only ever surface as `closed-unconfirmed` (protocol §7.5).
    this.deps.watchSession?.(sessionId);
    const request = frame.request;
    if (isApproval) {
      const callId = typeof request.callId === "string" ? request.callId : undefined;
      const localized = request.displayReason as Record<string, unknown> | undefined;
      const reason = localized?.["zh-CN"] ?? localized?.zh ?? localized?.en;
      const displayReason = typeof reason === "string" ? reason : undefined;
      const expiresAt = typeof request.expiresAt === "number" ? request.expiresAt : undefined;
      const recent = callId === undefined ? undefined : this.toolCalls.get(sessionId)?.find((entry) => entry.callId === callId);
      const enriched = enrichFromToolArguments(recent?.arguments);
      const record: PendingRecord = {
        pendingId: this.nextPendingId(),
        interactionKey: this.nextInteractionKey(),
        kind: "approval",
        eventId: frame.eventId,
        requestFingerprint,
        sessionId,
        agentId: frame.agentId,
        toolName: typeof request.toolName === "string" ? request.toolName : undefined,
        callId,
        reason: typeof request.reason === "string" ? request.reason : undefined,
        displayReason,
        commandText: enriched.commandText,
        diffText: enriched.diffText,
        createdAt: this.now(),
        expiresAt,
        answerable: true,
        settleState: "pending",
        lastGeneration: this.ownerGeneration,
      };
      this.live.set(record.pendingId, record);
      this.byEventId.set(frame.eventId, record.pendingId);
      this.capturePersonal(record, fresh);
      this.bumpRevision();
      this.broadcastRecord(record);
      this.openReminder(record, fresh);
      this.deps.onSessionPendingChange?.(record.sessionId, "needs_user");
      return;
    }
    const questions = Array.isArray(request.questions) ? (request.questions as QuestionItem[]) : [];
    const wait = request.wait as { callId?: unknown; timed?: unknown } | undefined;
    const waitCallId = typeof wait?.callId === "string" ? wait.callId : undefined;
    const callId = wait === undefined && request.timeout === undefined ? this.assignRecentAskCall(sessionId, questions) : waitCallId;
    if (waitCallId) {
      const call = this.toolCalls.get(sessionId)?.find(entry => entry.callId === waitCallId);
      if (call) call.used = true;
    }
    const expiresAt = typeof request.expiresAt === "number" ? request.expiresAt : undefined;
    const record: PendingRecord = {
      pendingId: this.nextPendingId(),
      interactionKey: this.nextInteractionKey(),
      kind: "question",
      eventId: frame.eventId,
      requestFingerprint,
      sessionId,
      agentId: frame.agentId,
      callId,
      callIdVerified: !!callId,
      phase: "open",
      answerPath: "waterfall",
      questions,
      waitTimed: wait?.timed === true,
      createdAt: this.now(),
      expiresAt,
      answerable: true,
      settleState: "pending",
      lastGeneration: this.ownerGeneration,
    };
    this.live.set(record.pendingId, record);
    this.byEventId.set(frame.eventId, record.pendingId);
    this.capturePersonal(record, fresh);
    this.bumpRevision();
    this.broadcastRecord(record);
    this.openReminder(record, fresh);
    this.deps.onSessionPendingChange?.(record.sessionId, "needs_user");
  }

  onCancel(eventId: string): void {
    const pendingId = this.byEventId.get(eventId);
    if (pendingId === undefined) return;
    const record = this.live.get(pendingId) ?? this.retained.get(pendingId);
    if (record === undefined || record.phase === "continued") return;
    record.cancelSeen = true;
    // The audit stream may beat the losing owner's cancellation frame.
    if (record.closedReason) {
      record.external = true;
      return;
    }
    this.bumpRevision();
    this.closeReminder(record.pendingId);
    if (record.cancelTimer !== undefined) return;
    record.cancelTimer = setTimeout(() => {
      record.cancelTimer = undefined;
      void this.closeAfterEvidenceCheck(record, "closed-unconfirmed", { external: true });
    }, this.deps.cancelGraceMs ?? 3000);
    record.cancelTimer.unref?.();
  }

  private async closeAfterEvidenceCheck(record: PendingRecord, reason: InteractionClosedFrame["reason"], options: { external?: boolean }): Promise<void> {
    if (!this.live.has(record.pendingId)) return;
    const generation = this.ownerGeneration;
    if (record.kind === "question") {
      const settled = await this.trySettleQuestionFromProjection(record);
      if (settled || !this.live.has(record.pendingId) || (record.phase === "continued" && !record.answer && !record.answerUnknown)) return;
    } else {
      // An approval answered elsewhere settles from the durable
      // approval/asked+approval/decided pair (§7.5.1). Give the forwarded
      // session events one more chance before closing without an outcome.
      const settled = await this.settleApprovalFromSessionEvents(record);
      if (settled || !this.live.has(record.pendingId)) return;
    }
    if (reason === "host-restarted" && (generation !== this.ownerGeneration || !this.awaitingRedelivery.has(record.pendingId))) return;
    if (this.live.has(record.pendingId)) this.close(record, reason, options);
  }

  /**
   * Last-chance read of the session log for an approval's durable decision.
   *
   * The desktop may have answered while the phone was idle, in which case the
   * `approval/decided` event predates our subscription. Reading the tail of the
   * session through `session/history` is cold-safe and does not activate an Agent
   * (implementation-facts.md §A5), so this is safe to do on the close path.
   */
  private matchesApproval(record: PendingRecord, evidence: DurableApprovalAsked): boolean {
    if (record.kind !== "approval" || record.sessionId !== evidence.sessionId) return false;
    if (evidence.toolName !== undefined && record.toolName !== evidence.toolName) return false;
    if (this.deps.strictApprovalEvidence || record.guardedAnswer) return evidence.callId !== undefined && record.callId === evidence.callId;
    return evidence.callId === undefined || record.callId === evidence.callId;
  }

  private async settleApprovalFromSessionEvents(record: PendingRecord): Promise<boolean> {
    try {
      const page = await this.deps.sessions.page({ sessionId: record.sessionId, maxMessages: 50 });
      if (this.disposed || this.live.get(record.pendingId) !== record) return false;
      const matches = new Map([...this.asked].filter(([, entry]) => this.matchesApproval(record, entry)));
      // The watch can open after approval/asked. Recover only an exact, unique pair from the tail.
      const events = page.records.filter(item => !item.truncated).map(item => item.event);
      for (const event of events) {
        const entry = approvalAsked(record.sessionId, event);
        if (entry?.callId && this.matchesApproval(record, entry)) matches.set(entry.id, entry);
      }
      const [tracked] = matches.values();
      if (!tracked || matches.size !== 1 || [...this.live.values()].filter(candidate => this.matchesApproval(candidate, tracked)).length !== 1) return false;
      const decisions = events.map(event => decidedOutcome(event, tracked)).filter(value => value !== undefined);
      if (decisions.length !== 1) return false;
      this.asked.delete(tracked.id);
      this.settle(record, decisions[0], "durable", { exact: tracked.callId !== undefined && tracked.callId === record.callId });
      return true;
    } catch {
      return false;
    }
  }

  async respond(
    deviceId: string,
    bindingId: string | undefined,
    pendingId: string,
    kind: "approval" | "question",
    payload: AnswerPayload,
    authorize?: (sessionId: string) => void,
    operationId?: string,
    beforeAnswer?: (sessionId: string) => Promise<void>,
    confirmTarget?: () => void,
  ): Promise<RespondValue> {
    if (this.disposed) throw new BridgeError("interaction/unavailable", "bridge is stopping");
    const record = this.live.get(pendingId) ?? this.retained.get(pendingId);
    if (record === undefined) throw new BridgeError(authorize ? "resource/not-found" : "interaction/unknown-pending");
    const checkStillAvailable = () => {
      authorize?.(record.sessionId);
      if (this.disposed) throw new BridgeError("interaction/unavailable", "bridge is stopping");
      if (record.closedReason === "revoked") throw new BridgeError("interaction/revoked");
    };
    checkStillAvailable();
    if (record.kind !== kind) throw new BridgeError("protocol/args-invalid", "pending kind mismatch");
    if (record.settleState === "failed") throw new BridgeError("interaction/unavailable", "the host rejected this answer");
    if (record.answerUnknown && record.settleState !== "settled") throw new BridgeError("operation/unknown");
    const value = JSON.stringify({ kind, value: kind === "approval" ? payload.value : payload.answers });
    const checkResult = (result: RespondValue): RespondValue => {
      if (!authorize || !operationId) return result;
      const evidence = this.settledAnswerEvidence(deviceId, bindingId, pendingId, kind, operationId,
        (submitted) => JSON.stringify(submitted) === JSON.stringify(payload));
      if (evidence) return { ...result, ...evidence };
      if (result.settleState === "settled") throw new BridgeError("operation/unknown");
      return result;
    };
    const inFlight = this.submitting.get(pendingId);
    if (inFlight !== undefined) {
      if (confirmTarget) throw new BridgeError('operation/conflict');
      if (inFlight.value !== value) throw new BridgeError("interaction/conflict", "a different answer is being submitted");
      try {
        const result = await inFlight.promise;
        checkStillAvailable();
        return checkResult({ ...result, duplicate: true });
      } catch (error) {
        checkStillAvailable();
        throw error;
      }
    }
    const generation = this.ownerGeneration;
    let invoked = false;
    const admit = () => {
      checkStillAvailable();
      confirmTarget?.();
      if (this.live.get(pendingId) !== record || !this.canAnswer(record) || generation !== this.ownerGeneration ||
          (record.phase !== "continued" && this.deps.owner.ready === false)) throw new BridgeError("interaction/unavailable");
      if (authorize) record.guardedAnswer = true;
    };
    const markInvoked = (value = true) => {
      invoked = value;
      if (authorize && operationId) {
        record.attempt = value ? { operationId, payload: structuredClone(payload) } : undefined;
      }
    };
    const promise = this.respondOnce(deviceId, bindingId, record, payload, admit, markInvoked, beforeAnswer).catch((error: unknown) => {
      if (invoked && record.closedReason !== "failed" && record.settleState !== "settled") {
        record.answerUnknown = true;
        this.closeReminder(record.pendingId);
        this.scheduleSettleGrace(record, OPEN_QUESTION_SETTLE_GRACE_MS);
        throw new BridgeError("operation/unknown");
      }
      throw error;
    });
    this.submitting.set(pendingId, { value, promise });
    try {
      const result = await promise;
      checkStillAvailable();
      return checkResult(result);
    } catch (error) {
      checkStillAvailable();
      throw error;
    } finally {
      this.submitting.delete(pendingId);
    }
  }

  private async respondOnce(
    deviceId: string,
    bindingId: string | undefined,
    record: PendingRecord,
    payload: AnswerPayload,
    admit: () => void,
    markInvoked: (invoked?: boolean) => void,
    beforeAnswer?: (sessionId: string) => Promise<void>,
  ): Promise<RespondValue> {
    const { kind, pendingId } = record;
    const answers = parseAnswers(payload);
    if (record.answer !== undefined) {
      const same = JSON.stringify(record.answer.value) === JSON.stringify(kind === "approval" ? payload.value : answers);
      if (!same) throw new BridgeError("interaction/conflict", "already answered with a different value", record.outcome === undefined ? undefined : { existingOutcome: record.outcome });
      if (record.settleState === "settled") {
        return { submitted: true, settleState: "settled", duplicate: true, ...(record.outcome === undefined ? {} : { outcome: record.outcome }) };
      }
      return { submitted: true, settleState: record.settleState === "queued" ? "queued" : "submitted", duplicate: true };
    }
    if (!record.answerable) throw new BridgeError("interaction/unavailable");
    if (record.kind === "approval") {
      if (payload.value !== "allowed-once" && payload.value !== "rejected") throw new BridgeError("protocol/args-invalid", "approval value must be allowed-once or rejected");
    } else if (!answers || !matchesQuestions(record.questions ?? [], answers)) {
      throw new BridgeError("protocol/args-invalid", "answers must match the pending questions");
    }
    // Only new effects need an execution environment. Duplicates share the original admission.
    if (beforeAnswer) await beforeAnswer(record.sessionId);
    // Re-check the authoritative path right before answering: a timed question
    // may have migrated to continued since the card was rendered.
    if (record.phase === "open" && record.waitTimed === true) {
      await this.refreshQuestionPhase(record);
    }
    admit();
    const answer = { value: kind === "approval" ? payload.value : answers, deviceId, ...(bindingId === undefined ? {} : { bindingId }), at: this.now(), acknowledged: false };
    if (record.phase === "continued" || record.answerPath === "answer") {
      if (!record.callId || !record.callIdVerified || !record.waitTimed) {
        throw new BridgeError("interaction/answer-path-mismatch", "continued question has no verified callId");
      }
      const agent = this.deps.activeAgent(record.sessionId);
      if (agent?.id !== record.agentId || agent.session.id !== record.sessionId) throw new BridgeError("interaction/unavailable");
      let accepted = false;
      try {
        record.answer = answer;
        markInvoked();
        accepted = this.deps.userQuestions.answer(agent, record.callId, { answers });
      } catch (error) {
        const code = (error as { code?: unknown })?.code;
        if (code === "REPLY_QUEUED" || code === "BAD_ANSWER" || code === "CALLER_NOT_LIVE" || code === "DELEGATED_CALLER") {
          record.answer = undefined;
          markInvoked(false);
          if (code === "REPLY_QUEUED") throw new BridgeError("interaction/conflict", "answer already queued");
          if (code === "BAD_ANSWER") throw new BridgeError("protocol/args-invalid");
        }
        throw new BridgeError("interaction/unavailable");
      }
      if (accepted === false) {
        record.answer = undefined;
        markInvoked(false);
        throw new BridgeError("interaction/unavailable", "question is no longer continued");
      }
      if (accepted !== true) throw new BridgeError("operation/unknown");
      if (this.live.has(pendingId)) record.settleState = "queued";
      answer.acknowledged = true;
      this.closeReminder(record.pendingId);
      this.bumpRevision();
      this.scheduleSettleGrace(record, CONTINUED_QUESTION_SETTLE_GRACE_MS);
      return { submitted: true, settleState: "queued", duplicate: false };
    }
    if (record.eventId === undefined) throw new BridgeError("interaction/unavailable");
    record.answer = answer;
    record.settleState = "submitted";
    this.bumpRevision();
    markInvoked();
    const result = await this.deps.owner.respond(record.eventId, { kind: "result", value: kind === "approval" ? payload.value : { answers } });
    if (result.ok !== true) {
      if (result.ok === false && this.live.get(pendingId) === record && !record.cancelSeen) {
        record.settleState = "failed";
        this.close(record, "failed", { external: false });
      }
      throw new BridgeError("internal/upstream-error", "answer was not accepted by the host");
    }
    answer.acknowledged = true;
    this.closeReminder(record.pendingId);
    this.scheduleSettleGrace(record, OPEN_QUESTION_SETTLE_GRACE_MS);
    return { submitted: true, settleState: "submitted", duplicate: false };
  }

  private scheduleSettleGrace(record: PendingRecord, ms: number): void {
    if (this.disposed || this.live.get(record.pendingId) !== record) return;
    if (record.settleTimer !== undefined) clearTimeout(record.settleTimer);
    record.settleTimer = setTimeout(() => {
      record.settleTimer = undefined;
      void this.closeAfterEvidenceCheck(record, "closed-unconfirmed", { external: false });
    }, ms);
    record.settleTimer.unref?.();
  }

  /** Migrate an open timed question to the continued answer path (same pendingId). */
  private migrateToContinued(record: PendingRecord): void {
    if (record.kind !== "question" || record.phase === "continued" || !record.waitTimed || !record.callIdVerified) return;
    record.phase = "continued";
    record.answerPath = "answer";
    // The timeout cancels the waterfall only. The same question can still receive a late reply.
    if (record.cancelTimer !== undefined) clearTimeout(record.cancelTimer);
    record.cancelTimer = undefined;
    record.cancelSeen = false;
    this.awaitingRedelivery.delete(record.pendingId);
    this.bumpRevision();
    this.broadcastRecord(record);
  }

  private settleQuestion(record: PendingRecord, answers: QuestionAnswerItem[]): void {
    if ((record.guardedAnswer && !record.callIdVerified) || !matchesQuestions(record.questions ?? [], answers)) return;
    this.settle(record, { answers }, "durable", { exact: record.callIdVerified === true });
  }

  /** Poll the DSH userQuestions projection for timed questions (works without a phone subscription). */
  private async pollQuestionEvidence(): Promise<void> {
    if (this.disposed || this.polling) return;
    const tracked = [...this.live.values()].filter((record) => record.kind === "question" && (record.waitTimed === true || record.phase === "continued" || record.answer !== undefined));
    if (tracked.length === 0) return;
    this.polling = true;
    try {
      const sessionIds = [...new Set(tracked.map((record) => record.sessionId))];
      for (const sessionId of sessionIds) {
        let value: unknown;
        try {
          value = await this.deps.sessions.projections({ sessionId });
        } catch {
          continue;
        }
        this.applyProjection(sessionId, value);
      }
    } finally {
      this.polling = false;
    }
  }

  private projectionSubset(value: unknown): { asOfSeq: number; active: unknown[]; settled: unknown[] } | undefined {
    if (value === null || typeof value !== "object") return undefined;
    const baseline = value as { kind?: unknown; asOfSeq?: number; values?: unknown };
    if (baseline.kind !== "sequenced" || baseline.asOfSeq === undefined || !Number.isSafeInteger(baseline.asOfSeq) || baseline.asOfSeq < 0) return undefined;
    const values = baseline.values as { userQuestions?: unknown } | undefined;
    const questions = values?.userQuestions as { active?: unknown; settled?: unknown } | undefined;
    if (!questions || !Array.isArray(questions.active) || !Array.isArray(questions.settled)) return undefined;
    return { asOfSeq: baseline.asOfSeq, active: questions.active, settled: questions.settled };
  }

  private applyProjection(sessionId: string, value: unknown): void {
    if (this.disposed) return;
    const subset = this.projectionSubset(value);
    if (subset === undefined) return;
    const byId = new Map<string, "open" | "continued" | QuestionAnswerItem[] | undefined>();
    for (const entries of [subset.active, subset.settled]) {
      for (const entry of entries) {
        const item = entry as { callId?: unknown; state?: unknown } | null;
        if (typeof item?.callId !== "string") continue;
        const state = entries === subset.settled ? parseAnswers(entry)
          : item.state === "continued" || item.state === "open" ? item.state : undefined;
        byId.set(item.callId, byId.has(item.callId) ? undefined : state);
      }
    }
    for (const record of [...this.live.values()]) {
      if (record.kind !== "question" || record.sessionId !== sessionId) continue;
      if (!record.callId || !record.callIdVerified || !record.waitTimed || subset.asOfSeq < (record.questionSeq ?? 0)) continue;
      const state = byId.get(record.callId);
      if (state === undefined) continue;
      record.questionSeq = subset.asOfSeq;
      if (Array.isArray(state)) this.settleQuestion(record, state);
      else if (state === "continued") this.migrateToContinued(record);
    }
  }

  private async trySettleQuestionFromProjection(record: PendingRecord): Promise<boolean> {
    if (record.kind !== "question" || record.callId === undefined) return false;
    try {
      const value = await this.deps.sessions.projections({ sessionId: record.sessionId });
      this.applyProjection(record.sessionId, value);
      return !this.live.has(record.pendingId);
    } catch {
      return false;
    }
  }

  private async refreshQuestionPhase(record: PendingRecord): Promise<void> {
    try {
      const value = await this.deps.sessions.projections({ sessionId: record.sessionId });
      this.applyProjection(record.sessionId, value);
    } catch {
      // Keep the current phase; respond() will report an honest error if it cannot answer.
    }
  }

  listItem(record: PendingRecord): PendingItem {
    const workspaceId = this.workspaceIdOf(record);
    const workspacePart = workspaceId === undefined ? {} : { workspaceId };
    if (record.kind === "approval") {
      return {
        kind: "approval",
        pendingId: record.pendingId,
        interactionKey: record.interactionKey,
        sessionId: record.sessionId,
        agentId: record.agentId,
        toolName: record.toolName ?? "unknown",
        ...(record.callId === undefined ? {} : { callId: record.callId }),
        ...(record.reason === undefined ? {} : { reason: record.reason }),
        ...(record.displayReason === undefined ? {} : { displayReason: record.displayReason }),
        ...(record.commandText === undefined ? {} : { commandText: record.commandText }),
        ...(record.diffText === undefined ? {} : { diffText: record.diffText }),
        createdAt: record.createdAt,
        ...(record.expiresAt === undefined ? {} : { expiresAt: record.expiresAt }),
        answerable: this.canAnswer(record),
        ...workspacePart,
      };
    }
    return {
      kind: "question",
      pendingId: record.pendingId,
      interactionKey: record.interactionKey,
      sessionId: record.sessionId,
      agentId: record.agentId,
      callId: record.callId ?? "",
      phase: record.phase ?? "open",
      answerPath: record.answerPath ?? "waterfall",
      questions: record.questions ?? [],
      createdAt: record.createdAt,
      ...(record.expiresAt === undefined ? {} : { expiresAt: record.expiresAt }),
      answerable: this.canAnswer(record),
      ...workspacePart,
    };
  }

  /** Owning Workspace for a pending's session; undefined = Ungrouped / no workspace support. */
  private workspaceIdOf(record: PendingRecord): string | undefined {
    return this.deps.workspaceIdForSession?.(record.sessionId);
  }

  sessionIdFor(pendingId: string): string | undefined {
    return (this.live.get(pendingId) ?? this.retained.get(pendingId))?.sessionId;
  }

  /** Inspect the originating attempt without retrying any host call. */
  settledAnswerEvidence(deviceId: string, bindingId: string | undefined, pendingId: string, kind: "approval" | "question",
    operationId: string, matchesPayload: (payload: AnswerPayload) => boolean): { submitted: true; settleState: "settled" } | undefined {
    const record = this.retained.get(pendingId);
    const attempt = record?.attempt;
    if (record?.kind !== kind || record.settleState !== "settled" || record.outcomeSource !== "durable" || !record.outcomeExact || record.external ||
        record.answer?.deviceId !== deviceId || record.answer.bindingId !== bindingId ||
        attempt?.operationId !== operationId || !record.answer.acknowledged) return undefined;
    if (kind === "approval") {
      if (attempt.payload.value === undefined || record.outcome !== attempt.payload.value) return undefined;
    } else {
      const wanted = parseAnswers(attempt.payload);
      const recorded = parseAnswers(record.outcome);
      if (wanted === undefined || recorded === undefined || JSON.stringify(wanted) !== JSON.stringify(recorded)) return undefined;
    }
    if (!matchesPayload(structuredClone(attempt.payload))) return undefined;
    return { submitted: true, settleState: "settled" };
  }

  private readonly audiences = new Map<string, { connection: MobileSink; cards: Map<string, { sessionId: string; kind: PendingRecord["kind"]; interactionKey?: string }> }>();

  private rememberCard(connection: MobileSink, pendingId: string, sessionId: string, kind: PendingRecord["kind"], interactionKey?: string): void {
    let audience = this.audiences.get(connection.id);
    if (!audience) {
      audience = { connection, cards: new Map() };
      this.audiences.set(connection.id, audience);
    }
    audience.cards.set(pendingId, { sessionId, kind, ...(interactionKey === undefined ? {} : { interactionKey }) });
  }

  list(connection?: MobileSink, canRead?: (sessionId: string) => boolean): { revision: number; items: PendingItem[] } {
    const records = [...this.live.values()].filter((record) => canRead?.(record.sessionId) ?? true);
    const items = records.map((record) => this.listItem(record));
    if (!canRead) return { revision: this.revision, items };
    if (!connection) return { revision: 0, items };
    for (const record of records) this.rememberCard(connection, record.pendingId, record.sessionId, record.kind, record.interactionKey);
    const signature = createHash("sha256").update(JSON.stringify(items)).digest("hex");
    const last = this.scopedRevisions.get(connection.id);
    const revision = last?.signature === signature ? last.revision : (last?.revision ?? 0) + 1;
    this.scopedRevisions.set(connection.id, { signature, revision });
    return { revision, items };
  }

  /** Pending counts for the Bot workbench, without prompts or action coordinates. */
  botSnapshot(): { items: { sessionId: string; kind: PendingRecord["kind"] }[] } {
    return { items: Array.from(this.live.values(), ({ sessionId, kind }) => ({ sessionId, kind })) };
  }

  /**
   * Read-only pending hints projected over `/mobile/bot-v2` for a single bound session.
   * Never exposes `pendingId`, prompts, commandText, diffText, questions, reason, or toolName.
   */
  taskPendingHints(taskId: string, sessionId: string): BotTaskPendingResponseWire {
    const now = this.now();
    const hints: BotTaskPendingHintWire[] = [];
    const seen = new Set<string>();

    const toExpiresAt = (record: PendingRecord): number | undefined =>
      record.expiresAt !== undefined && Number.isSafeInteger(record.expiresAt) && record.expiresAt >= 0
        ? record.expiresAt
        : undefined;

    const pushHint = (record: PendingRecord, state: BotTaskPendingStateWire): void => {
      if (hints.length >= 64) return;
      if (typeof record.interactionKey !== "string" || record.interactionKey.length === 0) return;
      if (seen.has(record.interactionKey)) return;
      seen.add(record.interactionKey);
      const expiresAt = toExpiresAt(record);
      hints.push({
        taskId,
        sessionId,
        kind: record.kind,
        interactionKey: record.interactionKey,
        state,
        ...(expiresAt === undefined ? {} : { expiresAt }),
      });
    };

    const liveForSession = [...this.live.values()]
      .filter((record) => record.sessionId === sessionId)
      .reverse()
      .sort((a, b) => b.createdAt - a.createdAt);
    for (const record of liveForSession) {
      const state: BotTaskPendingStateWire = record.expiresAt !== undefined && record.expiresAt <= now
        ? "expired"
        : record.kind === "question" && record.phase === "continued"
          ? "continued"
          : "open";
      pushHint(record, state);
    }

    const retainedForSession = [...this.retained.values()]
      .filter((record) => record.sessionId === sessionId)
      .reverse()
      .sort((a, b) => (b.closedAt ?? b.settledAt ?? b.createdAt) - (a.closedAt ?? a.settledAt ?? a.createdAt));
    for (const record of retainedForSession) {
      const reason = record.closedReason;
      const state: BotTaskPendingStateWire = reason === "settled"
        ? "settled"
        : reason === "expired"
          ? "expired"
          : reason === "revoked"
            ? "revoked"
            : "cancelled";
      pushHint(record, state);
    }

    const parsed = parseBotTaskPendingResponse({
      taskId,
      sessionId,
      revision: this.revision,
      hints,
    });
    if (!parsed) throw new BridgeError("internal/bridge-error", "invalid task pending projection");
    return parsed;
  }

  sendScoped(connection: MobileSink, frame: OutboundFrame, sessionId: string, canRead: (sessionId: string) => boolean): void {
    if (!canRead(sessionId)) return;
    if (frame.t === "approval/request" || frame.t === "question/request") {
      this.rememberCard(connection, frame.pendingId, sessionId, frame.t === "approval/request" ? "approval" : "question", frame.interactionKey);
    }
    if (frame.t === "interaction/closed") this.audiences.get(connection.id)?.cards.delete(frame.pendingId);
    this.deps.sendTo(connection, frame);
  }

  sendSnapshotTo(connection: MobileSink, canRead?: (sessionId: string) => boolean): void {
    for (const record of this.live.values()) {
      if (canRead && !canRead(record.sessionId)) continue;
      const frame = this.frameFor(record);
      if (!frame) continue;
      if (canRead) this.sendScoped(connection, frame, record.sessionId, canRead);
      else this.deps.sendTo(connection, frame);
    }
  }

  retireSession(connectionId: string, sessionId: string): void {
    const audience = this.audiences.get(connectionId);
    if (!audience) return;
    for (const [pendingId, card] of audience.cards) {
      if (card.sessionId !== sessionId) continue;
      audience.cards.delete(pendingId);
      this.deps.sendTo(audience.connection, makeInteractionClosed({
        pendingId,
        ...(card.interactionKey === undefined ? {} : { interactionKey: card.interactionKey }),
        sessionId: card.sessionId,
        kind: card.kind,
        reason: "revoked",
        at: this.now(),
      }));
    }
  }

  closeConnection(connectionId: string): void {
    this.audiences.delete(connectionId);
    this.scopedRevisions.delete(connectionId);
  }

  /** Only for confirmed workspace/session-deleted members, never stop or archive. */
  onSessionDeleted(sessionId: string): void {
    this.deletedSessions.add(sessionId);
    for (const record of this.live.values()) {
      if (record.sessionId === sessionId) this.close(record, "revoked", {});
    }
    for (const record of this.retained.values()) if (record.sessionId === sessionId) this.dropRetained(record);
    for (const [id, entry] of this.asked) if (entry.sessionId === sessionId) this.asked.delete(id);
    this.toolCalls.delete(sessionId);
    for (const id of this.audiences.keys()) this.retireSession(id, sessionId);
  }

  /** Durable session-event evidence for approvals and questions. */
  onSessionEvent(sessionId: string, event: RawSessionEvent): void {
    if (this.disposed || this.deletedSessions.has(sessionId) || !Number.isSafeInteger(event.seq) || event.seq < 0) return;
    if (event.type === "approval/asked") {
      const asked = approvalAsked(sessionId, event);
      if (!asked) return;
      this.asked.set(asked.id, asked);
      if (this.asked.size > 500) {
        const first = this.asked.keys().next().value;
        if (first !== undefined) this.asked.delete(first);
      }
      return;
    }
    if (event.type === "approval/decided") {
      const data = event.data as { id?: unknown; outcome?: unknown } | undefined;
      if (!data || typeof data.id !== "string") return;
      const asked = this.asked.get(data.id);
      if (asked === undefined) return;
      if (asked.sessionId !== sessionId) return;
      const matches = [...this.live.values()].filter((candidate) => this.matchesApproval(candidate, asked));
      if (matches.length !== 1) return;
      const [record] = matches;
      const outcome = decidedOutcome(event, asked);
      if (!outcome || [...this.asked.values()].filter(entry => this.matchesApproval(record, entry)).length !== 1) return;
      this.asked.delete(data.id);
      this.settle(record, outcome, "durable", { exact: asked.callId !== undefined && asked.callId === record.callId });
      return;
    }
    if (event.type === "tool/call") {
      const data = event.data as { name?: unknown; callId?: unknown; arguments?: unknown } | undefined;
      if (data === undefined || typeof data.callId !== "string") return;
      const recent = this.toolCalls.get(sessionId) ?? [];
      if (recent.some(entry => entry.seq === event.seq)) return;
      recent.push({ callId: data.callId, seq: event.seq, name: typeof data.name === "string" ? data.name : undefined, arguments: data.arguments, at: this.now() });
      if (recent.length > 50) recent.shift();
      this.toolCalls.set(sessionId, recent);
      return;
    }
    if (event.type === "tool/result") {
      const data = event.data as { message?: { toolCallId?: unknown; content?: unknown; isError?: unknown }; error?: { code?: unknown } } | undefined;
      const toolCallId = data?.message?.toolCallId;
      if (data === undefined || data.message === undefined || typeof toolCallId !== "string") return;
      const call = this.toolCalls.get(sessionId)?.find(entry => entry.callId === toolCallId);
      if (call) call.used = true;
      const parsed = parseToolResultJson(data.message.content);
      const candidates = [...this.live.values()].filter(
        candidate => candidate.kind === "question" && candidate.sessionId === sessionId && candidate.callId === toolCallId,
      );
      if (candidates.length !== 1) return;
      const [record] = candidates;
      if (record.phase === "continued" || event.seq < (record.questionSeq ?? 0)) return;
      record.questionSeq = event.seq;
      if (data.error?.code === "TOOL_OUTCOME_UNKNOWN" && record.waitTimed && record.callIdVerified) {
        this.migrateToContinued(record);
        return;
      }
      if (data.error !== undefined || data.message.isError === true) {
        this.close(record, "closed-unconfirmed", { external: true });
        return;
      }
      if (parsed?.pending === true) {
        if (parsed.callId === undefined || parsed.callId === toolCallId) this.migrateToContinued(record);
        return;
      }
      const answers = parseAnswers(parsed);
      if (answers) this.settleQuestion(record, answers);
      return;
    }
    if (event.type === "user/message") {
      const data = event.data as { source?: { kind?: unknown; callId?: unknown }; content?: unknown } | undefined;
      if (data?.source?.kind !== "user-question-reply" || typeof data.source.callId !== "string") return;
      const matches = [...this.live.values()].filter(
        candidate => candidate.kind === "question" && candidate.sessionId === sessionId && candidate.callIdVerified &&
          candidate.waitTimed && candidate.callId === data.source?.callId,
      );
      if (matches.length !== 1 || event.seq < (matches[0].questionSeq ?? 0)) return;
      const parsed = parseToolResultJson(data.content);
      const answers = parseAnswers(parsed);
      if (answers && (parsed?.callId === undefined || parsed.callId === data.source.callId)) this.settleQuestion(matches[0], answers);
    }
  }

  private frameFor(record: PendingRecord): OutboundFrame | undefined {
    const workspaceId = this.workspaceIdOf(record);
    const workspacePart = workspaceId === undefined ? {} : { workspaceId };
    if (record.kind === "approval") {
      return makeApprovalFrame({
        pendingId: record.pendingId,
        interactionKey: record.interactionKey,
        sessionId: record.sessionId,
        agentId: record.agentId,
        toolName: record.toolName ?? "unknown",
        ...(record.callId === undefined ? {} : { callId: record.callId }),
        ...(record.reason === undefined ? {} : { reason: record.reason }),
        ...(record.displayReason === undefined ? {} : { displayReason: record.displayReason }),
        ...(record.commandText === undefined ? {} : { commandText: record.commandText }),
        ...(record.diffText === undefined ? {} : { diffText: record.diffText }),
        createdAt: record.createdAt,
        ...(record.expiresAt === undefined ? {} : { expiresAt: record.expiresAt }),
        answerable: this.canAnswer(record),
        ...workspacePart,
      });
    }
    return makeQuestionFrame({
      pendingId: record.pendingId,
      interactionKey: record.interactionKey,
      sessionId: record.sessionId,
      agentId: record.agentId,
      callId: record.callId ?? "",
      phase: record.phase ?? "open",
      answerPath: record.answerPath ?? "waterfall",
      questions: record.questions ?? [],
      createdAt: record.createdAt,
      ...(record.expiresAt === undefined ? {} : { expiresAt: record.expiresAt }),
      answerable: this.canAnswer(record),
      ...workspacePart,
    });
  }

  private broadcastRecord(record: PendingRecord): void {
    const frame = this.frameFor(record);
    if (frame !== undefined) this.deps.broadcast(frame, record.sessionId);
  }

  private settle(
    record: PendingRecord,
    value: unknown,
    source: "durable" | "bridge",
    options: { external?: boolean; exact?: boolean } = {},
  ): void {
    record.settleState = "settled";
    record.outcomeExact = options.exact === true;
    record.outcome = value;
    record.outcomeSource = source;
    record.settledAt = this.now();
    record.answerable = false;
    const actual = record.kind === "approval" ? value : parseAnswers(value);
    const external = options.external === true || record.cancelSeen || !record.answer ||
      JSON.stringify(record.answer.value) !== JSON.stringify(actual);
    this.close(record, "settled", { external });
  }

  /** Revoke pendings answered by a binding, and notify that binding's sockets about the rest. */
  onBindingRevoked(bindingId: string, connections: MobileSink[]): void {
    this.revokeScoped(
      (record) => record.answer?.bindingId === bindingId,
      (record) => {
        for (const connection of connections) {
          this.deps.sendTo(connection, makeInteractionClosed({
            pendingId: record.pendingId,
            interactionKey: record.interactionKey,
            sessionId: record.sessionId,
            kind: record.kind,
            reason: "revoked",
            at: this.now(),
          }));
        }
      },
    );
  }

  /** Revoke pendings answered by a device, and notify that device's sockets about the rest. */
  onDeviceRevoked(deviceId: string, connections: MobileSink[]): void {
    this.revokeScoped(
      (record) => record.answer?.deviceId === deviceId,
      (record) => {
        for (const connection of connections) {
          this.deps.sendTo(connection, makeInteractionClosed({
            pendingId: record.pendingId,
            interactionKey: record.interactionKey,
            sessionId: record.sessionId,
            kind: record.kind,
            reason: "revoked",
            at: this.now(),
          }));
        }
      },
    );
  }

  private revokeScoped(matches: (record: PendingRecord) => boolean, notifyRest: (record: PendingRecord) => void): void {
    for (const record of [...this.live.values()]) {
      if (matches(record)) {
        this.close(record, "revoked", { external: false });
      } else {
        notifyRest(record);
      }
    }
  }

  private close(record: PendingRecord, reason: InteractionClosedFrame["reason"], options: { external?: boolean }): void {
    if (this.disposed || this.live.get(record.pendingId) !== record) return;
    this.closeReminder(record.pendingId);
    if (record.settleTimer !== undefined) {
      clearTimeout(record.settleTimer);
      record.settleTimer = undefined;
    }
    if (record.cancelTimer !== undefined) {
      clearTimeout(record.cancelTimer);
      record.cancelTimer = undefined;
    }
    this.live.delete(record.pendingId);
    this.awaitingRedelivery.delete(record.pendingId);
    const closedAt = this.now();
    record.answerable = false;
    record.closedReason = reason;
    record.closedAt = closedAt;
    record.external = options.external === true;
    this.retained.set(record.pendingId, record);
    this.bumpRevision();
    const frame = makeInteractionClosed({
      pendingId: record.pendingId,
      interactionKey: record.interactionKey,
      sessionId: record.sessionId,
      kind: record.kind,
      reason,
      ...(record.outcome === undefined ? {} : { outcome: { value: record.outcome } }),
      ...(record.outcomeSource === undefined ? {} : { outcomeSource: record.outcomeSource }),
      ...(!record.answer?.acknowledged || record.external ? {} : { byDeviceId: record.answer.deviceId }),
      ...(options.external === true ? { external: true } : {}),
      at: closedAt,
    });
    this.deps.broadcast(frame, record.sessionId);
    const hasMorePending = [...this.live.values()].some(item => item.sessionId === record.sessionId);
    if (!this.deletedSessions.has(record.sessionId) && (hasMorePending || reason === "settled")) {
      try {
        this.deps.onSessionPendingChange?.(record.sessionId, hasMorePending ? "needs_user" : "pending_resolved");
      } catch {
        // Never allow an observer failure to break pending settlement.
      }
    }
    this.scheduleRetentionCleanup();
  }

  private dropRetained(record: PendingRecord): void {
    this.retained.delete(record.pendingId);
    if (record.eventId && this.byEventId.get(record.eventId) === record.pendingId) this.byEventId.delete(record.eventId);
  }

  private scheduleRetentionCleanup(): void {
    if (this.disposed || this.retentionTimer !== undefined) return;
    const oldest = this.retained.values().next().value;
    if (oldest?.closedAt === undefined) return;
    const retention = this.deps.retentionMs ?? 3_600_000;
    this.retentionTimer = setTimeout(() => {
      this.retentionTimer = undefined;
      const cutoff = this.now() - retention;
      for (const record of this.retained.values()) {
        if (record.closedAt === undefined || record.closedAt > cutoff) break;
        this.dropRetained(record);
      }
      this.scheduleRetentionCleanup();
    }, Math.max(0, oldest.closedAt + retention - this.now()));
    this.retentionTimer.unref?.();
  }

  /** Stop timers before Cordis releases the session services. */
  dispose(): void {
    this.disposed = true;
    if (this.evidenceTimer !== undefined) clearInterval(this.evidenceTimer);
    if (this.redeliveryTimer !== undefined) clearTimeout(this.redeliveryTimer);
    if (this.retentionTimer !== undefined) clearTimeout(this.retentionTimer);
    for (const reminder of this.reminders.values()) clearTimeout(reminder.timer);
    this.reminders.clear();
    for (const record of [...this.live.values(), ...this.retained.values()]) {
      if (record.cancelTimer !== undefined) clearTimeout(record.cancelTimer);
      if (record.settleTimer !== undefined) clearTimeout(record.settleTimer);
    }
  }

  /** Diagnostics for the admin endpoint (includes eventId to prove arbitration mapping in tests). */
  debugState(): Record<string, unknown> {
    return {
      revision: this.revision,
      live: [...this.live.values()].map((record) => ({
        pendingId: record.pendingId,
        interactionKey: record.interactionKey,
        kind: record.kind,
        eventId: record.eventId ?? null,
        callId: record.callId ?? null,
        phase: record.phase ?? null,
        answerPath: record.answerPath ?? null,
        settleState: record.settleState,
        sessionId: record.sessionId,
      })),
      retained: this.retained.size,
      ownerGeneration: this.ownerGeneration,
    };
  }
}
