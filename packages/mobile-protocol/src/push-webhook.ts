import { BOT_GROUP_PUSH_KINDS, isBotGroupPushKind, type BotGroupPushKind } from './bot-push.ts';
import { platformParseData } from './platform-data.ts';
import { isPlatformBase64url, platformExact, platformInteger } from './platform.ts';
import { PUSH_KINDS, type PushKind } from './push.ts';

export const WEBHOOK_CHANNELS = ['feishu', 'wecom', 'dingtalk', 'bark', 'gotify', 'generic'] as const;
export type WebhookChannel = typeof WEBHOOK_CHANNELS[number];

export const BOT_WEBHOOK_KINDS = [
  'bot/turn-ended',
  'bot/confirm-request',
  'bot/schedule-fired',
] as const;
export type BotWebhookKind = typeof BOT_WEBHOOK_KINDS[number];
export const isBotWebhookKind = (v: unknown): v is BotWebhookKind =>
  (BOT_WEBHOOK_KINDS as readonly unknown[]).includes(v);

export const BOT_GROUP_WEBHOOK_KINDS = BOT_GROUP_PUSH_KINDS;
export type BotGroupWebhookKind = BotGroupPushKind;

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
] as const;
export type WebhookErrorCode = typeof WEBHOOK_ERROR_CODES[number];

export const WEBHOOK_MAX_PER_ACCOUNT = 8 as const;
export const WEBHOOK_MAX_NAME_LENGTH = 64 as const;
export const WEBHOOK_MAX_URL_LENGTH = 1024 as const;
export const WEBHOOK_MAX_SECRET_LENGTH = 512 as const;
export const WEBHOOK_MAX_COOLDOWN_SECONDS = 3600 as const;
export const WEBHOOK_MAX_HOST_IDS = 64 as const;

export const PLATFORM_WEB_WEBHOOKS_PATH = '/api/v1/me/webhooks' as const;
export const PLATFORM_APP_PUSH_WEBHOOKS_PATH = '/api/v1/app/push/webhooks' as const;
export const PLATFORM_APP_PUSH_WEBHOOK_SAVE_PATH = '/api/v1/app/push/webhooks/save' as const;
export const PLATFORM_APP_PUSH_WEBHOOK_DELETE_PATH = '/api/v1/app/push/webhooks/delete' as const;
export const PLATFORM_APP_PUSH_WEBHOOK_TEST_PATH = '/api/v1/app/push/webhooks/test' as const;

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

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u;
const literal = <T>(value: T) => (v: unknown) => v === value;
const schema = { schemaVersion: literal(1) };
const boolean = (v: unknown) => typeof v === 'boolean';
const positive = (v: unknown) => platformInteger(v) && (v as number) > 0;
const nonNegInt = (v: unknown) => platformInteger(v) && (v as number) >= 0;
const nullable = (check: (v: unknown) => boolean) => (v: unknown) => v === null || check(v);
const hostId = (v: unknown) => typeof v === 'string' && /^h_[0-9a-f]{32}$/.test(v);
const pushKind = (v: unknown) => (PUSH_KINDS as readonly unknown[]).includes(v);
const unique = <T>(max: number, check: (v: unknown) => boolean) => (v: unknown) =>
  Array.isArray(v) && v.length <= max && v.every(check) && new Set(v as T[]).size === v.length;

export const isWebhookId = (v: unknown): v is string =>
  typeof v === 'string' && v.startsWith('wh_') && isPlatformBase64url(v.slice(3), 16);

export const isWebhookChannel = (v: unknown): v is WebhookChannel =>
  (WEBHOOK_CHANNELS as readonly unknown[]).includes(v);

export const isWebhookErrorCode = (v: unknown): v is WebhookErrorCode =>
  (WEBHOOK_ERROR_CODES as readonly unknown[]).includes(v);

export function isWebhookName(v: unknown): v is string {
  if (typeof v !== 'string' || CONTROL_CHARS.test(v)) return false;
  const trimmed = v.trim();
  if (trimmed.length === 0 || trimmed !== v) return false;
  const codePoints = Array.from(trimmed).length;
  return codePoints >= 1 && codePoints <= WEBHOOK_MAX_NAME_LENGTH;
}

const safeText = (maxLen: number) => (v: unknown) =>
  typeof v === 'string' && v.length >= 1 && v.length <= maxLen && v === v.trim() && !CONTROL_CHARS.test(v);

