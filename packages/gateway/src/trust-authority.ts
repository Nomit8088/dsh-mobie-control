/**
 * Gateway signing trust authority.
 *
 * - The operator-supplied Ed25519 key (`--signing-key-file`) is the ROOT: it
 *   only signs keyset documents and root rotation statements.
 * - Leaf keys (one active per domain, `dsh` and `bot`) are generated here,
 *   encrypted at rest with a key derived from the root, and rotated by the
 *   planner with no operator involvement.
 * - The keyset document is re-signed at least hourly and is "fresh" for 72h.
 *
 * Every state change runs inside a PlatformStore transaction and is audited.
 */
import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, generateKeyPairSync, hkdfSync, randomBytes,
  sign, type KeyObject } from 'node:crypto';
import {
  PLATFORM_KEY_PREPUBLISH_MS, PLATFORM_KEY_ROTATION_BUFFER_MS,
  PLATFORM_KEYSET_FRESHNESS_MS, PLATFORM_KEYSET_RESIGN_INTERVAL_MS, PLATFORM_REPLAY_RETENTION_MS, TRUST_DOMAIN_PURPOSES, TRUST_DOMAINS,
  parseTrustBundle, parseTrustSigned, planTrustRotation, platformCanonicalJson, selectTrustSigningKey, trustHealth, trustKeyFingerprint,
  trustRootRotationPayload, trustSigningBytes, trustKeyWindows,
  type TrustBundle, type TrustDomain, type TrustHealthLevel, type TrustImpactReason, type TrustKey, type TrustKeyset, type TrustPlannerKey,
  type TrustRoot, type TrustSigned, type TrustUnsigned,
} from '@dsh-mobile/protocol';
import { PlatformHttpError, requirePlatform } from './platform-common.ts';
import type { PlatformStore } from './platform-store.ts';

export const TRUST_SCHEMA = `
  CREATE TABLE trust_root (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1), kid TEXT NOT NULL, public_key TEXT NOT NULL,
    sequence INTEGER NOT NULL CHECK (sequence >= 0), chain TEXT NOT NULL
  ) STRICT;
  CREATE TABLE trust_keys (
    kid TEXT PRIMARY KEY, domain TEXT NOT NULL, public_key TEXT NOT NULL, purposes TEXT NOT NULL,
    published_at INTEGER NOT NULL, not_before INTEGER NOT NULL, sign_until INTEGER NOT NULL, verify_until INTEGER NOT NULL,
    private_key TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('published', 'retired')),
    max_signed_expires_at INTEGER NOT NULL DEFAULT 0, revoked_at INTEGER, revoke_reason TEXT
  ) STRICT;
  CREATE TABLE trust_keysets (
    version INTEGER PRIMARY KEY, issued_at INTEGER NOT NULL, envelope TEXT NOT NULL
  ) STRICT;
  CREATE TABLE trust_planner (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1), last_run_at INTEGER, last_ok_at INTEGER, last_error TEXT,
    alert_level TEXT NOT NULL DEFAULT 'green', alert_changed_at INTEGER
  ) STRICT;
`;
export const TRUST_TABLES = ['trust_root', 'trust_keys', 'trust_keysets', 'trust_planner'] as const;
/** Retired document versions older than this are pruned (latest is always kept). */
const KEYSET_HISTORY_MS = PLATFORM_KEYSET_FRESHNESS_MS;
const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');

export type TrustSigningReason = 'no-active-key' | 'keystore' | 'root-unavailable';
/** 503 with a machine-readable reason and Retry-After; never conflated with generic authority/unavailable. */
export class SigningUnavailableError extends PlatformHttpError {
  readonly reason: TrustSigningReason;
  constructor(reason: TrustSigningReason) {
    super('authority/signing-unavailable', 503);
    this.reason = reason;
  }
}

