import { type OverlayNodeRequest } from '@dsh-mobile/protocol';
import type { PlatformStore } from './platform-store.ts';
import type { OverlayCloud } from './platform-overlay-cloud.ts';
export declare const OVERLAY_SCHEMA = "\n  CREATE TABLE platform_overlay_nodes (\n    registration_id TEXT PRIMARY KEY REFERENCES platform_control_phones(registration_id), marker TEXT NOT NULL UNIQUE,\n    hostname TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','enrolled','revoke_pending','revoked')),\n    tailscale_device_id TEXT UNIQUE, last_key_id TEXT, last_error TEXT, expires_at INTEGER NOT NULL, updated_at INTEGER NOT NULL\n  ) STRICT;\n  CREATE TABLE platform_overlay_outbox (\n    outbox_id INTEGER PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'device.delete' CHECK(kind='device.delete'),\n    registration_id TEXT NOT NULL UNIQUE REFERENCES platform_overlay_nodes(registration_id), tailscale_device_id TEXT,\n    attempts INTEGER NOT NULL DEFAULT 0,\n    next_attempt_at INTEGER NOT NULL, last_error TEXT\n  ) STRICT;\n  CREATE INDEX platform_overlay_retry ON platform_overlay_outbox(next_attempt_at);\n";
type Status = 'pending' | 'enrolled' | 'revoke_pending' | 'revoked';
export interface OverlayView {
    overlayStatus?: Status;
    overlayHostname?: string;
}
export declare function overlayView(store: Pick<PlatformStore, 'db'>, id: string): OverlayView;
export declare function queueOverlayRevocation(store: Pick<PlatformStore, 'db'>, id: string, now: number): void;
export declare class PlatformOverlay {
    private readonly store;
    private readonly cloud?;
    private readonly deleting;
    private readonly enrolling;
    private timer?;
    constructor(store: PlatformStore, cloud?: OverlayCloud);
    private row;
    private cloudApi;
    enroll(id: string, authorize: () => void): Promise<import("@dsh-mobile/protocol").OverlayEnrollResponse>;
    private bind;
    report(input: OverlayNodeRequest, authorize: () => void): Promise<{
        readonly status: "enrolled";
    }>;
    private revoke;
    drain(id?: string): Promise<void>;
    start(): void;
    close(): Promise<void>;
}
export {};
