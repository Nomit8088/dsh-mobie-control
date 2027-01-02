/** Phase A contracts only: no transport, persistence, ACL execution or v1 fallback. */
import { platformParseData } from './platform-data.ts';
export const CAP_ACCOUNT_CONTEXT_V2 = 'account/context/v2' as const;
export const PLATFORM_SCHEMA_VERSION = 1 as const;
export const PLATFORM_OVERLAY_ENROLL_PATH = '/api/v1/overlay/enroll' as const;
export const PLATFORM_OVERLAY_NODES_PATH = '/api/v1/overlay/nodes' as const;
export const PLATFORM_BUSINESS_BINDINGS_PATH = '/api/v1/business-bindings' as const;
export const PLATFORM_BUSINESS_CONNECT_PATH = '/api/v1/business-connect' as const;
export interface PlatformBindingSubject extends PlatformSubject {
  platformId: string; platformOrigin: string; deviceKeyFingerprint: string;
}
export interface PlatformBusinessBinding extends PlatformBindingSubject {
  bindingId: string; socketUrl: string; tlsSpkiSha256B64: string;
  hostPublicKey: string; hostKeyFingerprint: string; expiresAt: number;
  iroh?: { readonly endpointId: string; readonly relayUrl?: string; readonly directAddrs?: readonly string[] };
}
/** Domain-separated tuple. Consumers hash its UTF-8 bytes with SHA-256. */
export function platformBindingIdInput(s: PlatformBindingSubject): string {
  return JSON.stringify(['dsh-mobile/platform-binding/v1', s.platformId, s.platformOrigin, s.hostId,
    s.accountId, s.registrationId, s.deviceId, s.deviceKeyFingerprint]);
}
export function platformBindingIdFromDigest(hex: string): string {
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error('invalid binding digest');
  return `b_${hex.slice(0, 32)}`;
}
export const PLATFORM_MAX_LIFETIME_MS = 86_400_000;
export const BOT_DSH_LEASE_MAX_MS = 25_000;
export const PLATFORM_CLOCK_TOLERANCE_MS = 5_000;
export const PLATFORM_REPLAY_RETENTION_MS = 300_000;
export const PLATFORM_CHALLENGE_LIFETIME_MS = 60_000;
export const PLATFORM_KEY_PREPUBLISH_MS = 86_400_000;
export const PLATFORM_MAX_SIGNED_BYTES = 1_048_576;
export const PLATFORM_MAX_HTTP_BODY_BYTES = 65_536;
export const PLATFORM_MAX_MEMBERS = 1_000;
export const PLATFORM_MAX_GRANTS = 10_000;
export const PLATFORM_MAX_REVOCATIONS = 10_000;
export const PLATFORM_ERROR_CODES = [
  'request/invalid', 'request/too-large', 'auth/invalid', 'auth/expired', 'auth/purpose', 'auth/audience',
  'auth/issuer', 'auth/unknown-kid', 'auth/replay', 'auth/time-untrusted',
  'trust/rollback', 'trust/key-conflict', 'trust/stale', 'trust/signature', 'auth/key-revoked', 'permission/denied', 'device/not-approved',
  'resource/not-found', 'revision/conflict', 'operation/conflict', 'instance/mode-blocked',
  'account/last-admin', 'rate/limited', 'authority/unavailable', 'authority/signing-unavailable',
  'overlay/already-enrolled', 'overlay/mismatch', 'overlay/unavailable',
] as const;
export type PlatformErrorCode = typeof PLATFORM_ERROR_CODES[number];
export type PlatformResult<T> = { ok: true; value: T } | { ok: false; error: PlatformErrorCode };
export type PlatformMode = 'exclusive' | 'shared';
export type PlatformRole = 'admin' | 'user';
export type PlatformStatus = 'enabled' | 'disabled' | 'revoked';
export type PlatformUserStatus = 'active' | 'disabled';
export type PlatformApproval = 'pending' | 'approved' | 'rejected';
/** Each counter belongs to its subject. Compare equality per component, never sum/max. */
export interface PlatformAuthEpoch { account: number; host: number; registration: number; membership: number; grant: number }
export interface PlatformSubject { accountId: string; hostId: string; registrationId: string; deviceId: string }
export interface Principal extends PlatformSubject {
  schemaVersion: 1; loginSessionId: string; leaseId: string; bindingId: string;
  deviceKeyFingerprint: string; authEpoch: PlatformAuthEpoch; policyRevision: number;
}
export interface BusinessLease extends PlatformSubject {
  schemaVersion: 1; leaseId: string; loginSessionId: string; deviceKeyFingerprint: string;
  authEpoch: PlatformAuthEpoch; policyRevision: number;
  issuedAt: number; expiresAt: number; loginAbsoluteExpiresAt: number;
}
export interface LoginRevocation {
  schemaVersion: 1; hostId: string; accountId: string; loginSessionId: string; operationId: string; revokedAt: number;
  maxIssuedLeaseExpiresAt: number; retainUntil: number;
}
export interface PlatformMember { accountId: string; status: PlatformStatus; membershipEpoch: number }
export interface PlatformPhoneGrant extends PlatformSubject { status: PlatformStatus; grantEpoch: number }
export interface BotDshAuthEpoch { account: number; host: number; membership: number; node: number }
export interface BotDshConfigPolicy {
  mandatory: boolean;
  revision: number;
}
export interface BotDshHostGrant {
  accountId: string; nodeId: string; nodePublicKey: string; nodeKeyFingerprint: string;
  grantEpoch: number; authEpoch: BotDshAuthEpoch;
  configPolicy?: BotDshConfigPolicy;
}
export interface BotDshLease {
  schemaVersion: 1; leaseId: string; accountId: string; nodeId: string; nodeKeyFingerprint: string;
  hostId: string; hostPublicKey: string; authEpoch: BotDshAuthEpoch; botHostGrantEpoch: number; policyRevision?: number;
  issuedAt: number; expiresAt: number;
}
export interface BotDshConfigLease {
  schemaVersion: 1; leaseId: string; pairedLeaseId: string; pairedLeaseDigest: string;
  accountId: string; nodeId: string; nodeKeyFingerprint: string; botId: string;
  hostId: string; hostPublicKey: string; route: 'ordinary' | 'personal';
  authEpoch: BotDshAuthEpoch; botHostGrantEpoch: number; policyRevision: number;
  allowedMethods: ('dispatch/catalog' | 'dispatch/open' | 'dispatch/send' | 'dispatch/inspect')[];
  enforcementMode: 'mandatory' | 'optional';
  issuedAt: number; expiresAt: number;
}
export interface PlatformSubjectEpoch extends PlatformSubject {
  authEpoch: PlatformAuthEpoch; accountStatus: PlatformUserStatus;
  registrationStatus: PlatformStatus; registrationApproval: PlatformApproval;
}
/** Complete effective state. Pending target mode is deliberately absent. */
export interface HostPolicySnapshot {
  schemaVersion: 1; hostId: string; policyRevision: number; mode: PlatformMode;
  hostEpoch: number; hostStatus: PlatformStatus; hostApproval: PlatformApproval; exclusiveOwnerAccountId: string | null;
  issuedAt: number; expiresAt: number; members: PlatformMember[]; phoneGrants: PlatformPhoneGrant[];
  subjectEpochs: PlatformSubjectEpoch[]; revokedLoginSessions: LoginRevocation[];
  /** Present only for a signed policy granting the complete fixed-owner history domain. */
  fixedOwnerDomainId?: string;
  /** Omitted for hosts with no active Bot dispatch grants. */
  botHostGrants?: BotDshHostGrant[];
}
export const CONTROL_OPERATION_TYPES = [
  'user.profile.set', 'user.status.set', 'user.role.set', 'registration.approval.set',
  'registration.status.set', 'instance.approval.set', 'instance.status.set',
  'instance.member.set', 'instance.phone-grant.set', 'instance.mode.set', 'session.owner.assign',
] as const;
export type ControlOperationType = typeof CONTROL_OPERATION_TYPES[number];
export type OperationStatus = 'submitted' | 'pending_sync' | 'applying' | 'applied' | 'blocked' | 'failed' | 'unknown';
export interface ControlPayloads {
  'user.profile.set': { accountId: string; displayName: string };
  'user.status.set': { accountId: string; status: PlatformUserStatus };
  'user.role.set': { accountId: string; role: PlatformRole };
  'registration.approval.set': { registrationId: string; approved: boolean };
  'registration.status.set': { registrationId: string; status: PlatformStatus };
  'instance.approval.set': { hostId: string; approved: boolean };
  'instance.status.set': { hostId: string; status: PlatformStatus };
  'instance.member.set': { hostId: string; accountId: string; status: PlatformStatus };
  'instance.phone-grant.set': PlatformSubject & { status: PlatformStatus };
  'instance.mode.set': { hostId: string } & ({ mode: 'exclusive'; exclusiveOwnerAccountId: string } | { mode: 'shared'; exclusiveOwnerAccountId: null });
  'session.owner.assign': { hostId: string; sessionId: string; ownerAccountId: string; expectedAclRevision?: number };
}
export type ControlOperation = { [K in ControlOperationType]: {
  schemaVersion: 1; operationId: string; type: K; payload: ControlPayloads[K];
  status: OperationStatus; requestedBy: string; requestedAt: number; updatedAt: number;
  expectedRevision: number; desiredRevision: number; resultRevision: number | null;
  controlCursor: number; payloadHash: string; lastReconciledAt: number | null; error: PlatformErrorCode | null;
} }[ControlOperationType];
export interface SessionAccess {
  schemaVersion: 1; hostId: string; sessionId: string; ownerAccountId: string | null;
  visibility: 'private' | 'shared'; sharedWithAccountIds: string[]; aclRevision: number;
}
export interface BusinessOperation {
  schemaVersion: 1; operationId: string; hostId: string; accountId: string;
  type: 'session.create' | 'session.fork'; sourceSessionId: string | null;
  /** Canonical request bytes' SHA-256, not an arbitrary client supplied comparison key. */
  requestDigest: string; principal: Principal; admittedPolicyRevision: number; sourceAclRevision: number | null;
  status: 'intent' | 'host_dispatched' | 'host_recorded' | 'committed' | 'failed' | 'unknown';
  evidence: { requestId: string | null; messageId: string | null; sequence: number | null };
  sessionId: string | null; createdAt: number; updatedAt: number;
}
export interface AccountContextV2 {
  schemaVersion: 1; version: 2; capability: typeof CAP_ACCOUNT_CONTEXT_V2; principal: Principal;
  account: { accountId: string; displayName: string };
  scope: { accountId: string; hostId: string; registrationId: string; bindingId: string };
  mode: PlatformMode; actions: ('session.read' | 'session.create' | 'session.fork' | 'session.share')[];
  leaseExpiresAt: number; policyExpiresAt: number;
}
export type PlatformAudience = { kind: 'host'; hostId: string } | { kind: 'device'; deviceId: string } | { kind: 'platform'; platformId: string };
export type PlatformProofPurpose = 'app-login' | 'app-refresh' | 'app-register' | 'lease-request' | 'business-handshake' | 'host-register' | 'host-control' | 'host-control-ack' | 'session-share';
export interface PlatformChallenge {
  schemaVersion: 1; challengeId: string; nonce: string; purpose: PlatformProofPurpose;
  issuer: string; audience: PlatformAudience; subject: PlatformSubject | null;
  origin: string; method: 'POST' | 'GET'; path: string; bodyDigest: string; connectionNonce: string | null;
  loginSessionId: string | null; leaseId: string | null; bindingId: string | null;
  issuedAt: number; expiresAt: number;
}
export interface PlatformProof { schemaVersion: 1; challenge: PlatformChallenge; keyFingerprint: string }
export interface PlatformTimeRequest {
  schemaVersion: 1; challengeId: string; nonce: string; origin: string; audience: PlatformAudience;
}
/** Independent authority signature; request has no trusted-time prerequisite. */
export interface PlatformTimeResponse {
  schemaVersion: 1; request: PlatformTimeRequest; serverTime: number; issuedAt: number; expiresAt: number;
}
export const PLATFORM_SHARE_RECEIPT_LIFETIME_MS = 60_000;
export interface SessionShareReceipt {
  schemaVersion: 1; operationId: string; hostId: string; sessionId: string; ownerAccountId: string;
  sharedWithDigest: string; expectedAclRevision: number; nonce: string; issuedAt: number; expiresAt: number;
}
export interface PlatformPayloads {
  'business-lease': BusinessLease; 'host-policy': HostPolicySnapshot; 'login-revocation': LoginRevocation;
  'app-proof': PlatformProof; 'host-proof': PlatformProof;
  'platform-time': PlatformTimeResponse; 'session-share-receipt': SessionShareReceipt;
  'bot-dsh-lease': BotDshLease; 'bot-dsh-config-lease': BotDshConfigLease;
}
export type PlatformPurpose = keyof PlatformPayloads;
export type PlatformSigned<T extends PlatformPurpose = PlatformPurpose> = T extends PlatformPurpose ? {
  schemaVersion: 1; purpose: T; issuer: string; audience: PlatformAudience; kid: string;
  payload: PlatformPayloads[T]; signature: string;
} : never;

