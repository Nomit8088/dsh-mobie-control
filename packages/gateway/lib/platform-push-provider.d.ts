import type { PushDeviceProviderName, PushProviderData } from '@dsh-mobile/protocol';
export type PushProviderResult = {
    status: 'accepted' | 'invalid-token' | 'failed';
} | {
    status: 'retry';
    retryAfterMs?: number;
};
export interface PushProviderMessage {
    token: string;
    data: PushProviderData;
    ttlMs: number;
}
export interface PushSender {
    send(message: PushProviderMessage, signal: AbortSignal): Promise<PushProviderResult>;
}
export interface PushProvider {
    readonly name: PushDeviceProviderName;
    /** Acquire any remote credentials before the worker's final authorization check. */
    prepare(signal: AbortSignal): Promise<PushSender>;
}
/** Fixed Google endpoints, service-account authentication and data-only Android notifications. */
export declare class FcmPushProvider implements PushProvider {
    readonly name = "fcm";
    private readonly projectId;
    private readonly email;
    private readonly key;
    private readonly request;
    private access;
    constructor(credentials: unknown, request?: typeof fetch);
    private token;
    prepare(signal: AbortSignal): Promise<PushSender>;
    private send;
}
export declare function pushProviderFromEnv(env?: NodeJS.ProcessEnv): PushProvider | undefined;
