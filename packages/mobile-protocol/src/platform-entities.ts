/** Phase A centre/local storage contracts. Never serialize secret-bearing records as API views. */
import {
  isPlatformBase64url,
  parseBusinessLease,
  parsePlatformBusinessBinding,
  parsePlatformSigned,
  platformExact,
  platformInteger,
  PLATFORM_MAX_LIFETIME_MS,
  type PlatformApproval,
  type PlatformBusinessBinding,
  type PlatformMode,
  type PlatformRole,
  type PlatformSigned,
  type PlatformStatus,
} from './platform.ts';
import { platformParseData } from './platform-data.ts';

export const PLATFORM_WEB_IDLE_MS = 1_800_000;
export const PLATFORM_WEB_ABSOLUTE_MS = 43_200_000;
export const PLATFORM_APP_ACCESS_MS = 900_000;
export const PLATFORM_APP_ABSOLUTE_MS = 2_592_000_000;
export const PLATFORM_REFRESH_RETRY_MS = 30_000;
export interface PlatformUser {
  schemaVersion: 1; accountId: string; username: string; displayName: string;
  role: PlatformRole; status: 'invited' | 'active' | 'disabled'; accountEpoch: number;
  passwordHash: string | null; createdAt: number; updatedAt: number;
}
export interface PhoneRegistration {
  schemaVersion: 1; registrationId: string; accountId: string; deviceId: string;
  publicKey: string; deviceKeyFingerprint: string; approval: PlatformApproval; status: PlatformStatus;
  registrationEpoch: number; reviewedBy: string | null; reviewedAt: number | null; createdAt: number; updatedAt: number;
}
export interface PlatformInstance {
  schemaVersion: 1; hostId: string; publicKey: string; hostKeyFingerprint: string;
  displayName: string; description: string; osVersion: string; dshVersion: string; bridgeVersion: string;
  approval: PlatformApproval; status: PlatformStatus; hostEpoch: number;
  /** null until a complete inventory and global creation fence confirm initial activation. */
  mode: PlatformMode | null; exclusiveOwnerAccountId: string | null;
  desiredRevision: number; appliedRevision: number; policyIssuedAt: number | null; policyExpiresAt: number | null;
  pendingModeOperationId: string | null; createdAt: number; updatedAt: number;
}
export const PLATFORM_INSTANCE_PRESENCE_HEADER = 'x-platform-instance-presence';
export const PLATFORM_INSTANCE_PRESENCE_VERSION = '1';
export const PLATFORM_INSTANCE_PRESENCE_MS = 60_000;

export interface PlatformInstancePresence {
  hostId: string;
  state: 'online' | 'offline';
  /** Remaining validity at response construction. An omitted host has unknown presence. */
  validForMs: number;
}

export interface PlatformComputerDirectory {
  schemaVersion: 1;
  rows: readonly PlatformInstance[];
  presence: readonly PlatformInstancePresence[];
}

export interface PlatformBusinessConnectResponse {
  schemaVersion: 1;
  serverTime?: number;
  binding: PlatformBusinessBinding;
  lease: PlatformSigned<'business-lease'>;
  presence: PlatformInstancePresence | null;
}

export interface InstanceMembership {
  schemaVersion: 1; accountId: string; hostId: string; status: PlatformStatus;
  membershipEpoch: number; createdAt: number; updatedAt: number;
}
export interface PhoneInstanceGrant {
  schemaVersion: 1; accountId: string; registrationId: string; hostId: string; status: PlatformStatus;
  grantEpoch: number; createdAt: number; updatedAt: number;
}
export interface LoginSession {
  schemaVersion: 1; loginSessionId: string; accountId: string; clientType: 'web' | 'app';
  deviceKeyFingerprint: string | null; accessTokenHash: string; refreshTokenHash: string | null;
  rotation: number; previousRefreshTokenHash: string | null; previousRefreshValidUntil: number | null;
  createdAt: number; lastActiveAt: number; accessExpiresAt: number; absoluteExpiresAt: number; revokedAt: number | null;
}
export interface OneTimeCredential {
  schemaVersion: 1; credentialId: string; accountId: string; purpose: 'activate' | 'password-reset' | 'local-recovery';
  tokenHash: string; issuedAt: number; expiresAt: number; consumedAt: number | null; invalidatedAt: number | null;
}

type Check = (value: unknown) => boolean;
const exact = platformExact;
const literal: Check = v => v === 1;
const enumOf = (values: readonly string[]): Check => v => typeof v === 'string' && values.includes(v);
const nullable = (check: Check): Check => v => v === null || check(v);
const id = (prefix: string): Check => v => typeof v === 'string' && v.startsWith(prefix) && isPlatformBase64url(v.slice(prefix.length), 16);
const account = id('acc_'); const registration = id('reg_');
const host: Check = v => typeof v === 'string' && /^h_[0-9a-f]{32}$/.test(v);
const device: Check = v => typeof v === 'string' && /^d_[0-9a-f]{32}$/.test(v);
const digest: Check = v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const publicKey: Check = v => isPlatformBase64url(v, 32);
const positive: Check = v => platformInteger(v) && (v as number) > 0;
const status = enumOf(['enabled', 'disabled', 'revoked']);
const approval = enumOf(['pending', 'approved', 'rejected']);
const text = (max: number, empty = false): Check => v => typeof v === 'string' && v.trim() === v
  && (empty || v.length > 0) && [...v].length <= max && !/[\u0000-\u001f\u007f-\u009f]/u.test(v)
  && !/[\ud800-\udfff]/u.test(v);
