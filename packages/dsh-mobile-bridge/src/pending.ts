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
 *  - legacy (non-timed) questions are not tracked by the DSH userQuestions
 *    projection; they settle from the ask_user_question tool/result answers
 *    event when a subscription forwards it, otherwise they close unconfirmed.
 */
import {
  BridgeError,
  makeApprovalFrame,
  makeInteractionClosed,
  makeQuestionFrame,
  type AnswerValue,
  type InteractionClosedFrame,
  type OutboundFrame,
  type PendingItem,
  type QuestionAnswerItem,
  type QuestionItem,
  type QuestionPhase,
  type RawSessionEvent,
  type RespondValue,
  type SessionRecord,
} from "@dsh-mobile/protocol";
import type { MobileSink } from "./sessions.ts";
import { SessionService } from "./sessions.ts";
import type { OwnerEventClient, WaterfallFrame } from "./owner-client.ts";

export type PendingSettleState = "pending" | "submitted" | "queued" | "settled" | "closed-unconfirmed" | "failed";

export interface PendingRecord {
  pendingId: string;
  kind: "approval" | "question";
  eventId?: string;
  clientId?: string;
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
  answer?: { value: unknown; deviceId: string; bindingId?: string; at: number };
  outcome?: unknown;
  outcomeSource?: "durable" | "bridge";
  closedReason?: InteractionClosedFrame["reason"];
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
  sessions: SessionService;
  broadcast(frame: OutboundFrame): void;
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
  at: number;
}

const QUESTION_EVIDENCE_POLL_MS = 1500;
const OPEN_QUESTION_SETTLE_GRACE_MS = 12_000;
const CONTINUED_QUESTION_SETTLE_GRACE_MS = 20_000;

function enrichFromToolArguments(raw: unknown): { commandText?: string; diffText?: string } {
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

function parseToolResultJson(content: unknown): Record<string, unknown> | undefined {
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
    if (typeof candidate.id !== "string" || !Array.isArray(candidate.selected) || !candidate.selected.every((label) => typeof label === "string")) return undefined;
    out.push({
      id: candidate.id,
      selected: candidate.selected as string[],
      ...(typeof candidate.custom === "string" ? { custom: candidate.custom } : {}),
    });
  }
  return out;
}

/**
 * Find the durable `approval/decided {id, outcome}` matching an audit id inside
 * a page of session records. Returns the outcome value when present.
 */
function findDecidedOutcome(records: readonly SessionRecord[], auditId: string): unknown {
  for (const record of records) {
    const event = record.event;
    if (event?.type !== "approval/decided") continue;
    const data = event.data as { id?: unknown; outcome?: unknown } | undefined;
    if (data === undefined || data.id !== auditId) continue;
    return data.outcome;
  }
  return undefined;
}

/** One mobile pending identity per occurrence. */
export class PendingManager {
  private readonly deps: PendingManagerDeps;
  private readonly now: () => number;
  private readonly live = new Map<string, PendingRecord>();
  private readonly byEventId = new Map<string, string>();
  private readonly retained = new Map<string, PendingRecord>();
  private revision = 0;
  private counter = 0;
  private ownerGeneration = 0;
  private readonly asked = new Map<string, DurableApprovalAsked>();
  private readonly askCalls = new Map<string, Array<{ callId: string; at: number; used: boolean }>>();
  private readonly toolCalls = new Map<string, Array<{ callId: string; name?: string; arguments?: unknown; at: number }>>();
  private redeliveryTimer: NodeJS.Timeout | undefined;
  private evidenceTimer: NodeJS.Timeout | undefined;
  private readonly awaitingRedelivery = new Set<string>();
  private polling = false;
  private disposed = false;
  private readonly submitting = new Map<string, { value: string; promise: Promise<RespondValue> }>();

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

  private nextPendingId(): string {
    this.counter += 1;
    return "p_" + this.counter.toString(36) + "_" + Math.random().toString(36).slice(2, 8);
  }

  private bumpRevision(): void {
    this.revision += 1;
  }