export type TrustKeyState = 'pending' | 'active' | 'standby' | 'retiring' | 'revoked';
export interface TrustKeyStatus {
  kid: string; domain: string; state: TrustKeyState; publishedAt: number; notBefore: number; signUntil: number; verifyUntil: number;
  maxSignedExpiresAt: number; revokedAt: number | null; revokeReason: string | null;
}
export interface TrustStatus {
  now: number; level: TrustHealthLevel; impactAt: number; impactReason: TrustImpactReason;
  issuer: string; root: { kid: string; sequence: number };
  keyset: { version: number; issuedAt: number; expiresAt: number; nextResignAt: number } | null;
  keys: TrustKeyStatus[];
  planner: { lastRunAt: number | null; lastOkAt: number | null; lastError: string | null };
  nextActions: { kind: 'generate'; domain: TrustDomain; at: number }[];
}
export interface TrustRunResult { status: TrustStatus; previousLevel: TrustHealthLevel; changed: boolean }

interface KeyRow {
  kid: string; domain: string; public_key: string; purposes: string; published_at: number; not_before: number; sign_until: number;
  verify_until: number; private_key: string; state: 'published' | 'retired'; max_signed_expires_at: number;
  revoked_at: number | null; revoke_reason: string | null;
}
interface PlannerRow { last_run_at: number | null; last_ok_at: number | null; last_error: string | null; alert_level: TrustHealthLevel }

function rawPublicKey(key: KeyObject): string {
  const der = createPublicKey(key).export({ format: 'der', type: 'spki' });
  requirePlatform(der.length === SPKI_ED25519.length + 32 && der.subarray(0, SPKI_ED25519.length).equals(SPKI_ED25519), 'trust/key-conflict');
  return der.subarray(SPKI_ED25519.length).toString('base64url');
}
export function loadRootKey(pem: string | Buffer): { privateKey: KeyObject; root: TrustRoot } {
  const privateKey = createPrivateKey(pem);
  requirePlatform(privateKey.asymmetricKeyType === 'ed25519', 'trust/key-conflict');
  const publicKey = rawPublicKey(privateKey);
  return { privateKey, root: { kid: trustKeyFingerprint(publicKey), publicKey } };
}

export class TrustAuthority {
  private readonly store: PlatformStore;
  private rootKey: KeyObject;
  private rootValue: TrustRoot;
  private kek: Buffer;
  private readonly leafCache = new Map<string, KeyObject>();

  constructor(store: PlatformStore, rootPem: string | Buffer) {
    this.store = store;
    const { privateKey, root } = loadRootKey(rootPem);
    this.rootKey = privateKey; this.rootValue = root; this.kek = this.deriveKek(privateKey);
  }

  get root(): TrustRoot { return { ...this.rootValue }; }

