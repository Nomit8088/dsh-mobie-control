/**
 * Single durable authority for the bridge's platform state (work item 14/15).
 *
 * The whole point of this module is the **one commit unit**: the signed host
 * policy, the accumulated per-login revocations, the consumed control cursor,
 * the original `ControlOperation` results and the audit trail must all become
 * durable *together*, before any of it is published to memory or acknowledged
 * to the control plane. Splitting them (e.g. committing the policy but not the
 * result the ACK reports) is exactly the "persist failure publishes authz"
 * bug the acceptance checklist forbids.
 *
 * ## Durability boundary (read this before claiming "durable")
 *
 * The commit writes to a temp file in the same directory, then:
 *   1. `fsync(file)`         — the file *data* is flushed to the OS.
 *   2. `rename(temp, file)`  — atomic name swap (POSIX) / replace-on-move
 *                              (Windows `MoveFileEx` via libuv). Readers see
 *                              either the old or the new complete file.
 *   3. `fsync(parent dir)`   — the *directory entry* is flushed, so after a
 *                              crash the rename itself survives.
 *
 * Step 1 + 2 alone (`temp` + `rename`, which is all the legacy
 * `store.ts:BridgeStore.writeData` does) do **not** make the write durable:
 * without the file fsync the bytes can still sit in the page cache, and without
 * the directory fsync the rename can still be lost. Step 3 is best-effort only:
 * Windows Node can reject directory open or sync (`EISDIR`/`EPERM`), so
 * `durability.dirFsync` is `false` there and the honest boundary is
 * "file fsynced + atomic replace, directory-entry durability delegated to the
 * OS/volume". This module reports exactly which of the three it achieved via
 * `AuthorityStore.durability`, and callers must not describe a
 * `dirFsync:false` deployment as crash-durable across power loss.
 *
 * ## Rollback witness (why a lone snapshot file is not enough)
 *
 * A single JSON file cannot, by itself, distinguish "legitimate first boot" from
 * "the file was deleted / truncated / restored from an older backup". So every
 * commit also writes a small rollback witness (`<file>.witness`) that records the
 * commit generation plus the SHA-256 of the exact snapshot bytes. On load:
 *   - snapshot absent + witness absent  → genuine first boot (only then may we
 *     create an empty store, and we immediately persist the witness so a *later*
 *     absence is detectable);
 *   - snapshot absent + witness present  → **fail closed** (evidence a snapshot
 *     existed and is now gone);
 *   - snapshot present + witness absent  → **fail closed** (cannot prove the
 *     bytes are the ones we committed);
 *   - digest/generation/hostId disagree  → **fail closed** (tampered or a
 *     partial/mixed rollback of only one of the two files).
 *
 * Scope limit: if *both* the snapshot and the witness are rolled back together to
 * a consistent older pair, that is not detectable from local state alone — the
 * same A-05 boundary as the gateway's two-DB witness. Detecting that needs an
 * external monotonic anchor. A caller with independent, authenticated evidence
 * can supply its host-scoped minimumGeneration for startup validation. Production
 * recovery authorization requires that evidence and the other admission gates.
 *
 * ## What "a failed commit leaves things unchanged" actually means
 *
 * A failure **before** the atomic rename (`afterFileFsync`/`beforeRename`) leaves
 * both the previous in-memory `current` and the previous on-disk bytes untouched.
 * A failure **after** the rename (`afterRename`) is different: the new bytes are
 * already on disk, but the rollback witness was not advanced. We do not publish
 * to memory in that case, and we do **not** claim the old bytes survived — the
 * next `load()` fails closed on the witness mismatch instead. That is the honest
 * fence: post-rename failures are detected and refused, never silently accepted
 * as "nothing happened".
 *
 * Anything below the OS page cache (disk controller caches, `O_DIRECT`,
 * power-loss of the physical medium) is explicitly out of scope and untested
 * — Phase-B review A-05.
 */
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { dirname } from "node:path";
import {
  parseHostPolicySnapshot,
  parseLoginRevocation,
  parsePlatformSigned,
  type HostPolicySnapshot,
  type LoginRevocation,
  type PlatformSigned,
} from "@dsh-mobile/protocol";
import { samePlatformValue, validPlatformSessionState, type PlatformSessionState } from "./platform-session-state.ts";

