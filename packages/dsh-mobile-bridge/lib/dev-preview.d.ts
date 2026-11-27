import { type IncomingMessage, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { DEV_PREVIEW_LIMITS, type DevPreviewCloseValue, type DevPreviewOpenArgs, type DevPreviewOpenValue, type DevPreviewPortRange, type DevPreviewPortsValue, type DevPreviewRenewValue } from "@dsh-mobile/protocol";
export declare const DEFAULT_DEV_PREVIEW_ALLOWED_RANGES: readonly DevPreviewPortRange[];
/**
 * Unbypassable host infrastructure / database / local-control ports.
 * Dynamic ports (Bridge TLS, Bridge admin, DSH webServer, Gateway origin) are merged on top.
 */
export declare const HARD_DENIED_INFRA_PORTS: ReadonlySet<number>;
export interface DevPreviewOwner {
    readonly connectionId: string;
    readonly generation: number;
    readonly bindingId: string;
    readonly deviceId: string;
    readonly accountId: string;
    readonly authorize: () => void;
}
export interface DevPreviewServiceOptions {
    enabled?: boolean;
    allowedPorts?: string | readonly (number | string | DevPreviewPortRange)[];
    blockedPorts?: string | readonly number[];
    /** Live supplier of unbypassable local ports (bridge TLS, admin, DSH webServer, gateway). */
    hardDeniedPorts?: () => ReadonlySet<number>;
    /** Confirms the target session exists and is accessible to this connection. */
    resolveSessionExists: (sessionId: string) => Promise<boolean>;
    /** Optional override for test determinism. */
    now?: () => number;
    /** Optional byte/limit overrides for deterministic tests (never relaxed above protocol defaults in prod). */
    limits?: Partial<typeof DEV_PREVIEW_LIMITS>;
    log?: (level: "info" | "warn" | "error", message: string) => void;
}
export declare function extractPortFromOrigin(origin: string | undefined): number | undefined;
export declare function parseDevPreviewPortRanges(input: string | readonly (number | string | DevPreviewPortRange)[] | undefined): DevPreviewPortRange[];
export declare function parseDevPreviewBlockedPorts(input: string | readonly number[] | undefined): Set<number>;
/**
 * Rewrites safe same-port loopback Location headers to relative paths and blocks
 * redirects targeting any other port or external host.
 */
export declare function sanitizeUpstreamLocation(location: string, targetPort: number): {
    ok: true;
    value: string;
} | {
    ok: false;
};
export declare class DevPreviewService {
    private readonly enabled;
    private readonly allowedRanges;
    private readonly blockedPorts;
    private readonly hardDeniedPorts;
    private readonly resolveSessionExists;
    private readonly now;
    private readonly limits;
    private readonly log;
    private readonly sessions;
    private readonly recentPortsBySession;
    private globalInFlightHttp;
    private globalInFlightWs;
    private disposed;
    constructor(options: DevPreviewServiceOptions);
    get available(): boolean;
    private effectiveHardDenied;
    isPortAllowed(port: number): boolean;
    private sameOwner;
    private isSessionAlive;
    private destroySession;
    maintain(): void;
    revokeConnection(connectionId: string): void;
    revokeSession(sessionId: string, accountId?: string): void;
    dispose(): void;
    discoverPorts(sessionId: string, authorize: () => void, signal?: AbortSignal): Promise<DevPreviewPortsValue>;
    open(owner: DevPreviewOwner, args: DevPreviewOpenArgs, signal?: AbortSignal): Promise<DevPreviewOpenValue>;
    renew(owner: DevPreviewOwner, previewId: string): DevPreviewRenewValue;
    close(owner: DevPreviewOwner, previewId: string): DevPreviewCloseValue;
    private authenticateRequest;
    /**
     * Handles incoming HTTPS requests under `/mobile/v3/dev-preview/<previewId>/*`.
     * Returns `false` if the path does not belong to dev-preview.
     */
    handleHttpRequest(req: IncomingMessage, res: ServerResponse): boolean;
    /**
     * Handles incoming WebSocket upgrades under `/mobile/v3/dev-preview/<previewId>/*`
     * (e.g. Vite HMR / Next Fast Refresh). Returns `false` if path is not dev-preview.
     */
    handleUpgrade(req: IncomingMessage, clientSocket: Duplex, head: Buffer): boolean;
}
