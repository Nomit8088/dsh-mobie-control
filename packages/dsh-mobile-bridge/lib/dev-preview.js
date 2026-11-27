/**
 * Controlled host-loopback dev-server preview proxy for exclusive mobile/v3 connections.
 *
 * Security invariants (docs/shared/security.md):
 *  - Upstreams are strictly hardcoded to host loopback (`127.0.0.1` / `::1`) and an
 *    explicitly allowed port that is NOT in the unbypassable hard-denylist.
 *  - Every HTTP request and WebSocket upgrade authenticates a short-lived,
 *    single-port-bound preview token via `timingSafeEqual` AND synchronously rechecks
 *    the owning connection's publication/admission guard.
 *  - No automatic upstream redirect following; redirects leaving the bound loopback
 *    port are blocked to prevent SSRF / cross-port escape.
 *  - Disconnection, supersede, revocation, or shutdown immediately terminates all
 *    active preview sessions and destroys in-flight HTTP/WS sockets.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { request as httpRequest } from "node:http";
import { createConnection } from "node:net";
import { BridgeError, DEV_PREVIEW_LIMITS, DEV_PREVIEW_PATH_PREFIX, DEV_PREVIEW_TOKEN_HEADER, b64urlEncode, isValidDevPreviewId, isValidDevPreviewPort, normalizeDevPreviewPath, parseDevPreviewCloseValue, parseDevPreviewOpenValue, parseDevPreviewPortsValue, parseDevPreviewRenewValue, } from "@dsh-mobile/protocol";
export const DEFAULT_DEV_PREVIEW_ALLOWED_RANGES = [
    { min: 3000, max: 3999 },
    { min: 4000, max: 4999 },
    { min: 5000, max: 5999 },
    { min: 8000, max: 8999 },
    { min: 9000, max: 9999 },
];
/**
 * Unbypassable host infrastructure / database / local-control ports.
 * Dynamic ports (Bridge TLS, Bridge admin, DSH webServer, Gateway origin) are merged on top.
 */
