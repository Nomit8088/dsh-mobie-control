import { type WebhookErrorCode } from '@dsh-mobile/protocol';
export declare const WEBHOOK_REQUEST_TIMEOUT_MS = 8000;
export declare function isAllowedWebhookPort(port: number): boolean;
export declare function isPublicDnsHostname(hostname: string): boolean;
/** Strict static URL validation: HTTPS only, public DNS hostname, allowed port, no credentials/fragment. */
export declare function parseWebhookUrl(raw: string): URL | null;
/** Returns true only for globally routable public unicast IPv4/IPv6 addresses. */
export declare function isPublicUnicastIp(ip: string): boolean;
/** Redact tokens in path segments and query parameter values for UI display and safe logging. */
export declare function maskWebhookUrl(raw: string): string;
export interface WebhookHttpRequest {
    url: string;
    headers: Record<string, string>;
    body: string;
}
export type WebhookHttpResult = {
    ok: true;
    status: number;
    body: string;
    retryAfterMs?: number;
} | {
    ok: false;
    errorCode: WebhookErrorCode;
    status?: number;
    retryAfterMs?: number;
};
export interface WebhookTransport {
    send(req: WebhookHttpRequest, signal: AbortSignal): Promise<WebhookHttpResult>;
}
export type DnsResolver = (hostname: string) => Promise<readonly {
    address: string;
    family: 4 | 6;
}[]>;
/**
 * SSRF-hardened HTTPS transport:
 * 1. Re-validates URL statically on every send.
 * 2. Resolves all DNS A/AAAA records and verifies EVERY resolved IP is public unicast.
 * 3. Pins the verified IP in the TLS connection lookup while preserving SNI and cert hostname check (no DNS rebinding).
 * 4. Never follows 3xx redirects; enforces bounded timeout and 8 KiB response cap.
 */
export declare function createSecureWebhookTransport(options?: {
    resolve?: DnsResolver;
    timeoutMs?: number;
}): WebhookTransport;
