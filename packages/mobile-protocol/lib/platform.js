/** Phase A contracts only: no transport, persistence, ACL execution or v1 fallback. */
import { platformParseData } from "./platform-data.js";
export const CAP_ACCOUNT_CONTEXT_V2 = 'account/context/v2';
export const PLATFORM_SCHEMA_VERSION = 1;
export const PLATFORM_OVERLAY_ENROLL_PATH = '/api/v1/overlay/enroll';
export const PLATFORM_OVERLAY_NODES_PATH = '/api/v1/overlay/nodes';
export const PLATFORM_BUSINESS_BINDINGS_PATH = '/api/v1/business-bindings';
export const PLATFORM_BUSINESS_CONNECT_PATH = '/api/v1/business-connect';
/** Domain-separated tuple. Consumers hash its UTF-8 bytes with SHA-256. */
export function platformBindingIdInput(s) {
    return JSON.stringify(['dsh-mobile/platform-binding/v1', s.platformId, s.platformOrigin, s.hostId,
        s.accountId, s.registrationId, s.deviceId, s.deviceKeyFingerprint]);
}
export function platformBindingIdFromDigest(hex) {
    if (!/^[0-9a-f]{64}$/.test(hex))
        throw new Error('invalid binding digest');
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
];
export const CONTROL_OPERATION_TYPES = [
    'user.profile.set', 'user.status.set', 'user.role.set', 'registration.approval.set',
    'registration.status.set', 'instance.approval.set', 'instance.status.set',
    'instance.member.set', 'instance.phone-grant.set', 'instance.mode.set', 'session.owner.assign',
];
export const PLATFORM_SHARE_RECEIPT_LIFETIME_MS = 60_000;
const record = (value) => {
    if (!value || typeof value !== 'object')
        return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
};
export function platformExact(value, fields) {
    if (!record(value))
        return false;
    const keys = Reflect.ownKeys(value);
    if (keys.length !== Object.keys(fields).length)
        return false;
    if (!keys.every(key => typeof key === 'string' && Object.hasOwn(fields, key)
        && Object.getOwnPropertyDescriptor(value, key)?.enumerable === true
        && Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value')))
        return false;
    return keys.every(key => fields[key](Object.getOwnPropertyDescriptor(value, key).value));
}
export const platformInteger = v => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && !Object.is(v, -0);
const literal = (v) => value => value === v;
const oneOf = (values) => v => typeof v === 'string' && values.includes(v);
const nullable = (check) => v => v === null || check(v);
const text = v => typeof v === 'string' && v.length > 0 && v.length <= 512 && !/[\p{Cc}\p{Cs}]/u.test(v);
export function isPlatformBase64url(value, bytes) {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value) || value.length !== Math.ceil(bytes * 8 / 6))
        return false;
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const last = alphabet.indexOf(value.at(-1));
    return bytes % 3 === 0 || (bytes % 3 === 1 ? (last & 15) === 0 : (last & 3) === 0);
}
const id = (prefix) => v => typeof v === 'string' && v.startsWith(prefix) && isPlatformBase64url(v.slice(prefix.length), 16);
const account = id('acc_');
const registration = id('reg_');
const login = id('ls_');
const lease = id('lease_');
const host = v => typeof v === 'string' && /^h_[0-9a-f]{32}$/.test(v);
export const isBotNodeId = (v) => typeof v === 'string' && /^bn_[0-9a-f]{32}$/.test(v);
const device = v => typeof v === 'string' && /^d_[0-9a-f]{32}$/.test(v);
const binding = v => typeof v === 'string' && /^b_[0-9a-f]{32}$/.test(v);
const fingerprint = v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const mode = oneOf(['exclusive', 'shared']);
const role = oneOf(['admin', 'user']);
const status = oneOf(['enabled', 'disabled', 'revoked']);
const userStatus = oneOf(['active', 'disabled']);
const approval = oneOf(['pending', 'approved', 'rejected']);
const displayName = v => text(v) && v.trim() === v && [...v].length <= 80;
const positive = v => platformInteger(v) && v > 0;
const epoch = v => platformExact(v, { account: positive, host: positive, registration: positive, membership: positive, grant: positive });
const subject = { accountId: account, hostId: host, registrationId: registration, deviceId: device };
const array = (check, key, max = 10_000) => value => {
    if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype
        || value.length > max || Reflect.ownKeys(value).length !== value.length + 1)
        return false;
    const seen = new Set();
    for (let i = 0; i < value.length; i++) {
        const d = Object.getOwnPropertyDescriptor(value, String(i));
        if (!d || !Object.hasOwn(d, 'value') || !d.enumerable || !check(d.value))
            return false;
        if (key) {
            const k = key(d.value);
            if (seen.has(k))
                return false;
            seen.add(k);
        }
    }
    return true;
};
const subjectKey = (v) => [v.accountId, v.hostId, v.registrationId, v.deviceId].join(':');
const lifetime = (v, max = PLATFORM_MAX_LIFETIME_MS) => {
    const p = v;
    return p.expiresAt > p.issuedAt && p.expiresAt - p.issuedAt <= max;
};
const parse = (check, value) => {
    return platformParseData(value, check);
};
const principal = v => platformExact(v, { schemaVersion: literal(1), ...subject, loginSessionId: login, leaseId: lease,
    bindingId: binding, deviceKeyFingerprint: fingerprint, authEpoch: epoch, policyRevision: positive });
