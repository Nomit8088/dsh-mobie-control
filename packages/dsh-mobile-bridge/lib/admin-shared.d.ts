/**
 * Glue shared by the two surfaces that serve the same device-management pages:
 *
 *   - `admin.ts`      — the loopback listener, gated by an admin bearer token;
 *   - `web-pages.ts`  — routes inside the DSH Web server, gated by the DSH
 *                       browser cookie that `ctx.connection.authorizeIndex`
 *                       already mints.
 *
 * Only the transport-level gates differ; the page projection, the destructive
 * confirmation rule and the JSON replies must not drift apart, so they live
 * here. A previous split would have meant two places to keep the "confirm must
 * name the target device" rule correct.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { BindingsPageData } from "./admin-html.ts";
/** JSON reply; `cache-control: no-store` keeps a token-bearing body out of caches. */
export declare function reply(response: ServerResponse, status: number, value: unknown): void;
export declare function replyHtml(response: ServerResponse, status: number, html: string): void;
export declare function readBody(request: IncomingMessage): Promise<unknown>;
/**
 * HTML is served when the caller asks for it explicitly (`?format=html`, which
 * is what the page-to-page links use) or when a browser navigates
 * (`Accept: text/html`). `?format=json` always wins, so every existing JSON
 * caller keeps its exact behaviour.
 */
export declare function wantsHtml(request: IncomingMessage, url: URL): boolean;
/** Normalize `bindings()` (bridge.ts adminBindings) into the page's row shape. */
export declare function projectBindings(listing: Record<string, unknown>, adminToken?: string): BindingsPageData;
/**
 * Optional server-side confirmation for destructive calls (defense in depth for
 * the page's modal). Absent `confirm` keeps the historical behaviour so the
 * bridge-probe / mobile-e2e admin clients keep working; when present it must
 * match the target's deviceId or deviceName, which stops a script that has the
 * token from revoking the wrong row by accident.
 */
export declare function assertRevokeConfirmation(listing: Record<string, unknown>, body: unknown): void;
