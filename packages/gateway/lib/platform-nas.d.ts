import { type BusinessLease, type NasListResponse, type NasReport } from '@dsh-mobile/protocol';
import type { PlatformControl } from './platform-control.ts';
import type { PlatformStore } from './platform-store.ts';
export declare const NAS_SCHEMA = "\n  CREATE TABLE IF NOT EXISTS platform_nas_resources (\n    resource_id TEXT PRIMARY KEY,\n    display_name TEXT NOT NULL\n  ) STRICT;\n  CREATE TABLE IF NOT EXISTS platform_nas_paths (\n    resource_id TEXT NOT NULL REFERENCES platform_nas_resources(resource_id),\n    host_id TEXT NOT NULL REFERENCES platform_control_hosts(host_id),\n    readable INTEGER CHECK (readable IN (0, 1)),\n    reported_at INTEGER,\n    PRIMARY KEY (resource_id, host_id)\n  ) STRICT;\n  CREATE TABLE IF NOT EXISTS platform_nas_grants (\n    resource_id TEXT NOT NULL REFERENCES platform_nas_resources(resource_id),\n    account_id TEXT NOT NULL REFERENCES platform_users(account_id),\n    PRIMARY KEY (resource_id, account_id)\n  ) STRICT;\n  CREATE INDEX IF NOT EXISTS platform_nas_paths_host ON platform_nas_paths(host_id, resource_id);\n  CREATE INDEX IF NOT EXISTS platform_nas_grants_account ON platform_nas_grants(account_id, resource_id);\n";
export declare const reportLifetimeMs = 90000;
export type ConsoleNas = {
    resourceId: string;
    displayName: string;
    revision: number;
    paths: {
        hostId: string;
        state: 'waiting' | 'ready' | 'unavailable' | 'stale';
        reportedAt: number | null;
    }[];
    accounts: string[];
};
export declare class PlatformNas {
    private readonly store;
    private readonly control;
    constructor(store: PlatformStore, control: PlatformControl);
    private admin;
    create(actor: string, resourceId: string, displayName: string): void;
    private checkRevision;
    setPath(actor: string, resourceId: string, hostId: string, enabled: boolean, expectedRevision: number): void;
    setGrant(actor: string, resourceId: string, accountId: string, granted: boolean, expectedRevision: number): void;
    report(hostId: string, report: NasReport, now: number): {
        reported: true;
    };
    authorize(hostId: string, lease: BusinessLease, resourceId: string | null, now: number): NasListResponse;
    console(actor: string, now: number): ConsoleNas[];
}
export declare const newNasId: () => string;
