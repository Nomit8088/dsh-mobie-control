import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes, type Hash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, rm, unlink } from "node:fs/promises";
import { basename, isAbsolute, join, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  BOT_ALLOWED_ATTACHMENT_MIME_TYPES,
  BOT_DEFAULT_LIMITS,
  BotError,
  base64Decode,
  base64Encode,
  type BotAttachmentAbortArgs,
  type BotAttachmentBeginArgs,
  type BotAttachmentChunkArgs,
  type BotAttachmentCommitArgs,
  type BotAttachmentRef,
  type BotDeliverableChunk,
  type BotDeliverableReadArgs,
  type BotDeliverableSummary,
} from "@dsh-mobile/protocol";

const SAFE_SCOPE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SAFE_ARTIFACT_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
const NO_FOLLOW = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
const downloadPath = (id: string, name: string) => `downloads/${`${id}_${name}`.slice(0, 220)}`;

export interface BotSandboxScope {
  readonly botId: string;
  readonly accountId: string;
}

export interface BotSandboxLimits {
  readonly maxAttachmentBytes: number;
  readonly maxUserSandboxBytes: number;
  readonly stagingTtlMs: number;
  readonly maxAttachmentChunkBytes: number;
  readonly maxDeliverableChunkBytes: number;
  readonly allowedMimeTypes: readonly string[];
}

export const DEFAULT_BOT_SANDBOX_LIMITS: BotSandboxLimits = {
  maxAttachmentBytes: BOT_DEFAULT_LIMITS.maxAttachmentBytes,
  maxUserSandboxBytes: BOT_DEFAULT_LIMITS.maxUserSandboxBytes,
  stagingTtlMs: BOT_DEFAULT_LIMITS.attachmentStagingTtlMs,
  maxAttachmentChunkBytes: BOT_DEFAULT_LIMITS.maxAttachmentChunkBytes,
  maxDeliverableChunkBytes: BOT_DEFAULT_LIMITS.maxDeliverableChunkBytes,
  allowedMimeTypes: BOT_ALLOWED_ATTACHMENT_MIME_TYPES,
};

interface StagingSession {
  readonly uploadId: string;
  readonly botId: string;
  readonly accountId: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly totalBytes: number;
  readonly expectedSha256?: string;
  readonly stagingRelPath: string;
  readonly stagingAbsPath: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly hash: Hash;
  nextSeq: number;
  receivedBytes: number;
}

interface StoredArtifactMeta {
  readonly id: string;
  readonly botId: string;
  readonly accountId: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly createdAt: number;
  /** Optional confined sandbox relative path (e.g. `downloads/<id>_<safeName>`). Defaults to `deliverables/<id>.bin`. */
  readonly relPath?: string;
}

function isContained(rootReal: string, candidate: string): boolean {
  const rel = relative(rootReal, candidate);
  return rel === "" || (!rel.startsWith("..") && rel !== ".." && !isAbsolute(rel));
}

function assertSafeScopeId(value: string, label: string): void {
  if (!SAFE_SCOPE_ID_RE.test(value) || value === "." || value === ".." || value.includes("..")) {
    throw new BotError("deliverable/forbidden", `invalid sandbox ${label}`);
  }
}

export function sanitizeFileName(raw: string): string {
  // Normalize Windows & POSIX path separators before taking basename so `..\..\evil.txt`
  // or `../evil.txt` can never smuggle directory components into sandbox filenames.
  const normalized = String(raw ?? "").replaceAll("\\", "/");
  const base = basename(normalized)
    .replace(/[\u0000-\u001f\u007f/\\]/g, "_")
    .replace(/^\.+/, "")
    .trim();
  if (!base || base === "." || base === "..") {
    throw new BotError("protocol/args-invalid", "invalid fileName");
  }
  return base.slice(0, 200);
}

/**
 * Walks segment-by-segment from `rootReal` using `lstat` on every component to
 * reject symbolic links (both intermediate directories and leaf entries) and
 * confirms `realpath` containment. Mirrors `packages/dsh-mobile-bridge/src/workspace-review.ts`.
 */
