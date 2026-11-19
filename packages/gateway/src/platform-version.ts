import { isPlatformBase64url, type PhoneRegistration, type PlatformAppVersionReport, type PlatformInstance } from '@dsh-mobile/protocol';
import { requirePlatform } from './platform-common.ts';
import type { PlatformControl } from './platform-control.ts';
import type { PlatformStore } from './platform-store.ts';
import { GATEWAY_VERSION } from './types.ts';

const PRODUCTS = ['app', 'bridge', 'gateway', 'dsh'] as const;
const APP_OFFLINE_MS = 86_400_000;
const MAX_PAGE_SIZE = 100;

export type PlatformVersionProduct = typeof PRODUCTS[number];
export interface PlatformVersionInventoryQuery {
  product?: PlatformVersionProduct;
  hostId?: string;
  accountId?: string;
  registrationId?: string;
  deviceId?: string;
  limit?: number;
  cursor?: string;
}
export interface PlatformVersionInventoryItem {
  product: PlatformVersionProduct;
  hostId: string | null;
  accountId: string | null;
  registrationId: string | null;
  deviceId: string | null;
  version: string | null;
  versionCode: number | null;
  lastReportedAt: number | null;
  lastSeenAt: number | null;
  hostContact: 'online' | 'offline' | 'unobserved' | null;
  status: 'reported' | 'offline' | 'never';
}

interface AppReportIdentity {
  accountId: string;
  deviceId: string;
  keyFingerprint: string;
}
type InventoryRow = Omit<PlatformVersionInventoryItem, 'status' | 'hostContact'> & { sortKey: string };

const INVENTORY = `
  WITH products(product) AS (VALUES ('bridge'), ('dsh')),
  inventory(sortKey, product, hostId, accountId, registrationId, deviceId, version, versionCode, lastReportedAt, lastSeenAt) AS (
    SELECT product || ':' || h.host_id, product, h.host_id, NULL, NULL, NULL,
      CASE product WHEN 'bridge' THEN report.bridge_version ELSE report.dsh_version END,
      NULL, report.last_reported_at, report.last_seen_at
    FROM platform_control_hosts h CROSS JOIN products
      LEFT JOIN platform_host_versions report ON report.host_id = h.host_id
    UNION ALL
    SELECT 'app:' || p.registration_id, 'app', NULL, p.account_id, p.registration_id, p.device_id,
      report.version_name, report.version_code, report.last_reported_at, report.last_reported_at
    FROM platform_control_phones p
      LEFT JOIN platform_app_versions report ON report.registration_id = p.registration_id
    UNION ALL
    SELECT 'app:unregistered:' || id, 'app', NULL, account_id, NULL, device_id,
      version_name, version_code, last_reported_at, last_reported_at
    FROM platform_app_versions WHERE registration_id IS NULL
    UNION ALL
    SELECT 'gateway', 'gateway', NULL, NULL, NULL, NULL, ?, NULL, ?, ?
  )
  SELECT * FROM inventory
  WHERE sortKey > ?
    AND (? IS NULL OR product = ?)
    AND (? IS NULL OR hostId = ? OR EXISTS (
      SELECT 1 FROM platform_control_grants g WHERE g.host_id = ? AND g.registration_id = inventory.registrationId))
    AND (? IS NULL OR accountId = ?)
    AND (? IS NULL OR registrationId = ?)
    AND (? IS NULL OR deviceId = ?)
  ORDER BY sortKey LIMIT ?`;

function matchesId(value: string | undefined, prefix: string): boolean {
  return value === undefined || (value.startsWith(prefix) && isPlatformBase64url(value.slice(prefix.length), 16));
}

function cursorKey(cursor: string | undefined): string {
  if (cursor === undefined) return '';
  requirePlatform(typeof cursor === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(cursor));
  const key = Buffer.from(cursor, 'base64url').toString('utf8');
  requirePlatform(Buffer.from(key).toString('base64url') === cursor
    && /^(?:gateway|(?:bridge|dsh):h_[a-f0-9]{32}|app:reg_[\w-]{22}|app:unregistered:[1-9][0-9]*)$/.test(key));
  return key;
}

/** Bridge hooks run inside proven registration/control transactions. App writes use the verified principal. */
export class PlatformVersionInventory {
  private readonly store: PlatformStore;
  private readonly gatewayStartedAt: number;
  private readonly presence: Pick<PlatformControl, 'hostContact'>;

  constructor(store: PlatformStore, presence: Pick<PlatformControl, 'hostContact'>) {
    this.store = store;
    this.presence = presence;
    this.gatewayStartedAt = store.trustedNow();
  }

