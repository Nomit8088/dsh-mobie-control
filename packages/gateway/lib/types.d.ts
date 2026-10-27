import type { WebSocket } from "ws";
export declare const GATEWAY_VERSION = "0.0.0";
export interface GatewayConfig {
    port?: number;
    host?: string;
    adminPort?: number;
    adminHost?: string;
    dataDir: string;
    gatewayId?: string;
    sessionTtlMs?: number;
    challengeTtlMs?: number;
    joinCodeTtlMs?: number;
    publicIp?: string;
    /** Loopback admin bearer token. Loaded from dataDir/admin.token when omitted. */
    adminToken?: string;
    /** Shared uplink secret. Loaded from dataDir/worker.credential when omitted. */
    workerCredential?: string;
    rateLimitMax?: number;
    rateLimitWindowMs?: number;
    uplinkTimeoutMs?: number;
    revalidateIntervalMs?: number;
    revalidateGraceMs?: number;
    /** Custom TLS material if already loaded */
    tls?: {
        certPem: string;
        keyPem: string;
        spkiFingerprint: string;
    };
    /**
     * Directory served by the public read-only APK update routes and written by the
     * loopback admin upload routes (docs/protocol.md §15). Defaults to
     * `<dataDir>/updates`; pass an explicit empty string to disable both entirely
     * (e.g. the in-memory test DB, where a relative default would resolve against
     * the process CWD).
     */
    updatesDir?: string;
    /**
     * base64url Ed25519 release public key used to verify a manifest at activation
     * time (docs/protocol.md §15.4). Defaults to the key the app pins, so the
     * gateway and the phone can never disagree about authenticity. Override only
     * when rotating the release key.
     *
     * `null` (JS callers only; TypeScript should just omit it) or `""` means "this
     * gateway cannot verify": activation fails closed with
     * `verification-unavailable` rather than silently accepting an unchecked
     * manifest. Only an ABSENT value selects the pinned default — spelled out
     * because `null ?? default` would otherwise turn an explicit "no key" into
     * "verify with the pinned key".
     */
    updatePublicKey?: string | null;
}
export interface HostRecord {
    host_id: string;
    name: string;
    platform: string;
    host_pubkey: string;
    dsh_version: string | null;
    bridge_version: string | null;
    created_at: number;
    last_seen_at: number | null;
    revoked_at: number | null;
}
export interface DeviceRecord {
    device_id: string;
    name: string | null;
    platform: string | null;
    device_pubkey: string;
    created_at: number;
    revoked_at: number | null;
}
export interface BindingRecord {
    binding_id: string;
    host_id: string;
    device_id: string;
    role: string;
    auth_epoch: number;
    created_at: number;
    revoked_at: number | null;
}
export interface DeviceSessionRecord {
    token_hash: string;
    device_id: string;
    issued_at: number;
    expires_at: number;
    revoked_at: number | null;
}
export interface JoinCodeRecord {
    code_hash: string;
    purpose: "host-enroll" | "device-enroll";
    expires_at: number;
    claimed_at: number | null;
    claimed_by: string | null;
}
export interface AuditRecord {
    id?: number;
    at: number;
    kind: string;
    actor: string | null;
    subject: string | null;
    detail: string | null;
}
/**
 * One activation of a signed update manifest (docs/protocol.md §15.4).
 *
 * This is a ledger, not the source of truth: what is live is whatever the
 * `manifest` file holds. Keeping the exact manifest bytes here is what makes a
 * withdrawn release re-activatable without re-signing, which is the only remedy
 * that exists after a bad build has already been shipped once.
 */
export interface UpdateReleaseRecord {
    id: number;
    versionCode: number;
    versionName: string;
    artifact: string;
    sha256: string;
    sizeBytes: number;
    manifestSha256: string;
    manifestText: string;
    fileUrl: string;
    expiresAt: number;
    activatedAt: number;
    deactivatedAt: number | null;
    actor: string | null;
}
export interface UplinkClient {
    ws: WebSocket;
    hostId: string;
    hostName: string;
    platform: string;
    hostPubKey: string;
    dshVersion?: string;
    bridgeVersion?: string;
    caps: string[];
    authSynced: boolean;
    connectedAt: number;
    lastPingAt: number;
}
export interface RelayLink {
    linkId: string;
    hostId: string;
    deviceId: string;
    bindingId: string;
    authEpoch: number;
    phoneWs: WebSocket;
    uplink: UplinkClient;
    createdAt: number;
    lastRevalidateAt: number;
    revalidateSentAt?: number;
}