// All wire objects are exact plain own-data records. Parsed values are fresh copies.
type Check = (value: unknown) => boolean;
const record = (value: unknown): value is Record<string, unknown> => {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};
export function platformExact(value: unknown, fields: Record<string, Check>): boolean {
  if (!record(value)) return false;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== Object.keys(fields).length) return false;
  if (!keys.every(key => typeof key === 'string' && Object.hasOwn(fields, key)
    && Object.getOwnPropertyDescriptor(value, key)?.enumerable === true
    && Object.hasOwn(Object.getOwnPropertyDescriptor(value, key)!, 'value'))) return false;
  return (keys as string[]).every(key => fields[key]!(Object.getOwnPropertyDescriptor(value, key)!.value));
}
export const platformInteger: Check = v => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && !Object.is(v, -0);
const literal = <T extends string | number | boolean>(v: T): Check => value => value === v;
const oneOf = (values: readonly string[]): Check => v => typeof v === 'string' && values.includes(v);
const nullable = (check: Check): Check => v => v === null || check(v);
const text: Check = v => typeof v === 'string' && v.length > 0 && v.length <= 512 && !/[\p{Cc}\p{Cs}]/u.test(v);
export function isPlatformBase64url(value: unknown, bytes: number): value is string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value) || value.length !== Math.ceil(bytes * 8 / 6)) return false;
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const last = alphabet.indexOf(value.at(-1)!);
  return bytes % 3 === 0 || (bytes % 3 === 1 ? (last & 15) === 0 : (last & 3) === 0);
}
const id = (prefix: string): Check => v => typeof v === 'string' && v.startsWith(prefix) && isPlatformBase64url(v.slice(prefix.length), 16);
const account = id('acc_'); const registration = id('reg_'); const login = id('ls_'); const lease = id('lease_');
const host: Check = v => typeof v === 'string' && /^h_[0-9a-f]{32}$/.test(v);
export const isBotNodeId = (v: unknown): v is string => typeof v === 'string' && /^bn_[0-9a-f]{32}$/.test(v);
const device: Check = v => typeof v === 'string' && /^d_[0-9a-f]{32}$/.test(v);
const binding: Check = v => typeof v === 'string' && /^b_[0-9a-f]{32}$/.test(v);
const fingerprint: Check = v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const mode = oneOf(['exclusive', 'shared']); const role = oneOf(['admin', 'user']);
const status = oneOf(['enabled', 'disabled', 'revoked']); const userStatus = oneOf(['active', 'disabled']);
const approval = oneOf(['pending', 'approved', 'rejected']);
const displayName: Check = v => text(v) && (v as string).trim() === v && [...(v as string)].length <= 80;
const positive: Check = v => platformInteger(v) && (v as number) > 0;
const epoch: Check = v => platformExact(v, { account: positive, host: positive, registration: positive, membership: positive, grant: positive });
const subject = { accountId: account, hostId: host, registrationId: registration, deviceId: device };
const array = <T = string>(check: Check, key?: (v: T) => string, max = 10_000): Check => value => {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype
    || value.length > max || Reflect.ownKeys(value).length !== value.length + 1) return false;
  const seen = new Set<string>();
  for (let i = 0; i < value.length; i++) {
    const d = Object.getOwnPropertyDescriptor(value, String(i));
    if (!d || !Object.hasOwn(d, 'value') || !d.enumerable || !check(d.value)) return false;
    if (key) { const k = key(d.value); if (seen.has(k)) return false; seen.add(k); }
  }
  return true;
};
const subjectKey = (v: PlatformSubject) => [v.accountId, v.hostId, v.registrationId, v.deviceId].join(':');
const lifetime = (v: unknown, max = PLATFORM_MAX_LIFETIME_MS) => {
  const p = v as { issuedAt: number; expiresAt: number };
  return p.expiresAt > p.issuedAt && p.expiresAt - p.issuedAt <= max;
};
const parse = <T>(check: Check, value: unknown): T | null => {
  return platformParseData<T>(value, check);
};
const principal: Check = v => platformExact(v, { schemaVersion: literal(1), ...subject, loginSessionId: login, leaseId: lease,
  bindingId: binding, deviceKeyFingerprint: fingerprint, authEpoch: epoch, policyRevision: positive });
