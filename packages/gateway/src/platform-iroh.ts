import type { DatabaseSync } from 'node:sqlite';
import {
  deriveDefaultIrohRelayUrl,
  isIrohDirectAddr,
  isIrohEndpointId,
  isIrohRelayUrl,
  type IrohEndpointDescriptor,
} from '@dsh-mobile/protocol';
import { requirePlatform } from './platform-common.ts';

export type IrohOwnerKind = 'phone' | 'host' | 'bot' | 'daemon';

export const IROH_SCHEMA = `
  CREATE TABLE IF NOT EXISTS platform_iroh_endpoints (
    endpoint_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('phone', 'host', 'bot', 'daemon')),
    owner_id TEXT NOT NULL,
    account_id TEXT,
    relay_url TEXT,
    direct_addrs TEXT,
    updated_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS idx_platform_iroh_owner ON platform_iroh_endpoints(kind, owner_id);
`;

export interface IrohEndpointRow {
  endpoint_id: string;
  kind: IrohOwnerKind;
  owner_id: string;
  account_id: string | null;
  relay_url: string | null;
  direct_addrs: string | null;
  updated_at: number;
}

export class PlatformIrohRegistry {
  private readonly db: DatabaseSync;
  private readonly defaultRelayUrl: string;

  constructor(db: DatabaseSync, platformOrigin: string, customRelayUrl?: string) {
    this.db = db;
    this.defaultRelayUrl = customRelayUrl && isIrohRelayUrl(customRelayUrl)
      ? customRelayUrl
      : deriveDefaultIrohRelayUrl(platformOrigin);
    this.db.exec(IROH_SCHEMA);
  }

  get relayUrl(): string {
    return this.defaultRelayUrl;
  }

  register(input: {
    endpointId: string;
    kind: IrohOwnerKind;
    ownerId: string;
    accountId?: string | null;
    relayUrl?: string | null;
    directAddrs?: readonly string[] | null;
    now: number;
  }): IrohEndpointDescriptor {
    requirePlatform(isIrohEndpointId(input.endpointId), 'request/invalid');
    const relayUrl = input.relayUrl ?? this.defaultRelayUrl;
    requirePlatform(isIrohRelayUrl(relayUrl), 'request/invalid');
    let directAddrs: string[] | undefined;
    if (input.directAddrs && input.directAddrs.length > 0) {
      requirePlatform(input.directAddrs.length <= 16 && input.directAddrs.every(isIrohDirectAddr), 'request/invalid');
      directAddrs = [...input.directAddrs];
    }

    // One active iroh EndpointId per (kind, ownerId); replacing rotates cleanly.
    this.db.prepare('DELETE FROM platform_iroh_endpoints WHERE kind=? AND owner_id=? AND endpoint_id<>?')
      .run(input.kind, input.ownerId, input.endpointId);
    this.db.prepare(`
      INSERT INTO platform_iroh_endpoints(endpoint_id, kind, owner_id, account_id, relay_url, direct_addrs, updated_at)
      VALUES(?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(endpoint_id) DO UPDATE SET
        kind=excluded.kind,
        owner_id=excluded.owner_id,
        account_id=excluded.account_id,
        relay_url=excluded.relay_url,
        direct_addrs=excluded.direct_addrs,
        updated_at=excluded.updated_at
    `).run(
      input.endpointId,
      input.kind,
      input.ownerId,
      input.accountId ?? null,
      relayUrl,
      directAddrs ? JSON.stringify(directAddrs) : null,
      input.now,
    );

    return {
      endpointId: input.endpointId,
      relayUrl,
      ...(directAddrs && { directAddrs }),
    };
  }

  getDescriptor(kind: IrohOwnerKind, ownerId: string): IrohEndpointDescriptor | null {
    const row = this.db.prepare(
      'SELECT endpoint_id, relay_url, direct_addrs FROM platform_iroh_endpoints WHERE kind=? AND owner_id=? ORDER BY updated_at DESC LIMIT 1'
    ).get(kind, ownerId) as { endpoint_id: string; relay_url: string | null; direct_addrs: string | null } | undefined;
    if (!row) return null;
    let directAddrs: string[] | undefined;
    if (row.direct_addrs) {
      try {
        const parsed = JSON.parse(row.direct_addrs);
        if (Array.isArray(parsed) && parsed.every(isIrohDirectAddr)) directAddrs = parsed;
      } catch { /* ignore malformed cached hints */ }
    }
    return {
      endpointId: row.endpoint_id,
      relayUrl: row.relay_url ?? this.defaultRelayUrl,
      ...(directAddrs && directAddrs.length > 0 && { directAddrs }),
    };
  }

  lookupByEndpointId(endpointId: string): IrohEndpointRow | null {
    if (!isIrohEndpointId(endpointId)) return null;
    const row = this.db.prepare('SELECT * FROM platform_iroh_endpoints WHERE endpoint_id=?').get(endpointId) as IrohEndpointRow | undefined;
    return row ?? null;
  }

  revokeOwner(kind: IrohOwnerKind, ownerId: string): void {
    this.db.prepare('DELETE FROM platform_iroh_endpoints WHERE kind=? AND owner_id=?').run(kind, ownerId);
  }
}
