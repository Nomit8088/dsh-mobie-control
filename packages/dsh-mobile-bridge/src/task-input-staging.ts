/**
 * M1-B3 independent Bridge adapter for the D2 `task/input/chunk` contract.
 *
 * This module is deliberately NOT wired into the plugin: no production listener, no
 * config field and no capability advertisement. It is a standalone, injected adapter
 * that receives the caller's current authority snapshot and a private staging
 * directory. The same contract may later be wired by a separate reviewed change.
 *
 * What this adapter can establish (and only this):
 *  - the exact request shape, size limits, contiguous order, idempotent replay and
 *    full-file SHA-256 live in {@link TaskInputStagingStore.chunk};
 *  - only the private staging directory receives bytes; no response carries a path;
 *  - every chunk re-runs the caller-supplied authority snapshot before and after
 *    touching staging; a failed recheck clears only that authority's own subject,
 *    never another subject's staging; a live staging record expires with its TTL
 *    and exclusive reopen clears orphan parts; after successful cleanup a receipt becomes a
 *    byte-free tombstone (bytes are released, the slot no longer counts against
 *    quota) and no failed chunk or replay can erase it;
 *  - `verified` means only "full bytes are in this isolated staging area and match
 *    the digest". It is NOT task input inclusion and NOT consumption. A separate
 *    command association has to be supplied by the host after the target message
 *    command was accepted (see {@link TaskInputStagingStore.associateCommand});
 *  - the host-side question whether DSH can put these fixed bytes into the original
 *    prompt input is out of scope here and stays `unavailable` (see
 *    {@link TASK_INPUT_HOST_ADMISSION} and the B3 host-interface evidence note).
 *
 * This file has no DSH imports. It never reads a real session, never touches a
 * workspace, and never returns an absolute path.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  constants,
  fstatSync,
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { InputReceipts, attachmentKey, durableScope, scopeKey, type InputEvidence } from "./task-input-receipts.js";
import { DatabaseSync } from "node:sqlite";
import { join, resolve } from "node:path";
import {
  BOT_TASK_EXPORT_CHUNK_BYTES,
  BOT_TASK_EXPORT_MAX_BYTES,
  BOT_TASK_FILE_REFERENCE_MAX_PER_INPUT,
  BridgeError,
  parseBotTaskInputAttachments,
  parseBotTaskInputChunkRequest,
  parseBotTaskInputChunkResponse,
  type BotTaskInputAttachmentWire,
  type BotTaskInputChunkResponseWire,
} from "@dsh-mobile/protocol";

/** Protocol-derived hard limits plus adapter-local staging capacity defaults. */
export const TASK_INPUT_STAGING_LIMITS = Object.freeze({
  /** Raw bytes per task/input/chunk (same constant as the D2 request parser). */
  chunkBytes: BOT_TASK_EXPORT_CHUNK_BYTES,
  /** Largest single reference (same constant as the D2 request parser). */
  maxBytes: BOT_TASK_EXPORT_MAX_BYTES,
  /** Most attachments one accepted command may cite (D2 BotTaskInputAttachmentWire bound). */
  maxReferencesPerInput: BOT_TASK_FILE_REFERENCE_MAX_PER_INPUT,
  /** Adapter-local staging capacity: unfinished groups kept at once. */
  maxActiveGroups: 8,
  /** Adapter-local staging capacity: reserved bytes of all groups until cleanup succeeds. */
  maxStagedBytes: 64 * 1024 * 1024,
  maxPendingReceipts: 1024,
  maxArchivedReceipts: 4096,
  /** Adapter-local lifetime from first chunk. */
  ttlMs: 120_000,
});

