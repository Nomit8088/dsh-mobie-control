import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, unlink } from "node:fs/promises";
import { join, relative, isAbsolute } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  BOT_TASK_EXPORT_CHUNK_BYTES,
  BOT_TASK_EXPORT_MAX_BYTES,
  BOT_TASK_FILE_CHUNK_BYTES,
  BotError,
  parseBotTaskExportChunkResponse,
  parseBotTaskExportListResponse,
  parseBotTaskFileChangeResponse,
  parseBotTaskFileExportsResponse,
  parseBotTaskFileListResponse,
  parseBotTaskFileReadResponse,
  parseBotTaskFileSnapshotResponse,
  parseBotTaskFileView,
  type BotTaskExportChunkResponseWire,
  type BotTaskExportListResponseWire,
  type BotTaskExportSource,
  type BotTaskFileAction,
  type BotTaskFileChangeResponse,
  type BotTaskFileExportItem,
  type BotTaskFileExportsResponse,
  type BotTaskFileListResponse,
  type BotTaskFileReadResponse,
  type BotTaskFileReason,
  type BotTaskFileSnapshotResponse,
  type BotTaskFileState,
  type BotTaskFileView,
} from "@dsh-mobile/protocol";
import { taskHash } from "@dsh-mobile/protocol/task-journal";
import type { BotAdmissionController } from "./admission.ts";
import type { BotLedger } from "./ledger.ts";
import { digest, scopeSchema, taskId as taskIdSchema, type TaskScope } from "./task-context.ts";
import type { TaskFileTarget, TaskService, TaskViewHostInfo } from "./task-service.ts";

/** Default per (account, bot, space) snapshot quota. */
export const DEFAULT_TASK_FILE_QUOTA_BYTES = 256 * 1024 * 1024;
/** Default retention for unpinned ready snapshots (design 07: 90 days). */
export const DEFAULT_TASK_FILE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
/** Upper bound for one snapshot copy (128 chunk round trips at most). */
export const TASK_FILE_COPY_TIMEOUT_MS = 10 * 60 * 1000;
/** `snapshot` replies within this window; longer copies continue and are observed through list/get. */
export const DEFAULT_TASK_FILE_RESPONSE_WAIT_MS = 20_000;
const EXPORT_RECORD_TTL_MS = 24 * 60 * 60 * 1000;
/** Concurrent copies per (account, Bot, space) and per node. Excess requests get retryable `transport/rate-limited`. */
export const TASK_FILE_MAX_COPIES_PER_SCOPE = 2;
export const TASK_FILE_MAX_COPIES_PER_NODE = 4;
/** Opportunistic expiry runs at most this often; reads also check expiry per row. */
const PRUNE_INTERVAL_MS = 60_000;
const TASK_FILE_DIR = "task-files";
const MAX_FILES_PER_TASK_VIEW = 100;
const NO_FOLLOW = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
const SNAPSHOT_ID_RE = /^fs_[0-9a-f]{32}$/;
const BLOB_RE = /^fs_[0-9a-f]{32}\.bin$/;
const CURSOR_RE = /^fc:(\d{1,16}):(fs_[0-9a-f]{32})$/;
const LIVE_STATES: readonly BotTaskFileState[] = ["pending", "copying", "ready"];

/** One bound task session the node may read declared deliverables from. */
export interface TaskExportTarget {
  readonly taskId: string;
  readonly hostId: string;
  readonly sessionId: string;
  readonly bindingRevision: number;
}

/** Read-only Bridge v2 export reader (`task/export/list`, `task/export/chunk`). Implementations validate wire shapes. */
export interface TaskExportReader {
  list(target: TaskExportTarget): Promise<BotTaskExportListResponseWire>;
  chunk(target: TaskExportTarget, request: {
    readonly source: BotTaskExportSource;
    readonly sourceVersion: string;
    readonly offset: number;
    readonly length: number;
  }): Promise<BotTaskExportChunkResponseWire>;
  /** Release any channel kept open across chunks. */
  close?(): void;
}

type TrackOperation = <T>(authorize: () => void, parent: AbortSignal, run: (signal: AbortSignal) => Promise<T>) => Promise<T>;

/** Per-call authority supplied by the authenticated transport. */
export interface TaskFileCallContext {
  readonly scope: TaskScope;
  /** Full per-RPC fence (connection, runtime access, DSH switch revision). */
  readonly assertAccess: () => void;
  /** Grant-only fence used during a copy (no connection liveness). Defaults to {@link assertAccess}. */
  readonly checkGrant?: () => void;
  /** Current host grant, switch revision and cached reachability; null when no longer authorized. */
  readonly resolveHost: (hostId: string) => TaskViewHostInfo | null;
  readonly signal?: AbortSignal;
  /** Bridge reader bound to the caller; absent when the node cannot reach hosts. */
  readonly createReader?: (authorize: () => void, signal: AbortSignal) => TaskExportReader;
  /** Registers the copy with `BotDshDispatch.enforcePolicy()` so a revocation aborts it immediately. */
  readonly trackOperation?: TrackOperation;
}

/** Positive revocation evidence for a stored scope: `ok`, `revoked`, or `unknown` (no fresh policy; never revoke). */
export type TaskFileAuthorityCheck = (scope: {
  readonly accountId: string;
  readonly botId: string;
  readonly spaceId: string;
  readonly threadId: string;
  /** Owner identity: a different device or any bumped epoch can never reach these rows again. */
  readonly deviceId: string;
  readonly deviceEpoch: number;
  readonly accountEpoch: number;
  readonly nodeEpoch: number;
  readonly botGrantEpoch: number;
  readonly hostId: string;
  readonly grantEpoch: number;
  readonly switchRevision: number;
}) => "ok" | "revoked" | "unknown";

export interface TaskFileStoreOptions {
  readonly db: DatabaseSync;
  readonly tasks: TaskService;
  /** Node data directory; blobs live under `<dataDir>/task-files/{blobs,staging}` with node-generated names only. */
  readonly dataDir: string;
  readonly now?: () => number;
  readonly quotaBytes?: number;
  readonly retentionMs?: number;
  readonly copyTimeoutMs?: number;
  /** How long `snapshot` waits for the copy before replying `copying` (App RPC timeout is 30 s). */
  readonly responseWaitMs?: number;
  /** Stored-scope authority check used by {@link TaskFileStore.enforce} (policy apply, DSH toggle, revocation). */
  readonly authority?: TaskFileAuthorityCheck;
}

