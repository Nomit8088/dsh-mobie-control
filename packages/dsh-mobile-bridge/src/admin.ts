/**
 * Loopback-only admin surface for the desktop side of P1: show the pairing QR
 * payload, list bindings and revoke them. Binds 127.0.0.1 by default; every
 * route rejects non-loopback peers.
 */
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { renderPairingHtml } from "./admin-html.ts";

export interface AdminDeps {
  info(): Promise<Record<string, unknown>>;
  newPairing(ipOverride?: string): Promise<Record<string, unknown>>;
  bindings(): Record<string, unknown>;
  revoke(input: unknown): Promise<Record<string, unknown>>;
  debug(): Record<string, unknown>;
  log(level: "info" | "warn" | "error", message: string): void;
}

function isLoopback(address: string | undefined): boolean {
  if (address === undefined) return false;
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function reply(response: import("node:http").ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(value));
}

function replyHtml(response: import("node:http").ServerResponse, status: number, html: string): void {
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

export class AdminServer {
  private readonly deps: AdminDeps;
  private server: Server | undefined;
  private boundPort = 0;

  constructor(deps: AdminDeps) {
    this.deps = deps;
  }

  get url(): string {
    return "http://127.0.0.1:" + this.boundPort + "/admin";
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

  private async handle(request: IncomingMessage, response: import("node:http").ServerResponse): Promise<void> {
    if (!isLoopback(request.socket.remoteAddress)) {
      reply(response, 403, { error: "loopback only" });
      return;
    }
    const url = new URL(request.url ?? "/", "http://admin.invalid");
    try {
      if (request.method === "GET" && url.pathname === "/admin/info") {
        reply(response, 200, await this.deps.info());
        return;
      }
      const wantsHtml = request.headers.accept?.includes("text/html") && url.searchParams.get("format") !== "json";
      const isPairNew = url.pathname === "/admin/pair/new" || url.pathname === "/admin/pair" || url.pathname === "/admin" || url.pathname === "/";
      if ((request.method === "GET" || request.method === "POST") && isPairNew) {
        const ip = url.searchParams.get("ip") || undefined;
        const pairing = await this.deps.newPairing(ip);
        if (wantsHtml) {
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
        reply(response, 200, this.deps.bindings());
        return;
      }
      if (request.method === "POST" && url.pathname === "/admin/revoke") {
        const body = await readBody(request);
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
}