/** Smallest binding the authority callback must re-read and return on every call. */
export interface TaskInputStagingBinding {
  /** Legacy, incomplete coordinates permit only same-instance reads. */
  readonly hostId?: string;
  readonly workspaceId?: string;
  readonly deviceId?: string;
  readonly threadId?: string;
  readonly accountEpoch?: number;
  readonly nodeEpoch?: number;
  readonly botGrantEpoch?: number;
  readonly deviceEpoch?: number;
  readonly grantEpoch?: number;
  readonly switchRevision?: number;
  readonly platformId: string;
  readonly accountId: string;
  readonly nodeId: string;
  readonly botId: string;
  readonly spaceId: string;
  readonly taskId: string;
  readonly sessionId: string;
  readonly bindingRevision: number;
}

/**
 * The node-issued reference as known by the original target. This is not read
 * from a real session: the caller supplies it from its own task/reference state.
 * `referenceId` itself is opaque wire text; no path is ever accepted.
 */
export interface TaskInputStagingReference {
  readonly referenceId: string;
  readonly digest: string;
  readonly bytes: number;
  readonly name: string;
  readonly mime?: string;
  readonly destinationTaskId: string;
  readonly destinationBindingRevision: number;
  readonly spaceId: string;
  /** Trusted time (ms); at or after this instant the reference is expired. */
  readonly expiresAt: number;
}

/**
 * Authority seam. `recheck()` must re-read the current connection, task binding
 * and execution/policy lease and throw (a BridgeError) when they no longer allow
 * this task input staging. `reference()` returns the node-issued record for the
 * exact reference, or null. `now()` is the trusted clock in ms.
 */
export interface TaskInputStagingAuthority {
  recheck(): TaskInputStagingBinding;
  reference(referenceId: string): TaskInputStagingReference | null;
  now(): number;
}

export interface TaskInputStagingOptions {
  /** Dedicated private directory: no shared workspace, no default. */
  readonly directory: string;
  readonly maxActiveGroups?: number;
  readonly maxStagedBytes?: number;
  readonly ttlMs?: number;
  readonly maxPendingReceipts?: number;
  readonly maxArchivedReceipts?: number;
  /** Injectable opaque `attachmentRef` generator (tests). Must be a task token. */
  readonly newAttachmentRef?: () => string;
}

export type TaskInputStagingState = "staging" | "verified" | "consumed" | "failed";

/** Path-free view returned to the host for diagnostics/tests. Never carries a path. */
export interface TaskInputStagingRecordView {
  readonly referenceId: string;
  readonly state: TaskInputStagingState;
  readonly nextOffset: number;
  readonly bytes: number;
  readonly digest: string;
  readonly name: string;
  readonly mime?: string;
  readonly attachmentRef?: string;
  readonly consumedCommandId?: string;
  readonly consumedRequestId?: string;
  readonly consumedAt?: number;
}

export interface TaskInputCommandAssociation {
  readonly taskId: string;
  readonly bindingRevision: number;
  readonly commandId: string;
  readonly requestId: string;
  /** Only verified `BotTaskInputAttachmentWire` metadata from the target message payload. */
  readonly attachments: unknown;
}

interface StagingRecord {
  readonly key: string;
  readonly binding: TaskInputStagingBinding;
  readonly reference: TaskInputStagingReference;
  state: TaskInputStagingState;
  nextOffset: number;
  readonly createdAt: number;
  readonly expiresAt: number;
  attachmentRef?: string;
  consumedCommandId?: string;
  consumedRequestId?: string;
  consumedAt?: number;
  /** Consumed past TTL: the part file is gone, only the receipt remains (no quota, no bytes). */
  bytesReleased?: boolean;
  cleanupPending?: boolean;
}

const TASK_TOKEN = /^[\w.:@+-]{1,256}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const PART_FILE = /^ti_[0-9a-f]{64}\.part$/;

function validToken(v: unknown): v is string {
  return typeof v === "string" && TASK_TOKEN.test(v);
}

function sameBinding(a: TaskInputStagingBinding, b: TaskInputStagingBinding): boolean {
  return scopeKey(a) === scopeKey(b);
}

/** Stable private key: the digest names the file; no plain identifier reaches the path. */
function stagingKey(binding: TaskInputStagingBinding, referenceId: string): string {
  return createHash("sha256").update(JSON.stringify([scopeKey(binding), referenceId]), "utf8").digest("hex");
}

