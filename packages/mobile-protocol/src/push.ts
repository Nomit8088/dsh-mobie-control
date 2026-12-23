import { platformParseData } from './platform-data.ts';
import { platformCanonicalJson } from './platform-sign.ts';
import { isPlatformBase64url, platformExact, platformInteger } from './platform.ts';
import { sha256, toHex, utf8 } from './util.ts';

export const PUSH_CAPABILITY = 'push/v1' as const;
export const APP_EVENTS_CAPABILITY = 'app-events/v1' as const;
export const APP_EVENTS_CAPABILITY_HEADER = 'x-cetus-app-events' as const;
export const PRIVATE_APPROVAL_HEADER = 'x-cetus-private-approval' as const;
export const PLATFORM_PUSH_CAPABILITIES_VERSION_HEADER = 'x-platform-push-version' as const;
export const PLATFORM_PUSH_CAPABILITIES_VERSION = '2' as const;
export const PLATFORM_PUSH_CAPABILITIES_PATH = '/api/v1/trust/push' as const;
export const PLATFORM_APP_PUSH_CHANNEL_PATH = '/api/v1/app/push/channel' as const;
export const PLATFORM_APP_PUSH_PREFERENCES_PATH = '/api/v1/app/push/preferences' as const;
export const PLATFORM_APP_PUSH_RESOLVE_PATH = '/api/v1/app/push/resolve' as const;
export const PLATFORM_APP_PUSH_STATUS_PATH = '/api/v1/app/push/status' as const;
export const PUSH_HOST_PRESENCE_MS = 90_000;
export const PLATFORM_BRIDGE_PUSH_RECIPIENTS_PATH = '/api/v1/bridge/push/recipients' as const;
export const PLATFORM_BRIDGE_PUSH_EVENTS_PATH = '/api/v1/bridge/push/events' as const;
export const PUSH_EVENT_LIFETIME_MS = 10 * 60_000;
export const PUSH_AUTHORIZATION_LIFETIME_MS = 30_000;
export const PUSH_MAX_RECIPIENTS = 128;
export const PUSH_KINDS = ['session/turn-ended', 'approval/request', 'question/request'] as const;
export const PUSH_DEVICE_PROVIDERS = ['fcm'] as const;
export const PUSH_PROVIDERS = ['fcm', 'webhook'] as const;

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

type PushChannelScope = { schemaVersion: 1; requestId: string; registrationId: string; channelGeneration: number };
export type PushChannelRequest = PushChannelScope & (
  | { action: 'bind'; provider: PushDeviceProviderName; token: string }
  | { action: 'retire' }
);
export interface PushChannelResponse { schemaVersion: 1; channelGeneration: number; active: boolean }
export interface PushPreferencesRequest extends PushChannelScope { hostId: string; revision: number; kinds: PushKind[] }
export interface PushSubscription { kind: PushKind; subscriptionId: string }
export interface PushPreferencesResponse { schemaVersion: 1; revision: number; subscriptions: PushSubscription[] }
export interface PushRecipientsRequest { schemaVersion: 1; kind: PushKind }
export interface PushRecipient { accountId: string; registrationId: string; subscriptionId: string }
export interface PushAccountRecipient { accountId: string }
export interface PushRecipientsResponse {
  schemaVersion: 1;
  policyRevision: number;
  recipients: PushRecipient[];
  accountRecipients?: PushAccountRecipient[];
}

export interface PushAccountAuthorization { accountId: string; online: boolean }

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
export type PushTarget = { sessionId: string } & (
  | { kind: 'session/turn-ended'; pendingId?: never }
  | { kind: 'approval/request' | 'question/request'; pendingId: string }
);
export type PushPublishRequest = {
  schemaVersion: 1; action: 'publish'; requestId: string; eventId: string;
  occurredAt: number; expiresAt: number; authorization: PushAuthorization;
} & PushTarget;
export interface PushRevokeRequest { schemaVersion: 1; action: 'revoke'; requestId: string; eventId: string; expiresAt: number }
export type PushEventRequest = PushPublishRequest | PushRevokeRequest;
export type PushEventResponse = { schemaVersion: 1; eventId: string } & (
  | { state: 'recorded'; authorizationRevision: number; queued: number; accepted: number; invalidated: number }
  | { state: 'revoked' }
);
export interface PushStatusRequest { schemaVersion: 1; registrationId: string; hostId: string }
export type PushStatusResponse = { schemaVersion: 1; hostAvailable: boolean } & (
  | { channelGeneration: null; channelActive: false; channelState: 'missing' }
  | { channelGeneration: number; channelActive: true; channelState: 'active' }
  | { channelGeneration: number; channelActive: false; channelState: 'retired' | 'invalid-token' }
);
export interface PushResolveRequest { schemaVersion: 1; registrationId: string; deliveryId: string }
export type PushResolveResponse = PushTarget & { schemaVersion: 1; eventId: string; hostId: string; expiresAt: number };