const businessLease = v => platformExact(v, { schemaVersion: literal(1), ...subject, leaseId: lease, loginSessionId: login,
    deviceKeyFingerprint: fingerprint, authEpoch: epoch, policyRevision: positive, issuedAt: platformInteger,
    expiresAt: platformInteger, loginAbsoluteExpiresAt: platformInteger }) && lifetime(v)
    && Number.isSafeInteger(v.issuedAt + PLATFORM_MAX_LIFETIME_MS)
    // Upper bound only: the issuer may shorten a lease, never extend it past the login.
    && v.expiresAt <= Math.min(v.issuedAt + PLATFORM_MAX_LIFETIME_MS, v.loginAbsoluteExpiresAt);
const revocation = v => platformExact(v, { schemaVersion: literal(1), hostId: host, accountId: account, operationId: id('op_'),
    loginSessionId: login, revokedAt: platformInteger, maxIssuedLeaseExpiresAt: platformInteger, retainUntil: platformInteger })
    && v.retainUntil >= Math.max(v.maxIssuedLeaseExpiresAt, v.revokedAt) + PLATFORM_REPLAY_RETENTION_MS;
const member = v => platformExact(v, { accountId: account, status, membershipEpoch: positive });
const phoneGrant = v => platformExact(v, { ...subject, status, grantEpoch: positive });
const subjectEpoch = v => platformExact(v, { ...subject, authEpoch: epoch, accountStatus: userStatus, registrationStatus: status, registrationApproval: approval });
const botDshEpoch = v => platformExact(v, { account: positive, host: positive, membership: positive, node: positive });
const publicKey = v => isPlatformBase64url(v, 32);
const botDshConfigPolicy = v => platformExact(v, { mandatory: oneOfBoolean, revision: positive });
const botDshGrant = v => platformExact(v, { accountId: account, nodeId: isBotNodeId, nodePublicKey: publicKey,
    nodeKeyFingerprint: fingerprint, grantEpoch: positive, authEpoch: botDshEpoch,
    ...(record(v) && Object.hasOwn(v, 'configPolicy') ? { configPolicy: botDshConfigPolicy } : {}) });
const botDshLease = v => platformExact(v, { schemaVersion: literal(1), leaseId: lease, accountId: account, hostId: host,
    nodeId: isBotNodeId, nodeKeyFingerprint: fingerprint, hostPublicKey: publicKey, authEpoch: botDshEpoch,
    botHostGrantEpoch: positive,
    ...(record(v) && Object.hasOwn(v, 'policyRevision') ? { policyRevision: positive } : {}),
    issuedAt: platformInteger, expiresAt: platformInteger }) && lifetime(v, BOT_DSH_LEASE_MAX_MS);