const businessLease: Check = v => platformExact(v, { schemaVersion: literal(1), ...subject, leaseId: lease, loginSessionId: login,
  deviceKeyFingerprint: fingerprint, authEpoch: epoch, policyRevision: positive, issuedAt: platformInteger,
  expiresAt: platformInteger, loginAbsoluteExpiresAt: platformInteger }) && lifetime(v)
  && Number.isSafeInteger((v as BusinessLease).issuedAt + PLATFORM_MAX_LIFETIME_MS)
  // Upper bound only: the issuer may shorten a lease, never extend it past the login.
  && (v as BusinessLease).expiresAt <= Math.min((v as BusinessLease).issuedAt + PLATFORM_MAX_LIFETIME_MS, (v as BusinessLease).loginAbsoluteExpiresAt);
const revocation: Check = v => platformExact(v, { schemaVersion: literal(1), hostId: host, accountId: account, operationId: id('op_'),
  loginSessionId: login, revokedAt: platformInteger, maxIssuedLeaseExpiresAt: platformInteger, retainUntil: platformInteger })
  && (v as LoginRevocation).retainUntil >= Math.max((v as LoginRevocation).maxIssuedLeaseExpiresAt, (v as LoginRevocation).revokedAt) + PLATFORM_REPLAY_RETENTION_MS;