const timestamps = { createdAt: platformInteger, updatedAt: platformInteger };
const ordered = (v: { createdAt: number; updatedAt: number }) => v.updatedAt >= v.createdAt;
function parse<T>(value: unknown, check: Check): T | null {
  return platformParseData<T>(value, check);
}
export function parsePlatformUser(value: unknown): PlatformUser | null {
  return parse(value, v => exact(v, { schemaVersion: literal, accountId: account,
    username: x => typeof x === 'string' && /^[a-z0-9][a-z0-9._-]{2,63}$/.test(x), displayName: text(80),
    role: enumOf(['admin', 'user']), status: enumOf(['invited', 'active', 'disabled']), accountEpoch: positive,
    passwordHash: nullable(x => typeof x === 'string' && /^\$argon2id\$v=19\$m=65536,t=3,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/.test(x)), ...timestamps })
    && ordered(v as PlatformUser) && ((v as PlatformUser).status === 'invited' ? (v as PlatformUser).passwordHash === null
      : (v as PlatformUser).status !== 'active' || (v as PlatformUser).passwordHash !== null));
}
export function parsePhoneRegistration(value: unknown): PhoneRegistration | null {
  return parse(value, v => exact(v, { schemaVersion: literal, registrationId: registration, accountId: account, deviceId: device,
    publicKey, deviceKeyFingerprint: digest, approval, status, registrationEpoch: positive,
    reviewedBy: nullable(account), reviewedAt: nullable(platformInteger), ...timestamps })
    && ordered(v as PhoneRegistration) && reviewValid(v as PhoneRegistration));
}
function reviewValid(v: PhoneRegistration): boolean {
  return v.approval === 'pending' ? v.reviewedBy === null && v.reviewedAt === null
    : v.reviewedBy !== null && v.reviewedAt !== null && v.reviewedAt >= v.createdAt && v.reviewedAt <= v.updatedAt;
}
export function parsePlatformInstance(value: unknown): PlatformInstance | null {
  return parse(value, v => exact(v, { schemaVersion: literal, hostId: host, publicKey, hostKeyFingerprint: digest,
    displayName: text(80), description: text(512, true), osVersion: text(128), dshVersion: text(128), bridgeVersion: text(128),
    approval, status, hostEpoch: positive, mode: nullable(enumOf(['exclusive', 'shared'])), exclusiveOwnerAccountId: nullable(account),
    desiredRevision: platformInteger, appliedRevision: platformInteger, policyIssuedAt: nullable(platformInteger), policyExpiresAt: nullable(platformInteger),
    pendingModeOperationId: nullable(id('op_')), ...timestamps }) && instanceValid(v as PlatformInstance));
}
function instanceValid(v: PlatformInstance): boolean {
  return ordered(v) && v.appliedRevision <= v.desiredRevision
    && (v.mode === 'exclusive' ? v.exclusiveOwnerAccountId !== null : v.exclusiveOwnerAccountId === null)
    && (v.mode === null ? v.appliedRevision === 0 && v.policyIssuedAt === null && v.policyExpiresAt === null
      : v.appliedRevision > 0 && v.policyIssuedAt !== null && v.policyExpiresAt !== null
        && v.policyExpiresAt > v.policyIssuedAt && v.policyExpiresAt - v.policyIssuedAt <= PLATFORM_MAX_LIFETIME_MS);
}
export function parsePlatformInstancePresence(value: unknown): PlatformInstancePresence | null {
  return parse(value, item => exact(item, {
    hostId: host,
    state: enumOf(['online', 'offline']),
    validForMs: ms => positive(ms) && (ms as number) <= PLATFORM_INSTANCE_PRESENCE_MS,
  }));
}

export function parsePlatformBusinessConnectResponse(value: unknown): PlatformBusinessConnectResponse | null {
  return parse(value, v => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    const rec = v as Record<string, unknown>;
    const hasServerTime = rec.serverTime !== undefined;
    if (hasServerTime && !(typeof rec.serverTime === 'number' && Number.isSafeInteger(rec.serverTime) && rec.serverTime > 0)) return false;
    const base = hasServerTime ? Object.fromEntries(Object.entries(rec).filter(([k]) => k !== 'serverTime')) : rec;
    if (!exact(base, {
      schemaVersion: literal,
      binding: b => parsePlatformBusinessBinding(b) !== null,
      lease: l => {
        const signed = parsePlatformSigned(l);
        return signed !== null && signed.purpose === 'business-lease' && parseBusinessLease(signed.payload) !== null;
      },
      presence: nullable(p => parsePlatformInstancePresence(p) !== null),
    })) return false;
    const response = v as PlatformBusinessConnectResponse;
    if (response.lease.payload.hostId !== response.binding.hostId
      || response.lease.payload.accountId !== response.binding.accountId
      || response.lease.payload.registrationId !== response.binding.registrationId
      || response.lease.payload.deviceId !== response.binding.deviceId
      || response.lease.payload.deviceKeyFingerprint !== response.binding.deviceKeyFingerprint) return false;
    if (response.presence !== null && response.presence.hostId !== response.binding.hostId) return false;
    return true;
  });
}

