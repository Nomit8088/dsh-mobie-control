export declare const PUSH_CAPABILITY: "push/v1";
export declare const APP_EVENTS_CAPABILITY: "app-events/v1";
export declare const APP_EVENTS_CAPABILITY_HEADER: "x-cetus-app-events";
export declare const PRIVATE_APPROVAL_HEADER: "x-cetus-private-approval";
export declare const PLATFORM_PUSH_CAPABILITIES_VERSION_HEADER: "x-platform-push-version";
export declare const PLATFORM_PUSH_CAPABILITIES_VERSION: "2";
export declare const PLATFORM_PUSH_CAPABILITIES_PATH: "/api/v1/trust/push";
export declare const PLATFORM_APP_PUSH_CHANNEL_PATH: "/api/v1/app/push/channel";
export declare const PLATFORM_APP_PUSH_PREFERENCES_PATH: "/api/v1/app/push/preferences";
export declare const PLATFORM_APP_PUSH_RESOLVE_PATH: "/api/v1/app/push/resolve";
export declare const PLATFORM_APP_PUSH_STATUS_PATH: "/api/v1/app/push/status";
export declare const PUSH_HOST_PRESENCE_MS = 90000;
export declare const PLATFORM_BRIDGE_PUSH_RECIPIENTS_PATH: "/api/v1/bridge/push/recipients";
export declare const PLATFORM_BRIDGE_PUSH_EVENTS_PATH: "/api/v1/bridge/push/events";
export declare const PUSH_EVENT_LIFETIME_MS: number;
export declare const PUSH_AUTHORIZATION_LIFETIME_MS = 30000;
export declare const PUSH_MAX_RECIPIENTS = 128;
export declare const PUSH_KINDS: readonly ["session/turn-ended", "approval/request", "question/request"];
export declare const PUSH_DEVICE_PROVIDERS: readonly ["fcm"];
export declare const PUSH_PROVIDERS: readonly ["fcm", "webhook"];
export type PushKind = typeof PUSH_KINDS[number];
export type PushDeviceProviderName = typeof PUSH_DEVICE_PROVIDERS[number];
export type PushProviderName = typeof PUSH_PROVIDERS[number];
export interface PushCapabilities {
    schemaVersion: 1;
    capabilities: [] | [typeof PUSH_CAPABILITY];
    providers: PushProviderName[];
    appEvents?: [typeof APP_EVENTS_CAPABILITY];
    privateApproval?: true;
}
type PushChannelScope = {
    schemaVersion: 1;
    requestId: string;
    registrationId: string;
    channelGeneration: number;
};
export type PushChannelRequest = PushChannelScope & ({
    action: 'bind';
    provider: PushDeviceProviderName;
    token: string;
} | {
    action: 'retire';
});
export interface PushChannelResponse {
    schemaVersion: 1;
    channelGeneration: number;
    active: boolean;
}
export interface PushPreferencesRequest extends PushChannelScope {
    hostId: string;
    revision: number;
    kinds: PushKind[];
}
export interface PushSubscription {
    kind: PushKind;
    subscriptionId: string;
}
export interface PushPreferencesResponse {
    schemaVersion: 1;
    revision: number;
    subscriptions: PushSubscription[];
}
export interface PushRecipientsRequest {
    schemaVersion: 1;
    kind: PushKind;
}
export interface PushRecipient {
    accountId: string;
    registrationId: string;
    subscriptionId: string;
}
export interface PushAccountRecipient {
    accountId: string;
}
export interface PushRecipientsResponse {
    schemaVersion: 1;
    policyRevision: number;
    recipients: PushRecipient[];
    accountRecipients?: PushAccountRecipient[];
}
export interface PushAccountAuthorization {
    accountId: string;
    online: boolean;
}
/** A fresh, complete list of subscriptions still authorized by the host for the event. */
export interface PushAuthorization {
    revision: number;
    policyRevision: number;
    aclRevision: number | null;
    checkedAt: number;
    expiresAt: number;
    subscriptionIds: string[];
    accountAuthorizations?: PushAccountAuthorization[];
}
export type PushTarget = {
    sessionId: string;
} & ({
    kind: 'session/turn-ended';
    pendingId?: never;
} | {
    kind: 'approval/request' | 'question/request';
    pendingId: string;
});
export type PushPublishRequest = {
    schemaVersion: 1;
    action: 'publish';
    requestId: string;
    eventId: string;
    occurredAt: number;
    expiresAt: number;
    authorization: PushAuthorization;
} & PushTarget;
export interface PushRevokeRequest {
    schemaVersion: 1;
    action: 'revoke';
    requestId: string;
    eventId: string;
    expiresAt: number;
}
export type PushEventRequest = PushPublishRequest | PushRevokeRequest;
export type PushEventResponse = {
    schemaVersion: 1;
    eventId: string;
} & ({
    state: 'recorded';
    authorizationRevision: number;
    queued: number;
    accepted: number;
    invalidated: number;
} | {
    state: 'revoked';
});
export interface PushStatusRequest {
    schemaVersion: 1;
    registrationId: string;
    hostId: string;
}
export type PushStatusResponse = {
    schemaVersion: 1;
    hostAvailable: boolean;
} & ({
    channelGeneration: null;
    channelActive: false;
    channelState: 'missing';
} | {
    channelGeneration: number;
    channelActive: true;
    channelState: 'active';
} | {
    channelGeneration: number;
    channelActive: false;
    channelState: 'retired' | 'invalid-token';
});
export interface PushResolveRequest {
    schemaVersion: 1;
    registrationId: string;
    deliveryId: string;
}
export type PushResolveResponse = PushTarget & {
    schemaVersion: 1;
    eventId: string;
    hostId: string;
    expiresAt: number;
};
/** Exact data-only provider payload. It reveals neither the recipient nor the session. */
export interface PushProviderData {
    v: '1';
    deliveryId: string;
    subscriptionId: string;
    eventId: string;
    channelGeneration: string;
    expiresAt: string;
}
/** A durable turn sequence or a generation-scoped pending identity, shared by both delivery paths. */
export declare function pushEventIdentityBytes(hostId: string, kind: PushKind, sessionId: string, source: string | number): Uint8Array;
export declare function makePushEventId(hostId: string, kind: PushKind, sessionId: string, source: string | number): Promise<string>;
export declare const isPushEventId: (v: unknown) => v is string;
export declare function parsePushCapabilities(value: unknown): PushCapabilities | null;
export declare function parsePushChannelRequest(value: unknown): PushChannelRequest | null;
export declare function parsePushChannelResponse(value: unknown): PushChannelResponse | null;
export declare function parsePushPreferencesRequest(value: unknown): PushPreferencesRequest | null;
export declare function parsePushPreferencesResponse(value: unknown): PushPreferencesResponse | null;
export declare function parsePushRecipientsRequest(value: unknown): PushRecipientsRequest | null;
export declare function parsePushRecipientsResponse(value: unknown): PushRecipientsResponse | null;
export declare function parsePushEventRequest(value: unknown): PushEventRequest | null;
export declare function parsePushEventResponse(value: unknown): PushEventResponse | null;
export declare function parsePushStatusRequest(value: unknown): PushStatusRequest | null;
export declare function parsePushStatusResponse(value: unknown): PushStatusResponse | null;
export declare function parsePushResolveRequest(value: unknown): PushResolveRequest | null;
export declare function parsePushResolveResponse(value: unknown): PushResolveResponse | null;
export declare function parsePushProviderData(value: unknown): PushProviderData | null;
export {};
