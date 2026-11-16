import { timingSafeEqualString } from "./credentials.js";
export class AdminHandler {
    db;
    adminToken;
    gatewayId;
    updates;
    updatesEnabled;
    constructor(db, adminToken, gatewayId, updates, updatesEnabled = Boolean(updates)) {
        this.db = db;
        this.adminToken = adminToken;
        this.gatewayId = gatewayId;
        this.updates = updates;
        this.updatesEnabled = updatesEnabled;
    }
    sendJson(res, status, data) {
        const payload = JSON.stringify(data);
        res.writeHead(status, {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(payload),
            "Cache-Control": "no-store",
        });
        res.end(payload);
    }
    sendError(res, status, error, message = error) {
        this.sendJson(res, status, { error, message });
    }
    async handle(req, res) {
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
            if (!await this.updates.handle(req, res, url))
                this.sendError(res, 404, "not-found", "endpoint not found");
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