const webhookUrlText = safeText(WEBHOOK_MAX_URL_LENGTH);
const webhookSecretText = safeText(WEBHOOK_MAX_SECRET_LENGTH);
const urlMaskText = safeText(WEBHOOK_MAX_URL_LENGTH);
const cooldownValue = (v: unknown) => platformInteger(v) && (v as number) <= WEBHOOK_MAX_COOLDOWN_SECONDS;
const httpStatusValue = (v: unknown) => platformInteger(v) && (v as number) >= 100 && (v as number) <= 599;
const kindsListValue = unique<PushKind>(PUSH_KINDS.length, pushKind);
const botKindsValue = unique<BotWebhookKind>(BOT_WEBHOOK_KINDS.length, isBotWebhookKind);
const groupKindsValue = unique<BotGroupPushKind>(BOT_GROUP_PUSH_KINDS.length, isBotGroupPushKind);
const hostIdsValue = unique<string>(WEBHOOK_MAX_HOST_IDS, hostId);

const optionalBotGroupFields = (v: unknown): Record<string, (x: unknown) => boolean> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const obj = v as Record<string, unknown>;
  return {
    ...(Object.hasOwn(obj, 'includeBots') ? { includeBots: boolean } : {}),
    ...(Object.hasOwn(obj, 'botKinds') ? { botKinds: botKindsValue } : {}),
    ...(Object.hasOwn(obj, 'includeGroups') ? { includeGroups: boolean } : {}),
    ...(Object.hasOwn(obj, 'groupKinds') ? { groupKinds: groupKindsValue } : {}),
  };
};

const webhookViewCheck = (v: unknown) => {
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
  })) return false;
  const view = v as WebhookView;
  if (view.includeBots !== true && view.includeGroups !== true && view.kinds.length === 0) return false;
  return true;
};

export function parseWebhookView(value: unknown): WebhookView | null {
  return platformParseData<WebhookView>(value, webhookViewCheck);
}

export function parseWebhookListResponse(value: unknown): WebhookListResponse | null {
  return platformParseData<WebhookListResponse>(value, v => platformExact(v, {
    ...schema,
    enabled: boolean,
    maxPerAccount: positive,
    webhooks: unique<WebhookView>(WEBHOOK_MAX_PER_ACCOUNT, webhookViewCheck),
  }));
}

export function parseWebhookSaveRequest(value: unknown): WebhookSaveRequest | null {
  return platformParseData<WebhookSaveRequest>(value, v => {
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
    })) return false;
    const req = v as WebhookSaveRequest;
    if (req.webhookId === null && req.url === null) return false;
    if (req.clearSecret && req.secret !== null) return false;
    const botsOn = req.includeBots === true;
    const groupsOn = req.includeGroups === true;
    if (botsOn && req.botKinds !== undefined && req.botKinds.length === 0) return false;
    if (groupsOn && req.groupKinds !== undefined && req.groupKinds.length === 0) return false;
    if (!botsOn && !groupsOn && req.kinds.length === 0) return false;
    return true;
  });
}

export function parseWebhookSaveResponse(value: unknown): WebhookSaveResponse | null {
  return platformParseData<WebhookSaveResponse>(value, v => platformExact(v, {
    ...schema,
    webhook: webhookViewCheck,
  }));
}

export function parseWebhookDeleteRequest(value: unknown): WebhookDeleteRequest | null {
  return platformParseData<WebhookDeleteRequest>(value, v => platformExact(v, {
    ...schema,
    webhookId: isWebhookId,
  }));
}

export function parseWebhookDeleteResponse(value: unknown): WebhookDeleteResponse | null {
  return platformParseData<WebhookDeleteResponse>(value, v => platformExact(v, {
    ...schema,
    deleted: literal(true),
    webhookId: isWebhookId,
  }));
}

export function parseWebhookTestRequest(value: unknown): WebhookTestRequest | null {
  return platformParseData<WebhookTestRequest>(value, v => platformExact(v, {
    ...schema,
    webhookId: isWebhookId,
  }));
}

export function parseWebhookTestResponse(value: unknown): WebhookTestResponse | null {
  return platformParseData<WebhookTestResponse>(value, v => platformExact(v, {
    ...schema,
    webhookId: isWebhookId,
    ok: boolean,
    errorCode: nullable(isWebhookErrorCode),
    httpStatus: nullable(httpStatusValue),
    webhook: webhookViewCheck,
  }));
}
