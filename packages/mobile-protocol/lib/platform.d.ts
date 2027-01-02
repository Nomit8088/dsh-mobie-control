export declare const CAP_ACCOUNT_CONTEXT_V2: "account/context/v2";
export declare const PLATFORM_SCHEMA_VERSION: 1;
export declare const PLATFORM_OVERLAY_ENROLL_PATH: "/api/v1/overlay/enroll";
export declare const PLATFORM_OVERLAY_NODES_PATH: "/api/v1/overlay/nodes";
export declare const PLATFORM_BUSINESS_BINDINGS_PATH: "/api/v1/business-bindings";
export declare const PLATFORM_BUSINESS_CONNECT_PATH: "/api/v1/business-connect";
export interface PlatformBindingSubject extends PlatformSubject {
    platformId: string;
    platformOrigin: string;
    deviceKeyFingerprint: string;
}
export interface PlatformBusinessBinding extends PlatformBindingSubject {
    bindingId: string;
    socketUrl: string;
    tlsSpkiSha256B64: string;
    hostPublicKey: string;
    hostKeyFingerprint: string;
    expiresAt: number;
    iroh?: {
        readonly endpointId: string;
        readonly relayUrl?: string;
        readonly directAddrs?: readonly string[];
    };
}
/** Domain-separated tuple. Consumers hash its UTF-8 bytes with SHA-256. */
export declare function platformBindingIdInput(s: PlatformBindingSubject): string;
export declare function platformBindingIdFromDigest(hex: string): string;
export declare const PLATFORM_MAX_LIFETIME_MS = 86400000;
export declare const BOT_DSH_LEASE_MAX_MS = 25000;
export declare const PLATFORM_CLOCK_TOLERANCE_MS = 5000;
export declare const PLATFORM_REPLAY_RETENTION_MS = 300000;
export declare const PLATFORM_CHALLENGE_LIFETIME_MS = 60000;
export declare const PLATFORM_KEY_PREPUBLISH_MS = 86400000;
export declare const PLATFORM_MAX_SIGNED_BYTES = 1048576;
export declare const PLATFORM_MAX_HTTP_BODY_BYTES = 65536;
export declare const PLATFORM_MAX_MEMBERS = 1000;
export declare const PLATFORM_MAX_GRANTS = 10000;
export declare const PLATFORM_MAX_REVOCATIONS = 10000;
export declare const PLATFORM_ERROR_CODES: readonly ["request/invalid", "request/too-large", "auth/invalid", "auth/expired", "auth/purpose", "auth/audience", "auth/issuer", "auth/unknown-kid", "auth/replay", "auth/time-untrusted", "trust/rollback", "trust/key-conflict", "trust/stale", "trust/signature", "auth/key-revoked", "permission/denied", "device/not-approved", "resource/not-found", "revision/conflict", "operation/conflict", "instance/mode-blocked", "account/last-admin", "rate/limited", "authority/unavailable", "authority/signing-unavailable", "overlay/already-enrolled", "overlay/mismatch", "overlay/unavailable"];
export type PlatformErrorCode = typeof PLATFORM_ERROR_CODES[number];
export type PlatformResult<T> = {
    ok: true;
    value: T;
} | {
    ok: false;
    error: PlatformErrorCode;
};
export type PlatformMode = 'exclusive' | 'shared';
export type PlatformRole = 'admin' | 'user';
export type PlatformStatus = 'enabled' | 'disabled' | 'revoked';
export type PlatformUserStatus = 'active' | 'disabled';
export type PlatformApproval = 'pending' | 'approved' | 'rejected';
/** Each counter belongs to its subject. Compare equality per component, never sum/max. */
export interface PlatformAuthEpoch {
    account: number;
    host: number;
    registration: number;
    membership: number;
    grant: number;
}
export interface PlatformSubject {
    accountId: string;
    hostId: string;
    registrationId: string;
    deviceId: string;
}
export interface Principal extends PlatformSubject {
    schemaVersion: 1;
    loginSessionId: string;
    leaseId: string;
    bindingId: string;
    deviceKeyFingerprint: string;
    authEpoch: PlatformAuthEpoch;
    policyRevision: number;
}
export interface BusinessLease extends PlatformSubject {
    schemaVersion: 1;
    leaseId: string;
    loginSessionId: string;
    deviceKeyFingerprint: string;
    authEpoch: PlatformAuthEpoch;
    policyRevision: number;
    issuedAt: number;
    expiresAt: number;
    loginAbsoluteExpiresAt: number;
}
export interface LoginRevocation {
    schemaVersion: 1;
    hostId: string;
    accountId: string;
    loginSessionId: string;
    operationId: string;
    revokedAt: number;
    maxIssuedLeaseExpiresAt: number;
    retainUntil: number;
}
export interface PlatformMember {
    accountId: string;
    status: PlatformStatus;
    membershipEpoch: number;
}
export interface PlatformPhoneGrant extends PlatformSubject {
    status: PlatformStatus;
    grantEpoch: number;
}
export interface BotDshAuthEpoch {
    account: number;
    host: number;
    membership: number;
    node: number;
}
export interface BotDshConfigPolicy {
    mandatory: boolean;
    revision: number;
}
export interface BotDshHostGrant {
    accountId: string;
    nodeId: string;
    nodePublicKey: string;
    nodeKeyFingerprint: string;
    grantEpoch: number;
    authEpoch: BotDshAuthEpoch;
    configPolicy?: BotDshConfigPolicy;
}
export interface BotDshLease {
    schemaVersion: 1;
    leaseId: string;
    accountId: string;
    nodeId: string;
    nodeKeyFingerprint: string;
    hostId: string;
    hostPublicKey: string;
    authEpoch: BotDshAuthEpoch;
    botHostGrantEpoch: number;
    policyRevision?: number;
    issuedAt: number;
    expiresAt: number;
}
export interface BotDshConfigLease {
    schemaVersion: 1;
    leaseId: string;
    pairedLeaseId: string;
    pairedLeaseDigest: string;
    accountId: string;
    nodeId: string;
    nodeKeyFingerprint: string;
    botId: string;
    hostId: string;
    hostPublicKey: string;
    route: 'ordinary' | 'personal';
    authEpoch: BotDshAuthEpoch;
    botHostGrantEpoch: number;
    policyRevision: number;
    allowedMethods: ('dispatch/catalog' | 'dispatch/open' | 'dispatch/send' | 'dispatch/inspect')[];
    enforcementMode: 'mandatory' | 'optional';
    issuedAt: number;
    expiresAt: number;
}
export interface PlatformSubjectEpoch extends PlatformSubject {
    authEpoch: PlatformAuthEpoch;
    accountStatus: PlatformUserStatus;
    registrationStatus: PlatformStatus;
    registrationApproval: PlatformApproval;
}
/** Complete effective state. Pending target mode is deliberately absent. */
export interface HostPolicySnapshot {
    schemaVersion: 1;
    hostId: string;
    policyRevision: number;
    mode: PlatformMode;
    hostEpoch: number;
    hostStatus: PlatformStatus;
    hostApproval: PlatformApproval;
    exclusiveOwnerAccountId: string | null;
    issuedAt: number;
    expiresAt: number;
    members: PlatformMember[];
    phoneGrants: PlatformPhoneGrant[];
    subjectEpochs: PlatformSubjectEpoch[];
    revokedLoginSessions: LoginRevocation[];
    /** Present only for a signed policy granting the complete fixed-owner history domain. */
    fixedOwnerDomainId?: string;
    /** Omitted for hosts with no active Bot dispatch grants. */
    botHostGrants?: BotDshHostGrant[];
}
export declare const CONTROL_OPERATION_TYPES: readonly ["user.profile.set", "user.status.set", "user.role.set", "registration.approval.set", "registration.status.set", "instance.approval.set", "instance.status.set", "instance.member.set", "instance.phone-grant.set", "instance.mode.set", "session.owner.assign"];
export type ControlOperationType = typeof CONTROL_OPERATION_TYPES[number];
export type OperationStatus = 'submitted' | 'pending_sync' | 'applying' | 'applied' | 'blocked' | 'failed' | 'unknown';
export interface ControlPayloads {
    'user.profile.set': {
        accountId: string;
        displayName: string;
    };
    'user.status.set': {
        accountId: string;
        status: PlatformUserStatus;
    };
    'user.role.set': {
        accountId: string;
        role: PlatformRole;
    };
    'registration.approval.set': {
        registrationId: string;
        approved: boolean;
    };
    'registration.status.set': {
        registrationId: string;
        status: PlatformStatus;
    };
    'instance.approval.set': {
        hostId: string;
        approved: boolean;
    };
    'instance.status.set': {
        hostId: string;
        status: PlatformStatus;
    };
    'instance.member.set': {
        hostId: string;
        accountId: string;
        status: PlatformStatus;
    };
    'instance.phone-grant.set': PlatformSubject & {
        status: PlatformStatus;
    };
    'instance.mode.set': {
        hostId: string;
    } & ({
        mode: 'exclusive';
        exclusiveOwnerAccountId: string;
    } | {
        mode: 'shared';
        exclusiveOwnerAccountId: null;
    });
    'session.owner.assign': {
        hostId: string;
        sessionId: string;
        ownerAccountId: string;
        expectedAclRevision?: number;
    };
}
export type ControlOperation = {
    [K in ControlOperationType]: {
        schemaVersion: 1;
        operationId: string;
        type: K;
        payload: ControlPayloads[K];
        status: OperationStatus;
        requestedBy: string;
        requestedAt: number;
        updatedAt: number;
        expectedRevision: number;
        desiredRevision: number;
        resultRevision: number | null;
        controlCursor: number;
        payloadHash: string;
        lastReconciledAt: number | null;
        error: PlatformErrorCode | null;
    };
}[ControlOperationType];
export interface SessionAccess {
    schemaVersion: 1;
    hostId: string;
    sessionId: string;
    ownerAccountId: string | null;
    visibility: 'private' | 'shared';
    sharedWithAccountIds: string[];
    aclRevision: number;
}
export interface BusinessOperation {
    schemaVersion: 1;
    operationId: string;
    hostId: string;
    accountId: string;
    type: 'session.create' | 'session.fork';
    sourceSessionId: string | null;
    /** Canonical request bytes' SHA-256, not an arbitrary client supplied comparison key. */
    requestDigest: string;
    principal: Principal;
    admittedPolicyRevision: number;
    sourceAclRevision: number | null;
    status: 'intent' | 'host_dispatched' | 'host_recorded' | 'committed' | 'failed' | 'unknown';
    evidence: {
        requestId: string | null;
        messageId: string | null;
        sequence: number | null;
    };
    sessionId: string | null;
    createdAt: number;
    updatedAt: number;
}
export interface AccountContextV2 {
    schemaVersion: 1;
    version: 2;
    capability: typeof CAP_ACCOUNT_CONTEXT_V2;
    principal: Principal;
    account: {
        accountId: string;
        displayName: string;
    };
    scope: {
        accountId: string;
        hostId: string;
        registrationId: string;
        bindingId: string;
    };
    mode: PlatformMode;
    actions: ('session.read' | 'session.create' | 'session.fork' | 'session.share')[];
    leaseExpiresAt: number;
    policyExpiresAt: number;
}
export type PlatformAudience = {
    kind: 'host';
    hostId: string;
} | {
    kind: 'device';
    deviceId: string;
} | {
    kind: 'platform';
    platformId: string;
};
export type PlatformProofPurpose = 'app-login' | 'app-refresh' | 'app-register' | 'lease-request' | 'business-handshake' | 'host-register' | 'host-control' | 'host-control-ack' | 'session-share';
export interface PlatformChallenge {
    schemaVersion: 1;
    challengeId: string;
    nonce: string;
    purpose: PlatformProofPurpose;
    issuer: string;
    audience: PlatformAudience;
    subject: PlatformSubject | null;
    origin: string;
    method: 'POST' | 'GET';
    path: string;
    bodyDigest: string;
    connectionNonce: string | null;
    loginSessionId: string | null;
    leaseId: string | null;
    bindingId: string | null;
    issuedAt: number;
    expiresAt: number;
}
export interface PlatformProof {
    schemaVersion: 1;
    challenge: PlatformChallenge;
    keyFingerprint: string;
}
export interface PlatformTimeRequest {
    schemaVersion: 1;
    challengeId: string;
    nonce: string;
    origin: string;
    audience: PlatformAudience;
}
/** Independent authority signature; request has no trusted-time prerequisite. */
export interface PlatformTimeResponse {
    schemaVersion: 1;
    request: PlatformTimeRequest;
    serverTime: number;
    issuedAt: number;
    expiresAt: number;
}
export declare const PLATFORM_SHARE_RECEIPT_LIFETIME_MS = 60000;
export interface SessionShareReceipt {
    schemaVersion: 1;
    operationId: string;
    hostId: string;
    sessionId: string;
    ownerAccountId: string;
    sharedWithDigest: string;
    expectedAclRevision: number;
    nonce: string;
    issuedAt: number;
    expiresAt: number;
}
export interface PlatformPayloads {
    'business-lease': BusinessLease;
    'host-policy': HostPolicySnapshot;
    'login-revocation': LoginRevocation;
    'app-proof': PlatformProof;
    'host-proof': PlatformProof;
    'platform-time': PlatformTimeResponse;
    'session-share-receipt': SessionShareReceipt;
    'bot-dsh-lease': BotDshLease;
    'bot-dsh-config-lease': BotDshConfigLease;
}
export type PlatformPurpose = keyof PlatformPayloads;
export type PlatformSigned<T extends PlatformPurpose = PlatformPurpose> = T extends PlatformPurpose ? {
    schemaVersion: 1;
    purpose: T;
    issuer: string;
    audience: PlatformAudience;
    kid: string;
    payload: PlatformPayloads[T];
    signature: string;
} : never;
type Check = (value: unknown) => boolean;
export declare function platformExact(value: unknown, fields: Record<string, Check>): boolean;
export declare const platformInteger: Check;
export declare function isPlatformBase64url(value: unknown, bytes: number): value is string;
export declare const isBotNodeId: (v: unknown) => v is string;
export declare const isPlatformAccountId: (value: unknown) => value is string;
export declare const isPlatformSessionId: (value: unknown) => value is string;
export declare const isPlatformBusinessOperationId: (value: unknown) => value is string;
export declare const isPlatformShareTargetList: (value: unknown) => value is string[];
/** Configuration may spell out the default port or use mixed case. Wire identities are canonical. */
export declare function parsePublicPlatformOrigin(value: unknown): string | null;
export declare const isPublicPlatformOrigin: (value: unknown) => value is string;
export interface OverlayEnrollRequest {
    registrationId: string;
    deviceId: string;
}
export interface OverlayEnrollResponse {
    authKey: string;
    hostname: string;
    expiresAt: number;
    keyId: string;
}
export interface OverlayNodeRequest extends OverlayEnrollRequest {
    tailscaleDeviceId: string;
    hostname: string;
}
export interface OverlayNodeResponse {
    status: 'enrolled';
}
export declare const parseOverlayEnrollRequest: (v: unknown) => OverlayEnrollRequest | null;
export declare const parseOverlayEnrollResponse: (v: unknown) => OverlayEnrollResponse | null;
export declare const parseOverlayNodeRequest: (v: unknown) => OverlayNodeRequest | null;
export declare const parseOverlayNodeResponse: (v: unknown) => OverlayNodeResponse | null;
export declare const parsePrincipal: (v: unknown) => Principal | null;
export declare const parseBusinessLease: (v: unknown) => BusinessLease | null;
export declare const parseLoginRevocation: (v: unknown) => LoginRevocation | null;
export declare const parseHostPolicySnapshot: (v: unknown) => HostPolicySnapshot | null;
export declare const parsePlatformBusinessBinding: (v: unknown) => PlatformBusinessBinding | null;
export declare const parseControlOperation: (v: unknown) => ControlOperation | null;
export declare const parseBusinessOperation: (v: unknown) => BusinessOperation | null;
export declare const parseSessionAccess: (v: unknown) => SessionAccess | null;
export declare const parsePlatformChallenge: (v: unknown) => PlatformChallenge | null;
export declare const parsePlatformProof: (v: unknown) => PlatformProof | null;
export declare const parsePlatformSigned: (v: unknown) => {
    schemaVersion: 1;
    purpose: "business-lease";
    issuer: string;
    audience: PlatformAudience;
    kid: string;
    payload: BusinessLease;
    signature: string;
} | {
    schemaVersion: 1;
    purpose: "host-policy";
    issuer: string;
    audience: PlatformAudience;
    kid: string;
    payload: HostPolicySnapshot;
    signature: string;
} | {
    schemaVersion: 1;
    purpose: "login-revocation";
    issuer: string;
    audience: PlatformAudience;
    kid: string;
    payload: LoginRevocation;
    signature: string;
} | {
    schemaVersion: 1;
    purpose: "app-proof";
    issuer: string;
    audience: PlatformAudience;
    kid: string;
    payload: PlatformProof;
    signature: string;
} | {
    schemaVersion: 1;
    purpose: "host-proof";
    issuer: string;
    audience: PlatformAudience;
    kid: string;
    payload: PlatformProof;
    signature: string;
} | {
    schemaVersion: 1;
    purpose: "platform-time";
    issuer: string;
    audience: PlatformAudience;
    kid: string;
    payload: PlatformTimeResponse;
    signature: string;
} | {
    schemaVersion: 1;
    purpose: "session-share-receipt";
    issuer: string;
    audience: PlatformAudience;
    kid: string;
    payload: SessionShareReceipt;
    signature: string;
} | {
    schemaVersion: 1;
    purpose: "bot-dsh-lease";
    issuer: string;
    audience: PlatformAudience;
    kid: string;
    payload: BotDshLease;
    signature: string;
} | {
    schemaVersion: 1;
    purpose: "bot-dsh-config-lease";
    issuer: string;
    audience: PlatformAudience;
    kid: string;
    payload: BotDshConfigLease;
    signature: string;
} | null;
export declare const parsePlatformTimeRequest: (v: unknown) => PlatformTimeRequest | null;
export declare const parsePlatformTimeResponse: (v: unknown) => PlatformTimeResponse | null;
export declare const parseSessionShareReceipt: (v: unknown) => SessionShareReceipt | null;
export declare const parseAccountContextV2: (v: unknown) => AccountContextV2 | null;
export {};
