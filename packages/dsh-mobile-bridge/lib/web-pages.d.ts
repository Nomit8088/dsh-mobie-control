/** Local device management on the DSH Web server, using the DSH browser session. */
import type { IncomingMessage, ServerResponse } from "node:http";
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
 * A sub-path such as `/mobile-bridge/bindings` can therefore never trade a launch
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
    bindings(): Record<string, unknown>;
    revoke(input: unknown): Promise<Record<string, unknown>>;
    hostInfo(): Record<string, unknown>;
    accountStatus?(): Record<string, unknown>;
    initializeAccount?(input: unknown): Promise<Record<string, unknown>>;
    log(level: "info" | "warn" | "error", message: string): void;
}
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
