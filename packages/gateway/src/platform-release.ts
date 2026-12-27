import { randomUUID } from 'node:crypto';
import { closeSync } from 'node:fs';
import { platformCanonicalJson, verifyReleaseManifest } from '@dsh-mobile/protocol';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { apkUpdateContext, b64urlDecode, PLATFORM_BUSINESS_PROTOCOL, UPDATE_MANIFEST_VERSION, UPDATE_SIGNING_PUBLIC_KEY, verifyApkUpdate } from '@dsh-mobile/protocol';
import { verifyEd25519 } from './platform-signing.ts';
import { MAX_ARTIFACT_BYTES, MANIFEST_SEGMENT } from './updates.ts';
import { canonicalPath, type PlatformStore } from './platform-store.ts';
import {
  APK_PREFIX, MAX_MANIFEST_BYTES, RELEASE_PRODUCTS, PlatformReleaseError, manifestFromBytes, parseDraft,
  parseOperation, parseRegistration, releaseIdIsValid, requireRelease, type PlatformRelease, type ReleaseArtifact,
  type ReleaseAuthorize, type ReleaseCompatibility, type ReleaseFeed, type ReleaseOperation, type ReleaseOperationInput,
  type ReleaseOperationPhase, type ReleaseProduct, type ReleaseUploadKind,
} from './platform-release-contract.ts';
import { configureApkSignature, type ApkSignatureConfig, type ApkSignatureVerifier } from './platform-apk-signature.ts';
import { ReleaseFiles, sha256, type StoredBlob } from './platform-release-files.ts';
import { apkHistoryLimit, ReleaseRetention } from './platform-release-retention.ts';
import { ReleaseDownloads, type ReleaseDownloadListener } from './platform-release-public.ts';

export { PlatformReleaseError } from './platform-release-contract.ts';
export type { PlatformRelease, ReleaseArtifact, ReleaseDraftInput, ReleaseFeed, ReleaseOperation, ReleaseOperationInput, ReleaseProduct } from './platform-release-contract.ts';

const RELEASE_TABLE = `(
  release_id TEXT PRIMARY KEY, product TEXT NOT NULL CHECK(product IN ('app','bridge','bot-runtime','gateway')),
  version TEXT NOT NULL, version_code INTEGER, compatibility TEXT NOT NULL, upgrade_instructions TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','withdrawn','discarded')),
  revision INTEGER NOT NULL DEFAULT 1, created_by TEXT NOT NULL, created_at INTEGER NOT NULL,
  validated_at INTEGER, expires_at INTEGER, published_at INTEGER, withdrawn_at INTEGER,
  CHECK(status <> 'discarded' OR published_at IS NULL)
) STRICT`;
const CATALOG_KEYS = `CREATE UNIQUE INDEX platform_release_version ON platform_releases(product,version) WHERE status<>'discarded';
CREATE UNIQUE INDEX platform_release_apk_name ON platform_release_artifacts(reference)
  WHERE kind='apk' AND discarded=0 AND reference LIKE '/v1/updates/apk/%';`;
const DISCARD_FLAG = 'discarded INTEGER NOT NULL DEFAULT 0 CHECK(discarded IN (0,1))';
const FEED_TABLE = `(
  product TEXT PRIMARY KEY CHECK(product IN ('app','bridge','bot-runtime','gateway')),
  revision INTEGER NOT NULL DEFAULT 0, live_release_id TEXT REFERENCES platform_releases(release_id),
  digest TEXT, frozen INTEGER NOT NULL DEFAULT 0 CHECK(frozen IN (0,1))
) STRICT`;
const SCHEMA = `
CREATE TABLE IF NOT EXISTS platform_release_config (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1), root TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS platform_releases ${RELEASE_TABLE};
CREATE TABLE IF NOT EXISTS platform_release_artifacts (
  release_id TEXT NOT NULL REFERENCES platform_releases(release_id), target TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('apk','manifest','package','image')), reference TEXT NOT NULL,
  sha256 TEXT NOT NULL, size_bytes INTEGER, manifest TEXT, ${DISCARD_FLAG}, PRIMARY KEY(release_id, target)
) STRICT;
${CATALOG_KEYS}
CREATE TABLE IF NOT EXISTS platform_release_feeds ${FEED_TABLE};
CREATE TABLE IF NOT EXISTS platform_release_operations (
  operation_id TEXT PRIMARY KEY, release_id TEXT NOT NULL REFERENCES platform_releases(release_id),
  product TEXT NOT NULL REFERENCES platform_release_feeds(product),
  action TEXT NOT NULL CHECK(action IN ('publish','withdraw')),
  expected_revision INTEGER NOT NULL, expected_feed_revision INTEGER NOT NULL,
  phase TEXT NOT NULL CHECK(phase IN ('prepared','materialized','activated','reconciled','failed','unknown')),
  previous_feed_digest TEXT, target_feed_digest TEXT NOT NULL, target_release_id TEXT REFERENCES platform_releases(release_id),
  candidate TEXT NOT NULL, actor TEXT NOT NULL, created_at INTEGER NOT NULL, finished_at INTEGER, error TEXT
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS platform_release_pending ON platform_release_operations(product)
  WHERE phase IN ('prepared','materialized','activated');
INSERT OR IGNORE INTO platform_release_feeds(product) VALUES ('app'),('bridge'),('bot-runtime'),('gateway');
`;

