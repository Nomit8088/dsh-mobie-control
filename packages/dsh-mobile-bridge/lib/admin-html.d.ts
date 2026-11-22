/**
 * Device management and authorization pages (docs/bridge/development.md).
 * Escape device-controlled data in markup and in the script bootstrap.
 */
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
}
/** Minimal 401 page: no data, no token echo, same visual language. */
export declare function renderUnauthorizedHtml(): string;
export declare function renderBindingsHtml(data: BindingsPageData, revokePath: string): string;