export const AUTHORITY_SCHEMA_VERSION = 1;

export type AuthorityOperationStatus = "applied" | "blocked" | "failed" | "unknown";

/** A durable record of a control operation's original result (never re-derived). */
export interface AuthorityOperationResult {
  operationId: string;
  type: string;
  status: AuthorityOperationStatus;
  /** Set only when `applied` — the original target revision. */
  resultRevision: number | null;
  /** Durable consumed control cursor at the moment of the commit. */
  controlCursor: number;
  error: string | null;
  /** SHA-256 of the ACK result fields; replay must reproduce this exactly. */
  resultDigest: string;
  desiredRevision: number;
  at: number;
  /**
   * Optional SHA-256 of the original delivery content (policy/revocation/operation)
   * this result was derived from. Lets a reconciliation re-validate that the real
   * control-plane delivery still matches what was committed before installing a
   * snapshot. Absent on results written before this field existed (migration-safe).
   */
  deliveryDigest?: string;
  /** Digest of the exact signed proposal committed for a mode or owner assignment. */
  frozenPolicyDigest?: string;
  /** A terminal replacement for a consumed unknown ACK is awaiting confirmation. */
  reconcilesUnknown?: true;
}

export interface AuthorityAuditEntry {
  at: number;
  event: string;
  operationId?: string;
  detail?: unknown;
}

export interface AuthoritySnapshot {
  schemaVersion: typeof AUTHORITY_SCHEMA_VERSION;
  hostId: string;
  /** Current verified signed policy, or `null` before the first install. */
  policy: HostPolicySnapshot | null;
  policyRevision: number;
  /** Accumulated per-login revocations with retain-until high-water. */
  revokedLoginSessions: LoginRevocation[];
  /** Highest control cursor durably consumed. */
  controlCursor: number;
  /** Centre-confirmed restriction that still fences business admission. */
  pendingRestrictionRevision?: number;
  operationResults: Record<string, AuthorityOperationResult>;
  audit: AuthorityAuditEntry[];
  /**
   * Optional locally verified signed host-policy envelope that produced
   * `policy`/`policyRevision` (C-02). Persisting the exact signed bytes beside
   * the parsed payload lets a committed result bind to the immutable signed
   * pre-ACK snapshot, so an ACK can never reference a policy the host did not
   * durably record. Absent on stores written before this field existed
   * (migration-safe: old files load unchanged).
   */
  signedPolicy?: PlatformSigned<"host-policy">;
  /** Optional until the session catalog is first written by a coordinated runtime. */
  sessions?: PlatformSessionState;
}

export interface AuthorityDurability {
  fileFsync: boolean;
  atomicRename: boolean;
  dirFsync: boolean;
}

/** Rollback witness persisted beside the snapshot (see the file header). */
export interface AuthorityWitness {
  schemaVersion: 1;
  hostId: string;
  /** Monotonic commit generation (advances on every successful commit). */
  generation: number;
  /** SHA-256 (lowercase hex) of the exact serialized snapshot bytes. */
  digest: string;
}

function isNonNegInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function sha256HexText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export class AuthoritySchemaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthoritySchemaError";
  }
}

export class AuthorityCommitError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "AuthorityCommitError";
  }
}

/**
 * Durable JSON write shared by the authority and trust stores.
 *
 * temp file → fsync(file) → atomic rename → fsync(parent dir). Returns which
 * guarantees actually held on this platform (see the file header for why
 * `dirFsync` is `false` on Windows and why temp+rename alone is not durable).
 */