const botDshConfigMethod = oneOf(['dispatch/catalog', 'dispatch/open', 'dispatch/send', 'dispatch/inspect']);
const botDshConfigLease = v => platformExact(v, { schemaVersion: literal(1), leaseId: lease, pairedLeaseId: lease,
    pairedLeaseDigest: fingerprint, accountId: account, nodeId: isBotNodeId, nodeKeyFingerprint: fingerprint,
    botId: idToken => typeof idToken === 'string' && /^[\w.:@+-]{1,256}$/.test(idToken),
    hostId: host, hostPublicKey: publicKey, route: oneOf(['ordinary', 'personal']),
    authEpoch: botDshEpoch, botHostGrantEpoch: positive, policyRevision: positive,
    allowedMethods: array(botDshConfigMethod, m => m, 4),
    enforcementMode: oneOf(['mandatory', 'optional']),
    issuedAt: platformInteger, expiresAt: platformInteger })
    && lifetime(v, BOT_DSH_LEASE_MAX_MS) && v.allowedMethods.length > 0;
const policy = v => platformExact(v, { schemaVersion: literal(1), hostId: host, policyRevision: positive, mode,
    ...(record(v) && Object.hasOwn(v, 'fixedOwnerDomainId') ? { fixedOwnerDomainId: fingerprint } : {}),
    ...(record(v) && Object.hasOwn(v, 'botHostGrants') ? { botHostGrants: array(botDshGrant, g => g.nodeId, PLATFORM_MAX_GRANTS) } : {}),
    hostEpoch: positive, hostStatus: status, hostApproval: approval, exclusiveOwnerAccountId: nullable(account),
    issuedAt: platformInteger, expiresAt: platformInteger, members: array(member, v => v.accountId, PLATFORM_MAX_MEMBERS),
    phoneGrants: array(phoneGrant, subjectKey, PLATFORM_MAX_GRANTS), subjectEpochs: array(subjectEpoch, subjectKey, PLATFORM_MAX_GRANTS),
    revokedLoginSessions: array(revocation, v => v.loginSessionId, PLATFORM_MAX_REVOCATIONS) }) && lifetime(v)
    && (v.mode === 'exclusive' ? v.exclusiveOwnerAccountId !== null : v.exclusiveOwnerAccountId === null)
    && (!v.fixedOwnerDomainId || (v.mode === 'exclusive'
        && v.members.every(m => m.accountId === v.exclusiveOwnerAccountId)
        && v.phoneGrants.every(g => g.accountId === v.exclusiveOwnerAccountId)
        && v.subjectEpochs.every(s => s.accountId === v.exclusiveOwnerAccountId)))
    && v.phoneGrants.every(g => g.hostId === v.hostId)
    && v.subjectEpochs.every(e => e.hostId === v.hostId && e.authEpoch.host === v.hostEpoch)
    && v.revokedLoginSessions.every(r => r.hostId === v.hostId)
    && checkBotDshPolicy(v);
function checkBotDshPolicy(policy) {
    if (!policy.botHostGrants?.length)
        return true;
    if (policy.mode !== 'exclusive' || policy.hostApproval !== 'approved' || policy.hostStatus !== 'enabled')
        return false;
    const owner = policy.members.find(member => member.accountId === policy.exclusiveOwnerAccountId && member.status === 'enabled');
    return owner !== undefined && policy.botHostGrants.every(grant => grant.accountId === owner.accountId
        && grant.authEpoch.host === policy.hostEpoch && grant.authEpoch.membership === owner.membershipEpoch);
}
const payloadChecks = {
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
        && (v.mode === 'exclusive'
            ? v.exclusiveOwnerAccountId !== null : v.exclusiveOwnerAccountId === null),
    'session.owner.assign': v => platformExact(v, { hostId: host, sessionId: text, ownerAccountId: account,
        ...(record(v) && Object.hasOwn(v, 'expectedAclRevision') ? { expectedAclRevision: positive } : {}) }),
};
function oneOfBoolean(v) { return typeof v === 'boolean'; }
const control = v => platformExact(v, { schemaVersion: literal(1), operationId: id('op_'), type: oneOf(CONTROL_OPERATION_TYPES),
    payload: p => record(v) && typeof v.type === 'string' && Object.hasOwn(payloadChecks, v.type) && payloadChecks[v.type](p),
    status: oneOf(['submitted', 'pending_sync', 'applying', 'applied', 'blocked', 'failed', 'unknown']), requestedBy: account,
    requestedAt: platformInteger, updatedAt: platformInteger, expectedRevision: platformInteger, desiredRevision: positive,
    resultRevision: nullable(positive), controlCursor: platformInteger, payloadHash: fingerprint, lastReconciledAt: nullable(platformInteger),
    error: nullable(oneOf(PLATFORM_ERROR_CODES)) })
    && v.desiredRevision > v.expectedRevision
    && (v.status === 'applied' ? v.resultRevision === v.desiredRevision : v.resultRevision === null)
    && v.updatedAt >= v.requestedAt
    && (['blocked', 'failed'].includes(v.status) ? v.error !== null : v.error === null);