const member: Check = v => platformExact(v, { accountId: account, status, membershipEpoch: positive });
const phoneGrant: Check = v => platformExact(v, { ...subject, status, grantEpoch: positive });
const subjectEpoch: Check = v => platformExact(v, { ...subject, authEpoch: epoch, accountStatus: userStatus, registrationStatus: status, registrationApproval: approval });
const botDshEpoch: Check = v => platformExact(v, { account: positive, host: positive, membership: positive, node: positive });
const publicKey: Check = v => isPlatformBase64url(v, 32);
const botDshConfigPolicy: Check = v => platformExact(v, { mandatory: oneOfBoolean, revision: positive });
const botDshGrant: Check = v => platformExact(v, { accountId: account, nodeId: isBotNodeId, nodePublicKey: publicKey,
  nodeKeyFingerprint: fingerprint, grantEpoch: positive, authEpoch: botDshEpoch,
  ...(record(v) && Object.hasOwn(v, 'configPolicy') ? { configPolicy: botDshConfigPolicy } : {}) });
const botDshLease: Check = v => platformExact(v, { schemaVersion: literal(1), leaseId: lease, accountId: account, hostId: host,
  nodeId: isBotNodeId, nodeKeyFingerprint: fingerprint, hostPublicKey: publicKey, authEpoch: botDshEpoch,
  botHostGrantEpoch: positive,
  ...(record(v) && Object.hasOwn(v, 'policyRevision') ? { policyRevision: positive } : {}),
  issuedAt: platformInteger, expiresAt: platformInteger }) && lifetime(v, BOT_DSH_LEASE_MAX_MS);