export function durableWriteFile(
  filePath: string,
  serialized: string,
  fault: AuthorityFaultPoints = {},
): AuthorityDurability {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  const handle = openSync(tmp, "wx", 0o600);
  let fd: number | undefined = handle;
  try {
    writeFileSync(fd, serialized, "utf8");
    fsyncSync(fd);
    fault.afterFileFsync?.();
    closeSync(fd);
    fd = undefined;
    fault.beforeRename?.();
    renameSync(tmp, filePath);
    fault.afterRename?.();
    fault.beforeDirFsync?.();
    const dirFsync = fsyncDir(dir);
    return { fileFsync: true, atomicRename: true, dirFsync };
  } catch (error) {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
    try {
      rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    throw new AuthorityCommitError("authority: durable commit failed", { cause: error });
  }
}

function fsyncDir(dir: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(dir, "r");
  } catch (error) {
    // Node on Windows cannot open a directory as a regular fsync handle.
    const code = (error as NodeJS.ErrnoException).code;
    if (process.platform === "win32" && (code === "EPERM" || code === "EISDIR")) return false;
    throw error;
  }
  try {
    fsyncSync(fd);
    return true;
  } catch (error) {
    if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM") return false;
    throw error;
  } finally {
    closeSync(fd);
  }
}

/** Fault injection used only by tests to simulate crashes between steps. */
export interface AuthorityFaultPoints {
  afterFileFsync?: () => void;
  beforeRename?: () => void;
  afterRename?: () => void;
  beforeDirFsync?: () => void;
}

export interface AuthorityStoreOptions {
  filePath: string;
  /** Rollback-witness path; defaults to `<filePath>.witness`. */
  witnessPath?: string;
  hostId: string;
  /** Latest authenticated floor from an independent, rollback-resistant source for this host.
   * The caller owns freshness and provenance. This store only consumes the value. */
  reserveGeneration?: (previous: number, next: number) => void;
  minimumGeneration?: Readonly<{ hostId: string; generation: number }>;
  /** Audit trail ring size. */
  maxAudit?: number;
  fault?: AuthorityFaultPoints;
  now?: () => number;
}

function emptySnapshot(hostId: string): AuthoritySnapshot {
  return {
    schemaVersion: AUTHORITY_SCHEMA_VERSION,
    hostId,
    policy: null,
    policyRevision: 0,
    revokedLoginSessions: [],
    controlCursor: 0,
    operationResults: {},
    audit: [],
  };
}

function clone(snapshot: AuthoritySnapshot): AuthoritySnapshot {
  return JSON.parse(JSON.stringify(snapshot)) as AuthoritySnapshot;
}

/**
 * Durable, single-commit authority store backed by one JSON file plus a rollback
 * witness.
 *
 * The in-memory `current` is only ever replaced *after* the durable write (and
 * witness write) succeeds. A failure before the atomic rename leaves both the
 * previous `current` and the previous on-disk file untouched; a failure after the
 * rename is detected by the witness on the next load and refused (see the file
 * header), so no caller can observe or ACK un-persisted state.
 */
export class AuthorityStore {
  readonly filePath: string;
  readonly witnessPath: string;
  durability: AuthorityDurability;
  private readonly hostId: string;
  private readonly maxAudit: number;
  private readonly fault: AuthorityFaultPoints;
  private readonly now: () => number;
  private data: AuthoritySnapshot;
  private loaded = false;
  /** Monotonic commit generation mirrored in the rollback witness. */
  private generation = 0;
  get commitGeneration(): number { return this.generation; }
  private readonly reserveGeneration: AuthorityStoreOptions["reserveGeneration"];
  private readonly policyListeners = new Set<() => void>();

  onPolicyChange(listener: () => void): () => void {
    this.policyListeners.add(listener);
    return () => { this.policyListeners.delete(listener); };
  }

  private notifyPolicyChange(): void {
    for (const listener of this.policyListeners) {
      try { listener(); } catch { /* durable authority is independent of WebSocket observers */ }
    }
  }
  /** Set by `load()` when the snapshot + witness were both absent (first boot). */
  freshBoot = false;
  /**
   * Set when the last durable commit failed. The on-disk state may be torn
   * (e.g. the snapshot renamed but the witness not advanced) or the process may
   * only hold a pre-commit view; either way continuing to authorize from the
   * stale in-memory authority is unsafe. Subsequent authorization (admission /
   * handshake) MUST fail closed while this is set, until an explicit reload
   * proves the persisted state is again consistent.
   */
  private unavailableReason: string | undefined;

