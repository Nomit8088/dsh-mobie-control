/** Phase A centre/local storage contracts. Never serialize secret-bearing records as API views. */
import { isPlatformBase64url, parseBusinessLease, parsePlatformBusinessBinding, parsePlatformSigned, platformExact, platformInteger, PLATFORM_MAX_LIFETIME_MS, } from "./platform.js";
import { platformParseData } from "./platform-data.js";
export const PLATFORM_WEB_IDLE_MS = 1_800_000;
export const PLATFORM_WEB_ABSOLUTE_MS = 43_200_000;
export const PLATFORM_APP_ACCESS_MS = 900_000;
export const PLATFORM_APP_ABSOLUTE_MS = 2_592_000_000;
export const PLATFORM_REFRESH_RETRY_MS = 30_000;
export const PLATFORM_INSTANCE_PRESENCE_HEADER = 'x-platform-instance-presence';
export const PLATFORM_INSTANCE_PRESENCE_VERSION = '1';
export const PLATFORM_INSTANCE_PRESENCE_MS = 60_000;
const exact = platformExact;
const literal = v => v === 1;
const enumOf = (values) => v => typeof v === 'string' && values.includes(v);
const nullable = (check) => v => v === null || check(v);
const id = (prefix) => v => typeof v === 'string' && v.startsWith(prefix) && isPlatformBase64url(v.slice(prefix.length), 16);
const account = id('acc_');
const registration = id('reg_');
const host = v => typeof v === 'string' && /^h_[0-9a-f]{32}$/.test(v);
const device = v => typeof v === 'string' && /^d_[0-9a-f]{32}$/.test(v);
const digest = v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const publicKey = v => isPlatformBase64url(v, 32);
const positive = v => platformInteger(v) && v > 0;
const status = enumOf(['enabled', 'disabled', 'revoked']);
const approval = enumOf(['pending', 'approved', 'rejected']);
const text = (max, empty = false) => v => typeof v === 'string' && v.trim() === v
    && (empty || v.length > 0) && [...v].length <= max && !/[\u0000-\u001f\u007f-\u009f]/u.test(v)
    && !/[\ud800-\udfff]/u.test(v);
