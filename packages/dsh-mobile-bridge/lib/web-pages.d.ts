/**
 * The pairing / device pages inside the DSH Web GUI.
 *
 * Why this exists: the bridge used to expose those pages only on its own
 * loopback listener (`http://127.0.0.1:<adminPort>/admin/...`), guarded by an
 * admin bearer token that the operator had to copy out of
 * `<dataDir>/admin.token` by hand. Nothing in the GUI linked there, so a user
 * who enabled the plugin had no discoverable way to scan the QR code — the
 * configuration page could only print the URL as inert text.
 *
 * This module registers the same two pages on the Host's own Web server under
 * `/mobile-bridge/`, which means:
 *   - they are reachable from the GUI's origin, so a link in the configuration
 *     page just works;
 *   - authentication is the DSH browser session itself
 *     (`ctx.connection.authorizeIndex`), which already minted the signed
 *     authority-bound cookie. No token is rendered into the document, no token
 *     appears in a URL, and no new credential surface is introduced.
 *
 * The admin listener keeps working unchanged: headless callers (probe, e2e,
 * curl) still use it, and it is the only surface reachable when the Web server
 * is absent (headless/ACP profiles).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { type AdminPageLinks } from "./admin-html.ts";
/** Path prefix claimed on the Host's Web server. */
export declare const WEB_PAGES_PATH = "/mobile-bridge";
/**
 * The slice of `dsh-host-webserver` this module uses. Structural rather than
 * imported so the bridge keeps loading on profiles that compose no web server.
 */
export interface WebPagesServer {
    register(route: {
        kind: "exact" | "prefix";
        path: string;
        handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>;
    }): () => void;
}
/**
 * The slice of `dsh-client-connection` this module uses.
 *
 * `authorizeIndex` owns the 401 response and — importantly — only mints a
 * browser cookie for a `?token=` navigation whose pathname is exactly `/`.
 * A sub-path such as `/mobile-bridge/pair` can therefore never trade a launch
 * token for a session; it can only *verify* one that already exists. That is
 * why `isAuthenticated` is consulted first and unauthenticated navigations are
 * redirected to the GUI root instead of being refused outright.
 */
export interface WebPagesConnection {
    isAuthenticated?(request: IncomingMessage, secure?: boolean): boolean;
    authorizeIndex(request: IncomingMessage, response: ServerResponse, secure?: boolean): boolean;
    authenticatedUrl(baseUrl: string): string;
}
export interface WebPagesDeps {
    /** Same sources the admin listener uses; the bridge owns the data. */
    newPairing(ipOverride?: string): Promise<Record<string, unknown>>;
    bindings(): Record<string, unknown>;
    revoke(input: unknown): Promise<Record<string, unknown>>;
    hostInfo(): Record<string, unknown>;
    accountStatus?(): Record<string, unknown>;
    initializeAccount?(input: unknown): Promise<Record<string, unknown>>;
    log(level: "info" | "warn" | "error", message: string): void;
}
/** Link table for the pages when they are served from the Web server. */
export declare function webLinks(): AdminPageLinks;
/**
 * Register the pages and return a disposer. `secure` tells the session guard
 * whether to expect a `Secure` cookie; it must describe the listener that
 * actually terminates TLS.
 */
export declare function registerWebPages(options: {
    webServer: WebPagesServer;
    connection: WebPagesConnection;
    deps: WebPagesDeps;
    secure: boolean;
}): () => void;