// Catalog schema is independent of the platform/Bot user_version. Only run under the release root lock.
function migrateCatalog(db: PlatformStore['db']): void {
  const tables = db.prepare(`SELECT sql FROM sqlite_schema WHERE type='table' AND name IN ('platform_releases','platform_release_feeds')`).all();
  const signed = db.prepare("SELECT 1 FROM pragma_table_info('platform_release_artifacts') WHERE name='manifest'").get();
  requireRelease(tables.length === 2 && !db.isTransaction, 'release/storage-invalid', 503);
  const flagged = db.prepare("SELECT 1 FROM pragma_table_info('platform_release_artifacts') WHERE name='discarded'").get();
  if (signed && flagged && tables.every(row => String(row.sql).includes("'bot-runtime'"))) return;
  // SQLite's table replacement procedure keeps child FKs pointing at the original names.
  db.exec('PRAGMA foreign_keys=OFF');
  try {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE releases_new ${RELEASE_TABLE};
      INSERT INTO releases_new SELECT * FROM platform_releases;
      CREATE TABLE feeds_new ${FEED_TABLE};
      INSERT INTO feeds_new SELECT * FROM platform_release_feeds;
      DROP TABLE platform_release_feeds;
      DROP TABLE platform_releases;
      ALTER TABLE releases_new RENAME TO platform_releases;
      ALTER TABLE feeds_new RENAME TO platform_release_feeds;
      INSERT OR IGNORE INTO platform_release_feeds(product) VALUES ('bot-runtime');`);
    if (!signed) db.exec('ALTER TABLE platform_release_artifacts ADD COLUMN manifest TEXT');
    if (!flagged) db.exec(`ALTER TABLE platform_release_artifacts ADD COLUMN ${DISCARD_FLAG}`);
    // Earlier P1 catalogs hid failed drafts in a side table. Preserve their original
    // version, filename and signed bytes while releasing both uniqueness claims.
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='platform_release_discarded'").get()) {
      requireRelease(!db.prepare(`SELECT 1 FROM platform_release_discarded d LEFT JOIN platform_releases r USING(release_id)
        WHERE r.status IS NOT 'draft' OR r.published_at IS NOT NULL`).get(), 'release/storage-invalid', 503);
      db.exec(`UPDATE platform_releases SET status='discarded' WHERE release_id IN (SELECT release_id FROM platform_release_discarded);
        UPDATE platform_release_artifacts SET discarded=1 WHERE release_id IN (SELECT release_id FROM platform_release_discarded);
        DROP TABLE platform_release_discarded;`);
    }
    db.exec(`DROP INDEX IF EXISTS platform_release_apk_name; ${CATALOG_KEYS}`);
    requireRelease(!db.prepare('PRAGMA foreign_key_check').get(), 'release/storage-invalid', 503);
    db.exec('COMMIT');
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
    db.exec('PRAGMA foreign_keys=ON');
  }
}

const APK_ADMISSION_SCHEMA = `CREATE TABLE IF NOT EXISTS platform_release_apk_admission (
  release_id TEXT PRIMARY KEY REFERENCES platform_releases(release_id), apk_sha256 TEXT NOT NULL,
  apk_size_bytes INTEGER NOT NULL, version_code INTEGER NOT NULL, certificate_sha256 TEXT NOT NULL
) STRICT;`;
const PENDING = "phase IN ('prepared','materialized','activated')";
const OPERATIONS = `SELECT operation_id AS operationId, release_id AS releaseId, product, action,
  expected_revision AS expectedRevision, expected_feed_revision AS expectedFeedRevision, phase,
  previous_feed_digest AS previousFeedDigest, target_feed_digest AS targetFeedDigest,
  target_release_id AS targetReleaseId, candidate, actor, created_at AS createdAt, finished_at AS finishedAt, error
  FROM platform_release_operations`;
const RELEASES = `SELECT release_id AS releaseId, product, version, version_code AS versionCode, compatibility,
  upgrade_instructions AS upgradeInstructions, status, revision, created_by AS createdBy, created_at AS createdAt,
  validated_at AS validatedAt, expires_at AS expiresAt, published_at AS publishedAt, withdrawn_at AS withdrawnAt
  FROM platform_releases`;
const ARTIFACTS = 'SELECT target, kind, reference, sha256, size_bytes AS sizeBytes, manifest FROM platform_release_artifacts WHERE release_id=? ORDER BY target';
const FEEDS = 'SELECT product, revision, live_release_id AS releaseId, digest, frozen FROM platform_release_feeds';
const APP_APK = 'android';
const APP_MANIFEST = 'android-manifest';
const ARTIFACT_LIMIT = 32;
const AUDIT_ACTOR = 'system:release';

type ReleaseRow = Omit<PlatformRelease, 'compatibility' | 'artifacts' | 'apkArchived'> & { compatibility: string };
type ArtifactRow = Omit<ReleaseArtifact, 'sizeBytes' | 'manifest'> & { sizeBytes: number | null; manifest: string | null };
type OperationRow = ReleaseOperation & { targetReleaseId: string | null; candidate: string };
type FaultPoint = 'after-prepared' | 'after-candidate' | 'after-materialized' | 'before-switch' | 'before-replace' | 'after-switch' | 'after-activated' | 'before-reconcile' | 'after-reconciled';
export type PlatformReleaseOptions = {
  apkHistoryLimit?: number;
  releasePublicKey?: string;
  botRepositories?: readonly string[];
  fault?: (point: FaultPoint, operation: ReleaseOperation) => void;
  apkSignature?: ApkSignatureConfig;
  verifyApkSignature?: ApkSignatureVerifier;
};
const APK_ADMISSION_REQUIRED = 'release/apk-admission-required';

function boxedBlob(artifact: ReleaseArtifact): StoredBlob {
  requireRelease(artifact.sizeBytes !== undefined, 'release/object-mismatch', 503);
  return { sha256: artifact.sha256, sizeBytes: artifact.sizeBytes };
}

function operationView({ candidate: _bytes, targetReleaseId: _target, ...operation }: OperationRow): ReleaseOperation {
  return operation;
}

function publicKey(text: string | null): Uint8Array | null {
  try {
    const key = b64urlDecode(text ?? '');
    return key.length === 32 ? key : null;
  } catch { return null; }
}

function changes(count: number | bigint): void { requireRelease(count === 1 || count === 1n, 'release/revision-conflict', 409); }

/** One release authority per filesystem root, recovered before the HTTP listener is opened. */
export class PlatformReleaseCatalog {
  private readonly store: PlatformStore;
  private readonly options: PlatformReleaseOptions;
  private readonly files: ReleaseFiles;
  private readonly retention: ReleaseRetention;
  private readonly key: Uint8Array | null;
  private readonly releasePublicKey: string;
  private readonly botRepositories: readonly string[];
  private readonly apkSignature: ReturnType<typeof configureApkSignature> | null;
  private readonly downloads: ReleaseDownloads;
  private closed = false;

  constructor(store: PlatformStore, root: string, updatePublicKey: string | null = UPDATE_SIGNING_PUBLIC_KEY,
    options: PlatformReleaseOptions = {}) {
    this.store = store;
    this.options = options;
    const historyLimit = apkHistoryLimit(options.apkHistoryLimit);
    this.key = publicKey(updatePublicKey);
    this.releasePublicKey = options.releasePublicKey ?? process.env.CETUS_RELEASE_PUBLIC_KEY ?? '';
    this.botRepositories = options.botRepositories ?? (process.env.CETUS_BOT_REPOSITORIES ?? '').split(',').map(s => s.trim()).filter(Boolean);
    requireRelease(updatePublicKey === null || this.key, 'release/update-key-unavailable', 503);
    this.apkSignature = options.apkSignature ? configureApkSignature(options.apkSignature, options.verifyApkSignature) : null;
    const db = this.store.db.prepare('PRAGMA database_list').all().find(row => row.name === 'main')?.file;
    requireRelease(typeof db === 'string' && db.length > 0 && typeof root === 'string' && root.length > 0, 'release/storage-invalid', 503);
    const existing = this.store.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='platform_release_config'").get();
    if (existing) {
      requireRelease(this.store.db.prepare('SELECT root FROM platform_release_config WHERE singleton=1').get()?.root === canonicalPath(root),
        'release/root-mismatch', 409);
    }
    this.files = new ReleaseFiles(root, canonicalPath(db), store.issuer);
    try {
      if (!existing) {
        this.store.transaction(() => {
          this.store.db.exec(SCHEMA);
          this.store.db.prepare('INSERT OR IGNORE INTO platform_release_config VALUES (1,?)').run(this.files.root);
        });
      }
      requireRelease(this.store.db.prepare('SELECT root FROM platform_release_config WHERE singleton=1').get()?.root === this.files.root,
        'release/root-mismatch', 409);
      if (existing) migrateCatalog(this.store.db);
      this.store.db.exec(APK_ADMISSION_SCHEMA);
      this.retention = new ReleaseRetention(store, this.files, historyLimit);
      const fingerprint = this.key ? sha256(Buffer.from(this.key)) : null;
      this.files.pinUpdateKey(fingerprint, () => this.verifyLegacyUpdateTrust());
      this.retention.startup();
      this.downloads = new ReleaseDownloads(segment => this.resolvePublicFile(segment), event => {
        this.store.transaction(now => this.store.audit(now, 'release/public-rate-limited', AUDIT_ACTOR, 'app', JSON.stringify(event)));
      });
    } catch (error) { this.files.close(); throw error; }
  }

  recover(): void {
    this.ensureOpen();
    for (const product of RELEASE_PRODUCTS) {
      const feed = this.feed(product);
      if (feed.frozen) continue;
      try {
        const pending = this.pending(product);
        if (pending) this.advance(pending, false);
        else if (this.files.actual(product) !== feed.digest) this.freeze(product, undefined, 'release/live-diverged');
        else if (feed.releaseId && product === 'app' && !this.apkAdmissionMatches(feed.releaseId)) {
          this.freeze(product, undefined, APK_ADMISSION_REQUIRED);
        } else if (feed.releaseId) {
          try { this.ensureObjects(feed.releaseId, false); }
          catch (error) {
            if (!this.badObject(error)) throw error;
            this.freeze(product, undefined, 'release/object-mismatch');
          }
        }
      } catch (error) {
        // A read failure leaves the durable operation pending and can be retried with its original ID.
        if (!(error instanceof PlatformReleaseError && error.code === 'release/live-unreadable')) throw error;
      }
    }
    this.retention.archive();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.retention.close();
    this.files.close();
  }

  private verifyLegacyUpdateTrust(): void {
    const feed = this.feed('app');
    const pending = this.pending('app');
    const actual = this.files.actual('app');
    requireRelease((actual === feed.digest && pending?.phase !== 'activated') || actual === pending?.targetFeedDigest,
      'release/live-diverged', 503);

    if (feed.digest !== null) {
      const applied = this.store.db.prepare(`${OPERATIONS} WHERE product='app' AND expected_feed_revision=? AND phase='reconciled'`)
        .get(feed.revision - 1) as OperationRow | undefined;
      requireRelease(applied && applied.targetFeedDigest === feed.digest && applied.targetReleaseId === feed.releaseId,
        'release/update-trust-invalid', 503);
      this.verifyLegacyCandidate(applied);
    } else {
      requireRelease(feed.revision === 0 && feed.releaseId === null, 'release/update-trust-invalid', 503);
    }
    if (pending) {
      requireRelease(pending.previousFeedDigest === feed.digest && pending.expectedFeedRevision === feed.revision,
        'release/update-trust-invalid', 503);
      this.verifyLegacyCandidate(pending);
    }

    const ids = this.store.db.prepare(`SELECT release_id FROM platform_releases WHERE product='app' AND (validated_at IS NOT NULL OR status<>'draft')
      AND status<>'discarded'`)
      .all().map(row => String(row.release_id));
    const retained = new Set([...ids, feed.releaseId, pending?.releaseId, pending?.targetReleaseId]);
    for (const id of retained) {
      if (id) this.verifyLegacyManifest(id);
    }
  }

  private verifyLegacyCandidate(record: OperationRow): void {
    const candidate = this.candidate(record.product, record.expectedFeedRevision + 1, record.operationId, record.targetReleaseId);
    requireRelease(candidate === record.candidate && sha256(Buffer.from(candidate)) === record.targetFeedDigest,
      'release/update-trust-invalid', 503);
  }

  private verifyLegacyManifest(id: string): void {
    requireRelease(this.key, 'release/update-key-unavailable', 503);
    const release = this.release(id);
    const artifacts = this.artifacts(id);
    const apk = artifacts.find(item => item.kind === 'apk');
    const signed = artifacts.find(item => item.kind === 'manifest');
    requireRelease(release.product === 'app' && release.validatedAt !== null && release.expiresAt !== null && apk && signed,
      'release/update-trust-invalid', 503);
    const manifest = manifestFromBytes(this.files.readRetainedManifest(boxedBlob(signed), MAX_MANIFEST_BYTES));
    // This checks the historical proof. Freshness for a new switch is checked when the operation advances.
    requireRelease(manifest.v === UPDATE_MANIFEST_VERSION && manifest.kind === 'apk-update' && manifest.sig.alg === 'Ed25519'
      && typeof manifest.sig.sig === 'string' && typeof manifest.notes === 'string'
      && manifest.versionName === release.version && manifest.versionCode === release.versionCode
      && manifest.issuedAt < manifest.expiresAt && Number.isSafeInteger(manifest.issuedAt) && manifest.issuedAt >= 0
      && manifest.expiresAt === release.expiresAt && release.validatedAt < manifest.expiresAt
      && manifest.fileUrl === apk.reference && manifest.sha256 === apk.sha256 && manifest.sizeBytes === apk.sizeBytes,
      'release/update-trust-invalid', 503);
    let signature: Uint8Array;
    try { signature = b64urlDecode(manifest.sig.sig); }
    catch { throw new PlatformReleaseError('release/update-trust-invalid', 503); }
    requireRelease(verifyEd25519(this.key, apkUpdateContext(manifest), signature), 'release/update-key-mismatch', 409);
  }

  list(): { releases: PlatformRelease[]; operations: ReleaseOperation[]; feeds: ReleaseFeed[] } {
    this.ensureOpen();
    return {
      releases: (this.store.db.prepare(`${RELEASES} WHERE status<>'discarded'
        ORDER BY created_at DESC,release_id`).all() as ReleaseRow[]).map(row => this.releaseView(row)),
      operations: (this.store.db.prepare(`${OPERATIONS} ORDER BY created_at DESC,operation_id`).all() as OperationRow[]).map(operationView),
      feeds: RELEASE_PRODUCTS.map(product => this.feed(product)),
    };
  }

  getRelease(releaseId: string): PlatformRelease { return this.releaseView(this.release(releaseId)); }

  requireConsoleDraftWrite(product: ReleaseProduct): void {
    this.ensureOpen();
    requireRelease(RELEASE_PRODUCTS.includes(product), 'release/invalid-draft');
    requireRelease(!this.feed(product).frozen, 'release/feed-frozen', 409);
    requireRelease(!this.pending(product), 'release/operation-pending', 409);
  }

  // The console only reads the bounded live marker. A failed read never reconciles or freezes a feed.
  consoleLiveDigest(product: ReleaseProduct): string | null | 'invalid' | 'unreadable' {
    this.ensureOpen();
    requireRelease(RELEASE_PRODUCTS.includes(product), 'release/invalid-artifact');
    try {
      const actual = this.files.actual(product);
      return typeof actual === 'symbol' ? 'invalid' : actual;
    } catch (error) {
      if (error instanceof PlatformReleaseError && error.code === 'release/live-unreadable') return 'unreadable';
      throw error;
    }
  }

  consoleOperationTarget(operationId: string): string | null {
    this.ensureOpen();
    const operation = this.operation(operationId);
    requireRelease(operation, 'release/operation-not-found', 404);
    return operation.targetReleaseId;
  }

  botUpgradeCandidate(releaseId: string, currentReference: string) {
    this.ensureOpen();
    const feed = this.feed('bot-runtime');
    if (feed.frozen || feed.releaseId !== releaseId || this.pending('bot-runtime') || !feed.digest
      || this.files.actual('bot-runtime') !== feed.digest || !this.botRepositories.includes(currentReference.split('@')[0]!)) return null;
    const release = this.getRelease(releaseId);
    if (release.product !== 'bot-runtime' || release.status !== 'published' || release.validatedAt === null
      || release.artifacts.length !== 1 || this.signatureStatus(release) !== 'verified') return null;
    return { manifest: release.artifacts[0]!.manifest!, releaseRevision: release.revision, feedRevision: feed.revision };
  }

  // Hash only the requested APK. Listing the catalog must not read every historical binary.
  apkObjectStatus(releaseId: string): 'available' | 'archived' | 'missing' | 'invalid' {
    const release = this.getRelease(releaseId);
    requireRelease(release.product === 'app' && release.publishedAt !== null, 'release/invalid-artifact');
    const apk = release.artifacts.find(a => a.kind === 'apk');
    if (!apk) return 'invalid';
    if (release.apkArchived) return 'archived';
    try {
      if (!this.files.objectExists(apk.sha256)) return 'missing';
      closeSync(this.files.openVerifiedObject(boxedBlob(apk)));
      return 'available';
    } catch { return 'invalid'; }
  }

  signatureStatus(release: PlatformRelease): 'verified' | 'missing' | 'expired' | 'invalid' | 'unconfigured' {
    return this.checkSignatures(release, this.store.trustedNow());
  }

  private checkSignatures(release: Pick<PlatformRelease, 'product' | 'version' | 'compatibility' | 'artifacts'>, now: number) {
    const { product, version, compatibility, artifacts } = release;
    // Compare requirements only after verification. Never normalize the signed payload.
    const requirements = (value: ReleaseCompatibility) => platformCanonicalJson(
      product === 'bridge' && value.capabilities === undefined ? { ...value, capabilities: [] } : value);
    if (!artifacts.length || artifacts.some(item => !item.manifest)) return 'missing';
    if (!this.releasePublicKey || (product === 'bot-runtime' && !this.botRepositories.length)) return 'unconfigured';
    for (const artifact of artifacts) {
      const signed = artifact.manifest!;
      if (signed.expiresAt <= now) return 'expired';
      const manifest = verifyReleaseManifest(signed, { publicKey: this.releasePublicKey, verify: verifyEd25519,
        now, botRepositories: this.botRepositories, dsh: '0.3.0-rc.4' });
      if (!manifest || manifest.product !== product || manifest.version !== version || manifest.target !== artifact.target
        || artifact.kind !== (product === 'bridge' ? 'package' : 'image') || manifest.reference !== artifact.reference
        || manifest.sha256 !== artifact.sha256 || manifest.sizeBytes !== artifact.sizeBytes
        || requirements(manifest.compatibility) !== requirements(compatibility)) return 'invalid';
    }
    return 'verified';
  }

  private admit(release: Pick<PlatformRelease, 'product' | 'version' | 'compatibility' | 'artifacts'>, now: number): number | null {
    if (release.product !== 'bridge' && release.product !== 'bot-runtime') return null;
    const status = this.checkSignatures(release, now);
    requireRelease(status === 'verified', `release/offline-manifest-${status}`, status === 'unconfigured' ? 503 : 400);
    return Math.min(...release.artifacts.map(item => item.manifest!.expiresAt));
  }

  getOperation(operationId: string): ReleaseOperation {
    this.ensureOpen();
    const record = this.operation(operationId);
    requireRelease(record, 'release/operation-not-found', 404);
    return operationView(record);
  }

  createDraft(input: unknown, actor: string, authorize: ReleaseAuthorize): PlatformRelease {
    const draft = parseDraft(input, this.botRepositories);
    return this.write(actor, authorize, now => {
      requireRelease(!this.store.db.prepare("SELECT 1 FROM platform_releases WHERE product=? AND version=? AND status<>'discarded'").get(draft.product, draft.version),
        'release/version-exists', 409);
      return this.getRelease(this.insertDraft(draft, actor, now));
    });
  }

  async stageAppApk(version: string | undefined, versionCode: number, expected: StoredBlob, req: IncomingMessage,
    actor: string, authorize: ReleaseAuthorize): Promise<StoredBlob & { stored: true; releaseId: string; version: string; versionCode: number }> {
    authorize();
    const draft = parseDraft({ product: 'app', version, versionCode, compatibility: { protocol: PLATFORM_BUSINESS_PROTOCOL } });
    const initial = this.appDraftForUpload(draft.version, versionCode, expected);
    return this.retention.protect(initial?.releaseId, [], async pin => {
      pin(expected.sha256);
      const blob = await this.files.stage(req, MAX_ARTIFACT_BYTES, pin, expected.sha256);
      return this.write(actor, authorize, now => {
        const current = this.appDraftForUpload(draft.version, versionCode, blob);
        const release = current ?? this.release(this.insertDraft(draft, actor, now));
        const artifact = { target: APP_APK, kind: 'apk' as const, reference: `sha256:${blob.sha256}`, ...blob };
        if (this.addArtifact(release, artifact)) this.store.audit(now, 'release/artifact-uploaded', actor, release.releaseId, artifact.target);
        return { stored: true as const, releaseId: release.releaseId, version: release.version, versionCode, ...blob };
      });
    });
  }

  registerArtifact(releaseId: string, input: unknown, actor: string, authorize: ReleaseAuthorize): PlatformRelease {
    return this.write(actor, authorize, now => {
      const release = this.draft(releaseId);
      const artifact = parseRegistration(release.product, release.version, input, this.botRepositories);
      this.admit({ ...this.releaseView(release), artifacts: [artifact] }, now);
      if (this.addArtifact(release, artifact)) this.store.audit(now, 'release/artifact-registered', actor, releaseId, artifact.target);
      return this.getRelease(releaseId);
    });
  }

  async upload(releaseId: string, kind: ReleaseUploadKind, req: IncomingMessage, actor: string, authorize: ReleaseAuthorize): Promise<PlatformRelease> {
    authorize();
    requireRelease(kind === 'apk' || kind === 'manifest', 'release/invalid-artifact');
    const initial = this.draft(releaseId);
    requireRelease(initial.product === 'app', 'release/invalid-artifact');
    return this.retention.protect(releaseId, this.artifacts(releaseId), async pin => {
      const blob = await this.files.stage(req, kind === 'apk' ? MAX_ARTIFACT_BYTES : MAX_MANIFEST_BYTES, pin);
      return this.commitUpload(initial, kind, blob, actor, authorize);
    });
  }

  private async commitUpload(initial: ReleaseRow, kind: ReleaseUploadKind, blob: StoredBlob, actor: string, authorize: ReleaseAuthorize) {
    const { releaseId } = initial;
    const renewed = kind === 'manifest' && initial.expiresAt !== null && initial.expiresAt <= this.store.trustedNow()
      ? await this.verifyAppManifest(initial, this.artifacts(releaseId).find(item => item.kind === 'apk'), blob) : null;
    return this.write(actor, authorize, now => {
      const release = this.draft(releaseId);
      const artifact = { target: kind === 'apk' ? APP_APK : APP_MANIFEST, kind, reference: `sha256:${blob.sha256}`, ...blob };
      const existing = this.artifacts(releaseId).find(item => item.target === artifact.target);
      if (renewed && existing?.sha256 !== blob.sha256) {
        requireRelease(existing && release.revision === initial.revision && release.expiresAt !== null && release.expiresAt <= now,
          'release/revision-conflict', 409);
        requireRelease(renewed.expiresAt > now, 'release/manifest-expired');
        requireRelease(this.artifacts(releaseId).find(item => item.kind === 'apk')?.reference === renewed.fileUrl,
          'release/manifest-artifact-mismatch');
        this.recordApkAdmission(releaseId, renewed);
        this.store.db.prepare('UPDATE platform_release_artifacts SET reference=?,sha256=?,size_bytes=? WHERE release_id=? AND target=?')
          .run(artifact.reference, blob.sha256, blob.sizeBytes, releaseId, APP_MANIFEST);
        this.store.db.prepare('UPDATE platform_releases SET validated_at=?,expires_at=?,revision=revision+1 WHERE release_id=?')
          .run(now, renewed.expiresAt, releaseId);
        this.store.audit(now, 'release/signature-renewed', actor, releaseId, JSON.stringify({ previous: existing.sha256, current: blob.sha256 }));
      } else {
        requireRelease(existing || initial.revision === release.revision, 'release/revision-conflict', 409);
        if (this.addArtifact(release, artifact)) this.store.audit(now, 'release/artifact-uploaded', actor, releaseId, artifact.target);
      }
      return this.getRelease(releaseId);
    });
  }

  discardStagedUpload(releaseId: string, target: string, expectedRevision: number, actor: string, authorize: ReleaseAuthorize): PlatformRelease {
    const result = this.write(actor, authorize, now => {
      const release = this.draft(releaseId);
      this.retention.checkDiscard(releaseId);
      requireRelease(release.product === 'app' && release.validatedAt === null, 'release/draft-immutable', 409);
      requireRelease(release.revision === expectedRevision, 'release/revision-conflict', 409);
      requireRelease(target === APP_APK || target === APP_MANIFEST, 'release/invalid-artifact');
      const artifact = this.artifacts(releaseId).find(item => item.target === target);
      requireRelease(artifact, 'release/artifact-not-found', 404);
      this.store.db.prepare('DELETE FROM platform_release_artifacts WHERE release_id=? AND target=?').run(releaseId, target);
      this.store.db.prepare('UPDATE platform_releases SET revision=revision+1 WHERE release_id=?').run(releaseId);
      this.store.audit(now, 'release/upload-discarded', actor, releaseId, JSON.stringify({ target, sha256: artifact.sha256 }));
      return { release: this.getRelease(releaseId), sha256: artifact.sha256 };
    });
    this.retention.cleanup([result.sha256]);
    this.retention.archive();
    return result.release;
  }

  discardDraft(releaseId: string, expectedRevision: number, actor: string, authorize: ReleaseAuthorize): { releaseId: string; discarded: true } {
    const digests = this.write(actor, authorize, now => {
      const release = this.draft(releaseId);
      const feed = this.feed(release.product);
      requireRelease(!feed.frozen && feed.releaseId !== releaseId && this.files.actual(release.product) === feed.digest
        && release.publishedAt === null, 'release/draft-immutable', 409);
      this.retention.checkDiscard(releaseId);
      requireRelease(release.revision === expectedRevision, 'release/revision-conflict', 409);
      const db = this.store.db;
      const digests = this.artifacts(releaseId).filter(a => a.kind === 'apk' || a.kind === 'manifest').map(a => a.sha256);
      if (db.prepare('SELECT 1 FROM platform_release_operations WHERE release_id=? OR target_release_id=?').get(releaseId, releaseId)) {
        // Keep the foreign keys and evidence of a failed publication intact.
        changes(db.prepare("UPDATE platform_releases SET status='discarded' WHERE release_id=? AND revision=? AND status='draft' AND published_at IS NULL")
          .run(releaseId, expectedRevision).changes);
        db.prepare('UPDATE platform_release_artifacts SET discarded=1 WHERE release_id=?').run(releaseId);
      } else {
        db.prepare('DELETE FROM platform_release_apk_admission WHERE release_id=?').run(releaseId);
        db.prepare('DELETE FROM platform_release_artifacts WHERE release_id=?').run(releaseId);
        changes(db.prepare("DELETE FROM platform_releases WHERE release_id=? AND revision=? AND status='draft'").run(releaseId, expectedRevision).changes);
      }
      this.store.audit(now, 'release/draft-discarded', actor, releaseId, JSON.stringify({ product: release.product, version: release.version, expectedRevision, digests }));
      return digests;
    });
    this.retention.cleanup(digests);
    this.retention.archive();
    return { releaseId, discarded: true };
  }

  async validate(releaseId: string, actor: string, authorize: ReleaseAuthorize): Promise<PlatformRelease> {
    authorize();
    const release = this.draft(releaseId);
    const artifacts = this.artifacts(releaseId);
    requireRelease(artifacts.length > 0, 'release/artifacts-required', 409);
    let manifest: Awaited<ReturnType<PlatformReleaseCatalog['verifyAppManifest']>> | null = null;
    if (release.product === 'app') {
      const apk = artifacts.find(item => item.kind === 'apk');
      const signed = artifacts.find(item => item.kind === 'manifest');
      requireRelease(signed, 'release/artifacts-required', 409);
      manifest = await this.retention.protect(releaseId, artifacts, () => this.verifyAppManifest(release, apk, boxedBlob(signed)));
    }
    return this.write(actor, authorize, now => {
      const current = this.draft(releaseId);
      requireRelease(current.revision === release.revision, 'release/revision-conflict', 409);
      if (manifest) requireRelease(manifest.expiresAt > now, 'release/manifest-expired');
      const expiresAt = manifest?.expiresAt ?? this.admit(this.releaseView(current), now);
      if (current.validatedAt === null || (manifest && !this.apkAdmissionMatches(releaseId))) {
        if (manifest) {
          const name = manifest.fileUrl;
          const existing = this.store.db.prepare("SELECT 1 FROM platform_release_artifacts WHERE kind='apk' AND discarded=0 AND reference=? AND release_id<>?").get(name, releaseId);
          requireRelease(!existing, 'release/artifact-name-exists', 409);
          this.store.db.prepare('UPDATE platform_release_artifacts SET reference=? WHERE release_id=? AND target=?').run(name, releaseId, APP_APK);
          this.recordApkAdmission(releaseId, manifest);
        }
        this.store.db.prepare('UPDATE platform_releases SET validated_at=?,expires_at=?,revision=revision+1 WHERE release_id=?')
          .run(now, expiresAt, releaseId);
        this.store.audit(now, 'release/validated', actor, releaseId);
      }
      return this.getRelease(releaseId);
    });
  }

  /**
   * Validate and publish an App release through the narrowly scoped automation key.
   * The operation ID is the retry boundary. Repeating the request resumes or returns
   * the same durable operation instead of creating a second publish operation.
   */
  async publishApp(releaseId: string, operationId: string, actor: string, authorize: ReleaseAuthorize): Promise<ReleaseOperation> {
    requireRelease(releaseIdIsValid(releaseId), 'release/invalid-id');
    let existing: ReleaseOperation | undefined;
    try {
      existing = this.getOperation(operationId);
    } catch (error) {
      if (!(error instanceof PlatformReleaseError) || error.code !== 'release/operation-not-found') throw error;
    }
    if (existing) {
      requireRelease(existing.product === 'app' && existing.releaseId === releaseId && existing.action === 'publish',
        'release/operation-conflict', 409);
      return this.operate({ operationId, releaseId, action: 'publish',
        expectedRevision: existing.expectedRevision, expectedFeedRevision: existing.expectedFeedRevision }, actor, authorize);
    }
    const validated = await this.validate(releaseId, actor, authorize);
    const feed = this.feed('app');
    return this.operate({ operationId, releaseId, action: 'publish',
      expectedRevision: validated.revision, expectedFeedRevision: feed.revision }, actor, authorize);
  }

  private async verifyAppManifest(release: ReleaseRow, apk: ReleaseArtifact | undefined, signed: StoredBlob) {
    requireRelease(apk, 'release/artifacts-required', 409);
    requireRelease(this.key, 'release/update-key-unavailable', 503);
    const manifest = manifestFromBytes(this.files.readStaged(signed, MAX_MANIFEST_BYTES));
    const result = await verifyApkUpdate(this.key, manifest, { currentVersionCode: 0, now: this.store.trustedNow() });
    requireRelease(result.ok, `release/manifest-${result.reason ?? 'invalid'}`);
    requireRelease(manifest.versionName === release.version && manifest.versionCode === release.versionCode,
      'release/manifest-version-mismatch');
    requireRelease(manifest.sha256 === apk.sha256 && manifest.sizeBytes === apk.sizeBytes, 'release/manifest-artifact-mismatch');
    requireRelease(this.apkSignature, 'release/apk-verifier-unconfigured', 503);
    await this.files.verifyStagedApk(boxedBlob(apk), manifest.versionCode, this.apkSignature.verify);
    return manifest;
  }

  private recordApkAdmission(releaseId: string, apk: StoredBlob & { versionCode: number }): void {
    requireRelease(this.apkSignature, 'release/apk-verifier-unconfigured', 503);
    this.store.db.prepare(`INSERT INTO platform_release_apk_admission VALUES (?,?,?,?,?)
      ON CONFLICT(release_id) DO UPDATE SET apk_sha256=excluded.apk_sha256, apk_size_bytes=excluded.apk_size_bytes,
      version_code=excluded.version_code, certificate_sha256=excluded.certificate_sha256`)
      .run(releaseId, apk.sha256, apk.sizeBytes, apk.versionCode, this.apkSignature.certificateSha256);
  }

  private apkAdmissionMatches(releaseId: string): boolean {
    return this.apkSignature !== null && this.store.db.prepare(`SELECT 1 FROM platform_release_apk_admission AS proof
      JOIN platform_releases AS release ON release.release_id=proof.release_id AND release.version_code=proof.version_code
      JOIN platform_release_artifacts AS apk ON apk.release_id=proof.release_id AND apk.target=? AND apk.kind='apk'
        AND apk.sha256=proof.apk_sha256 AND apk.size_bytes=proof.apk_size_bytes
      WHERE proof.release_id=? AND proof.certificate_sha256=?`).get(APP_APK, releaseId, this.apkSignature.certificateSha256) !== undefined;
  }

  operate(input: unknown, actor: string, authorize: ReleaseAuthorize): ReleaseOperation {
    const request = parseOperation(input);
    let preparing = false;
    let record: OperationRow | undefined;
    try {
      record = this.write(actor, authorize, now => {
        const existing = this.operation(request.operationId);
        if (existing) {
          requireRelease(existing.actor === actor && existing.releaseId === request.releaseId && existing.action === request.action
            && existing.expectedRevision === request.expectedRevision && existing.expectedFeedRevision === request.expectedFeedRevision,
          'release/operation-conflict', 409);
          return existing;
        }
        const release = this.release(request.releaseId);
        const feed = this.feed(release.product);
        requireRelease(!feed.frozen, 'release/feed-frozen', 409);
        requireRelease(!this.pending(release.product), 'release/operation-pending', 409);
        requireRelease(release.revision === request.expectedRevision && feed.revision === request.expectedFeedRevision,
          'release/revision-conflict', 409);
        if (this.files.actual(release.product) !== feed.digest) {
          this.freeze(release.product, undefined, 'release/live-diverged');
          return undefined;
        }
        let targetReleaseId: string | null;
        if (request.action === 'publish') {
          requireRelease(release.status === 'draft' && release.validatedAt !== null, 'release/not-validated-draft', 409);
          this.admit(this.releaseView(release), now);
          if (release.product === 'app') {
            requireRelease(this.apkAdmissionMatches(release.releaseId), APK_ADMISSION_REQUIRED, 409);
            requireRelease(release.expiresAt !== null && release.expiresAt > now, 'release/manifest-expired', 409);
            const highWater = this.store.db.prepare("SELECT max(version_code) AS code FROM platform_releases WHERE product='app' AND published_at IS NOT NULL").get()?.code;
            requireRelease(release.versionCode !== null && release.versionCode > Number(highWater ?? 0), 'release/version-code-not-newer', 409);
          }
          targetReleaseId = release.releaseId;
        } else {
          requireRelease(release.status === 'published', 'release/not-published', 409);
          targetReleaseId = feed.releaseId === release.releaseId ? null : feed.releaseId;
        }
        preparing = true;
        return this.prepare(request, release.product, feed, targetReleaseId, actor, now);
      });
    } catch (error) { if (preparing) throw new PlatformReleaseError('release/unknown', 503); throw error; }
    requireRelease(record, 'release/feed-frozen', 409);
    if (record.phase === 'unknown') throw new PlatformReleaseError('release/unknown', 503);
    if (record.phase === 'reconciled' || record.phase === 'failed') return operationView(record);
    try {
      if (preparing) this.fault('after-prepared', record, true);
      const result = this.advance(record, true);
      requireRelease(result.phase !== 'unknown', 'release/unknown', 503);
      return operationView(result);
    } catch { throw new PlatformReleaseError('release/unknown', 503); }
  }

  handlePublic(req: IncomingMessage, res: ServerResponse, pathname: string, listener: ReleaseDownloadListener = 'distribution'): boolean {
    return this.downloads.handle(req, res, pathname, listener);
  }

  private write<T>(actor: string, authorize: ReleaseAuthorize, mutate: (now: number) => T): T {
    this.ensureOpen();
    return this.store.transaction(now => {
      authorize();
      requireRelease(typeof actor === 'string' && actor.length > 0 && actor.length <= 256, 'release/actor-invalid');
      return mutate(now);
    });
  }

  private ensureOpen(): void { requireRelease(!this.closed, 'release/unavailable', 503); }

  private release(id: string): ReleaseRow {
    this.ensureOpen();
    requireRelease(releaseIdIsValid(id), 'release/invalid-id');
    const release = this.store.db.prepare(`${RELEASES} WHERE release_id=? AND status<>'discarded'`).get(id) as ReleaseRow | undefined;
    requireRelease(release, 'release/not-found', 404);
    return release;
  }

  private draft(id: string): ReleaseRow {
    const release = this.release(id);
    requireRelease(release.status === 'draft' && this.pending(release.product)?.releaseId !== id, 'release/draft-immutable', 409);
    return release;
  }

  private insertDraft(draft: ReturnType<typeof parseDraft>, actor: string, now: number): string {
    if (draft.artifacts.length) this.admit(draft, now);
    const releaseId = `release_${randomUUID()}`;
    this.store.db.prepare(`INSERT INTO platform_releases(release_id,product,version,version_code,compatibility,upgrade_instructions,created_by,created_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(releaseId, draft.product, draft.version, draft.versionCode ?? null,
      JSON.stringify(draft.compatibility), draft.upgradeInstructions ?? null, actor, now);
    for (const artifact of draft.artifacts) this.insertArtifact(releaseId, artifact);
    this.store.audit(now, 'release/draft-created', actor, releaseId, draft.product);
    return releaseId;
  }

  private appDraftForUpload(version: string, versionCode: number, blob: StoredBlob): ReleaseRow | undefined {
    this.ensureOpen();
    const row = this.store.db.prepare("SELECT release_id FROM platform_releases WHERE product='app' AND version=? AND status<>'discarded'").get(version);
    if (!row) return undefined;
    const draft = this.draft(String(row.release_id));
    requireRelease(draft.versionCode === versionCode, 'release/version-code-conflict', 409);
    const apk = this.artifacts(draft.releaseId).find(item => item.kind === 'apk');
    requireRelease(!apk || (apk.sha256 === blob.sha256 && apk.sizeBytes === blob.sizeBytes), 'release/target-exists', 409);
    return draft;
  }

  private artifacts(releaseId: string): ReleaseArtifact[] {
    return (this.store.db.prepare(ARTIFACTS).all(releaseId) as ArtifactRow[]).map(({ sizeBytes, manifest, ...other }) =>
      ({ ...other, ...(sizeBytes === null ? {} : { sizeBytes }), ...(manifest === null ? {} : { manifest: JSON.parse(manifest) }) }));
  }

  private releaseView({ compatibility, ...row }: ReleaseRow): PlatformRelease {
    const artifacts = this.artifacts(row.releaseId);
    const apk = artifacts.find(a => a.kind === 'apk');
    const archived = apk && row.publishedAt !== null && this.retention.archived(apk.sha256);
    return { ...row, compatibility: JSON.parse(compatibility) as ReleaseCompatibility, artifacts, ...(archived && { apkArchived: true }) };
  }

  private insertArtifact(releaseId: string, artifact: ReleaseArtifact): void {
    this.store.db.prepare(`INSERT INTO platform_release_artifacts(release_id,target,kind,reference,sha256,size_bytes,manifest)
      VALUES (?,?,?,?,?,?,?)`).run(releaseId, artifact.target, artifact.kind, artifact.reference, artifact.sha256,
      artifact.sizeBytes ?? null, artifact.manifest ? platformCanonicalJson(artifact.manifest) : null);
  }

  private addArtifact(release: ReleaseRow, artifact: ReleaseArtifact): boolean {
    const artifacts = this.artifacts(release.releaseId);
    const existing = artifacts.find(item => item.target === artifact.target);
    if (existing) {
      requireRelease(existing.kind === artifact.kind && existing.sha256 === artifact.sha256 && existing.sizeBytes === artifact.sizeBytes
        && (!artifact.manifest || (existing.manifest && platformCanonicalJson(existing.manifest) === platformCanonicalJson(artifact.manifest)))
        && (existing.reference === artifact.reference || artifact.kind === 'apk'), 'release/target-exists', 409);
      return false;
    }
    requireRelease(artifacts.length < ARTIFACT_LIMIT, 'release/artifact-limit', 409);
    this.insertArtifact(release.releaseId, artifact);
    this.store.db.prepare('UPDATE platform_releases SET revision=revision+1,validated_at=NULL,expires_at=NULL WHERE release_id=?').run(release.releaseId);
    return true;
  }

  private feed(product: ReleaseProduct): ReleaseFeed {
    const row = this.store.db.prepare(`${FEEDS} WHERE product=?`).get(product) as Omit<ReleaseFeed, 'frozen'> & { frozen: number };
    return { ...row, frozen: row.frozen === 1 };
  }

  private operation(id: string): OperationRow | undefined {
    requireRelease(releaseIdIsValid(id), 'release/invalid-id');
    return this.store.db.prepare(`${OPERATIONS} WHERE operation_id=?`).get(id) as OperationRow | undefined;
  }

  private pending(product: ReleaseProduct): OperationRow | undefined {
    return this.store.db.prepare(`${OPERATIONS} WHERE product=? AND ${PENDING}`).get(product) as OperationRow | undefined;
  }

  private candidate(product: ReleaseProduct, revision: number, operationId: string, target: string | null): string {
    const artifacts = target ? this.artifacts(target) : [];
    return JSON.stringify({ product, revision, operationId, releaseId: target,
      artifactsDigest: sha256(Buffer.from(JSON.stringify(artifacts))) });
  }

  private prepare(input: ReleaseOperationInput, product: ReleaseProduct, feed: ReleaseFeed, target: string | null, actor: string, now: number): OperationRow {
    const candidate = this.candidate(product, feed.revision + 1, input.operationId, target);
    const digest = sha256(Buffer.from(candidate));
    this.store.db.prepare(`INSERT INTO platform_release_operations VALUES (?,?,?,?,?,?,'prepared',?,?,?,?,?,?,NULL,NULL)`).run(input.operationId,
      input.releaseId, product, input.action, input.expectedRevision, input.expectedFeedRevision, feed.digest, digest, target, candidate, actor, now);
    return { ...input, product, phase: 'prepared', previousFeedDigest: feed.digest, targetFeedDigest: digest, targetReleaseId: target,
      candidate, actor, createdAt: now, finishedAt: null, error: null };
  }

  private badObject(error: unknown): boolean {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      || (error instanceof PlatformReleaseError && ['release/object-mismatch', 'release/storage-invalid'].includes(error.code));
  }

  private ensureObjects(releaseId: string, allowStaging = true): void {
    const artifacts = this.artifacts(releaseId);
    for (const artifact of artifacts) {
      if (artifact.kind === 'apk' || artifact.kind === 'manifest') this.files.materialize(boxedBlob(artifact), allowStaging);
    }
    if (artifacts.some(a => a.kind === 'apk')) {
      try { this.verifyLegacyManifest(releaseId); }
      catch (error) {
        if (error instanceof PlatformReleaseError) throw new PlatformReleaseError('release/object-mismatch', 503);
        throw error;
      }
    }
  }

  private advance(record: OperationRow, inject: boolean): OperationRow {
    const { product, previousFeedDigest: previous, targetFeedDigest: target } = record;
    const actual = this.files.actual(product);
    if (actual !== target && (actual !== previous || record.phase === 'activated')) {
      return this.freeze(product, record, 'release/live-diverged')!;
    }
    if (product === 'app' && record.targetReleaseId && !this.apkAdmissionMatches(record.targetReleaseId)) {
      if (actual === previous) return this.fail(record, APK_ADMISSION_REQUIRED);
      return this.freeze(product, record, APK_ADMISSION_REQUIRED)!;
    }
    if (actual === previous) {
      if (record.action === 'publish' && (product === 'bridge' || product === 'bot-runtime')) {
        const release = this.getRelease(record.releaseId);
        // Only pre-migration Bridge operations have no signed expiry. Never create one via operate().
        if (this.candidate(product, record.expectedFeedRevision + 1, record.operationId, record.targetReleaseId) !== record.candidate
          || (product === 'bot-runtime' || release.expiresAt !== null || release.artifacts.some(item => item.manifest))
            && this.signatureStatus(release) !== 'verified') return this.fail(record, 'release/offline-manifest-invalid');
      }
      if (record.action === 'publish' && product === 'app') {
        const expiresAt = this.release(record.releaseId).expiresAt;
        if (expiresAt === null || expiresAt <= this.store.trustedNow()) return this.fail(record, 'release/manifest-expired');
      }
      try { if (record.targetReleaseId) this.ensureObjects(record.targetReleaseId); }
      catch (error) {
        if (this.badObject(error)) return this.fail(record, 'release/object-mismatch');
        throw error;
      }
      try {
        this.files.candidate(product, previous, Buffer.from(record.candidate), target);
        this.fault('after-candidate', record, inject);
        if (record.phase === 'prepared') record = this.step(record, 'materialized');
        this.fault('after-materialized', record, inject);
        this.fault('before-switch', record, inject);
        this.files.activate(product, previous, target, () => this.fault('before-replace', record, inject));
      } catch (error) {
        if (error instanceof PlatformReleaseError && error.code === 'release/live-diverged') return this.freeze(product, record, error.code)!;
        if (error instanceof PlatformReleaseError && error.code === 'release/candidate-mismatch') return this.fail(record, error.code);
        throw error;
      }
      this.fault('after-switch', record, inject);
    } else {
      try { if (record.targetReleaseId) this.ensureObjects(record.targetReleaseId, false); }
      catch (error) {
        if (this.badObject(error)) return this.freeze(product, record, 'release/object-mismatch')!;
        throw error;
      }
      this.files.syncLive(product);
    }
    if (record.phase !== 'activated') record = this.step(record, 'activated');
    this.fault('after-activated', record, inject);
    this.fault('before-reconcile', record, inject);
    if (this.files.actual(product) !== target) return this.freeze(product, record, 'release/live-diverged')!;
    record = this.finalize(record);
    if (product === 'app') this.retention.settled(record.releaseId, record.targetReleaseId);
    this.fault('after-reconciled', record, inject);
    return record;
  }

  private fault(point: FaultPoint, record: OperationRow, enabled: boolean): void {
    if (enabled) this.options.fault?.(point, operationView(record));
  }

  private step(record: OperationRow, phase: ReleaseOperationPhase): OperationRow {
    this.store.transaction(() => changes(this.store.db.prepare('UPDATE platform_release_operations SET phase=? WHERE operation_id=? AND phase=?')
      .run(phase, record.operationId, record.phase).changes));
    return { ...record, phase };
  }

  private freeze(product: ReleaseProduct, record: OperationRow | undefined, error: string): OperationRow | undefined {
    return this.store.transaction(now => {
      this.store.db.prepare('UPDATE platform_release_feeds SET frozen=1 WHERE product=?').run(product);
      this.store.audit(now, 'release/feed-frozen', AUDIT_ACTOR, product, JSON.stringify({ operationId: record?.operationId, error }));
      return record && this.finish(record, 'unknown', now, error);
    });
  }

  private fail(record: OperationRow, error: string): OperationRow {
    if (this.files.actual(record.product) !== record.previousFeedDigest) return this.freeze(record.product, record, 'release/live-diverged')!;
    return this.store.transaction(now => {
      this.store.audit(now, 'release/operation-failed', record.actor, record.releaseId, JSON.stringify({ operationId: record.operationId, error }));
      return this.finish(record, 'failed', now, error);
    });
  }

  private finish(record: OperationRow, phase: 'reconciled' | 'unknown' | 'failed', now: number, error: string | null): OperationRow {
    changes(this.store.db.prepare('UPDATE platform_release_operations SET phase=?,finished_at=?,error=? WHERE operation_id=? AND phase=?')
      .run(phase, now, error, record.operationId, record.phase).changes);
    return { ...record, phase, finishedAt: now, error };
  }

  private finalize(record: OperationRow): OperationRow {
    return this.store.transaction(now => {
      const { action, expectedFeedRevision, expectedRevision, operationId, previousFeedDigest, product, releaseId, targetFeedDigest, targetReleaseId } = record;
      const from = action === 'publish' ? 'draft' : 'published';
      const to = action === 'publish' ? 'published' : 'withdrawn';
      const timeColumn = action === 'publish' ? 'published_at' : 'withdrawn_at';
      changes(this.store.db.prepare(`UPDATE platform_releases SET status=?,revision=revision+1,${timeColumn}=? WHERE release_id=? AND status=? AND revision=?`)
        .run(to, now, releaseId, from, expectedRevision).changes);
      changes(this.store.db.prepare(`UPDATE platform_release_feeds SET revision=revision+1,live_release_id=?,digest=?
        WHERE product=? AND revision=? AND digest IS ? AND frozen=0`)
        .run(targetReleaseId, targetFeedDigest, product, expectedFeedRevision, previousFeedDigest).changes);
      if (product === 'app' && action === 'publish') this.store.db.prepare(`DELETE FROM platform_release_apk_archives
        WHERE sha256 IN (SELECT sha256 FROM platform_release_artifacts WHERE release_id=? AND kind='apk')`).run(releaseId);
      this.store.audit(now, `release/${to}`, record.actor, releaseId, JSON.stringify({ operationId, product, revision: expectedFeedRevision + 1 }));
      return this.finish(record, 'reconciled', now, null);
    });
  }

  private resolvePublicFile(segment: string): (StoredBlob & { fd: number }) | undefined {
    this.ensureOpen();
    const feed = this.feed('app');
    requireRelease(!feed.frozen, 'release/unavailable', 503);
    const actual = this.files.actual('app');
    const pending = this.pending('app');
    let releaseId = feed.releaseId;
    if (actual !== feed.digest || pending?.phase === 'activated') {
      requireRelease(pending && pending.targetFeedDigest === actual, 'release/live-diverged', 503);
      releaseId = pending.targetReleaseId;
    }
    if (!releaseId) return undefined;
    requireRelease(this.apkAdmissionMatches(releaseId), APK_ADMISSION_REQUIRED, 503);
    const artifact = this.artifacts(releaseId).find(item => segment === MANIFEST_SEGMENT ? item.kind === 'manifest'
      : item.kind === 'apk' && item.reference === APK_PREFIX + segment);
    if (!artifact) return undefined;
    const blob = boxedBlob(artifact);
    return { ...blob, fd: this.files.openVerifiedObject(blob) };
  }
}