const sessionAccess = v => platformExact(v, { schemaVersion: literal(1), hostId: host, sessionId: text,
    ownerAccountId: nullable(account), visibility: oneOf(['private', 'shared']), sharedWithAccountIds: array(account, v => v), aclRevision: positive })
    && (v.visibility !== 'private' || v.sharedWithAccountIds.length === 0)
    && (!v.ownerAccountId ? v.visibility === 'private' : !v.sharedWithAccountIds.includes(v.ownerAccountId));
export const isPlatformAccountId = (value) => account(value);
export const isPlatformSessionId = (value) => text(value);
export const isPlatformBusinessOperationId = (value) => id('bop_')(value);
export const isPlatformShareTargetList = (value) => array(account, v => v, PLATFORM_MAX_MEMBERS)(value);
const business = v => platformExact(v, { schemaVersion: literal(1), operationId: isPlatformBusinessOperationId, hostId: host, accountId: account,
    type: oneOf(['session.create', 'session.fork']), sourceSessionId: nullable(text), requestDigest: fingerprint, principal,
    admittedPolicyRevision: positive, sourceAclRevision: nullable(positive),
    evidence: e => platformExact(e, { requestId: nullable(text), messageId: nullable(text), sequence: nullable(platformInteger) }),
    status: oneOf(['intent', 'host_dispatched', 'host_recorded', 'committed', 'failed', 'unknown']), sessionId: nullable(text), createdAt: platformInteger, updatedAt: platformInteger })
    && v.updatedAt >= v.createdAt
    && v.principal.accountId === v.accountId && v.principal.hostId === v.hostId
    && v.admittedPolicyRevision === v.principal.policyRevision
    && (v.type === 'session.fork' ? v.sourceSessionId !== null && v.sourceAclRevision !== null : v.sourceSessionId === null && v.sourceAclRevision === null)
    && (['host_recorded', 'committed'].includes(v.status) ? v.sessionId !== null : v.status !== 'intent' || v.sessionId === null);
const audience = v => platformExact(v, { kind: literal('host'), hostId: host })
    || platformExact(v, { kind: literal('device'), deviceId: device }) || platformExact(v, { kind: literal('platform'), platformId: text });
/** Configuration may spell out the default port or use mixed case. Wire identities are canonical. */
export function parsePublicPlatformOrigin(value) {
    if (typeof value !== 'string' || value.length > 265 || value.trim() !== value)
        return null;
    const authority = /^https:\/\/([a-z0-9.-]+)(?::443)?$/i.exec(value);
    if (!authority)
        return null;
    const host = authority[1].toLowerCase();
    const labels = host.split('.');
    if (host.length > 253 || labels.length < 2 || host === 'ts.net' || host.endsWith('.ts.net')
        || !labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
        || !/^[a-z]/.test(labels.at(-1)))
        return null;
    return `https://${host}`;
}
export const isPublicPlatformOrigin = (value) => typeof value === 'string' && parsePublicPlatformOrigin(value) === value;
const challenge = v => platformExact(v, { schemaVersion: literal(1), challengeId: id('ch_'), nonce: n => isPlatformBase64url(n, 32),
    purpose: oneOf(['app-login', 'app-refresh', 'app-register', 'lease-request', 'business-handshake', 'host-register', 'host-control', 'host-control-ack', 'session-share']), issuer: text, audience,
    subject: nullable(s => platformExact(s, subject)), loginSessionId: nullable(login), leaseId: nullable(lease), bindingId: nullable(binding),
    origin: isPublicPlatformOrigin,
    method: oneOf(['POST', 'GET']), path: p => typeof p === 'string' && /^\/[A-Za-z0-9/_-]*$/.test(p) && !p.includes('//'),
    bodyDigest: fingerprint, connectionNonce: nullable(n => isPlatformBase64url(n, 32)),
    issuedAt: platformInteger, expiresAt: platformInteger }) && lifetime(v, PLATFORM_CHALLENGE_LIFETIME_MS)
    && (v.purpose !== 'business-handshake' || (v.subject !== null && v.loginSessionId !== null && v.leaseId !== null && v.bindingId !== null && v.connectionNonce !== null));
