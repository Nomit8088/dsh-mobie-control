import { type PushAccountRecipient, type PushKind, type PushPublishRequest, type WebhookChannel, type WebhookDeleteResponse, type WebhookListResponse, type WebhookSaveRequest, type WebhookSaveResponse, type WebhookTestResponse, type WebhookView } from '@dsh-mobile/protocol';
import type { PlatformControl } from './platform-control.ts';
import type { PlatformStore } from './platform-store.ts';
import type { TrustStatus } from './trust-authority.ts';
import { type WebhookHttpRequest, type WebhookTransport } from './platform-webhook-net.ts';
export declare const MAX_WEBHOOK_ATTEMPTS = 4;
declare const DELIVERY_LEDGERS: {
    readonly dsh: {
        readonly deliveries: "platform_webhook_deliveries";
        readonly events: "platform_push_events";
        readonly eventKey: "host_id,event_id";
    };
    readonly bot: {
        readonly deliveries: "platform_bot_webhook_deliveries";
        readonly events: "platform_bot_push_events";
        readonly eventKey: "node_id,event_id";
    };
    readonly botGroup: {
        readonly deliveries: "platform_bot_group_webhook_deliveries";
        readonly events: "platform_bot_group_push_events";
        readonly eventKey: "node_id,event_id";
    };
};
type Claim = {
    deliveryId: string;
    attemptId: string;
    attempts: number;
};
type DeliveryLedger = keyof typeof DELIVERY_LEDGERS;
type PreparedDelivery = {
    channel: WebhookChannel;
    request: WebhookHttpRequest;
};
export interface PlatformWebhookOptions {
    enabled?: boolean;
    transport?: WebhookTransport;
    hasOnlineAppStream?: (accountId: string) => boolean;
}
type Subscription = Pick<WebhookView, 'hostIds' | 'kinds' | 'includeBots' | 'botKinds' | 'includeGroups' | 'groupKinds'>;
export declare function effectiveWebhookEvents(item: Subscription, prior?: Subscription): {
    bots: readonly ["bot/turn-ended", "bot/confirm-request", "bot/schedule-fired"] | ("bot/turn-ended" | "bot/confirm-request" | "bot/schedule-fired")[];
    groups: readonly ["bot/group-message", "bot/group-mention", "bot/group-confirm-request"] | ("bot/group-message" | "bot/group-mention" | "bot/group-confirm-request")[];
};
export declare function webhookImpact(old: WebhookView | undefined, input: WebhookSaveRequest): {
    changedTarget: boolean;
    reuse: boolean;
    wider: boolean;
    scope: boolean;
};
type ConsoleGuard = {
    revision: number;
    confirmScope: boolean;
    confirmReuse: boolean;
};
export declare function webhookPushEnabledFromEnv(env?: NodeJS.ProcessEnv): boolean;
export declare class PlatformWebhook {
    readonly enabled: boolean;
    private readonly transport;
    private readonly store;
    private readonly control;
    private readonly hasOnlineAppStream?;
    constructor(store: PlatformStore, control: PlatformControl, options?: PlatformWebhookOptions);
    private get;
    private all;
    private run;
    private requireActiveAccount;
    private webhookForAccount;
    list(accountId: string): WebhookListResponse;
    consoleRevision(): number;
    checkConsoleRevision(accountId: string, webhookId: string | null, revision: number): void;
    save(accountId: string, rawInput: WebhookSaveRequest, guard?: ConsoleGuard): WebhookSaveResponse;
    remove(accountId: string, webhookId: string, revision?: number): WebhookDeleteResponse;
    test(accountId: string, webhookId: string, signal?: AbortSignal, revision?: number): Promise<WebhookTestResponse>;
    /**
     * Trust health transition alert. Delivered best-effort to enabled webhooks of
     * active ADMIN accounts only, regardless of their event-kind filter. The body
     * carries only the level and remaining time; never kids, paths or errors.
     */
    notifyTrustHealth(previous: TrustStatus['level'], status: TrustStatus): void;
    accountRecipients(hostId: string, kind: PushKind, now: number): PushAccountRecipient[];
    enqueueForEvent(hostId: string, input: PushPublishRequest, now: number): void;
    eventStats(hostId: string, eventId: string): {
        queued: number;
        accepted: number;
        invalidated: number;
    };
    revokeEvent(hostId: string, eventId: string): void;
    invalidateByAcl(hostId: string, sessionId: string, revision: number): void;
    reap(now: number): void;
    private invalidateWebhookDeliveries;
    private invalidateDelivery;
    private authorizeDelivery;
    private claim;
    /** Call after rechecking the delivery and while still inside the dispatch transaction. */
    reserveDelivery(source: DeliveryLedger, claim: Claim, webhookId: string, now: number): boolean;
    private prepareDispatch;
    private recordAccepted;
    private finishDelivery;
    deliverClaim(source: DeliveryLedger, claim: Claim, prepared: PreparedDelivery, stoppingSignal: AbortSignal): Promise<void>;
    drainOne(stoppingSignal: AbortSignal): Promise<boolean>;
}
export {};
