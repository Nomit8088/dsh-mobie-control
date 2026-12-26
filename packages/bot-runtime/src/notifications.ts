import { randomBytes } from "node:crypto";
import {
  BOT_GROUP_PUSH_MAX_ACCOUNTS,
  BOT_PUSH_EVENT_LIFETIME_MS,
  b64urlEncode,
  isAccountId,
  makeBotGroupPushEventId,
  makeBotPushEventId,
  isBotTaskPushKind,
  parseBotPushEventRequest,
  type BotGroupPushEventRequest,
  type BotGroupPushEventResponse,
  type BotGroupPushKind,
  type BotGroupPushPublishRequest,
  type BotGroupPushRevokeRequest,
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
  readonly publishGroupEvent?: (
    request: BotGroupPushEventRequest,
    signal?: AbortSignal,
  ) => Promise<BotGroupPushEventResponse | null>;
  readonly now?: () => number;
  readonly maxQueueSize?: number;
  readonly maxRetries?: number;
  readonly retryDelayMs?: number;
  readonly onError?: (error: unknown, request: BotPushEventRequest | BotGroupPushEventRequest) => void;
}

type QueuedNotification =
  | {
      readonly channel: "bot";
      request: BotPushEventRequest;
      readonly botId: string;
      readonly accountId: string;
      attempts: number;
    }
  | {
      readonly channel: "group";
      request: BotGroupPushEventRequest;
      readonly groupId: string;
      readonly groupKind: "personal" | "shared";
      readonly ownerAccountId?: string;
      attempts: number;
    };

function isUnsupportedHttpStatus(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const status = (error as { status?: unknown }).status;
  return status === 404 || status === 405 || status === 501;
}

