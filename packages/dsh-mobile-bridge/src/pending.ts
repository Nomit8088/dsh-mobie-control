/**
 * Pending interaction registry: approvals and questions forwarded from the
 * loopback owner client, broadcast to every online operator device, settled
 * through the first successful answer, with honest submitted / settled /
 * closed-unconfirmed states (docs/protocol.md §7).
 */
import { BridgeError } from "../../mobile-protocol/src/errors.ts";
import {
  makeApprovalFrame,
  makeInteractionClosed,
  makeQuestionFrame,
  type InteractionClosedFrame,
  type OutboundFrame,
  type QuestionItem,
  type QuestionPhase,
  type RawSessionEvent,
} from "../../mobile-protocol/src/frames.ts";
import type { AnswerValue, PendingItem, QuestionAnswerItem, RespondValue } from "../../mobile-protocol/src/methods.ts";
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
  phase?: QuestionPhase;
  answerPath?: "waterfall" | "answer";
  questions?: QuestionItem[];
  waitTimed?: boolean;
  createdAt: number;
  expiresAt?: number;
  answerable: boolean;
  settleState: PendingSettleState;
  answer?: { value: unknown; deviceId: string; at: number };
  outcome?: unknown;
  outcomeSource?: "durable" | "bridge";
  closedReason?: InteractionClosedFrame["reason"];
  external?: boolean;
  lastGeneration?: number;
  cancelSeen?: boolean;
  cancelTimer?: NodeJS.Timeout;
}

export interface PendingManagerDeps {
  owner: OwnerEventClient;
  userQuestions: { answer(agent: unknown, callId: string, answer: unknown): boolean };
  sessions: SessionService;
  broadcast(frame: OutboundFrame): void;
  sendTo(connection: MobileSink, frame: OutboundFrame): void;
  log(level: "info" | "warn" | "error", message: string): void;
  now?: () => number;
  retentionMs?: number;
}

interface DurableApprovalAsked {
  eventId: string;
  sessionId: string;
  toolName?: string;
  callId?: string;
  at: number;
}