const botDshConfigMethod = oneOf(['dispatch/catalog', 'dispatch/open', 'dispatch/send', 'dispatch/inspect']);
const botDshConfigLease: Check = v => platformExact(v, { schemaVersion: literal(1), leaseId: lease, pairedLeaseId: lease,
  pairedLeaseDigest: fingerprint, accountId: account, nodeId: isBotNodeId, nodeKeyFingerprint: fingerprint,
  botId: idToken => typeof idToken === 'string' && /^[\w.:@+-]{1,256}$/.test(idToken),
  hostId: host, hostPublicKey: publicKey, route: oneOf(['ordinary', 'personal']),
  authEpoch: botDshEpoch, botHostGrantEpoch: positive, policyRevision: positive,
  allowedMethods: array(botDshConfigMethod, m => m, 4),
  enforcementMode: oneOf(['mandatory', 'optional']),
  issuedAt: platformInteger, expiresAt: platformInteger })
  && lifetime(v, BOT_DSH_LEASE_MAX_MS) && (v as BotDshConfigLease).allowedMethods.length > 0;
const policy: Check = v => platformExact(v, { schemaVersion: literal(1), hostId: host, policyRevision: positive, mode,
  ...(record(v) && Object.hasOwn(v, 'fixedOwnerDomainId') ? { fixedOwnerDomainId: fingerprint } : {}),
  ...(record(v) && Object.hasOwn(v, 'botHostGrants') ? { botHostGrants: array<BotDshHostGrant>(botDshGrant, g => g.nodeId, PLATFORM_MAX_GRANTS) } : {}),
  hostEpoch: positive, hostStatus: status, hostApproval: approval, exclusiveOwnerAccountId: nullable(account),
  issuedAt: platformInteger, expiresAt: platformInteger, members: array<PlatformMember>(member, v => v.accountId, PLATFORM_MAX_MEMBERS),
  phoneGrants: array(phoneGrant, subjectKey, PLATFORM_MAX_GRANTS), subjectEpochs: array(subjectEpoch, subjectKey, PLATFORM_MAX_GRANTS),
  revokedLoginSessions: array<LoginRevocation>(revocation, v => v.loginSessionId, PLATFORM_MAX_REVOCATIONS) }) && lifetime(v)
  && ((v as HostPolicySnapshot).mode === 'exclusive' ? (v as HostPolicySnapshot).exclusiveOwnerAccountId !== null : (v as HostPolicySnapshot).exclusiveOwnerAccountId === null)
  && (!(v as HostPolicySnapshot).fixedOwnerDomainId || ((v as HostPolicySnapshot).mode === 'exclusive'
    && (v as HostPolicySnapshot).members.every(m => m.accountId === (v as HostPolicySnapshot).exclusiveOwnerAccountId)
    && (v as HostPolicySnapshot).phoneGrants.every(g => g.accountId === (v as HostPolicySnapshot).exclusiveOwnerAccountId)
    && (v as HostPolicySnapshot).subjectEpochs.every(s => s.accountId === (v as HostPolicySnapshot).exclusiveOwnerAccountId)))
  && (v as HostPolicySnapshot).phoneGrants.every(g => g.hostId === (v as HostPolicySnapshot).hostId)
  && (v as HostPolicySnapshot).subjectEpochs.every(e => e.hostId === (v as HostPolicySnapshot).hostId && e.authEpoch.host === (v as HostPolicySnapshot).hostEpoch)
  && (v as HostPolicySnapshot).revokedLoginSessions.every(r => r.hostId === (v as HostPolicySnapshot).hostId)
  && checkBotDshPolicy(v as HostPolicySnapshot);