function quotaPair(binding: TaskInputStagingBinding): string {
  return JSON.stringify([binding.accountId, binding.nodeId]);
}

/**
 * Isolated, in-process staging store for `task/input/chunk`.
 *
 * Bytes live only in `directory` (created 0700, files 0600, hashed file names)
 * and in memory only as offsets. The store never follows a symlink, never
 * deletes a file it did not name, and never includes a path in an error/view.
 */
export class TaskInputStagingStore {
  readonly directory: string;
  private readonly receipts: InputReceipts;
  private owner?: DatabaseSync;
  private recoveryBlocked = false;
  private revocationFailed = false;
  private readonly maxActiveGroups: number;
  private readonly maxStagedBytes: number;
  private readonly ttlMs: number;
  private readonly newAttachmentRef: () => string;
  private readonly records = new Map<string, StagingRecord>();
  /** Last binding this exact authority object proved. A later recheck failure may only clear that subject. */
  private readonly lastBound = new WeakMap<TaskInputStagingAuthority, TaskInputStagingBinding>();

  constructor(options: TaskInputStagingOptions) {
    this.directory = resolve(options.directory);
    this.maxActiveGroups = options.maxActiveGroups ?? TASK_INPUT_STAGING_LIMITS.maxActiveGroups;
    this.maxStagedBytes = options.maxStagedBytes ?? TASK_INPUT_STAGING_LIMITS.maxStagedBytes;
    this.ttlMs = options.ttlMs ?? TASK_INPUT_STAGING_LIMITS.ttlMs;
    this.newAttachmentRef = options.newAttachmentRef
      ?? (() => "ia_" + randomBytes(16).toString("hex"));
    const pending = options.maxPendingReceipts ?? TASK_INPUT_STAGING_LIMITS.maxPendingReceipts;
    const archived = options.maxArchivedReceipts ?? TASK_INPUT_STAGING_LIMITS.maxArchivedReceipts;
    for (const n of [pending, archived, this.maxActiveGroups, this.maxStagedBytes, this.ttlMs]) {
      if (!Number.isSafeInteger(n) || n < 1) throw new BridgeError("protocol/args-invalid");
    }
    this.openDirectory();
    // Keep a stable, empty inode. Never unlink the lock, even after a crash.
    const lock = join(this.directory, ".owner.sqlite");
    const info = lstatSync(lock, { throwIfNoEntry: false });
    if (info && (!info.isFile() || info.nlink !== 1 || info.size !== 0)) {
      throw new Error("unexpected task input staging lock");
    }
    try {
      this.owner = new DatabaseSync(lock);
      this.owner.exec("PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE");
    } catch {
      this.owner?.close();
      throw new BridgeError("operation/conflict");
    }
    try {
      this.receipts = new InputReceipts(this.directory, pending, archived);
      try { this.recover(); } catch (error) { this.receipts.close(); throw error; }
    } catch (error) {
      this.owner.close();
      throw error;
    }
  }

  private assertOpen(): void {
    if (!this.owner) throw new BridgeError("operation/conflict");
    if (this.revocationFailed) throw new BridgeError("permission/denied");
  }

