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
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeSync,
} from "node:fs";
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
  /** Adapter-local lifetime from first chunk. */
  ttlMs: 120_000,
});

/** Smallest binding the authority callback must re-read and return on every call. */
export interface TaskInputStagingBinding {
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
  /** Position in the first accepted attachment array; frozen at consumption. */
  associationIndex?: number;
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
  return a.platformId === b.platformId && a.accountId === b.accountId && a.nodeId === b.nodeId
    && a.botId === b.botId && a.spaceId === b.spaceId && a.taskId === b.taskId
    && a.sessionId === b.sessionId && a.bindingRevision === b.bindingRevision;
}

/** Stable private key: the digest names the file; no plain identifier reaches the path. */
function stagingKey(binding: TaskInputStagingBinding, referenceId: string): string {
  return createHash("sha256").update(JSON.stringify([
    binding.platformId, binding.accountId, binding.nodeId, binding.botId,
    binding.spaceId, binding.taskId, binding.sessionId, binding.bindingRevision, referenceId,
  ]), "utf8").digest("hex");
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
  private owner?: DatabaseSync;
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
      this.recover();
    } catch (error) {
      this.owner.close();
      throw error;
    }
  }

  private assertOpen(): void {
    if (!this.owner) throw new BridgeError("operation/conflict");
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
    let removed = 0;
    let bytes = 0;
    for (const name of readdirSync(this.directory)) {
      if (!PART_FILE.test(name)) continue;
      const path = join(this.directory, name);
      const info = lstatSync(path);
      if (info.isSymbolicLink() || !info.isFile()) {
        throw new Error("unexpected task input staging entry");
      }
      bytes += info.size;
      unlinkSync(path);
      removed += 1;
    }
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
        return false;
      }
    }
    record.cleanupPending = false;
    record.bytesReleased = true;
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
    let dropped = 0;
    for (const [key, record] of [...this.records]) {
      if (record.binding.accountId === accountId && this.dropRecord(key)) dropped += 1;
    }
    return dropped;
  }

  /** Clear every staging group (host stop / policy change). */
  revokeAll(): number {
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
    if (now >= reference.expiresAt) throw new BridgeError("resource/not-found");

    const key = stagingKey(bound, request.referenceId);
    let record = this.records.get(key);
    if (record?.cleanupPending) throw new BridgeError("resource/not-found");
    const data = Buffer.from(request.data, "base64");
    this.assertOpen();

    try {
      if (record === undefined) {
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
      } else if (record.reference.digest !== request.digest || record.reference.bytes !== request.bytes) {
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
      throw error;
    }
  }

  /**
   * Record that the host accepted the original target message command carrying
   * these exact `BotTaskInputAttachmentWire` entries. This is the only path
   * that produces `consumed` fields; `verified` alone never does.
   */
  associateCommand(authority: TaskInputStagingAuthority, input: TaskInputCommandAssociation): readonly TaskInputStagingRecordView[] {
    this.assertOpen();
    const bound = { ...authority.recheck() };
    if (input.taskId !== bound.taskId || input.bindingRevision !== bound.bindingRevision
      || !validToken(input.commandId) || !validToken(input.requestId)) {
      throw new BridgeError("permission/denied");
    }
    const attachments = parseBotTaskInputAttachments(input.attachments);
    if (!attachments) throw new BridgeError("protocol/args-invalid");
    // Validate the complete batch before committing any receipt. A replay may
    // neither omit previously associated references nor add new ones.
    const prior = [...this.records.values()].filter(r => r.state === "consumed" && sameBinding(r.binding, bound)
      && r.consumedCommandId === input.commandId && r.consumedRequestId === input.requestId);
    if (prior.length && prior.length !== attachments.length) throw new BridgeError("operation/conflict");
    const batch = attachments.map(attachment => {
      const record = this.records.get(stagingKey(bound, attachment.referenceId));
      if (!record || record.state === "failed" || !this.matchesAttachment(record, attachment)) throw new BridgeError("permission/denied");
      if (prior.length || record.state === "consumed") {
        if (!prior.includes(record)) throw new BridgeError("operation/conflict");
        return record;
      }
      const ref = authority.reference(attachment.referenceId);
      if (record.state !== "verified" || !ref) throw new BridgeError("permission/denied");
      this.assertReference(bound, ref, attachment);
      if (ref.name !== attachment.name || ref.mime !== attachment.mime || ref.expiresAt !== record.reference.expiresAt
        || this.fullDigest(record.key) !== attachment.digest) throw new BridgeError("file/conflict");
      return record;
    });
    // The accepted attachment array freezes both the set and its order. A replay must name the
    // same set in exactly the same order; a reordered replay is a conflict, not a new ordering.
    if (prior.length && !batch.every((record, index) => record.associationIndex === index)) {
      throw new BridgeError("operation/conflict");
    }
    this.recheckUnchanged(authority, bound);
    const now = authority.now();
    if (batch.some(r => this.records.get(r.key) !== r || r.state === "failed")) throw new BridgeError("resource/not-found");
    // Expiry gates only the first association. A replay of the frozen set returns the same receipts.
    if (!prior.length && batch.some(r => now >= r.expiresAt)) throw new BridgeError("resource/not-found");
    if (!prior.length) batch.forEach((record, index) => {
      record.state = "consumed";
      record.consumedCommandId = input.commandId;
      record.consumedRequestId = input.requestId;
      record.consumedAt = now;
      record.associationIndex = index;
    });
    return batch.map(record => this.view(record));
  }

  /** A miss is unknown, never evidence of non-delivery or permission to resend. */
  commandReceipts(
    authority: TaskInputStagingAuthority,
    query: { readonly taskId: string; readonly bindingRevision: number; readonly commandId: string; readonly requestId: string },
  ): readonly TaskInputStagingRecordView[] {
    this.assertOpen();
    const bound = authority.recheck();
    if (query.taskId !== bound.taskId || query.bindingRevision !== bound.bindingRevision) throw new BridgeError("permission/denied");
    if (!validToken(query.commandId) || !validToken(query.requestId)) throw new BridgeError("protocol/args-invalid");
    const hits: StagingRecord[] = [];
    for (const record of this.records.values()) {
      if (record.state === "consumed" && sameBinding(record.binding, bound) && record.consumedCommandId === query.commandId && record.consumedRequestId === query.requestId) hits.push(record);
    }
    // Return the frozen association order regardless of record insertion order.
    return hits.sort((a, b) => (a.associationIndex ?? Number.MAX_SAFE_INTEGER) - (b.associationIndex ?? Number.MAX_SAFE_INTEGER))
      .map(record => this.view(record));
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
    this.revokeAll();
    this.owner.close();
    this.owner = undefined;
    const incomplete = this.records.size > 0;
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
    const fd = openSync(this.filePath(key), "r+");
    try {
      const written = writeSync(fd, data, 0, data.length, offset);
      if (written !== data.length) throw new BridgeError("internal/bridge-error");
    } finally {
      closeSync(fd);
    }
  }

  private readWindow(key: string, offset: number, length: number): Buffer {
    return readFileSync(this.filePath(key)).subarray(offset, offset + length);
  }

  private fullDigest(key: string): string {
    return createHash("sha256").update(readFileSync(this.filePath(key))).digest("hex");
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