export const HARD_DENIED_INFRA_PORTS = new Set([
    2375, // Docker plaintext API
    2376, // Docker TLS API
    3306, // MySQL
    3780, // Default Bridge TLS port
    3781, // Default Bridge loopback admin port
    5037, // ADB server
    5432, // PostgreSQL
    5555, // ADB TCP
    5900, // VNC
    6379, // Redis
    8443, // Default Gateway distribution port
    8787, // Common Gateway platform upstream port
    9200, // Elasticsearch
    11211, // Memcached
    27017, // MongoDB
    41641, // Tailscale
]);
const DEFAULT_DISCOVERY_PORTS = [
    3000, 3001, 3002, 3003, 3005, 3010,
    4000, 4173, 4200, 4321,
    5000, 5173, 5174, 5175, 5500,
    8000, 8080, 8081, 8088, 8888,
    9000,
];
const ALLOWED_HTTP_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const HOP_BY_HOP_HEADERS = new Set([
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
]);
export function extractPortFromOrigin(origin) {
    if (!origin)
        return undefined;
    try {
        const parsed = new URL(origin);
        if (parsed.port) {
            const port = Number.parseInt(parsed.port, 10);
            if (Number.isSafeInteger(port) && port >= 1 && port <= 65535)
                return port;
        }
        if (parsed.protocol === "http:")
            return 80;
        if (parsed.protocol === "https:")
            return 443;
    }
    catch {
        return undefined;
    }
    return undefined;
}
export function parseDevPreviewPortRanges(input) {
    if (input === undefined)
        return DEFAULT_DEV_PREVIEW_ALLOWED_RANGES.map((r) => ({ ...r }));
    const tokens = typeof input === "string"
        ? input.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean)
        : [...input];
    const ranges = [];
    for (const token of tokens) {
        if (ranges.length >= DEV_PREVIEW_LIMITS.maxAllowedRanges)
            break;
        if (typeof token === "number") {
            if (isValidDevPreviewPort(token))
                ranges.push({ min: token, max: token });
            continue;
        }
        if (typeof token === "object" && token !== null) {
            if (isValidDevPreviewPort(token.min) && isValidDevPreviewPort(token.max) && token.min <= token.max) {
                ranges.push({ min: token.min, max: token.max });
            }
            continue;
        }
        if (typeof token === "string") {
            const rangeMatch = /^(\d{4,5})-(\d{4,5})$/.exec(token);
            if (rangeMatch) {
                const min = Number.parseInt(rangeMatch[1], 10);
                const max = Number.parseInt(rangeMatch[2], 10);
                if (isValidDevPreviewPort(min) && isValidDevPreviewPort(max) && min <= max) {
                    ranges.push({ min, max });
                }
                continue;
            }
            if (/^\d{4,5}$/.test(token)) {
                const single = Number.parseInt(token, 10);
                if (isValidDevPreviewPort(single))
                    ranges.push({ min: single, max: single });
            }
        }
    }
    return ranges;
}
export function parseDevPreviewBlockedPorts(input) {
    const out = new Set();
    if (input === undefined)
        return out;
    const items = typeof input === "string" ? input.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean) : [...input];
    for (const item of items) {
        const port = typeof item === "number" ? item : /^\d{1,5}$/.test(item) ? Number.parseInt(item, 10) : NaN;
        if (Number.isSafeInteger(port) && port >= 1 && port <= 65535)
            out.add(port);
    }
    return out;
}
function constantTimeTokenEquals(expected, candidate) {
    if (typeof candidate !== "string" || candidate.length === 0)
        return false;
    const actual = Buffer.from(candidate, "utf8");
    if (actual.length !== expected.length)
        return false;
    return timingSafeEqual(expected, actual);
}
function writeJsonError(res, status, code, message) {
    if (res.headersSent || res.writableEnded)
        return;
    const body = JSON.stringify({ error: new BridgeError(code, message).toWire() });
    res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "content-length": Buffer.byteLength(body, "utf8"),
        connection: "close",
    });
    res.end(body);
}
function writeSocketHttpError(socket, status, reason) {
    try {
        socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n`);
    }
    catch {
        // Ignore write failure on already-closed socket.
    }
    try {
        socket.destroy();
    }
    catch {
        // Ignore destroy error.
    }
}
function parsePreviewRoute(rawUrl) {
    if (typeof rawUrl !== "string" || !rawUrl.startsWith(DEV_PREVIEW_PATH_PREFIX))
        return null;
    const remainder = rawUrl.slice(DEV_PREVIEW_PATH_PREFIX.length);
    const slashIdx = remainder.indexOf("/");
    const queryIdx = remainder.indexOf("?");
    let idEnd = remainder.length;
    if (slashIdx >= 0 && slashIdx < idEnd)
        idEnd = slashIdx;
    if (queryIdx >= 0 && queryIdx < idEnd)
        idEnd = queryIdx;
    const previewId = remainder.slice(0, idEnd);
    if (!isValidDevPreviewId(previewId))
        return null;
    let upstreamPath = remainder.slice(idEnd);
    if (upstreamPath.length === 0)
        upstreamPath = "/";
    else if (upstreamPath.startsWith("?"))
        upstreamPath = "/" + upstreamPath;
    if (!upstreamPath.startsWith("/") || upstreamPath.startsWith("//") || /[\r\n\u0000]/.test(upstreamPath)) {
        return null;
    }
    return { previewId, upstreamPath };
}
function isLoopbackHostname(hostname) {
    const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return normalized === "127.0.0.1" || normalized === "localhost" || normalized === "::1";
}
/**
 * Rewrites safe same-port loopback Location headers to relative paths and blocks
 * redirects targeting any other port or external host.
 */
export function sanitizeUpstreamLocation(location, targetPort) {
    const trimmed = location.trim();
    if (trimmed.length === 0 || /[\r\n\u0000]/.test(trimmed))
        return { ok: false };
    // Block scheme-relative URLs like `//evil.example/path`
    if (trimmed.startsWith("//"))
        return { ok: false };
    // Pure relative path
    if (trimmed.startsWith("/"))
        return { ok: true, value: trimmed };
    // Relative path without scheme (e.g. `login` or `./app`)
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed))
        return { ok: true, value: trimmed };
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
            return { ok: false };
        const port = parsed.port ? Number.parseInt(parsed.port, 10) : parsed.protocol === "https:" ? 443 : 80;
        if (!isLoopbackHostname(parsed.hostname) || port !== targetPort) {
            return { ok: false };
        }
        const relativeTarget = (parsed.pathname || "/") + parsed.search + parsed.hash;
        if (!relativeTarget.startsWith("/") || relativeTarget.startsWith("//"))
            return { ok: false };
        return { ok: true, value: relativeTarget };
    }
    catch {
        return { ok: false };
    }
}
function sanitizeSetCookieHeader(raw) {
    const list = Array.isArray(raw) ? raw : [raw];
    const out = [];
    for (const cookie of list) {
        const eq = cookie.indexOf("=");
        if (eq <= 0)
            continue;
        const name = cookie.slice(0, eq).trim();
        if (!name || name.toLowerCase() === "__cetus_dev_preview")
            continue;
        const parts = cookie.split(";").map((part) => part.trim()).filter(Boolean);
        const filtered = parts.filter((part, index) => {
            if (index === 0)
                return true;
            const lower = part.toLowerCase();
            if (lower === "secure")
                return false;
            if (lower.startsWith("domain="))
                return false;
            return true;
        });
        if (filtered.length > 0)
            out.push(filtered.join("; "));
    }
    return out;
}
function rewriteLoopbackUrlHeader(raw, targetPort, keepPath) {
    try {
        const parsed = new URL(raw);
        if (!isLoopbackHostname(parsed.hostname))
            return undefined;
        return keepPath
            ? `http://localhost:${targetPort}${parsed.pathname || "/"}${parsed.search}`
            : `http://localhost:${targetPort}`;
    }
    catch {
        return undefined;
    }
}
function buildUpstreamHeaders(reqHeaders, targetPort, upgrade) {
    const out = {};
    const connectionTokens = new Set();
    const connHeader = reqHeaders.connection;
    if (typeof connHeader === "string") {
        for (const token of connHeader.split(",")) {
            const normalized = token.trim().toLowerCase();
            if (normalized)
                connectionTokens.add(normalized);
        }
    }
    for (const [rawName, value] of Object.entries(reqHeaders)) {
        if (value === undefined)
            continue;
        const name = rawName.toLowerCase();
        if (name === "host" || name.startsWith("x-cetus-") || name.startsWith("x-forwarded-"))
            continue;
        if (!upgrade && (HOP_BY_HOP_HEADERS.has(name) || connectionTokens.has(name)))
            continue;
        if (upgrade && (name === "proxy-authenticate" || name === "proxy-authorization" || name === "proxy-connection" || name === "keep-alive" || name === "te" || name === "trailer")) {
            continue;
        }
        if (name === "origin" && typeof value === "string") {
            const rewritten = rewriteLoopbackUrlHeader(value, targetPort, false);
            if (rewritten)
                out[name] = rewritten;
            continue;
        }
        if (name === "referer" && typeof value === "string") {
            const rewritten = rewriteLoopbackUrlHeader(value, targetPort, true);
            if (rewritten)
                out[name] = rewritten;
            continue;
        }
        out[name] = value;
    }
    out.host = `localhost:${targetPort}`;
    if (upgrade) {
        out.connection = "Upgrade";
        out.upgrade = typeof reqHeaders.upgrade === "string" && /^websocket$/i.test(reqHeaders.upgrade.trim())
            ? "websocket"
            : "websocket";
    }
    else {
        out.connection = "close";
    }
    return out;
}
async function probeTcpLoopback(port, timeoutMs, signal) {
    for (const host of ["127.0.0.1", "::1"]) {
        if (signal?.aborted)
            return null;
        const ok = await new Promise((resolve) => {
            let settled = false;
            const done = (result) => {
                if (settled)
                    return;
                settled = true;
                clearTimeout(timer);
                signal?.removeEventListener("abort", onAbort);
                socket.destroy();
                resolve(result);
            };
            const onAbort = () => done(false);
            const socket = createConnection({ host, port });
            const timer = setTimeout(() => done(false), timeoutMs);
            timer.unref?.();
            signal?.addEventListener("abort", onAbort, { once: true });
            socket.once("connect", () => done(true));
            socket.once("error", () => done(false));
        });
        if (ok)
            return host;
    }
    return null;
}
async function probeHttpHead(host, port, timeoutMs, signal) {
    if (signal?.aborted)
        return {};
    return await new Promise((resolve) => {
        let settled = false;
        const done = (value) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            req.destroy();
            resolve(value);
        };
        const onAbort = () => done({});
        const req = httpRequest({
            host,
            port,
            method: "HEAD",
            path: "/",
            headers: { host: `localhost:${port}`, connection: "close" },
        }, (res) => {
            res.resume();
            const rawServer = (typeof res.headers["x-powered-by"] === "string" ? res.headers["x-powered-by"] : undefined)
                ?? (typeof res.headers.server === "string" ? res.headers.server : undefined);
            const server = rawServer?.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 64) || undefined;
            done({
                ...(typeof res.statusCode === "number" && res.statusCode >= 100 && res.statusCode <= 599 ? { status: res.statusCode } : {}),
                ...(server ? { server } : {}),
            });
        });
        const timer = setTimeout(() => done({}), timeoutMs);
        timer.unref?.();
        signal?.addEventListener("abort", onAbort, { once: true });
        req.once("error", () => done({}));
        req.end();
    });
}
export class DevPreviewService {
    enabled;
    allowedRanges;
    blockedPorts;
    hardDeniedPorts;
    resolveSessionExists;
    now;
    limits;
    log;
    sessions = new Map();
    recentPortsBySession = new Map();
    globalInFlightHttp = 0;
    globalInFlightWs = 0;
    disposed = false;
    constructor(options) {
        this.enabled = options.enabled !== false;
        this.allowedRanges = parseDevPreviewPortRanges(options.allowedPorts);
        this.blockedPorts = parseDevPreviewBlockedPorts(options.blockedPorts);
        this.hardDeniedPorts = options.hardDeniedPorts ?? (() => HARD_DENIED_INFRA_PORTS);
        this.resolveSessionExists = options.resolveSessionExists;
        this.now = options.now ?? Date.now;
        this.limits = { ...DEV_PREVIEW_LIMITS, ...(options.limits ?? {}) };
        this.log = options.log ?? (() => undefined);
    }
    get available() {
        return this.enabled && !this.disposed && this.allowedRanges.length > 0;
    }
    effectiveHardDenied() {
        const combined = new Set(HARD_DENIED_INFRA_PORTS);
        for (const port of this.hardDeniedPorts())
            combined.add(port);
        return combined;
    }
    isPortAllowed(port) {
        if (!isValidDevPreviewPort(port))
            return false;
        if (this.effectiveHardDenied().has(port))
            return false;
        if (this.blockedPorts.has(port))
            return false;
        return this.allowedRanges.some((range) => port >= range.min && port <= range.max);
    }
    sameOwner(record, owner) {
        return (record.owner.connectionId === owner.connectionId &&
            record.owner.generation === owner.generation &&
            record.owner.bindingId === owner.bindingId &&
            record.owner.deviceId === owner.deviceId &&
            record.owner.accountId === owner.accountId);
    }
    isSessionAlive(record) {
        if (record.closed || this.disposed)
            return false;
        const now = this.now();
        if (now >= record.expiresAt)
            return false;
        if (record.inFlightHttp === 0 && record.inFlightWs === 0 && now - record.lastActivityAt >= this.limits.sessionIdleTimeoutMs) {
            return false;
        }
        return true;
    }
    destroySession(record, reason) {
        if (record.closed)
            return;
        record.closed = true;
        this.sessions.delete(record.previewId);
        for (const req of [...record.activeHttpRequests]) {
            try {
                req.destroy(new Error("dev preview closed: " + reason));
            }
            catch {
                // Ignore teardown errors.
            }
        }
        record.activeHttpRequests.clear();
        for (const sock of [...record.activeWsSockets]) {
            try {
                sock.destroy();
            }
            catch {
                // Ignore teardown errors.
            }
        }
        record.activeWsSockets.clear();
    }
    maintain() {
        for (const record of [...this.sessions.values()]) {
            if (!this.isSessionAlive(record)) {
                this.destroySession(record, "expired");
                continue;
            }
            try {
                record.owner.authorize();
            }
            catch {
                this.destroySession(record, "unauthorized");
            }
        }
    }
    revokeConnection(connectionId) {
        for (const record of [...this.sessions.values()]) {
            if (record.owner.connectionId === connectionId) {
                this.destroySession(record, "connection-closed");
            }
        }
    }
    revokeSession(sessionId, accountId) {
        this.recentPortsBySession.delete(sessionId);
        for (const record of [...this.sessions.values()]) {
            if (record.sessionId === sessionId && (accountId === undefined || record.owner.accountId === accountId)) {
                this.destroySession(record, "session-revoked");
            }
        }
    }
    dispose() {
        this.disposed = true;
        for (const record of [...this.sessions.values()]) {
            this.destroySession(record, "bridge-stopped");
        }
        this.sessions.clear();
        this.recentPortsBySession.clear();
    }
    async discoverPorts(sessionId, authorize, signal) {
        if (!this.available)
            throw new BridgeError("dev-preview/unavailable");
        authorize();
        const exists = await this.resolveSessionExists(sessionId);
        authorize();
        if (!exists)
            throw new BridgeError("session/not-found");
        const portsToProbe = new Set();
        for (const port of this.recentPortsBySession.get(sessionId) ?? []) {
            if (this.isPortAllowed(port))
                portsToProbe.add(port);
        }
        for (const port of DEFAULT_DISCOVERY_PORTS) {
            if (this.isPortAllowed(port))
                portsToProbe.add(port);
        }
        const ordered = [...portsToProbe].slice(0, this.limits.maxCandidates);
        const candidates = [];
        const batchSize = 6;
        for (let i = 0; i < ordered.length; i += batchSize) {
            if (signal?.aborted)
                break;
            authorize();
            const batch = ordered.slice(i, i + batchSize);
            const probed = await Promise.all(batch.map(async (port) => {
                const host = await probeTcpLoopback(port, 150, signal);
                if (!host)
                    return null;
                const head = await probeHttpHead(host, port, 300, signal);
                return {
                    port,
                    host,
                    ...(head.status === undefined ? {} : { status: head.status }),
                    ...(head.server === undefined ? {} : { server: head.server }),
                };
            }));
            for (const item of probed) {
                if (item)
                    candidates.push(item);
            }
        }
        authorize();
        candidates.sort((a, b) => a.port - b.port);
        return parseDevPreviewPortsValue({
            candidates,
            allowedRanges: this.allowedRanges.map((r) => ({ min: r.min, max: r.max })),
        });
    }
    async open(owner, args, signal) {
        if (!this.available)
            throw new BridgeError("dev-preview/unavailable");
        owner.authorize();
        this.maintain();
        if (!this.isPortAllowed(args.port)) {
            throw new BridgeError("dev-preview/port-forbidden", "requested port is not permitted for dev preview");
        }
        const initialPath = normalizeDevPreviewPath(args.path);
        const exists = await this.resolveSessionExists(args.sessionId);
        owner.authorize();
        if (!exists)
            throw new BridgeError("session/not-found");
        // Re-check capacity before probing.
        const perConnCount = [...this.sessions.values()].filter((s) => s.owner.connectionId === owner.connectionId).length;
        if (perConnCount >= this.limits.maxSessionsPerConnection || this.sessions.size >= this.limits.maxSessionsGlobal) {
            throw new BridgeError("dev-preview/limit-reached");
        }
        const loopbackHost = await probeTcpLoopback(args.port, 1500, signal);
        owner.authorize();
        if (!loopbackHost) {
            throw new BridgeError("dev-preview/port-unreachable", `no local service listening on port ${args.port}`);
        }
        this.maintain();
        const postConnCount = [...this.sessions.values()].filter((s) => s.owner.connectionId === owner.connectionId).length;
        if (postConnCount >= this.limits.maxSessionsPerConnection || this.sessions.size >= this.limits.maxSessionsGlobal) {
            throw new BridgeError("dev-preview/limit-reached");
        }
        const previewId = "dp_" + b64urlEncode(randomBytes(18));
        const token = b64urlEncode(randomBytes(32));
        const now = this.now();
        const expiresAt = now + this.limits.sessionTtlMs;
        const record = {
            previewId,
            tokenBytes: Buffer.from(token, "utf8"),
            sessionId: args.sessionId,
            port: args.port,
            loopbackHost,
            owner,
            createdAt: now,
            lastActivityAt: now,
            expiresAt,
            inFlightHttp: 0,
            inFlightWs: 0,
            closed: false,
            activeHttpRequests: new Set(),
            activeWsSockets: new Set(),
        };
        this.sessions.set(previewId, record);
        let recent = this.recentPortsBySession.get(args.sessionId);
        if (!recent) {
            recent = new Set();
            this.recentPortsBySession.set(args.sessionId, recent);
        }
        recent.add(args.port);
        this.log("info", `dev preview opened id=${previewId} port=${args.port} host=${loopbackHost} conn=${owner.connectionId}`);
        return parseDevPreviewOpenValue({
            previewId,
            token,
            port: args.port,
            initialPath,
            expiresAt,
            renewAfterMs: this.limits.renewAfterMs,
        });
    }
    renew(owner, previewId) {
        if (!this.available)
            throw new BridgeError("dev-preview/unavailable");
        owner.authorize();
        this.maintain();
        const record = this.sessions.get(previewId);
        if (!record || !this.isSessionAlive(record) || !this.sameOwner(record, owner)) {
            throw new BridgeError("dev-preview/session-not-found");
        }
        const now = this.now();
        record.lastActivityAt = now;
        record.expiresAt = now + this.limits.sessionTtlMs;
        return parseDevPreviewRenewValue({
            previewId,
            expiresAt: record.expiresAt,
            renewAfterMs: this.limits.renewAfterMs,
        });
    }
    close(owner, previewId) {
        owner.authorize();
        const record = this.sessions.get(previewId);
        if (!record)
            return parseDevPreviewCloseValue({ closed: false });
        if (!this.sameOwner(record, owner)) {
            throw new BridgeError("dev-preview/session-not-found");
        }
        this.destroySession(record, "client-closed");
        return parseDevPreviewCloseValue({ closed: true });
    }
    authenticateRequest(rawUrl, tokenHeader) {
        const route = parsePreviewRoute(rawUrl);
        if (!route)
            return { ok: false, status: 404, code: "protocol/not-found", message: "invalid dev preview route" };
        if (!this.available)
            return { ok: false, status: 404, code: "dev-preview/unavailable", message: "dev preview unavailable" };
        const record = this.sessions.get(route.previewId);
        if (!record || !this.isSessionAlive(record)) {
            if (record)
                this.destroySession(record, "expired");
            return { ok: false, status: 401, code: "dev-preview/session-not-found", message: "preview session expired or missing" };
        }
        const token = Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader;
        if (!constantTimeTokenEquals(record.tokenBytes, token)) {
            return { ok: false, status: 401, code: "auth/bad-proof", message: "invalid preview token" };
        }
        try {
            record.owner.authorize();
        }
        catch {
            this.destroySession(record, "unauthorized");
            return { ok: false, status: 403, code: "auth/binding-revoked", message: "preview authorization revoked" };
        }
        if (!this.isPortAllowed(record.port)) {
            this.destroySession(record, "port-forbidden");
            return { ok: false, status: 403, code: "dev-preview/port-forbidden", message: "port is no longer permitted" };
        }
        record.lastActivityAt = this.now();
        return { ok: true, record, upstreamPath: route.upstreamPath };
    }
    /**
     * Handles incoming HTTPS requests under `/mobile/v3/dev-preview/<previewId>/*`.
     * Returns `false` if the path does not belong to dev-preview.
     */
    handleHttpRequest(req, res) {
        const rawUrl = req.url ?? "";
        if (!rawUrl.startsWith(DEV_PREVIEW_PATH_PREFIX))
            return false;
        const method = (req.method ?? "GET").toUpperCase();
        if (!ALLOWED_HTTP_METHODS.has(method)) {
            writeJsonError(res, 405, "protocol/args-invalid", "HTTP method not permitted in dev preview");
            return true;
        }
        const auth = this.authenticateRequest(rawUrl, req.headers[DEV_PREVIEW_TOKEN_HEADER]);
        if (!auth.ok) {
            writeJsonError(res, auth.status, auth.code, auth.message);
            return true;
        }
        const { record, upstreamPath } = auth;
        if (record.inFlightHttp >= this.limits.maxConcurrentHttpPerSession ||
            this.globalInFlightHttp >= this.limits.maxConcurrentHttpGlobal) {
            writeJsonError(res, 429, "transport/rate-limited", "too many concurrent preview requests");
            return true;
        }
        const declaredLength = req.headers["content-length"];
        if (declaredLength !== undefined) {
            const parsedLen = Number.parseInt(String(declaredLength), 10);
            if (!Number.isFinite(parsedLen) || parsedLen < 0 || parsedLen > this.limits.maxRequestBodyBytes) {
                writeJsonError(res, 413, "dev-preview/body-too-large", "request body exceeds dev preview limit");
                return true;
            }
        }
        record.inFlightHttp += 1;
        this.globalInFlightHttp += 1;
        let released = false;
        let totalTimer;
        let upstream;
        const release = () => {
            if (released)
                return;
            released = true;
            if (totalTimer !== undefined)
                clearTimeout(totalTimer);
            if (upstream !== undefined)
                record.activeHttpRequests.delete(upstream);
            record.inFlightHttp = Math.max(0, record.inFlightHttp - 1);
            this.globalInFlightHttp = Math.max(0, this.globalInFlightHttp - 1);
        };
        const headers = buildUpstreamHeaders(req.headers, record.port, false);
        upstream = httpRequest({
            host: record.loopbackHost,
            port: record.port,
            method,
            path: upstreamPath,
            headers,
            timeout: this.limits.upstreamHeaderTimeoutMs,
        });
        record.activeHttpRequests.add(upstream);
        totalTimer = setTimeout(() => {
            upstream?.destroy(new Error("request-timeout"));
            writeJsonError(res, 504, "dev-preview/upstream-timeout", "dev server request timed out");
            release();
        }, this.limits.upstreamRequestTimeoutMs);
        totalTimer.unref?.();
        upstream.on("timeout", () => {
            upstream?.destroy(new Error("header-timeout"));
            writeJsonError(res, 504, "dev-preview/upstream-timeout", "dev server response timed out");
            release();
        });
        upstream.on("error", (error) => {
            if (!res.headersSent) {
                const code = error?.code;
                if (code === "ECONNREFUSED") {
                    writeJsonError(res, 502, "dev-preview/port-unreachable", "dev server is not reachable");
                }
                else {
                    writeJsonError(res, 502, "transport/internal", "upstream dev server error");
                }
            }
            else if (!res.writableEnded) {
                res.destroy();
            }
            release();
        });
        upstream.on("response", (upstreamRes) => {
            try {
                if (record.closed || !this.isSessionAlive(record)) {
                    upstreamRes.destroy();
                    writeJsonError(res, 401, "dev-preview/session-not-found", "preview session closed");
                    release();
                    return;
                }
                record.owner.authorize();
            }
            catch {
                this.destroySession(record, "unauthorized");
                upstreamRes.destroy();
                writeJsonError(res, 403, "auth/binding-revoked", "preview authorization revoked");
                release();
                return;
            }
            const status = upstreamRes.statusCode ?? 502;
            const outHeaders = {};
            for (const [rawName, value] of Object.entries(upstreamRes.headers)) {
                if (value === undefined)
                    continue;
                const name = rawName.toLowerCase();
                if (HOP_BY_HOP_HEADERS.has(name))
                    continue;
                if (name === "location" && status >= 300 && status < 400) {
                    const locStr = Array.isArray(value) ? value[0] ?? "" : value;
                    const sanitized = sanitizeUpstreamLocation(locStr, record.port);
                    if (!sanitized.ok) {
                        upstreamRes.destroy();
                        writeJsonError(res, 403, "dev-preview/redirect-blocked", "redirect outside bound preview port is blocked");
                        release();
                        return;
                    }
                    outHeaders.location = sanitized.value;
                    continue;
                }
                if (name === "set-cookie") {
                    const cookies = sanitizeSetCookieHeader(value);
                    if (cookies.length > 0)
                        outHeaders["set-cookie"] = cookies;
                    continue;
                }
                outHeaders[name] = value;
            }
            const declaredRespLen = upstreamRes.headers["content-length"];
            if (declaredRespLen !== undefined) {
                const parsedLen = Number.parseInt(String(declaredRespLen), 10);
                if (Number.isFinite(parsedLen) && parsedLen > this.limits.maxResponseBodyBytes) {
                    upstreamRes.destroy();
                    writeJsonError(res, 502, "dev-preview/body-too-large", "response exceeds dev preview size limit");
                    release();
                    return;
                }
            }
            outHeaders.connection = "close";
            res.writeHead(status, outHeaders);
            let responseBytes = 0;
            upstreamRes.on("data", (chunk) => {
                responseBytes += chunk.length;
                record.lastActivityAt = this.now();
                if (responseBytes > this.limits.maxResponseBodyBytes) {
                    upstreamRes.destroy();
                    res.destroy();
                    release();
                    return;
                }
                if (!res.destroyed && !res.writableEnded) {
                    const ok = res.write(chunk);
                    if (!ok)
                        upstreamRes.pause();
                }
            });
            res.on("drain", () => {
                if (!upstreamRes.destroyed)
                    upstreamRes.resume();
            });
            upstreamRes.on("end", () => {
                if (!res.destroyed && !res.writableEnded)
                    res.end();
                release();
            });
            upstreamRes.on("error", () => {
                if (!res.destroyed)
                    res.destroy();
                release();
            });
        });
        req.on("aborted", () => {
            upstream?.destroy();
            release();
        });
        res.on("close", () => {
            if (!res.writableEnded)
                upstream?.destroy();
            release();
        });
        let requestBytes = 0;
        req.on("data", (chunk) => {
            requestBytes += chunk.length;
            if (requestBytes > this.limits.maxRequestBodyBytes) {
                upstream?.destroy();
                req.pause();
                writeJsonError(res, 413, "dev-preview/body-too-large", "request body exceeds dev preview limit");
                release();
                return;
            }
            if (upstream && !upstream.destroyed) {
                const ok = upstream.write(chunk);
                if (!ok)
                    req.pause();
            }
        });
        upstream.on("drain", () => {
            if (!req.destroyed)
                req.resume();
        });
        req.on("end", () => {
            if (upstream && !upstream.destroyed)
                upstream.end();
        });
        req.on("error", () => {
            upstream?.destroy();
            release();
        });
        return true;
    }
    /**
     * Handles incoming WebSocket upgrades under `/mobile/v3/dev-preview/<previewId>/*`
     * (e.g. Vite HMR / Next Fast Refresh). Returns `false` if path is not dev-preview.
     */
    handleUpgrade(req, clientSocket, head) {
        const rawUrl = req.url ?? "";
        if (!rawUrl.startsWith(DEV_PREVIEW_PATH_PREFIX))
            return false;
        const auth = this.authenticateRequest(rawUrl, req.headers[DEV_PREVIEW_TOKEN_HEADER]);
        if (!auth.ok) {
            writeSocketHttpError(clientSocket, auth.status, auth.status === 401 ? "Unauthorized" : auth.status === 403 ? "Forbidden" : "Not Found");
            return true;
        }
        const { record, upstreamPath } = auth;
        if (record.inFlightWs >= this.limits.maxConcurrentWsPerSession ||
            this.globalInFlightWs >= this.limits.maxConcurrentWsGlobal) {
            writeSocketHttpError(clientSocket, 429, "Too Many Requests");
            return true;
        }
        record.inFlightWs += 1;
        this.globalInFlightWs += 1;
        record.activeWsSockets.add(clientSocket);
        let released = false;
        let upstreamSocket;
        let connectTimer;
        let idleTimer;
        const cleanup = () => {
            if (released)
                return;
            released = true;
            if (connectTimer !== undefined)
                clearTimeout(connectTimer);
            if (idleTimer !== undefined)
                clearTimeout(idleTimer);
            record.activeWsSockets.delete(clientSocket);
            if (upstreamSocket !== undefined)
                record.activeWsSockets.delete(upstreamSocket);
            record.inFlightWs = Math.max(0, record.inFlightWs - 1);
            this.globalInFlightWs = Math.max(0, this.globalInFlightWs - 1);
            if (!clientSocket.destroyed)
                clientSocket.destroy();
            if (upstreamSocket && !upstreamSocket.destroyed)
                upstreamSocket.destroy();
        };
        const bumpIdle = () => {
            record.lastActivityAt = this.now();
            if (idleTimer !== undefined)
                clearTimeout(idleTimer);
            idleTimer = setTimeout(() => cleanup(), this.limits.wsIdleTimeoutMs);
            idleTimer.unref?.();
        };
        upstreamSocket = createConnection({ host: record.loopbackHost, port: record.port });
        record.activeWsSockets.add(upstreamSocket);
        connectTimer = setTimeout(() => {
            writeSocketHttpError(clientSocket, 504, "Gateway Timeout");
            cleanup();
        }, this.limits.upstreamConnectTimeoutMs);
        connectTimer.unref?.();
        upstreamSocket.once("connect", () => {
            if (connectTimer !== undefined)
                clearTimeout(connectTimer);
            connectTimer = undefined;
            try {
                if (record.closed || !this.isSessionAlive(record)) {
                    writeSocketHttpError(clientSocket, 401, "Unauthorized");
                    cleanup();
                    return;
                }
                record.owner.authorize();
            }
            catch {
                this.destroySession(record, "unauthorized");
                writeSocketHttpError(clientSocket, 403, "Forbidden");
                cleanup();
                return;
            }
            const headers = buildUpstreamHeaders(req.headers, record.port, true);
            const lines = [`GET ${upstreamPath} HTTP/1.1`];
            for (const [name, value] of Object.entries(headers)) {
                if (Array.isArray(value)) {
                    for (const item of value)
                        lines.push(`${name}: ${item}`);
                }
                else {
                    lines.push(`${name}: ${value}`);
                }
            }
            lines.push("", "");
            upstreamSocket.write(lines.join("\r\n"));
            if (head.length > 0)
                upstreamSocket.write(head);
            bumpIdle();
            clientSocket.on("data", () => bumpIdle());
            upstreamSocket.on("data", () => bumpIdle());
            clientSocket.pipe(upstreamSocket);
            upstreamSocket.pipe(clientSocket);
        });
        upstreamSocket.once("error", () => {
            if (connectTimer !== undefined)
                writeSocketHttpError(clientSocket, 502, "Bad Gateway");
            cleanup();
        });
        clientSocket.once("error", () => cleanup());
        clientSocket.once("close", () => cleanup());
        upstreamSocket.once("close", () => cleanup());
        return true;
    }
}
