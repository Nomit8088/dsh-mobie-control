/**
 * Loopback-only admin surface for the desktop side of P1/P2: show the pairing
 * QR payload, list bindings, and revoke them.
 *
 * Two independent gates, in this order (docs/security.md §17.2):
 *   1. loopback-only peer check — a non-loopback peer is 403 before any token
 *      comparison, so the token is never even looked at from the LAN;
 *   2. admin token — `Authorization: Bearer <token>` or `?token=<token>`.
 *      Browsers cannot add headers to an address-bar navigation, so the HTML
 *      pages carry the token in their URL; JSON clients should prefer the
 *      header. Comparison is constant-time (crypto.timingSafeEqual) with an
 *      explicit length check first.
 */
import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { renderBindingsHtml, renderPairingHtml, renderUnauthorizedHtml, type BindingItem } from "./admin-html.ts";

export interface AdminDeps {
  info(): Promise<Record<string, unknown>>;
  newPairing(ipOverride?: string): Promise<Record<string, unknown>>;
  bindings(): Record<string, unknown>;
  revoke(input: unknown): Promise<Record<string, unknown>>;
  debug(): Record<string, unknown>;
  /** Bearer token required on every /admin/* route. */
  token(): string;
  log(level: "info" | "warn" | "error", message: string): void;
}

export function isLoopback(address: string | undefined): boolean {
  if (address === undefined) return false;
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function reply(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(value));
}

function replyHtml(response: ServerResponse, status: number, html: string): void {
  response.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  response.end(html);
}

function readBody(request: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (error) {
        reject(error);
      }
    });
    request.on("error", reject);
  });
}