  onOwnerReady(info: { clientId: string; generation: number }): void {
    this.ownerGeneration = info.generation;
    for (const record of this.live.values()) record.clientId = info.clientId;
    if (this.live.size === 0) return;
    this.awaitingRedelivery.clear();
    for (const record of this.live.values()) if (record.eventId !== undefined) this.awaitingRedelivery.add(record.pendingId);
    if (this.redeliveryTimer !== undefined) clearTimeout(this.redeliveryTimer);
    this.redeliveryTimer = setTimeout(() => {
      this.redeliveryTimer = undefined;
      for (const pendingId of [...this.awaitingRedelivery]) {
        const record = this.live.get(pendingId);
        if (record === undefined) continue;
        this.close(record, "host-restarted", { external: true });
      }
      this.awaitingRedelivery.clear();
    }, 2000);
    for (const record of this.live.values()) this.broadcastRecord(record);
  }

  onOwnerDisconnect(reason: string): void {
    this.deps.log("warn", "owner event client disconnected: " + reason);
  }

  private assignRecentAskCall(sessionId: string): string | undefined {
    const calls = this.askCalls.get(sessionId);
    if (calls === undefined) return undefined;
    const cutoff = this.now() - 10_000;
    const candidate = [...calls].reverse().find((entry) => !entry.used && entry.at >= cutoff);
    if (candidate === undefined) return undefined;
    candidate.used = true;
    return candidate.callId;
  }

