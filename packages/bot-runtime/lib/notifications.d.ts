import { type BotTaskPushKind, type BotTaskPushCapabilitiesRequest, type BotTaskPushCapabilitiesResponse, type BotPushEventRequest, type BotPushEventResponse } from "@dsh-mobile/protocol";
import { type BotAdmissionController } from "./admission.ts";
export interface BotNotificationPublisherOptions {
    readonly nodeId: string;
    readonly admission: BotAdmissionController;
    readonly taskPushCapabilities?: (request: BotTaskPushCapabilitiesRequest, signal?: AbortSignal) => Promise<BotTaskPushCapabilitiesResponse>;
    readonly publishEvent: (request: BotPushEventRequest, signal?: AbortSignal) => Promise<BotPushEventResponse>;
    readonly now?: () => number;
    readonly maxQueueSize?: number;
    readonly maxRetries?: number;
    readonly retryDelayMs?: number;
    readonly onError?: (error: unknown, request: BotPushEventRequest) => void;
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
export declare class BotNotificationPublisher {
    #private;
    constructor(options: BotNotificationPublisherOptions);
    private enqueue;
    private checkPublishAccess;
    private buildPublish;
    /** The durable outbox owns retries. Do not rebase an old task onto a new policy. */
    publishTaskOnce(input: {
        readonly botId: string;
        readonly accountId: string;
        readonly threadId: string;
        readonly kind: BotTaskPushKind;
        readonly eventId: string;
        readonly occurredAt: number;
        readonly expiresAt: number;
        readonly policyRevision: number;
        readonly reauthorize?: () => boolean;
    }, signal?: AbortSignal): Promise<"recorded" | "revoked" | "unsupported" | "denied">;
    revokeTaskOnce(input: {
        readonly eventId: string;
        readonly expiresAt: number;
    }, signal?: AbortSignal): Promise<void>;
    notifyTurnEnded(input: {
        readonly botId: string;
        readonly accountId: string;
        readonly threadId: string;
        readonly turnId: string;
        readonly at?: number;
        readonly online?: boolean;
    }): boolean;
    notifyConfirmRequest(input: {
        readonly botId: string;
        readonly accountId: string;
        readonly threadId: string;
        readonly turnId: string;
        readonly confirmId: string;
        readonly expiresAt: number;
        readonly at?: number;
        readonly online?: boolean;
    }): boolean;
    notifyScheduleFired(input: {
        readonly botId: string;
        readonly accountId: string;
        readonly threadId: string;
        readonly scheduleId: string;
        readonly runId?: string;
        readonly at?: number;
    }): boolean;
    revokeConfirmNotification(input: {
        readonly botId: string;
        readonly accountId: string;
        readonly threadId: string;
        readonly confirmId: string;
        readonly at?: number;
    }): boolean;
    private notifyWaiters;
    flush(): Promise<void>;
    stop(): Promise<void>;
    private sleep;
    private drain;
}