  recordHostRegistration(host: PlatformInstance, now: number): void {
    this.store.db.prepare(`INSERT INTO platform_host_versions VALUES (?,?,?,?,?)
      ON CONFLICT(host_id) DO UPDATE SET bridge_version=excluded.bridge_version, dsh_version=excluded.dsh_version,
        last_reported_at=excluded.last_reported_at, last_seen_at=excluded.last_seen_at`)
      .run(host.hostId, host.bridgeVersion === 'unknown' ? null : host.bridgeVersion,
        host.dshVersion === 'unknown' ? null : host.dshVersion, now, now);
  }

  recordHostContact(hostId: string, now: number): void {
    this.store.db.prepare(`INSERT INTO platform_host_versions (host_id,last_seen_at) VALUES (?,?)
      ON CONFLICT(host_id) DO UPDATE SET last_seen_at=excluded.last_seen_at`).run(hostId, now);
  }

  bindPhoneRegistration(phone: PhoneRegistration): void {
    this.store.db.prepare(`UPDATE platform_app_versions SET registration_id=?
      WHERE registration_id IS NULL AND account_id=? AND device_id=? AND key_fingerprint=?
        AND NOT EXISTS (SELECT 1 FROM platform_app_versions WHERE registration_id=?)`)
      .run(phone.registrationId, phone.accountId, phone.deviceId, phone.deviceKeyFingerprint, phone.registrationId);
  }

  recordApp(identity: AppReportIdentity, report: PlatformAppVersionReport, now: number): number {
    const { accountId, deviceId, keyFingerprint } = identity;
    const phone = this.store.db.prepare(`SELECT registration_id FROM platform_control_phones
      WHERE account_id=? AND device_id=? AND status <> 'revoked'
        AND json_extract(entity,'$.deviceKeyFingerprint')=?`).get(accountId, deviceId, keyFingerprint);
    if (phone) {
      this.store.db.prepare(`INSERT INTO platform_app_versions
        (account_id,device_id,key_fingerprint,registration_id,version_name,version_code,last_reported_at)
        VALUES (?,?,?,?,?,?,?) ON CONFLICT(registration_id) DO UPDATE SET
          version_name=excluded.version_name, version_code=excluded.version_code, last_reported_at=excluded.last_reported_at`)
        .run(accountId, deviceId, keyFingerprint, String(phone.registration_id), report.versionName, report.versionCode, now);
      this.store.db.prepare(`DELETE FROM platform_app_versions
        WHERE registration_id IS NULL AND account_id=? AND device_id=? AND key_fingerprint=?`).run(accountId, deviceId, keyFingerprint);
    } else {
      this.store.db.prepare(`INSERT INTO platform_app_versions
        (account_id,device_id,key_fingerprint,version_name,version_code,last_reported_at) VALUES (?,?,?,?,?,?)
        ON CONFLICT(account_id,device_id,key_fingerprint) WHERE registration_id IS NULL DO UPDATE SET
          version_name=excluded.version_name, version_code=excluded.version_code, last_reported_at=excluded.last_reported_at`)
        .run(accountId, deviceId, keyFingerprint, report.versionName, report.versionCode, now);
    }
    return now;
  }

  list(query: PlatformVersionInventoryQuery = {}): { items: PlatformVersionInventoryItem[]; nextCursor: string | null } {
    const { product = null, hostId = null, accountId = null, registrationId = null, deviceId = null, limit = 50 } = query;
    requirePlatform((product === null || PRODUCTS.includes(product)) && Number.isInteger(limit) && limit > 0 && limit <= MAX_PAGE_SIZE
      && (hostId === null || /^h_[a-f0-9]{32}$/.test(hostId)) && (deviceId === null || /^d_[a-f0-9]{32}$/.test(deviceId))
      && matchesId(query.accountId, 'acc_') && matchesId(query.registrationId, 'reg_'));
    const after = cursorKey(query.cursor);
    const now = this.store.trustedNow();
    const rows = this.store.db.prepare(INVENTORY).all(GATEWAY_VERSION, this.gatewayStartedAt, this.gatewayStartedAt, after,
      product, product, hostId, hostId, hostId, accountId, accountId, registrationId, registrationId, deviceId, deviceId, limit + 1) as InventoryRow[];
    const page = rows.slice(0, limit);
    const items = page.map(({ sortKey: _, ...row }): PlatformVersionInventoryItem => {
      const status = row.lastReportedAt === null ? 'never'
        : row.product === 'app' && now - row.lastReportedAt >= APP_OFFLINE_MS ? 'offline' : 'reported';
      const hostContact = row.hostId === null ? null : this.presence.hostContact(row.hostId, now).contact;
      return { ...row, hostContact, status };
    });
    const nextCursor = rows.length > limit ? Buffer.from(page[limit - 1]!.sortKey).toString('base64url') : null;
    return { items, nextCursor };
  }
}