  onWaterfall(frame: WaterfallFrame): void {
    const eventName = frame.event;
    const isApproval = eventName === "approval/request";
    const isQuestion = eventName === "user-questions/request";
    if (!isApproval && !isQuestion) return;
    const sessionId = frame.agentId;
    const existingId = this.byEventId.get(frame.eventId);
    if (existingId !== undefined) {
      const existing = this.live.get(existingId);
      if (existing !== undefined) {
        this.awaitingRedelivery.delete(existingId);
        return;
      }
      const retained = this.retained.get(existingId);
      if (retained !== undefined) {
        this.awaitingRedelivery.delete(existingId);
        return;
      }
    }
    // Ask the bridge to forward this session's durable events. Settlement
    // evidence lives in the session log, so without this an answer given on the
    // desktop would only ever surface as `closed-unconfirmed` (protocol §7.5).
    this.deps.watchSession?.(sessionId);
    const request = frame.request;
    if (isApproval) {
      const callId = typeof request.callId === "string" ? request.callId : undefined;
      const displayReason = typeof request.displayReason === "string" ? request.displayReason : undefined;
      const expiresAt = typeof request.expiresAt === "number" ? request.expiresAt : undefined;
      const recent = callId === undefined ? undefined : this.toolCalls.get(sessionId)?.find((entry) => entry.callId === callId);
      const enriched = enrichFromToolArguments(recent?.arguments);
      const record: PendingRecord = {
        pendingId: this.nextPendingId(),
        kind: "approval",
        eventId: frame.eventId,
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
      this.bumpRevision();
      this.broadcastRecord(record);
      return;
    }
    const questions = Array.isArray(request.questions) ? (request.questions as QuestionItem[]) : [];
    const wait = request.wait as { callId?: unknown; timed?: unknown } | undefined;
    const waitCallId = typeof wait?.callId === "string" ? wait.callId : undefined;
    const callId = waitCallId ?? this.assignRecentAskCall(sessionId);
    const record: PendingRecord = {
      pendingId: this.nextPendingId(),
      kind: "question",
      eventId: frame.eventId,
      sessionId,
      agentId: frame.agentId,
      callId,
      phase: "open",
      answerPath: "waterfall",
      questions,
      waitTimed: wait?.timed === true,
      createdAt: this.now(),
      answerable: true,
      settleState: "pending",
      lastGeneration: this.ownerGeneration,
    };
    this.live.set(record.pendingId, record);
    this.byEventId.set(frame.eventId, record.pendingId);
    this.bumpRevision();
    this.broadcastRecord(record);
  }

  onCancel(eventId: string): void {
    const pendingId = this.byEventId.get(eventId);
    if (pendingId === undefined) return;
    const record = this.live.get(pendingId);
    if (record === undefined) return;
    record.cancelSeen = true;
    if (record.cancelTimer !== undefined) return;
    record.cancelTimer = setTimeout(() => {
      record.cancelTimer = undefined;
      void this.closeAfterEvidenceCheck(record, "closed-unconfirmed", { external: true });
    }, this.deps.cancelGraceMs ?? 3000);
    record.cancelTimer.unref?.();
  }

  private async closeAfterEvidenceCheck(record: PendingRecord, reason: InteractionClosedFrame["reason"], options: { external?: boolean }): Promise<void> {
    if (!this.live.has(record.pendingId)) return;
    if (record.kind === "question") {
      const settled = await this.trySettleQuestionFromProjection(record);
      if (settled || !this.live.has(record.pendingId)) return;
    } else {
      // An approval answered elsewhere settles from the durable
      // approval/asked+approval/decided pair (§7.5.1). Give the forwarded
      // session events one more chance before closing without an outcome.
      const settled = await this.settleApprovalFromSessionEvents(record);
      if (settled || !this.live.has(record.pendingId)) return;
    }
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
  private async settleApprovalFromSessionEvents(record: PendingRecord): Promise<boolean> {
    if (record.kind !== "approval") return false;
    const tracked = [...this.asked.values()].find(
      (entry) =>
        entry.sessionId === record.sessionId &&
        (record.callId === undefined || entry.callId === record.callId) &&
        (record.toolName === undefined || entry.toolName === record.toolName),
    );
    if (tracked === undefined) return false;
    try {
      const page = await this.deps.sessions.page({
        sessionId: record.sessionId,
        throughSeq: Number.MAX_SAFE_INTEGER,
        maxMessages: 50,
      });
      const decided = findDecidedOutcome(page.records, tracked.id);
      if (decided === undefined) return false;
      this.asked.delete(tracked.id);
      // The phone did not answer this one: mark it external so the UI can say
      // "handled on another client" alongside the recovered outcome.
      this.settle(record, decided, "durable", { external: true });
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
    payload: { value?: AnswerValue; answers?: QuestionAnswerItem[] },
  ): Promise<RespondValue> {
    if (this.disposed) throw new BridgeError("interaction/unavailable", "bridge is stopping");
    const record = this.live.get(pendingId) ?? this.retained.get(pendingId);
    if (record === undefined) throw new BridgeError("interaction/unknown-pending");
    if (record.kind !== kind) throw new BridgeError("protocol/args-invalid", "pending kind mismatch");
    if (record.closedReason === "revoked") throw new BridgeError("interaction/revoked");
    if (record.settleState === "failed") throw new BridgeError("interaction/unavailable", "the host rejected this answer");
    const checkStillAvailable = () => {
      if (this.disposed) throw new BridgeError("interaction/unavailable", "bridge is stopping");
      if (record.closedReason === "revoked") throw new BridgeError("interaction/revoked");
    };
    const value = JSON.stringify({ kind, value: kind === "approval" ? payload.value : payload.answers });
    const inFlight = this.submitting.get(pendingId);
    if (inFlight !== undefined) {
      if (inFlight.value !== value) throw new BridgeError("interaction/conflict", "a different answer is being submitted");
      const result = await inFlight.promise;
      checkStillAvailable();
      return { ...result, duplicate: true };
    }
    const previousAnswer = record.answer;
    const promise = this.respondOnce(deviceId, bindingId, pendingId, kind, payload);
    this.submitting.set(pendingId, { value, promise });
    try {
      const result = await promise;
      checkStillAvailable();
      return result;
    } catch (error) {
      // A synchronous dependency failure or transport exception did not produce
      // an upstream acknowledgement. Leave the live card retryable. Previously
      // its answer survived the exception and retry returned duplicate success
      // without ever contacting DSH. Durable settlement/revocation wins races.
      if (record !== undefined && this.live.get(pendingId) === record && record.settleState === "submitted") {
        record.answer = previousAnswer;
        record.settleState = "pending";
        this.bumpRevision();
      }
      throw error;
    } finally {
      this.submitting.delete(pendingId);
    }
  }

  private async respondOnce(
    deviceId: string,
    bindingId: string | undefined,
    pendingId: string,
    kind: "approval" | "question",
    payload: { value?: AnswerValue; answers?: QuestionAnswerItem[] },
  ): Promise<RespondValue> {
    const live = this.live.get(pendingId);
    const retained = this.retained.get(pendingId);
    if (live === undefined && retained === undefined) throw new BridgeError("interaction/unknown-pending");
    const record = live ?? (retained as PendingRecord);
    if (record.kind !== kind) throw new BridgeError("protocol/args-invalid", "pending kind mismatch");
    if (record.closedReason === "revoked") throw new BridgeError("interaction/revoked");
    if (record.settleState === "failed") throw new BridgeError("interaction/unavailable", "the host rejected this answer");
    if (record.answer !== undefined) {
      const same = JSON.stringify(record.answer.value) === JSON.stringify(kind === "approval" ? payload.value : payload.answers);
      if (!same) throw new BridgeError("interaction/conflict", "already answered with a different value", record.outcome === undefined ? undefined : { existingOutcome: record.outcome });
      if (record.settleState === "settled") {
        return { submitted: true, settleState: "settled", duplicate: true, ...(record.outcome === undefined ? {} : { outcome: record.outcome }) };
      }
      return { submitted: true, settleState: record.settleState === "queued" ? "queued" : "submitted", duplicate: true };
    }
    if (!record.answerable) throw new BridgeError("interaction/unavailable");
    if (record.kind === "approval") {
      const value = payload.value;
      if (value !== "allowed-once" && value !== "rejected") throw new BridgeError("protocol/args-invalid", "approval value must be allowed-once or rejected");
      record.answer = { value, deviceId, ...(bindingId === undefined ? {} : { bindingId }), at: this.now() };
      record.settleState = "submitted";
      this.bumpRevision();
      if (record.eventId === undefined) throw new BridgeError("interaction/unavailable", "pending has no live event handle");
      const result = await this.deps.owner.respond(record.eventId, { kind: "result", value });
      if (!result.ok) {
        record.settleState = "failed";
        this.close(record, "failed", { external: false });
        throw new BridgeError("internal/upstream-error", "approval answer was not accepted by the host");
      }
      this.scheduleSettleGrace(record, OPEN_QUESTION_SETTLE_GRACE_MS);
      return { submitted: true, settleState: "submitted", duplicate: false };
    }

    const answers = payload.answers;
    if (!Array.isArray(answers)) throw new BridgeError("protocol/args-invalid", "answers must be an array");
    // Re-check the authoritative path right before answering: a timed question
    // may have migrated to continued since the card was rendered.
    if (record.phase !== "continued" && record.waitTimed === true) {
      await this.refreshQuestionPhase(record);
    }
    if (this.disposed || this.live.get(record.pendingId) !== record || !record.answerable) {
      throw new BridgeError("interaction/unavailable", "question is no longer answerable");
    }
    if (record.phase === "continued" || record.answerPath === "answer") {
      if (record.callId === undefined) throw new BridgeError("interaction/answer-path-mismatch", "continued question has no callId");
      const agent = await this.deps.sessions.resolveAgent(record.sessionId);
      let accepted = false;
      try {
        accepted = this.deps.userQuestions.answer(agent, record.callId, { answers });
      } catch (error) {
        const code = (error as { code?: unknown })?.code;
        if (code === "REPLY_QUEUED") throw new BridgeError("interaction/conflict", "answer already queued");
        throw new BridgeError("interaction/unavailable", error instanceof Error ? error.message : String(error));
      }
      if (!accepted) throw new BridgeError("interaction/unavailable", "question is no longer continued");
      record.answer = { value: answers, deviceId, ...(bindingId === undefined ? {} : { bindingId }), at: this.now() };
      record.settleState = "queued";
      this.bumpRevision();
      this.scheduleSettleGrace(record, CONTINUED_QUESTION_SETTLE_GRACE_MS);
      return { submitted: true, settleState: "queued", duplicate: false };
    }
    if (record.eventId === undefined) throw new BridgeError("interaction/unavailable");
    record.answer = { value: answers, deviceId, ...(bindingId === undefined ? {} : { bindingId }), at: this.now() };
    record.settleState = "submitted";
    this.bumpRevision();
    const result = await this.deps.owner.respond(record.eventId, { kind: "result", value: { answers } });
    if (!result.ok) {
      record.settleState = "failed";
      this.close(record, "failed", { external: false });
      throw new BridgeError("internal/upstream-error", "question answer was not accepted by the host");
    }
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
  private migrateToContinued(record: PendingRecord, callId?: string): void {
    if (record.kind !== "question" || record.phase === "continued") return;
    record.phase = "continued";
    record.answerPath = "answer";
    if (callId !== undefined) record.callId = callId;
    this.bumpRevision();
    this.broadcastRecord(record);
    this.deps.log("info", "question " + record.pendingId + " migrated open -> continued (callId " + (record.callId ?? "?") + ")");
  }

  private settleQuestion(record: PendingRecord, answers: QuestionAnswerItem[], source: "durable" | "bridge"): void {
    record.answerable = false;
    record.settleState = "settled";
    record.outcome = { answers };
    record.outcomeSource = source;
    record.settledAt = this.now();
    this.close(record, "settled", { external: false });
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

  private projectionSubset(value: unknown): { active: unknown[]; settled: unknown[] } | undefined {
    if (value === null || typeof value !== "object") return undefined;
    const baseline = value as { kind?: unknown; values?: unknown };
    const values = (baseline.kind === "sequenced" ? baseline.values : baseline.kind === "migration-required" ? baseline.values : undefined) as { userQuestions?: unknown } | undefined;
    const questions = values?.userQuestions as { active?: unknown; settled?: unknown } | undefined;
    if (questions === undefined || !Array.isArray(questions.active) || !Array.isArray(questions.settled)) return undefined;
    return { active: questions.active as unknown[], settled: questions.settled as unknown[] };
  }

  private applyProjection(sessionId: string, value: unknown): void {
    const subset = this.projectionSubset(value);
    if (subset === undefined) return;
    const settledById = new Map<string, QuestionAnswerItem[]>();
    for (const entry of subset.settled) {
      if (entry === null || typeof entry !== "object") continue;
      const item = entry as { callId?: unknown; answers?: unknown };
      if (typeof item.callId !== "string") continue;
      const answers = parseAnswers({ answers: item.answers });
      if (answers !== undefined) settledById.set(item.callId, answers);
    }
    const activeById = new Map<string, { state?: unknown }>();
    for (const entry of subset.active) {
      if (entry === null || typeof entry !== "object") continue;
      const item = entry as { callId?: unknown; state?: unknown };
      if (typeof item.callId === "string") activeById.set(item.callId, { state: item.state });
    }
    for (const record of [...this.live.values()]) {
      if (record.kind !== "question" || record.sessionId !== sessionId) continue;
      if (record.callId === undefined) continue;
      const settledAnswers = settledById.get(record.callId);
      if (settledAnswers !== undefined) {
        this.settleQuestion(record, settledAnswers, "durable");
        continue;
      }
      const active = activeById.get(record.callId);
      if (active !== undefined && active.state === "continued" && record.phase === "open") {
        this.migrateToContinued(record);
        continue;
      }
      if (active === undefined && (record.answer !== undefined || record.cancelSeen === true) && this.now() - record.createdAt > 8_000) {
        this.closeAfterEvidenceCheck(record, "closed-unconfirmed", { external: record.cancelSeen === true }).catch(() => undefined);
      }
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
        answerable: record.answerable,
        ...workspacePart,
      };
    }
    return {
      kind: "question",
      pendingId: record.pendingId,
      sessionId: record.sessionId,
      agentId: record.agentId,
      callId: record.callId ?? "",
      phase: record.phase ?? "open",
      answerPath: record.answerPath ?? "waterfall",
      questions: record.questions ?? [],
      createdAt: record.createdAt,
      ...(record.expiresAt === undefined ? {} : { expiresAt: record.expiresAt }),
      answerable: record.answerable,
      ...workspacePart,
    };
  }

  /** Owning Workspace for a pending's session; undefined = Ungrouped / no workspace support. */
  private workspaceIdOf(record: PendingRecord): string | undefined {
    return this.deps.workspaceIdForSession?.(record.sessionId);
  }

  list(): { revision: number; items: PendingItem[] } {
    return { revision: this.revision, items: [...this.live.values()].map((record) => this.listItem(record)) };
  }

  sendSnapshotTo(connection: MobileSink): void {
    for (const record of this.live.values()) {
      const frame = this.frameFor(record);
      if (frame !== undefined) this.deps.sendTo(connection, frame);
    }
  }

  /** Durable session-event evidence for approvals and questions. */
  onSessionEvent(sessionId: string, event: RawSessionEvent): void {
    if (event.type === "approval/asked") {
      const data = event.data as { id?: unknown; toolName?: unknown; callId?: unknown } | undefined;
      if (data === undefined || typeof data.id !== "string") return;
      this.asked.set(data.id, {
        id: data.id,
        sessionId,
        toolName: typeof data.toolName === "string" ? data.toolName : undefined,
        callId: typeof data.callId === "string" ? data.callId : undefined,
        at: this.now(),
      });
      if (this.asked.size > 500) {
        const first = this.asked.keys().next().value;
        if (first !== undefined) this.asked.delete(first);
      }
      return;
    }
    if (event.type === "approval/decided") {
      const data = event.data as { id?: unknown; outcome?: unknown } | undefined;
      if (data === undefined || typeof data.id !== "string") return;
      const asked = this.asked.get(data.id);
      if (asked === undefined) return;
      const record = [...this.live.values()].find(
        (candidate) =>
          candidate.kind === "approval" &&
          candidate.sessionId === sessionId &&
          (asked.callId === undefined || candidate.callId === asked.callId) &&
          (asked.toolName === undefined || candidate.toolName === asked.toolName),
      );
      if (record === undefined) return;
      this.asked.delete(data.id);
      this.settle(record, data.outcome, "durable");
      return;
    }
    if (event.type === "tool/call") {
      const data = event.data as { name?: unknown; callId?: unknown; arguments?: unknown } | undefined;
      if (data === undefined || typeof data.callId !== "string") return;
      const recent = this.toolCalls.get(sessionId) ?? [];
      recent.push({ callId: data.callId, name: typeof data.name === "string" ? data.name : undefined, arguments: data.arguments, at: this.now() });
      if (recent.length > 50) recent.shift();
      this.toolCalls.set(sessionId, recent);
      if (data.name !== "ask_user_question") return;
      const calls = this.askCalls.get(sessionId) ?? [];
      calls.push({ callId: data.callId, at: this.now(), used: false });
      if (calls.length > 50) calls.shift();
      this.askCalls.set(sessionId, calls);
      return;
    }
    if (event.type === "tool/result") {
      const data = event.data as { message?: { toolCallId?: unknown; content?: unknown; isError?: unknown }; error?: { code?: unknown } } | undefined;
      const toolCallId = data?.message?.toolCallId;
      if (data === undefined || data.message === undefined || typeof toolCallId !== "string") return;
      const parsed = parseToolResultJson(data.message.content);
      const candidates = [...this.live.values()].filter(
        (candidate) => candidate.kind === "question" && candidate.sessionId === sessionId && (candidate.callId === undefined || candidate.callId === toolCallId || candidate.waitTimed !== true),
      );
      if (candidates.length === 0) return;
      if (parsed !== undefined && parsed.pending === true) {
        for (const candidate of candidates) {
          if (candidate.callId === toolCallId || candidate.waitTimed === true) this.migrateToContinued(candidate, toolCallId);
        }
        return;
      }
      const answers = parsed !== undefined ? parseAnswers(parsed) : undefined;
      if (answers !== undefined) {
        const target = candidates.find((candidate) => candidate.callId === toolCallId) ?? candidates.find((candidate) => candidate.answer !== undefined || candidate.cancelSeen === true) ?? candidates[0];
        if (target !== undefined) this.settleQuestion(target, answers, "durable");
        return;
      }
      if (data.error !== undefined || data.message.isError === true) {
        for (const candidate of candidates) {
          if (candidate.callId === toolCallId) this.close(candidate, "closed-unconfirmed", { external: true });
        }
      }
      return;
    }
    if (event.type === "user/message") {
      const data = event.data as { source?: { kind?: unknown; callId?: unknown }; content?: unknown } | undefined;
      if (data?.source?.kind !== "user-question-reply" || typeof data.source.callId !== "string") return;
      const record = [...this.live.values()].find(
        (candidate) => candidate.kind === "question" && candidate.sessionId === sessionId && candidate.callId === data.source?.callId,
      );
      if (record === undefined) return;
      const parsed = parseToolResultJson(data.content);
      const answers = parsed !== undefined ? parseAnswers(parsed) : undefined;
      this.settleQuestion(record, answers ?? [], "durable");
    }
  }

  private frameFor(record: PendingRecord): OutboundFrame | undefined {
    const workspaceId = this.workspaceIdOf(record);
    const workspacePart = workspaceId === undefined ? {} : { workspaceId };
    if (record.kind === "approval") {
      return makeApprovalFrame({
        pendingId: record.pendingId,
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
        answerable: record.answerable,
        ...workspacePart,
      });
    }
    return makeQuestionFrame({
      pendingId: record.pendingId,
      sessionId: record.sessionId,
      agentId: record.agentId,
      callId: record.callId ?? "",
      phase: record.phase ?? "open",
      answerPath: record.answerPath ?? "waterfall",
      questions: record.questions ?? [],
      createdAt: record.createdAt,
      ...(record.expiresAt === undefined ? {} : { expiresAt: record.expiresAt }),
      answerable: record.answerable,
      ...workspacePart,
    });
  }

  private broadcastRecord(record: PendingRecord): void {
    const frame = this.frameFor(record);
    if (frame !== undefined) this.deps.broadcast(frame);
  }

  private settle(
    record: PendingRecord,
    value: unknown,
    source: "durable" | "bridge",
    options: { external?: boolean } = {},
  ): void {
    if (record.settleTimer !== undefined) {
      clearTimeout(record.settleTimer);
      record.settleTimer = undefined;
    }
    if (record.cancelTimer !== undefined) {
      clearTimeout(record.cancelTimer);
      record.cancelTimer = undefined;
    }
    record.settleState = "settled";
    record.outcome = value;
    record.outcomeSource = source;
    record.settledAt = this.now();
    record.answerable = false;
    this.close(record, "settled", { external: options.external === true });
  }

  /** Revoke pendings answered by a binding, and notify that binding's sockets about the rest. */
  onBindingRevoked(bindingId: string, connections: MobileSink[]): void {
    this.revokeScoped(
      (record) => record.answer?.bindingId === bindingId,
      (record) => {
        for (const connection of connections) {
          this.deps.sendTo(connection, makeInteractionClosed({ pendingId: record.pendingId, kind: record.kind, reason: "revoked", at: this.now() }));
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
          this.deps.sendTo(connection, makeInteractionClosed({ pendingId: record.pendingId, kind: record.kind, reason: "revoked", at: this.now() }));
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
    if (record.settleTimer !== undefined) {
      clearTimeout(record.settleTimer);
      record.settleTimer = undefined;
    }
    if (record.cancelTimer !== undefined) {
      clearTimeout(record.cancelTimer);
      record.cancelTimer = undefined;
    }
    if (this.live.has(record.pendingId)) this.live.delete(record.pendingId);
    if (record.eventId !== undefined) this.byEventId.delete(record.eventId);
    record.answerable = false;
    record.closedReason = reason;
    record.external = options.external === true;
    this.retained.set(record.pendingId, record);
    this.bumpRevision();
    const frame = makeInteractionClosed({
      pendingId: record.pendingId,
      kind: record.kind,
      reason,
      ...(record.outcome === undefined ? {} : { outcome: { value: record.outcome } }),
      ...(record.outcomeSource === undefined ? {} : { outcomeSource: record.outcomeSource }),
      ...(record.answer === undefined ? {} : { byDeviceId: record.answer.deviceId }),
      ...(options.external === true ? { external: true } : {}),
      at: this.now(),
    });
    this.deps.broadcast(frame);
    this.scheduleRetentionCleanup();
  }

  private scheduleRetentionCleanup(): void {
    const retention = this.deps.retentionMs ?? 3_600_000;
    setTimeout(() => {
      const cutoff = this.now() - retention;
      for (const [pendingId, record] of this.retained) {
        if (record.createdAt < cutoff) this.retained.delete(pendingId);
      }
    }, Math.min(retention, 60_000)).unref?.();
  }

  /** Stop timers before Cordis releases the session services. */
  dispose(): void {
    this.disposed = true;
    if (this.evidenceTimer !== undefined) clearInterval(this.evidenceTimer);
    if (this.redeliveryTimer !== undefined) clearTimeout(this.redeliveryTimer);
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