function checkBotDshPolicy(policy: HostPolicySnapshot): boolean {
  if (!policy.botHostGrants?.length) return true;
  if (policy.mode !== 'exclusive' || policy.hostApproval !== 'approved' || policy.hostStatus !== 'enabled') return false;
  const owner = policy.members.find(member => member.accountId === policy.exclusiveOwnerAccountId && member.status === 'enabled');
  return owner !== undefined && policy.botHostGrants.every(grant => grant.accountId === owner.accountId
    && grant.authEpoch.host === policy.hostEpoch && grant.authEpoch.membership === owner.membershipEpoch);
}
const payloadChecks: { [K in ControlOperationType]: Check } = {
  'user.profile.set': v => platformExact(v, { accountId: account, displayName }),
  'user.status.set': v => platformExact(v, { accountId: account, status: userStatus }),
  'user.role.set': v => platformExact(v, { accountId: account, role }),
  'registration.approval.set': v => platformExact(v, { registrationId: registration, approved: oneOfBoolean }),
  'registration.status.set': v => platformExact(v, { registrationId: registration, status }),
  'instance.approval.set': v => platformExact(v, { hostId: host, approved: oneOfBoolean }),
  'instance.status.set': v => platformExact(v, { hostId: host, status }),
  'instance.member.set': v => platformExact(v, { hostId: host, accountId: account, status }),
  'instance.phone-grant.set': v => platformExact(v, { ...subject, status }),
  'instance.mode.set': v => platformExact(v, { hostId: host, mode, exclusiveOwnerAccountId: nullable(account) })
    && ((v as ControlPayloads['instance.mode.set']).mode === 'exclusive'
      ? (v as ControlPayloads['instance.mode.set']).exclusiveOwnerAccountId !== null : (v as ControlPayloads['instance.mode.set']).exclusiveOwnerAccountId === null),
  'session.owner.assign': v => platformExact(v, { hostId: host, sessionId: text, ownerAccountId: account,
    ...(record(v) && Object.hasOwn(v, 'expectedAclRevision') ? { expectedAclRevision: positive } : {}) }),
};
function oneOfBoolean(v: unknown): boolean { return typeof v === 'boolean'; }
const control: Check = v => platformExact(v, { schemaVersion: literal(1), operationId: id('op_'), type: oneOf(CONTROL_OPERATION_TYPES),
  payload: p => record(v) && typeof v.type === 'string' && Object.hasOwn(payloadChecks, v.type) && payloadChecks[v.type as ControlOperationType](p),
  status: oneOf(['submitted', 'pending_sync', 'applying', 'applied', 'blocked', 'failed', 'unknown']), requestedBy: account,
  requestedAt: platformInteger, updatedAt: platformInteger, expectedRevision: platformInteger, desiredRevision: positive,
  resultRevision: nullable(positive), controlCursor: platformInteger, payloadHash: fingerprint, lastReconciledAt: nullable(platformInteger),
  error: nullable(oneOf(PLATFORM_ERROR_CODES)) })
  && (v as ControlOperation).desiredRevision > (v as ControlOperation).expectedRevision
  && ((v as ControlOperation).status === 'applied' ? (v as ControlOperation).resultRevision === (v as ControlOperation).desiredRevision : (v as ControlOperation).resultRevision === null)
  && (v as ControlOperation).updatedAt >= (v as ControlOperation).requestedAt
  && (['blocked', 'failed'].includes((v as ControlOperation).status) ? (v as ControlOperation).error !== null : (v as ControlOperation).error === null);
const sessionAccess: Check = v => platformExact(v, { schemaVersion: literal(1), hostId: host, sessionId: text,
  ownerAccountId: nullable(account), visibility: oneOf(['private', 'shared']), sharedWithAccountIds: array(account, v => v), aclRevision: positive })
  && ((v as SessionAccess).visibility !== 'private' || (v as SessionAccess).sharedWithAccountIds.length === 0)
  && (!(v as SessionAccess).ownerAccountId ? (v as SessionAccess).visibility === 'private' : !(v as SessionAccess).sharedWithAccountIds.includes((v as SessionAccess).ownerAccountId!));
export const isPlatformAccountId = (value: unknown): value is string => account(value);
export const isPlatformSessionId = (value: unknown): value is string => text(value);
export const isPlatformBusinessOperationId = (value: unknown): value is string => id('bop_')(value);
export const isPlatformShareTargetList = (value: unknown): value is string[] => array(account, v => v, PLATFORM_MAX_MEMBERS)(value);
const business: Check = v => platformExact(v, { schemaVersion: literal(1), operationId: isPlatformBusinessOperationId, hostId: host, accountId: account,
  type: oneOf(['session.create', 'session.fork']), sourceSessionId: nullable(text), requestDigest: fingerprint, principal,
  admittedPolicyRevision: positive, sourceAclRevision: nullable(positive),
  evidence: e => platformExact(e, { requestId: nullable(text), messageId: nullable(text), sequence: nullable(platformInteger) }),
  status: oneOf(['intent', 'host_dispatched', 'host_recorded', 'committed', 'failed', 'unknown']), sessionId: nullable(text), createdAt: platformInteger, updatedAt: platformInteger })
  && (v as BusinessOperation).updatedAt >= (v as BusinessOperation).createdAt
  && (v as BusinessOperation).principal.accountId === (v as BusinessOperation).accountId && (v as BusinessOperation).principal.hostId === (v as BusinessOperation).hostId
  && (v as BusinessOperation).admittedPolicyRevision === (v as BusinessOperation).principal.policyRevision
  && ((v as BusinessOperation).type === 'session.fork' ? (v as BusinessOperation).sourceSessionId !== null && (v as BusinessOperation).sourceAclRevision !== null : (v as BusinessOperation).sourceSessionId === null && (v as BusinessOperation).sourceAclRevision === null)
  && (['host_recorded', 'committed'].includes((v as BusinessOperation).status) ? (v as BusinessOperation).sessionId !== null : (v as BusinessOperation).status !== 'intent' || (v as BusinessOperation).sessionId === null);
const audience: Check = v => platformExact(v, { kind: literal('host'), hostId: host })
  || platformExact(v, { kind: literal('device'), deviceId: device }) || platformExact(v, { kind: literal('platform'), platformId: text });
/** Configuration may spell out the default port or use mixed case. Wire identities are canonical. */
export function parsePublicPlatformOrigin(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 265 || value.trim() !== value) return null;
  const authority = /^https:\/\/([a-z0-9.-]+)(?::443)?$/i.exec(value);
  if (!authority) return null;
  const host = authority[1]!.toLowerCase();
  const labels = host.split('.');
  if (host.length > 253 || labels.length < 2 || host === 'ts.net' || host.endsWith('.ts.net')
    || !labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    || !/^[a-z]/.test(labels.at(-1)!)) return null;
  return `https://${host}`;
}
export const isPublicPlatformOrigin = (value: unknown): value is string =>
  typeof value === 'string' && parsePublicPlatformOrigin(value) === value;