/** Exact data-only provider payload. It reveals neither the recipient nor the session. */
export interface PushProviderData {
  v: '1'; deliveryId: string; subscriptionId: string; eventId: string; channelGeneration: string; expiresAt: string;
}

/** A durable turn sequence or a generation-scoped pending identity, shared by both delivery paths. */
export function pushEventIdentityBytes(hostId: string, kind: PushKind, sessionId: string, source: string | number): Uint8Array {
  if (!host(hostId) || !pushKind(kind) || !reference(sessionId)
    || !(kind === 'session/turn-ended' ? platformInteger(source) : reference(source))) throw new TypeError('invalid push event identity');
  return utf8(platformCanonicalJson(['cetus-push/v1', hostId, kind, sessionId, source]));
}

export async function makePushEventId(hostId: string, kind: PushKind, sessionId: string, source: string | number): Promise<string> {
  return 'pe_' + toHex(await sha256(pushEventIdentityBytes(hostId, kind, sessionId, source)));
}

const literal = (value: unknown) => (v: unknown) => v === value;
const schema = { schemaVersion: literal(1) };
const positive = (v: unknown) => platformInteger(v) && (v as number) > 0;
const boolean = (v: unknown) => typeof v === 'boolean';
const decimal = (v: unknown) => typeof v === 'string' && /^[1-9][0-9]{0,15}$/.test(v) && positive(Number(v));
const id = (prefix: string, bytes: number) => (v: unknown) => typeof v === 'string' && v.startsWith(prefix) && isPlatformBase64url(v.slice(prefix.length), bytes);
const account = id('acc_', 16);
const registration = id('reg_', 16);
const deliveryId = id('pd_', 24);
const subscriptionId = id('ps_', 24);
const deviceProvider = (v: unknown) => (PUSH_DEVICE_PROVIDERS as readonly unknown[]).includes(v);
const anyProvider = (v: unknown) => (PUSH_PROVIDERS as readonly unknown[]).includes(v);
const host = (v: unknown) => typeof v === 'string' && /^h_[0-9a-f]{32}$/.test(v);
const reference = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= 256
  && v === v.trim() && !/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(v);
const requestId = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/.test(v);
export const isPushEventId = (v: unknown): v is string => typeof v === 'string' && /^pe_[0-9a-f]{64}$/.test(v);
const eventId = isPushEventId;
const pushKind = (v: unknown) => (PUSH_KINDS as readonly unknown[]).includes(v);
const token = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_:.~-]{16,4096}$/.test(v);
const unique = <T>(max: number, check: (value: unknown) => boolean, key: (value: T) => T | string = value => value) => (v: unknown) =>
  Array.isArray(v) && v.length <= max && v.every(check) && new Set((v as T[]).map(key)).size === v.length;
const kinds = unique<PushKind>(PUSH_KINDS.length, pushKind);
const subscription = (v: unknown) => platformExact(v, { kind: pushKind, subscriptionId });
const recipient = (v: unknown) => platformExact(v, { accountId: account, registrationId: registration, subscriptionId });
const accountRecipient = (v: unknown) => platformExact(v, { accountId: account });
const accountAuthorization = (v: unknown) => platformExact(v, { accountId: account, online: boolean });
const authorizedBase = {
  revision: positive, policyRevision: positive,
  aclRevision: (value: unknown) => value === null || positive(value), checkedAt: positive, expiresAt: positive,
  subscriptionIds: unique<string>(PUSH_MAX_RECIPIENTS, subscriptionId),
};
const authorized = (v: unknown) => (platformExact(v, authorizedBase)
  || platformExact(v, { ...authorizedBase, accountAuthorizations: unique<PushAccountAuthorization>(PUSH_MAX_RECIPIENTS, accountAuthorization, x => x.accountId) }))
  && (v as PushAuthorization).checkedAt < (v as PushAuthorization).expiresAt
  && (v as PushAuthorization).expiresAt - (v as PushAuthorization).checkedAt <= PUSH_AUTHORIZATION_LIFETIME_MS;
const channelScope = { ...schema, requestId, registrationId: registration, channelGeneration: positive };
const turnTarget = { kind: literal('session/turn-ended'), sessionId: reference };
const pendingTarget = { kind: (v: unknown) => v === 'approval/request' || v === 'question/request', sessionId: reference, pendingId: reference };

export function parsePushCapabilities(value: unknown): PushCapabilities | null {
  return platformParseData<PushCapabilities>(value, v => {
    const base = { ...schema,
      capabilities: unique<typeof PUSH_CAPABILITY>(1, literal(PUSH_CAPABILITY)),
      providers: unique<PushProviderName>(PUSH_PROVIDERS.length, anyProvider) };
    const hasAppEvents = (a: unknown) => Array.isArray(a) && a.length === 1 && a[0] === APP_EVENTS_CAPABILITY;
    if (!(platformExact(v, base) || platformExact(v, { ...base, appEvents: hasAppEvents })
      || platformExact(v, { ...base, appEvents: hasAppEvents, privateApproval: x => x === true }))) return false;
    const cap = v as PushCapabilities;
    return cap.capabilities.length === 0 ? cap.providers.length === 0 : cap.providers.length >= 1;
  });
}

