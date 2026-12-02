import { type PushAccountRecipient, type PushKind, type PushPublishRequest, type WebhookDeleteResponse, type WebhookListResponse, type WebhookSaveRequest, type WebhookSaveResponse, type WebhookTestResponse } from '@dsh-mobile/protocol';
import type { PlatformControl } from './platform-control.ts';
import type { PlatformStore } from './platform-store.ts';
import type { TrustStatus } from './trust-authority.ts';
import { type WebhookTransport } from './platform-webhook-net.ts';
export interface PlatformWebhookOptions {
    enabled?: boolean;
    transport?: WebhookTransport;
}
export declare function webhookPushEnabledFromEnv(env?: NodeJS.ProcessEnv): boolean;
export declare class PlatformWebhook {
    readonly enabled: boolean;
    readonly transport: WebhookTransport;
    private readonly store;
    private readonly control;
    constructor(store: PlatformStore, control: PlatformControl, options?: PlatformWebhookOptions);
    private get;
    private all;
    private run;
    private requireActiveAccount;
    private webhookForAccount;
    list(accountId: string): WebhookListResponse;
    save(accountId: string, rawInput: WebhookSaveRequest): WebhookSaveResponse;
    remove(accountId: string, webhookId: string): WebhookDeleteResponse;
    test(accountId: string, webhookId: string, signal?: AbortSignal): Promise<WebhookTestResponse>;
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
    private prepareDispatch;
    private finish;
    drainOne(stoppingSignal: AbortSignal): Promise<boolean>;
}