const proof = v => platformExact(v, { schemaVersion: literal(1), challenge, keyFingerprint: fingerprint });
const origin = isPublicPlatformOrigin;
const timeRequest = v => platformExact(v, { schemaVersion: literal(1), challengeId: id('ch_'), nonce: n => isPlatformBase64url(n, 32), origin, audience });
const timeResponse = v => platformExact(v, { schemaVersion: literal(1), request: timeRequest, serverTime: platformInteger,
    issuedAt: platformInteger, expiresAt: platformInteger }) && lifetime(v, PLATFORM_CHALLENGE_LIFETIME_MS)
    && v.serverTime === v.issuedAt;
const shareReceipt = v => platformExact(v, { schemaVersion: literal(1), operationId: id('bop_'), hostId: host,
    sessionId: text, ownerAccountId: account, sharedWithDigest: fingerprint, expectedAclRevision: positive,
    nonce: n => isPlatformBase64url(n, 32), issuedAt: platformInteger, expiresAt: platformInteger }) && lifetime(v, PLATFORM_SHARE_RECEIPT_LIFETIME_MS);
const signedChecks = { 'business-lease': businessLease, 'host-policy': policy, 'login-revocation': revocation,
    'app-proof': proof, 'host-proof': proof, 'platform-time': timeResponse, 'session-share-receipt': shareReceipt,
    'bot-dsh-lease': botDshLease, 'bot-dsh-config-lease': botDshConfigLease };
const signed = v => platformExact(v, { schemaVersion: literal(1), purpose: oneOf(Object.keys(signedChecks)), issuer: text,
    audience, kid: text, payload: p => record(v) && typeof v.purpose === 'string' && Object.hasOwn(signedChecks, v.purpose) && signedChecks[v.purpose](p),
    signature: s => isPlatformBase64url(s, 64) }) && signedScope(v);