  private deriveKek(rootKey: KeyObject): Buffer {
    const seed = Buffer.from(String(rootKey.export({ format: 'jwk' }).d), 'base64url');
    return Buffer.from(hkdfSync('sha256', seed, Buffer.from(this.store.issuer, 'utf8'), 'cetus-trust-leaf-kek/v1', 32));
  }
  private seal(kid: string, key: KeyObject, kek = this.kek): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', kek, iv); cipher.setAAD(Buffer.from(kid, 'utf8'));
    const body = Buffer.concat([cipher.update(key.export({ format: 'der', type: 'pkcs8' })), cipher.final()]);
    return ['v1', iv.toString('base64url'), body.toString('base64url'), cipher.getAuthTag().toString('base64url')].join('.');
  }
  private open(kid: string, sealed: string, kek = this.kek): KeyObject {
    try {
      const [version, iv, body, tag] = sealed.split('.');
      if (version !== 'v1' || !iv || !body || !tag) throw new Error('format');
      const decipher = createDecipheriv('aes-256-gcm', kek, Buffer.from(iv, 'base64url'));
      decipher.setAAD(Buffer.from(kid, 'utf8')); decipher.setAuthTag(Buffer.from(tag, 'base64url'));
      const der = Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]);
      const key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
      if (trustKeyFingerprint(rawPublicKey(key)) !== kid) throw new Error('identity');
      return key;
    } catch { throw new SigningUnavailableError('keystore'); }
  }

  private rootRow(): { kid: string; public_key: string; sequence: number; chain: string } | undefined {
    return this.store.db.prepare('SELECT kid, public_key, sequence, chain FROM trust_root WHERE singleton=1').get() as never;
  }
  /** The configured root must be the authority's current root; a stale or foreign key file never signs. */
  private requireRoot(): { sequence: number; chain: TrustSigned<'trust-root-rotation'>[] } {
    const row = this.rootRow();
    if (!row || row.kid !== this.rootValue.kid || row.public_key !== this.rootValue.publicKey) throw new SigningUnavailableError('root-unavailable');
    const chain = JSON.parse(row.chain) as TrustSigned<'trust-root-rotation'>[];
    return { sequence: row.sequence, chain };
  }
  private rows(): KeyRow[] {
    return this.store.db.prepare(`SELECT kid, domain, public_key, purposes, published_at, not_before, sign_until, verify_until,
      private_key, state, max_signed_expires_at, revoked_at, revoke_reason FROM trust_keys ORDER BY published_at, kid`).all() as never;
  }
  private plannerKeys(rows: readonly KeyRow[]): TrustPlannerKey[] {
    return rows.filter(r => r.state === 'published' && (TRUST_DOMAINS as string[]).includes(r.domain)).map(r => ({
      kid: r.kid, domain: r.domain as TrustDomain, publishedAt: r.published_at, notBefore: r.not_before,
      signUntil: r.sign_until, verifyUntil: r.verify_until, revoked: r.revoked_at !== null }));
  }
  private latestEnvelope(): TrustSigned<'trust-keyset'> | null {
    const row = this.store.db.prepare('SELECT envelope FROM trust_keysets ORDER BY version DESC LIMIT 1').get();
    if (!row) return null;
    const parsed = parseTrustSigned(JSON.parse(String(row.envelope)));
    requirePlatform(parsed?.purpose === 'trust-keyset', 'trust/key-conflict');
    return parsed as TrustSigned<'trust-keyset'>;
  }
  private documentKeys(rows: readonly KeyRow[]): { keys: TrustKey[]; revokedKeys: string[] } {
    const published = rows.filter(r => r.state === 'published');
    return {
      keys: published.map(r => ({ kid: r.kid, algorithm: 'Ed25519', publicKey: r.public_key, domain: r.domain,
        purposes: JSON.parse(r.purposes) as string[], notBefore: r.not_before, signUntil: r.sign_until, verifyUntil: r.verify_until })),
      revokedKeys: published.filter(r => r.revoked_at !== null).map(r => r.kid),
    };
  }
  private signTrust<P extends 'trust-keyset' | 'trust-root-rotation'>(unsigned: TrustUnsigned<P>, key = this.rootKey): TrustSigned<P> {
    const signature = sign(null, trustSigningBytes(unsigned), key).toString('base64url');
    const parsed = parseTrustSigned({ ...unsigned, signature });
    requirePlatform(parsed?.purpose === unsigned.purpose, 'trust/key-conflict');
    return parsed as TrustSigned<P>;
  }
  private publishDocument(now: number, rows: readonly KeyRow[]): TrustSigned<'trust-keyset'> {
    const previous = this.latestEnvelope();
    const { keys, revokedKeys } = this.documentKeys(rows);
    const payload: TrustKeyset = { schemaVersion: 2, issuer: this.store.issuer, version: (previous?.payload.version ?? 0) + 1,
      issuedAt: Math.max(now, previous?.payload.issuedAt ?? 0), expiresAt: Math.max(now, previous?.payload.issuedAt ?? 0) + PLATFORM_KEYSET_FRESHNESS_MS,
      root: this.root, keys, revokedKeys };
    const envelope = this.signTrust<'trust-keyset'>({ schemaVersion: 1, purpose: 'trust-keyset', issuer: this.store.issuer, kid: this.rootValue.kid, payload });
    this.store.db.prepare('INSERT INTO trust_keysets VALUES (?,?,?)').run(payload.version, payload.issuedAt, platformCanonicalJson(envelope));
    this.store.db.prepare('DELETE FROM trust_keysets WHERE version<? AND issued_at<?').run(payload.version, now - KEYSET_HISTORY_MS);
    return envelope;
  }
  private generate(now: number, domain: TrustDomain, windows: { notBefore: number; signUntil: number; verifyUntil: number }, actor: string): string {
    const { privateKey } = generateKeyPairSync('ed25519');
    const publicKey = rawPublicKey(privateKey), kid = trustKeyFingerprint(publicKey);
    this.store.db.prepare(`INSERT INTO trust_keys(kid, domain, public_key, purposes, published_at, not_before, sign_until, verify_until, private_key, state)
      VALUES (?,?,?,?,?,?,?,?,?, 'published')`).run(kid, domain, publicKey, JSON.stringify([...TRUST_DOMAIN_PURPOSES[domain]]), now,
      windows.notBefore, windows.signUntil, windows.verifyUntil, this.seal(kid, privateKey));
    this.store.audit(now, 'trust.key.generated', actor, kid, `${domain} notBefore=${windows.notBefore}`);
    return kid;
  }
  private planner(): PlannerRow {
    return (this.store.db.prepare('SELECT last_run_at, last_ok_at, last_error, alert_level FROM trust_planner WHERE singleton=1').get()
      ?? { last_run_at: null, last_ok_at: null, last_error: null, alert_level: 'green' }) as unknown as PlannerRow;
  }
  private documentStale(rows: readonly KeyRow[], current: TrustSigned<'trust-keyset'> | null): boolean {
    if (!current) return true;
    const wanted = this.documentKeys(rows);
    return platformCanonicalJson(wanted.keys) !== platformCanonicalJson(current.payload.keys)
      || platformCanonicalJson(wanted.revokedKeys) !== platformCanonicalJson(current.payload.revokedKeys)
      || platformCanonicalJson(current.payload.root) !== platformCanonicalJson(this.rootValue);
  }

  /** Idempotent: creates the genesis root on first use and executes one planner step. */
  run(actor = 'local:planner'): TrustRunResult {
    try {
      return this.store.transaction(now => {
        if (!this.rootRow()) {
          this.store.db.prepare("INSERT INTO trust_root VALUES (1, ?, ?, 0, '[]')").run(this.rootValue.kid, this.rootValue.publicKey);
          this.store.audit(now, 'trust.root.initialized', 'local:operator', this.rootValue.kid);
        }
        this.requireRoot();
        const previousLevel = this.planner().alert_level;
        let rows = this.rows();
        const current = this.latestEnvelope();
        const plan = planTrustRotation({ now, keys: this.plannerKeys(rows), keysetIssuedAt: current?.payload.issuedAt ?? null,
          keysetExpiresAt: current?.payload.expiresAt ?? null, documentStale: this.documentStale(rows, current) });
        for (const g of plan.generate) this.generate(now, g.domain, g, actor);
        // Publish a fresh kid when a domain adds purposes. Previously published descriptors stay immutable.
        let purposeUpgrade = false;
        const generated = this.rows();
        for (const domain of TRUST_DOMAINS) {
          const hasCurrentPurposeSet = generated.some(row => row.domain === domain && row.state === 'published'
            && row.revoked_at === null && row.not_before <= now && now <= row.sign_until
            && TRUST_DOMAIN_PURPOSES[domain].every(purpose => (JSON.parse(row.purposes) as string[]).includes(purpose)));
          if (!hasCurrentPurposeSet) {
            this.generate(now, domain, trustKeyWindows(now), actor);
            purposeUpgrade = true;
          }
        }
        for (const kid of plan.retire) {
          this.store.db.prepare("UPDATE trust_keys SET state='retired', private_key='' WHERE kid=?").run(kid);
          this.leafCache.delete(kid);
          this.store.audit(now, 'trust.key.retired', actor, kid);
        }
        if (plan.resign || purposeUpgrade) { rows = this.rows(); this.publishDocument(now, rows); }
        this.store.db.prepare(`INSERT INTO trust_planner(singleton, last_run_at, last_ok_at, last_error, alert_level, alert_changed_at) VALUES (1, ?, ?, NULL, 'green', NULL)
          ON CONFLICT(singleton) DO UPDATE SET last_run_at=excluded.last_run_at, last_ok_at=excluded.last_ok_at, last_error=NULL`).run(now, now);
        const status = this.statusAt(now);
        const changed = status.level !== previousLevel;
        if (changed) {
          this.store.db.prepare('UPDATE trust_planner SET alert_level=?, alert_changed_at=? WHERE singleton=1').run(status.level, now);
          this.store.audit(now, 'trust.health', actor, null, `${previousLevel}->${status.level} ${status.impactReason}`);
        }
        return { status, previousLevel, changed };
      });
    } catch (error) {
      const message = error instanceof SigningUnavailableError ? `signing-unavailable:${error.reason}`
        : error instanceof PlatformHttpError ? error.code : 'planner-failed';
      return this.recordFailure(message);
    }
  }
  private recordFailure(message: string): TrustRunResult {
    return this.store.transaction(now => {
      const previousLevel = this.planner().alert_level;
      this.store.db.prepare(`INSERT INTO trust_planner(singleton, last_run_at, last_ok_at, last_error, alert_level) VALUES (1, ?, NULL, ?, 'green')
        ON CONFLICT(singleton) DO UPDATE SET last_run_at=excluded.last_run_at, last_error=excluded.last_error`).run(now, message);
      const status = this.statusAt(now);
      const changed = status.level !== previousLevel;
      if (changed) {
        this.store.db.prepare('UPDATE trust_planner SET alert_level=?, alert_changed_at=? WHERE singleton=1').run(status.level, now);
        this.store.audit(now, 'trust.health', 'local:planner', null, `${previousLevel}->${status.level} ${message}`);
      }
      return { status, previousLevel, changed };
    });
  }

  status(): TrustStatus { return this.store.transaction(now => this.statusAt(now)); }
  private statusAt(now: number): TrustStatus {
    const rows = this.rows(), current = this.latestEnvelope(), planner = this.planner();
    const keys = this.plannerKeys(rows);
    const plan = planTrustRotation({ now, keys, keysetIssuedAt: current?.payload.issuedAt ?? null, keysetExpiresAt: current?.payload.expiresAt ?? null,
      documentStale: false });
    const rootRow = this.rootRow();
    const active = new Set(TRUST_DOMAINS.map(d => selectTrustSigningKey(keys, d, now)?.kid).filter(Boolean));
    const keyStatus = rows.filter(r => r.state === 'published').map((r): TrustKeyStatus => ({
      kid: r.kid, domain: r.domain, publishedAt: r.published_at, notBefore: r.not_before, signUntil: r.sign_until, verifyUntil: r.verify_until,
      maxSignedExpiresAt: r.max_signed_expires_at, revokedAt: r.revoked_at, revokeReason: r.revoke_reason,
      state: r.revoked_at !== null ? 'revoked' : now < r.not_before ? 'pending' : active.has(r.kid) ? 'active' : now <= r.sign_until ? 'standby' : 'retiring',
    }));
    const nextActions = TRUST_DOMAINS.flatMap(domain => {
      const latest = keys.filter(k => k.domain === domain && !k.revoked).reduce<TrustPlannerKey | null>((a, k) => (!a || k.signUntil > a.signUntil ? k : a), null);
      if (!latest) return [{ kind: 'generate' as const, domain, at: now }];
      return [{ kind: 'generate' as const, domain, at: Math.max(now, latest.signUntil - PLATFORM_KEY_PREPUBLISH_MS - PLATFORM_KEY_ROTATION_BUFFER_MS) }];
    });
    const rootMismatch = !rootRow || rootRow.kid !== this.rootValue.kid;
    const level = rootMismatch ? 'red' : trustHealth(plan.impactAt, now, planner.last_error !== null);
    return {
      now, level, impactAt: plan.impactAt, impactReason: plan.impactReason, issuer: this.store.issuer,
      root: { kid: rootRow?.kid ?? this.rootValue.kid, sequence: rootRow?.sequence ?? 0 },
      keyset: current ? { version: current.payload.version, issuedAt: current.payload.issuedAt, expiresAt: current.payload.expiresAt,
        nextResignAt: current.payload.issuedAt + PLATFORM_KEYSET_RESIGN_INTERVAL_MS } : null,
      keys: keyStatus,
      planner: { lastRunAt: planner.last_run_at, lastOkAt: planner.last_ok_at, lastError: rootMismatch ? 'signing-unavailable:root-unavailable' : planner.last_error },
      nextActions,
    };
  }

  /** Response of GET /api/v1/trust/keys. */
  bundle(): TrustBundle {
    return this.store.transaction(() => {
      const { chain } = this.requireRoot();
      const keyset = this.latestEnvelope();
      if (!keyset) throw new SigningUnavailableError('no-active-key');
      const bundle = parseTrustBundle({ keyset, rootChain: chain });
      requirePlatform(bundle, 'trust/key-conflict');
      return bundle;
    });
  }
  /** The keyset document consumers currently see (for self-verification and Gateway-side verification). */
  currentKeyset(): TrustKeyset {
    const envelope = this.latestEnvelope();
    if (!envelope) throw new SigningUnavailableError('no-active-key');
    return envelope.payload;
  }

  /**
   * Active leaf for a domain, inside the caller's transaction. Records the
   * signed-object high-water for status display.
   */
  signingKey(domain: TrustDomain, now: number, lifetime: { issuedAt: number; expiresAt: number }, purpose: string, backdated = false):
    { kid: string; privateKey: KeyObject; verifyUntil: number } {
    this.requireRoot();
    const rows = this.rows();
    const document = this.latestEnvelope();
    if (!document) throw new SigningUnavailableError('no-active-key');
    // Newest key that is inside its signing period now AND whose window admits the object's issuedAt
    // (a policy queued just before a rotation is still signed by the key of its issuance era).
    const candidates = this.plannerKeys(rows).filter(k => document.payload.keys.some(d => d.kid === k.kid && d.purposes.includes(purpose))
      && !document.payload.revokedKeys.includes(k.kid) && (backdated || k.notBefore <= lifetime.issuedAt)
      && lifetime.issuedAt <= k.signUntil && lifetime.expiresAt <= k.verifyUntil);
    const active = selectTrustSigningKey(candidates, domain, now);
    if (!active) throw new SigningUnavailableError('no-active-key');
    const signedExpiresAt = lifetime.expiresAt;
    const row = rows.find(r => r.kid === active.kid)!;
    let privateKey = this.leafCache.get(active.kid);
    if (!privateKey) { privateKey = this.open(active.kid, row.private_key); this.leafCache.set(active.kid, privateKey); }
    if (signedExpiresAt > row.max_signed_expires_at) {
      this.store.db.prepare('UPDATE trust_keys SET max_signed_expires_at=? WHERE kid=?').run(signedExpiresAt, active.kid);
    }
    return { kid: active.kid, privateKey, verifyUntil: active.verifyUntil };
  }
  /** Latest instant until which the active key of a domain can authorize objects. */
  signingDeadline(domain: TrustDomain): number {
    return this.store.transaction(now => {
      const active = selectTrustSigningKey(this.plannerKeys(this.rows()), domain, now);
      if (!active) throw new SigningUnavailableError('no-active-key');
      return active.verifyUntil - PLATFORM_REPLAY_RETENTION_MS;
    });
  }

  // --- operator actions (console / CLI); each is the same code path as the timer ---
  resignNow(actor: string): TrustRunResult {
    this.store.transaction(now => {
      this.requireRoot();
      this.publishDocument(now, this.rows());
      this.store.audit(now, 'trust.keyset.resigned', actor, null);
    });
    return this.run(actor);
  }
  /** Generate the next key of a domain now; it still observes the routine pre-publication window. */
  rotateNow(domain: TrustDomain, actor: string): TrustRunResult {
    this.store.transaction(now => {
      this.requireRoot();
      const keys = this.plannerKeys(this.rows()).filter(k => k.domain === domain && !k.revoked);
      const pending = keys.some(k => k.notBefore > now);
      requirePlatform(!pending, 'operation/conflict');
      const active = selectTrustSigningKey(keys, domain, now);
      const notBefore = active ? Math.min(now + PLATFORM_KEY_PREPUBLISH_MS, active.signUntil) : now;
      this.generate(now, domain, trustKeyWindows(notBefore), actor);
      this.publishDocument(now, this.rows());
    });
    return this.run(actor);
  }
  /** Explicit revocation; the planner immediately activates a replacement. */
  revoke(kid: string, reason: string, actor: string): TrustRunResult {
    this.store.transaction(now => {
      this.requireRoot();
      const row = this.rows().find(r => r.kid === kid && r.state === 'published');
      requirePlatform(row, 'resource/not-found');
      requirePlatform(row.revoked_at === null, 'operation/conflict');
      this.store.db.prepare("UPDATE trust_keys SET revoked_at=?, revoke_reason=?, private_key='' WHERE kid=?").run(now, reason.slice(0, 200), kid);
      this.leafCache.delete(kid);
      this.store.audit(now, 'trust.key.revoked', actor, kid, reason.slice(0, 200));
    });
    return this.run(actor);
  }
  /**
   * Root rotation (host CLI only). The old root signs the link; leaf keys are
   * re-sealed under the new root's KEK; a new document is signed by the new root.
   */
  rotateRoot(newRootPem: string | Buffer, actor: string): TrustRoot {
    const next = loadRootKey(newRootPem);
    requirePlatform(next.root.kid !== this.rootValue.kid, 'operation/conflict');
    const nextKek = this.deriveKek(next.privateKey);
    const previous = { rootKey: this.rootKey, rootValue: this.rootValue, kek: this.kek };
    try { this.store.transaction(now => {
      const { sequence, chain } = this.requireRoot();
      const link = this.signTrust<'trust-root-rotation'>({ schemaVersion: 1, purpose: 'trust-root-rotation', issuer: this.store.issuer, kid: this.rootValue.kid,
        payload: trustRootRotationPayload(this.store.issuer, sequence + 1, this.rootValue, next.root, now) });
      for (const row of this.rows().filter(r => r.state === 'published' && r.private_key !== '')) {
        this.store.db.prepare('UPDATE trust_keys SET private_key=? WHERE kid=?').run(this.seal(row.kid, this.open(row.kid, row.private_key), nextKek), row.kid);
      }
      this.store.db.prepare('UPDATE trust_root SET kid=?, public_key=?, sequence=?, chain=? WHERE singleton=1')
        .run(next.root.kid, next.root.publicKey, sequence + 1, JSON.stringify([...chain, link]));
      this.rootKey = next.privateKey; this.rootValue = next.root; this.kek = nextKek; this.leafCache.clear();
      this.publishDocument(now, this.rows());
      this.store.audit(now, 'trust.root.rotated', actor, next.root.kid, `sequence=${sequence + 1}`);
    }); } catch (error) {
      this.rootKey = previous.rootKey; this.rootValue = previous.rootValue; this.kek = previous.kek; this.leafCache.clear();
      throw error;
    }
    return this.root;
  }
}
