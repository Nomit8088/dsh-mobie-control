import { randomBytes } from "node:crypto";
import { BOT_PUSH_EVENT_LIFETIME_MS, b64urlEncode, makeBotPushEventId, } from "@dsh-mobile/protocol";
import { nodeSha256Hex } from "./admission.js";
function makeRequestId() {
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
 * - Re-checks `BotAdmissionController.checkScheduleAccess` before publishing and
 *   before every retry so revoked/expired accounts stop immediately.
 */
export class BotNotificationPublisher {
    #nodeId;
    #admission;
    #publishEvent;
    #now;
    #maxQueueSize;
    #maxRetries;
    #retryDelayMs;
    #onError;
    #queue = [];
    #waiters = [];
    #abortController = new AbortController();
    #draining = false;
    #stopped = false;
    constructor(options) {
        this.#nodeId = options.nodeId;
        this.#admission = options.admission;
        this.#publishEvent = options.publishEvent;
        this.#now = options.now ?? (() => Date.now());
        this.#maxQueueSize = options.maxQueueSize ?? 256;
        this.#maxRetries = options.maxRetries ?? 5;
        this.#retryDelayMs = options.retryDelayMs ?? 500;
        this.#onError = options.onError;
    }
    enqueue(item) {
        if (this.#stopped)
            return false;
        if (this.#queue.length >= this.#maxQueueSize) {
            this.#queue.shift();
        }
        this.#queue.push(item);
        void this.drain();
        return true;
    }
    buildPublish(input) {
        if (this.#stopped)
            return null;
        const access = this.#admission.checkScheduleAccess(input.botId, input.accountId);
        if (!access.allowed)
            return null;
        const occurredAt = input.occurredAt ?? this.#now();
        const maxExpiresAt = occurredAt + BOT_PUSH_EVENT_LIFETIME_MS;
        const rawExpiresAt = input.expiresAt ?? maxExpiresAt;
        const expiresAt = Math.min(Math.max(occurredAt + 1_000, rawExpiresAt), maxExpiresAt);
        const eventId = makeBotPushEventId(this.#nodeId, input.botId, input.kind, input.threadId, input.stableKey, nodeSha256Hex);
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
        };
    }
    notifyTurnEnded(input) {
        const request = this.buildPublish({
            botId: input.botId,
            accountId: input.accountId,
            threadId: input.threadId,
            kind: "bot/turn-ended",
            stableKey: `${input.botId}:${input.accountId}:${input.turnId}`,
            confirmId: null,
            occurredAt: input.at,
        });
        if (!request)
            return false;
        return this.enqueue({
            request,
            botId: input.botId,
            accountId: input.accountId,
            attempts: 0,
        });
    }
    notifyConfirmRequest(input) {
        const request = this.buildPublish({
            botId: input.botId,
            accountId: input.accountId,
            threadId: input.threadId,
            kind: "bot/confirm-request",
            stableKey: `${input.botId}:${input.accountId}:${input.confirmId}`,
            confirmId: input.confirmId,
            occurredAt: input.at,
            expiresAt: input.expiresAt,
        });
        if (!request)
            return false;
        return this.enqueue({
            request,
            botId: input.botId,
            accountId: input.accountId,
            attempts: 0,
        });
    }
    notifyScheduleFired(input) {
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
        if (!request)
            return false;
        return this.enqueue({
            request,
            botId: input.botId,
            accountId: input.accountId,
            attempts: 0,
        });
    }
    revokeConfirmNotification(input) {
        if (this.#stopped)
            return false;
        const occurredAt = input.at ?? this.#now();
        const eventId = makeBotPushEventId(this.#nodeId, input.botId, "bot/confirm-request", input.threadId, `${input.botId}:${input.accountId}:${input.confirmId}`, nodeSha256Hex);
        const request = {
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
    notifyWaiters() {
        if (this.#draining || this.#queue.length > 0)
            return;
        while (this.#waiters.length > 0) {
            this.#waiters.shift()?.();
        }
    }
    flush() {
        if (!this.#draining && this.#queue.length === 0) {
            return Promise.resolve();
        }
        return new Promise(resolve => {
            this.#waiters.push(resolve);
        });
    }
    async stop() {
        this.#stopped = true;
        this.#queue.length = 0;
        this.#abortController.abort();
        await this.flush();
    }
    async sleep(ms) {
        if (this.#stopped || ms <= 0)
            return;
        await new Promise(resolve => {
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
    async drain() {
        if (this.#draining)
            return;
        this.#draining = true;
        try {
            while (!this.#stopped && this.#queue.length > 0) {
                const item = this.#queue.shift();
                // Live revocation fence before sending (for publish requests)
                if (item.request.action === "publish") {
                    const access = this.#admission.checkScheduleAccess(item.botId, item.accountId);
                    if (!access.allowed)
                        continue;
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
                }
                catch (error) {
                    if (this.#stopped || this.#abortController.signal.aborted)
                        break;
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
        }
        finally {
            this.#draining = false;
            this.notifyWaiters();
        }
    }
}
