import type { IncomingMessage, ServerResponse } from "node:http";
import { timingSafeEqualString } from "./credentials.ts";
import type { GatewayDb } from "./db.ts";
import type { UpdatesAdmin } from "./update-admin.ts";

export class AdminHandler {
  private readonly db: GatewayDb;
  private readonly adminToken: string;
  private readonly gatewayId: string;
  private readonly updates?: UpdatesAdmin;
  private readonly updatesEnabled: boolean;

  constructor(db: GatewayDb, adminToken: string, gatewayId: string, updates?: UpdatesAdmin, updatesEnabled = Boolean(updates)) {
    this.db = db;
    this.adminToken = adminToken;
    this.gatewayId = gatewayId;
    this.updates = updates;
    this.updatesEnabled = updatesEnabled;
  }

  private sendJson(res: ServerResponse, status: number, data: unknown): void {
    const payload = JSON.stringify(data);
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(payload),
      "Cache-Control": "no-store",
    });
    res.end(payload);
  }

  private sendError(res: ServerResponse, status: number, error: string, message = error): void {
    this.sendJson(res, status, { error, message });
  }

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const { pathname } = url;
    const method = req.method?.toUpperCase();
    const auth = req.headers.authorization;
    if (!auth?.startsWith("Bearer ") || !timingSafeEqualString(auth.slice(7).trim(), this.adminToken)) {
      this.sendError(res, 401, "unauthorized", "admin authentication required");
      return;
    }

    // Retain the streaming upload and signed-manifest activation contract.
    if (pathname === "/admin/updates" || pathname.startsWith("/admin/updates/")) {
      if (!this.updates) {
        this.sendError(res, 409, "updates-disabled", "no update publish directory is configured on this gateway");
        return;
      }
      if (!await this.updates.handle(req, res, url)) this.sendError(res, 404, "not-found", "endpoint not found");
      return;
    }
    if (method === "GET" && pathname === "/admin/status") {
      this.sendJson(res, 200, {
        gatewayId: this.gatewayId,
        service: "apk-distribution",
        updatesEnabled: this.updatesEnabled,
        latestRelease: this.db.listUpdateReleases(1)[0] ?? null,
      });
      return;
    }
    if (method === "GET" && pathname === "/admin/audit") {
      const since = Number(url.searchParams.get("since") ?? "0");
      const limit = Number(url.searchParams.get("limit") ?? "100");
      this.sendJson(res, 200, { items: this.db.listAudit({
        since: Number.isFinite(since) ? since : 0,
        kind: url.searchParams.get("kind") || undefined,
        limit: Number.isFinite(limit) ? limit : 100,
      }) });
      return;
    }
    this.sendError(res, 404, "not-found", "endpoint not found");
  }
}
