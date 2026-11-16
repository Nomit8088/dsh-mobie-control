/**
 * Loopback-only admin HTML pages (docs/shared/protocol.md §14.2, docs/archive/design/security-v1-draft.md §13.3).
 *
 * Three pages share one design system:
 *   - renderPairingHtml      : one-time pairing QR (the P1/P2 acceptance surface)
 *   - renderBindingsHtml     : paired-device list, unbind / device revoke, confirmation
 *   - renderUnauthorizedHtml : 401 page for a missing or wrong admin token
 *
 * ADMIN_CSS owns the Neumorphism tokens and the shared primitives (.card, .btn,
 * .btn-danger, .badge, .toast, .modal-*) so both pages stay pixel-consistent and
 * a palette change is a one-place edit. Each page adds only its own layout rules.
 *
 * Security notes:
 *   - Every admin route is token guarded; the token travels in the page URL
 *     (`?token=`) because a browser address bar cannot send an Authorization
 *     header. The pages never write the token into the DOM as text.
 *   - All server-side interpolations that can contain device-controlled strings
 *     go through escapeHtml(); the JSON bootstrap uses safeJson().
 */
/**
 * Where one rendered page's links and fetches point.
 *
 * The same markup is served from two places: the loopback admin listener
 * (`/admin/*`, gated by a bearer token carried in the URL) and the DSH Web
 * server (`/mobile-bridge/*`, gated by the browser cookie that
 * `ctx.connection.authorizeIndex` already minted). Only the hrefs and the
 * credential differ, so they are injected instead of being branched inside
 * every template.
 */
export interface AdminPageLinks {
    /** HTML page that shows the pairing QR. */
    pairPage: string;
    /** HTML page that lists paired devices. */
    bindingsPage: string;
    /** Endpoint issuing a fresh pairing code (JSON). */
    pairNewJson: string;
    /** Endpoint listing bindings (JSON). */
    bindingsJson: string;
    /** Endpoint accepting a revoke POST (JSON). */
    revoke: string;
    /**
     * Bearer token the page's own fetches send. Absent when the surface
     * authenticates with a cookie, in which case no credential is rendered into
     * the document at all.
     */
    adminToken?: string;
}
/** The historical loopback URLs, token appended exactly as before. */
export declare function loopbackLinks(token: string): AdminPageLinks;
export interface PairingPageData {
    code: string;
    expiresAt: number;
    pairingUri: string;
    wsUrl: string;
    hostName: string;
    hostId: string;
    tlsFp: string;
    tailnetAddresses: string[];
    currentIp: string;
    /** Admin bearer token; the page needs it for its own fetches. */
    adminToken?: string;
    /** Defaults to {@link loopbackLinks}(adminToken) when omitted. */
    links?: AdminPageLinks;
}
/** One row of `GET /admin/bindings` (bridge.ts adminBindings()). */
export interface BindingItem {
    bindingId: string;
    deviceId: string;
    deviceName: string | null;
    platform: string | null;
    role: string;
    authEpoch: number;
    createdAt: number;
    certificateExpiresAt: number;
    revokedAt: number | null;
}
export interface BindingsPageData {
    hostId: string;
    items: BindingItem[];
    adminToken?: string;
    /** Defaults to {@link loopbackLinks}(adminToken) when omitted. */
    links?: AdminPageLinks;
}
/** Local confirmation page. Pairing stays closed until this form succeeds. */
export declare function renderAccountSetupHtml(data: {
    hostId: string;
    action: string;
    message: string;
}): string;
/** Minimal 401 page: no data, no token echo, same visual language. */
export declare function renderUnauthorizedHtml(): string;
export declare function renderPairingHtml(data: PairingPageData): string;
export declare function renderBindingsHtml(data: BindingsPageData): string;
