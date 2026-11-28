import { randomBytes, timingSafeEqual } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { Agent as HttpAgent, createServer as createHttpServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect as netConnect, isIP, type Socket } from "node:net";
import type { Duplex } from "node:stream";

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

export type EgressDnsRecord = { readonly address: string; readonly family: 4 | 6 };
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

/**
 * Validates browser navigation URLs before handing them to Playwright.
 * Blocks `file:`, `chrome:`, `chrome-extension:`, `javascript:`, `data:`, `blob:`,
 * bare IP literals, reserved suffixes, credentials, and disallowed ports.
 */
export function validateBrowserNavigationUrl(
  rawUrl: string,
  allowedPorts: ReadonlySet<number> = DEFAULT_ALLOWED_PORTS,
): { ok: true; url: URL } | { ok: false; reason: string } {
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
    return { ok: false, reason: "credentials_in_url_blocked" };
  }
  if (!isPublicDnsHostname(parsed.hostname)) {
    return { ok: false, reason: "non_public_hostname" };
  }
  const port = parsed.port === "" ? (parsed.protocol === "https:" ? 443 : 80) : Number(parsed.port);
  if (!Number.isInteger(port) || !allowedPorts.has(port)) {
    return { ok: false, reason: `blocked_port:${port}` };
  }
  return { ok: true, url: parsed };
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
  } = {},
): Promise<EgressFilterResult> {
  const allowedPorts = options.allowedPorts ?? DEFAULT_ALLOWED_PORTS;
  if (!isPublicDnsHostname(hostname)) {
    return { allowed: false, reason: "non_public_hostname" };
  }
  if (!Number.isInteger(port) || !allowedPorts.has(port)) {
    return { allowed: false, reason: `blocked_port:${port}` };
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
      hostname,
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
export async function startEgressFilterProxy(
  options: EgressProxyOptions = {},
): Promise<RunningEgressProxy> {
  const username = options.username ?? `ctx_${randomBytes(8).toString("hex")}`;
  const password = options.password ?? randomBytes(16).toString("hex");
  const expectedAuthHeader = `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
  const allowedPorts = options.allowedPorts ?? DEFAULT_ALLOWED_PORTS;
  const resolveHost = options.resolve ?? defaultEgressDnsResolver;
  const connector = options.connect ?? defaultEgressConnector;
  const requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
  const auditEvents: EgressAuditEvent[] = [];
  const activeSockets = new Set<Duplex>();

  const recordAudit = (event: EgressAuditEvent): void => {
    auditEvents.push(event);
    options.onAudit?.(event);
  };

  const isAuthorized = (req: IncomingMessage): boolean => {
    const header = req.headers["proxy-authorization"];
    const value = Array.isArray(header) ? header[0] : header;
    if (!value) return false;
    return constantTimeEquals(value, expectedAuthHeader);
  };

  const server: Server = createHttpServer((req: IncomingMessage, res: ServerResponse) => {
    // Pause synchronously so body/end events are not lost while awaiting async DNS resolution.
    req.pause();
    void handleHttpProxyRequest(req, res);
  });

  server.on("connection", socket => {
    activeSockets.add(socket);
    socket.once("close", () => activeSockets.delete(socket));
  });

  const handleHttpProxyRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!isAuthorized(req)) {
      res.writeHead(407, {
        "Proxy-Authenticate": 'Basic realm="bot-egress"',
        "Content-Type": "text/plain; charset=utf-8",
        Connection: "close",
      });
      res.end("Proxy authentication required");
      return;
    }

    const rawUrl = req.url ?? "";
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      recordAudit({
        method: req.method ?? "GET",
        targetHost: rawUrl,
        targetPort: 0,
        outcome: "blocked",
        reason: "invalid_proxy_url",
      });
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8", Connection: "close" });
      res.end("Invalid proxy request URL");
      return;
    }

    if (parsed.protocol !== "http:") {
      recordAudit({
        method: req.method ?? "GET",
        targetHost: parsed.hostname,
        targetPort: 0,
        outcome: "blocked",
        reason: `blocked_scheme:${parsed.protocol}`,
      });
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8", Connection: "close" });
      res.end("Blocked scheme");
      return;
    }

    const port = parsed.port === "" ? 80 : Number(parsed.port);
    const check = await resolveAndValidateEgressTarget(parsed.hostname, port, {
      resolve: resolveHost,
      allowedPorts,
    });
    if (!check.allowed || !check.pinned) {
      recordAudit({
        method: req.method ?? "GET",
        targetHost: parsed.hostname,
        targetPort: port,
        outcome: "blocked",
        reason: check.reason,
      });
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8", Connection: "close" });
      res.end(`Blocked by egress policy: ${check.reason}`);
      return;
    }

    const pinned = check.pinned;
    recordAudit({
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

    const oneShotAgent = new HttpAgent({ keepAlive: false });
    oneShotAgent.createConnection = () => {
      const upstreamSocket = connector(pinned);
      activeSockets.add(upstreamSocket);
      upstreamSocket.once("close", () => activeSockets.delete(upstreamSocket));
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
      if (!isAuthorized(req)) {
        clientSocket.write(
          "HTTP/1.1 407 Proxy Authentication Required\r\n" +
            'Proxy-Authenticate: Basic realm="bot-egress"\r\n' +
            "Connection: close\r\n\r\n",
        );
        clientSocket.destroy();
        return;
      }

      const target = parseConnectAuthority(req.url ?? "");
      if (!target) {
        recordAudit({
          method: "CONNECT",
          targetHost: req.url ?? "",
          targetPort: 0,
          outcome: "blocked",
          reason: "invalid_connect_authority",
        });
        clientSocket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
        clientSocket.destroy();
        return;
      }

      const check = await resolveAndValidateEgressTarget(target.hostname, target.port, {
        resolve: resolveHost,
        allowedPorts,
      });
      if (!check.allowed || !check.pinned) {
        recordAudit({
          method: "CONNECT",
          targetHost: target.hostname,
          targetPort: target.port,
          outcome: "blocked",
          reason: check.reason,
        });
        clientSocket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        clientSocket.destroy();
        return;
      }

      const pinned = check.pinned;
      recordAudit({
        method: "CONNECT",
        targetHost: pinned.hostname,
        targetPort: pinned.port,
        outcome: "allowed",
        reason: "allowed",
        pinnedIp: pinned.pinnedIp,
      });

      const upstreamSocket = connector(pinned);
      activeSockets.add(upstreamSocket);
      upstreamSocket.once("close", () => activeSockets.delete(upstreamSocket));

      upstreamSocket.setTimeout(requestTimeoutMs, () => {
        upstreamSocket.destroy(new Error("upstream_timeout"));
      });

      upstreamSocket.once("connect", () => {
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
    username,
    password,
    auditEvents,
    async close(): Promise<void> {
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
