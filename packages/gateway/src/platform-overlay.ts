import { randomBytes } from 'node:crypto';
import { parseOverlayEnrollResponse, type OverlayNodeRequest } from '@dsh-mobile/protocol';
import { PlatformHttpError, requirePlatform } from './platform-common.ts';
import type { PlatformStore } from './platform-store.ts';
import type { OverlayCloud } from './platform-overlay-cloud.ts';

export const OVERLAY_SCHEMA = `
  CREATE TABLE platform_overlay_nodes (
    registration_id TEXT PRIMARY KEY REFERENCES platform_control_phones(registration_id), marker TEXT NOT NULL UNIQUE,
    hostname TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','enrolled','revoke_pending','revoked')),
    tailscale_device_id TEXT UNIQUE, last_key_id TEXT, last_error TEXT, expires_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE platform_overlay_outbox (
    outbox_id INTEGER PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'device.delete' CHECK(kind='device.delete'),
    registration_id TEXT NOT NULL UNIQUE REFERENCES platform_overlay_nodes(registration_id), tailscale_device_id TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL, last_error TEXT
  ) STRICT;
  CREATE INDEX platform_overlay_retry ON platform_overlay_outbox(next_attempt_at);
`;
type Status = 'pending' | 'enrolled' | 'revoke_pending' | 'revoked';
interface Row { registration_id: string; marker: string; hostname: string; status: Status; tailscale_device_id: string | null; last_key_id: string | null; expires_at: number }
export interface OverlayView { overlayStatus?: Status; overlayHostname?: string }
export function overlayView(store: Pick<PlatformStore, 'db'>, id: string): OverlayView {
  const row = store.db.prepare('SELECT status,hostname FROM platform_overlay_nodes WHERE registration_id=?').get(id);
  return row ? { overlayStatus: row.status as Status, overlayHostname: String(row.hostname) } : {};
}
export function queueOverlayRevocation(store: Pick<PlatformStore, 'db'>, id: string, now: number) {
  const changed = store.db.prepare("UPDATE platform_overlay_nodes SET status='revoke_pending',updated_at=? WHERE registration_id=? AND status IN ('pending','enrolled')").run(now, id);
  if (changed.changes) store.db.prepare(`INSERT INTO platform_overlay_outbox(registration_id,tailscale_device_id,next_attempt_at)
    SELECT registration_id,tailscale_device_id,? FROM platform_overlay_nodes WHERE registration_id=?`).run(now, id);
}
export class PlatformOverlay {
  private readonly store: PlatformStore;
  private readonly cloud?: OverlayCloud;
  private readonly deleting = new Map<string, Promise<void>>();
  private readonly enrolling = new Set<string>();
  private timer?: ReturnType<typeof setInterval>;
  constructor(store: PlatformStore, cloud?: OverlayCloud) { this.store = store; this.cloud = cloud; }
  private row(id: string) { return this.store.db.prepare('SELECT * FROM platform_overlay_nodes WHERE registration_id=?').get(id) as unknown as Row | undefined; }
  private cloudApi() { requirePlatform(this.cloud, 'overlay/unavailable'); return this.cloud; }
  async enroll(id: string, authorize: () => void) {
    this.store.transaction(authorize);
    const cloud = this.cloudApi();
    requirePlatform(!this.enrolling.has(id), 'overlay/unavailable');
    this.enrolling.add(id);
    try {
      const prior = this.row(id);
      requirePlatform(prior?.status !== 'revoke_pending', 'overlay/unavailable');
      if (prior && prior.status !== 'revoked') {
        const found = await cloud.owned(prior.hostname, prior.tailscale_device_id ?? undefined);
        const bound = this.store.transaction(now => {
          authorize();
          const current = this.row(id);
          requirePlatform(current?.marker === prior.marker && current.status === prior.status, 'overlay/unavailable');
          requirePlatform(found.length <= 1, 'overlay/mismatch');
          if (found[0]) {
            requirePlatform(found[0].hostname === prior.hostname, 'overlay/mismatch');
            this.bind(prior, found[0].id, now); return true;
          }
          requirePlatform(prior.status === 'enrolled' || prior.expires_at <= now, 'overlay/unavailable');
          return false;
        });
        if (bound) throw new PlatformHttpError('overlay/already-enrolled');
      }
      const marker = randomBytes(16).toString('hex');
      // Registration identifiers carry a reg_ type prefix and a base64url body.
      // Map its two punctuation characters to DNS-safe digits, including at label end.
      const suffix = id.slice(4, 12).toLowerCase().replaceAll('_', '0').replaceAll('-', '1');
      const hostname = `cetus-phone-${suffix}`;
      this.store.transaction(now => {
        authorize();
        const current = this.row(id);
        requirePlatform(current?.marker === prior?.marker && current?.status === prior?.status, 'overlay/unavailable');
        this.store.db.prepare(`INSERT INTO platform_overlay_nodes(registration_id,marker,hostname,status,expires_at,updated_at) VALUES(?,?,?,'pending',?,?)
          ON CONFLICT(registration_id) DO UPDATE SET marker=excluded.marker,hostname=excluded.hostname,status='pending',expires_at=excluded.expires_at,updated_at=excluded.updated_at,tailscale_device_id=NULL,last_key_id=NULL,last_error=NULL`).run(id,marker,hostname,now+330_000,now);
      });
      const key = await cloud.mint(marker);
      const response = parseOverlayEnrollResponse({ ...key, hostname });
      requirePlatform(response, 'overlay/unavailable');
      // Record only the public ID, even if the administrator disabled the phone while minting.
      this.store.transaction(now => {
        const changed = this.store.db.prepare('UPDATE platform_overlay_nodes SET last_key_id=?,expires_at=max(expires_at,?),updated_at=? WHERE registration_id=? AND marker=?').run(key.keyId,key.expiresAt,now,id,marker);
        requirePlatform(changed.changes === 1,'overlay/unavailable');
        this.store.audit(now,'overlay.mint','platform',id,key.keyId);
      });
      this.store.transaction(() => { authorize(); requirePlatform(this.row(id)?.status === 'pending','overlay/unavailable'); });
      return response;
    } finally { this.enrolling.delete(id); }
  }
  private bind(row: Row, nodeId: string, now: number) {
    const other = this.store.db.prepare('SELECT registration_id FROM platform_overlay_nodes WHERE tailscale_device_id=? AND registration_id<>?').get(nodeId,row.registration_id);
    requirePlatform(!other && (!row.tailscale_device_id || row.tailscale_device_id === nodeId), 'overlay/mismatch');
    if (row.status === 'enrolled') return;
    this.store.db.prepare("UPDATE platform_overlay_nodes SET status='enrolled',tailscale_device_id=?,updated_at=? WHERE registration_id=?").run(nodeId,now,row.registration_id);
    this.store.audit(now,'overlay.enrolled','platform',row.registration_id,nodeId);
  }
  async report(input: OverlayNodeRequest, authorize: () => void) {
    const row = this.store.transaction(() => { authorize(); return this.row(input.registrationId); });
    requirePlatform(row,'resource/not-found');
    requirePlatform((row.status === 'pending' || row.status === 'enrolled') && input.hostname === row.hostname,'overlay/mismatch');
    const devices = await this.cloudApi().owned(row.hostname,input.tailscaleDeviceId);
    requirePlatform(devices.length === 1 && devices[0]!.hostname === row.hostname,'overlay/mismatch');
    this.store.transaction(now => {
      authorize(); const current = this.row(input.registrationId);
      requirePlatform(current?.marker === row.marker && (current.status === 'pending' || current.status === 'enrolled'),'overlay/mismatch');
      this.bind(current,devices[0]!.id,now);
    });
    return { status: 'enrolled' } as const;
  }
  private async revoke(id: string) {
    const row = this.row(id);
    if (row?.status !== 'revoke_pending') return;
    try {
      const cloud = this.cloudApi();
      if (row.last_key_id) await cloud.revokeKey(row.last_key_id);
      const devices = await cloud.owned(row.hostname,row.tailscale_device_id ?? undefined);
      requirePlatform(devices.length <= 1,'overlay/mismatch');
      for (const device of devices) await cloud.remove(device.id);
      this.store.transaction(now => {
        requirePlatform(row.tailscale_device_id || devices.length || row.expires_at <= now,'overlay/unavailable');
        const updated = this.store.db.prepare("UPDATE platform_overlay_nodes SET status='revoked',last_error=NULL,updated_at=? WHERE registration_id=? AND marker=? AND status='revoke_pending'").run(now,id,row.marker);
        if (updated.changes) {
          this.store.db.prepare('DELETE FROM platform_overlay_outbox WHERE registration_id=?').run(id);
          this.store.audit(now,'overlay.revoked','platform',id);
        }
      });
    } catch (error) {
      const code = error instanceof PlatformHttpError ? error.code : 'overlay/unavailable';
      this.store.transaction(now => {
        if (this.row(id)?.marker !== row.marker) return;
        this.store.db.prepare('UPDATE platform_overlay_nodes SET last_error=?,updated_at=? WHERE registration_id=?').run(code,now,id);
        this.store.db.prepare('UPDATE platform_overlay_outbox SET attempts=attempts+1,next_attempt_at=?,last_error=? WHERE registration_id=?').run(now+15_000,code,id);
      });
    }
  }
  drain(id?: string): Promise<void> {
    if (!id && !this.store.db.prepare('SELECT 1 FROM platform_overlay_outbox WHERE next_attempt_at<=? LIMIT 1').get(this.store.trustedNow())) return Promise.resolve();
    const ids = this.store.transaction(now => id ? [id] : this.store.db.prepare('SELECT registration_id FROM platform_overlay_outbox WHERE next_attempt_at<=? ORDER BY next_attempt_at LIMIT 8').all(now).map(r => String(r.registration_id)));
    return Promise.all(ids.map(key => {
      let running = this.deleting.get(key);
      if (!running) { running = this.revoke(key).finally(() => this.deleting.delete(key)); this.deleting.set(key,running); }
      return running;
    })).then(() => undefined);
  }
  start() {
    const tick = () => { void this.drain().catch(() => {}); };
    tick(); this.timer = setInterval(tick,15_000); this.timer.unref();
  }
  async close() { clearInterval(this.timer); await Promise.allSettled(this.deleting.values()); }
}
