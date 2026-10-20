/**
 * Loopback-only admin HTML pages (docs/protocol.md §14.2, docs/security.md §13.3).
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
export interface PairingPageData {
    code: string;
    expiresAt: number;
    pairingUri: string;
    wsUrl: string;
    hostName: string;
    hostId: string;
    tlsFp: string;
    lanAddresses: string[];
    currentIp: string;
    /** Admin bearer token; the page needs it for its own fetches. */
    adminToken: string;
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
    adminToken: string;
}
/** Minimal 401 page: no data, no token echo, same visual language. */
export declare function renderUnauthorizedHtml(): string;
export declare function renderPairingHtml(data: PairingPageData): string;
export declare function renderBindingsHtml(data: BindingsPageData): string;
