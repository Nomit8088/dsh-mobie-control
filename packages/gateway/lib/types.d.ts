import type { WebSocket } from "ws";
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
     * Directory served by the public read-only APK update routes
     * (docs/protocol.md §15). Defaults to `<dataDir>/updates`; pass an explicit
     * empty string to disable the endpoints entirely (e.g. the in-memory test DB,
     * where a relative default would resolve against the process CWD).
     */
    updatesDir?: string;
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