const timestamps = { createdAt: platformInteger, updatedAt: platformInteger };
const ordered = (v) => v.updatedAt >= v.createdAt;
function parse(value, check) {
    return platformParseData(value, check);
}
export function parsePlatformUser(value) {
    return parse(value, v => exact(v, { schemaVersion: literal, accountId: account,
        username: x => typeof x === 'string' && /^[a-z0-9][a-z0-9._-]{2,63}$/.test(x), displayName: text(80),
        role: enumOf(['admin', 'user']), status: enumOf(['invited', 'active', 'disabled']), accountEpoch: positive,
        passwordHash: nullable(x => typeof x === 'string' && /^\$argon2id\$v=19\$m=65536,t=3,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/.test(x)), ...timestamps })
        && ordered(v) && (v.status === 'invited' ? v.passwordHash === null
        : v.status !== 'active' || v.passwordHash !== null));
}
export function parsePhoneRegistration(value) {
    return parse(value, v => exact(v, { schemaVersion: literal, registrationId: registration, accountId: account, deviceId: device,
        publicKey, deviceKeyFingerprint: digest, approval, status, registrationEpoch: positive,
        reviewedBy: nullable(account), reviewedAt: nullable(platformInteger), ...timestamps })
        && ordered(v) && reviewValid(v));
}
function reviewValid(v) {
    return v.approval === 'pending' ? v.reviewedBy === null && v.reviewedAt === null
        : v.reviewedBy !== null && v.reviewedAt !== null && v.reviewedAt >= v.createdAt && v.reviewedAt <= v.updatedAt;
}
export function parsePlatformInstance(value) {
    return parse(value, v => exact(v, { schemaVersion: literal, hostId: host, publicKey, hostKeyFingerprint: digest,
        displayName: text(80), description: text(512, true), osVersion: text(128), dshVersion: text(128), bridgeVersion: text(128),
        approval, status, hostEpoch: positive, mode: nullable(enumOf(['exclusive', 'shared'])), exclusiveOwnerAccountId: nullable(account),
        desiredRevision: platformInteger, appliedRevision: platformInteger, policyIssuedAt: nullable(platformInteger), policyExpiresAt: nullable(platformInteger),
        pendingModeOperationId: nullable(id('op_')), ...timestamps }) && instanceValid(v));
}
function instanceValid(v) {
    return ordered(v) && v.appliedRevision <= v.desiredRevision
        && (v.mode === 'exclusive' ? v.exclusiveOwnerAccountId !== null : v.exclusiveOwnerAccountId === null)
        && (v.mode === null ? v.appliedRevision === 0 && v.policyIssuedAt === null && v.policyExpiresAt === null
            : v.appliedRevision > 0 && v.policyIssuedAt !== null && v.policyExpiresAt !== null
                && v.policyExpiresAt > v.policyIssuedAt && v.policyExpiresAt - v.policyIssuedAt <= PLATFORM_MAX_LIFETIME_MS);
}
export function parsePlatformInstancePresence(value) {
    return parse(value, item => exact(item, {
        hostId: host,
        state: enumOf(['online', 'offline']),
        validForMs: ms => positive(ms) && ms <= PLATFORM_INSTANCE_PRESENCE_MS,
    }));
}
export function parsePlatformBusinessConnectResponse(value) {
    return parse(value, v => {
        if (!v || typeof v !== 'object' || Array.isArray(v))
            return false;
        const rec = v;
        const hasServerTime = rec.serverTime !== undefined;
        if (hasServerTime && !(typeof rec.serverTime === 'number' && Number.isSafeInteger(rec.serverTime) && rec.serverTime > 0))
            return false;
        const base = hasServerTime ? Object.fromEntries(Object.entries(rec).filter(([k]) => k !== 'serverTime')) : rec;
        if (!exact(base, {
            schemaVersion: literal,
            binding: b => parsePlatformBusinessBinding(b) !== null,
            lease: l => {
                const signed = parsePlatformSigned(l);
                return signed !== null && signed.purpose === 'business-lease' && parseBusinessLease(signed.payload) !== null;
            },
            presence: nullable(p => parsePlatformInstancePresence(p) !== null),
        }))
            return false;
        const response = v;
        if (response.lease.payload.hostId !== response.binding.hostId
            || response.lease.payload.accountId !== response.binding.accountId
            || response.lease.payload.registrationId !== response.binding.registrationId
            || response.lease.payload.deviceId !== response.binding.deviceId
            || response.lease.payload.deviceKeyFingerprint !== response.binding.deviceKeyFingerprint)
            return false;
        if (response.presence !== null && response.presence.hostId !== response.binding.hostId)
            return false;
        return true;
    });
}
export function parsePlatformComputerDirectory(value) {
    return parse(value, v => {
        if (!exact(v, { schemaVersion: literal, rows: Array.isArray, presence: Array.isArray }))
            return false;
        const { rows, presence } = v;
        const hostIds = new Set();
        for (const row of rows) {
            if (!parsePlatformInstance(row) || hostIds.has(row.hostId))
                return false;
            hostIds.add(row.hostId);
        }
        for (const item of presence) {
            if (!exact(item, { hostId: host, state: enumOf(['online', 'offline']),
                validForMs: ms => positive(ms) && ms <= PLATFORM_INSTANCE_PRESENCE_MS })
                || !hostIds.delete(item.hostId))
                return false;
        }
        return true;
    });
}
export function parseInstanceMembership(value) {
    return parse(value, v => exact(v, { schemaVersion: literal, accountId: account, hostId: host, status, membershipEpoch: positive, ...timestamps })
        && ordered(v));
}
export function parsePhoneInstanceGrant(value) {
    return parse(value, v => exact(v, { schemaVersion: literal, accountId: account, registrationId: registration, hostId: host, status, grantEpoch: positive, ...timestamps })
        && ordered(v));
}
export function parseLoginSession(value) {
    return parse(value, v => exact(v, { schemaVersion: literal, loginSessionId: id('ls_'), accountId: account, clientType: enumOf(['web', 'app']),
        deviceKeyFingerprint: nullable(digest), accessTokenHash: digest, refreshTokenHash: nullable(digest), rotation: positive,
        previousRefreshTokenHash: nullable(digest), previousRefreshValidUntil: nullable(platformInteger),
        createdAt: platformInteger, lastActiveAt: platformInteger, accessExpiresAt: platformInteger, absoluteExpiresAt: platformInteger,
        revokedAt: nullable(platformInteger) }) && loginValid(v));
}
function loginValid(v) {
    if (v.lastActiveAt < v.createdAt || v.lastActiveAt >= v.absoluteExpiresAt
        || v.accessExpiresAt <= v.createdAt || v.accessExpiresAt > v.absoluteExpiresAt
        || (v.revokedAt !== null && v.revokedAt < v.createdAt))
        return false;
    if (v.clientType === 'web')
        return v.absoluteExpiresAt === v.createdAt + PLATFORM_WEB_ABSOLUTE_MS
            && v.deviceKeyFingerprint === null && v.refreshTokenHash === null && v.previousRefreshTokenHash === null
            && v.previousRefreshValidUntil === null && v.accessExpiresAt <= Math.min(v.lastActiveAt + PLATFORM_WEB_IDLE_MS, v.absoluteExpiresAt);
    return v.absoluteExpiresAt === v.createdAt + PLATFORM_APP_ABSOLUTE_MS && v.deviceKeyFingerprint !== null && v.refreshTokenHash !== null
        && v.accessExpiresAt <= Math.min(v.lastActiveAt + PLATFORM_APP_ACCESS_MS, v.absoluteExpiresAt)
        && (v.previousRefreshTokenHash === null ? v.previousRefreshValidUntil === null
            : v.previousRefreshValidUntil !== null && v.previousRefreshValidUntil <= Math.min(v.lastActiveAt + PLATFORM_REFRESH_RETRY_MS, v.absoluteExpiresAt)
                && v.previousRefreshValidUntil >= v.lastActiveAt);
}
export function parseOneTimeCredential(value) {
    return parse(value, v => exact(v, { schemaVersion: literal, credentialId: id('cred_'), accountId: account,
        purpose: enumOf(['activate', 'password-reset', 'local-recovery']), tokenHash: digest, issuedAt: platformInteger, expiresAt: platformInteger,
        consumedAt: nullable(platformInteger), invalidatedAt: nullable(platformInteger) }) && credentialValid(v));
}
function credentialValid(v) {
    return v.expiresAt === v.issuedAt + (v.purpose === 'activate' ? 86_400_000 : 1_800_000)
        && (v.consumedAt === null || v.consumedAt >= v.issuedAt && v.consumedAt < v.expiresAt)
        && (v.invalidatedAt === null || v.invalidatedAt >= v.issuedAt)
        && !(v.consumedAt !== null && v.invalidatedAt !== null);
}
