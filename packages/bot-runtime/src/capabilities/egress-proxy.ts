import { randomBytes, timingSafeEqual } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import {
  Agent as HttpAgent,
  createServer as createHttpServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { connect as netConnect, isIP, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import type { BotLedger } from "../ledger.ts";

/**
 * Reserved / internal DNS suffixes blocked at the egress boundary.
 * Aligned with `packages/gateway/src/platform-webhook-net.ts`.
 */
const BLOCKED_HOSTNAME_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".lan",
  ".home",
  ".arpa",
  ".ts.net",
  ".localdomain",
  ".corp",
  ".intranet",
  ".private",
] as const;

const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const PUBLIC_TLD = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/;
const DEFAULT_ALLOWED_PORTS: ReadonlySet<number> = new Set([80, 443]);

export const BOT_EGRESS_BLOCKED_HEADER = "x-bot-egress-blocked" as const;

export type EgressDnsRecord = { readonly address: string; readonly family: 4 | 6 };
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

interface StoredContextCredential extends EgressContextCredentials {
  readonly expectedAuthHeader: string;
  readonly sockets: Set<Duplex>;
  revoked: boolean;
}

export function sanitizeAuditHostname(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .split(/[/?#\s]/, 1)[0] ?? "";
  if (!cleaned) return "<invalid>";
  return cleaned.length > 253 ? cleaned.slice(0, 253) : cleaned;
}

export function isPublicDnsHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (!lower || lower.length > 253 || lower.endsWith(".") || lower.startsWith(".")) return false;
  if (lower.startsWith("[") || lower.endsWith("]") || isIP(lower) !== 0) return false;
  if (lower === "localhost" || BLOCKED_HOSTNAME_SUFFIXES.some(suffix => lower.endsWith(suffix))) return false;
  const labels = lower.split(".");
  if (labels.length < 2) return false;
  if (!labels.every(label => DNS_LABEL.test(label))) return false;
  const tld = labels[labels.length - 1]!;
  return PUBLIC_TLD.test(tld);
}

/**
 * Matches a normalized public hostname against a node domain policy rule:
 * - `"example.com"` matches `"example.com"` and any subdomain `"*.example.com"`.
 * - `"*.example.com"` or `".example.com"` matches strictly subdomains `"a.example.com"`.
 */
export function matchesDomainRule(hostname: string, rule: string): boolean {
  const host = hostname.trim().toLowerCase();
  const normalized = rule.trim().toLowerCase();
  if (!host || !normalized) return false;
  if (normalized.startsWith("*.")) {
    const suffix = normalized.slice(1); // ".example.com"
    return suffix.length > 2 && host.endsWith(suffix);
  }
  if (normalized.startsWith(".")) {
    return normalized.length > 2 && host.endsWith(normalized);
  }
  return host === normalized || host.endsWith(`.${normalized}`);
}

/**
 * Evaluates node-level `blockedDomains` (checked first, fail-closed) and
 * `allowedDomains` (if non-empty, fail-closed when unmatched) BEFORE DNS resolution.
 */
export function checkDomainPolicy(
  hostname: string,
  policy?: EgressDomainPolicy,
): { readonly allowed: true } | { readonly allowed: false; readonly reason: string } {
  if (!policy) return { allowed: true };
  const host = hostname.trim().toLowerCase();
  if (policy.blockedDomains && policy.blockedDomains.length > 0) {
    for (const rule of policy.blockedDomains) {
      if (matchesDomainRule(host, rule)) {
        return { allowed: false, reason: "blocked_domain" };
      }
    }
  }
  if (policy.allowedDomains && policy.allowedDomains.length > 0) {
    const matched = policy.allowedDomains.some(rule => matchesDomainRule(host, rule));
    if (!matched) {
      return { allowed: false, reason: "domain_not_in_allowlist" };
    }
  }
  return { allowed: true };
}

function parseIpv4Parts(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function isPublicIpv4(ip: string): boolean {
  const parts = parseIpv4Parts(ip);
  if (!parts) return false;
  const [a, b, c] = parts;
  if (a === 0) return false; // 0.0.0.0/8
  if (a === 10) return false; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return false; // 100.64.0.0/10 (CGNAT / Tailscale)
  if (a === 127) return false; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return false; // 169.254.0.0/16 link-local / cloud IMDS
  if (a === 172 && b >= 16 && b <= 31) return false; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return false; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return false; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return false; // 192.88.99.0/24 6to4 relay
  if (a === 192 && b === 168) return false; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return false; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return false; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved & broadcast
  return true;
}

function expandIpv6(raw: string): number[] | null {
  const zoneIndex = raw.indexOf("%");
  const ip = zoneIndex === -1 ? raw.toLowerCase() : raw.slice(0, zoneIndex).toLowerCase();
  const doubleColon = ip.split("::");
  if (doubleColon.length > 2) return null;
  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(":");
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (token.includes(".")) {
        if (i !== tokens.length - 1) return null;
        const v4 = parseIpv4Parts(token);
        if (!v4) return null;
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        out.push(Number.parseInt(token, 16));
      }
    }
    return out;
  };
  const left = parseSide(doubleColon[0]!);
  const right = doubleColon.length === 2 ? parseSide(doubleColon[1]!) : [];
  if (!left || !right) return null;
  if (doubleColon.length === 1) return left.length === 8 ? left : null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isPublicIpv6(ip: string): boolean {
  const groups = expandIpv6(ip);
  if (!groups) return false;
  const [g0, g1] = groups as [number, number, ...number[]];
  // Fail-closed: only Global Unicast 2000::/3 is eligible.
  // Excludes ::, ::1, ::ffff:0:0/96, 64:ff9b::/96, fc00::/7 (incl. Tailscale fd7a:115c:a1e0::/48), fe80::/10, ff00::/8.
  if ((g0 & 0xe000) !== 0x2000) return false;
  if (g0 === 0x2001 && g1 === 0x0db8) return false; // 2001:db8::/32 documentation
  if (g0 === 0x2001 && g1 === 0x0000) return false; // 2001::/32 Teredo
  if (g0 === 0x2001 && g1 === 0x0002 && groups[2] === 0) return false; // 2001:2::/48 benchmarking
  if (g0 === 0x2001 && (g1 & 0xfff0) === 0x0010) return false; // 2001:10::/28 ORCHID
  if (g0 === 0x2001 && (g1 & 0xfff0) === 0x0020) return false; // 2001:20::/28 ORCHIDv2
  if (g0 === 0x2002) return false; // 2002::/16 6to4
  return true;
}

/** Returns true only for globally routable public unicast IPv4/IPv6 addresses. */
export function isPublicUnicastIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return isPublicIpv4(ip);
  if (family === 6) return isPublicIpv6(ip);
  return false;
}

export interface ValidateBrowserUrlOptions extends EgressDomainPolicy {
  readonly allowedPorts?: ReadonlySet<number>;
}

/**
 * Validates browser navigation URLs before handing them to Playwright.
 * Blocks `file:`, `chrome:`, `chrome-extension:`, `javascript:`, `data:`, `blob:`,
 * bare IP literals, reserved suffixes, credentials, disallowed ports, and
 * node domain allow/blocklist violations.
 */
export function validateBrowserNavigationUrl(
  rawUrl: string,
  allowedPortsOrOptions: ReadonlySet<number> | ValidateBrowserUrlOptions = DEFAULT_ALLOWED_PORTS,
): { ok: true; url: URL; port: number } | { ok: false; reason: string; host?: string; port?: number } {
  const opts: ValidateBrowserUrlOptions =
    allowedPortsOrOptions instanceof Set
      ? { allowedPorts: allowedPortsOrOptions }
      : (allowedPortsOrOptions as ValidateBrowserUrlOptions);
  const allowedPorts = opts.allowedPorts ?? DEFAULT_ALLOWED_PORTS;

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "invalid_url" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: `blocked_scheme:${parsed.protocol}` };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, reason: "credentials_in_url_blocked", host: sanitizeAuditHostname(parsed.hostname) };
  }
  const port = parsed.port === "" ? (parsed.protocol === "https:" ? 443 : 80) : Number(parsed.port);
  if (!isPublicDnsHostname(parsed.hostname)) {
    return { ok: false, reason: "non_public_hostname", host: sanitizeAuditHostname(parsed.hostname), port };
  }
  if (!Number.isInteger(port) || !allowedPorts.has(port)) {
    return { ok: false, reason: `blocked_port:${port}`, host: sanitizeAuditHostname(parsed.hostname), port };
  }
  const domainCheck = checkDomainPolicy(parsed.hostname, opts);
  if (!domainCheck.allowed) {
    return { ok: false, reason: domainCheck.reason, host: sanitizeAuditHostname(parsed.hostname), port };
  }
  return { ok: true, url: parsed, port };
}

