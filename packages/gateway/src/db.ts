import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { b64urlEncode } from "@dsh-mobile/protocol";
import type {
  HostRecord,
  DeviceRecord,
  BindingRecord,
  DeviceSessionRecord,
  JoinCodeRecord,
  AuditRecord,
  UpdateReleaseRecord,
} from "./types.ts";

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export class GatewayDb {
  readonly db: DatabaseSync;
  private isOpen = true;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      const dir = join(dbPath, "..");
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
      }
    }
    this.db = new DatabaseSync(dbPath);
    this.init();
  }

  private init(): void {
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA busy_timeout = 5000;");

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS gateway_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS hosts (
        host_id        TEXT PRIMARY KEY,
        name           TEXT NOT NULL,
        platform       TEXT NOT NULL,
        host_pubkey    TEXT NOT NULL,
        dsh_version    TEXT,
        bridge_version TEXT,
        created_at     INTEGER NOT NULL,
        last_seen_at   INTEGER,
        revoked_at     INTEGER
      );

      CREATE TABLE IF NOT EXISTS devices (
        device_id     TEXT PRIMARY KEY,
        name          TEXT,
        platform      TEXT,
        device_pubkey TEXT NOT NULL,
        created_at    INTEGER NOT NULL,
        revoked_at    INTEGER
      );

      CREATE TABLE IF NOT EXISTS bindings (
        binding_id TEXT PRIMARY KEY,
        host_id    TEXT NOT NULL REFERENCES hosts(host_id),
        device_id  TEXT NOT NULL REFERENCES devices(device_id),
        role       TEXT NOT NULL DEFAULT 'operator',
        auth_epoch INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        revoked_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS bindings_by_device ON bindings(device_id, revoked_at);
      CREATE INDEX IF NOT EXISTS bindings_by_host   ON bindings(host_id, revoked_at);

      CREATE TABLE IF NOT EXISTS device_sessions (
        token_hash TEXT PRIMARY KEY,
        device_id  TEXT NOT NULL REFERENCES devices(device_id),
        issued_at  INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS join_codes (
        code_hash  TEXT PRIMARY KEY,
        purpose    TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        claimed_at INTEGER,
        claimed_by TEXT
      );

      CREATE TABLE IF NOT EXISTS audit (
        id      INTEGER PRIMARY KEY AUTOINCREMENT,
        at      INTEGER NOT NULL,
        kind    TEXT NOT NULL,
        actor   TEXT,
        subject TEXT,
        detail  TEXT
      );
      CREATE INDEX IF NOT EXISTS audit_by_at ON audit(at);
      CREATE INDEX IF NOT EXISTS audit_by_kind ON audit(kind, at);

      CREATE TABLE IF NOT EXISTS update_releases (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        version_code    INTEGER NOT NULL,
        version_name    TEXT NOT NULL,
        artifact        TEXT NOT NULL,
        sha256          TEXT NOT NULL,
        size_bytes      INTEGER NOT NULL,
        manifest_sha256 TEXT NOT NULL,
        manifest_text   TEXT NOT NULL,
        file_url        TEXT NOT NULL,
        expires_at      INTEGER NOT NULL,
        activated_at    INTEGER NOT NULL,
        deactivated_at  INTEGER,
        actor           TEXT
      );
      CREATE INDEX IF NOT EXISTS update_releases_by_activated ON update_releases(activated_at DESC);
    `);
  }

  getGatewayId(): string {
    const row = this.db.prepare("SELECT value FROM gateway_meta WHERE key = 'gateway_id'").get() as { value: string } | undefined;
    if (row) return row.value;

    const id = "gw_" + randomBytes(8).toString("hex");
    this.db.prepare("INSERT INTO gateway_meta (key, value) VALUES ('gateway_id', ?)").run(id);
    return id;
  }

  recordAudit(kind: string, actor: string | null = null, subject: string | null = null, detail: string | null = null): void {
    this.db.prepare(
      "INSERT INTO audit (at, kind, actor, subject, detail) VALUES (?, ?, ?, ?, ?)"
    ).run(Date.now(), kind, actor, subject, detail);
  }

  listAudit(input: { since?: number; kind?: string; limit?: number } = {}): AuditRecord[] {
    const since = input.since ?? 0;
    const limit = Math.min(Math.max(input.limit ?? 100, 1), 500);
    if (input.kind) {
      return this.db.prepare(
        "SELECT id, at, kind, actor, subject, detail FROM audit WHERE at >= ? AND kind = ? ORDER BY at DESC LIMIT ?"
      ).all(since, input.kind, limit) as unknown as AuditRecord[];
    }
    return this.db.prepare(
      "SELECT id, at, kind, actor, subject, detail FROM audit WHERE at >= ? ORDER BY at DESC LIMIT ?"
    ).all(since, limit) as unknown as AuditRecord[];
  }

  pruneAudit(olderThanMs: number): number {
    const cutoff = Date.now() - olderThanMs;
    const res = this.db.prepare("DELETE FROM audit WHERE at < ?").run(cutoff);
    return Number(res.changes ?? 0);
  }

  // --- Hosts ---

  registerHost(host: {
    hostId: string;
    name: string;
    platform: string;
    hostPubKey: string;
    dshVersion?: string | null;
    bridgeVersion?: string | null;
  }): HostRecord {
    const existing = this.getHost(host.hostId);
    const now = Date.now();
    if (existing) {
      if (existing.host_pubkey !== host.hostPubKey) {
        throw new Error("host-key-mismatch");
      }
      this.db.prepare(`
        UPDATE hosts
        SET name = ?, platform = ?, dsh_version = ?, bridge_version = ?, last_seen_at = ?
        WHERE host_id = ?
      `).run(
        host.name,
        host.platform,
        host.dshVersion ?? null,
        host.bridgeVersion ?? null,
        now,
        host.hostId
      );
    } else {
      this.db.prepare(`
        INSERT INTO hosts (host_id, name, platform, host_pubkey, dsh_version, bridge_version, created_at, last_seen_at, revoked_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)
      `).run(
        host.hostId,
        host.name,
        host.platform,
        host.hostPubKey,
        host.dshVersion ?? null,
        host.bridgeVersion ?? null,
        now,
        now
      );
      this.recordAudit("host-registered", host.hostId, host.name, `Platform: ${host.platform}`);
    }
    return this.getHost(host.hostId)!;
  }

  getHost(hostId: string): HostRecord | null {
    const row = this.db.prepare("SELECT * FROM hosts WHERE host_id = ?").get(hostId) as HostRecord | undefined;
    return row ?? null;
  }

  updateHostLastSeen(hostId: string, at = Date.now()): void {
    if (!this.isOpen) return;
    try {
      this.db.prepare("UPDATE hosts SET last_seen_at = ? WHERE host_id = ?").run(at, hostId);
    } catch {
      // ignore if closing
    }
  }

  revokeHost(hostId: string, at = Date.now()): boolean {
    const res = this.db.prepare("UPDATE hosts SET revoked_at = ? WHERE host_id = ? AND revoked_at IS NULL").run(at, hostId);
    if (res.changes > 0) {
      this.recordAudit("host-revoked", null, hostId, null);
      return true;
    }
    return false;
  }

  // --- Devices ---

  registerDevice(device: {
    deviceId: string;
    name?: string | null;
    platform?: string | null;
    devicePubKey: string;
  }): DeviceRecord {
    const existing = this.getDevice(device.deviceId);
    const now = Date.now();
    if (existing) {
      this.db.prepare(`
        UPDATE devices
        SET name = COALESCE(?, name), platform = COALESCE(?, platform), device_pubkey = ?
        WHERE device_id = ?
      `).run(device.name ?? null, device.platform ?? null, device.devicePubKey, device.deviceId);
    } else {
      this.db.prepare(`
        INSERT INTO devices (device_id, name, platform, device_pubkey, created_at, revoked_at)
        VALUES (?, ?, ?, ?, ?, NULL)
      `).run(device.deviceId, device.name ?? null, device.platform ?? null, device.devicePubKey, now);
      this.recordAudit("device-registered", device.deviceId, device.name ?? null, null);
    }
    return this.getDevice(device.deviceId)!;
  }

  getDevice(deviceId: string): DeviceRecord | null {
    const row = this.db.prepare("SELECT * FROM devices WHERE device_id = ?").get(deviceId) as DeviceRecord | undefined;
    return row ?? null;
  }

  revokeDevice(deviceId: string, at = Date.now()): boolean {
    const res = this.db.prepare("UPDATE devices SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL").run(at, deviceId);
    if (res.changes > 0) {
      // Invalidate bindings and sessions
      this.db.prepare("UPDATE bindings SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL").run(at, deviceId);
      this.db.prepare("UPDATE device_sessions SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL").run(at, deviceId);
      this.recordAudit("device-revoked", null, deviceId, null);
      return true;
    }
    return false;
  }

  // --- Bindings ---

  upsertBinding(binding: {
    bindingId: string;
    hostId: string;
    deviceId: string;
    role?: string;
    authEpoch?: number;
    revokedAt?: number | null;
  }): BindingRecord {
    const existing = this.getBinding(binding.bindingId);
    const now = Date.now();
    if (existing) {
      this.db.prepare(`
        UPDATE bindings
        SET role = ?, auth_epoch = ?, revoked_at = ?
        WHERE binding_id = ?
      `).run(
        binding.role ?? existing.role,
        binding.authEpoch ?? existing.auth_epoch,
        binding.revokedAt !== undefined ? binding.revokedAt : existing.revoked_at,
        binding.bindingId
      );
    } else {
      this.db.prepare(`
        INSERT INTO bindings (binding_id, host_id, device_id, role, auth_epoch, created_at, revoked_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        binding.bindingId,
        binding.hostId,
        binding.deviceId,
        binding.role ?? "operator",
        binding.authEpoch ?? 1,
        now,
        binding.revokedAt ?? null
      );
      this.recordAudit("binding-created", binding.deviceId, binding.bindingId, `Host: ${binding.hostId}`);
    }
    return this.getBinding(binding.bindingId)!;
  }

  getBinding(bindingId: string): BindingRecord | null {
    const row = this.db.prepare("SELECT * FROM bindings WHERE binding_id = ?").get(bindingId) as BindingRecord | undefined;
    return row ?? null;
  }

  revokeBinding(bindingId: string, at = Date.now()): boolean {
    const binding = this.getBinding(bindingId);
    if (!binding || binding.revoked_at !== null) return false;
    this.db.prepare("UPDATE bindings SET revoked_at = ?, auth_epoch = auth_epoch + 1 WHERE binding_id = ?").run(at, bindingId);
    this.recordAudit("binding-revoked", null, bindingId, `Host: ${binding.host_id}`);
    return true;
  }

  listHostsForDevice(deviceId: string): Array<{
    hostId: string;
    name: string;
    platform: string;
    dshVersion: string | null;
    bridgeVersion: string | null;
    lastSeenAt: number | null;
    bindingId: string;
    authEpoch: number;
  }> {
    const rows = this.db.prepare(`
      SELECT
        h.host_id AS hostId,
        h.name AS name,
        h.platform AS platform,
        h.dsh_version AS dshVersion,
        h.bridge_version AS bridgeVersion,
        h.last_seen_at AS lastSeenAt,
        b.binding_id AS bindingId,
        b.auth_epoch AS authEpoch
      FROM bindings b
      JOIN hosts h ON b.host_id = h.host_id
      JOIN devices d ON b.device_id = d.device_id
      WHERE b.device_id = ?
        AND b.revoked_at IS NULL
        AND h.revoked_at IS NULL
        AND d.revoked_at IS NULL
      ORDER BY h.last_seen_at DESC
    `).all(deviceId) as Array<{
      hostId: string;
      name: string;
      platform: string;
      dshVersion: string | null;
      bridgeVersion: string | null;
      lastSeenAt: number | null;
      bindingId: string;
      authEpoch: number;
    }>;
    return rows;
  }

  // --- Sessions ---

  createDeviceSession(deviceId: string, ttlMs = 12 * 3600 * 1000): { token: string; expiresAt: number } {
    const token = b64urlEncode(new Uint8Array(randomBytes(32)));
    const tokenHash = hashToken(token);
    const now = Date.now();
    const expiresAt = now + ttlMs;

    this.db.prepare(`
      INSERT INTO device_sessions (token_hash, device_id, issued_at, expires_at, revoked_at)
      VALUES (?, ?, ?, ?, NULL)
    `).run(tokenHash, deviceId, now, expiresAt);

    this.recordAudit("session-issued", deviceId, null, `Expires: ${expiresAt}`);
    return { token, expiresAt };
  }

  verifyDeviceSession(token: string): { valid: boolean; deviceId?: string; session?: DeviceSessionRecord } {
    const tokenHash = hashToken(token);
    const now = Date.now();
    const session = this.db.prepare(`
      SELECT s.*
      FROM device_sessions s
      JOIN devices d ON s.device_id = d.device_id
      WHERE s.token_hash = ?
        AND s.revoked_at IS NULL
        AND d.revoked_at IS NULL
        AND s.expires_at > ?
    `).get(tokenHash, now) as DeviceSessionRecord | undefined;

    if (!session) {
      return { valid: false };
    }
    return { valid: true, deviceId: session.device_id, session };
  }

  revokeDeviceSessions(deviceId: string, at = Date.now()): void {
    this.db.prepare("UPDATE device_sessions SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL").run(at, deviceId);
  }

  // --- Join Codes ---

  createJoinCode(purpose: "host-enroll" | "device-enroll", ttlMs = 10 * 60 * 1000): string {
    const raw = randomBytes(16).toString("hex");
    const codeHash = hashToken(raw);
    const now = Date.now();
    const expiresAt = now + ttlMs;

    this.db.prepare(`
      INSERT INTO join_codes (code_hash, purpose, expires_at, claimed_at, claimed_by)
      VALUES (?, ?, ?, NULL, NULL)
    `).run(codeHash, purpose, expiresAt);

    this.recordAudit("join-code-created", null, purpose, `Expires: ${expiresAt}`);
    return raw;
  }

  claimJoinCode(code: string, claimedBy: string): { ok: boolean; purpose?: "host-enroll" | "device-enroll"; reason?: string } {
    const codeHash = hashToken(code);
    const now = Date.now();
    const row = this.db.prepare(`
      SELECT * FROM join_codes WHERE code_hash = ?
    `).get(codeHash) as JoinCodeRecord | undefined;

    if (!row) {
      return { ok: false, reason: "invalid" };
    }
    if (row.claimed_at !== null) {
      return { ok: false, reason: "claimed" };
    }
    if (row.expires_at <= now) {
      return { ok: false, reason: "expired" };
    }

    const res = this.db.prepare(`
      UPDATE join_codes
      SET claimed_at = ?, claimed_by = ?
      WHERE code_hash = ? AND claimed_at IS NULL
    `).run(now, claimedBy, codeHash);

    if (res.changes === 0) {
      return { ok: false, reason: "race-lost" };
    }

    this.recordAudit("join-code-claimed", claimedBy, row.purpose, null);
    return { ok: true, purpose: row.purpose };
  }

  // --- Update releases (docs/shared/protocol.md §15.4) ---

  /**
   * Append one activation to the ledger; returns its id.
   *
   * The previously live row is closed first, so `deactivated_at IS NULL` always
   * means "this is the build the feed currently offers" and at most one row can
   * satisfy it. Without that, every past activation would still look active and
   * "what is live?" would be unanswerable from the ledger alone.
   */
  recordUpdateRelease(input: {
    versionCode: number;
    versionName: string;
    artifact: string;
    sha256: string;
    sizeBytes: number;
    manifestSha256: string;
    manifestText: string;
    fileUrl: string;
    expiresAt: number;
    actor?: string | null;
  }): number {
    const now = Date.now();
    // Before inserting: the new row would otherwise be the newest NULL row itself.
    this.markLatestUpdateReleaseDeactivated(now);
    const res = this.db.prepare(`
      INSERT INTO update_releases (
        version_code, version_name, artifact, sha256, size_bytes,
        manifest_sha256, manifest_text, file_url, expires_at, activated_at, deactivated_at, actor
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
    `).run(
      input.versionCode,
      input.versionName,
      input.artifact,
      input.sha256,
      input.sizeBytes,
      input.manifestSha256,
      input.manifestText,
      input.fileUrl,
      input.expiresAt,
      now,
      input.actor ?? "admin",
    );
    return Number(res.lastInsertRowid ?? 0);
  }

  listUpdateReleases(limit = 20): UpdateReleaseRecord[] {
    const capped = Math.min(Math.max(Math.trunc(limit), 1), 200);
    return this.db.prepare(`
      SELECT
        id              AS id,
        version_code    AS versionCode,
        version_name    AS versionName,
        artifact        AS artifact,
        sha256          AS sha256,
        size_bytes      AS sizeBytes,
        manifest_sha256 AS manifestSha256,
        manifest_text   AS manifestText,
        file_url        AS fileUrl,
        expires_at      AS expiresAt,
        activated_at    AS activatedAt,
        deactivated_at  AS deactivatedAt,
        actor           AS actor
      FROM update_releases
      ORDER BY activated_at DESC, id DESC
      LIMIT ?
    `).all(capped) as unknown as UpdateReleaseRecord[];
  }

  /**
   * Close the newest still-live activation. Returns false when there is no such
   * row (e.g. the manifest was placed by hand): the ledger records what this API
   * did, and it never invents rows for out-of-band changes.
   */
  markLatestUpdateReleaseDeactivated(at = Date.now()): boolean {
    const row = this.db.prepare(
      "SELECT id FROM update_releases WHERE deactivated_at IS NULL ORDER BY activated_at DESC, id DESC LIMIT 1"
    ).get() as { id: number } | undefined;
    if (!row) return false;
    this.db.prepare("UPDATE update_releases SET deactivated_at = ? WHERE id = ?").run(at, row.id);
    return true;
  }

  close(): void {
    this.isOpen = false;
    this.db.close();
  }
}
