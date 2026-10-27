import { URL } from "node:url";
import { timingSafeEqualString } from "./credentials.js";
export class AdminHandler {
    db;
    router;
    adminToken;
    gatewayId;
    updates;
    constructor(db, router, adminToken, gatewayId, updates) {
        this.db = db;
        this.router = router;
        this.adminToken = adminToken;
        this.gatewayId = gatewayId;
        this.updates = updates;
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
    sendError(res, status, error, message) {
        this.sendJson(res, status, { error, message: message ?? error });
    }
    async readJson(req) {
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
            chunks.push(chunk);
            size += chunk.length;
            if (size > 1024 * 1024)
                throw new Error("payload-too-large");
        }
        const raw = Buffer.concat(chunks).toString("utf8");
        if (!raw.trim())
            return {};
        return JSON.parse(raw);
    }
    verifyAdmin(req) {
        const auth = req.headers.authorization;
        if (!auth || !auth.startsWith("Bearer "))
            return false;
        return timingSafeEqualString(auth.slice(7).trim(), this.adminToken);
    }
    async handle(req, res) {
        const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
        const pathname = url.pathname;
        const method = req.method?.toUpperCase();
        if (!this.verifyAdmin(req)) {
            this.sendError(res, 401, "unauthorized", "admin authentication required");
            return;
        }
        try {
            // Update upload/management (docs/shared/protocol.md §15.4). Delegated rather than
            // inlined because it streams bodies: the generic handlers here read at most
            // 1 MiB into memory, which is the wrong shape for a ~90 MB APK.
            if (pathname === "/admin/updates" || pathname.startsWith("/admin/updates/")) {
                if (!this.updates) {
                    this.sendError(res, 409, "updates-disabled", "no update publish directory is configured on this gateway");
                    return;
                }
                const handled = await this.updates.handle(req, res, url);
                if (!handled)
                    this.sendError(res, 404, "not-found", "endpoint not found");
                return;
            }
            if (method === "GET" && pathname === "/admin/status") {
                this.sendJson(res, 200, {
                    gatewayId: this.gatewayId,
                    uplinks: this.router.activeUplinkCount(),
                    links: this.router.activeLinkCount(),
                });
                return;
            }
            if (method === "GET" && pathname === "/admin/audit") {
                const since = Number(url.searchParams.get("since") ?? "0");
                const kind = url.searchParams.get("kind") ?? undefined;
                const limit = Number(url.searchParams.get("limit") ?? "100");
                const items = this.db.listAudit({
                    since: Number.isFinite(since) ? since : 0,
                    kind: kind || undefined,
                    limit: Number.isFinite(limit) ? limit : 100,
                });
                this.sendJson(res, 200, { items });
                return;
            }
            if (method === "POST" && pathname === "/admin/join-code") {
                const body = (await this.readJson(req));
                const purpose = body.purpose === "device-enroll" ? "device-enroll" : "host-enroll";
                const code = this.db.createJoinCode(purpose);
                this.sendJson(res, 200, { code, purpose });
                return;
            }
            if (method === "POST" && pathname === "/admin/revoke-binding") {
                const body = (await this.readJson(req));
                const { bindingId } = body;
                if (typeof bindingId !== "string") {
                    this.sendError(res, 400, "invalid-arguments", "bindingId is required");
                    return;
                }
                const ok = this.db.revokeBinding(bindingId);
                if (ok)
                    this.router.closeLinksForBinding(bindingId);
                this.sendJson(res, 200, { ok });
                return;
            }
            if (method === "POST" && pathname === "/admin/revoke-device") {
                const body = (await this.readJson(req));
                const { deviceId } = body;
                if (typeof deviceId !== "string") {
                    this.sendError(res, 400, "invalid-arguments", "deviceId is required");
                    return;
                }
                const ok = this.db.revokeDevice(deviceId);
                if (ok)
                    this.router.closeLinksForDevice(deviceId);
                this.sendJson(res, 200, { ok });
                return;
            }
            if (method === "POST" && pathname === "/admin/revoke-host") {
                const body = (await this.readJson(req));
                const { hostId } = body;
                if (typeof hostId !== "string") {
                    this.sendError(res, 400, "invalid-arguments", "hostId is required");
                    return;
                }
                const ok = this.db.revokeHost(hostId);
                if (ok) {
                    this.router.closeLinksForHost(hostId, 4001, "host-revoked");
                    this.router.removeUplink(hostId);
                }
                this.sendJson(res, 200, { ok });
                return;
            }
            this.sendError(res, 404, "not-found", "endpoint not found");
        }
        catch (err) {
            this.sendError(res, 500, "internal-error", err.message);
        }
    }
}
