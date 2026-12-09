export declare const GATEWAY_VERSION = "0.1.0";
export interface GatewayConfig {
    port?: number;
    host?: string;
    adminPort?: number;
    adminHost?: string;
    dataDir: string;
    gatewayId?: string;
    publicIp?: string;
    /** Loopback admin bearer token. Loaded from dataDir/admin.token when omitted. */
    adminToken?: string;
    /** Existing TLS identity is reused when omitted. */
    tls?: {
        certPem: string;
        keyPem: string;
        spkiFingerprint: string;
    };
    /** Publish directory, default <dataDir>/updates. Empty disables update routes. */
    updatesDir?: string;
    /** Ed25519 release public key. Omission uses the pinned default;
     * explicit null/empty fails activation closed with verification-unavailable.
     */
    updatePublicKey?: string | null;
}
export interface AuditRecord {
    id?: number;
    at: number;
    kind: string;
    actor: string | null;
    subject: string | null;
    detail: string | null;
}
/** Activation ledger; exact manifest bytes allow reactivation without re-signing.
 * The public manifest file remains the source of truth for the current feed.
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
