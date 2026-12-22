import { BOT_GROUP_PUSH_KINDS, isBotGroupPushKind } from "./bot-push.js";
import { platformParseData } from "./platform-data.js";
import { isPlatformBase64url, platformExact, platformInteger } from "./platform.js";
import { PUSH_KINDS } from "./push.js";
export const WEBHOOK_CHANNELS = ['feishu', 'wecom', 'dingtalk', 'bark', 'gotify', 'generic'];
export const BOT_WEBHOOK_KINDS = [
    'bot/turn-ended',
    'bot/confirm-request',
    'bot/schedule-fired',
];
export const isBotWebhookKind = (v) => BOT_WEBHOOK_KINDS.includes(v);
export const BOT_GROUP_WEBHOOK_KINDS = BOT_GROUP_PUSH_KINDS;
export const WEBHOOK_ERROR_CODES = [
    'ssrf_blocked',
    'redirect_blocked',
    'tls_error',
    'timeout',
    'network_error',
    'http_4xx',
    'http_5xx',
    'provider_rejected',
    'circuit_open',
    'invalid_config',
];
export const WEBHOOK_MAX_PER_ACCOUNT = 8;
export const WEBHOOK_MAX_NAME_LENGTH = 64;
export const WEBHOOK_MAX_URL_LENGTH = 1024;
export const WEBHOOK_MAX_SECRET_LENGTH = 512;
export const WEBHOOK_MAX_COOLDOWN_SECONDS = 3600;
export const WEBHOOK_MAX_HOST_IDS = 64;
export const PLATFORM_WEB_WEBHOOKS_PATH = '/api/v1/me/webhooks';
export const PLATFORM_APP_PUSH_WEBHOOKS_PATH = '/api/v1/app/push/webhooks';
export const PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH = '/api/v1/app/push/webhooks/save';
export const PLATFORM_APP_PUSH_WEBHOOK_DELETE_PATH = '/api/v1/app/push/webhooks/delete';
export const PLATFORM_APP_PUSH_WEBHOOK_TEST_PATH = '/api/v1/app/push/webhooks/test';
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u;
const literal = (value) => (v) => v === value;
const schema = { schemaVersion: literal(1) };
const boolean = (v) => typeof v === 'boolean';
const positive = (v) => platformInteger(v) && v > 0;
const nonNegInt = (v) => platformInteger(v) && v >= 0;
const nullable = (check) => (v) => v === null || check(v);
const hostId = (v) => typeof v === 'string' && /^h_[0-9a-f]{32}$/.test(v);
const pushKind = (v) => PUSH_KINDS.includes(v);
const unique = (max, check) => (v) => Array.isArray(v) && v.length <= max && v.every(check) && new Set(v).size === v.length;
export const isWebhookId = (v) => typeof v === 'string' && v.startsWith('wh_') && isPlatformBase64url(v.slice(3), 16);
export const isWebhookChannel = (v) => WEBHOOK_CHANNELS.includes(v);
export const isWebhookErrorCode = (v) => WEBHOOK_ERROR_CODES.includes(v);
export function isWebhookName(v) {
    if (typeof v !== 'string' || CONTROL_CHARS.test(v))
        return false;
    const trimmed = v.trim();
    if (trimmed.length === 0 || trimmed !== v)
        return false;
    const codePoints = Array.from(trimmed).length;
    return codePoints >= 1 && codePoints <= WEBHOOK_MAX_NAME_LENGTH;
}
const safeText = (maxLen) => (v) => typeof v === 'string' && v.length >= 1 && v.length <= maxLen && v === v.trim() && !CONTROL_CHARS.test(v);
const webhookUrlText = safeText(WEBHOOK_MAX_URL_LENGTH);
const webhookSecretText = safeText(WEBHOOK_MAX_SECRET_LENGTH);
const urlMaskText = safeText(WEBHOOK_MAX_URL_LENGTH);
const cooldownValue = (v) => platformInteger(v) && v <= WEBHOOK_MAX_COOLDOWN_SECONDS;
const httpStatusValue = (v) => platformInteger(v) && v >= 100 && v <= 599;
const kindsListValue = unique(PUSH_KINDS.length, pushKind);
const botKindsValue = unique(BOT_WEBHOOK_KINDS.length, isBotWebhookKind);
const groupKindsValue = unique(BOT_GROUP_PUSH_KINDS.length, isBotGroupPushKind);
const hostIdsValue = unique(WEBHOOK_MAX_HOST_IDS, hostId);
const optionalBotGroupFields = (v) => {
    if (!v || typeof v !== 'object' || Array.isArray(v))
        return {};
    const obj = v;
    return {
        ...(Object.hasOwn(obj, 'includeBots') ? { includeBots: boolean } : {}),
        ...(Object.hasOwn(obj, 'botKinds') ? { botKinds: botKindsValue } : {}),
        ...(Object.hasOwn(obj, 'includeGroups') ? { includeGroups: boolean } : {}),
        ...(Object.hasOwn(obj, 'groupKinds') ? { groupKinds: groupKindsValue } : {}),
    };
};
const webhookViewCheck = (v) => {
    if (!platformExact(v, {
        webhookId: isWebhookId,
        name: isWebhookName,
        channel: isWebhookChannel,
        urlMask: urlMaskText,
        hasSecret: boolean,
        enabled: boolean,
        hostIds: hostIdsValue,
        kinds: kindsListValue,
        ...optionalBotGroupFields(v),
        whenOfflineOnly: boolean,
        cooldownSeconds: cooldownValue,
        createdAt: positive,
        updatedAt: positive,
        consecutiveFailures: nonNegInt,
        circuitOpenUntil: nullable(positive),
        lastDeliveredAt: nullable(positive),
        lastFailedAt: nullable(positive),
        lastErrorCode: nullable(isWebhookErrorCode),
    }))
        return false;
    const view = v;
    if (view.includeBots !== true && view.includeGroups !== true && view.kinds.length === 0)
        return false;
    return true;
};
export function parseWebhookView(value) {
    return platformParseData(value, webhookViewCheck);
}
export function parseWebhookListResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        ...schema,
        enabled: boolean,
        maxPerAccount: positive,
        webhooks: unique(WEBHOOK_MAX_PER_ACCOUNT, webhookViewCheck),
    }));
}
export function parseWebhookSaveRequest(value) {
    return platformParseData(value, v => {
        if (!platformExact(v, {
            ...schema,
            webhookId: nullable(isWebhookId),
            name: isWebhookName,
            channel: isWebhookChannel,
            url: nullable(webhookUrlText),
            secret: nullable(webhookSecretText),
            clearSecret: boolean,
            enabled: boolean,
            hostIds: hostIdsValue,
            kinds: kindsListValue,
            ...optionalBotGroupFields(v),
            whenOfflineOnly: boolean,
            cooldownSeconds: cooldownValue,
        }))
            return false;
        const req = v;
        if (req.webhookId === null && req.url === null)
            return false;
        if (req.clearSecret && req.secret !== null)
            return false;
        const botsOn = req.includeBots === true;
        const groupsOn = req.includeGroups === true;
        if (botsOn && req.botKinds !== undefined && req.botKinds.length === 0)
            return false;
        if (groupsOn && req.groupKinds !== undefined && req.groupKinds.length === 0)
            return false;
        if (!botsOn && !groupsOn && req.kinds.length === 0)
            return false;
        return true;
    });
}
export function parseWebhookSaveResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        ...schema,
        webhook: webhookViewCheck,
    }));
}
export function parseWebhookDeleteRequest(value) {
    return platformParseData(value, v => platformExact(v, {
        ...schema,
        webhookId: isWebhookId,
    }));
}
export function parseWebhookDeleteResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        ...schema,
        deleted: literal(true),
        webhookId: isWebhookId,
    }));
}
export function parseWebhookTestRequest(value) {
    return platformParseData(value, v => platformExact(v, {
        ...schema,
        webhookId: isWebhookId,
    }));
}
export function parseWebhookTestResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        ...schema,
        webhookId: isWebhookId,
        ok: boolean,
        errorCode: nullable(isWebhookErrorCode),
        httpStatus: nullable(httpStatusValue),
        webhook: webhookViewCheck,
    }));
}
