import { type Socket } from "node:net";
export type EgressDnsRecord = {
    readonly address: string;
    readonly family: 4 | 6;
};
export type EgressDnsResolver = (hostname: string) => Promise<readonly EgressDnsRecord[]>;
export interface EgressDialTarget {
    readonly hostname: string;
    readonly pinnedIp: string;
    readonly family: 4 | 6;
    readonly port: number;
}
export type EgressSocketConnector = (target: EgressDialTarget) => Socket;
export interface EgressAuditEvent {
    readonly method: string;
    readonly targetHost: string;
    readonly targetPort: number;
    readonly outcome: "allowed" | "blocked";
    readonly reason: string;
    readonly pinnedIp?: string;
}
export interface EgressFilterResult {
    readonly allowed: boolean;
    readonly reason: string;
    readonly pinned?: EgressDialTarget;
}
export declare function isPublicDnsHostname(hostname: string): boolean;
/** Returns true only for globally routable public unicast IPv4/IPv6 addresses. */
export declare function isPublicUnicastIp(ip: string): boolean;
/**
 * Validates browser navigation URLs before handing them to Playwright.
 * Blocks `file:`, `chrome:`, `chrome-extension:`, `javascript:`, `data:`, `blob:`,
 * bare IP literals, reserved suffixes, credentials, and disallowed ports.
 */
export declare function validateBrowserNavigationUrl(rawUrl: string, allowedPorts?: ReadonlySet<number>): {
    ok: true;
    url: URL;
} | {
    ok: false;
    reason: string;
};
export declare const defaultEgressDnsResolver: EgressDnsResolver;
export declare const defaultEgressConnector: EgressSocketConnector;
export declare function resolveAndValidateEgressTarget(hostname: string, port: number, options?: {
    resolve?: EgressDnsResolver;
    allowedPorts?: ReadonlySet<number>;
}): Promise<EgressFilterResult>;
export interface EgressProxyOptions {
    readonly resolve?: EgressDnsResolver;
    readonly connect?: EgressSocketConnector;
    readonly allowedPorts?: ReadonlySet<number>;
    readonly username?: string;
    readonly password?: string;
    readonly requestTimeoutMs?: number;
    readonly onAudit?: (event: EgressAuditEvent) => void;
}
export interface RunningEgressProxy {
    readonly host: "127.0.0.1";
    readonly port: number;
    readonly serverUrl: string;
    readonly username: string;
    readonly password: string;
    readonly auditEvents: readonly EgressAuditEvent[];
    close(): Promise<void>;
}
/**
 * In-process loopback HTTP/CONNECT filtering proxy (ADR-4).
 *
 * Security invariants:
 * - Binds strictly to `127.0.0.1` on an ephemeral port.
 * - Requires per-context random `Proxy-Authorization: Basic` credentials.
 * - Rejects bare IPs, reserved/internal suffixes, and disallowed ports.
 * - Resolves ALL A/AAAA records and rejects if ANY record is non-public unicast.
 * - Dials the validated literal IP directly (no second DNS lookup -> defeats DNS rebinding).
 * - Forces `Connection: close` to upstream on plain HTTP requests so subsequent requests
 *   after DNS rebinding cannot reuse a stale upstream connection.
 */
export declare function startEgressFilterProxy(options?: EgressProxyOptions): Promise<RunningEgressProxy>;