/**
 * One mobile pending identity per occurrence. eventId is the Gateway pending id
 * (stable while the Gateway keeps the pending alive); clientId changes with
 * each owner event-stream generation.
 */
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
  private redeliveryTimer: NodeJS.Timeout | undefined;
  private readonly awaitingRedelivery = new Set<string>();

  constructor(deps: PendingManagerDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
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
    // Gateway re-delivers every live pending immediately after ready. Anything
    // not re-delivered means the DSH process (Gateway Map) restarted.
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
    // Re-broadcast known pending so reconnected phones resynchronise.
    for (const record of this.live.values()) this.broadcastRecord(record);
  }

  onOwnerDisconnect(reason: string): void {
    this.deps.log("warn", "owner event client disconnected: " + reason);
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
    const request = frame.request;
    if (isApproval) {
      const record: PendingRecord = {
        pendingId: this.nextPendingId(),
        kind: "approval",
        eventId: frame.eventId,
        clientId: undefined,
        sessionId,
        agentId: frame.agentId,
        toolName: typeof request.toolName === "string" ? request.toolName : undefined,
        callId: typeof request.callId === "string" ? request.callId : undefined,
        reason: typeof request.reason === "string" ? request.reason : undefined,
        displayReason: typeof request.displayReason === "string" ? request.displayReason : undefined,
        createdAt: this.now(),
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
    const callId = typeof wait?.callId === "string" ? wait.callId : typeof request.callId === "string" ? request.callId : undefined;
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
    // The cancel frame carries no outcome. Give durable evidence (approval/asked +
    // approval/decided in the session log) a short grace window before closing as
    // unconfirmed, so a desktop answer can still surface a real outcome.
    if (record.cancelTimer !== undefined) return;
    record.cancelTimer = setTimeout(() => {
      record.cancelTimer = undefined;
      const live = this.live.get(record.pendingId);
      if (live === undefined) return;
      this.close(record, "closed-unconfirmed", { external: true });
    }, 3000);
    record.cancelTimer.unref?.();
  }

  /** Route one approval/question answer coming from a phone. */
  async respond(deviceId: string, pendingId: string, kind: "approval" | "question", payload: { value?: AnswerValue; answers?: QuestionAnswerItem[] }): Promise<RespondValue> {
    const live = this.live.get(pendingId);
    const retained = this.retained.get(pendingId);
    if (live === undefined && retained === undefined) throw new BridgeError("interaction/unknown-pending");
    const record = live ?? (retained as PendingRecord);
    if (record.kind !== kind) throw new BridgeError("protocol/args-invalid", "pending kind mismatch");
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
      record.answer = { value, deviceId, at: this.now() };
      record.settleState = "submitted";
      this.bumpRevision();
      if (record.eventId === undefined) throw new BridgeError("interaction/unavailable", "pending has no live event handle");
      const owner = this.deps.owner;
      const result = await owner.respond(record.eventId, { kind: "result", value });
      if (!result.ok) {
        record.settleState = "failed";
        this.close(record, "failed", { external: false });
        throw new BridgeError("internal/upstream-error", "approval answer was not accepted by the host");
      }
      return { submitted: true, settleState: "submitted", duplicate: false };
    }

    const answers = payload.answers;
    if (!Array.isArray(answers)) throw new BridgeError("protocol/args-invalid", "answers must be an array");
    if (record.answerPath === "answer" || record.phase === "continued") {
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
      record.answer = { value: answers, deviceId, at: this.now() };
      record.settleState = "queued";
      this.bumpRevision();
      return { submitted: true, settleState: "queued", duplicate: false };
    }
    if (record.eventId === undefined) throw new BridgeError("interaction/unavailable");
    record.answer = { value: answers, deviceId, at: this.now() };
    record.settleState = "submitted";
    this.bumpRevision();
    const result = await this.deps.owner.respond(record.eventId, { kind: "result", value: { answers } });
    if (!result.ok) {
      record.settleState = "failed";
      this.close(record, "failed", { external: false });
      throw new BridgeError("internal/upstream-error", "question answer was not accepted by the host");
    }
    return { submitted: true, settleState: "submitted", duplicate: false };
  }

  /** Convert a live record to the pending/list item shape. */
  listItem(record: PendingRecord): PendingItem {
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
        createdAt: record.createdAt,
        ...(record.expiresAt === undefined ? {} : { expiresAt: record.expiresAt }),
        answerable: record.answerable,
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
    };
  }

  list(): { revision: number; items: PendingItem[] } {
    return { revision: this.revision, items: [...this.live.values()].map((record) => this.listItem(record)) };
  }

  /** Send the current pending set to one freshly authenticated phone connection. */
  sendSnapshotTo(connection: MobileSink): void {
    for (const record of this.live.values()) {
      const frame = this.frameFor(record);
      if (frame !== undefined) this.deps.sendTo(connection, frame);
    }
  }

  /** Durable evidence hook: every durable session event forwarded to a phone. */
  onSessionEvent(sessionId: string, event: RawSessionEvent): void {
    if (event.type === "approval/asked") {
      const data = event.data as { id?: unknown; toolName?: unknown; callId?: unknown } | undefined;
      if (data === undefined || typeof data.id !== "string") return;
      this.asked.set(data.id, {
        eventId: data.id,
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
    if (event.type !== "approval/decided") return;
    const data = event.data as { id?: unknown; outcome?: unknown } | undefined;
    if (data === undefined || typeof data.id !== "string" || typeof data.outcome !== "string") return;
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
  }

  private frameFor(record: PendingRecord): OutboundFrame | undefined {
    if (record.kind === "approval") {
      return makeApprovalFrame({
        pendingId: record.pendingId,
        sessionId: record.sessionId,
        agentId: record.agentId,
        toolName: record.toolName ?? "unknown",
        ...(record.callId === undefined ? {} : { callId: record.callId }),
        ...(record.reason === undefined ? {} : { reason: record.reason }),
        ...(record.displayReason === undefined ? {} : { displayReason: record.displayReason }),
        createdAt: record.createdAt,
        ...(record.expiresAt === undefined ? {} : { expiresAt: record.expiresAt }),
        answerable: record.answerable,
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
    });
  }

  private broadcastRecord(record: PendingRecord): void {
    const frame = this.frameFor(record);
    if (frame !== undefined) this.deps.broadcast(frame);
  }

  private settle(record: PendingRecord, value: unknown, source: "durable" | "bridge"): void {
    if (record.cancelTimer !== undefined) {
      clearTimeout(record.cancelTimer);
      record.cancelTimer = undefined;
    }
    record.settleState = "settled";
    record.outcome = value;
    record.outcomeSource = source;
    record.answerable = false;
    this.close(record, "settled", { external: false });
  }

  private close(record: PendingRecord, reason: InteractionClosedFrame["reason"], options: { external?: boolean }): void {
    if (record.cancelTimer !== undefined) {
      clearTimeout(record.cancelTimer);
      record.cancelTimer = undefined;
    }
    if (this.live.has(record.pendingId)) {
      this.live.delete(record.pendingId);
    }
    this.byEventId.delete(record.eventId ?? "");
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

  /** Close interactions answered by a revoked device (P1 revocation, docs/protocol.md §8.6). */
  onRevoked(deviceId: string): void {
    for (const record of [...this.live.values()]) {
      if (record.answer?.deviceId === deviceId) this.close(record, "revoked", { external: false });
    }
  }

  /** Diagnostics for the admin endpoint. */
  debugState(): Record<string, unknown> {
    return {
      revision: this.revision,
      live: [...this.live.values()].map((record) => ({ pendingId: record.pendingId, kind: record.kind, settleState: record.settleState, sessionId: record.sessionId })),
      retained: this.retained.size,
      ownerGeneration: this.ownerGeneration,
    };
  }
}
