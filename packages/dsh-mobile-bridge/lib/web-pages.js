import { renderBindingsHtml } from "./admin-html.js";
import { assertRevokeConfirmation, projectBindings, readBody, reply, replyHtml, wantsHtml } from "./admin-shared.js";
/** Path prefix claimed on the Host's Web server. */
export const WEB_PAGES_PATH = "/mobile-bridge";
async function dispatch(deps, request, response, url) {
    const pathname = url.pathname;
    const html = wantsHtml(request, url);
    if ((request.method === "GET" || request.method === "HEAD") && (pathname === WEB_PAGES_PATH || pathname === WEB_PAGES_PATH + "/")) {
        response.writeHead(302, { location: WEB_PAGES_PATH + "/bindings", "cache-control": "no-store" });
        response.end();
        return;
    }
    if ((request.method === "GET" || request.method === "HEAD") && pathname === WEB_PAGES_PATH + "/bindings") {
        const listing = deps.bindings();
        if (!html) {
            reply(response, 200, listing);
            return;
        }
        replyHtml(response, 200, renderBindingsHtml(projectBindings(listing), WEB_PAGES_PATH + "/revoke"));
        return;
    }
    if (request.method === "POST" && pathname === WEB_PAGES_PATH + "/revoke") {
        const body = await readBody(request);
        assertRevokeConfirmation(deps.bindings(), body);
        reply(response, 200, await deps.revoke(body));
        return;
    }
    if ((request.method === "GET" || request.method === "HEAD") && pathname === WEB_PAGES_PATH + "/account" && deps.accountStatus !== undefined) {
        reply(response, 200, deps.accountStatus());
        return;
    }
    if (request.method === "POST" && pathname === WEB_PAGES_PATH + "/account/initialize" && deps.initializeAccount !== undefined) {
        reply(response, 200, await deps.initializeAccount(await readBody(request)));
        return;
    }
    if ((request.method === "GET" || request.method === "HEAD") && pathname === WEB_PAGES_PATH + "/info") {
        reply(response, 200, deps.hostInfo());
        return;
    }
    reply(response, 404, { error: "not found" });
}
/**
 * Decide whether this request may see the pages, and own the refusal otherwise.
 *
 * The normal case is a browser that already holds the GUI's session cookie: the
 * configuration page links here, so `isAuthenticated` is true and everything
 * proceeds. Two edge cases matter:
 *
 *   1. A bare URL typed into a fresh browser has no cookie. `authorizeIndex`
 *      cannot help on a sub-path (it only mints a cookie for `/`), so the
 *      request is bounced to the GUI root carrying the plugin's target as a
 *      `?next=` hint; the user logs in there and comes back with a session.
 *   2. Anything else — a wrong or expired cookie, a non-GET verb — is refused
 *      by `authorizeIndex` itself, which keeps one implementation of the 401.
 */
function admit(options) {
    const { request, response, connection, secure } = options;
    if (connection.isAuthenticated?.(request, secure) === true)
        return true;
    if (connection.authorizeIndex(request, response, secure))
        return true;
    // `authorizeIndex` normally answers 401 itself. Nothing below may assume that:
    // a guard that merely returns false would otherwise leave the socket open.
    if (response.headersSent)
        return false;
    // For a plain browser navigation we can do better than a 401 dead end: send it
    // to the GUI root, where the session handshake can actually run.
    if ((request.method === "GET" || request.method === "HEAD") && request.headers.accept?.includes("text/html") === true) {
        const url = new URL(request.url ?? "/", "http://mobile-bridge.invalid");
        const target = url.pathname + url.search;
        options.deps.log("info", "unauthenticated navigation to " + url.pathname + "; redirecting to the GUI root for sign-in");
        response.writeHead(303, {
            location: "/?next=" + encodeURIComponent(target),
            "cache-control": "no-store",
            "referrer-policy": "no-referrer",
        });
        response.end();
        return false;
    }
    response.writeHead(401, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
    response.end("dsh web authentication required; reopen the URL printed by dsh web.\n");
    return false;
}
/**
 * Register the pages and return a disposer. `secure` tells the session guard
 * whether to expect a `Secure` cookie; it must describe the listener that
 * actually terminates TLS.
 */
export function registerWebPages(options) {
    const { webServer, connection, deps, secure } = options;
    // Bind through the service objects: `register`/`authorizeIndex` are prototype
    // methods that read private state off `this`, so a detached reference throws
    // at call time. Registering eagerly also surfaces a duplicate-path collision
    // during start-up instead of on the first request.
    return webServer.register({
        kind: "prefix",
        path: WEB_PAGES_PATH,
        handler: (request, response) => {
            if (!admit({ request, response, connection, secure, deps }))
                return;
            const url = new URL(request.url ?? "/", "http://mobile-bridge.invalid");
            void dispatch(deps, request, response, url).catch((error) => {
                const message = error instanceof Error ? error.message : String(error);
                deps.log("warn", "web page request failed: " + message);
                if (!response.headersSent)
                    reply(response, 400, { error: message });
                else
                    response.end();
            });
        },
    });
}
