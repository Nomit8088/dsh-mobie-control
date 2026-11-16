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

import { BridgeError } from "@dsh-mobile/protocol";
import { renderAccountSetupHtml, renderBindingsHtml, renderPairingHtml, type AdminPageLinks } from "./admin-html.ts";
import { assertRevokeConfirmation, projectBindings, readBody, reply, replyHtml, wantsHtml } from "./admin-shared.ts";

/** Path prefix claimed on the Host's Web server. */
export const WEB_PAGES_PATH = "/mobile-bridge";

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
export function webLinks(): AdminPageLinks {
  return {
    pairPage: WEB_PAGES_PATH + "/pair",
    bindingsPage: WEB_PAGES_PATH + "/bindings",
    pairNewJson: WEB_PAGES_PATH + "/pair/new?format=json",
    bindingsJson: WEB_PAGES_PATH + "/bindings?format=json",
    revoke: WEB_PAGES_PATH + "/revoke",
  };
}

/**
 * Route one request. Returns false when the pathname is not ours, so a caller
 * can treat the prefix as a shared namespace instead of a private one.
 */
async function dispatch(deps: WebPagesDeps, request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
  const pathname = url.pathname;
  const html = wantsHtml(request, url);

  if ((request.method === "GET" || request.method === "HEAD") && (pathname === WEB_PAGES_PATH || pathname === WEB_PAGES_PATH + "/")) {
    // The bare prefix is the entry point a link in the configuration page
    // points at; landing on the QR page is the whole point of the feature.
    response.writeHead(302, { location: WEB_PAGES_PATH + "/pair", "cache-control": "no-store" });
    response.end();
    return;
  }

  const isPairNew = pathname === WEB_PAGES_PATH + "/pair" || pathname === WEB_PAGES_PATH + "/pair/new";
  if ((request.method === "GET" || request.method === "POST") && isPairNew) {
    const ip = url.searchParams.get("ip") || undefined;
    let pairing: Record<string, unknown>;
    try {
      pairing = await deps.newPairing(ip);
    } catch (error) {
      if (error instanceof BridgeError && error.code === "account/not-initialized" && deps.accountStatus !== undefined) {
        const status = deps.accountStatus();
        const hostId = String(status.hostId ?? "");
        if (!html) {
          reply(response, 409, { error: error.message, code: error.code, hostId });
          return;
        }
        replyHtml(response, 409, renderAccountSetupHtml({
          hostId,
          action: WEB_PAGES_PATH + "/account/initialize",
          message: "这台电脑还没有本机账号。确认后才会签发配对码；旧授权不会被导入。",
        }));
        return;
      }
      throw error;
    }
    if (!html) {
      reply(response, 200, pairing);
      return;
    }
    const qr = (pairing.qr as Record<string, unknown> | undefined) ?? {};
    const currentIp = ip || (qr.u ? new URL(String(qr.u)).hostname.replace(/^\[|\]$/g, "") : "");
    replyHtml(
      response,
      200,
      renderPairingHtml({
        code: String(pairing.code || ""),
        expiresAt: Number(pairing.expiresAt || 0),
        pairingUri: String(pairing.pairingUri || ""),
        wsUrl: String(qr.u || ""),
        hostName: String(qr.hn || "我的电脑"),
        hostId: String(qr.h || ""),
        tlsFp: String(qr.fp || ""),
        tailnetAddresses: Array.isArray(pairing.tailnetAddresses) ? (pairing.tailnetAddresses as string[]) : [],
        currentIp,
        links: webLinks(),
      }),
    );
    return;
  }

  if ((request.method === "GET" || request.method === "HEAD") && pathname === WEB_PAGES_PATH + "/bindings") {
    const listing = deps.bindings();
    if (!html) {
      reply(response, 200, listing);
      return;
    }
    // No token: the page authenticates with the session cookie, so the document
    // carries nothing worth stealing. The link table is still required, because
    // the page must link back to the QR screen.
    replyHtml(response, 200, renderBindingsHtml({ ...projectBindings(listing), links: webLinks() }));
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
function admit(options: {
  request: IncomingMessage;
  response: ServerResponse;
  connection: WebPagesConnection;
  secure: boolean;
  deps: WebPagesDeps;
}): boolean {
  const { request, response, connection, secure } = options;
  if (connection.isAuthenticated?.(request, secure) === true) return true;
  if (connection.authorizeIndex(request, response, secure)) return true;
  // `authorizeIndex` normally answers 401 itself. Nothing below may assume that:
  // a guard that merely returns false would otherwise leave the socket open.
  if (response.headersSent) return false;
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
export function registerWebPages(options: {
  webServer: WebPagesServer;
  connection: WebPagesConnection;
  deps: WebPagesDeps;
  secure: boolean;
}): () => void {
  const { webServer, connection, deps, secure } = options;
  // Bind through the service objects: `register`/`authorizeIndex` are prototype
  // methods that read private state off `this`, so a detached reference throws
  // at call time. Registering eagerly also surfaces a duplicate-path collision
  // during start-up instead of on the first request.
  return webServer.register({
    kind: "prefix",
    path: WEB_PAGES_PATH,
    handler: (request, response) => {
      if (!admit({ request, response, connection, secure, deps })) return;
      const url = new URL(request.url ?? "/", "http://mobile-bridge.invalid");
      void dispatch(deps, request, response, url).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        deps.log("warn", "web page request failed: " + message);
        if (!response.headersSent) reply(response, 400, { error: message });
        else response.end();
      });
    },
  });
}
