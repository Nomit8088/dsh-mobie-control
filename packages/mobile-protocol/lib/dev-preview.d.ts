export declare const CAP_DEV_PREVIEW: "dev-preview/v1";
export declare const DEV_PREVIEW_PATH_PREFIX: "/mobile/v3/dev-preview/";
export declare const DEV_PREVIEW_TOKEN_HEADER: "x-cetus-preview-token";
export declare const DEV_PREVIEW_LIMITS: {
    readonly minPort: 1024;
    readonly maxPort: 65535;
    readonly maxPathChars: 2048;
    readonly maxRequestBodyBytes: number;
    readonly maxResponseBodyBytes: number;
    readonly maxConcurrentHttpPerSession: 16;
    readonly maxConcurrentHttpGlobal: 32;
    readonly maxConcurrentWsPerSession: 4;
    readonly maxConcurrentWsGlobal: 8;
    readonly maxSessionsPerConnection: 2;
    readonly maxSessionsGlobal: 4;
    readonly sessionTtlMs: number;
    readonly sessionIdleTimeoutMs: number;
    readonly renewAfterMs: number;
    readonly upstreamConnectTimeoutMs: 5000;
    readonly upstreamHeaderTimeoutMs: 15000;
    readonly upstreamRequestTimeoutMs: 30000;
    readonly wsIdleTimeoutMs: 120000;
    readonly maxCandidates: 32;
    readonly maxAllowedRanges: 32;
};
export interface DevPreviewPortRange {
    min: number;
    max: number;
}
export interface DevPreviewPortCandidate {
    port: number;
    host: "127.0.0.1" | "::1";
    status?: number;
    server?: string;
}
export interface DevPreviewPortsArgs {
    sessionId: string;
}
export interface DevPreviewPortsValue {
    candidates: DevPreviewPortCandidate[];
    allowedRanges: DevPreviewPortRange[];
}
export interface DevPreviewOpenArgs {
    sessionId: string;
    port: number;
    path?: string;
}
export interface DevPreviewOpenValue {
    previewId: string;
    token: string;
    port: number;
    initialPath: string;
    expiresAt: number;
    renewAfterMs: number;
}
export interface DevPreviewRenewArgs {
    previewId: string;
}
export interface DevPreviewRenewValue {
    previewId: string;
    expiresAt: number;
    renewAfterMs: number;
}
export interface DevPreviewCloseArgs {
    previewId: string;
}
export interface DevPreviewCloseValue {
    closed: boolean;
}
export interface DevPreviewMethodArgsMap {
    "dev-preview/ports": DevPreviewPortsArgs;
    "dev-preview/open": DevPreviewOpenArgs;
    "dev-preview/renew": DevPreviewRenewArgs;
    "dev-preview/close": DevPreviewCloseArgs;
}
export interface DevPreviewMethodValueMap {
    "dev-preview/ports": DevPreviewPortsValue;
    "dev-preview/open": DevPreviewOpenValue;
    "dev-preview/renew": DevPreviewRenewValue;
    "dev-preview/close": DevPreviewCloseValue;
}
export declare function isValidDevPreviewPort(port: unknown): port is number;
export declare function isValidDevPreviewId(value: unknown): value is string;
export declare function isValidDevPreviewToken(value: unknown): value is string;
/**
 * Validates and normalizes an initial preview path (e.g. `"/"`, `"/login?next=1"`).
 * Rejects scheme/authority prefixes (`//evil`, `http://...`), backslashes, fragments,
 * control characters, and `..` path traversal segments.
 */
export declare function normalizeDevPreviewPath(raw: unknown): string;
export declare function parseDevPreviewPortsArgs(input: unknown): DevPreviewPortsArgs;
export declare function parseDevPreviewPortsValue(input: unknown): DevPreviewPortsValue;
export declare function parseDevPreviewOpenArgs(input: unknown): DevPreviewOpenArgs;
export declare function parseDevPreviewOpenValue(input: unknown): DevPreviewOpenValue;
export declare function parseDevPreviewRenewArgs(input: unknown): DevPreviewRenewArgs;
export declare function parseDevPreviewRenewValue(input: unknown): DevPreviewRenewValue;
export declare function parseDevPreviewCloseArgs(input: unknown): DevPreviewCloseArgs;
export declare function parseDevPreviewCloseValue(input: unknown): DevPreviewCloseValue;