function signedScope(v) {
    switch (v.purpose) {
        case 'business-lease':
        case 'host-policy':
        case 'login-revocation':
        case 'session-share-receipt':
        case 'bot-dsh-lease':
        case 'bot-dsh-config-lease':
            return v.audience.kind === 'host' && v.audience.hostId === v.payload.hostId;
        case 'platform-time': return sameAudience(v.audience, v.payload.request.audience);
        case 'app-proof': return device(v.issuer) && sameAudience(v.audience, v.payload.challenge.audience)
            && (v.payload.challenge.subject === null || v.payload.challenge.subject.deviceId === v.issuer);
        case 'host-proof': return host(v.issuer) && sameAudience(v.audience, v.payload.challenge.audience)
            && (v.payload.challenge.subject === null || v.payload.challenge.subject.hostId === v.issuer);
    }
}
function sameAudience(a, b) {
    return a.kind === 'host' && b.kind === 'host' && a.hostId === b.hostId
        || a.kind === 'device' && b.kind === 'device' && a.deviceId === b.deviceId
        || a.kind === 'platform' && b.kind === 'platform' && a.platformId === b.platformId;
}
const overlaySubject = { registrationId: registration, deviceId: device };
const overlayHostname = v => typeof v === 'string' && /^cetus-phone-[a-z0-9-]{7}[a-z0-9]$/.test(v);
const cloudToken = v => typeof v === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(v);
export const parseOverlayEnrollRequest = (v) => parse(x => platformExact(x, overlaySubject), v);
export const parseOverlayEnrollResponse = (v) => parse(x => platformExact(x, {
    authKey: cloudToken, hostname: overlayHostname, expiresAt: positive, keyId: cloudToken,
}), v);
export const parseOverlayNodeRequest = (v) => parse(x => platformExact(x, {
    ...overlaySubject, tailscaleDeviceId: cloudToken, hostname: overlayHostname,
}), v);
export const parseOverlayNodeResponse = (v) => parse(x => platformExact(x, { status: literal('enrolled') }), v);
export const parsePrincipal = (v) => parse(principal, v);
export const parseBusinessLease = (v) => parse(businessLease, v);
export const parseLoginRevocation = (v) => parse(revocation, v);
export const parseHostPolicySnapshot = (v) => parse(policy, v);
export const parsePlatformBusinessBinding = (v) => parse(x => {
    if (!x || typeof x !== 'object' || Array.isArray(x))
        return false;
    const rec = x;
    const hasIroh = rec.iroh !== undefined;
    const irohOk = !hasIroh || (() => {
        const ir = rec.iroh;
        if (!ir || typeof ir !== 'object' || Array.isArray(ir))
            return false;
        for (const k of Object.keys(ir))
            if (k !== 'endpointId' && k !== 'relayUrl' && k !== 'directAddrs')
                return false;
        if (typeof ir.endpointId !== 'string' || !/^[0-9a-f]{64}$/.test(ir.endpointId))
            return false;
        if (ir.relayUrl !== undefined && (typeof ir.relayUrl !== 'string' || ir.relayUrl.length > 512 || !/^https?:\/\//.test(ir.relayUrl)))
            return false;
        if (ir.directAddrs !== undefined && (!Array.isArray(ir.directAddrs) || ir.directAddrs.length > 16 || !ir.directAddrs.every(a => typeof a === 'string' && a.length <= 128)))
            return false;
        return true;
    })();
    if (!irohOk)
        return false;
    const base = hasIroh ? Object.fromEntries(Object.entries(rec).filter(([k]) => k !== 'iroh')) : rec;
    return platformExact(base, {
        ...subject, platformId: text, platformOrigin: origin, deviceKeyFingerprint: fingerprint, bindingId: binding,
        hostPublicKey: k => isPlatformBase64url(k, 32), hostKeyFingerprint: fingerprint, expiresAt: positive,
        tlsSpkiSha256B64: k => (hasIroh && k === '') || (typeof k === 'string' && /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(k)),
        socketUrl: u => {
            if (hasIroh && u === '')
                return true;
            if (typeof u !== 'string' || u.length > 512)
                return false;
            try {
                const url = new URL(u);
                return url.protocol === 'wss:' && !url.username && !url.password
                    && `${url.origin}/mobile/v3` === u;
            }
            catch {
                return false;
            }
        },
    });
}, v);
export const parseControlOperation = (v) => parse(control, v);
export const parseBusinessOperation = (v) => parse(business, v);
export const parseSessionAccess = (v) => parse(sessionAccess, v);
export const parsePlatformChallenge = (v) => parse(challenge, v);
export const parsePlatformProof = (v) => parse(proof, v);
export const parsePlatformSigned = (v) => parse(signed, v);
export const parsePlatformTimeRequest = (v) => parse(timeRequest, v);
export const parsePlatformTimeResponse = (v) => parse(timeResponse, v);
export const parseSessionShareReceipt = (v) => parse(shareReceipt, v);
export const parseAccountContextV2 = (v) => parse(x => platformExact(x, {
    schemaVersion: literal(1), version: literal(2), capability: literal(CAP_ACCOUNT_CONTEXT_V2), principal, mode,
    account: a => platformExact(a, { accountId: account, displayName }),
    scope: s => platformExact(s, { accountId: account, hostId: host, registrationId: registration, bindingId: binding }),
    actions: array(oneOf(['session.read', 'session.create', 'session.fork', 'session.share']), v => v, 4),
    leaseExpiresAt: platformInteger, policyExpiresAt: platformInteger,
}) && x.account.accountId === x.principal.accountId
    && Object.entries(x.scope).every(([key, value]) => value === x.principal[key]), v);
