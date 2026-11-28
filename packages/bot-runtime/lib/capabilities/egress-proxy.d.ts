import { type Socket } from "node:net";
import type { BotLedger } from "../ledger.ts";
export declare const BOT_EGRESS_BLOCKED_HEADER: "x-bot-egress-blocked";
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
export interface EgressDomainPolicy {
    readonly allowedDomains?: readonly string[];
    readonly blockedDomains?: readonly string[];
}
export interface EgressAuditEvent {
    readonly at: number;
    readonly nodeId?: string;
    readonly botId?: string;
    readonly accountId?: string;
    readonly contextKey?: string;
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
export interface EgressContextCredentials {
    readonly contextKey: string;
    readonly botId: string;
    readonly accountId: string;
    readonly username: string;
    readonly password: string;
}
export declare function sanitizeAuditHostname(raw: string): string;
export declare function isPublicDnsHostname(hostname: string): boolean;
/**
 * Matches a normalized public hostname against a node domain policy rule:
 * - `"example.com"` matches `"example.com"` and any subdomain `"*.example.com"`.
 * - `"*.example.com"` or `".example.com"` matches strictly subdomains `"a.example.com"`.
 */
export declare function matchesDomainRule(hostname: string, rule: string): boolean;
/**
 * Evaluates node-level `blockedDomains` (checked first, fail-closed) and
 * `allowedDomains` (if non-empty, fail-closed when unmatched) BEFORE DNS resolution.
 */
export declare function checkDomainPolicy(hostname: string, policy?: EgressDomainPolicy): {
    readonly allowed: true;
} | {
    readonly allowed: false;
    readonly reason: string;
};
/** Returns true only for globally routable public unicast IPv4/IPv6 addresses. */
export declare function isPublicUnicastIp(ip: string): boolean;
export interface ValidateBrowserUrlOptions extends EgressDomainPolicy {
    readonly allowedPorts?: ReadonlySet<number>;
}
/**
 * Validates browser navigation URLs before handing them to Playwright.
 * Blocks `file:`, `chrome:`, `chrome-extension:`, `javascript:`, `data:`, `blob:`,
 * bare IP literals, reserved suffixes, credentials, disallowed ports, and
 * node domain allow/blocklist violations.
 */
export declare function validateBrowserNavigationUrl(rawUrl: string, allowedPortsOrOptions?: ReadonlySet<number> | ValidateBrowserUrlOptions): {
    ok: true;
    url: URL;
    port: number;
} | {
    ok: false;
    reason: string;
    host?: string;
    port?: number;
};
export declare const defaultEgressDnsResolver: EgressDnsResolver;
export declare const defaultEgressConnector: EgressSocketConnector;
export declare function resolveAndValidateEgressTarget(hostname: string, port: number, options?: {
    resolve?: EgressDnsResolver;
    allowedPorts?: ReadonlySet<number>;
    allowedDomains?: readonly string[];
    blockedDomains?: readonly string[];
}): Promise<EgressFilterResult>;
export interface EgressProxyOptions extends EgressDomainPolicy {
    readonly nodeId?: string;
    readonly ledger?: BotLedger;
    readonly resolve?: EgressDnsResolver;
    readonly connect?: EgressSocketConnector;
    readonly allowedPorts?: ReadonlySet<number>;
    readonly username?: string;
    readonly password?: string;
    /** When false, no default credential is pre-registered (multi-context mode). Defaults to true for M0 compatibility. */
    readonly registerDefaultCredential?: boolean;
    readonly requestTimeoutMs?: number;
    /** Per-(botId, accountId, targetHost) sliding window request cap per minute. Undefined disables rate limiting. */
    readonly maxDomainRequestsPerMinute?: number;
    readonly rateLimitWindowMs?: number;
    readonly now?: () => number;
    readonly onAudit?: (event: EgressAuditEvent) => void;
}
export interface RunningEgressProxy {
    readonly host: "127.0.0.1";
    readonly port: number;
    readonly serverUrl: string;
    readonly username: string;
    readonly password: string;
    readonly auditEvents: readonly EgressAuditEvent[];
    issueContextCredentials(input: {
        readonly contextKey: string;
        readonly botId: string;
        readonly accountId: string;
        readonly username?: string;
        readonly password?: string;
    }): EgressContextCredentials;
    revokeContextCredentials(contextKey: string): boolean;
    hasContextCredentials(contextKey: string): boolean;
    activeSocketCount(contextKey?: string): number;
    getLastBlockedEvent(contextKey: string): EgressAuditEvent | null;
    clearLastBlockedEvent(contextKey: string): void;
    close(): Promise<void>;
}
/**
 * In-process loopback HTTP/CONNECT filtering proxy (ADR-4).
 *
 * Security invariants:
 * - Binds strictly to `127.0.0.1` on an ephemeral port.
 * - Requires per-context random `Proxy-Authorization: Basic` credentials with dynamic
 *   revocation (`revokeContextCredentials`) that immediately severs active sockets.
 * - Enforces node-level `blockedDomains` / `allowedDomains` BEFORE DNS resolution.
 * - Enforces per-`(botId, accountId, targetHost)` sliding-window rate limits.
 * - Rejects bare IPs, reserved/internal suffixes, and disallowed ports.
 * - Resolves ALL A/AAAA records and rejects if ANY record is non-public unicast.
 * - Re-checks credential revocation after async DNS before dialing upstream.
 * - Dials the validated literal IP directly via a one-shot `new HttpAgent({ keepAlive: false })`
 *   and forces `Connection: close` to defeat DNS rebinding and connection pooling across TTLs.
 * - Synchronously calls `req.pause()` before any `await` and `server.closeAllConnections()` on shutdown.
 * - Emits strictly sanitized audit events (`nodeId, botId, accountId, targetHost, targetPort, outcome, reason`)
 *   with zero query strings, paths, bodies, form inputs, or cookies.
 */
export declare function startEgressFilterProxy(options?: EgressProxyOptions): Promise<RunningEgressProxy>;