const challenge: Check = v => platformExact(v, { schemaVersion: literal(1), challengeId: id('ch_'), nonce: n => isPlatformBase64url(n, 32),
  purpose: oneOf(['app-login', 'app-refresh', 'app-register', 'lease-request', 'business-handshake', 'host-register', 'host-control', 'host-control-ack', 'session-share']), issuer: text, audience,
  subject: nullable(s => platformExact(s, subject)), loginSessionId: nullable(login), leaseId: nullable(lease), bindingId: nullable(binding),
  origin: isPublicPlatformOrigin,
  method: oneOf(['POST', 'GET']), path: p => typeof p === 'string' && /^\/[A-Za-z0-9/_-]*$/.test(p) && !p.includes('//'),
  bodyDigest: fingerprint, connectionNonce: nullable(n => isPlatformBase64url(n, 32)),
  issuedAt: platformInteger, expiresAt: platformInteger }) && lifetime(v, PLATFORM_CHALLENGE_LIFETIME_MS)
  && ((v as PlatformChallenge).purpose !== 'business-handshake' || ((v as PlatformChallenge).subject !== null && (v as PlatformChallenge).loginSessionId !== null && (v as PlatformChallenge).leaseId !== null && (v as PlatformChallenge).bindingId !== null && (v as PlatformChallenge).connectionNonce !== null));
const proof: Check = v => platformExact(v, { schemaVersion: literal(1), challenge, keyFingerprint: fingerprint });
const origin = isPublicPlatformOrigin;
const timeRequest: Check = v => platformExact(v, { schemaVersion: literal(1), challengeId: id('ch_'), nonce: n => isPlatformBase64url(n, 32), origin, audience });
const timeResponse: Check = v => platformExact(v, { schemaVersion: literal(1), request: timeRequest, serverTime: platformInteger,
  issuedAt: platformInteger, expiresAt: platformInteger }) && lifetime(v, PLATFORM_CHALLENGE_LIFETIME_MS)
  && (v as PlatformTimeResponse).serverTime === (v as PlatformTimeResponse).issuedAt;
const shareReceipt: Check = v => platformExact(v, { schemaVersion: literal(1), operationId: id('bop_'), hostId: host,
  sessionId: text, ownerAccountId: account, sharedWithDigest: fingerprint, expectedAclRevision: positive,
  nonce: n => isPlatformBase64url(n, 32), issuedAt: platformInteger, expiresAt: platformInteger }) && lifetime(v, PLATFORM_SHARE_RECEIPT_LIFETIME_MS);
const signedChecks: Record<PlatformPurpose, Check> = { 'business-lease': businessLease, 'host-policy': policy, 'login-revocation': revocation,
  'app-proof': proof, 'host-proof': proof, 'platform-time': timeResponse, 'session-share-receipt': shareReceipt,
  'bot-dsh-lease': botDshLease, 'bot-dsh-config-lease': botDshConfigLease };
const signed: Check = v => platformExact(v, { schemaVersion: literal(1), purpose: oneOf(Object.keys(signedChecks)), issuer: text,
  audience, kid: text, payload: p => record(v) && typeof v.purpose === 'string' && Object.hasOwn(signedChecks, v.purpose) && signedChecks[v.purpose as PlatformPurpose](p),
  signature: s => isPlatformBase64url(s, 64) }) && signedScope(v as PlatformSigned);