export async function resolveConfinedSandboxPath(
  rootReal: string,
  relPath: string,
  options: { allowEmpty?: boolean; allowMissingLeaf?: boolean } = {},
): Promise<{ absPath: string; stats: Awaited<ReturnType<typeof lstat>> | null }> {
  if (typeof relPath !== "string") {
    throw new BotError("deliverable/forbidden", "path must be a string");
  }
  if (relPath === "") {
    if (!options.allowEmpty) {
      throw new BotError("deliverable/forbidden", "empty relative path not permitted");
    }
    const stats = await lstat(rootReal).catch(() => null);
    if (!stats || stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new BotError("deliverable/forbidden", "sandbox root is not a real directory");
    }
    return { absPath: rootReal, stats };
  }

  if (
    relPath.startsWith("/") ||
    relPath.endsWith("/") ||
    relPath.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(relPath)
  ) {
    throw new BotError("deliverable/forbidden", "disallowed characters in sandbox path");
  }

  const segments = relPath.split("/");
  let current = rootReal;

  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]!;
    if (segment === "" || segment === "." || segment === "..") {
      throw new BotError("deliverable/forbidden", "path traversal segment rejected");
    }
    const next = join(current, segment);
    let stats: Awaited<ReturnType<typeof lstat>>;
    try {
      stats = await lstat(next);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT" && options.allowMissingLeaf && i === segments.length - 1) {
        const parentReal = await realpath(current).catch(() => {
          throw new BotError("deliverable/forbidden", "sandbox parent inaccessible");
        });
        if (!isContained(rootReal, parentReal)) {
          throw new BotError("deliverable/forbidden", "path escapes sandbox root");
        }
        const candidate = join(parentReal, segment);
        if (!isContained(rootReal, candidate)) {
          throw new BotError("deliverable/forbidden", "path escapes sandbox root");
        }
        return { absPath: candidate, stats: null };
      }
      throw new BotError("deliverable/not-found", "sandbox file not found");
    }

    if (stats.isSymbolicLink()) {
      throw new BotError("deliverable/forbidden", "symbolic links are not permitted in sandbox");
    }
    if (i < segments.length - 1 && !stats.isDirectory()) {
      throw new BotError("deliverable/not-found", "intermediate sandbox segment is not a directory");
    }
    current = next;
  }

  const targetReal = await realpath(current).catch(() => {
    throw new BotError("deliverable/not-found");
  });
  if (!isContained(rootReal, targetReal)) {
    throw new BotError("deliverable/forbidden", "path escapes sandbox root");
  }
  const finalStats = await lstat(targetReal).catch(() => {
    throw new BotError("deliverable/not-found");
  });
  if (finalStats.isSymbolicLink()) {
    throw new BotError("deliverable/forbidden", "symbolic links are not permitted in sandbox");
  }
  return { absPath: targetReal, stats: finalStats };
}

async function readConfinedFileSlice(
  absPath: string,
  offset: number,
  length: number,
  maxBytes: number,
): Promise<{ totalBytes: number; slice: Buffer }> {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(absPath, constants.O_RDONLY | NO_FOLLOW);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ELOOP") {
      throw new BotError("deliverable/forbidden", "symbolic links are not permitted");
    }
    if (code === "ENOENT") {
      throw new BotError("deliverable/not-found");
    }
    throw new BotError("internal/error", "failed to open sandbox file");
  }

  try {
    const stats = await handle.stat();
    if (!stats.isFile()) {
      throw new BotError("deliverable/forbidden", "target is not a regular file");
    }
    if (stats.size > maxBytes) {
      throw new BotError("attachment/too-large", "sandbox file exceeds size limit");
    }
    if (offset < 0 || offset > stats.size || length < 0) {
      throw new BotError("deliverable/invalid-range", "invalid byte range");
    }
    const toRead = Math.min(length, stats.size - offset);
    if (toRead === 0) {
      return { totalBytes: stats.size, slice: Buffer.alloc(0) };
    }
    const buf = Buffer.allocUnsafe(toRead);
    let readTotal = 0;
    while (readTotal < toRead) {
      const { bytesRead } = await handle.read(buf, readTotal, toRead - readTotal, offset + readTotal);
      if (bytesRead === 0) break;
      readTotal += bytesRead;
    }
    return { totalBytes: stats.size, slice: buf.subarray(0, readTotal) };
  } finally {
    await handle.close().catch(() => {});
  }
}

async function writeConfinedExclusive(absPath: string, data: Uint8Array | string): Promise<void> {
  const buf = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(
      absPath,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | NO_FOLLOW,
      0o600,
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ELOOP") throw new BotError("deliverable/forbidden", "symbolic link rejected");
    if (code === "EEXIST") throw new BotError("attachment/conflict", "target file already exists");
    throw new BotError("internal/error", "failed to create sandbox file");
  }
  try {
    const st = await handle.stat();
    if (!st.isFile()) throw new BotError("deliverable/forbidden", "target is not a regular file");
    await handle.writeFile(buf);
  } finally {
    await handle.close().catch(() => {});
  }
}

async function appendConfinedExisting(absPath: string, chunk: Uint8Array): Promise<void> {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(absPath, constants.O_WRONLY | constants.O_APPEND | NO_FOLLOW);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ELOOP") throw new BotError("deliverable/forbidden", "symbolic link rejected");
    if (code === "ENOENT") throw new BotError("attachment/not-found");
    throw new BotError("internal/error", "failed to append staging chunk");
  }
  try {
    const st = await handle.stat();
    if (!st.isFile()) throw new BotError("deliverable/forbidden", "staging file is not a regular file");
    await handle.write(chunk, 0, chunk.length);
  } finally {
    await handle.close().catch(() => {});
  }
}

