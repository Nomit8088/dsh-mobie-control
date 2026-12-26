/** Bot push and Webhook contracts. */
import { type BotSha256Hex } from "./bot-contracts.ts";
export declare const PLATFORM_BOT_NODE_PUSH_EVENTS_PATH: "/api/v1/bot-nodes/push/events";
export declare const PLATFORM_APP_BOT_PUSH_PREFERENCES_PATH: "/api/v1/app/bot-push/preferences";
export declare const PLATFORM_APP_BOT_PUSH_STATUS_PATH: "/api/v1/app/bot-push/status";
export declare const PLATFORM_APP_BOT_PUSH_RESOLVE_PATH: "/api/v1/app/bot-push/resolve";
export declare const BOT_PUSH_EVENT_LIFETIME_MS: 600000;
export declare const BOT_TASK_PUSH_KINDS: readonly ["bot/task-milestone", "bot/task-attention", "bot/task-result"];
export type BotTaskPushKind = (typeof BOT_TASK_PUSH_KINDS)[number];
export declare const isBotTaskPushKind: (v: unknown) => v is BotTaskPushKind;
export declare const BOT_PUSH_KINDS: readonly ["bot/turn-ended", "bot/confirm-request", "bot/schedule-fired", "bot/task-milestone", "bot/task-attention", "bot/task-result"];
export type BotPushKind = (typeof BOT_PUSH_KINDS)[number];
export declare const isBotPushEventId: (v: unknown) => v is string;
export declare const isBotPushDeliveryId: (v: unknown) => v is string;
export declare const isBotPushSubscriptionId: (v: unknown) => v is string;
export declare function botPushEventIdentityBytes(nodeId: string, botId: string, kind: BotPushKind, threadId: string, source: string | number): Uint8Array;
export declare function makeBotPushEventId(nodeId: string, botId: string, kind: BotPushKind, threadId: string, source: string | number, sha256Hex: BotSha256Hex): string;
export interface BotPushPublishRequest {
    readonly schemaVersion: 1;
    readonly action: "publish";
    readonly requestId: string;
    readonly eventId: string;
    readonly botId: string;
    readonly accountId: string;
    readonly threadId: string;
    readonly kind: BotPushKind;
    readonly confirmId?: string;
    readonly policyRevision: number;
    readonly occurredAt: number;
    readonly expiresAt: number;
    readonly online?: boolean;
}
export interface BotPushRevokeRequest {
    readonly schemaVersion: 1;
    readonly action: "revoke";
    readonly requestId: string;
    readonly eventId: string;
    readonly expiresAt: number;
}
export type BotPushEventRequest = BotPushPublishRequest | BotPushRevokeRequest;
/** Read-only, node-authenticated probe on the events path. Never sends new kinds to legacy gateways. */
export interface BotTaskPushCapabilitiesRequest {
    readonly schemaVersion: 1;
    readonly action: "capabilities";
    readonly botId: string;
    readonly accountId: string;
    readonly policyRevision: number;
}
export interface BotTaskPushCapabilitiesResponse {
    readonly schemaVersion: 1;
    readonly action: "capabilities";
    readonly kinds: readonly BotTaskPushKind[];
}
export declare function parseBotTaskPushCapabilitiesRequest(value: unknown): BotTaskPushCapabilitiesRequest | null;
export declare function parseBotTaskPushCapabilitiesResponse(value: unknown): BotTaskPushCapabilitiesResponse | null;
export type BotPushEventResponse = {
    readonly schemaVersion: 1;
    readonly eventId: string;
} & ({
    readonly state: "recorded";
    readonly queued: number;
    readonly accepted: number;
    readonly invalidated: number;
} | {
    readonly state: "revoked";
});
export interface BotPushPreferencesRequest {
    readonly schemaVersion: 1;
    readonly requestId: string;
    readonly registrationId: string;
    readonly channelGeneration: number;
    readonly nodeId: string;
    readonly botId: string;
    readonly revision: number;
    readonly kinds: readonly BotPushKind[];
}
export interface BotPushSubscription {
    readonly kind: BotPushKind;
    readonly subscriptionId: string;
}
export interface BotPushPreferencesResponse {
    readonly schemaVersion: 1;
    readonly revision: number;
    readonly subscriptions: readonly BotPushSubscription[];
}
export interface BotPushStatusRequest {
    readonly schemaVersion: 1;
    readonly taskPush?: true;
    readonly registrationId: string;
    readonly nodeId: string;
    readonly botId: string;
}
export type BotPushStatusResponse = {
    readonly schemaVersion: 1;
    readonly taskPush?: true;
    readonly nodeAvailable: boolean;
} & ({
    readonly channelGeneration: null;
    readonly channelActive: false;
    readonly channelState: "missing";
} | {
    readonly channelGeneration: number;
    readonly channelActive: true;
    readonly channelState: "active";
} | {
    readonly channelGeneration: number;
    readonly channelActive: false;
    readonly channelState: "retired" | "invalid-token";
});
export interface BotPushResolveRequest {
    readonly schemaVersion: 1;
    readonly registrationId: string;
    readonly deliveryId: string;
}
export interface BotPushResolveResponse {
    readonly schemaVersion: 1;
    readonly targetKind: "bot";
    readonly nodeId: string;
    readonly botId: string;
    readonly threadId: string;
    readonly kind: BotPushKind;
    readonly confirmId?: string;
    readonly eventId: string;
    readonly expiresAt: number;
}
export interface BotPushProviderData {
    readonly v: "1";
    readonly deliveryId: string;
    readonly subscriptionId: string;
    readonly eventId: string;
    readonly channelGeneration: string;
    readonly expiresAt: string;
}
export declare function parseBotPushEventRequest(value: unknown): BotPushEventRequest | null;
export declare function parseBotPushEventResponse(value: unknown): BotPushEventResponse | null;
export declare function parseBotPushPreferencesRequest(value: unknown): BotPushPreferencesRequest | null;
export declare function parseBotPushPreferencesResponse(value: unknown): BotPushPreferencesResponse | null;
export declare function parseBotPushStatusRequest(value: unknown): BotPushStatusRequest | null;
export declare function parseBotPushStatusResponse(value: unknown): BotPushStatusResponse | null;
export declare function parseBotPushResolveRequest(value: unknown): BotPushResolveRequest | null;
export declare function parseBotPushResolveResponse(value: unknown): BotPushResolveResponse | null;
export declare function parseBotPushProviderData(value: unknown): BotPushProviderData | null;
