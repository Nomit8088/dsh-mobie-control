import type { BotGroupPushKind, BotPushKind, BotTaskPushKind, PushKind, WebhookChannel, WebhookErrorCode } from '@dsh-mobile/protocol';
import type { WebhookHttpRequest, WebhookHttpResult } from './platform-webhook-net.ts';
export type WebhookEventKind = PushKind | 'webhook/test' | 'system/trust';
export interface WebhookNotificationContext {
    kind: WebhookEventKind;
    hostId: string;
    hostDisplayName: string;
    occurredAt: number;
    expiresAt: number;
    deliveryId: string;
    /** System alerts only: fixed, detail-free summary chosen by the Gateway. */
    systemSummary?: string;
}
export interface BotWebhookNotificationContext {
    kind: Exclude<BotPushKind, BotTaskPushKind>;
    nodeId: string;
    botId: string;
    botDisplayName: string;
    occurredAt: number;
    expiresAt: number;
    deliveryId: string;
}
export interface BotGroupWebhookNotificationContext {
    kind: BotGroupPushKind;
    nodeId: string;
    groupId: string;
    shared: boolean;
    groupDisplayName: string;
    occurredAt: number;
    expiresAt: number;
    deliveryId: string;
}
export interface WebhookEvaluation {
    outcome: 'accepted' | 'retry' | 'failed';
    errorCode: WebhookErrorCode | null;
    httpStatus: number | null;
    retryAfterMs?: number;
}
/**
 * Formats strictly desensitized notification payloads for each supported channel.
 * Zero session content, prompts, commands, approval details, or diffs ever leave Gateway.
 */
export declare function buildWebhookRequest(channel: WebhookChannel, rawUrl: string, secret: string | null, context: WebhookNotificationContext, now: number): WebhookHttpRequest;
/**
 * Formats strictly desensitized Bot notification payloads.
 * Zero conversation text, prompts, tool args, or local paths ever leave Gateway.
 */
export declare function buildBotWebhookRequest(channel: WebhookChannel, rawUrl: string, secret: string | null, context: BotWebhookNotificationContext, now: number): WebhookHttpRequest;
/**
 * Formats strictly desensitized Bot group notification payloads.
 * Zero chat body, prompts, commands, or member PII ever leave Gateway.
 */
export declare function buildBotGroupWebhookRequest(channel: WebhookChannel, rawUrl: string, secret: string | null, context: BotGroupWebhookNotificationContext, now: number): WebhookHttpRequest;
export declare function evaluateWebhookResponse(channel: WebhookChannel, result: WebhookHttpResult): WebhookEvaluation;