  private openDirectory(): void {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const info = lstatSync(this.directory);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error("task input staging directory must be a real directory");
    }
    chmodSync(this.directory, 0o700);
    if (process.platform !== "win32" && (lstatSync(this.directory).mode & 0o077) !== 0) {
      throw new Error("task input staging directory must be private");
    }
  }

  /**
   * Startup crash cleanup: every staging part left by a previous process is
   * dropped. Staging is not durable authority, so reopening never resumes it.
   * Returns counts only (no names or paths).
   */
  recover(): { removed: number; bytes: number } {
    this.assertOpen();
    if (this.records.size) throw new BridgeError("operation/conflict");
    this.recoveryBlocked = true;
    let removed = 0;
    let bytes = 0;
    for (const name of readdirSync(this.directory)) {
      if (!PART_FILE.test(name)) continue;
      const path = join(this.directory, name);
      const info = lstatSync(path);
      if (info.isSymbolicLink() || !info.isFile()) {
        throw new Error("unexpected task input staging entry");
      }
      try { unlinkSync(path); } catch {
        // Keep read-only lookup available. No new groups until a complete sweep succeeds.
        return { removed, bytes };
      }
      bytes += info.size;
      removed += 1;
    }
    try { this.receipts.recovered(); } catch { return { removed, bytes }; }
    this.recoveryBlocked = false;
    return { removed, bytes };
  }

  private filePath(key: string): string {
    return join(this.directory, `ti_${key}.part`);
  }

  private releaseBytes(record: StagingRecord): boolean {
    if (record.bytesReleased) return true;
    try {
      unlinkSync(this.filePath(record.key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        record.cleanupPending = true;
        try { this.receipts.cleanup(record.key, false); } catch { /* Keep the reservation on storage failure. */ }
        return false;
      }
    }
    try { this.receipts.cleanup(record.key, true); } catch {
      record.cleanupPending = true;
      return false;
    }
    record.cleanupPending = false;
    record.bytesReleased = true;
    if (record.state === "consumed") this.records.delete(record.key);
    return true;
  }

  private dropRecord(key: string): boolean {
    const record = this.records.get(key);
    if (!record) return false;
    // Revoke access immediately. An unlink failure still reserves the entire group.
    record.state = "failed";
    return this.releaseBytes(record) && this.records.delete(key);
  }

  /** Drop every group past its deadline. Returned count is diagnostic only. */
  expire(now: number): number {
    let dropped = 0;
    for (const [key, record] of [...this.records]) {
      if (!record.cleanupPending && now < record.expiresAt) continue;
      if (record.state === "consumed") {
        // Consumed is a final receipt: the TTL releases its bytes and quota slot but must
        // not erase the answer to a lost-response query by the original three ids.
        this.releaseBytes(record);
        continue;
      }
      if (this.dropRecord(key)) dropped += 1;
    }
    return dropped;
  }

  /** Drop only the records of one proven binding (this authority's own failure, never another subject). */
  private dropBinding(binding: TaskInputStagingBinding): number {
    let dropped = 0;
    for (const [key, record] of [...this.records]) {
      if (sameBinding(record.binding, binding) && this.dropRecord(key)) dropped += 1;
    }
    return dropped;
  }

  /** Clear all staging for one account (called by the host's revocation path). */
  revokeAccount(accountId: string): number {
    this.assertOpen();
    this.markRevoked(accountId);
    let dropped = 0;
    for (const [key, record] of [...this.records]) {
      if (record.binding.accountId === accountId && this.dropRecord(key)) dropped += 1;
    }
    return dropped;
  }

  /** Clear every staging group (host stop / policy change). */
  revokeAll(): number {
    this.assertOpen();
    this.markRevoked();
    return this.clearParts();
  }

  private markRevoked(accountId?: string): void {
    try { this.receipts.revoke(accountId); } catch {
      // A failed durable deny must not leave the old owner serving apparently valid receipts.
      this.revocationFailed = true;
      throw new BridgeError("internal/bridge-error");
    }
  }

  private clearParts(): number {
    let dropped = 0;
    for (const key of this.records.keys()) if (this.dropRecord(key)) dropped += 1;
    return dropped;
  }

  /**
   * Process one `task/input/chunk` request.
   *
   * The request must already be the D2 wire payload (no scope in it). The
   * caller passes the current authority snapshot separately. Every exit path
   * either returns a parser-valid {@link BotTaskInputChunkResponseWire} or
   * throws a BridgeError after dropping this reference's staging.
   */
  chunk(authority: TaskInputStagingAuthority, raw: unknown): BotTaskInputChunkResponseWire {
    this.assertOpen();
    if (this.recoveryBlocked) throw new BridgeError("operation/conflict");
    let bound: TaskInputStagingBinding;
    try {
      bound = { ...authority.recheck() };
    } catch (error) {
      // A connection-level recheck failure belongs to this caller only. Clearing every subject's
      // staging would let one failed connection destroy another account's bytes. If this same
      // authority object proved a binding before, drop only that subject; a fresh authority
      // object proves nothing and clears nothing.
      const prior = this.lastBound.get(authority);
      if (prior) this.dropBinding(prior);
      throw error;
    }
    this.lastBound.set(authority, { ...bound });
    const now = authority.now();
    this.expire(now);
    const request = parseBotTaskInputChunkRequest(raw);
    if (!request) throw new BridgeError("protocol/args-invalid", "task/input/chunk arguments are invalid");
    this.assertRequestBinding(bound, request);
    const reference = authority.reference(request.referenceId);
    if (!reference) throw new BridgeError("permission/denied");
    this.assertReference(bound, reference, request);
    if (!Number.isSafeInteger(now) || !Number.isSafeInteger(reference.expiresAt) || now >= reference.expiresAt) throw new BridgeError("resource/not-found");

    const key = stagingKey(bound, request.referenceId);
    let record = this.records.get(key);
    if (record?.cleanupPending) throw new BridgeError("resource/not-found");
    const data = Buffer.from(request.data, "base64");
    this.assertOpen();

    try {
      if (record === undefined) {
        if (this.receipts.occupied(key)) throw new BridgeError("resource/not-found");
        this.receipts.checkCapacity(1);
        this.checkQuota(bound, request.bytes);
        record = {
          key, binding: { ...bound }, reference: { ...reference }, state: "staging", nextOffset: 0,
          createdAt: now, expiresAt: Math.min(now + this.ttlMs, reference.expiresAt),
        };
        this.records.set(key, record);
        this.createPart(key);
      } else if (record.bytesReleased) {
        // Bytes are gone: a replay can no longer be compared, and the receipt must survive.
        throw new BridgeError("resource/not-found");
      } else if (record.reference.digest !== request.digest || record.reference.bytes !== request.bytes
        || record.reference.name !== reference.name || record.reference.mime !== reference.mime
        || record.reference.expiresAt !== reference.expiresAt) {
        throw new BridgeError("permission/denied");
      }

      if (request.offset > record.nextOffset) {
        throw new BridgeError("protocol/args-invalid", "offset is beyond the contiguous prefix");
      }
      if (request.offset < record.nextOffset) {
        const existing = this.readWindow(key, request.offset, data.length);
        if (!existing.equals(data)) throw new BridgeError("file/conflict", "replayed chunk differs from accepted bytes");
        const replayed = this.receipt(record);
        this.recheckUnchanged(authority, bound);
        return replayed;
      }

      // request.offset === record.nextOffset
      if (record.state !== "staging") throw new BridgeError("permission/denied");
      this.writePart(key, record.nextOffset, data);
      record.nextOffset += data.length;

      if (record.nextOffset === record.reference.bytes) {
        const actual = this.fullDigest(key);
        if (actual !== record.reference.digest) {
          this.dropRecord(key);
          throw new BridgeError("file/conflict", "task input digest mismatch", { reason: "digest_mismatch" });
        }
        record.state = "verified";
        record.attachmentRef = this.newAttachmentRef();
        if (!validToken(record.attachmentRef)) throw new BridgeError("internal/bridge-error");
      }

      const response = this.receipt(record);
      this.recheckUnchanged(authority, bound);
      return response;
    } catch (error) {
      // Any failed chunk (authority change, conflict, digest, capacity is not here) clears this
      // reference's staging so a retry starts from zero and no partial bytes survive. A consumed
      // record is a final command receipt: a bad replay is rejected without erasing it.
      if (record?.state !== "consumed") this.dropRecord(key);
      if (error instanceof BridgeError) throw error;
      throw new BridgeError("internal/bridge-error");
    }
  }

  /**
   * Record that the host accepted the original target message command carrying
   * these exact `BotTaskInputAttachmentWire` entries. This is the only path
   * that produces `consumed` fields; `verified` alone never does.
   */
  associateCommand(authority: TaskInputStagingAuthority, input: TaskInputCommandAssociation): readonly TaskInputStagingRecordView[] {
    return this.recordCommand(authority, input, true);
  }

  /** Before crossing the host boundary. Only the first durable reservation permits one dispatch. */
  prepareCommand(authority: TaskInputStagingAuthority, input: TaskInputCommandAssociation): void {
    this.recordCommand(authority, input, false);
  }

  private recordCommand(authority: TaskInputStagingAuthority, input: TaskInputCommandAssociation, accepted: boolean) {
    this.assertOpen();
    const bound = { ...authority.recheck() };
    this.validateQuery(bound, input);
    if (!accepted && !durableScope(bound)) throw new BridgeError("permission/denied");
    const attachments = parseBotTaskInputAttachments(input.attachments);
    if (!attachments || attachments.reduce((sum, a) => sum + a.bytes, 0) > BOT_TASK_EXPORT_MAX_BYTES) {
      throw new BridgeError("protocol/args-invalid");
    }
    const prior = this.receipts.lookup(bound, input);
    if (prior.length) {
      if (!accepted || prior.length !== attachments.length || prior.some((r, i) => r.metadata !== attachmentKey(attachments[i]!))) {
        throw new BridgeError("operation/conflict");
      }
      if (prior[0]!.evidence === "associated") {
        const replay = this.commandReceipts(authority, input);
        this.recheckUnchanged(authority, bound);
        return replay;
      }
    }
    const batch = attachments.map(attachment => {
      const record = this.records.get(stagingKey(bound, attachment.referenceId));
      if (!record || record.state !== "verified" || !this.matchesAttachment(record, attachment)) {
        throw new BridgeError(record?.state === "consumed" ? "operation/conflict" : "permission/denied");
      }
      const ref = authority.reference(attachment.referenceId);
      if (!ref) throw new BridgeError("permission/denied");
      this.assertReference(bound, ref, attachment);
      if (ref.name !== attachment.name || ref.mime !== attachment.mime || ref.expiresAt !== record.reference.expiresAt
        || this.fullDigest(record.key) !== attachment.digest) throw new BridgeError("file/conflict");
      return record;
    });
    this.recheckUnchanged(authority, bound);
    const now = authority.now();
    if (!Number.isSafeInteger(now) || batch.some(r => this.records.get(r.key) !== r || r.state !== "verified" || now >= r.expiresAt)) {
      throw new BridgeError("resource/not-found");
    }
    try {
      if (!prior.length) this.receipts.reserve(bound, input, attachments, batch.map(r => r.key), now);
      if (!accepted) return [];
      this.receipts.associate(bound, input, now);
    } catch (error) {
      if (error instanceof BridgeError) throw error;
      throw new BridgeError("internal/bridge-error");
    }
    for (const record of batch) {
      record.state = "consumed";
      record.consumedCommandId = input.commandId;
      record.consumedRequestId = input.requestId;
      record.consumedAt = now;
    }
    return batch.map(record => this.view(record));
  }

  private validateQuery(bound: TaskInputStagingBinding, q: Omit<TaskInputCommandAssociation, "attachments">) {
    if (!validToken(q.taskId) || !Number.isSafeInteger(q.bindingRevision) || q.bindingRevision < 1
      || q.taskId !== bound.taskId || q.bindingRevision !== bound.bindingRevision) throw new BridgeError("permission/denied");
    if (!validToken(q.commandId) || !validToken(q.requestId)) throw new BridgeError("protocol/args-invalid");
  }

  /** Missing or pending evidence means unknown, never permission to retry. */
  receiptEvidence(authority: TaskInputStagingAuthority, query: Omit<TaskInputCommandAssociation, "attachments">): readonly InputEvidence[] {
    this.assertOpen();
    const bound = { ...authority.recheck() };
    this.validateQuery(bound, query);
    const rows = this.receipts.lookup(bound, query);
    this.recheckUnchanged(authority, bound);
    return rows.map(({ metadata, ...row }) => row);
  }

  commandReceipts(authority: TaskInputStagingAuthority, query: Omit<TaskInputCommandAssociation, "attachments">): readonly TaskInputStagingRecordView[] {
    this.assertOpen();
    const bound = { ...authority.recheck() };
    this.validateQuery(bound, query);
    const rows = this.receipts.lookup(bound, query);
    const views = rows.flatMap(row => {
      if (row.associatedAt === null) return [];
      const record = this.records.get(stagingKey(bound, row.referenceId));
      if (record?.state === "consumed") return [this.view(record)];
      // Names are never persisted. Recover display metadata only if the exact original reference is still available.
      const ref = authority.reference(row.referenceId);
      const known = ref && attachmentKey({ ...ref, attachmentRef: row.attachmentRef }) === row.metadata;
      return [{ referenceId: row.referenceId, attachmentRef: row.attachmentRef, state: "consumed" as const,
        bytes: row.bytes, nextOffset: row.bytes, digest: row.digest, consumedAt: row.associatedAt,
        consumedCommandId: query.commandId, consumedRequestId: query.requestId, name: known ? ref.name : "",
        ...(known && ref.mime ? { mime: ref.mime } : {}) }];
    });
    this.recheckUnchanged(authority, bound);
    return views;
  }

  /** Path-free diagnostic read of one staging record (null when it does not exist). */
  inspect(authority: TaskInputStagingAuthority, referenceId: string): TaskInputStagingRecordView | null {
    this.assertOpen();
    const bound = authority.recheck();
    const record = this.records.get(stagingKey(bound, referenceId));
    return record === undefined || record.state === "failed" ? null : this.view(record);
  }

  /** Dispose of the in-process state and its staging files (idempotent). */
  dispose(): void {
    if (!this.owner) return;
    this.clearParts();
    this.receipts.close();
    this.owner.close();
    this.owner = undefined;
    const incomplete = this.recoveryBlocked || this.records.size > 0;
    this.records.clear();
    if (incomplete) throw new BridgeError("internal/bridge-error");
  }

  private assertRequestBinding(bound: TaskInputStagingBinding, request: { taskId: string; bindingRevision: number }): void {
    if (request.taskId !== bound.taskId || request.bindingRevision !== bound.bindingRevision) {
      throw new BridgeError("permission/denied");
    }
  }

  private assertReference(
    bound: TaskInputStagingBinding, reference: TaskInputStagingReference,
    request: { referenceId: string; digest: string; bytes: number },
  ): void {
    if (reference.referenceId !== request.referenceId || reference.digest !== request.digest
      || reference.bytes !== request.bytes || reference.destinationTaskId !== bound.taskId
      || reference.destinationBindingRevision !== bound.bindingRevision || reference.spaceId !== bound.spaceId
      || !HEX64.test(reference.digest) || !validToken(reference.referenceId)
      || typeof reference.name !== "string" || reference.name.length < 1 || reference.name.length > 256) {
      throw new BridgeError("permission/denied");
    }
  }

  private checkQuota(bound: TaskInputStagingBinding, bytes: number): void {
    const live = [...this.records.values()].filter(record => !record.bytesReleased);
    const mine = live.filter(record => quotaPair(record.binding) === quotaPair(bound));
    const reserved = live.reduce((sum, record) => sum + record.reference.bytes, 0);
    if (live.length >= this.maxActiveGroups || mine.length >= this.maxActiveGroups
      || reserved + bytes > this.maxStagedBytes) {
      throw new BridgeError("transport/rate-limited");
    }
  }

  private createPart(key: string): void {
    const fd = openSync(this.filePath(key), "wx", 0o600);
    closeSync(fd);
  }

  private writePart(key: string, offset: number, data: Buffer): void {
    const fd = this.openPart(key, constants.O_RDWR);
    try {
      const written = writeSync(fd, data, 0, data.length, offset);
      if (written !== data.length) throw new BridgeError("internal/bridge-error");
    } finally {
      closeSync(fd);
    }
  }

  private readWindow(key: string, offset: number, length: number): Buffer {
    return this.readPart(key).subarray(offset, offset + length);
  }

  private fullDigest(key: string): string {
    return createHash("sha256").update(this.readPart(key)).digest("hex");
  }

  private openPart(key: string, flags: number): number {
    try {
      const path = this.filePath(key);
      if (!lstatSync(path).isFile()) throw new BridgeError("file/conflict");
      const fd = openSync(path, flags | (constants.O_NOFOLLOW ?? 0));
      try {
        const info = fstatSync(fd);
        if (!info.isFile() || info.nlink !== 1 || info.size > BOT_TASK_EXPORT_MAX_BYTES) throw new BridgeError("file/conflict");
        return fd;
      } catch (error) { closeSync(fd); throw error; }
    } catch { throw new BridgeError("file/conflict"); }
  }

  private readPart(key: string): Buffer {
    const fd = this.openPart(key, constants.O_RDONLY);
    try { return readFileSync(fd); } finally { closeSync(fd); }
  }

  private receipt(record: StagingRecord): BotTaskInputChunkResponseWire {
    const value: BotTaskInputChunkResponseWire = record.state === "staging"
      ? { nextOffset: record.nextOffset, verified: false }
      : { nextOffset: record.nextOffset, verified: true, attachmentRef: record.attachmentRef as string };
    const parsed = parseBotTaskInputChunkResponse(value);
    if (!parsed) throw new BridgeError("internal/bridge-error");
    return parsed;
  }

  private recheckUnchanged(authority: TaskInputStagingAuthority, bound: TaskInputStagingBinding): void {
    this.assertOpen();
    if (!sameBinding(authority.recheck(), bound)) throw new BridgeError("permission/denied");
  }

  private matchesAttachment(record: StagingRecord, attachment: BotTaskInputAttachmentWire): boolean {
    return attachment.referenceId === record.reference.referenceId
      && attachment.attachmentRef === record.attachmentRef
      && attachment.digest === record.reference.digest
      && attachment.bytes === record.reference.bytes
      && attachment.name === record.reference.name
      && attachment.mime === record.reference.mime;
  }

  private view(record: StagingRecord): TaskInputStagingRecordView {
    return {
      referenceId: record.reference.referenceId,
      state: record.state,
      nextOffset: record.nextOffset,
      bytes: record.reference.bytes,
      digest: record.reference.digest,
      name: record.reference.name,
      ...(record.reference.mime === undefined ? {} : { mime: record.reference.mime }),
      ...(record.attachmentRef === undefined ? {} : { attachmentRef: record.attachmentRef }),
      ...(record.consumedCommandId === undefined ? {} : { consumedCommandId: record.consumedCommandId }),
      ...(record.consumedRequestId === undefined ? {} : { consumedRequestId: record.consumedRequestId }),
      ...(record.consumedAt === undefined ? {} : { consumedAt: record.consumedAt }),
    };
  }
}

/**
 * Host-side admission status. Reading the local public DSH interface proves a
 * route exists from `fileUploads.uploadStream` to a `file` prompt part, but it
 * does NOT prove the managed task host actually can call it, that a real
 * prompt accepts it, or that any model reads the bytes. Until those are shown
 * with a controlled host proof this stays `unavailable`; `verified` must never
 * be reported as consumed from this status.
 */
export const TASK_INPUT_HOST_ADMISSION = Object.freeze({
  status: "unavailable" as const,
  reason: "host-attachment-path-unproven",
  evidence: Object.freeze({
    transportValidation: "proven-by-adapter",
    acceptance: "interface-read-only-not-run",
    inputInclusion: "interface-read-only-not-run",
    actualReading: "unproven",
  }),
});
