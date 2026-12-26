import { platformParseData } from "./platform-data.js";
import { platformCanonicalJson } from "./platform-sign.js";
import { isPlatformBase64url, platformExact, platformInteger } from "./platform.js";
import { sha256, toHex, utf8 } from "./util.js";
export const PUSH_CAPABILITY = 'push/v1';
export const APP_EVENTS_CAPABILITY = 'app-events/v1';
export const APP_EVENTS_CAPABILITY_HEADER = 'x-cetus-app-events';
export const PRIVATE_APPROVAL_HEADER = 'x-cetus-private-approval';
export const PLATFORM_PUSH_CAPABILITIES_VERSION_HEADER = 'x-platform-push-version';
export const PLATFORM_PUSH_CAPABILITIES_VERSION = '2';
export const PLATFORM_PUSH_CAPABILITIES_PATH = '/api/v1/trust/push';
export const PLATFORM_APP_PUSH_CHANNEL_PATH = '/api/v1/app/push/channel';
export const PLATFORM_APP_PUSH_PREFERENCES_PATH = '/api/v1/app/push/preferences';
export const PLATFORM_APP_PUSH_RESOLVE_PATH = '/api/v1/app/push/resolve';
export const PLATFORM_APP_PUSH_STATUS_PATH = '/api/v1/app/push/status';
export const PUSH_HOST_PRESENCE_MS = 90_000;
export const PLATFORM_BRIDGE_PUSH_RECIPIENTS_PATH = '/api/v1/bridge/push/recipients';
export const PLATFORM_BRIDGE_PUSH_EVENTS_PATH = '/api/v1/bridge/push/events';
export const PUSH_EVENT_LIFETIME_MS = 10 * 60_000;
export const PUSH_AUTHORIZATION_LIFETIME_MS = 30_000;
export const PUSH_MAX_RECIPIENTS = 128;
export const PUSH_KINDS = ['session/turn-ended', 'approval/request', 'question/request'];
export const PUSH_DEVICE_PROVIDERS = ['fcm'];
export const PUSH_PROVIDERS = ['fcm', 'webhook'];
/** A durable turn sequence or a generation-scoped pending identity, shared by both delivery paths. */
export function pushEventIdentityBytes(hostId, kind, sessionId, source) {
    if (!host(hostId) || !pushKind(kind) || !reference(sessionId)
        || !(kind === 'session/turn-ended' ? platformInteger(source) : reference(source)))
        throw new TypeError('invalid push event identity');
    return utf8(platformCanonicalJson(['cetus-push/v1', hostId, kind, sessionId, source]));
}
export async function makePushEventId(hostId, kind, sessionId, source) {
    return 'pe_' + toHex(await sha256(pushEventIdentityBytes(hostId, kind, sessionId, source)));
}
const literal = (value) => (v) => v === value;
const schema = { schemaVersion: literal(1) };
const positive = (v) => platformInteger(v) && v > 0;
const boolean = (v) => typeof v === 'boolean';
const decimal = (v) => typeof v === 'string' && /^[1-9][0-9]{0,15}$/.test(v) && positive(Number(v));
const id = (prefix, bytes) => (v) => typeof v === 'string' && v.startsWith(prefix) && isPlatformBase64url(v.slice(prefix.length), bytes);
const account = id('acc_', 16);
const registration = id('reg_', 16);
const deliveryId = id('pd_', 24);
const subscriptionId = id('ps_', 24);
const deviceProvider = (v) => PUSH_DEVICE_PROVIDERS.includes(v);
const anyProvider = (v) => PUSH_PROVIDERS.includes(v);
const host = (v) => typeof v === 'string' && /^h_[0-9a-f]{32}$/.test(v);
const reference = (v) => typeof v === 'string' && v.length > 0 && v.length <= 256
    && v === v.trim() && !/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(v);
const requestId = (v) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/.test(v);
export const isPushEventId = (v) => typeof v === 'string' && /^pe_[0-9a-f]{64}$/.test(v);
const eventId = isPushEventId;
const pushKind = (v) => PUSH_KINDS.includes(v);
const token = (v) => typeof v === 'string' && /^[A-Za-z0-9_:.~-]{16,4096}$/.test(v);
const unique = (max, check, key = value => value) => (v) => Array.isArray(v) && v.length <= max && v.every(check) && new Set(v.map(key)).size === v.length;
const kinds = unique(PUSH_KINDS.length, pushKind);
const subscription = (v) => platformExact(v, { kind: pushKind, subscriptionId });
const recipient = (v) => platformExact(v, { accountId: account, registrationId: registration, subscriptionId });
const accountRecipient = (v) => platformExact(v, { accountId: account });
const accountAuthorization = (v) => platformExact(v, { accountId: account, online: boolean });
const authorizedBase = {
    revision: positive, policyRevision: positive,
    aclRevision: (value) => value === null || positive(value), checkedAt: positive, expiresAt: positive,
    subscriptionIds: unique(PUSH_MAX_RECIPIENTS, subscriptionId),
};
const authorized = (v) => (platformExact(v, authorizedBase)
    || platformExact(v, { ...authorizedBase, accountAuthorizations: unique(PUSH_MAX_RECIPIENTS, accountAuthorization, x => x.accountId) }))
    && v.checkedAt < v.expiresAt
    && v.expiresAt - v.checkedAt <= PUSH_AUTHORIZATION_LIFETIME_MS;