function signedScope(v: PlatformSigned): boolean {
  switch (v.purpose) {
    case 'business-lease': case 'host-policy': case 'login-revocation': case 'session-share-receipt': case 'bot-dsh-lease': case 'bot-dsh-config-lease':
      return v.audience.kind === 'host' && v.audience.hostId === v.payload.hostId;
    case 'platform-time': return sameAudience(v.audience, v.payload.request.audience);
    case 'app-proof': return device(v.issuer) && sameAudience(v.audience, v.payload.challenge.audience)
      && (v.payload.challenge.subject === null || v.payload.challenge.subject.deviceId === v.issuer);
    case 'host-proof': return host(v.issuer) && sameAudience(v.audience, v.payload.challenge.audience)
      && (v.payload.challenge.subject === null || v.payload.challenge.subject.hostId === v.issuer);
  }
}
function sameAudience(a: PlatformAudience, b: PlatformAudience): boolean {
  return a.kind === 'host' && b.kind === 'host' && a.hostId === b.hostId
    || a.kind === 'device' && b.kind === 'device' && a.deviceId === b.deviceId
    || a.kind === 'platform' && b.kind === 'platform' && a.platformId === b.platformId;
}
export interface OverlayEnrollRequest { registrationId: string; deviceId: string }
export interface OverlayEnrollResponse { authKey: string; hostname: string; expiresAt: number; keyId: string }
export interface OverlayNodeRequest extends OverlayEnrollRequest { tailscaleDeviceId: string; hostname: string }
export interface OverlayNodeResponse { status: 'enrolled' }
const overlaySubject = { registrationId: registration, deviceId: device };
const overlayHostname: Check = v => typeof v === 'string' && /^cetus-phone-[a-z0-9-]{7}[a-z0-9]$/.test(v);
const cloudToken: Check = v => typeof v === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(v);
export const parseOverlayEnrollRequest = (v: unknown) => parse<OverlayEnrollRequest>(x => platformExact(x, overlaySubject), v);
export const parseOverlayEnrollResponse = (v: unknown) => parse<OverlayEnrollResponse>(x => platformExact(x, {
  authKey: cloudToken, hostname: overlayHostname, expiresAt: positive, keyId: cloudToken,
}), v);
export const parseOverlayNodeRequest = (v: unknown) => parse<OverlayNodeRequest>(x => platformExact(x, {
  ...overlaySubject, tailscaleDeviceId: cloudToken, hostname: overlayHostname,
}), v);
export const parseOverlayNodeResponse = (v: unknown) => parse<OverlayNodeResponse>(x => platformExact(x, { status: literal('enrolled') }), v);
export const parsePrincipal = (v: unknown) => parse<Principal>(principal, v);
export const parseBusinessLease = (v: unknown) => parse<BusinessLease>(businessLease, v);
export const parseLoginRevocation = (v: unknown) => parse<LoginRevocation>(revocation, v);
export const parseHostPolicySnapshot = (v: unknown) => parse<HostPolicySnapshot>(policy, v);
export const parsePlatformBusinessBinding = (v: unknown) => parse<PlatformBusinessBinding>(x => {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
  const rec = x as Record<string, unknown>;
  const hasIroh = rec.iroh !== undefined;
  const irohOk = !hasIroh || (() => {
    const ir = rec.iroh as Record<string, unknown>;
    if (!ir || typeof ir !== 'object' || Array.isArray(ir)) return false;
    for (const k of Object.keys(ir)) if (k !== 'endpointId' && k !== 'relayUrl' && k !== 'directAddrs') return false;
    if (typeof ir.endpointId !== 'string' || !/^[0-9a-f]{64}$/.test(ir.endpointId)) return false;
    if (ir.relayUrl !== undefined && (typeof ir.relayUrl !== 'string' || ir.relayUrl.length > 512 || !/^https?:\/\//.test(ir.relayUrl))) return false;
    if (ir.directAddrs !== undefined && (!Array.isArray(ir.directAddrs) || ir.directAddrs.length > 16 || !ir.directAddrs.every(a => typeof a === 'string' && a.length <= 128))) return false;
    return true;
  })();
  if (!irohOk) return false;
  const base = hasIroh ? Object.fromEntries(Object.entries(rec).filter(([k]) => k !== 'iroh')) : rec;
  return platformExact(base, {
    ...subject, platformId: text, platformOrigin: origin, deviceKeyFingerprint: fingerprint, bindingId: binding,
    hostPublicKey: k => isPlatformBase64url(k, 32), hostKeyFingerprint: fingerprint, expiresAt: positive,
    tlsSpkiSha256B64: k => (hasIroh && k === '') || (typeof k === 'string' && /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(k)),
    socketUrl: u => {
      if (hasIroh && u === '') return true;
      if (typeof u !== 'string' || u.length > 512) return false;
      try { const url = new URL(u); return url.protocol === 'wss:' && !url.username && !url.password
        && `${url.origin}/mobile/v3` === u; } catch { return false; }
    },
  });
}, v);
export const parseControlOperation = (v: unknown) => parse<ControlOperation>(control, v);
export const parseBusinessOperation = (v: unknown) => parse<BusinessOperation>(business, v);
export const parseSessionAccess = (v: unknown) => parse<SessionAccess>(sessionAccess, v);
export const parsePlatformChallenge = (v: unknown) => parse<PlatformChallenge>(challenge, v);
export const parsePlatformProof = (v: unknown) => parse<PlatformProof>(proof, v);
export const parsePlatformSigned = (v: unknown) => parse<PlatformSigned>(signed, v);
export const parsePlatformTimeRequest = (v: unknown) => parse<PlatformTimeRequest>(timeRequest, v);
export const parsePlatformTimeResponse = (v: unknown) => parse<PlatformTimeResponse>(timeResponse, v);
export const parseSessionShareReceipt = (v: unknown) => parse<SessionShareReceipt>(shareReceipt, v);
export const parseAccountContextV2 = (v: unknown) => parse<AccountContextV2>(x => platformExact(x, {
  schemaVersion: literal(1), version: literal(2), capability: literal(CAP_ACCOUNT_CONTEXT_V2), principal, mode,
  account: a => platformExact(a, { accountId: account, displayName }),
  scope: s => platformExact(s, { accountId: account, hostId: host, registrationId: registration, bindingId: binding }),
  actions: array(oneOf(['session.read', 'session.create', 'session.fork', 'session.share']), v => v, 4),
  leaseExpiresAt: platformInteger, policyExpiresAt: platformInteger,
}) && (x as AccountContextV2).account.accountId === (x as AccountContextV2).principal.accountId
  && Object.entries((x as AccountContextV2).scope).every(([key, value]) => value === (x as AccountContextV2).principal[key as keyof Principal]), v);
