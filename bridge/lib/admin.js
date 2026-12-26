/**
 * Loopback-only admin surface for diagnostics and status (`/admin/debug`, `/admin/info`, `/admin/health`).
 *
 * Two independent gates, in this order (docs/shared/security.md):
 *   1. loopback-only peer check — a non-loopback peer is 403 before any token comparison;
 *   2. admin token — `Authorization: Bearer <token>` or `?token=<token>` compared via crypto.timingSafeEqual.
 */
import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
export function isLoopback(address) {
    if (address === undefined)
        return false;
    return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}
function tokenEquals(expected, candidate) {
    const left = Buffer.from(expected, "utf8");
    const right = Buffer.from(candidate, "utf8");
    if (left.length === 0 || left.length !== right.length)
        return false;
    return timingSafeEqual(left, right);
}
function bearerToken(request) {
    const header = request.headers.authorization;
    if (typeof header !== "string")
        return undefined;
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    return match === null ? undefined : match[1].trim();
}
function reply(response, status, payload) {
    const body = JSON.stringify(payload);
    response.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "content-length": Buffer.byteLength(body, "utf8"),
    });
    response.end(body);
}
/** Loopback-only admin API used by local deploy/preflight diagnostics. */
export class AdminServer {
    deps;
    server;
    boundPort = 0;
    constructor(deps) {
        this.deps = deps;
    }
    get url() {
        return "http://127.0.0.1:" + this.boundPort + "/admin";
    }
    async start(host, port) {
        const server = createServer((request, response) => {
            void this.handle(request, response);
        });
        await new Promise((resolve, reject) => {
            server.once("error", reject);
            server.listen(port, host, () => resolve());
        });
        this.server = server;
        this.boundPort = server.address().port;
        this.deps.log("info", "mobile bridge admin API on " + this.url);
    }
    async stop() {
        const server = this.server;
        this.server = undefined;
        if (server === undefined)
            return;
        await new Promise((resolve) => server.close(() => resolve()));
    }
    authorized(request, url) {
        const expected = this.deps.token();
        if (expected.length === 0)
            return false;
        const fromHeader = bearerToken(request);
        if (fromHeader !== undefined && tokenEquals(expected, fromHeader))
            return true;
        const fromQuery = url.searchParams.get("token");
        return fromQuery !== null && tokenEquals(expected, fromQuery);
    }
    async handle(request, response) {
        if (!isLoopback(request.socket.remoteAddress)) {
            reply(response, 403, { error: "loopback only" });
            return;
        }
        const url = new URL(request.url ?? "/", "http://admin.invalid");
        if (!this.authorized(request, url)) {
            reply(response, 401, { error: "unauthorized" });
            return;
        }
        try {
            if (request.method === "GET" && url.pathname === "/admin/info") {
                reply(response, 200, await this.deps.info());
                return;
            }
            if (request.method === "GET" && url.pathname === "/admin/debug") {
                reply(response, 200, this.deps.debug());
                return;
            }
            if (request.method === "GET" && url.pathname === "/admin/health") {
                reply(response, 200, { ok: true, now: Date.now() });
                return;
            }
            reply(response, 404, { error: "not found" });
        }
        catch (error) {
            reply(response, 400, { error: error instanceof Error ? error.message : String(error) });
        }
    }
}