function normalizeBoundedAccountIds(ids: readonly string[] | undefined): string[] | undefined {
  if (!ids || ids.length === 0) return undefined;
  const unique: string[] = [];
  for (const id of ids) {
    if (isAccountId(id) && !unique.includes(id)) {
      unique.push(id);
      if (unique.length >= BOT_GROUP_PUSH_MAX_ACCOUNTS) break;
    }
  }
  return unique.length > 0 ? unique : undefined;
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
  readonly #publishGroupEvent: BotNotificationPublisherOptions["publishGroupEvent"];
  readonly #now: () => number;
  readonly #maxQueueSize: number;
  readonly #maxRetries: number;
  readonly #retryDelayMs: number;
  readonly #onError?: (error: unknown, request: BotPushEventRequest | BotGroupPushEventRequest) => void;

  readonly #queue: QueuedNotification[] = [];
  readonly #waiters: Array<() => void> = [];
  #abortController = new AbortController();
  #draining = false;
  #stopped = false;
  #groupPushUnsupported = false;

  constructor(options: BotNotificationPublisherOptions) {
    this.#nodeId = options.nodeId;
    this.#admission = options.admission;
    this.#taskPushCapabilities = options.taskPushCapabilities;
    this.#publishEvent = options.publishEvent;
    this.#publishGroupEvent = options.publishGroupEvent;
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

  /** Only acknowledge the SQLite outbox after the Gateway acknowledged this exact event. */
  async publishPrivateApprovalOnce(input: {
    readonly botId: string; readonly accountId: string; readonly threadId: string;
    readonly confirmId: string; readonly occurredAt: number; readonly expiresAt: number;
  }, signal: AbortSignal): Promise<void> {
    const request = this.buildPublish({
      ...input, kind: "bot/confirm-request", stableKey: `${input.botId}:${input.accountId}:${input.confirmId}`,
    });
    const message = request && parseBotPushEventRequest({ ...request, privateApproval: true,
      expiresAt: Math.min(request.expiresAt, input.expiresAt) });
    if (!message || message.action !== "publish" || message.expiresAt <= this.#now()) throw new Error("private approval unavailable");
    const abort = AbortSignal.any([signal, this.#abortController.signal]);
    abort.throwIfAborted();
    const response = await this.#publishEvent(message, abort);
    if (response.eventId !== message.eventId || (response.state !== "recorded" && response.state !== "revoked")) {
      throw new Error("invalid private approval acknowledgement");
    }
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
      channel: "bot",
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
      channel: "bot",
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
      channel: "bot",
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
      channel: "bot",
      request,
      botId: input.botId,
      accountId: input.accountId,
      attempts: 0,
    });
  }

  private buildGroupPublish(input: {
    readonly groupId: string;
    readonly groupKind: "personal" | "shared";
    readonly kind: BotGroupPushKind;
    readonly stableKey: string;
    readonly ownerAccountId?: string;
    readonly senderAccountId?: string;
    readonly mentionedAccountIds?: readonly string[];
    readonly confirmId?: string;
    readonly onlineAccountIds?: readonly string[];
    readonly occurredAt?: number;
    readonly expiresAt?: number;
  }): BotGroupPushPublishRequest | null {
    if (this.#stopped || !this.#publishGroupEvent || this.#groupPushUnsupported) return null;
    if (input.groupKind === "shared" && input.kind === "bot/group-confirm-request") return null;
    const access = this.#admission.checkGroupPushAccess(input.groupId, input.groupKind, input.ownerAccountId);
    if (!access.allowed) return null;

    const occurredAt = input.occurredAt ?? this.#now();
    const maxExpiresAt = occurredAt + BOT_PUSH_EVENT_LIFETIME_MS;
    const rawExpiresAt = input.expiresAt ?? maxExpiresAt;
    const expiresAt = Math.min(Math.max(occurredAt + 1_000, rawExpiresAt), maxExpiresAt);
    const eventId = makeBotGroupPushEventId(
      this.#nodeId,
      input.groupId,
      input.kind,
      input.stableKey,
      nodeSha256Hex,
    );
    const mentionedAccountIds = normalizeBoundedAccountIds(input.mentionedAccountIds);
    const onlineAccountIds = normalizeBoundedAccountIds(input.onlineAccountIds);
    const resolvedSenderAccountId =
      input.senderAccountId && isAccountId(input.senderAccountId)
        ? input.senderAccountId
        : input.groupKind === "personal" && isAccountId(access.ownerAccountId)
          ? access.ownerAccountId
          : undefined;

    return {
      schemaVersion: 1,
      action: "publish",
      requestId: makeRequestId(),
      eventId,
      groupId: input.groupId,
      groupKind: input.groupKind,
      kind: input.kind,
      ...(resolvedSenderAccountId ? { senderAccountId: resolvedSenderAccountId } : {}),
      ...(mentionedAccountIds ? { mentionedAccountIds } : {}),
      ...(input.kind === "bot/group-confirm-request" && input.confirmId ? { confirmId: input.confirmId } : {}),
      policyRevision: access.policy.policyRevision,
      occurredAt,
      expiresAt,
      ...(onlineAccountIds ? { onlineAccountIds } : {}),
    };
  }

  notifyGroupMessage(input: {
    readonly groupId: string;
    readonly groupKind: "personal" | "shared";
    readonly stableKey: string;
    readonly ownerAccountId?: string;
    readonly senderAccountId?: string;
    readonly mentionedAccountIds?: readonly string[];
    readonly onlineAccountIds?: readonly string[];
    readonly at?: number;
    readonly expiresAt?: number;
  }): boolean {
    const request = this.buildGroupPublish({
      groupId: input.groupId,
      groupKind: input.groupKind,
      kind: "bot/group-message",
      stableKey: input.stableKey,
      ownerAccountId: input.ownerAccountId,
      senderAccountId: input.senderAccountId,
      mentionedAccountIds: input.mentionedAccountIds,
      onlineAccountIds: input.onlineAccountIds,
      occurredAt: input.at,
      expiresAt: input.expiresAt,
    });
    if (!request) return false;
    return this.enqueue({
      channel: "group",
      request,
      groupId: input.groupId,
      groupKind: input.groupKind,
      ...(input.ownerAccountId ? { ownerAccountId: input.ownerAccountId } : {}),
      attempts: 0,
    });
  }

  notifyGroupMention(input: {
    readonly groupId: string;
    readonly groupKind: "personal" | "shared";
    readonly stableKey: string;
    readonly ownerAccountId?: string;
    readonly senderAccountId?: string;
    readonly mentionedAccountIds: readonly string[];
    readonly onlineAccountIds?: readonly string[];
    readonly at?: number;
    readonly expiresAt?: number;
  }): boolean {
    const mentioned = normalizeBoundedAccountIds(input.mentionedAccountIds);
    if (!mentioned?.length) return false;
    const request = this.buildGroupPublish({
      groupId: input.groupId,
      groupKind: input.groupKind,
      kind: "bot/group-mention",
      stableKey: input.stableKey,
      ownerAccountId: input.ownerAccountId,
      senderAccountId: input.senderAccountId,
      mentionedAccountIds: mentioned,
      onlineAccountIds: input.onlineAccountIds,
      occurredAt: input.at,
      expiresAt: input.expiresAt,
    });
    if (!request) return false;
    return this.enqueue({
      channel: "group",
      request,
      groupId: input.groupId,
      groupKind: input.groupKind,
      ...(input.ownerAccountId ? { ownerAccountId: input.ownerAccountId } : {}),
      attempts: 0,
    });
  }

  notifyGroupConfirmRequest(input: {
    readonly groupId: string;
    readonly ownerAccountId?: string;
    readonly confirmId: string;
    readonly expiresAt: number;
    readonly onlineAccountIds?: readonly string[];
    readonly at?: number;
  }): boolean {
    const request = this.buildGroupPublish({
      groupId: input.groupId,
      groupKind: "personal",
      kind: "bot/group-confirm-request",
      stableKey: `confirm:${input.confirmId}`,
      ownerAccountId: input.ownerAccountId,
      confirmId: input.confirmId,
      onlineAccountIds: input.onlineAccountIds,
      occurredAt: input.at,
      expiresAt: input.expiresAt,
    });
    if (!request) return false;
    return this.enqueue({
      channel: "group",
      request,
      groupId: input.groupId,
      groupKind: "personal",
      ...(input.ownerAccountId ? { ownerAccountId: input.ownerAccountId } : {}),
      attempts: 0,
    });
  }

  revokeGroupConfirmNotification(input: {
    readonly groupId: string;
    readonly confirmId: string;
    readonly at?: number;
  }): boolean {
    if (this.#stopped || !this.#publishGroupEvent || this.#groupPushUnsupported) return false;
    const occurredAt = input.at ?? this.#now();
    const eventId = makeBotGroupPushEventId(
      this.#nodeId,
      input.groupId,
      "bot/group-confirm-request",
      `confirm:${input.confirmId}`,
      nodeSha256Hex,
    );
    const request: BotGroupPushRevokeRequest = {
      schemaVersion: 1,
      action: "revoke",
      requestId: makeRequestId(),
      eventId,
      expiresAt: occurredAt + BOT_PUSH_EVENT_LIFETIME_MS,
    };
    return this.enqueue({
      channel: "group",
      request,
      groupId: input.groupId,
      groupKind: "personal",
      attempts: 0,
    });
  }

  private notifyWaiters(): void {
    if (this.#draining || this.#queue.length > 0) return;
    while (this.#waiters.length > 0) {
      this.#waiters.shift()?.();
    }
  }

  get hasPending() { return this.#draining || this.#queue.length > 0; }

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
        if (item.channel === "group") {
          if (!this.#publishGroupEvent || this.#groupPushUnsupported) continue;
          if (item.request.action === "publish") {
            const access = this.#admission.checkGroupPushAccess(item.groupId, item.groupKind, item.ownerAccountId);
            if (!access.allowed) continue;
            if (item.request.policyRevision !== access.policy.policyRevision) {
              item.request = {
                ...item.request,
                requestId: makeRequestId(),
                policyRevision: access.policy.policyRevision,
              };
            }
          }
          try {
            const response = await this.#publishGroupEvent(item.request, this.#abortController.signal);
            if (response === null) {
              this.#groupPushUnsupported = true;
            }
          } catch (error) {
            if (this.#stopped || this.#abortController.signal.aborted) break;
            if (isUnsupportedHttpStatus(error)) {
              this.#groupPushUnsupported = true;
              continue;
            }
            item.attempts += 1;
            this.#onError?.(error, item.request);
            if (item.attempts < this.#maxRetries) {
              await this.sleep(this.#retryDelayMs * item.attempts);
              if (!this.#stopped && !this.#groupPushUnsupported) {
                this.#queue.unshift(item);
              }
            }
          }
          continue;
        }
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
