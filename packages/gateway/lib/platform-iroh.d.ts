import type { DatabaseSync } from 'node:sqlite';
import { type IrohEndpointDescriptor } from '@dsh-mobile/protocol';
export type IrohOwnerKind = 'phone' | 'host' | 'bot' | 'daemon';
export declare const IROH_SCHEMA = "\n  CREATE TABLE IF NOT EXISTS platform_iroh_endpoints (\n    endpoint_id TEXT PRIMARY KEY,\n    kind TEXT NOT NULL CHECK(kind IN ('phone', 'host', 'bot', 'daemon')),\n    owner_id TEXT NOT NULL,\n    account_id TEXT,\n    relay_url TEXT,\n    direct_addrs TEXT,\n    updated_at INTEGER NOT NULL\n  ) STRICT;\n  CREATE INDEX IF NOT EXISTS idx_platform_iroh_owner ON platform_iroh_endpoints(kind, owner_id);\n";
export interface IrohEndpointRow {
    endpoint_id: string;
    kind: IrohOwnerKind;
    owner_id: string;
    account_id: string | null;
    relay_url: string | null;
    direct_addrs: string | null;
    updated_at: number;
}
export declare class PlatformIrohRegistry {
    private readonly db;
    private readonly defaultRelayUrl;
    constructor(db: DatabaseSync, platformOrigin: string, customRelayUrl?: string);
    get relayUrl(): string;
    register(input: {
        endpointId: string;
        kind: IrohOwnerKind;
        ownerId: string;
        accountId?: string | null;
        relayUrl?: string | null;
        directAddrs?: readonly string[] | null;
        now: number;
    }): IrohEndpointDescriptor;
    getDescriptor(kind: IrohOwnerKind, ownerId: string): IrohEndpointDescriptor | null;
    lookupByEndpointId(endpointId: string): IrohEndpointRow | null;
    revokeOwner(kind: IrohOwnerKind, ownerId: string): void;
}