/** Constant-time comparison; the length check must happen first (timingSafeEqual throws otherwise). */
function tokenEquals(expected: string, candidate: string): boolean {
  const left = Buffer.from(expected, "utf8");
  const right = Buffer.from(candidate, "utf8");
  if (left.length === 0 || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function bearerToken(request: IncomingMessage): string | undefined {
  const header = request.headers.authorization;
  if (typeof header !== "string") return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match === null ? undefined : match[1].trim();
}

/**
 * HTML is served when the caller asks for it explicitly (`?format=html`, which
 * is what the page-to-page links use) or when a browser navigates
 * (`Accept: text/html`). `?format=json` always wins, so every existing JSON
 * caller keeps its exact behaviour.
 */
function wantsHtml(request: IncomingMessage, url: URL): boolean {
  const format = url.searchParams.get("format");
  if (format === "json") return false;
  if (format === "html") return true;
  return request.headers.accept?.includes("text/html") === true;
}

export class AdminServer {
  private readonly deps: AdminDeps;
  private server: Server | undefined;
  private boundPort = 0;

  constructor(deps: AdminDeps) {
    this.deps = deps;
  }

  /** Base URL without credentials; pages append `?token=`. */
  get url(): string {
    return "http://127.0.0.1:" + this.boundPort + "/admin";
  }

  /** Full URL the user can click: lands on the device list. */
  get browserUrl(): string {
    return this.url + "/bindings?format=html&token=" + encodeURIComponent(this.deps.token());
  }

  async start(host: string, port: number): Promise<void> {
    const server = createServer((request, response) => {
      void this.handle(request, response);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => resolve());
    });
    this.server = server;
    this.boundPort = (server.address() as AddressInfo).port;
    this.deps.log("info", "mobile bridge admin API on " + this.url);
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (server === undefined) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private authorized(request: IncomingMessage, url: URL): boolean {
    const expected = this.deps.token();
    if (expected.length === 0) return false;
    const fromHeader = bearerToken(request);
    if (fromHeader !== undefined && tokenEquals(expected, fromHeader)) return true;
    const fromQuery = url.searchParams.get("token");
    return fromQuery !== null && tokenEquals(expected, fromQuery);
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // Gate 1: never look at the token for a non-loopback peer.
    if (!isLoopback(request.socket.remoteAddress)) {
      reply(response, 403, { error: "loopback only" });
      return;
    }
    const url = new URL(request.url ?? "/", "http://admin.invalid");
    const html = wantsHtml(request, url);
    // Gate 2: admin token.
    if (!this.authorized(request, url)) {
      if (html) {
        replyHtml(response, 401, renderUnauthorizedHtml());
        return;
      }
      reply(response, 401, { error: "unauthorized" });
      return;
    }
    try {
      if (request.method === "GET" && url.pathname === "/admin/info") {
        reply(response, 200, await this.deps.info());
        return;
      }
      const isPairNew = url.pathname === "/admin/pair/new" || url.pathname === "/admin/pair" || url.pathname === "/admin" || url.pathname === "/";
      if ((request.method === "GET" || request.method === "POST") && isPairNew) {
        const ip = url.searchParams.get("ip") || undefined;
        const pairing = await this.deps.newPairing(ip);
        if (html) {
          const qr = (pairing.qr as Record<string, unknown> | undefined) ?? {};
          const pageData = {
            code: String(pairing.code || ""),
            expiresAt: Number(pairing.expiresAt || 0),
            pairingUri: String(pairing.pairingUri || ""),
            wsUrl: String(qr.u || ""),
            hostName: String(qr.hn || "我的电脑"),
            hostId: String(qr.h || ""),
            tlsFp: String(qr.fp || ""),
            lanAddresses: Array.isArray(pairing.lanAddresses) ? (pairing.lanAddresses as string[]) : [],
            currentIp: ip || String(qr.u || "").replace(/^wss?:\/\/([^:/]+).*/, "$1"),
            adminToken: this.deps.token(),
          };
          replyHtml(response, 200, renderPairingHtml(pageData));
          return;
        }
        reply(response, 200, pairing);
        return;
      }
      if (request.method === "GET" && url.pathname === "/admin/debug") {
        reply(response, 200, this.deps.debug());
        return;
      }
      if (request.method === "GET" && url.pathname === "/admin/bindings") {
        const listing = this.deps.bindings();
        if (html) {
          replyHtml(response, 200, renderBindingsHtml(this.bindingsPageData(listing)));
          return;
        }
        reply(response, 200, listing);
        return;
      }
      if (request.method === "POST" && url.pathname === "/admin/revoke") {
        const body = await readBody(request);
        this.assertRevokeConfirmation(body);
        reply(response, 200, await this.deps.revoke(body));
        return;
      }
      if (request.method === "GET" && url.pathname === "/admin/health") {
        reply(response, 200, { ok: true, now: Date.now() });
        return;
      }
      reply(response, 404, { error: "not found" });
    } catch (error) {
      reply(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
  }

  /** Normalize `bindings()` (bridge.ts adminBindings) into the page's row shape. */
  private bindingsPageData(listing: Record<string, unknown>): { hostId: string; items: BindingItem[]; adminToken: string } {
    const rawItems = Array.isArray(listing.items) ? (listing.items as unknown[]) : [];
    const items: BindingItem[] = [];
    for (const raw of rawItems) {
      if (typeof raw !== "object" || raw === null) continue;
      const item = raw as Record<string, unknown>;
      const revokedAt = typeof item.revokedAt === "number" ? item.revokedAt : null;
      items.push({
        bindingId: String(item.bindingId ?? ""),
        deviceId: String(item.deviceId ?? ""),
        deviceName: typeof item.deviceName === "string" ? item.deviceName : null,
        platform: typeof item.platform === "string" ? item.platform : null,
        role: String(item.role ?? "operator"),
        authEpoch: Number(item.authEpoch ?? 0),
        createdAt: Number(item.createdAt ?? 0),
        certificateExpiresAt: Number(item.certificateExpiresAt ?? 0),
        revokedAt,
      });
    }
    return { hostId: String(listing.hostId ?? ""), items, adminToken: this.deps.token() };
  }

  /**
   * Optional server-side confirmation for destructive calls (defense in depth for
   * the page's modal). Absent `confirm` keeps the historical behaviour so the
   * bridge-probe / mobile-e2e admin clients keep working; when present it must
   * match the target's deviceId or deviceName, which stops a script that has the
   * token from revoking the wrong row by accident.
   */
  private assertRevokeConfirmation(body: unknown): void {
    if (typeof body !== "object" || body === null || Array.isArray(body)) return;
    const record = body as Record<string, unknown>;
    const confirm = record.confirm;
    if (confirm === undefined) return;
    if (typeof confirm !== "string" || confirm.length === 0) {
      throw new Error("confirm must be a non-empty string");
    }
    const wantedBinding = typeof record.bindingId === "string" ? record.bindingId : undefined;
    const wantedDevice = typeof record.deviceId === "string" ? record.deviceId : undefined;
    if (wantedBinding === undefined && wantedDevice === undefined) return;
    const listing = this.deps.bindings();
    const rawItems = Array.isArray(listing.items) ? (listing.items as unknown[]) : [];
    const matches = rawItems.some((raw) => {
      if (typeof raw !== "object" || raw === null) return false;
      const item = raw as Record<string, unknown>;
      if (wantedBinding !== undefined && item.bindingId !== wantedBinding) return false;
      if (wantedDevice !== undefined && item.deviceId !== wantedDevice) return false;
      const deviceId = typeof item.deviceId === "string" ? item.deviceId : "";
      const deviceName = typeof item.deviceName === "string" ? item.deviceName : "";
      return confirm === deviceId || confirm === deviceName || (deviceName.length > 0 && confirm === deviceName);
    });
    if (!matches) throw new Error("confirm does not match the target deviceId/deviceName");
  }
}