export function parsePushChannelRequest(value: unknown): PushChannelRequest | null {
  return platformParseData<PushChannelRequest>(value, v => platformExact(v, { ...channelScope, action: literal('retire') })
    || platformExact(v, { ...channelScope, action: literal('bind'), provider: deviceProvider, token }));
}
export function parsePushChannelResponse(value: unknown): PushChannelResponse | null {
  return platformParseData<PushChannelResponse>(value, v => platformExact(v, { ...schema, channelGeneration: positive, active: boolean }));
}
export function parsePushPreferencesRequest(value: unknown): PushPreferencesRequest | null {
  return platformParseData<PushPreferencesRequest>(value, v => platformExact(v, { ...channelScope, hostId: host, revision: positive, kinds }));
}
export function parsePushPreferencesResponse(value: unknown): PushPreferencesResponse | null {
  return platformParseData<PushPreferencesResponse>(value, v => platformExact(v, { ...schema, revision: positive,
    subscriptions: unique<PushSubscription>(PUSH_KINDS.length, subscription, x => x.kind) })
    && new Set((v as PushPreferencesResponse).subscriptions.map(x => x.subscriptionId)).size === (v as PushPreferencesResponse).subscriptions.length);
}
export function parsePushRecipientsRequest(value: unknown): PushRecipientsRequest | null {
  return platformParseData<PushRecipientsRequest>(value, v => platformExact(v, { ...schema, kind: pushKind }));
}
export function parsePushRecipientsResponse(value: unknown): PushRecipientsResponse | null {
  const base = { ...schema, policyRevision: positive,
    recipients: unique<PushRecipient>(PUSH_MAX_RECIPIENTS, recipient, x => x.subscriptionId) };
  return platformParseData<PushRecipientsResponse>(value, v => (platformExact(v, base)
    || platformExact(v, { ...base, accountRecipients: unique<PushAccountRecipient>(PUSH_MAX_RECIPIENTS, accountRecipient, x => x.accountId) }))
    && new Set((v as PushRecipientsResponse).recipients.map(x => x.registrationId)).size === (v as PushRecipientsResponse).recipients.length);
}
export function parsePushEventRequest(value: unknown): PushEventRequest | null {
  const base = { ...schema, requestId, eventId, expiresAt: positive };
  const publish = { ...base, action: literal('publish'), occurredAt: positive, authorization: authorized };
  return platformParseData<PushEventRequest>(value, v => {
    if (platformExact(v, { ...base, action: literal('revoke') })) return true;
    if (!(platformExact(v, { ...publish, ...turnTarget }) || platformExact(v, { ...publish, ...pendingTarget }))) return false;
    const event = v as PushPublishRequest;
    return event.expiresAt > event.occurredAt && event.expiresAt - event.occurredAt <= PUSH_EVENT_LIFETIME_MS
      && event.authorization.expiresAt <= event.expiresAt;
  });
}
export function parsePushEventResponse(value: unknown): PushEventResponse | null {
  const base = { ...schema, eventId };
  return platformParseData<PushEventResponse>(value, v => platformExact(v, { ...base, state: literal('revoked') })
    || platformExact(v, { ...base, state: literal('recorded'), authorizationRevision: positive,
      queued: platformInteger, accepted: platformInteger, invalidated: platformInteger }));
}
export function parsePushStatusRequest(value: unknown): PushStatusRequest | null {
  return platformParseData<PushStatusRequest>(value, v => platformExact(v, { ...schema, registrationId: registration, hostId: host }));
}
export function parsePushStatusResponse(value: unknown): PushStatusResponse | null {
  const base = { ...schema, hostAvailable: boolean };
  return platformParseData<PushStatusResponse>(value, v => platformExact(v, { ...base,
    channelGeneration: literal(null), channelActive: literal(false), channelState: literal('missing') })
    || platformExact(v, { ...base, channelGeneration: positive, channelActive: literal(true), channelState: literal('active') })
    || platformExact(v, { ...base, channelGeneration: positive, channelActive: literal(false),
      channelState: state => state === 'retired' || state === 'invalid-token' }));
}
export function parsePushResolveRequest(value: unknown): PushResolveRequest | null {
  return platformParseData<PushResolveRequest>(value, v => platformExact(v, { ...schema, registrationId: registration, deliveryId }));
}
export function parsePushResolveResponse(value: unknown): PushResolveResponse | null {
  const base = { ...schema, eventId, hostId: host, expiresAt: positive };
  return platformParseData<PushResolveResponse>(value, v => platformExact(v, { ...base, ...turnTarget }) || platformExact(v, { ...base, ...pendingTarget }));
}
export function parsePushProviderData(value: unknown): PushProviderData | null {
  return platformParseData<PushProviderData>(value, v => platformExact(v, { v: literal('1'), deliveryId, subscriptionId, eventId,
    channelGeneration: decimal, expiresAt: decimal }));
}
