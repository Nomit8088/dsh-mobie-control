import { type BotGroupPushKind } from './bot-push.ts';
import { type PushKind } from './push.ts';
export declare const WEBHOOK_CHANNELS: readonly ["feishu", "wecom", "dingtalk", "bark", "gotify", "generic"];
export type WebhookChannel = typeof WEBHOOK_CHANNELS[number];
export declare const BOT_WEBHOOK_KINDS: readonly ["bot/turn-ended", "bot/confirm-request", "bot/schedule-fired"];
export type BotWebhookKind = typeof BOT_WEBHOOK_KINDS[number];
export declare const isBotWebhookKind: (v: unknown) => v is BotWebhookKind;
export declare const BOT_GROUP_WEBHOOK_KINDS: readonly ["bot/group-message", "bot/group-mention", "bot/group-confirm-request"];
export type BotGroupWebhookKind = BotGroupPushKind;
export declare const WEBHOOK_ERROR_CODES: readonly ["ssrf_blocked", "redirect_blocked", "tls_error", "timeout", "network_error", "http_4xx", "http_5xx", "provider_rejected", "circuit_open", "invalid_config"];
export type WebhookErrorCode = typeof WEBHOOK_ERROR_CODES[number];
export declare const WEBHOOK_MAX_PER_ACCOUNT: 8;
export declare const WEBHOOK_MAX_NAME_LENGTH: 64;
export declare const WEBHOOK_MAX_URL_LENGTH: 1024;
export declare const WEBHOOK_MAX_SECRET_LENGTH: 512;
export declare const WEBHOOK_MAX_COOLDOWN_SECONDS: 3600;
export declare const WEBHOOK_MAX_HOST_IDS: 64;
export declare const PLATFORM_WEB_WEBHOOKS_PATH: "/api/v1/me/webhooks";
export declare const PLATFORM_APP_PUSH_WEBHOOKS_PATH: "/api/v1/app/push/webhooks";
export declare const PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH: "/api/v1/app/push/webhooks/save";
export declare const PLATFORM_APP_PUSH_WEBHOOK_DELETE_PATH: "/api/v1/app/push/webhooks/delete";
export declare const PLATFORM_APP_PUSH_WEBHOOK_TEST_PATH: "/api/v1/app/push/webhooks/test";
export interface WebhookView {
    webhookId: string;
    name: string;
    channel: WebhookChannel;
    urlMask: string;
    hasSecret: boolean;
    enabled: boolean;
    hostIds: string[];
    kinds: PushKind[];
    includeBots?: boolean;
    botKinds?: BotWebhookKind[];
    includeGroups?: boolean;
    groupKinds?: BotGroupPushKind[];
    whenOfflineOnly: boolean;
    cooldownSeconds: number;
    createdAt: number;
    updatedAt: number;
    consecutiveFailures: number;
    circuitOpenUntil: number | null;
    lastDeliveredAt: number | null;
    lastFailedAt: number | null;
    lastErrorCode: WebhookErrorCode | null;
}
export interface WebhookListResponse {
    schemaVersion: 1;
    enabled: boolean;
    maxPerAccount: number;
    webhooks: WebhookView[];
}
export interface WebhookSaveRequest {
    schemaVersion: 1;
    webhookId: string | null;
    name: string;
    channel: WebhookChannel;
    url: string | null;
    secret: string | null;
    clearSecret: boolean;
    enabled: boolean;
    hostIds: string[];
    kinds: PushKind[];
    includeBots?: boolean;
    botKinds?: BotWebhookKind[];
    includeGroups?: boolean;
    groupKinds?: BotGroupPushKind[];
    whenOfflineOnly: boolean;
    cooldownSeconds: number;
}
export interface WebhookSaveResponse {
    schemaVersion: 1;
    webhook: WebhookView;
}
export interface WebhookDeleteRequest {
    schemaVersion: 1;
    webhookId: string;
}
export interface WebhookDeleteResponse {
    schemaVersion: 1;
    deleted: true;
    webhookId: string;
}
export interface WebhookTestRequest {
    schemaVersion: 1;
    webhookId: string;
}
export interface WebhookTestResponse {
    schemaVersion: 1;
    webhookId: string;
    ok: boolean;
    errorCode: WebhookErrorCode | null;
    httpStatus: number | null;
    webhook: WebhookView;
}
export declare const isWebhookId: (v: unknown) => v is string;
export declare const isWebhookChannel: (v: unknown) => v is WebhookChannel;
export declare const isWebhookErrorCode: (v: unknown) => v is WebhookErrorCode;
export declare function isWebhookName(v: unknown): v is string;
export declare function parseWebhookView(value: unknown): WebhookView | null;
export declare function parseWebhookListResponse(value: unknown): WebhookListResponse | null;
export declare function parseWebhookSaveRequest(value: unknown): WebhookSaveRequest | null;
export declare function parseWebhookSaveResponse(value: unknown): WebhookSaveResponse | null;
export declare function parseWebhookDeleteRequest(value: unknown): WebhookDeleteRequest | null;
export declare function parseWebhookDeleteResponse(value: unknown): WebhookDeleteResponse | null;
export declare function parseWebhookTestRequest(value: unknown): WebhookTestRequest | null;
export declare function parseWebhookTestResponse(value: unknown): WebhookTestResponse | null;