export const defaultEgressDnsResolver: EgressDnsResolver = async hostname => {
  const records = await dnsLookup(hostname, { all: true, verbatim: true });
  return records.filter((r): r is { address: string; family: 4 | 6 } => r.family === 4 || r.family === 6);
};

export const defaultEgressConnector: EgressSocketConnector = target =>
  netConnect({
    host: target.pinnedIp,
    port: target.port,
    family: target.family,
  });

export async function resolveAndValidateEgressTarget(
  hostname: string,
  port: number,
  options: {
    resolve?: EgressDnsResolver;
    allowedPorts?: ReadonlySet<number>;
    allowedDomains?: readonly string[];
    blockedDomains?: readonly string[];
  } = {},
): Promise<EgressFilterResult> {
  const allowedPorts = options.allowedPorts ?? DEFAULT_ALLOWED_PORTS;
  if (!isPublicDnsHostname(hostname)) {
    return { allowed: false, reason: "non_public_hostname" };
  }
  if (!Number.isInteger(port) || !allowedPorts.has(port)) {
    return { allowed: false, reason: `blocked_port:${port}` };
  }
  const domainCheck = checkDomainPolicy(hostname, {
    allowedDomains: options.allowedDomains,
    blockedDomains: options.blockedDomains,
  });
  if (!domainCheck.allowed) {
    return { allowed: false, reason: domainCheck.reason };
  }

  const resolveHost = options.resolve ?? defaultEgressDnsResolver;
  let records: readonly EgressDnsRecord[];
  try {
    records = await resolveHost(hostname);
  } catch {
    return { allowed: false, reason: "dns_resolution_failed" };
  }
  if (records.length === 0) {
    return { allowed: false, reason: "dns_empty" };
  }
  for (const record of records) {
    if (!isPublicUnicastIp(record.address)) {
      return { allowed: false, reason: `non_public_ip:${record.address}` };
    }
  }
  const chosen = records[0]!;
  return {
    allowed: true,
    reason: "allowed",
    pinned: {
      hostname: hostname.toLowerCase(),
      pinnedIp: chosen.address,
      family: chosen.family,
      port,
    },
  };
}