/**
 * Per-(botId, accountId) isolated filesystem sandbox under:
 *   `<dataDir>/bots/<botId>/users/<accountId>/{staging,attachments,deliverables,downloads}`
 */
export class BotSandboxFs {
  readonly #dataDir: string;
  readonly #limits: BotSandboxLimits;
  readonly #staging = new Map<string, StagingSession>();
  readonly #registration = new AsyncLocalStorage<(meta: StoredArtifactMeta) => void>();

  constructor(dataDir: string, limits: Partial<BotSandboxLimits> = {}) {
    this.#dataDir = dataDir;
    this.#limits = {
      ...DEFAULT_BOT_SANDBOX_LIMITS,
      ...limits,
      allowedMimeTypes: limits.allowedMimeTypes ?? DEFAULT_BOT_SANDBOX_LIMITS.allowedMimeTypes,
    };
  }

  get limits(): BotSandboxLimits {
    return this.#limits;
  }

  private stagingKey(scope: BotSandboxScope, uploadId: string): string {
    return `${scope.botId}\0${scope.accountId}\0${uploadId}`;
  }

  async ensureUserRoot(scope: BotSandboxScope): Promise<string> {
    assertSafeScopeId(scope.botId, "botId");
    assertSafeScopeId(scope.accountId, "accountId");
    await mkdir(this.#dataDir, { recursive: true });
    const dataRootReal = await realpath(this.#dataDir);

    const segments = ["bots", scope.botId, "users", scope.accountId];
    let current = dataRootReal;
    for (const seg of segments) {
      const next = join(current, seg);
      const st = await lstat(next).catch(() => null);
      if (st) {
        if (st.isSymbolicLink() || !st.isDirectory()) {
          throw new BotError("deliverable/forbidden", "sandbox directory hierarchy compromised by symlink");
        }
      } else {
        await mkdir(next, { mode: 0o700 });
      }
      current = next;
    }

    const userRootReal = await realpath(current);
    if (!isContained(dataRootReal, userRootReal)) {
      throw new BotError("deliverable/forbidden", "user sandbox root escaped dataDir");
    }

    for (const sub of ["staging", "attachments", "deliverables", "downloads"] as const) {
      const subPath = join(userRootReal, sub);
      const st = await lstat(subPath).catch(() => null);
      if (st) {
        if (st.isSymbolicLink() || !st.isDirectory()) {
          throw new BotError("deliverable/forbidden", `sandbox subdir ${sub} is not a real directory`);
        }
      } else {
        await mkdir(subPath, { mode: 0o700 });
      }
    }

    return userRootReal;
  }

  /**
   * Computes total regular-file bytes inside a user's artifact sandbox directories
   * (`staging`, `attachments`, `deliverables`, `downloads`) without following any symlinks.
   * Excludes Chromium's `browser-profile/` cache directory so browser metadata does not
   * skew attachment/download storage quotas (while `purgeUserData` still wipes everything).
   */
  async getUserUsageBytes(scope: BotSandboxScope): Promise<number> {
    const userRoot = await this.ensureUserRoot(scope);
    let total = 0;

    const walk = async (dir: string): Promise<void> => {
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const full = join(dir, entry.name);
        const st = await lstat(full).catch(() => null);
        if (!st || st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
          await walk(full);
        } else if (st.isFile()) {
          total += st.size;
        }
      }
    };

    for (const sub of ["staging", "attachments", "deliverables", "downloads"] as const) {
      const subDir = join(userRoot, sub);
      const st = await lstat(subDir).catch(() => null);
      if (st && !st.isSymbolicLink() && st.isDirectory()) {
        await walk(subDir);
      }
    }
    return total;
  }

  /**
   * Confines and creates (if missing) a direct subdirectory under the user's sandbox root,
   * validating via `resolveConfinedSandboxPath` to reject any symlink or traversal escape.
   */
  async ensureConfinedSubdir(scope: BotSandboxScope, relDir: string): Promise<string> {
    const userRoot = await this.ensureUserRoot(scope);
    const resolved = await resolveConfinedSandboxPath(userRoot, relDir, { allowMissingLeaf: true });
    if (resolved.stats) {
      if (resolved.stats.isSymbolicLink() || !resolved.stats.isDirectory()) {
        throw new BotError("deliverable/forbidden", `sandbox subdirectory "${relDir}" is not a real directory`);
      }
      return resolved.absPath;
    }
    await mkdir(resolved.absPath, { mode: 0o700 });
    const confirmed = await resolveConfinedSandboxPath(userRoot, relDir);
    if (!confirmed.stats || confirmed.stats.isSymbolicLink() || !confirmed.stats.isDirectory()) {
      throw new BotError("deliverable/forbidden", `failed to verify sandbox subdirectory "${relDir}"`);
    }
    return confirmed.absPath;
  }

  /**
   * Confines and creates an account-level subdirectory under `<dataDir>/accounts/<accountId>/<relDir>`,
   * kept outside every Bot's artifact directories (`bots/<botId>/users/<accountId>/`).
   */
  async ensureAccountConfinedSubdir(accountId: string, relDir: string): Promise<string> {
    assertSafeScopeId(accountId, "accountId");
    await mkdir(this.#dataDir, { recursive: true });
    const dataRootReal = await realpath(this.#dataDir);

    let current = dataRootReal;
    for (const seg of ["accounts", accountId]) {
      const next = join(current, seg);
      const st = await lstat(next).catch(() => null);
      if (st) {
        if (st.isSymbolicLink() || !st.isDirectory()) {
          throw new BotError("deliverable/forbidden", "account directory hierarchy compromised by symlink");
        }
      } else {
        await mkdir(next, { mode: 0o700 });
      }
      current = next;
    }

    const accountRootReal = await realpath(current);
    if (!isContained(dataRootReal, accountRootReal)) {
      throw new BotError("deliverable/forbidden", "account sandbox root escaped dataDir");
    }

    const segments = relDir.split("/").filter(Boolean);
    let relCurrent = "";
    for (const segment of segments) {
      relCurrent = relCurrent ? `${relCurrent}/${segment}` : segment;
      const resolved = await resolveConfinedSandboxPath(accountRootReal, relCurrent, { allowMissingLeaf: true });
      if (resolved.stats) {
        if (resolved.stats.isSymbolicLink() || !resolved.stats.isDirectory()) {
          throw new BotError("deliverable/forbidden", `account subdirectory "${relCurrent}" is not a real directory`);
        }
      } else {
        await mkdir(resolved.absPath, { mode: 0o700 });
      }
    }

    const confirmed = await resolveConfinedSandboxPath(accountRootReal, relDir);
    if (!confirmed.stats || confirmed.stats.isSymbolicLink() || !confirmed.stats.isDirectory()) {
      throw new BotError("deliverable/forbidden", `failed to verify account subdirectory "${relDir}"`);
    }
    return confirmed.absPath;
  }

  /**
   * Reads a file relative to the user's sandbox root using segment-by-segment `lstat` +
   * `realpath` containment + `O_NOFOLLOW` + `fstat`. Rejects traversal & symlink escapes.
   */
  async readConfinedUserFile(
    scope: BotSandboxScope,
    relPath: string,
    maxBytes = this.#limits.maxAttachmentBytes,
  ): Promise<Buffer> {
    const userRoot = await this.ensureUserRoot(scope);
    const resolved = await resolveConfinedSandboxPath(userRoot, relPath);
    if (!resolved.stats || !resolved.stats.isFile()) {
      throw new BotError("deliverable/not-found");
    }
    const { slice } = await readConfinedFileSlice(resolved.absPath, 0, Number(resolved.stats.size), maxBytes);
    return slice;
  }

  async cleanupExpiredStaging(now = Date.now()): Promise<number> {
    let cleaned = 0;
    for (const [key, session] of this.#staging.entries()) {
      if (now >= session.expiresAt) {
        this.#staging.delete(key);
        await unlink(session.stagingAbsPath).catch(() => {});
        cleaned++;
      }
    }
    return cleaned;
  }

  // -------------------------------------------------------------------------
  // Chunked attachment upload lifecycle
  // -------------------------------------------------------------------------

  async beginAttachmentUpload(
    scope: BotSandboxScope,
    args: BotAttachmentBeginArgs,
    now = Date.now(),
  ): Promise<{ uploadId: string; expiresAt: number; maxChunkBytes: number }> {
    await this.cleanupExpiredStaging(now);

    if (!this.#limits.allowedMimeTypes.includes(args.mimeType)) {
      throw new BotError("attachment/mime-not-allowed", `MIME type "${args.mimeType}" is not allowed`);
    }
    if (args.totalBytes <= 0 || args.totalBytes > this.#limits.maxAttachmentBytes) {
      throw new BotError("attachment/too-large", `attachment exceeds ${this.#limits.maxAttachmentBytes} bytes`);
    }

    const key = this.stagingKey(scope, args.uploadId);
    if (this.#staging.has(key)) {
      throw new BotError("attachment/conflict", `uploadId "${args.uploadId}" is already active`);
    }

    const fileName = sanitizeFileName(args.fileName);
    const userRoot = await this.ensureUserRoot(scope);
    const usedBytes = await this.getUserUsageBytes(scope);
    if (usedBytes + args.totalBytes > this.#limits.maxUserSandboxBytes) {
      throw new BotError("attachment/quota-exceeded", "user sandbox storage quota exceeded", {
        usedBytes,
        requestedBytes: args.totalBytes,
        limitBytes: this.#limits.maxUserSandboxBytes,
      });
    }

    const stagingFileName = `stg_${randomBytes(12).toString("hex")}.part`;
    const stagingRelPath = `staging/${stagingFileName}`;
    const resolved = await resolveConfinedSandboxPath(userRoot, stagingRelPath, {
      allowMissingLeaf: true,
    });
    await writeConfinedExclusive(resolved.absPath, new Uint8Array(0));

    const expiresAt = now + this.#limits.stagingTtlMs;
    this.#staging.set(key, {
      uploadId: args.uploadId,
      botId: scope.botId,
      accountId: scope.accountId,
      fileName,
      mimeType: args.mimeType,
      totalBytes: args.totalBytes,
      expectedSha256: args.sha256,
      stagingRelPath,
      stagingAbsPath: resolved.absPath,
      createdAt: now,
      expiresAt,
      hash: createHash("sha256"),
      nextSeq: 0,
      receivedBytes: 0,
    });

    return {
      uploadId: args.uploadId,
      expiresAt,
      maxChunkBytes: this.#limits.maxAttachmentChunkBytes,
    };
  }

  async appendAttachmentChunk(
    scope: BotSandboxScope,
    args: BotAttachmentChunkArgs,
    now = Date.now(),
  ): Promise<{ uploadId: string; nextSeq: number; receivedBytes: number }> {
    const key = this.stagingKey(scope, args.uploadId);
    const session = this.#staging.get(key);
    if (!session) {
      throw new BotError("attachment/not-found");
    }
    if (now >= session.expiresAt) {
      this.#staging.delete(key);
      await unlink(session.stagingAbsPath).catch(() => {});
      throw new BotError("attachment/expired");
    }
    if (args.seq !== session.nextSeq) {
      throw new BotError(
        "attachment/invalid-chunk",
        `expected chunk seq ${session.nextSeq}, received ${args.seq}`,
      );
    }

    let decoded: Uint8Array;
    try {
      decoded = base64Decode(args.data);
    } catch {
      throw new BotError("attachment/invalid-chunk", "chunk data is not canonical base64");
    }
    if (decoded.length === 0 || decoded.length > this.#limits.maxAttachmentChunkBytes) {
      throw new BotError("attachment/too-large", "chunk exceeds maximum chunk size");
    }
    if (session.receivedBytes + decoded.length > session.totalBytes) {
      throw new BotError("attachment/too-large", "received bytes exceed declared totalBytes");
    }

    const userRoot = await this.ensureUserRoot(scope);
    const resolved = await resolveConfinedSandboxPath(userRoot, session.stagingRelPath);
    await appendConfinedExisting(resolved.absPath, decoded);
    session.hash.update(decoded);
    session.receivedBytes += decoded.length;
    session.nextSeq += 1;

    return {
      uploadId: session.uploadId,
      nextSeq: session.nextSeq,
      receivedBytes: session.receivedBytes,
    };
  }

  async commitAttachmentUpload(
    scope: BotSandboxScope,
    args: BotAttachmentCommitArgs,
    now = Date.now(),
  ): Promise<BotAttachmentRef> {
    const key = this.stagingKey(scope, args.uploadId);
    const session = this.#staging.get(key);
    if (!session) {
      throw new BotError("attachment/not-found");
    }
    if (now >= session.expiresAt) {
      this.#staging.delete(key);
      await unlink(session.stagingAbsPath).catch(() => {});
      throw new BotError("attachment/expired");
    }
    if (session.receivedBytes !== session.totalBytes) {
      throw new BotError(
        "attachment/invalid-chunk",
        `incomplete upload: received ${session.receivedBytes} of ${session.totalBytes} bytes`,
      );
    }

    const digest = session.hash.digest("hex");
    const expected = args.sha256 ?? session.expectedSha256;
    if (expected && expected !== digest) {
      this.#staging.delete(key);
      await unlink(session.stagingAbsPath).catch(() => {});
      throw new BotError("attachment/invalid-chunk", "attachment sha256 digest mismatch");
    }

    const userRoot = await this.ensureUserRoot(scope);
    const stagedResolved = await resolveConfinedSandboxPath(userRoot, session.stagingRelPath);
    if (!stagedResolved.stats?.isFile()) {
      this.#staging.delete(key);
      throw new BotError("attachment/not-found");
    }

    const attachmentId = `att_${randomBytes(12).toString("base64url")}`;
    const targetBin = await resolveConfinedSandboxPath(userRoot, `attachments/${attachmentId}.bin`, {
      allowMissingLeaf: true,
    });
    const targetMeta = await resolveConfinedSandboxPath(userRoot, `attachments/${attachmentId}.meta.json`, {
      allowMissingLeaf: true,
    });

    const meta: StoredArtifactMeta = {
      id: attachmentId,
      botId: scope.botId,
      accountId: scope.accountId,
      fileName: session.fileName,
      mimeType: session.mimeType,
      bytes: session.totalBytes,
      sha256: digest,
      createdAt: now,
    };

    await rename(stagedResolved.absPath, targetBin.absPath);
    await writeConfinedExclusive(targetMeta.absPath, JSON.stringify(meta));
    this.#staging.delete(key);

    return {
      attachmentId,
      fileName: meta.fileName,
      mimeType: meta.mimeType,
      bytes: meta.bytes,
      sha256: meta.sha256,
    };
  }

  async abortAttachmentUpload(scope: BotSandboxScope, args: BotAttachmentAbortArgs): Promise<void> {
    const key = this.stagingKey(scope, args.uploadId);
    const session = this.#staging.get(key);
    if (!session) return;
    this.#staging.delete(key);
    await unlink(session.stagingAbsPath).catch(() => {});
  }

  async readAttachment(
    scope: BotSandboxScope,
    attachmentId: string,
  ): Promise<{ ref: BotAttachmentRef; data: Buffer }> {
    if (!SAFE_ARTIFACT_ID_RE.test(attachmentId)) {
      throw new BotError("attachment/not-found");
    }
    const userRoot = await this.ensureUserRoot(scope);
    const metaResolved = await resolveConfinedSandboxPath(userRoot, `attachments/${attachmentId}.meta.json`).catch(
      () => {
        throw new BotError("attachment/not-found");
      },
    );
    const { slice: metaBytes } = await readConfinedFileSlice(metaResolved.absPath, 0, 64 * 1024, 64 * 1024);
    const meta = JSON.parse(metaBytes.toString("utf8")) as StoredArtifactMeta;
    if (meta.botId !== scope.botId || meta.accountId !== scope.accountId) {
      throw new BotError("permission/denied", "attachment does not belong to current user scope");
    }
    const binResolved = await resolveConfinedSandboxPath(userRoot, `attachments/${attachmentId}.bin`).catch(() => {
      throw new BotError("attachment/not-found");
    });
    const { slice: data } = await readConfinedFileSlice(
      binResolved.absPath,
      0,
      meta.bytes,
      this.#limits.maxAttachmentBytes,
    );
    return {
      ref: {
        attachmentId: meta.id,
        fileName: meta.fileName,
        mimeType: meta.mimeType,
        bytes: meta.bytes,
        sha256: meta.sha256,
      },
      data,
    };
  }

  // -------------------------------------------------------------------------
  // Deliverables (write inside user sandbox + authenticated chunked read)
  // -------------------------------------------------------------------------

  /** Only a file created by this execution can back its result, even for concurrent calls in one turn. */
  async captureDeliverable<T>(scope: BotSandboxScope, execute: () => T): Promise<{
    result: Awaited<T>; file?: BotDeliverableSummary; relPath?: string;
  }> {
    const created: StoredArtifactMeta[] = [];
    const result = await this.#registration.run(meta => created.push(meta), execute);
    const meta = created[0];
    if (created.length !== 1 || !meta || meta.botId !== scope.botId || meta.accountId !== scope.accountId) return { result };
    const { id, fileName, bytes, mimeType, sha256, createdAt, relPath } = meta;
    return { result, file: { deliverableId: id, fileName, bytes, mimeType, sha256, createdAt }, relPath };
  }

  /** Work inspections never create directories or accept a path from the metadata or client. */
  async readVerifiedDeliverable(scope: BotSandboxScope, file: BotDeliverableSummary, download: boolean): Promise<Buffer> {
    assertSafeScopeId(scope.botId, "botId");
    assertSafeScopeId(scope.accountId, "accountId");
    const { deliverableId: id, fileName, mimeType, bytes, sha256, createdAt } = file;
    if (!/^dlv_[\w-]{16}$/.test(id) || sanitizeFileName(fileName) !== fileName || !Number.isSafeInteger(bytes)
      || bytes <= 0 || bytes > this.#limits.maxAttachmentBytes) throw new BotError("deliverable/forbidden");
    const root = await realpath(this.#dataDir);
    const base = `bots/${scope.botId}/users/${scope.accountId}/`;
    const read = async (path: string, max: number) => {
      const { absPath, stats } = await resolveConfinedSandboxPath(root, base + path);
      if (!stats?.isFile() || stats.nlink !== 1 || stats.size > max) throw new BotError("deliverable/forbidden");
      const data = await readConfinedFileSlice(absPath, 0, max, max);
      if (data.slice.length !== data.totalBytes || data.totalBytes !== stats.size) throw new BotError("deliverable/forbidden");
      return data.slice;
    };
    const relPath = download ? downloadPath(id, fileName) : undefined;
    const meta = JSON.parse((await read(`deliverables/${id}.meta.json`, 64 * 1024)).toString("utf8"));
    if (!isDeepStrictEqual(meta, { id, botId: scope.botId, accountId: scope.accountId, fileName, mimeType, bytes, sha256,
      createdAt, ...(relPath && { relPath }) })) throw new BotError("deliverable/forbidden");
    const data = await read(relPath ?? `deliverables/${id}.bin`, bytes);
    if (data.length !== bytes || createHash("sha256").update(data).digest("hex") !== sha256) throw new BotError("deliverable/forbidden");
    return data;
  }

  async registerDeliverable(
    scope: BotSandboxScope,
    input: { fileName: string; mimeType: string; data: Uint8Array | Buffer; now?: number },
  ): Promise<BotDeliverableSummary> {
    const now = input.now ?? Date.now();
    const buf = Buffer.from(input.data);
    if (buf.length > this.#limits.maxAttachmentBytes) {
      throw new BotError("attachment/too-large", "deliverable exceeds single-file limit");
    }
    const fileName = sanitizeFileName(input.fileName);
    const userRoot = await this.ensureUserRoot(scope);
    const usedBytes = await this.getUserUsageBytes(scope);
    if (usedBytes + buf.length > this.#limits.maxUserSandboxBytes) {
      throw new BotError("attachment/quota-exceeded", "user sandbox storage quota exceeded");
    }

    const deliverableId = `dlv_${randomBytes(12).toString("base64url")}`;
    const sha256 = createHash("sha256").update(buf).digest("hex");
    const binTarget = await resolveConfinedSandboxPath(userRoot, `deliverables/${deliverableId}.bin`, {
      allowMissingLeaf: true,
    });
    const metaTarget = await resolveConfinedSandboxPath(userRoot, `deliverables/${deliverableId}.meta.json`, {
      allowMissingLeaf: true,
    });

    const meta: StoredArtifactMeta = {
      id: deliverableId,
      botId: scope.botId,
      accountId: scope.accountId,
      fileName,
      mimeType: input.mimeType,
      bytes: buf.length,
      sha256,
      createdAt: now,
    };

    await writeConfinedExclusive(binTarget.absPath, buf);
    await writeConfinedExclusive(metaTarget.absPath, JSON.stringify(meta));
    this.#registration.getStore()?.(meta);

    return {
      deliverableId,
      fileName,
      mimeType: input.mimeType,
      bytes: buf.length,
      sha256,
      createdAt: now,
    };
  }

  /**
   * Writes a controlled browser download directly into `bots/<botId>/users/<accountId>/downloads/`
   * with strict filename sanitization, MIME whitelist, single-file size cap, and sandbox total
   * quota enforcement, and registers deliverable metadata for authenticated `bot/deliverable/read`.
   */
  async registerDownloadDeliverable(
    scope: BotSandboxScope,
    input: {
      fileName: string;
      mimeType: string;
      data: Uint8Array | Buffer;
      maxBytes?: number;
      allowedMimeTypes?: readonly string[];
      now?: number;
    },
  ): Promise<{ summary: BotDeliverableSummary; savedRelPath: string }> {
    const now = input.now ?? Date.now();
    const normalizedMime = input.mimeType.split(";", 1)[0]!.trim().toLowerCase();
    const allowedMimes = input.allowedMimeTypes ?? this.#limits.allowedMimeTypes;
    if (!allowedMimes.includes(normalizedMime)) {
      throw new BotError(
        "attachment/mime-not-allowed",
        `download MIME type "${normalizedMime || "unknown"}" is not allowed`,
      );
    }

    const buf = Buffer.from(input.data);
    const maxFileBytes = Math.min(input.maxBytes ?? this.#limits.maxAttachmentBytes, this.#limits.maxAttachmentBytes);
    if (buf.length > maxFileBytes) {
      throw new BotError("attachment/too-large", `download exceeds ${maxFileBytes} byte limit`, {
        bytes: buf.length,
        limitBytes: maxFileBytes,
      });
    }

    const fileName = sanitizeFileName(input.fileName);
    const userRoot = await this.ensureUserRoot(scope);
    const usedBytes = await this.getUserUsageBytes(scope);
    if (usedBytes + buf.length > this.#limits.maxUserSandboxBytes) {
      throw new BotError("attachment/quota-exceeded", "user sandbox storage quota exceeded", {
        usedBytes,
        requestedBytes: buf.length,
        limitBytes: this.#limits.maxUserSandboxBytes,
      });
    }

    const deliverableId = `dlv_${randomBytes(12).toString("base64url")}`;
    const sha256 = createHash("sha256").update(buf).digest("hex");
    const savedRelPath = downloadPath(deliverableId, fileName);

    const dlTarget = await resolveConfinedSandboxPath(userRoot, savedRelPath, {
      allowMissingLeaf: true,
    });
    const metaTarget = await resolveConfinedSandboxPath(userRoot, `deliverables/${deliverableId}.meta.json`, {
      allowMissingLeaf: true,
    });

    const meta: StoredArtifactMeta = {
      id: deliverableId,
      botId: scope.botId,
      accountId: scope.accountId,
      fileName,
      mimeType: normalizedMime,
      bytes: buf.length,
      sha256,
      createdAt: now,
      relPath: savedRelPath,
    };

    await writeConfinedExclusive(dlTarget.absPath, buf);
    await writeConfinedExclusive(metaTarget.absPath, JSON.stringify(meta));
    this.#registration.getStore()?.(meta);

    return {
      summary: {
        deliverableId,
        fileName,
        mimeType: normalizedMime,
        bytes: buf.length,
        sha256,
        createdAt: now,
      },
      savedRelPath,
    };
  }

  async getDeliverableSummary(
    scope: BotSandboxScope,
    deliverableId: string,
  ): Promise<BotDeliverableSummary | null> {
    if (!SAFE_ARTIFACT_ID_RE.test(deliverableId)) {
      return null;
    }
    const userRoot = await this.ensureUserRoot(scope);
    let metaResolved: { absPath: string; stats: Awaited<ReturnType<typeof lstat>> | null };
    try {
      metaResolved = await resolveConfinedSandboxPath(userRoot, `deliverables/${deliverableId}.meta.json`);
    } catch {
      return null;
    }
    const { slice: metaBytes } = await readConfinedFileSlice(metaResolved.absPath, 0, 64 * 1024, 64 * 1024);
    const meta = JSON.parse(metaBytes.toString("utf8")) as StoredArtifactMeta;
    if (meta.botId !== scope.botId || meta.accountId !== scope.accountId) {
      throw new BotError("deliverable/forbidden");
    }
    return {
      deliverableId: meta.id,
      fileName: meta.fileName,
      mimeType: meta.mimeType,
      bytes: meta.bytes,
      sha256: meta.sha256,
      createdAt: meta.createdAt,
    };
  }

  async readDeliverableChunk(
    scope: BotSandboxScope,
    args: BotDeliverableReadArgs,
  ): Promise<BotDeliverableChunk> {
    if (!SAFE_ARTIFACT_ID_RE.test(args.deliverableId)) {
      throw new BotError("deliverable/not-found");
    }
    const userRoot = await this.ensureUserRoot(scope);
    const metaResolved = await resolveConfinedSandboxPath(
      userRoot,
      `deliverables/${args.deliverableId}.meta.json`,
    );
    const { slice: metaBytes } = await readConfinedFileSlice(metaResolved.absPath, 0, 64 * 1024, 64 * 1024);
    const meta = JSON.parse(metaBytes.toString("utf8")) as StoredArtifactMeta;
    if (meta.botId !== scope.botId || meta.accountId !== scope.accountId) {
      throw new BotError("deliverable/forbidden");
    }

    const targetRelPath = meta.relPath ?? `deliverables/${args.deliverableId}.bin`;
    const binResolved = await resolveConfinedSandboxPath(userRoot, targetRelPath);
    const offset = args.offset ?? 0;
    const reqLen = args.length ?? this.#limits.maxDeliverableChunkBytes;
    if (reqLen <= 0 || reqLen > this.#limits.maxDeliverableChunkBytes) {
      throw new BotError("deliverable/invalid-range", "length exceeds chunk limit");
    }
    const { totalBytes, slice } = await readConfinedFileSlice(
      binResolved.absPath,
      offset,
      reqLen,
      this.#limits.maxAttachmentBytes,
    );
    const eof = offset + slice.length >= totalBytes;

    return {
      deliverableId: meta.id,
      fileName: meta.fileName,
      mimeType: meta.mimeType,
      bytes: totalBytes,
      sha256: meta.sha256,
      offset,
      length: slice.length,
      data: base64Encode(slice),
      eof,
    };
  }

  /**
   * Securely removes all sandbox directories and staging uploads for `(botId, accountId)`.
   * Never follows symlinks outside `<dataDir>`.
   */
  async purgeUserData(botId: string, accountId: string): Promise<void> {
    assertSafeScopeId(botId, "botId");
    assertSafeScopeId(accountId, "accountId");

    for (const [key, session] of this.#staging.entries()) {
      if (session.botId === botId && session.accountId === accountId) {
        this.#staging.delete(key);
        await unlink(session.stagingAbsPath).catch(() => {});
      }
    }

    const dataRootReal = await realpath(this.#dataDir).catch(() => null);
    if (!dataRootReal) return;

    const targetDir = join(dataRootReal, "bots", botId, "users", accountId);
    const st = await lstat(targetDir).catch(() => null);
    if (!st) return;
    if (st.isSymbolicLink()) {
      await unlink(targetDir).catch(() => {});
      return;
    }
    const targetReal = await realpath(targetDir).catch(() => null);
    if (!targetReal || !isContained(dataRootReal, targetReal)) {
      throw new BotError("deliverable/forbidden", "refusing to purge path outside dataDir");
    }
    await rm(targetReal, { recursive: true, force: true });
  }
}