export function parsePlatformComputerDirectory(value: unknown): PlatformComputerDirectory | null {
  return parse(value, v => {
    if (!exact(v, { schemaVersion: literal, rows: Array.isArray, presence: Array.isArray })) return false;
    const { rows, presence } = v as PlatformComputerDirectory;
    const hostIds = new Set<string>();
    for (const row of rows) {
      if (!parsePlatformInstance(row) || hostIds.has(row.hostId)) return false;
      hostIds.add(row.hostId);
    }
    for (const item of presence) {
      if (!exact(item, { hostId: host, state: enumOf(['online', 'offline']),
        validForMs: ms => positive(ms) && (ms as number) <= PLATFORM_INSTANCE_PRESENCE_MS })
        || !hostIds.delete(item.hostId)) return false;
    }
    return true;
  });
}
export function parseInstanceMembership(value: unknown): InstanceMembership | null {
  return parse(value, v => exact(v, { schemaVersion: literal, accountId: account, hostId: host, status, membershipEpoch: positive, ...timestamps })
    && ordered(v as InstanceMembership));
}
export function parsePhoneInstanceGrant(value: unknown): PhoneInstanceGrant | null {
  return parse(value, v => exact(v, { schemaVersion: literal, accountId: account, registrationId: registration, hostId: host, status, grantEpoch: positive, ...timestamps })
    && ordered(v as PhoneInstanceGrant));
}
export function parseLoginSession(value: unknown): LoginSession | null {
  return parse(value, v => exact(v, { schemaVersion: literal, loginSessionId: id('ls_'), accountId: account, clientType: enumOf(['web', 'app']),
    deviceKeyFingerprint: nullable(digest), accessTokenHash: digest, refreshTokenHash: nullable(digest), rotation: positive,
    previousRefreshTokenHash: nullable(digest), previousRefreshValidUntil: nullable(platformInteger),
    createdAt: platformInteger, lastActiveAt: platformInteger, accessExpiresAt: platformInteger, absoluteExpiresAt: platformInteger,
    revokedAt: nullable(platformInteger) }) && loginValid(v as LoginSession));
}
function loginValid(v: LoginSession): boolean {
  if (v.lastActiveAt < v.createdAt || v.lastActiveAt >= v.absoluteExpiresAt
    || v.accessExpiresAt <= v.createdAt || v.accessExpiresAt > v.absoluteExpiresAt
    || (v.revokedAt !== null && v.revokedAt < v.createdAt)) return false;
  if (v.clientType === 'web') return v.absoluteExpiresAt === v.createdAt + PLATFORM_WEB_ABSOLUTE_MS
    && v.deviceKeyFingerprint === null && v.refreshTokenHash === null && v.previousRefreshTokenHash === null
    && v.previousRefreshValidUntil === null && v.accessExpiresAt <= Math.min(v.lastActiveAt + PLATFORM_WEB_IDLE_MS, v.absoluteExpiresAt);
  return v.absoluteExpiresAt === v.createdAt + PLATFORM_APP_ABSOLUTE_MS && v.deviceKeyFingerprint !== null && v.refreshTokenHash !== null
    && v.accessExpiresAt <= Math.min(v.lastActiveAt + PLATFORM_APP_ACCESS_MS, v.absoluteExpiresAt)
    && (v.previousRefreshTokenHash === null ? v.previousRefreshValidUntil === null
      : v.previousRefreshValidUntil !== null && v.previousRefreshValidUntil <= Math.min(v.lastActiveAt + PLATFORM_REFRESH_RETRY_MS, v.absoluteExpiresAt)
        && v.previousRefreshValidUntil >= v.lastActiveAt);
}
export function parseOneTimeCredential(value: unknown): OneTimeCredential | null {
  return parse(value, v => exact(v, { schemaVersion: literal, credentialId: id('cred_'), accountId: account,
    purpose: enumOf(['activate', 'password-reset', 'local-recovery']), tokenHash: digest, issuedAt: platformInteger, expiresAt: platformInteger,
    consumedAt: nullable(platformInteger), invalidatedAt: nullable(platformInteger) }) && credentialValid(v as OneTimeCredential));
}
function credentialValid(v: OneTimeCredential): boolean {
  return v.expiresAt === v.issuedAt + (v.purpose === 'activate' ? 86_400_000 : 1_800_000)
    && (v.consumedAt === null || v.consumedAt >= v.issuedAt && v.consumedAt < v.expiresAt)
    && (v.invalidatedAt === null || v.invalidatedAt >= v.issuedAt)
    && !(v.consumedAt !== null && v.invalidatedAt !== null);
}
