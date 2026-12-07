import type { BlockedAppRule } from "./types.ts";
export declare const DEFAULT_DATA_DIR: string;
export declare const DEFAULT_HELPER_APP_PATH: string;
export declare const DEFAULT_REVERSE_BRIDGE_URL = "ws://127.0.0.1:8789/internal/computer/v1";
export declare const DEFAULT_STREAM_PORT = 18790;
export declare const MAX_UNIX_SOCKET_PATH_BYTES = 100;
/** Default built-in sensitive application blacklist (docs/bot/mac-computer.md §4.2). */
export declare const DEFAULT_BLOCKED_APP_RULES: readonly BlockedAppRule[];
export interface DaemonConfigInput {
    readonly dataDir?: string;
    readonly socketPath?: string;
    readonly helperAppPath?: string;
    readonly authTokenFile?: string;
    readonly authToken?: string;
    readonly reverseBridgeUrl?: string;
    readonly streamBindHost?: string;
    readonly streamPort?: number;
    readonly tlsCertPath?: string;
    readonly tlsKeyPath?: string;
    readonly tlsMetaPath?: string;
    readonly auditLogPath?: string;
    readonly preventSleep?: boolean;
    readonly execEnabled?: boolean;
    readonly display?: {
        readonly primaryWidth?: number;
        readonly primaryHeight?: number;
        readonly botWidth?: number;
        readonly botHeight?: number;
    };
    readonly stream?: {
        readonly watchFps?: number;
        readonly watchQuality?: number;
        readonly takeoverFps?: number;
        readonly takeoverQuality?: number;
        readonly maxFrameBytes?: number;
        readonly authTimeoutMs?: number;
    };
    readonly control?: {
        readonly hidYieldSeconds?: number;
        readonly hidWaitTimeoutMs?: number;
        readonly ticketTtlMs?: number;
        readonly bridgeDisconnectGraceMs?: number;
    };
    readonly exec?: {
        readonly defaultTimeoutMs?: number;
        readonly maxTimeoutMs?: number;
        readonly maxOutputBytes?: number;
    };
    readonly extraBlockedBundleIds?: readonly string[];
    /** Test-only injection of local Tailscale IPv4 candidates. */
    readonly availableTailnetIpv4?: readonly string[];
}
export interface DaemonConfig {
    readonly dataDir: string;
    readonly socketPath: string;
    readonly helperAppPath: string;
    readonly authTokenFile: string;
    readonly authToken: string;
    readonly reverseBridgeUrl: string;
    readonly streamBindHost: string;
    readonly streamPort: number;
    readonly tlsCertPath: string;
    readonly tlsKeyPath: string;
    readonly tlsMetaPath: string;
    readonly auditLogPath: string;
    readonly preventSleep: boolean;
    readonly execEnabled: boolean;
    readonly display: {
        readonly primaryWidth: number;
        readonly primaryHeight: number;
        readonly botWidth: number;
        readonly botHeight: number;
    };
    readonly stream: {
        readonly watchFps: number;
        readonly watchQuality: number;
        readonly takeoverFps: number;
        readonly takeoverQuality: number;
        readonly maxFrameBytes: number;
        readonly authTimeoutMs: number;
    };
    readonly control: {
        readonly hidYieldSeconds: number;
        readonly hidWaitTimeoutMs: number;
        readonly ticketTtlMs: number;
        readonly bridgeDisconnectGraceMs: number;
    };
    readonly exec: {
        readonly defaultTimeoutMs: number;
        readonly maxTimeoutMs: number;
        readonly maxOutputBytes: number;
    };
    readonly blockedAppRules: readonly BlockedAppRule[];
}
/** Ensure the reverse bridge URL strictly points to local loopback only. */
export declare function validateLoopbackWsUrl(rawUrl: string): string;
/** Validate 256-bit shared secret (>= 32 bytes entropy: >= 43 base64url chars or >= 64 hex chars). */
export declare function validateSharedSecret(secret: string): string;
/** Generate a 256-bit secret file (mode 0600) if missing, or read and validate the existing one. */
export declare function ensureAuthTokenFile(filePath: string): Promise<string>;
export declare function resolveDaemonConfig(input?: DaemonConfigInput): Promise<DaemonConfig>;
export declare function loadDaemonConfigFromFile(filePath: string): Promise<DaemonConfig>;