const channelScope = { ...schema, requestId, registrationId: registration, channelGeneration: positive };
const turnTarget = { kind: literal('session/turn-ended'), sessionId: reference };
const pendingTarget = { kind: (v) => v === 'approval/request' || v === 'question/request', sessionId: reference, pendingId: reference };
export function parsePushCapabilities(value) {
    return platformParseData(value, v => {
        const base = { ...schema,
            capabilities: unique(1, literal(PUSH_CAPABILITY)),
            providers: unique(PUSH_PROVIDERS.length, anyProvider) };
        const hasAppEvents = (a) => Array.isArray(a) && a.length === 1 && a[0] === APP_EVENTS_CAPABILITY;
        if (!(platformExact(v, base) || platformExact(v, { ...base, appEvents: hasAppEvents })
            || platformExact(v, { ...base, appEvents: hasAppEvents, privateApproval: x => x === true })))
            return false;
        const cap = v;
        return cap.capabilities.length === 0 ? cap.providers.length === 0 : cap.providers.length >= 1;
    });
}
export function parsePushChannelRequest(value) {
    return platformParseData(value, v => platformExact(v, { ...channelScope, action: literal('retire') })
        || platformExact(v, { ...channelScope, action: literal('bind'), provider: deviceProvider, token }));
}
export function parsePushChannelResponse(value) {
    return platformParseData(value, v => platformExact(v, { ...schema, channelGeneration: positive, active: boolean }));
}
export function parsePushPreferencesRequest(value) {
    return platformParseData(value, v => platformExact(v, { ...channelScope, hostId: host, revision: positive, kinds }));
}
export function parsePushPreferencesResponse(value) {
    return platformParseData(value, v => platformExact(v, { ...schema, revision: positive,
        subscriptions: unique(PUSH_KINDS.length, subscription, x => x.kind) })
        && new Set(v.subscriptions.map(x => x.subscriptionId)).size === v.subscriptions.length);
}
export function parsePushRecipientsRequest(value) {
    return platformParseData(value, v => platformExact(v, { ...schema, kind: pushKind }));
}
export function parsePushRecipientsResponse(value) {
    const base = { ...schema, policyRevision: positive,
        recipients: unique(PUSH_MAX_RECIPIENTS, recipient, x => x.subscriptionId) };
    return platformParseData(value, v => (platformExact(v, base)
        || platformExact(v, { ...base, accountRecipients: unique(PUSH_MAX_RECIPIENTS, accountRecipient, x => x.accountId) }))
        && new Set(v.recipients.map(x => x.registrationId)).size === v.recipients.length);
}
export function parsePushEventRequest(value) {
    const base = { ...schema, requestId, eventId, expiresAt: positive };
    const publish = { ...base, action: literal('publish'), occurredAt: positive, authorization: authorized };
    return platformParseData(value, v => {
        if (platformExact(v, { ...base, action: literal('revoke') }))
            return true;
        if (!(platformExact(v, { ...publish, ...turnTarget }) || platformExact(v, { ...publish, ...pendingTarget })))
            return false;
        const event = v;
        return event.expiresAt > event.occurredAt && event.expiresAt - event.occurredAt <= PUSH_EVENT_LIFETIME_MS
            && event.authorization.expiresAt <= event.expiresAt;
    });
}
export function parsePushEventResponse(value) {
    const base = { ...schema, eventId };
    return platformParseData(value, v => platformExact(v, { ...base, state: literal('revoked') })
        || platformExact(v, { ...base, state: literal('recorded'), authorizationRevision: positive,
            queued: platformInteger, accepted: platformInteger, invalidated: platformInteger }));
}
export function parsePushStatusRequest(value) {
    return platformParseData(value, v => platformExact(v, { ...schema, registrationId: registration, hostId: host }));
}
export function parsePushStatusResponse(value) {
    const base = { ...schema, hostAvailable: boolean };
    return platformParseData(value, v => platformExact(v, { ...base,
        channelGeneration: literal(null), channelActive: literal(false), channelState: literal('missing') })
        || platformExact(v, { ...base, channelGeneration: positive, channelActive: literal(true), channelState: literal('active') })
        || platformExact(v, { ...base, channelGeneration: positive, channelActive: literal(false),
            channelState: state => state === 'retired' || state === 'invalid-token' }));
}
export function parsePushResolveRequest(value) {
    return platformParseData(value, v => platformExact(v, { ...schema, registrationId: registration, deliveryId }));
}
export function parsePushResolveResponse(value) {
    const base = { ...schema, eventId, hostId: host, expiresAt: positive };
    return platformParseData(value, v => platformExact(v, { ...base, ...turnTarget }) || platformExact(v, { ...base, ...pendingTarget }));
}
export function parsePushProviderData(value) {
    return platformParseData(value, v => platformExact(v, { v: literal('1'), deliveryId, subscriptionId, eventId,
        channelGeneration: decimal, expiresAt: decimal }));
}
