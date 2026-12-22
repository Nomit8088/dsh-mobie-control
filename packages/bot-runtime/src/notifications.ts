import { randomBytes } from "node:crypto";
import {
  BOT_PUSH_EVENT_LIFETIME_MS,
  b64urlEncode,
  makeBotPushEventId,
  isBotTaskPushKind,
  parseBotPushEventRequest,
  type BotTaskPushKind,
  type BotTaskPushCapabilitiesRequest,
  type BotTaskPushCapabilitiesResponse,
  type BotPushEventRequest,
  type BotPushEventResponse,
  type BotPushKind,
  type BotPushPublishRequest,
  type BotPushRevokeRequest,
} from "@dsh-mobile/protocol";
import { nodeSha256Hex, type BotAdmissionController } from "./admission.ts";

export interface BotNotificationPublisherOptions {
  readonly nodeId: string;
  readonly admission: BotAdmissionController;
  readonly taskPushCapabilities?: (
    request: BotTaskPushCapabilitiesRequest, signal?: AbortSignal,
  ) => Promise<BotTaskPushCapabilitiesResponse>;
  readonly publishEvent: (
    request: BotPushEventRequest,
    signal?: AbortSignal,
  ) => Promise<BotPushEventResponse>;
  readonly now?: () => number;
  readonly maxQueueSize?: number;
  readonly maxRetries?: number;
  readonly retryDelayMs?: number;
  readonly onError?: (error: unknown, request: BotPushEventRequest) => void;
}

interface QueuedNotification {
  request: BotPushEventRequest;
  readonly botId: string;
  readonly accountId: string;
  attempts: number;
}

function makeRequestId(): string {
  return `req_${b64urlEncode(randomBytes(16))}`;
}

/**
 * Desensitized Bot notification publisher (`bot/turn-ended`, `bot/confirm-request`,
 * `bot/schedule-fired`, and confirmation-card revocation).
 *
 * Strictly enforces the zero-content-leakage invariant:
 * - Only forwards opaque coordinates (`nodeId`, `botId`, `accountId`, `threadId`,
 *   optional `confirmId`, `kind`, `policyRevision`, timestamps).
 * - Never includes message content, system prompts, tool arguments, webpage text,
 *   or local paths.
 * - Re-checks `BotAdmissionController.checkScheduleAccess` for `bot/schedule-fired`
 *   and `checkAccountBotAccess` for `bot/turn-ended` / `bot/confirm-request` before
 *   publishing and before every retry so revoked/expired accounts stop immediately.
 */
export class BotNotificationPublisher {
  readonly #nodeId: string;
  readonly #admission: BotAdmissionController;
  readonly #taskPushCapabilities: BotNotificationPublisherOptions["taskPushCapabilities"];
  readonly #publishEvent: BotNotificationPublisherOptions["publishEvent"];
  readonly #now: () => number;
  readonly #maxQueueSize: number;
  readonly #maxRetries: number;
  readonly #retryDelayMs: number;
  readonly #onError?: (error: unknown, request: BotPushEventRequest) => void;

  readonly #queue: QueuedNotification[] = [];
  readonly #waiters: Array<() => void> = [];
  #abortController = new AbortController();
  #draining = false;
  #stopped = false;

  constructor(options: BotNotificationPublisherOptions) {
    this.#nodeId = options.nodeId;
    this.#admission = options.admission;
    this.#taskPushCapabilities = options.taskPushCapabilities;
    this.#publishEvent = options.publishEvent;
    this.#now = options.now ?? (() => Date.now());
    this.#maxQueueSize = options.maxQueueSize ?? 256;
    this.#maxRetries = options.maxRetries ?? 5;
    this.#retryDelayMs = options.retryDelayMs ?? 500;
    this.#onError = options.onError;
  }