function parseConnectAuthority(authority: string): { hostname: string; port: number } | null {
  const trimmed = authority.trim();
  if (!trimmed) return null;
  // IPv6 literal form `[::1]:443` — extract cleanly so hostname check rejects it explicitly.
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    if (end === -1 || trimmed[end + 1] !== ":") return null;
    const hostname = trimmed.slice(0, end + 1);
    const port = Number(trimmed.slice(end + 2));
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { hostname, port };
  }
  const idx = trimmed.lastIndexOf(":");
  if (idx <= 0) return null;
  const hostname = trimmed.slice(0, idx);
  const port = Number(trimmed.slice(idx + 1));
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { hostname, port };
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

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
export async function startEgressFilterProxy(
  options: EgressProxyOptions = {},
): Promise<RunningEgressProxy> {
  const defaultUsername = options.username ?? `ctx_${randomBytes(8).toString("hex")}`;
  const defaultPassword = options.password ?? randomBytes(16).toString("hex");
  const allowedPorts = options.allowedPorts ?? DEFAULT_ALLOWED_PORTS;
  const resolveHost = options.resolve ?? defaultEgressDnsResolver;
  const connector = options.connect ?? defaultEgressConnector;
  const requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
  const rateLimitWindowMs = options.rateLimitWindowMs ?? 60_000;
  const nowFn = options.now ?? (() => Date.now());

  const auditEvents: EgressAuditEvent[] = [];
  const activeSockets = new Set<Duplex>();
  const credentialsByKey = new Map<string, StoredContextCredential>();
  const rateBuckets = new Map<string, number[]>();
  const lastBlockedByContext = new Map<string, EgressAuditEvent>();

  const registerCredential = (input: {
    contextKey: string;
    botId: string;
    accountId: string;
    username?: string;
    password?: string;
  }): EgressContextCredentials => {
    const existing = credentialsByKey.get(input.contextKey);
    if (existing) {
      existing.revoked = true;
      for (const sock of existing.sockets) {
        sock.destroy();
      }
      existing.sockets.clear();
      credentialsByKey.delete(input.contextKey);
    }

    const username = input.username ?? `ctx_${randomBytes(8).toString("hex")}`;
    const password = input.password ?? randomBytes(16).toString("hex");
    const expectedAuthHeader = `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
    const stored: StoredContextCredential = {
      contextKey: input.contextKey,
      botId: input.botId,
      accountId: input.accountId,
      username,
      password,
      expectedAuthHeader,
      sockets: new Set(),
      revoked: false,
    };
    credentialsByKey.set(input.contextKey, stored);
    return {
      contextKey: stored.contextKey,
      botId: stored.botId,
      accountId: stored.accountId,
      username: stored.username,
      password: stored.password,
    };
  };

  const revokeCredential = (contextKey: string): boolean => {
    const stored = credentialsByKey.get(contextKey);
    if (!stored) return false;
    stored.revoked = true;
    credentialsByKey.delete(contextKey);
    lastBlockedByContext.delete(contextKey);
    for (const sock of stored.sockets) {
      sock.destroy();
    }
    stored.sockets.clear();
    return true;
  };

  if (options.registerDefaultCredential !== false) {
    registerCredential({
      contextKey: "default",
      botId: "default",
      accountId: "default",
      username: defaultUsername,
      password: defaultPassword,
    });
  }

  const recordAudit = (input: {
    cred?: StoredContextCredential | null;
    method: string;
    targetHost: string;
    targetPort: number;
    outcome: "allowed" | "blocked";
    reason: string;
    pinnedIp?: string;
  }): EgressAuditEvent => {
    const at = nowFn();
    const sanitizedHost = sanitizeAuditHostname(input.targetHost);
    const safePort = Number.isInteger(input.targetPort) && input.targetPort >= 0 && input.targetPort <= 65535
      ? input.targetPort
      : 0;
    const event: EgressAuditEvent = {
      at,
      ...(options.nodeId !== undefined ? { nodeId: options.nodeId } : {}),
      ...(input.cred ? { botId: input.cred.botId, accountId: input.cred.accountId, contextKey: input.cred.contextKey } : {}),
      method: input.method,
      targetHost: sanitizedHost,
      targetPort: safePort,
      outcome: input.outcome,
      reason: input.reason,
      ...(input.pinnedIp !== undefined ? { pinnedIp: input.pinnedIp } : {}),
    };
    auditEvents.push(event);
    if (input.outcome === "blocked" && input.cred) {
      lastBlockedByContext.set(input.cred.contextKey, event);
    }
    if (options.ledger && options.nodeId) {
      options.ledger.recordBrowserEgressAudit({
        at,
        nodeId: options.nodeId,
        botId: input.cred?.botId ?? null,
        accountId: input.cred?.accountId ?? null,
        targetHost: sanitizedHost,
        targetPort: safePort,
        outcome: input.outcome,
        reason: input.reason,
      });
    }
    options.onAudit?.(event);
    return event;
  };

  const authenticateRequest = (req: IncomingMessage): StoredContextCredential | null => {
    const header = req.headers["proxy-authorization"];
    const value = Array.isArray(header) ? header[0] : header;
    if (!value) return null;
    let matched: StoredContextCredential | null = null;
    for (const cred of credentialsByKey.values()) {
      if (!cred.revoked && constantTimeEquals(value, cred.expectedAuthHeader)) {
        matched = cred;
      }
    }
    return matched;
  };

  const checkAndRecordRateLimit = (cred: StoredContextCredential, hostname: string): boolean => {
    const limit = options.maxDomainRequestsPerMinute;
    if (limit === undefined || limit <= 0) return true;
    const now = nowFn();
    const cutoff = now - rateLimitWindowMs;
    const bucketKey = `${cred.botId}\0${cred.accountId}\0${hostname.toLowerCase()}`;
    const bucket = rateBuckets.get(bucketKey) ?? [];
    // Prune expired entries outside sliding window
    let keepIdx = 0;
    while (keepIdx < bucket.length && bucket[keepIdx]! <= cutoff) {
      keepIdx++;
    }
    if (keepIdx > 0) {
      bucket.splice(0, keepIdx);
    }
    if (bucket.length >= limit) {
      rateBuckets.set(bucketKey, bucket);
      return false;
    }
    bucket.push(now);
    rateBuckets.set(bucketKey, bucket);
    return true;
  };

  const trackContextSocket = (cred: StoredContextCredential, sock: Duplex): void => {
    activeSockets.add(sock);
    cred.sockets.add(sock);
    sock.once("close", () => {
      activeSockets.delete(sock);
      cred.sockets.delete(sock);
    });
  };

  const server: Server = createHttpServer((req: IncomingMessage, res: ServerResponse) => {
    // CRITICAL (M0 §8.1): Pause synchronously so body/end events are not lost while awaiting async DNS resolution.
    req.pause();
    void handleHttpProxyRequest(req, res);
  });

  server.on("connection", socket => {
    activeSockets.add(socket);
    socket.once("close", () => activeSockets.delete(socket));
  });

  const handleHttpProxyRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const cred = authenticateRequest(req);
    if (!cred) {
      let hostForAudit = "<unauthorized>";
      let portForAudit = 0;
      try {
        const u = new URL(req.url ?? "");
        hostForAudit = u.hostname;
        portForAudit = u.port === "" ? (u.protocol === "https:" ? 443 : 80) : Number(u.port);
      } catch {
        // leave sanitized fallback
      }
      recordAudit({
        method: req.method ?? "GET",
        targetHost: hostForAudit,
        targetPort: portForAudit,
        outcome: "blocked",
        reason: "proxy_auth_rejected",
      });
      res.writeHead(407, {
        "Proxy-Authenticate": 'Basic realm="bot-egress"',
        "Content-Type": "text/plain; charset=utf-8",
        [BOT_EGRESS_BLOCKED_HEADER]: "proxy_auth_rejected",
        Connection: "close",
      });
      res.end("Proxy authentication required");
      return;
    }

    if (req.socket) {
      trackContextSocket(cred, req.socket);
    }

    const rawUrl = req.url ?? "";
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      recordAudit({
        cred,
        method: req.method ?? "GET",
        targetHost: "<invalid>",
        targetPort: 0,
        outcome: "blocked",
        reason: "invalid_proxy_url",
      });
      res.writeHead(400, {
        "Content-Type": "text/plain; charset=utf-8",
        [BOT_EGRESS_BLOCKED_HEADER]: "invalid_proxy_url",
        Connection: "close",
      });
      res.end("Invalid proxy request URL");
      return;
    }

    if (parsed.protocol !== "http:") {
      recordAudit({
        cred,
        method: req.method ?? "GET",
        targetHost: parsed.hostname || "<invalid>",
        targetPort: 0,
        outcome: "blocked",
        reason: `blocked_scheme:${parsed.protocol}`,
      });
      res.writeHead(403, {
        "Content-Type": "text/plain; charset=utf-8",
        [BOT_EGRESS_BLOCKED_HEADER]: `blocked_scheme:${parsed.protocol}`,
        Connection: "close",
      });
      res.end("Blocked scheme");
      return;
    }

    const port = parsed.port === "" ? 80 : Number(parsed.port);

    // Pre-DNS static hostname, port & node domain policy checks
    if (!isPublicDnsHostname(parsed.hostname)) {
      recordAudit({
        cred,
        method: req.method ?? "GET",
        targetHost: parsed.hostname,
        targetPort: port,
        outcome: "blocked",
        reason: "non_public_hostname",
      });
      res.writeHead(403, {
        "Content-Type": "text/plain; charset=utf-8",
        [BOT_EGRESS_BLOCKED_HEADER]: "non_public_hostname",
        Connection: "close",
      });
      res.end("Blocked by egress policy: non_public_hostname");
      return;
    }
    if (!Number.isInteger(port) || !allowedPorts.has(port)) {
      const reason = `blocked_port:${port}`;
      recordAudit({
        cred,
        method: req.method ?? "GET",
        targetHost: parsed.hostname,
        targetPort: port,
        outcome: "blocked",
        reason,
      });
      res.writeHead(403, {
        "Content-Type": "text/plain; charset=utf-8",
        [BOT_EGRESS_BLOCKED_HEADER]: reason,
        Connection: "close",
      });
      res.end(`Blocked by egress policy: ${reason}`);
      return;
    }

    const domainCheck = checkDomainPolicy(parsed.hostname, {
      allowedDomains: options.allowedDomains,
      blockedDomains: options.blockedDomains,
    });
    if (!domainCheck.allowed) {
      recordAudit({
        cred,
        method: req.method ?? "GET",
        targetHost: parsed.hostname,
        targetPort: port,
        outcome: "blocked",
        reason: domainCheck.reason,
      });
      res.writeHead(403, {
        "Content-Type": "text/plain; charset=utf-8",
        [BOT_EGRESS_BLOCKED_HEADER]: domainCheck.reason,
        Connection: "close",
      });
      res.end(`Blocked by egress policy: ${domainCheck.reason}`);
      return;
    }

    // Per-(botId, accountId, targetHost) rate limiting BEFORE DNS resolution
    if (!checkAndRecordRateLimit(cred, parsed.hostname)) {
      recordAudit({
        cred,
        method: req.method ?? "GET",
        targetHost: parsed.hostname,
        targetPort: port,
        outcome: "blocked",
        reason: "rate_limited",
      });
      res.writeHead(429, {
        "Content-Type": "text/plain; charset=utf-8",
        [BOT_EGRESS_BLOCKED_HEADER]: "rate_limited",
        Connection: "close",
      });
      res.end("Blocked by egress policy: rate_limited");
      return;
    }

    const check = await resolveAndValidateEgressTarget(parsed.hostname, port, {
      resolve: resolveHost,
      allowedPorts,
      allowedDomains: options.allowedDomains,
      blockedDomains: options.blockedDomains,
    });

    // Re-check dynamic credential revocation after async DNS resolution (closes TOCTOU window)
    if (cred.revoked || credentialsByKey.get(cred.contextKey) !== cred) {
      recordAudit({
        cred,
        method: req.method ?? "GET",
        targetHost: parsed.hostname,
        targetPort: port,
        outcome: "blocked",
        reason: "proxy_credentials_revoked",
      });
      if (!res.destroyed) {
        res.writeHead(407, {
          "Content-Type": "text/plain; charset=utf-8",
          [BOT_EGRESS_BLOCKED_HEADER]: "proxy_credentials_revoked",
          Connection: "close",
        });
        res.end("Proxy credentials revoked");
      }
      return;
    }

    if (!check.allowed || !check.pinned) {
      recordAudit({
        cred,
        method: req.method ?? "GET",
        targetHost: parsed.hostname,
        targetPort: port,
        outcome: "blocked",
        reason: check.reason,
      });
      res.writeHead(403, {
        "Content-Type": "text/plain; charset=utf-8",
        [BOT_EGRESS_BLOCKED_HEADER]: check.reason,
        Connection: "close",
      });
      res.end(`Blocked by egress policy: ${check.reason}`);
      return;
    }

    const pinned = check.pinned;
    recordAudit({
      cred,
      method: req.method ?? "GET",
      targetHost: pinned.hostname,
      targetPort: pinned.port,
      outcome: "allowed",
      reason: "allowed",
      pinnedIp: pinned.pinnedIp,
    });

    // Strip hop-by-hop proxy headers and force upstream connection close to avoid
    // reusing sockets across DNS rebinding windows.
    const forwardHeaders: Record<string, string | string[] | undefined> = { ...req.headers };
    delete forwardHeaders["proxy-authorization"];
    delete forwardHeaders["proxy-connection"];
    forwardHeaders.connection = "close";
    forwardHeaders.host = parsed.host;

    // CRITICAL (M0 §8.1): One-shot Agent with createConnection pinning the validated literal IP.
    const oneShotAgent = new HttpAgent({ keepAlive: false });
    oneShotAgent.createConnection = () => {
      const upstreamSocket = connector(pinned);
      trackContextSocket(cred, upstreamSocket);
      return upstreamSocket;
    };

    const upstreamReq = httpRequest(
      {
        host: pinned.pinnedIp,
        port: pinned.port,
        method: req.method,
        path: `${parsed.pathname}${parsed.search}`,
        headers: forwardHeaders,
        agent: oneShotAgent,
      },
      upstreamRes => {
        const responseHeaders = { ...upstreamRes.headers, connection: "close" };
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.statusMessage, responseHeaders);
        upstreamRes.pipe(res);
      },
    );

    upstreamReq.setTimeout(requestTimeoutMs, () => {
      upstreamReq.destroy(new Error("upstream_timeout"));
    });
    upstreamReq.on("error", () => {
      if (!res.headersSent) {
        res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8", Connection: "close" });
        res.end("Bad gateway");
      } else {
        res.destroy();
      }
    });
    req.on("error", () => upstreamReq.destroy());
    if (req.readableEnded || req.complete) {
      upstreamReq.end();
    } else {
      req.pipe(upstreamReq);
      req.resume();
    }
  };

  server.on("connect", (req: IncomingMessage, clientSocket: Duplex, head: Buffer) => {
    activeSockets.add(clientSocket);
    clientSocket.once("close", () => activeSockets.delete(clientSocket));

    void (async () => {
      const cred = authenticateRequest(req);
      if (!cred) {
        const targetForAudit = parseConnectAuthority(req.url ?? "");
        recordAudit({
          method: "CONNECT",
          targetHost: targetForAudit?.hostname ?? "<unauthorized>",
          targetPort: targetForAudit?.port ?? 0,
          outcome: "blocked",
          reason: "proxy_auth_rejected",
        });
        clientSocket.write(
          "HTTP/1.1 407 Proxy Authentication Required\r\n" +
            'Proxy-Authenticate: Basic realm="bot-egress"\r\n' +
            `${BOT_EGRESS_BLOCKED_HEADER}: proxy_auth_rejected\r\n` +
            "Connection: close\r\n\r\n",
        );
        clientSocket.destroy();
        return;
      }

      trackContextSocket(cred, clientSocket);

      const target = parseConnectAuthority(req.url ?? "");
      if (!target) {
        recordAudit({
          cred,
          method: "CONNECT",
          targetHost: "<invalid>",
          targetPort: 0,
          outcome: "blocked",
          reason: "invalid_connect_authority",
        });
        clientSocket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
        clientSocket.destroy();
        return;
      }

      if (!isPublicDnsHostname(target.hostname)) {
        recordAudit({
          cred,
          method: "CONNECT",
          targetHost: target.hostname,
          targetPort: target.port,
          outcome: "blocked",
          reason: "non_public_hostname",
        });
        clientSocket.write(
          `HTTP/1.1 403 Forbidden\r\n${BOT_EGRESS_BLOCKED_HEADER}: non_public_hostname\r\nConnection: close\r\n\r\n`,
        );
        clientSocket.destroy();
        return;
      }

      if (!Number.isInteger(target.port) || !allowedPorts.has(target.port)) {
        const reason = `blocked_port:${target.port}`;
        recordAudit({
          cred,
          method: "CONNECT",
          targetHost: target.hostname,
          targetPort: target.port,
          outcome: "blocked",
          reason,
        });
        clientSocket.write(
          `HTTP/1.1 403 Forbidden\r\n${BOT_EGRESS_BLOCKED_HEADER}: ${reason}\r\nConnection: close\r\n\r\n`,
        );
        clientSocket.destroy();
        return;
      }

      const domainCheck = checkDomainPolicy(target.hostname, {
        allowedDomains: options.allowedDomains,
        blockedDomains: options.blockedDomains,
      });
      if (!domainCheck.allowed) {
        recordAudit({
          cred,
          method: "CONNECT",
          targetHost: target.hostname,
          targetPort: target.port,
          outcome: "blocked",
          reason: domainCheck.reason,
        });
        clientSocket.write(
          `HTTP/1.1 403 Forbidden\r\n${BOT_EGRESS_BLOCKED_HEADER}: ${domainCheck.reason}\r\nConnection: close\r\n\r\n`,
        );
        clientSocket.destroy();
        return;
      }

      if (!checkAndRecordRateLimit(cred, target.hostname)) {
        recordAudit({
          cred,
          method: "CONNECT",
          targetHost: target.hostname,
          targetPort: target.port,
          outcome: "blocked",
          reason: "rate_limited",
        });
        clientSocket.write(
          `HTTP/1.1 429 Too Many Requests\r\n${BOT_EGRESS_BLOCKED_HEADER}: rate_limited\r\nConnection: close\r\n\r\n`,
        );
        clientSocket.destroy();
        return;
      }

      const check = await resolveAndValidateEgressTarget(target.hostname, target.port, {
        resolve: resolveHost,
        allowedPorts,
        allowedDomains: options.allowedDomains,
        blockedDomains: options.blockedDomains,
      });

      if (cred.revoked || credentialsByKey.get(cred.contextKey) !== cred) {
        recordAudit({
          cred,
          method: "CONNECT",
          targetHost: target.hostname,
          targetPort: target.port,
          outcome: "blocked",
          reason: "proxy_credentials_revoked",
        });
        if (!clientSocket.destroyed) {
          clientSocket.write("HTTP/1.1 407 Proxy Authentication Required\r\nConnection: close\r\n\r\n");
          clientSocket.destroy();
        }
        return;
      }

      if (!check.allowed || !check.pinned) {
        recordAudit({
          cred,
          method: "CONNECT",
          targetHost: target.hostname,
          targetPort: target.port,
          outcome: "blocked",
          reason: check.reason,
        });
        clientSocket.write(
          `HTTP/1.1 403 Forbidden\r\n${BOT_EGRESS_BLOCKED_HEADER}: ${check.reason}\r\nConnection: close\r\n\r\n`,
        );
        clientSocket.destroy();
        return;
      }

      const pinned = check.pinned;
      recordAudit({
        cred,
        method: "CONNECT",
        targetHost: pinned.hostname,
        targetPort: pinned.port,
        outcome: "allowed",
        reason: "allowed",
        pinnedIp: pinned.pinnedIp,
      });

      const upstreamSocket = connector(pinned);
      trackContextSocket(cred, upstreamSocket);

      upstreamSocket.setTimeout(requestTimeoutMs, () => {
        upstreamSocket.destroy(new Error("upstream_timeout"));
      });

      upstreamSocket.once("connect", () => {
        if (cred.revoked || clientSocket.destroyed) {
          upstreamSocket.destroy();
          return;
        }
        clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length > 0) upstreamSocket.write(head);
        upstreamSocket.pipe(clientSocket);
        clientSocket.pipe(upstreamSocket);
      });

      upstreamSocket.on("error", () => {
        if (!clientSocket.destroyed) {
          clientSocket.write("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
          clientSocket.destroy();
        }
      });
      clientSocket.on("error", () => upstreamSocket.destroy());
      clientSocket.on("close", () => upstreamSocket.destroy());
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to resolve bound loopback proxy address");
  }

  return {
    host: "127.0.0.1",
    port: addr.port,
    serverUrl: `http://127.0.0.1:${addr.port}`,
    username: defaultUsername,
    password: defaultPassword,
    auditEvents,
    issueContextCredentials: registerCredential,
    revokeContextCredentials: revokeCredential,
    hasContextCredentials: contextKey => {
      const c = credentialsByKey.get(contextKey);
      return Boolean(c && !c.revoked);
    },
    activeSocketCount: contextKey => {
      if (contextKey === undefined) return activeSockets.size;
      return credentialsByKey.get(contextKey)?.sockets.size ?? 0;
    },
    getLastBlockedEvent: contextKey => lastBlockedByContext.get(contextKey) ?? null,
    clearLastBlockedEvent: contextKey => {
      lastBlockedByContext.delete(contextKey);
    },
    async close(): Promise<void> {
      for (const cred of credentialsByKey.values()) {
        cred.revoked = true;
        cred.sockets.clear();
      }
      credentialsByKey.clear();
      lastBlockedByContext.clear();
      for (const sock of activeSockets) {
        sock.destroy();
      }
      activeSockets.clear();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close(err => (err ? reject(err) : resolve()));
      });
    },
  };
}