  constructor(options: AuthorityStoreOptions) {
    this.reserveGeneration = options.reserveGeneration;
    this.filePath = options.filePath;
    this.witnessPath = options.witnessPath ?? `${options.filePath}.witness`;
    this.hostId = options.hostId;
    const floor = options.minimumGeneration;
    if (floor !== undefined) {
      if (!floor || floor.hostId !== this.hostId || !isNonNegInt(floor.generation)) {
        throw new AuthorityCommitError("authority: invalid host-scoped minimum generation");
      }
      this.generation = floor.generation;
    }
    this.maxAudit = options.maxAudit ?? 2000;
    this.fault = options.fault ?? {};
    this.now = options.now ?? Date.now;
    this.data = emptySnapshot(options.hostId);
    this.durability = { fileFsync: false, atomicRename: false, dirFsync: false };
  }

  get isLoaded(): boolean {
    return this.loaded;
  }

  get current(): AuthoritySnapshot {
    if (!this.loaded) throw new Error("authority: store not loaded");
    return this.data;
  }

  /**
   * Non-undefined when the last durable commit failed. Consumers that gate
   * authorization (admission gate, handshake) MUST treat this as
   * `authority/unavailable` rather than reading `current`/`effectivePolicy` and
   * authorizing from stale state. Cleared only by a successful `load()`/`reload()`.
   */
  get unavailable(): string | undefined {
    return this.unavailableReason;
  }

  /**
   * Load (or create) the authority file + rollback witness.
   *
   * A *future* schema version is rejected **before any write**, leaving the file
   * untouched. A missing/corrupt/partial snapshot, a missing or mismatched
   * witness, or a hostId mismatch is a hard error — never a silent fresh
   * bootstrap. An empty store is only created when BOTH the snapshot and the
   * witness are absent (genuine first boot), and the witness is persisted
   * immediately so a later absence is detectable.
   */
  load(options: { freshOk?: boolean } = {}): void {
    // Invalidate the previous view before doing I/O, including on explicit reload.
    this.loaded = false;
    this.freshBoot = false;
    this.unavailableReason = "authority: persisted state not verified";
    let text: string | undefined;
    try {
      text = readFileSync(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        const witness = this.readWitness();
        if (witness !== undefined) {
          throw new AuthorityCommitError("authority: snapshot missing but rollback witness present (possible loss/rollback)");
        }
        if (options.freshOk === false || this.generation > 0) throw new AuthorityCommitError("authority: missing on an initialized host");
        const initial = emptySnapshot(this.hostId);
        this.writeSnapshot(initial);
        this.data = initial;
        this.loaded = true;
        this.freshBoot = true;
        this.unavailableReason = undefined;
        return;
      }
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new AuthorityCommitError("authority: corrupt snapshot", { cause: error });
    }
    const snapshot = this.validateSnapshot(parsed);
    const witness = this.readWitness();
    if (witness === undefined) {
      throw new AuthorityCommitError("authority: snapshot present without a rollback witness");
    }
    if (witness.hostId !== this.hostId) {
      throw new AuthorityCommitError("authority: rollback witness hostId does not match this host");
    }
    if (witness.digest !== sha256HexText(text)) {
      throw new AuthorityCommitError("authority: rollback witness digest mismatch (tampered or partial rollback)");
    }
    if (witness.generation < this.generation) {
      throw new AuthorityCommitError("authority: rollback below observed generation");
    }
    this.generation = witness.generation;
    this.data = snapshot;
    this.freshBoot = false;
    this.loaded = true;
    this.unavailableReason = undefined;
  }

