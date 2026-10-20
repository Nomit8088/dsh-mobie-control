import { randomBytes } from "node:crypto";
import { URL } from "node:url";
import { b64urlDecode, b64urlEncode, deriveDeviceId, gatewayAuthContext, verifyText, } from "@dsh-mobile/protocol";
import { RateLimiter, clientIp } from "./rate-limit.js";
export class HttpHandler {
    challenges = new Map();
    db;
    router;
    gatewayId;
    sessionTtlMs;
    challengeTtlMs;
    limiter;
    constructor(db, router, gatewayId, sessionTtlMs = 12 * 3600 * 1000, challengeTtlMs = 5 * 60 * 1000, limiter) {
        this.db = db;
        this.router = router;
        this.gatewayId = gatewayId;
        this.sessionTtlMs = sessionTtlMs;
        this.challengeTtlMs = challengeTtlMs;
        this.limiter = limiter ?? new RateLimiter(5, 60_000);
    }
    sweep(now = Date.now()) {
        for (const [nonce, entry] of this.challenges) {
            if (entry.expiresAt < now)
                this.challenges.delete(nonce);
        }
        this.limiter.sweep(now);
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
    rateLimit(req, res, bucket) {
        const key = `${clientIp(req)}:${bucket}`;
        if (this.limiter.allow(key))
            return true;
        this.db.recordAudit("auth/rate-limit", clientIp(req), bucket, null);
        this.sendError(res, 429, "gateway/rate-limited", "too many requests");
        return false;
    }
    async handle(req, res) {
        const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
        const pathname = url.pathname;
        const method = req.method?.toUpperCase();
        try {
            if (method === "GET" && pathname === "/health") {
                this.sendJson(res, 200, {
                    status: "ok",
                    gatewayId: this.gatewayId,
                    uplinks: this.router.activeUplinkCount(),
                    links: this.router.activeLinkCount(),
                });
                return;
            }
            if (method === "GET" && pathname === "/v1/auth/challenge") {
                if (!this.rateLimit(req, res, "challenge"))
                    return;
                const deviceId = url.searchParams.get("deviceId");
                if (!deviceId || !deviceId.startsWith("d_")) {
                    this.sendError(res, 400, "invalid-deviceId", "deviceId is required");
                    return;
                }
                const nonce = b64urlEncode(new Uint8Array(randomBytes(16)));
                const expiresAt = Date.now() + this.challengeTtlMs;
                this.challenges.set(nonce, { nonce, deviceId, expiresAt });
                this.sendJson(res, 200, {
                    nonce,
                    expiresAt,
                    gatewayId: this.gatewayId,
                });
                return;
            }
            if (method === "POST" && pathname === "/v1/auth/session") {
                if (!this.rateLimit(req, res, "session"))
                    return;
                const body = (await this.readJson(req));
                const { deviceId, nonce, sig, devicePubKey, name, platform } = body;
                if (typeof deviceId !== "string" || typeof nonce !== "string" || typeof sig !== "string") {
                    this.sendError(res, 400, "invalid-arguments", "deviceId, nonce and sig are required");
                    return;
                }
                const challenge = this.challenges.get(nonce);
                if (!challenge || challenge.deviceId !== deviceId || challenge.expiresAt < Date.now()) {
                    this.sendError(res, 400, "challenge-expired", "nonce invalid or expired");
                    return;
                }
                let device = this.db.getDevice(deviceId);
                if (!device) {
                    if (typeof devicePubKey === "string") {
                        const derived = await deriveDeviceId(b64urlDecode(devicePubKey));
                        if (derived !== deviceId) {
                            this.sendError(res, 400, "deviceId-mismatch", "derived deviceId does not match devicePubKey");
                            return;
                        }
                        device = this.db.registerDevice({
                            deviceId,
                            name: typeof name === "string" ? name : null,
                            platform: typeof platform === "string" ? platform : null,
                            devicePubKey,
                        });
                    }
                    else {
                        this.sendError(res, 404, "device-not-found", "device must be registered first");
                        return;
                    }
                }
                if (device.revoked_at !== null) {
                    this.sendError(res, 401, "device-revoked", "device has been revoked");
                    return;
                }
                const context = gatewayAuthContext(nonce, deviceId, this.gatewayId);
                const valid = await verifyText(b64urlDecode(device.device_pubkey), context, sig);
                if (!valid) {
                    this.db.recordAudit("auth/bad-signature", deviceId, null, null);
                    this.sendError(res, 401, "bad-signature", "signature verification failed");
                    return;
                }
                this.challenges.delete(nonce);
                const session = this.db.createDeviceSession(deviceId, this.sessionTtlMs);
                this.sendJson(res, 200, {
                    sessionToken: session.token,
                    expiresAt: session.expiresAt,
                    gatewayId: this.gatewayId,
                });
                return;
            }
            if (method === "GET" && pathname === "/v1/hosts") {
                const auth = req.headers.authorization;
                if (!auth || !auth.startsWith("Bearer ")) {
                    this.sendError(res, 401, "unauthorized", "missing Bearer token");
                    return;
                }
                const token = auth.slice(7).trim();
                const verification = this.db.verifyDeviceSession(token);
                if (!verification.valid || !verification.deviceId) {
                    this.sendError(res, 401, "unauthorized", "session invalid or expired");
                    return;
                }
                const rawHosts = this.db.listHostsForDevice(verification.deviceId);
                const items = rawHosts.map((h) => ({
                    hostId: h.hostId,
                    name: h.name,
                    platform: h.platform,
                    dshVersion: h.dshVersion,
                    bridgeVersion: h.bridgeVersion,
                    online: this.router.isHostOnline(h.hostId),
                    lastSeenAt: h.lastSeenAt,
                    bindingId: h.bindingId,
                    authEpoch: h.authEpoch,
                }));
                this.sendJson(res, 200, { items });
                return;
            }
            if (method === "POST" && pathname === "/v1/join") {
                if (!this.rateLimit(req, res, "join"))
                    return;
                const body = (await this.readJson(req));
                const { code, claimedBy } = body;
                if (typeof code !== "string" || typeof claimedBy !== "string") {
                    this.sendError(res, 400, "invalid-arguments", "code and claimedBy are required");
                    return;
                }
                const claim = this.db.claimJoinCode(code, claimedBy);
                if (!claim.ok) {
                    this.db.recordAudit("join-code-failed", claimedBy, claim.reason ?? "unknown", null);
                    this.sendError(res, 400, `claim-failed:${claim.reason ?? "unknown"}`);
                    return;
                }
                this.sendJson(res, 200, {
                    ok: true,
                    purpose: claim.purpose,
                });
                return;
            }
            this.sendError(res, 404, "not-found", "endpoint not found");
        }
        catch (err) {
            this.sendError(res, 500, "internal-error", err.message);
        }
    }
}