  private enqueue(item: QueuedNotification): boolean {
    if (this.#stopped) return false;
    if (this.#queue.length >= this.#maxQueueSize) {
      this.#queue.shift();
    }
    this.#queue.push(item);
    void this.drain();
    return true;
  }

  private checkPublishAccess(kind: BotPushKind, botId: string, accountId: string) {
    return kind === "bot/schedule-fired"
      ? this.#admission.checkScheduleAccess(botId, accountId)
      : this.#admission.checkAccountBotAccess(botId, accountId);
  }

  private buildPublish(input: {
    readonly botId: string;
    readonly accountId: string;
    readonly threadId: string;
    readonly kind: BotPushKind;
    readonly stableKey: string;
    readonly confirmId: string | null;
    readonly occurredAt?: number;
    readonly expiresAt?: number;
    readonly online?: boolean;
  }): BotPushPublishRequest | null {
    if (this.#stopped) return null;
    const access = this.checkPublishAccess(input.kind, input.botId, input.accountId);
    if (!access.allowed) return null;

    const occurredAt = input.occurredAt ?? this.#now();
    const maxExpiresAt = occurredAt + BOT_PUSH_EVENT_LIFETIME_MS;
    const rawExpiresAt = input.expiresAt ?? maxExpiresAt;
    const expiresAt = Math.min(Math.max(occurredAt + 1_000, rawExpiresAt), maxExpiresAt);
    const eventId = makeBotPushEventId(
      this.#nodeId,
      input.botId,
      input.kind,
      input.threadId,
      input.stableKey,
      nodeSha256Hex,
    );

    return {
      schemaVersion: 1,
      action: "publish",
      requestId: makeRequestId(),
      eventId,
      botId: input.botId,
      accountId: input.accountId,
      threadId: input.threadId,
      kind: input.kind,
      ...(input.confirmId ? { confirmId: input.confirmId } : {}),
      policyRevision: access.policy.policyRevision,
      occurredAt,
      expiresAt,
      ...(input.online !== undefined ? { online: input.online } : {}),
    };
  }

  /** The durable outbox owns retries. Do not rebase an old task onto a new policy. */
  async publishTaskOnce(input: {
    readonly botId: string;
    readonly accountId: string;
    readonly threadId: string;
    readonly kind: BotTaskPushKind;
    readonly eventId: string;
    readonly occurredAt: number;
    readonly expiresAt: number;
    readonly policyRevision: number;
    readonly reauthorize?: () => boolean;
  }, signal?: AbortSignal): Promise<"recorded" | "revoked" | "unsupported" | "denied"> {
    if (!this.#taskPushCapabilities || !isBotTaskPushKind(input.kind)) return "unsupported";
    const { botId, accountId, policyRevision, eventId, threadId, kind, occurredAt, expiresAt } = input;
    const request = parseBotPushEventRequest({
      schemaVersion: 1, action: "publish", requestId: makeRequestId(),
      botId, accountId, policyRevision, eventId, threadId, kind, occurredAt, expiresAt,
    });
    const live = () => {
      if (this.#stopped || expiresAt <= this.#now()) return false;
      const access = this.#admission.checkAccountBotAccess(botId, accountId);
      return access.allowed && access.policy.policyRevision === policyRevision && (input.reauthorize?.() ?? true);
    };
    if (!request || !live()) return "denied";
    const abort = signal ? AbortSignal.any([signal, this.#abortController.signal]) : this.#abortController.signal;
    abort.throwIfAborted();
    const capabilities = await this.#taskPushCapabilities({
      schemaVersion: 1, action: "capabilities", botId, accountId, policyRevision,
    }, abort);
    abort.throwIfAborted();
    if (!capabilities.kinds.includes(kind)) return "unsupported";
    if (!live()) return "denied";
    const result = await this.#publishEvent(request, abort);
    if (result.eventId !== eventId) throw new Error("mismatched bot push event");
    return result.state;
  }

  async revokeTaskOnce(input: { readonly eventId: string; readonly expiresAt: number }, signal?: AbortSignal): Promise<void> {
    // Revocations must still pass after the grant or subscription disappears.
    const abort = signal ? AbortSignal.any([signal, this.#abortController.signal]) : this.#abortController.signal;
    abort.throwIfAborted();
    const result = await this.#publishEvent({
      schemaVersion: 1, action: "revoke", requestId: makeRequestId(), eventId: input.eventId, expiresAt: input.expiresAt,
    }, abort);
    if (result.eventId !== input.eventId || result.state !== "revoked") throw new Error("invalid bot push revocation");
  }

  notifyTurnEnded(input: {
    readonly botId: string;
    readonly accountId: string;
    readonly threadId: string;
    readonly turnId: string;
    readonly at?: number;
    readonly online?: boolean;
  }): boolean {
    const request = this.buildPublish({
      botId: input.botId,
      accountId: input.accountId,
      threadId: input.threadId,
      kind: "bot/turn-ended",
      stableKey: `${input.botId}:${input.accountId}:${input.turnId}`,
      confirmId: null,
      occurredAt: input.at,
      online: input.online,
    });
    if (!request) return false;
    return this.enqueue({
      request,
      botId: input.botId,
      accountId: input.accountId,
      attempts: 0,
    });
  }

  notifyConfirmRequest(input: {
    readonly botId: string;
    readonly accountId: string;
    readonly threadId: string;
    readonly turnId: string;
    readonly confirmId: string;
    readonly expiresAt: number;
    readonly at?: number;
    readonly online?: boolean;
  }): boolean {
    const request = this.buildPublish({
      botId: input.botId,
      accountId: input.accountId,
      threadId: input.threadId,
      kind: "bot/confirm-request",
      stableKey: `${input.botId}:${input.accountId}:${input.confirmId}`,
      confirmId: input.confirmId,
      occurredAt: input.at,
      expiresAt: input.expiresAt,
      online: input.online,
    });
    if (!request) return false;
    return this.enqueue({
      request,
      botId: input.botId,
      accountId: input.accountId,
      attempts: 0,
    });
  }

  notifyScheduleFired(input: {
    readonly botId: string;
    readonly accountId: string;
    readonly threadId: string;
    readonly scheduleId: string;
    readonly runId?: string;
    readonly at?: number;
  }): boolean {
    const at = input.at ?? this.#now();
    const request = this.buildPublish({
      botId: input.botId,
      accountId: input.accountId,
      threadId: input.threadId,
      kind: "bot/schedule-fired",
      stableKey: `${input.botId}:${input.accountId}:${input.scheduleId}:${input.runId ?? at}`,
      confirmId: null,
      occurredAt: at,
    });
    if (!request) return false;
    return this.enqueue({
      request,
      botId: input.botId,
      accountId: input.accountId,
      attempts: 0,
    });
  }

  revokeConfirmNotification(input: {
    readonly botId: string;
    readonly accountId: string;
    readonly threadId: string;
    readonly confirmId: string;
    readonly at?: number;
  }): boolean {
    if (this.#stopped) return false;
    const occurredAt = input.at ?? this.#now();
    const eventId = makeBotPushEventId(
      this.#nodeId,
      input.botId,
      "bot/confirm-request",
      input.threadId,
      `${input.botId}:${input.accountId}:${input.confirmId}`,
      nodeSha256Hex,
    );
    const request: BotPushRevokeRequest = {
      schemaVersion: 1,
      action: "revoke",
      requestId: makeRequestId(),
      eventId,
      expiresAt: occurredAt + BOT_PUSH_EVENT_LIFETIME_MS,
    };
    return this.enqueue({
      request,
      botId: input.botId,
      accountId: input.accountId,
      attempts: 0,
    });
  }

  private notifyWaiters(): void {
    if (this.#draining || this.#queue.length > 0) return;
    while (this.#waiters.length > 0) {
      this.#waiters.shift()?.();
    }
  }

  flush(): Promise<void> {
    if (!this.#draining && this.#queue.length === 0) {
      return Promise.resolve();
    }
    return new Promise(resolve => {
      this.#waiters.push(resolve);
    });
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#queue.length = 0;
    this.#abortController.abort();
    await this.flush();
  }

  private async sleep(ms: number): Promise<void> {
    if (this.#stopped || ms <= 0) return;
    await new Promise<void>(resolve => {
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this.#abortController.signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      timer.unref?.();
      this.#abortController.signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  private async drain(): Promise<void> {
    if (this.#draining) return;
    this.#draining = true;
    try {
      while (!this.#stopped && this.#queue.length > 0) {
        const item = this.#queue.shift()!;
        // Live revocation fence before sending (for publish requests)
        if (item.request.action === "publish") {
          const access = this.checkPublishAccess(item.request.kind, item.botId, item.accountId);
          if (!access.allowed) continue;
          // Refresh policyRevision if a newer snapshot was applied while queued or retrying
          // so retries after a concurrent policy update do not loop on stale revision/conflict.
          if (item.request.policyRevision !== access.policy.policyRevision) {
            item.request = {
              ...item.request,
              requestId: makeRequestId(),
              policyRevision: access.policy.policyRevision,
            };
          }
        }
        try {
          await this.#publishEvent(item.request, this.#abortController.signal);
        } catch (error) {
          if (this.#stopped || this.#abortController.signal.aborted) break;
          item.attempts += 1;
          this.#onError?.(error, item.request);
          if (item.attempts < this.#maxRetries) {
            await this.sleep(this.#retryDelayMs * item.attempts);
            if (!this.#stopped) {
              this.#queue.unshift(item);
            }
          }
        }
      }
    } finally {
      this.#draining = false;
      this.notifyWaiters();
    }
  }
}
