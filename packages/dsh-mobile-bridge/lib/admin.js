/**
 * Loopback-only admin surface for the desktop side of P1/P2: show the pairing
 * QR payload, list bindings, and revoke them.
 *
 * Two independent gates, in this order (docs/archive/design/security-v1-draft.md §17.2):
 *   1. loopback-only peer check — a non-loopback peer is 403 before any token
 *      comparison, so the token is never even looked at from the LAN;
 *   2. admin token — `Authorization: Bearer <token>` or `?token=<token>`.
 *      Browsers cannot add headers to an address-bar navigation, so the HTML
 *      pages carry the token in their URL; JSON clients should prefer the
 *      header. Comparison is constant-time (crypto.timingSafeEqual) with an
 *      explicit length check first.
 */
import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { BridgeError } from "@dsh-mobile/protocol";
import { renderAccountSetupHtml, renderBindingsHtml, renderPairingHtml, renderUnauthorizedHtml, loopbackLinks } from "./admin-html.js";
import { assertRevokeConfirmation, projectBindings, readBody, reply, replyHtml, wantsHtml } from "./admin-shared.js";
export function isLoopback(address) {
    if (address === undefined)
        return false;
    return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}
/** Constant-time comparison; the length check must happen first (timingSafeEqual throws otherwise). */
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
/**
 * The loopback admin surface. Both page renderers and the `?format=` rule are
 * shared with the DSH Web routes (`web-pages.ts`); only the two gates and the
 * URL table below are specific to this listener.
 */
export class AdminServer {
    deps;
    server;
    boundPort = 0;
    constructor(deps) {
        this.deps = deps;
    }
    /** Base URL without credentials; pages append `?token=`. */
    get url() {
        return "http://127.0.0.1:" + this.boundPort + "/admin";
    }
    /** Full URL the user can click: lands on the device list. */
    get browserUrl() {
        return this.url + "/bindings?format=html&token=" + encodeURIComponent(this.deps.token());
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
            if (request.method === "GET" && url.pathname === "/admin/account" && this.deps.accountStatus !== undefined) {
                reply(response, 200, this.deps.accountStatus());
                return;
            }
            if (request.method === "POST" && url.pathname === "/admin/account/initialize" && this.deps.initializeAccount !== undefined) {
                reply(response, 200, await this.deps.initializeAccount(await readBody(request)));
                return;
            }
            const isPairNew = url.pathname === "/admin/pair/new" || url.pathname === "/admin/pair" || url.pathname === "/admin" || url.pathname === "/";
            if ((request.method === "GET" || request.method === "POST") && isPairNew) {
                const ip = url.searchParams.get("ip") || undefined;
                let pairing;
                try {
                    pairing = await this.deps.newPairing(ip);
                }
                catch (error) {
                    if (error instanceof BridgeError && error.code === "account/not-initialized" && this.deps.accountStatus !== undefined) {
                        const status = this.deps.accountStatus();
                        const hostId = String(status.hostId ?? "");
                        if (html) {
                            const token = encodeURIComponent(this.deps.token());
                            replyHtml(response, 409, renderAccountSetupHtml({
                                hostId,
                                action: "/admin/account/initialize?token=" + token,
                                message: "这台电脑还没有本机账号。确认后才会签发配对码；旧授权不会被导入。",
                            }));
                            return;
                        }
                        reply(response, 409, { error: error.message, code: error.code, hostId });
                        return;
                    }
                    throw error;
                }
                if (html) {
                    const qr = pairing.qr ?? {};
                    const token = this.deps.token();
                    const pageData = {
                        code: String(pairing.code || ""),
                        expiresAt: Number(pairing.expiresAt || 0),
                        pairingUri: String(pairing.pairingUri || ""),
                        wsUrl: String(qr.u || ""),
                        hostName: String(qr.hn || "我的电脑"),
                        hostId: String(qr.h || ""),
                        tlsFp: String(qr.fp || ""),
                        tailnetAddresses: Array.isArray(pairing.tailnetAddresses) ? pairing.tailnetAddresses : [],
                        currentIp: ip || (qr.u ? new URL(String(qr.u)).hostname.replace(/^\[|\]$/g, "") : ""),
                        adminToken: token,
                        links: loopbackLinks(token),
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
                    const token = this.deps.token();
                    replyHtml(response, 200, renderBindingsHtml(projectBindings(listing, token)));
                    return;
                }
                reply(response, 200, listing);
                return;
            }
            if (request.method === "POST" && url.pathname === "/admin/revoke") {
                const body = await readBody(request);
                assertRevokeConfirmation(this.deps.bindings(), body);
                reply(response, 200, await this.deps.revoke(body));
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