interface SnapshotRow {
  snapshot_id: string; owner: string; quota_key: string; account_id: string; bot_id: string; space_id: string;
  thread_id: string; device_id: string; device_epoch: number; account_epoch: number; node_epoch: number; bot_grant_epoch: number;
  task_id: string; host_id: string; session_id: string; binding_revision: number; grant_epoch: number; switch_revision: number;
  source_seq: number; source_index: number; source_version: string; export_id: string;
  name: string; mime: string | null; bytes: number; digest: string | null; state: BotTaskFileState; reason: string | null;
  pinned: number; blob: string | null; revision: number; created_at: number; stored_at: number | null;
  expires_at: number | null; updated_at: number;
}

interface ExportRow {
  owner: string; export_id: string; account_id: string; bot_id: string; task_id: string; host_id: string; session_id: string; binding_revision: number;
  source_seq: number; source_index: number; source_version: string | null; name: string; mime: string | null;
  bytes: number; eligible: number; reason: string | null; recorded_at: number;
}

class CopyOutcome extends Error {
  constructor(readonly state: "conflict" | "failed" | "revoked", readonly reason: BotTaskFileReason) {
    super(reason);
  }
}

function isContained(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

const fileId = () => `fs_${randomBytes(16).toString("hex")}`;

/**
 * P4-D node-held immutable deliverable snapshots (design 07).
 *
 * Metadata lives in the ledger SQLite (`task_file_snapshots`, `task_file_exports`); content lives in
 * `<dataDir>/task-files/blobs/<snapshotId>.bin`. Every path segment is node-generated, every directory is
 * checked with `lstat` + `realpath` containment, and blobs are opened with `O_NOFOLLOW`. Partial bytes are only
 * ever written to `staging/` and are published with one atomic rename after the full length and SHA-256 match.
 */
export class TaskFileStore {
  readonly #db: DatabaseSync;
  readonly #tasks: TaskService;
  readonly #dataDir: string;
  readonly #now: () => number;
  readonly #quotaBytes: number;
  readonly #retentionMs: number;
  readonly #copyTimeoutMs: number;
  readonly #active = new Map<string, AbortController>();
  readonly #copies = new Map<string, Promise<void>>();
  /** snapshotId → quota key of every running copy (concurrency caps). */
  readonly #copyScopes = new Map<string, string>();
  #lastPrune = Number.NEGATIVE_INFINITY;
  readonly #responseWaitMs: number;
  readonly #authority?: TaskFileAuthorityCheck;
  #dirs: Promise<{ blobs: string; staging: string }> | null = null;

  constructor(options: TaskFileStoreOptions) {
    this.#db = options.db;
    this.#tasks = options.tasks;
    this.#dataDir = options.dataDir;
    this.#now = options.now ?? Date.now;
    const quota = options.quotaBytes ?? DEFAULT_TASK_FILE_QUOTA_BYTES;
    this.#quotaBytes = Number.isSafeInteger(quota) && quota >= 1 ? quota : DEFAULT_TASK_FILE_QUOTA_BYTES;
    const retention = options.retentionMs ?? DEFAULT_TASK_FILE_RETENTION_MS;
    this.#retentionMs = Number.isSafeInteger(retention) && retention >= 1 ? retention : DEFAULT_TASK_FILE_RETENTION_MS;
    const timeout = options.copyTimeoutMs ?? TASK_FILE_COPY_TIMEOUT_MS;
    this.#copyTimeoutMs = Number.isSafeInteger(timeout) && timeout >= 1 ? timeout : TASK_FILE_COPY_TIMEOUT_MS;
    const wait = options.responseWaitMs ?? DEFAULT_TASK_FILE_RESPONSE_WAIT_MS;
    this.#responseWaitMs = Number.isSafeInteger(wait) && wait >= 0 ? wait : DEFAULT_TASK_FILE_RESPONSE_WAIT_MS;
    if (options.authority) this.#authority = options.authority;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS task_file_snapshots (
        snapshot_id TEXT PRIMARY KEY,
        owner TEXT NOT NULL,
        quota_key TEXT NOT NULL,
        account_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        space_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        device_id TEXT NOT NULL,
        device_epoch INTEGER NOT NULL,
        account_epoch INTEGER NOT NULL,
        node_epoch INTEGER NOT NULL,
        bot_grant_epoch INTEGER NOT NULL,
        task_id TEXT NOT NULL,
        host_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        binding_revision INTEGER NOT NULL,
        grant_epoch INTEGER NOT NULL,
        switch_revision INTEGER NOT NULL,
        source_seq INTEGER NOT NULL,
        source_index INTEGER NOT NULL,
        source_version TEXT NOT NULL,
        export_id TEXT NOT NULL,
        name TEXT NOT NULL,
        mime TEXT,
        bytes INTEGER NOT NULL,
        digest TEXT,
        state TEXT NOT NULL,
        reason TEXT,
        pinned INTEGER NOT NULL DEFAULT 0,
        blob TEXT,
        revision INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        stored_at INTEGER,
        expires_at INTEGER,
        updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS task_file_snapshots_owner_task ON task_file_snapshots(owner, task_id, updated_at);
      CREATE INDEX IF NOT EXISTS task_file_snapshots_source_v2
        ON task_file_snapshots(owner, task_id, host_id, session_id, source_seq, source_index, source_version);
      CREATE INDEX IF NOT EXISTS task_file_snapshots_quota ON task_file_snapshots(quota_key, state);
      CREATE TABLE IF NOT EXISTS task_file_exports (
        owner TEXT NOT NULL,
        export_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        host_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        binding_revision INTEGER NOT NULL,
        source_seq INTEGER NOT NULL,
        source_index INTEGER NOT NULL,
        source_version TEXT,
        name TEXT NOT NULL,
        mime TEXT,
        bytes INTEGER NOT NULL,
        eligible INTEGER NOT NULL,
        reason TEXT,
        recorded_at INTEGER NOT NULL,
        PRIMARY KEY(owner, export_id)
      ) STRICT;
    `);
    // A copy cannot survive a restart: nothing was published, so fail it and release its reservation.
    const now = this.#now();
    this.#db.prepare(`UPDATE task_file_snapshots SET state='failed', reason='copy_failed', revision=revision+1, updated_at=?
      WHERE state IN ('pending','copying')`).run(now);
  }

  get quotaBytes(): number { return this.#quotaBytes; }
  get retentionMs(): number { return this.#retentionMs; }

  // ---------------------------------------------------------------------------
  // App RPCs
  // ---------------------------------------------------------------------------

  /** `bot/task/file/list`: this owner's snapshots, newest first, optionally for one task. Never dials a host. */
  list(ctx: TaskFileCallContext, args: { taskId?: string; cursor?: string; limit?: number }): BotTaskFileListResponse {
    const owner = this.owner(ctx.scope);
    ctx.assertAccess();
    if (args.taskId !== undefined) this.#tasks.fileTarget(ctx.scope, args.taskId, ctx.resolveHost);
    this.maybePrune();
    const limit = args.limit ?? 20;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new BotError("protocol/args-invalid");
    let after: { updatedAt: number; snapshotId: string } | undefined;
    if (args.cursor !== undefined) {
      const m = CURSOR_RE.exec(args.cursor);
      if (!m) throw new BotError("protocol/args-invalid");
      after = { updatedAt: Number(m[1]), snapshotId: m[2]! };
    }
    const params: (string | number)[] = [owner];
    let sql = "SELECT * FROM task_file_snapshots WHERE owner=?";
    if (args.taskId !== undefined) { sql += " AND task_id=?"; params.push(args.taskId); }
    if (after) {
      sql += " AND (updated_at<? OR (updated_at=? AND snapshot_id>?))";
      params.push(after.updatedAt, after.updatedAt, after.snapshotId);
    }
    sql += " ORDER BY updated_at DESC, snapshot_id ASC LIMIT ?";
    params.push(limit + 1);
    const rows = this.#db.prepare(sql).all(...params) as unknown as SnapshotRow[];
    const page = rows.slice(0, limit);
    const items = page.filter(row => this.hostAuthorized(ctx, row)).map(row => this.view(row));
    const last = page[page.length - 1];
    const response: BotTaskFileListResponse = {
      items,
      ...(rows.length > limit && last ? { nextCursor: `fc:${last.updated_at}:${last.snapshot_id}` } : {}),
      syncedAt: this.#now(),
    };
    ctx.assertAccess();
    return this.checked(parseBotTaskFileListResponse(response));
  }

  /** Bounded snapshot views for one task (`bot/task/get.files`). Caller has already authorized the task. */
  filesForTask(scope: TaskScope, taskId: string, resolveHost: TaskFileCallContext["resolveHost"]): BotTaskFileView[] {
    const owner = this.owner(scope);
    this.maybePrune();
    const rows = this.#db.prepare(`SELECT * FROM task_file_snapshots WHERE owner=? AND task_id=?
      ORDER BY updated_at DESC, snapshot_id ASC LIMIT ?`).all(owner, taskId, MAX_FILES_PER_TASK_VIEW) as unknown as SnapshotRow[];
    return rows.filter(row => this.hostAuthorized({ resolveHost }, row)).map(row => this.view(row));
  }

  /** `bot/task/file/exports`: ask the host for declared deliverables of the bound task session. */
  async exports(ctx: TaskFileCallContext, taskIdArg: string): Promise<BotTaskFileExportsResponse> {
    const owner = this.owner(ctx.scope);
    ctx.assertAccess();
    const target = this.#tasks.fileTarget(ctx.scope, taskIdArg, ctx.resolveHost);
    if (!target.bound || !target.sessionId) {
      return this.checked(parseBotTaskFileExportsResponse({ taskId: target.taskId, items: [], truncated: false, syncedAt: this.#now() }));
    }
    const host = ctx.resolveHost(target.hostId);
    if (!host) throw new BotError("permission/denied");
    if (host.online === false) throw new BotError("dsh/host-offline");
    if (!ctx.createReader) throw new BotError("capability/unavailable");
    const exportTarget = this.exportTarget(target);
    const authorize = this.authorizer(ctx, target);
    const signal = AbortSignal.any([ctx.signal ?? new AbortController().signal, AbortSignal.timeout(30_000)]);
    const run = async (inner: AbortSignal) => {
      authorize();
      const reader = ctx.createReader!(authorize, inner);
      const raw = await reader.list(exportTarget);
      authorize();
      return raw;
    };
    let raw: BotTaskExportListResponseWire;
    try {
      raw = ctx.trackOperation ? await ctx.trackOperation(authorize, signal, run) : await run(signal);
    } catch (error) {
      authorize();
      // Local authority holds, so a Bridge-side denial is a binding mismatch, not a revocation.
      if (error instanceof BotError && error.code === "permission/denied") throw new BotError("dsh/target-changed");
      throw error;
    }
    const wire = parseBotTaskExportListResponse(raw);
    if (!wire || wire.taskId !== target.taskId || wire.sessionId !== target.sessionId) throw new BotError("dsh/target-changed");
    ctx.assertAccess();
    const now = this.#now();
    const items: BotTaskFileExportItem[] = [];
    const upsert = this.#db.prepare(`INSERT INTO task_file_exports VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(owner, export_id) DO UPDATE SET host_id=excluded.host_id, session_id=excluded.session_id,
        binding_revision=excluded.binding_revision, name=excluded.name, mime=excluded.mime, bytes=excluded.bytes,
        eligible=excluded.eligible, reason=excluded.reason, recorded_at=excluded.recorded_at`);
    this.atomic(() => {
      for (const item of wire.items) {
        const exportId = this.exportId(target, item.source, item.sourceVersion);
        upsert.run(owner, exportId, ctx.scope.accountId, ctx.scope.botId, target.taskId, target.hostId, target.sessionId!, target.bindingRevision,
          item.source.seq, item.source.index, item.sourceVersion ?? null, item.name, item.mime ?? null, item.bytes,
          item.eligible ? 1 : 0, item.reason ?? null, now);
        const existing = item.eligible && item.sourceVersion !== undefined
          ? this.findBySource(owner, target, item.source, item.sourceVersion, ["ready"]) : undefined;
        items.push({
          exportId,
          name: item.name,
          bytes: item.bytes,
          ...(item.mime !== undefined ? { mime: item.mime } : {}),
          eligible: item.eligible,
          ...(item.reason !== undefined ? { reason: item.reason } : {}),
          ...(existing ? { snapshotId: existing.snapshot_id } : {}),
        });
      }
    });
    return this.checked(parseBotTaskFileExportsResponse({ taskId: target.taskId, items, truncated: wire.truncated, syncedAt: now }));
  }

  /** `bot/task/file/snapshot`: copy one declared version into an immutable node snapshot. */
  async snapshot(ctx: TaskFileCallContext, taskIdArg: string, exportId: string): Promise<BotTaskFileSnapshotResponse> {
    const scope = scopeSchema.parse(ctx.scope);
    const owner = digest(scope);
    ctx.assertAccess();
    const target = this.#tasks.fileTarget(scope, taskIdArg, ctx.resolveHost);
    this.maybePrune();
    const exp = this.#db.prepare("SELECT * FROM task_file_exports WHERE owner=? AND export_id=?")
      .get(owner, exportId) as unknown as ExportRow | undefined;
    if (!exp || exp.task_id !== target.taskId || !target.bound || exp.host_id !== target.hostId
      || exp.session_id !== target.sessionId || exp.binding_revision !== target.bindingRevision) {
      throw new BotError("file/not-found");
    }
    if (exp.eligible !== 1 || exp.source_version === null || exp.mime === null) {
      throw new BotError(exp.reason === "too_large" ? "file/too-large" : "file/type-denied");
    }
    if (exp.bytes > BOT_TASK_EXPORT_MAX_BYTES) throw new BotError("file/too-large");
    const source = { seq: exp.source_seq, index: exp.source_index };
    const sourceVersion = exp.source_version;

    const existing = this.findBySource(owner, target, source, sourceVersion, LIVE_STATES);
    if (existing) return this.snapshotResponse(existing);

    const host = ctx.resolveHost(target.hostId);
    if (!host) throw new BotError("permission/denied");
    const now = this.#now();
    const snapshotId = fileId();
    const quotaKey = taskHash([scope.accountId, scope.botId, scope.spaceId]);
    const insert = (state: BotTaskFileState, reason: BotTaskFileReason | null) => this.#db.prepare(`INSERT INTO task_file_snapshots
      (snapshot_id, owner, quota_key, account_id, bot_id, space_id, thread_id, device_id, device_epoch, account_epoch, node_epoch, bot_grant_epoch,
       task_id, host_id, session_id, binding_revision, grant_epoch,
       switch_revision, source_seq, source_index, source_version, export_id, name, mime, bytes, digest, state, reason, pinned, blob,
       revision, created_at, stored_at, expires_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,?,?,0,NULL,1,?,NULL,NULL,?)`).run(
      snapshotId, owner, quotaKey, scope.accountId, scope.botId, scope.spaceId, scope.threadId, scope.deviceId, scope.deviceEpoch,
      scope.accountEpoch, scope.nodeEpoch, scope.botGrantEpoch, target.taskId, target.hostId, target.sessionId!,
      target.bindingRevision, target.grantEpoch, target.switchRevision, source.seq, source.index, sourceVersion, exportId,
      exp.name, exp.mime, exp.bytes, state, reason, now, now);

    if (host.online === false || !ctx.createReader) {
      this.atomic(() => {
        this.clearRetries(owner, target, source, sourceVersion);
        insert("failed", host.online === false ? "host_offline" : "copy_failed");
      });
      return this.snapshotResponse(this.row(snapshotId)!);
    }

    // Reserve the full size atomically with the record. Over quota: nothing is recorded.
    // The live-snapshot lookup is repeated inside the write lock so two concurrent requests never start two copies.
    const raced = this.atomic(() => {
      ctx.assertAccess();
      const live = this.findBySource(owner, target, source, sourceVersion, LIVE_STATES);
      if (live) return live;
      const scopeCopies = [...this.#copyScopes.values()].filter(key => key === quotaKey).length;
      if (scopeCopies >= TASK_FILE_MAX_COPIES_PER_SCOPE || this.#copyScopes.size >= TASK_FILE_MAX_COPIES_PER_NODE) {
        throw new BotError("transport/rate-limited");
      }
      const used = this.#db.prepare(`SELECT COALESCE(SUM(bytes),0) AS used FROM task_file_snapshots
        WHERE quota_key=? AND state IN ('pending','copying','ready')`).get(quotaKey) as { used: number };
      if (Number(used.used) + exp.bytes > this.#quotaBytes) throw new BotError("file/quota-exceeded");
      this.clearRetries(owner, target, source, sourceVersion);
      insert("copying", null);
      return undefined;
    });
    if (raced) return this.snapshotResponse(raced);

    const controller = new AbortController();
    this.#active.set(snapshotId, controller);
    this.#copyScopes.set(snapshotId, quotaKey);
    const copying = this.runCopy(ctx, target, snapshotId, source, sourceVersion, exp.bytes, controller)
      .catch(() => {})
      .finally(() => { this.#active.delete(snapshotId); this.#copies.delete(snapshotId); this.#copyScopes.delete(snapshotId); });
    this.#copies.set(snapshotId, copying);
    // Small files finish inside one RPC. A long copy keeps running (fenced by the grant, not the socket);
    // the App sees `copying` and polls `bot/task/file/list` or `bot/task/get`.
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([copying, new Promise<void>(resolve => { timer = setTimeout(resolve, this.#responseWaitMs); timer.unref?.(); })]);
    clearTimeout(timer);
    ctx.assertAccess();
    const final = this.row(snapshotId);
    if (!final) throw new BotError("file/not-found");
    return this.snapshotResponse(final);
  }

  /** Await one in-flight copy (tests and shutdown). Resolves immediately when none is running. */
  async waitForCopy(snapshotId: string): Promise<void> {
    await this.#copies.get(snapshotId);
  }

  get hasActiveWork() { return this.#copies.size > 0 || this.#cleanup !== null; }

  /** Abort every in-flight copy (shutdown). Their rows end `failed`/`revoked`; staging files are removed. */
  async close(): Promise<void> {
    for (const controller of this.#active.values()) controller.abort(new BotError("dsh/unavailable"));
    await Promise.allSettled([...this.#copies.values()]);
    await this.settle();
  }

  private async runCopy(
    ctx: TaskFileCallContext, target: TaskFileTarget, snapshotId: string, source: BotTaskExportSource, sourceVersion: string,
    bytes: number, controller: AbortController,
  ): Promise<void> {
    const authorize = this.authorizer(ctx, target);
    let staged: string | null = null;
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(this.#copyTimeoutMs)]);
      const run = async (inner: AbortSignal) => {
        const reader = ctx.createReader!(authorize, inner);
        try {
          return await this.copy(snapshotId, reader, this.exportTarget(target), source, sourceVersion, bytes, authorize, inner,
            path => { staged = path; });
        } finally {
          reader.close?.();
        }
      };
      const result = ctx.trackOperation ? await ctx.trackOperation(authorize, signal, run) : await run(signal);
      staged = null;
      const published = this.atomic(() => {
        authorize();
        const at = this.#now();
        return this.#db.prepare(`UPDATE task_file_snapshots SET state='ready', reason=NULL, digest=?, blob=?, stored_at=?, expires_at=?,
          revision=revision+1, updated_at=? WHERE snapshot_id=? AND state='copying'`)
          .run(result.digest, result.blob, at, at + this.#retentionMs, at, snapshotId).changes;
      });
      // Deleted or revoked while copying: the row is gone or terminal, so drop the just-published blob.
      if (Number(published) !== 1) throw new CopyOutcome("revoked", "revoked");
    } catch (error) {
      const outcome = this.classify(error, authorize);
      if (staged) await this.unlinkQuiet(staged);
      await this.removeBlob(`${snapshotId}.bin`);
      this.#db.prepare(`UPDATE task_file_snapshots SET state=?, reason=?, digest=NULL, blob=NULL, revision=revision+1, updated_at=?
        WHERE snapshot_id=? AND state IN ('pending','copying','ready')`).run(outcome.state, outcome.reason, this.#now(), snapshotId);
    }
  }

  /** `bot/task/file/read`: one window of a ready snapshot. Works while the source host is offline. */
  async read(ctx: TaskFileCallContext, args: { snapshotId: string; digest: string; offset: number; length: number }): Promise<BotTaskFileReadResponse> {
    const owner = this.owner(ctx.scope);
    ctx.assertAccess();
    this.maybePrune();
    const row = SNAPSHOT_ID_RE.test(args.snapshotId) ? this.row(args.snapshotId) : undefined;
    if (!row || row.owner !== owner || !this.hostAuthorized(ctx, row)) throw new BotError("file/not-found");
    if (row.state !== "ready" || !row.blob || !row.digest || this.isExpired(row)) throw new BotError("file/not-ready");
    if (args.digest !== row.digest) throw new BotError("file/conflict");
    const { offset, length } = args;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1
      || length > BOT_TASK_FILE_CHUNK_BYTES || (row.bytes > 0 ? offset >= row.bytes : offset !== 0)) {
      throw new BotError("deliverable/invalid-range");
    }
    const take = Math.min(length, row.bytes - offset);
    const data = await this.readBlob(row.blob, row.bytes, offset, take);
    ctx.assertAccess();
    const current = this.row(row.snapshot_id);
    if (!current || current.state !== "ready" || current.digest !== row.digest || !this.hostAuthorized(ctx, current)) {
      throw new BotError("file/not-found");
    }
    return this.checked(parseBotTaskFileReadResponse({
      snapshotId: row.snapshot_id, digest: row.digest, offset, length: take, bytes: row.bytes,
      data: data.toString("base64"), eof: offset + take === row.bytes,
    }));
  }

  /** `bot/task/file/change`: pin, unpin or delete one snapshot. Delete removes the blob and the record. */
  async change(ctx: TaskFileCallContext, args: { snapshotId: string; action: BotTaskFileAction }): Promise<BotTaskFileChangeResponse> {
    const owner = this.owner(ctx.scope);
    ctx.assertAccess();
    const row = SNAPSHOT_ID_RE.test(args.snapshotId) ? this.row(args.snapshotId) : undefined;
    if (!row || row.owner !== owner || !this.hostAuthorized(ctx, row)) throw new BotError("file/not-found");
    if (args.action === "delete") {
      this.#active.get(row.snapshot_id)?.abort(new BotError("file/not-found"));
      this.#db.prepare("DELETE FROM task_file_snapshots WHERE snapshot_id=?").run(row.snapshot_id);
      if (row.blob) await this.removeBlob(row.blob);
      return this.checked(parseBotTaskFileChangeResponse({
        snapshotId: row.snapshot_id, state: "deleted", pinned: false, revision: row.revision + 1,
      }));
    }
    if (args.action === "pin" && row.state !== "ready") throw new BotError("file/not-ready");
    const pinned = args.action === "pin" ? 1 : 0;
    const at = this.#now();
    if (row.pinned !== pinned) {
      this.#db.prepare(`UPDATE task_file_snapshots SET pinned=?, revision=revision+1, updated_at=?,
        expires_at=CASE WHEN ?=0 AND state='ready' THEN ? ELSE expires_at END WHERE snapshot_id=?`)
        .run(pinned, at, pinned, at + this.#retentionMs, row.snapshot_id);
    }
    const next = this.row(row.snapshot_id)!;
    ctx.assertAccess();
    return this.checked(parseBotTaskFileChangeResponse({
      snapshotId: next.snapshot_id, state: next.state, pinned: next.pinned === 1, revision: next.revision,
    }));
  }

  // ---------------------------------------------------------------------------
  // Maintenance: expiry, revocation, purge
  // ---------------------------------------------------------------------------

  private maybePrune(): void {
    const now = this.#now();
    if (now - this.#lastPrune < PRUNE_INTERVAL_MS) return;
    this.prune(now);
  }

  private isExpired(row: SnapshotRow): boolean {
    return row.state === "ready" && row.pinned !== 1 && row.expires_at !== null && row.expires_at <= this.#now();
  }

  /** Expire unpinned ready snapshots past retention and drop stale export tokens. Pinned files are never pruned. */
  prune(now = this.#now()): number {
    this.#lastPrune = now;
    const expired = this.#db.prepare(`SELECT snapshot_id, blob FROM task_file_snapshots
      WHERE state='ready' AND pinned=0 AND expires_at IS NOT NULL AND expires_at<=?`).all(now) as unknown as Pick<SnapshotRow, "snapshot_id" | "blob">[];
    if (expired.length) {
      const update = this.#db.prepare(`UPDATE task_file_snapshots SET state='expired', reason='expired', digest=NULL,
        revision=revision+1, updated_at=? WHERE snapshot_id=? AND state='ready'`);
      this.atomic(() => { for (const row of expired) update.run(now, row.snapshot_id); });
    }
    this.#db.prepare("DELETE FROM task_file_exports WHERE recorded_at<?").run(now - EXPORT_RECORD_TTL_MS);
    if (expired.length) this.scheduleBlobCleanup();
    return expired.length;
  }

  /** Apply the configured authority check (no-op without one). Called on policy apply, DSH toggle and login revocation. */
  enforce(): number {
    return this.#authority ? this.revokeUnauthorized(this.#authority) : 0;
  }

  /**
   * Mark every snapshot whose stored scope lost authority as `revoked` and delete its blob.
   * Only positive evidence (`revoked`) acts: `unknown` (no fresh signed policy) never deletes anything,
   * and reads stay blocked by the live runtime fence in the meantime. Aborts in-flight copies of revoked scopes.
   */
  revokeUnauthorized(check: TaskFileAuthorityCheck): number {
    const scopes = this.#db.prepare(`SELECT DISTINCT account_id, bot_id, space_id, thread_id, device_id, device_epoch, account_epoch,
      node_epoch, bot_grant_epoch, host_id, grant_epoch, switch_revision
      FROM task_file_snapshots WHERE state IN ('pending','copying','ready')`).all() as unknown as Array<{
        account_id: string; bot_id: string; space_id: string; thread_id: string; device_id: string; device_epoch: number; account_epoch: number;
        node_epoch: number; bot_grant_epoch: number; host_id: string; grant_epoch: number; switch_revision: number;
      }>;
    let revoked = 0;
    for (const s of scopes) {
      let verdict: "ok" | "revoked" | "unknown";
      try {
        verdict = check({ accountId: s.account_id, botId: s.bot_id, spaceId: s.space_id, threadId: s.thread_id, deviceId: s.device_id,
          deviceEpoch: s.device_epoch, accountEpoch: s.account_epoch, nodeEpoch: s.node_epoch, botGrantEpoch: s.bot_grant_epoch,
          hostId: s.host_id, grantEpoch: s.grant_epoch, switchRevision: s.switch_revision });
      } catch { verdict = "unknown"; }
      if (verdict !== "revoked") continue;
      const where = `account_id=? AND bot_id=? AND space_id=? AND thread_id=? AND device_id=? AND device_epoch=? AND account_epoch=?
        AND node_epoch=? AND bot_grant_epoch=? AND host_id=? AND grant_epoch=? AND switch_revision=?`;
      const params = [s.account_id, s.bot_id, s.space_id, s.thread_id, s.device_id, s.device_epoch, s.account_epoch, s.node_epoch,
        s.bot_grant_epoch, s.host_id, s.grant_epoch, s.switch_revision];
      const ids = this.#db.prepare(`SELECT snapshot_id FROM task_file_snapshots WHERE ${where} AND state IN ('pending','copying')`)
        .all(...params) as unknown as Array<{ snapshot_id: string }>;
      for (const { snapshot_id } of ids) this.#active.get(snapshot_id)?.abort(new BotError("permission/denied"));
      const result = this.#db.prepare(`UPDATE task_file_snapshots SET state='revoked', reason='revoked', digest=NULL,
        revision=revision+1, updated_at=? WHERE ${where} AND state IN ('pending','copying','ready')`).run(this.#now(), ...params);
      revoked += Number(result.changes);
    }
    if (revoked) this.scheduleBlobCleanup();
    return revoked;
  }

  /** Remove every snapshot (records, blobs) of one `(botId, accountId)` when the Bot or the account is deleted. */
  async purge(botId: string, accountId?: string): Promise<number> {
    const rows = (accountId === undefined
      ? this.#db.prepare("SELECT snapshot_id, blob FROM task_file_snapshots WHERE bot_id=?").all(botId)
      : this.#db.prepare("SELECT snapshot_id, blob FROM task_file_snapshots WHERE bot_id=? AND account_id=?").all(botId, accountId)
    ) as unknown as Pick<SnapshotRow, "snapshot_id" | "blob">[];
    for (const row of rows) this.#active.get(row.snapshot_id)?.abort(new BotError("permission/denied"));
    if (accountId === undefined) {
      this.#db.prepare("DELETE FROM task_file_snapshots WHERE bot_id=?").run(botId);
      this.#db.prepare("DELETE FROM task_file_exports WHERE bot_id=?").run(botId);
    } else {
      this.#db.prepare("DELETE FROM task_file_snapshots WHERE bot_id=? AND account_id=?").run(botId, accountId);
      this.#db.prepare("DELETE FROM task_file_exports WHERE bot_id=? AND account_id=?").run(botId, accountId);
    }
    for (const row of rows) if (row.blob) await this.removeBlob(row.blob);
    return rows.length;
  }

  /** Remove every snapshot of an account (account deprovisioning). */
  async purgeAccount(accountId: string): Promise<number> {
    const rows = this.#db.prepare("SELECT snapshot_id, blob FROM task_file_snapshots WHERE account_id=?")
      .all(accountId) as unknown as Pick<SnapshotRow, "snapshot_id" | "blob">[];
    for (const row of rows) this.#active.get(row.snapshot_id)?.abort(new BotError("permission/denied"));
    this.#db.prepare("DELETE FROM task_file_snapshots WHERE account_id=?").run(accountId);
    this.#db.prepare("DELETE FROM task_file_exports WHERE account_id=?").run(accountId);
    for (const row of rows) if (row.blob) await this.removeBlob(row.blob);
    return rows.length;
  }

  /** Bytes currently reserved or stored for one `(accountId, botId, spaceId)`. */
  usage(accountId: string, botId: string, spaceId: string): number {
    const row = this.#db.prepare(`SELECT COALESCE(SUM(bytes),0) AS used FROM task_file_snapshots
      WHERE quota_key=? AND state IN ('pending','copying','ready')`).get(taskHash([accountId, botId, spaceId])) as { used: number };
    return Number(row.used);
  }

  /** Remove blobs of non-ready rows and stray staging files. Failures are retried on the next call. */
  async cleanupBlobs(): Promise<void> {
    const rows = this.#db.prepare("SELECT snapshot_id, blob FROM task_file_snapshots WHERE blob IS NOT NULL AND state<>'ready'")
      .all() as unknown as Pick<SnapshotRow, "snapshot_id" | "blob">[];
    for (const row of rows) {
      if (row.blob && await this.removeBlob(row.blob)) {
        this.#db.prepare("UPDATE task_file_snapshots SET blob=NULL WHERE snapshot_id=? AND state<>'ready'").run(row.snapshot_id);
      }
    }
    const dirs = await this.dirs().catch(() => null);
    if (!dirs) return;
    // `#active` is consulted live: a copy registered after this sweep started must keep its staged and renamed files.
    const active = this.#active;
    // Orphan blobs (record deleted while an unlink failed) are removed; a ready row's blob is never touched.
    const live = this.#db.prepare("SELECT 1 FROM task_file_snapshots WHERE snapshot_id=? AND state='ready' AND blob=?");
    for (const name of await readdir(dirs.blobs).catch(() => [] as string[])) {
      const id = BLOB_RE.test(name) ? name.slice(0, -4) : null;
      if (id && !active.has(id) && !live.get(id, name)) await this.unlinkQuiet(join(dirs.blobs, name));
    }
    for (const name of await readdir(dirs.staging).catch(() => [] as string[])) {
      const id = /^(fs_[0-9a-f]{32})\.[0-9a-f]{16}\.part$/.exec(name)?.[1];
      if (id && !active.has(id)) await this.unlinkQuiet(join(dirs.staging, name));
    }
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  #cleanup: Promise<void> | null = null;
  #cleanupAgain = false;
  /** Coalesce blob sweeps; a request that arrives mid-sweep triggers one more pass so new revocations are never skipped. */
  private scheduleBlobCleanup(): void {
    if (this.#cleanup) { this.#cleanupAgain = true; return; }
    this.#cleanup = (async () => {
      do {
        this.#cleanupAgain = false;
        await this.cleanupBlobs().catch(() => {});
      } while (this.#cleanupAgain);
    })().finally(() => { this.#cleanup = null; });
  }

  /** Await any in-flight blob cleanup (tests and shutdown). */
  async settle(): Promise<void> {
    while (this.#cleanup) await this.#cleanup;
  }

  private async copy(
    snapshotId: string, reader: TaskExportReader, target: TaskExportTarget, source: BotTaskExportSource, sourceVersion: string,
    expected: number, authorize: () => void, signal: AbortSignal, onStaged: (path: string) => void,
  ): Promise<{ digest: string; blob: string }> {
    const dirs = await this.dirs();
    const stagedPath = join(dirs.staging, `${snapshotId}.${randomBytes(8).toString("hex")}.part`);
    const handle = await open(stagedPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | NO_FOLLOW, 0o600);
    onStaged(stagedPath);
    const hash = createHash("sha256");
    let offset = 0;
    let finalDigest: string | undefined;
    try {
      for (;;) {
        signal.throwIfAborted();
        authorize();
        const length = Math.min(BOT_TASK_EXPORT_CHUNK_BYTES, Math.max(1, expected - offset));
        const raw = await reader.chunk(target, { source, sourceVersion, offset, length });
        signal.throwIfAborted();
        authorize();
        const chunk = parseBotTaskExportChunkResponse(raw);
        if (!chunk || chunk.source.seq !== source.seq || chunk.source.index !== source.index) throw new CopyOutcome("failed", "copy_failed");
        if (chunk.sourceVersion !== sourceVersion) throw new CopyOutcome("conflict", "source_changed");
        if (chunk.offset !== offset || chunk.length > length || (chunk.length === 0 && !chunk.eof)) throw new CopyOutcome("failed", "copy_failed");
        if (chunk.bytes !== expected) throw new CopyOutcome("failed", "digest_mismatch");
        const data = Buffer.from(chunk.data, "base64");
        if (data.length !== chunk.length) throw new CopyOutcome("failed", "copy_failed");
        let written = 0;
        while (written < data.length) {
          const { bytesWritten } = await handle.write(data, written, data.length - written, offset + written);
          written += bytesWritten;
        }
        hash.update(data);
        offset += data.length;
        if (chunk.eof) { finalDigest = chunk.digest; break; }
      }
      await handle.sync();
    } finally {
      await handle.close().catch(() => {});
    }
    const computed = hash.digest("hex");
    if (offset !== expected || !finalDigest || finalDigest !== computed) throw new CopyOutcome("failed", "digest_mismatch");
    const stats = await lstat(stagedPath);
    if (!stats.isFile() || stats.size !== expected) throw new CopyOutcome("failed", "digest_mismatch");
    authorize();
    const blob = `${snapshotId}.bin`;
    await rename(stagedPath, join(dirs.blobs, blob));
    return { digest: computed, blob };
  }

  /**
   * `revoked` only when the node's own authority check fails now. A Bridge-reported `permission/denied` or
   * `dsh/target-changed` (binding mismatch) is not local evidence: it ends this copy as `failed(copy_failed)`
   * and never touches other snapshots.
   */
  private classify(error: unknown, authorize: () => void): CopyOutcome {
    try { authorize(); } catch { return new CopyOutcome("revoked", "revoked"); }
    if (error instanceof CopyOutcome) return error;
    if (error instanceof BotError) {
      if (error.code === "file/conflict") return new CopyOutcome("conflict", "source_changed");
      if (error.code === "dsh/host-offline") return new CopyOutcome("failed", "host_offline");
      if (error.code === "file/too-large") return new CopyOutcome("failed", "too_large");
    }
    return new CopyOutcome("failed", "copy_failed");
  }

  private authorizer(ctx: TaskFileCallContext, target: TaskFileTarget): () => void {
    const grant = ctx.checkGrant ?? ctx.assertAccess;
    return () => {
      grant();
      const host = ctx.resolveHost(target.hostId);
      if (!host || host.grantEpoch !== target.grantEpoch
        || (host.switchRevision !== undefined && host.switchRevision !== target.switchRevision)) {
        throw new BotError("permission/denied");
      }
    };
  }

  private hostAuthorized(ctx: Pick<TaskFileCallContext, "resolveHost">, row: SnapshotRow): boolean {
    const host = ctx.resolveHost(row.host_id);
    return host !== null && host.grantEpoch === row.grant_epoch
      && (host.switchRevision === undefined || host.switchRevision === row.switch_revision);
  }

  private exportTarget(target: TaskFileTarget): TaskExportTarget {
    return { taskId: target.taskId, hostId: target.hostId, sessionId: target.sessionId!, bindingRevision: target.bindingRevision };
  }

  private exportId(target: TaskFileTarget, source: BotTaskExportSource, sourceVersion: string | undefined): string {
    return `fx_${taskHash([target.taskId, target.sessionId, source.seq, source.index, sourceVersion ?? null])}`;
  }

  /** Idempotency key: owner, task, host, bound session, declared source and exact version. */
  private findBySource(owner: string, target: TaskFileTarget, source: BotTaskExportSource, version: string, states: readonly BotTaskFileState[]) {
    const marks = states.map(() => "?").join(",");
    return this.#db.prepare(`SELECT * FROM task_file_snapshots WHERE owner=? AND task_id=? AND host_id=? AND session_id=?
      AND source_seq=? AND source_index=? AND source_version=? AND state IN (${marks}) ORDER BY created_at DESC LIMIT 1`)
      .get(owner, target.taskId, target.hostId, target.sessionId ?? "", source.seq, source.index, version, ...states) as unknown as SnapshotRow | undefined;
  }

  /** A new attempt for the same version replaces earlier failed/conflict attempts (they hold no blob or quota). */
  private clearRetries(owner: string, target: TaskFileTarget, source: BotTaskExportSource, version: string): void {
    this.#db.prepare(`DELETE FROM task_file_snapshots WHERE owner=? AND task_id=? AND host_id=? AND session_id=? AND source_seq=?
      AND source_index=? AND source_version=? AND state IN ('failed','conflict') AND blob IS NULL`)
      .run(owner, target.taskId, target.hostId, target.sessionId ?? "", source.seq, source.index, version);
  }

  private row(snapshotId: string): SnapshotRow | undefined {
    return this.#db.prepare("SELECT * FROM task_file_snapshots WHERE snapshot_id=?").get(snapshotId) as unknown as SnapshotRow | undefined;
  }

  private owner(scope: TaskScope): string {
    return digest(scopeSchema.parse(scope));
  }

  private view(stored: SnapshotRow): BotTaskFileView {
    const row: SnapshotRow = this.isExpired(stored) ? { ...stored, state: "expired", reason: "expired" } : stored;
    const ready = row.state === "ready";
    const view = parseBotTaskFileView({
      snapshotId: row.snapshot_id,
      taskId: row.task_id,
      hostId: row.host_id,
      name: row.name,
      bytes: row.bytes,
      ...(ready && row.digest ? { digest: row.digest } : {}),
      ...(row.mime ? { mime: row.mime } : {}),
      state: row.state,
      ...(!ready && row.reason ? { reason: row.reason } : {}),
      pinned: row.pinned === 1,
      ...(row.stored_at !== null ? { storedAt: row.stored_at } : {}),
      ...(ready && row.pinned !== 1 && row.expires_at !== null ? { expiresAt: row.expires_at } : {}),
      updatedAt: row.updated_at,
    });
    if (!view) throw new BotError("internal/error");
    return view;
  }

  private snapshotResponse(row: SnapshotRow): BotTaskFileSnapshotResponse {
    return this.checked(parseBotTaskFileSnapshotResponse({ file: this.view(row) }));
  }

  private checked<T>(value: T | null): T {
    if (value === null) throw new BotError("internal/error");
    return value;
  }

  private atomic<T>(fn: () => T): T {
    if (this.#db.isTransaction) return fn();
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  private dirs(): Promise<{ blobs: string; staging: string }> {
    this.#dirs ??= (async () => {
      await mkdir(this.#dataDir, { recursive: true });
      const rootReal = await realpath(this.#dataDir);
      const ensure = async (segments: string[]) => {
        let current = rootReal;
        for (const seg of segments) {
          const next = join(current, seg);
          const st = await lstat(next).catch(() => null);
          if (st) {
            if (st.isSymbolicLink() || !st.isDirectory()) throw new BotError("internal/error", "task file directory compromised");
          } else {
            await mkdir(next, { mode: 0o700 }).catch(async error => {
              const again = await lstat(next).catch(() => null);
              if (!again || again.isSymbolicLink() || !again.isDirectory()) throw error;
            });
          }
          current = next;
        }
        const real = await realpath(current);
        if (!isContained(rootReal, real) || real !== current) throw new BotError("internal/error", "task file directory escaped dataDir");
        return real;
      };
      return { blobs: await ensure([TASK_FILE_DIR, "blobs"]), staging: await ensure([TASK_FILE_DIR, "staging"]) };
    })();
    this.#dirs.catch(() => { this.#dirs = null; });
    return this.#dirs;
  }

  private async readBlob(blob: string, bytes: number, offset: number, length: number): Promise<Buffer> {
    if (!BLOB_RE.test(blob)) throw new BotError("internal/error");
    const dirs = await this.dirs();
    let handle: Awaited<ReturnType<typeof open>>;
    try {
      handle = await open(join(dirs.blobs, blob), constants.O_RDONLY | NO_FOLLOW);
    } catch {
      throw new BotError("file/not-ready");
    }
    try {
      const stats = await handle.stat();
      if (!stats.isFile() || stats.size !== bytes) throw new BotError("file/not-ready");
      const buf = Buffer.alloc(length);
      let read = 0;
      while (read < length) {
        const { bytesRead } = await handle.read(buf, read, length - read, offset + read);
        if (bytesRead === 0) throw new BotError("file/not-ready");
        read += bytesRead;
      }
      return buf;
    } finally {
      await handle.close().catch(() => {});
    }
  }

  private async removeBlob(blob: string): Promise<boolean> {
    if (!BLOB_RE.test(blob)) return false;
    const dirs = await this.dirs().catch(() => null);
    if (!dirs) return false;
    return this.unlinkQuiet(join(dirs.blobs, blob));
  }

  private async unlinkQuiet(path: string): Promise<boolean> {
    try { await unlink(path); return true; } catch (error) {
      return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
    }
  }
}

/** Validate an App-supplied task id before it reaches SQL (task RPC frames are pre-validated; this is defence in depth). */
export function isTaskFileTaskId(value: unknown): value is string {
  return taskIdSchema.safeParse(value).success;
}

/**
 * Build the stored-scope authority check from the verified signed policy and the local DSH switch.
 * `revoked` requires a fresh verified policy (positive evidence). Without one the answer is `unknown`.
 */
export function createTaskFileAuthorityCheck(deps: {
  readonly admission: Pick<BotAdmissionController, "loadFreshPolicy" | "checkAccountBotAccess" | "managedSkillSpace">;
  readonly ledger: Pick<BotLedger, "getDshDispatchSettings" | "threads">;
}): TaskFileAuthorityCheck {
  return scope => {
    if (!deps.admission.loadFreshPolicy().ok) return "unknown";
    const access = deps.admission.checkAccountBotAccess(scope.botId, scope.accountId, "dshDispatch");
    if (!access.allowed) return "revoked";
    const host = access.accountPolicy.dshHosts?.find(item => item.hostId === scope.hostId);
    if (!host || host.grantEpoch !== scope.grantEpoch) return "revoked";
    const settings = deps.ledger.getDshDispatchSettings(scope.botId, scope.accountId);
    if (!settings.enabled || settings.revision !== scope.switchRevision) return "revoked";
    if (deps.admission.managedSkillSpace(scope.accountId, scope.botId)?.spaceId !== scope.spaceId) return "revoked";
    // Owner reachability: the device registration must still exist with the same epochs, or no session can see these rows.
    const subject = access.policy.subjectEpochs.find(entry => entry.botId === scope.botId && entry.accountId === scope.accountId
      && entry.deviceId === scope.deviceId);
    if (!subject || subject.registrationStatus !== "enabled" || subject.authEpoch.registration !== scope.deviceEpoch
      || subject.authEpoch.account !== scope.accountEpoch || subject.authEpoch.node !== scope.nodeEpoch
      || subject.authEpoch.botGrant !== scope.botGrantEpoch) return "revoked";
    // A deleted thread can never be addressed again (task RPCs resolve the owner per thread).
    if (!deps.ledger.threads.getThread(scope.botId, scope.accountId, scope.threadId)) return "revoked";
    return "ok";
  };
}