  /**
   * Strict full-shape validation. A snapshot that merely *looks* like the right
   * object (e.g. has a schemaVersion but is missing `operationResults`, or a
   * policy of the wrong shape) is rejected, so a truncated/partial file can never
   * be treated as a loaded authority.
   */
  private validateSnapshot(value: unknown): AuthoritySnapshot {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new AuthoritySchemaError("authority: snapshot is not an object");
    }
    const obj = value as Record<string, unknown>;
    const expected = ["audit", "controlCursor", "hostId", "operationResults", "policy", "policyRevision", "revokedLoginSessions", "schemaVersion"];
    const allowed = [...expected, "pendingRestrictionRevision", "sessions", "signedPolicy"].sort();
    const keys = Object.keys(obj).sort();
    if (keys.length < expected.length || keys.some((key) => !allowed.includes(key))) {
      throw new AuthoritySchemaError("authority: snapshot has unexpected or missing fields");
    }
    if (expected.some((key) => !keys.includes(key))) {
      throw new AuthoritySchemaError("authority: snapshot has unexpected or missing fields");
    }
    if (obj.schemaVersion !== AUTHORITY_SCHEMA_VERSION) {
      throw new AuthoritySchemaError(`authority: unsupported schema ${String(obj.schemaVersion)}`);
    }
    if (obj.hostId !== this.hostId) {
      throw new AuthoritySchemaError("authority: snapshot hostId does not match this host");
    }
    if (!isNonNegInt(obj.policyRevision)) throw new AuthoritySchemaError("authority: policyRevision invalid");
    if (!isNonNegInt(obj.controlCursor)) throw new AuthoritySchemaError("authority: controlCursor invalid");
    if (Object.hasOwn(obj, "pendingRestrictionRevision") && (!isNonNegInt(obj.pendingRestrictionRevision) || obj.pendingRestrictionRevision === 0)) {
      throw new AuthoritySchemaError("authority: pending restriction revision invalid");
    }
    if (obj.policy !== null && parseHostPolicySnapshot(obj.policy) === null) {
      throw new AuthoritySchemaError("authority: policy shape invalid");
    }
    if (obj.signedPolicy !== undefined) {
      const signed = parsePlatformSigned(obj.signedPolicy);
      if (signed === null || signed.purpose !== "host-policy") {
        throw new AuthoritySchemaError("authority: signedPolicy shape invalid");
      }
      if (signed.payload.hostId !== this.hostId || !samePlatformValue(signed.payload, obj.policy)) {
        throw new AuthoritySchemaError("authority: signedPolicy mismatches parsed policy");
      }
    }
    if (Object.hasOwn(obj, "sessions") && !validPlatformSessionState(obj.sessions, this.hostId)) {
      throw new AuthoritySchemaError("authority: session catalog or operation ledger invalid");
    }
    if (!Array.isArray(obj.revokedLoginSessions)) {
      throw new AuthoritySchemaError("authority: revokedLoginSessions is not an array");
    }
    for (const revocation of obj.revokedLoginSessions) {
      if (parseLoginRevocation(revocation) === null) throw new AuthoritySchemaError("authority: revocation shape invalid");
    }
    if (typeof obj.operationResults !== "object" || obj.operationResults === null || Array.isArray(obj.operationResults)) {
      throw new AuthoritySchemaError("authority: operationResults is not an object");
    }
    for (const [operationId, result] of Object.entries(obj.operationResults as Record<string, unknown>)) {
      this.validateOperationResult(operationId, result);
    }
    if (!Array.isArray(obj.audit)) throw new AuthoritySchemaError("authority: audit is not an array");
    for (const entry of obj.audit) this.validateAuditEntry(entry);
    return obj as unknown as AuthoritySnapshot;
  }

  private validateOperationResult(operationId: string, value: unknown): void {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new AuthoritySchemaError("authority: operation result is not an object");
    }
    const result = value as Record<string, unknown>;
    const statuses = ["applied", "blocked", "failed", "unknown"];
    if (result.operationId !== operationId) throw new AuthoritySchemaError("authority: operation result id mismatch");
    if (typeof result.type !== "string") throw new AuthoritySchemaError("authority: operation result type invalid");
    if (typeof result.status !== "string" || !statuses.includes(result.status)) {
      throw new AuthoritySchemaError("authority: operation result status invalid");
    }
    if (result.resultRevision !== null && !isNonNegInt(result.resultRevision)) {
      throw new AuthoritySchemaError("authority: operation result resultRevision invalid");
    }
    if (!isNonNegInt(result.controlCursor)) throw new AuthoritySchemaError("authority: operation result controlCursor invalid");
    if (result.error !== null && typeof result.error !== "string") {
      throw new AuthoritySchemaError("authority: operation result error invalid");
    }
    if (typeof result.resultDigest !== "string" || !/^[0-9a-f]{64}$/.test(result.resultDigest)) {
      throw new AuthoritySchemaError("authority: operation result resultDigest invalid");
    }
    if (!isNonNegInt(result.desiredRevision)) throw new AuthoritySchemaError("authority: operation result desiredRevision invalid");
    if (!isNonNegInt(result.at)) throw new AuthoritySchemaError("authority: operation result at invalid");
    if (Object.hasOwn(result, "reconcilesUnknown") && (result.reconcilesUnknown !== true || result.status === "unknown")) {
      throw new AuthoritySchemaError("authority: reconciliation marker invalid");
    }
    for (const key of ["deliveryDigest", "frozenPolicyDigest"]) {
      const digest = result[key];
      if (digest !== undefined && (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest))) {
        throw new AuthoritySchemaError(`authority: operation result ${key} invalid`);
      }
    }
  }

  private validateAuditEntry(value: unknown): void {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new AuthoritySchemaError("authority: audit entry is not an object");
    }
    const entry = value as Record<string, unknown>;
    if (!isNonNegInt(entry.at)) throw new AuthoritySchemaError("authority: audit entry at invalid");
    if (typeof entry.event !== "string") throw new AuthoritySchemaError("authority: audit entry event invalid");
    if (entry.operationId !== undefined && typeof entry.operationId !== "string") {
      throw new AuthoritySchemaError("authority: audit entry operationId invalid");
    }
  }

  /** Read the rollback witness, or `undefined` when it does not exist. */
  private readWitness(): AuthorityWitness | undefined {
    let text: string;
    try {
      text = readFileSync(this.witnessPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new AuthorityCommitError("authority: corrupt rollback witness", { cause: error });
    }
    if (typeof parsed !== "object" || parsed === null) {
      throw new AuthorityCommitError("authority: corrupt rollback witness");
    }
    const witness = parsed as Record<string, unknown>;
    if (witness.schemaVersion !== 1 || typeof witness.hostId !== "string"
      || !isNonNegInt(witness.generation) || typeof witness.digest !== "string"
      || !/^[0-9a-f]{64}$/.test(witness.digest)) {
      throw new AuthorityCommitError("authority: invalid rollback witness");
    }
    return { schemaVersion: 1, hostId: witness.hostId, generation: witness.generation, digest: witness.digest };
  }

  /** Ensure a fresh, empty authority file exists (first boot). */
  initializeFresh(): void {
    // Validate existing media on repeated initialization instead of resetting its high-water.
    this.load();
  }

  /**
   * All-or-nothing commit. `mutator` receives a *draft* clone; whatever it
   * mutates (or a replacement it returns) becomes the next snapshot only if the
   * durable write succeeds. On any failure the current state is unchanged and
   * the error propagates so the caller does **not** publish or ACK.
   */
  mutate(mutator: (draft: AuthoritySnapshot) => AuthoritySnapshot | void): AuthoritySnapshot {
    if (!this.loaded) throw new Error("authority: store not loaded");
    if (this.unavailableReason) throw new AuthorityCommitError("authority: reload required after failed commit");
    const draft = clone(this.data);
    const replaced = mutator(draft);
    const next = replaced ?? draft;
    if (next.audit.length > this.maxAudit) next.audit = next.audit.slice(next.audit.length - this.maxAudit);
    try {
      this.writeSnapshot(next);
    } catch (error) {
      // A failed durable commit means the persisted authority may be torn or the
      // in-memory view is now behind what an ACK could have implied. Fail closed:
      // record the fence so authorization stops trusting the stale snapshot until
      // an explicit reload proves persistence is consistent again.
      this.unavailableReason = error instanceof Error ? error.message : String(error);
      this.notifyPolicyChange();
      throw error;
    }
    // Only now is it safe to expose the new authority.
    const policyChanged = this.data.policy?.policyRevision !== next.policy?.policyRevision
      || this.data.pendingRestrictionRevision !== next.pendingRestrictionRevision;
    this.data = next;
    if (policyChanged) this.notifyPolicyChange();
    return next;
  }

  private writeSnapshot(snapshot: AuthoritySnapshot): void {
    const nextGeneration = this.generation + 1;
    if (!isNonNegInt(nextGeneration)) throw new AuthorityCommitError("authority: commit generation exhausted");
    this.reserveGeneration?.(this.generation, nextGeneration);
    const serialized = JSON.stringify(snapshot);
    // 1. durable snapshot (temp → fsync file → atomic rename → fsync dir).
    const snapshotWrite = durableWriteFile(this.filePath, serialized, this.fault);
    // 2. advance the rollback witness. A throw here (or a crash between the two
    //    writes) leaves the on-disk snapshot ahead of the witness; the next load
    //    then fails closed on the digest mismatch rather than publishing it.
    const witness: AuthorityWitness = { schemaVersion: 1, hostId: this.hostId, generation: nextGeneration, digest: sha256HexText(serialized) };
    const witnessWrite = durableWriteFile(this.witnessPath, JSON.stringify(witness), this.fault);
    this.durability = { ...snapshotWrite, dirFsync: snapshotWrite.dirFsync && witnessWrite.dirFsync };
    this.generation = nextGeneration;
  }

  // ---- convenience readers --------------------------------------------------

  operationResult(operationId: string): AuthorityOperationResult | undefined {
    return this.current.operationResults[operationId];
  }

  /** True when a still-possibly-valid revocation matches this login session. */
  loginRevoked(loginSessionId: string): boolean {
    return this.current.revokedLoginSessions.some((revocation) => revocation.loginSessionId === loginSessionId);
  }

  /**
   * The *effective* policy for an authorization decision: the last verified
   * signed snapshot with the separate accumulated revocation overlay folded in.
   *
   * The persisted `policy` stays exactly the last verified signed payload —
   * `decidePlatformPolicyInstall` must compare signed-to-signed, so we never
   * mutate the signed snapshot's `revokedLoginSessions` in place. Independent
   * login-revocation deliveries (and revocations carried by a snapshot) live in
   * `revokedLoginSessions`; folding them in here keeps offline handshake /
   * admission able to see a revocation immediately without corrupting the
   * same-revision install comparison.
   */
  effectivePolicy(): HostPolicySnapshot | null {
    const policy = this.current.policy;
    if (policy === null || this.current.pendingRestrictionRevision !== undefined) return null;
    const overlay = this.current.revokedLoginSessions;
    if (overlay.length === 0) return policy;
    // Deep-copy the signed revocation entries so folding the overlay never
    // mutates the pristine signed payload held in `policy`.
    const merged = policy.revokedLoginSessions.map((revocation) => ({ ...revocation }));
    for (const revocation of overlay) {
      const existing = merged.find(
        (r) => r.loginSessionId === revocation.loginSessionId && r.hostId === revocation.hostId,
      );
      if (existing) {
        if (revocation.retainUntil > existing.retainUntil) Object.assign(existing, revocation);
      } else {
        merged.push({ ...revocation });
      }
    }
    return { ...policy, revokedLoginSessions: merged };
  }

  /** A copy of the durability descriptor for reporting. */
  durabilityReport(): AuthorityDurability {
    return { ...this.durability };
  }

  /** Testing helper: force a reload from disk (crash/restart simulation). */
  reload(): void {
    this.loaded = false;
    this.load(this.options());
  }

  private options(): { freshOk: boolean } {
    return { freshOk: false };
  }
}
