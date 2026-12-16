/**
 * P4-D declared-deliverable export for `/mobile/bot-v2` (`task/export/list`, `task/export/chunk`).
 *
 * Coordinates come only from persisted `deliverables/presented` declarations resolved by
 * {@link FileService}; the node never supplies a path and never receives one. Every item is
 * classified in a fixed order (absent → unknown_workspace → out_of_workspace → type_denied →
 * too_large/absent) and only eligible items can be read.
 *
 * Containment does not trust the fs backend alone: the workspace root and the target are both
 * realpath'd here and the target must lie under the root, so an in-workspace symlink to an outside
 * file is `out_of_workspace`. Names matching sensitive patterns and paths crossing sensitive
 * directories inside the workspace (`.ssh`, `.git`, `.aws`, ...) are `type_denied`.
 *
 * Each chunk resolves the declaration once, pins the opaque source version before the window and
 * re-stats after it, so a file that changes mid-copy yields `file/conflict` instead of splicing two
 * versions. The eof chunk carries the SHA-256 of the whole file, streamed under the same pin and
 * cached per (session, source, version) so retries do not rehash.
 *
 * Output is validated with the shared protocol parsers before it leaves the Bridge; a value the
 * parsers reject fails closed with `file/unavailable`.
 */
import { createHash } from "node:crypto";
import { isAbsolute, relative, sep } from "node:path";
import {
  BOT_TASK_EXPORT_CHUNK_BYTES,
  BOT_TASK_EXPORT_MAX_BYTES,
  BOT_TASK_EXPORT_MAX_ITEMS,
  BridgeError,
  classifyBotTaskExportName,
  isBotTaskExportSensitivePath,
  parseBotTaskExportChunkResponse,
  parseBotTaskExportListResponse,
  type BotTaskExportChunkResponseWire,
  type BotTaskExportIneligibleReasonWire,
  type BotTaskExportItemWire,
  type BotTaskExportListResponseWire,
  type BotTaskExportSource,
} from "@dsh-mobile/protocol";
import { basenameOf, type DeclaredTarget, type FileScope, type FileService, type FsTargetLike } from "./files.ts";

export interface TaskExportChunkArgs {
  sessionId: string;
  source: BotTaskExportSource;
  sourceVersion: string;
  offset: number;
  length: number;
}

export interface TaskExportServiceOptions {
  /** Entries in the eof digest cache (default 64). */
  digestCacheSize?: number;
}

/** Same rules as the protocol's export name check: a display basename, never a path. */
const wireName = (v: string): boolean => v.length >= 1 && v.length <= 256 && !/[\\/\u0000-\u001f\u007f]/.test(v) && v !== "." && v !== "..";
const wireVersion = (v: unknown): v is string => typeof v === "string" && v.length >= 1 && v.length <= 256 && !/[\u0000-\u001f]/.test(v);

function safeName(raw: string): string {
  const cleaned = raw.replace(/[\\/\u0000-\u001f\u007f]/g, "_").slice(0, 256);
  return cleaned.length === 0 || cleaned === "." || cleaned === ".." ? "file" : cleaned;
}

/** `child` equals `root` or lies beneath it (same rule as dsh-fs-local `contains`). */
function under(root: string, child: string): string | undefined {
  const rel = relative(root, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel)) ? rel : undefined;
}

interface Evaluated {
  item: BotTaskExportItemWire;
  /** Present only for eligible items. */
  target?: FsTargetLike;
}

export class TaskExportService {
  readonly files: FileService;
  private readonly digestCacheSize: number;
  private readonly digests = new Map<string, string>();

  constructor(files: FileService, options: TaskExportServiceOptions = {}) {
    this.files = files;
    this.digestCacheSize = Math.max(1, options.digestCacheSize ?? 64);
  }

  async list(scope: FileScope, args: { taskId: string; sessionId: string }): Promise<BotTaskExportListResponseWire> {
    const check = () => scope.authorize?.(args.sessionId);
    const declared = await this.files.declaredTargets(scope, { sessionId: args.sessionId, maxItems: BOT_TASK_EXPORT_MAX_ITEMS });
    check();
    const rootReal = await this.realRoot(declared.rootPath);
    check();
    const items: BotTaskExportItemWire[] = [];
    for (const entry of declared.items) {
      const source = { seq: entry.seq, index: entry.index };
      items.push((await this.classify(source, basenameOf(entry.declaredPath), entry.resolved, rootReal)).item);
      check();
    }
    const value = { taskId: args.taskId, sessionId: args.sessionId, items, truncated: declared.truncated };
    const parsed = parseBotTaskExportListResponse(value);
    if (!parsed) throw new BridgeError("file/unavailable", "export list failed validation");
    return parsed;
  }

  async chunk(scope: FileScope, connectionKey: string, args: TaskExportChunkArgs): Promise<BotTaskExportChunkResponseWire> {
    const { sessionId, source, sourceVersion, offset, length } = args;
    if (!Number.isSafeInteger(offset) || offset < 0) throw new BridgeError("protocol/args-invalid", "offset must be a non-negative integer");
    if (!Number.isSafeInteger(length) || length <= 0 || length > BOT_TASK_EXPORT_CHUNK_BYTES) {
      throw new BridgeError("protocol/args-invalid", "length must be an integer in [1, " + BOT_TASK_EXPORT_CHUNK_BYTES + "]");
    }
    const check = () => scope.authorize?.(sessionId);
    const coordinates = { sessionId, target: { seq: source.seq, index: source.index } };
    return this.files.withReadSlot(scope, connectionKey, coordinates, async (signal) => {
      const step = () => { if (signal.aborted) throw new BridgeError("file/cancelled"); check(); };
      let resolved: DeclaredTarget & { declaredPath: string };
      try {
        resolved = await this.files.declaredTarget(scope, coordinates, signal);
      } catch (error) {
        step();
        if (error instanceof BridgeError && error.code === "file/not-found") throw error;
        throw new BridgeError("file/not-found");
      }
      step();
      const evaluated = await this.classify(source, basenameOf(resolved.declaredPath), resolved, await this.realRoot(resolved.rootPath));
      step();
      const { bytes, target } = this.requireEligible(evaluated, sourceVersion);
      if (offset > bytes) throw new BridgeError("protocol/args-invalid", "offset is past the end of the file");
      const take = Math.min(length, bytes - offset);
      let window: Uint8Array = new Uint8Array(0);
      if (take > 0) {
        window = await this.files.readWindow(target, { offset, length: take }, signal);
        step();
        if (window.byteLength !== take) throw new BridgeError("file/conflict");
      }
      // A write during the window keeps the pre-read stat; the post-read stat pins the bytes to one version.
      await this.confirmVersion(target, sourceVersion, bytes, signal);
      step();
      const eof = offset + take === bytes;
      const digest = eof ? await this.digest(target, sessionId, source, sourceVersion, bytes, signal, step) : undefined;
      const data = Buffer.from(window.buffer, window.byteOffset, window.byteLength).toString("base64");
      const value = { source: { seq: source.seq, index: source.index }, sourceVersion, offset, length: take, bytes, data, eof, ...(digest === undefined ? {} : { digest }) };
      const parsed = parseBotTaskExportChunkResponse(value);
      if (!parsed) throw new BridgeError("file/unavailable", "export chunk failed validation");
      return parsed;
    });
  }

  private async realRoot(rootPath: string | undefined): Promise<string | undefined> {
    if (rootPath === undefined) return undefined;
    try { return await this.files.realpathOf(rootPath); } catch { return undefined; }
  }

  /** Classify one resolved declaration in the contract order. Never throws for host conditions. */
  private async classify(source: BotTaskExportSource, declaredName: string, resolved: DeclaredTarget | undefined, rootReal: string | undefined): Promise<Evaluated> {
    const info = resolved?.info;
    if (!resolved || !info || info.type !== "file") {
      return { item: { source, name: safeName(declaredName || "file"), bytes: 0, eligible: false, reason: "absent" } };
    }
    const realName = basenameOf(resolved.path);
    const bytes = typeof info.size === "number" && Number.isSafeInteger(info.size) && info.size >= 0 ? info.size : undefined;
    const version = wireVersion(info.version) ? info.version : undefined;
    const classified = classifyBotTaskExportName(realName);
    const mime = "mime" in classified && wireName(realName) ? classified.mime : undefined;
    const base = {
      source,
      ...(version === undefined ? {} : { sourceVersion: version }),
      name: safeName(realName),
      bytes: bytes ?? 0,
      ...(mime === undefined ? {} : { mime }),
    };
    const ineligible = (reason: BotTaskExportIneligibleReasonWire): Evaluated => ({ item: { ...base, eligible: false, reason } });
    if (resolved.inWorkspace === undefined || rootReal === undefined) return ineligible("unknown_workspace");
    if (resolved.inWorkspace !== true) return ineligible("out_of_workspace");
    let targetReal: string;
    try { targetReal = await this.files.realpathOf(resolved.path); } catch { return ineligible("absent"); }
    const realRel = under(rootReal, targetReal);
    if (realRel === undefined) return ineligible("out_of_workspace");
    const shownRel = resolved.rootPath === undefined ? undefined : under(resolved.rootPath, resolved.path);
    // The displayed name and the real target's name must both pass, so `notes.md -> .env` is still denied.
    const realTargetDenied = "reason" in classifyBotTaskExportName(basenameOf(targetReal));
    if (mime === undefined || realTargetDenied
      || isBotTaskExportSensitivePath(realRel) || (shownRel !== undefined && isBotTaskExportSensitivePath(shownRel))) {
      return ineligible("type_denied");
    }
    if (bytes !== undefined && bytes > BOT_TASK_EXPORT_MAX_BYTES) return ineligible("too_large");
    // Without a size or an opaque version the copy cannot be pinned, so the file is not exportable.
    if (bytes === undefined || version === undefined) return ineligible("absent");
    return { item: { ...base, eligible: true }, target: resolved.target };
  }

  /**
   * Map chunk-time ineligibility to codes the node does not read as a revocation: anything no longer
   * exportable is `file/not-found`, an oversized file is `file/too-large`, a version change is `file/conflict`.
   */
  private requireEligible(evaluated: Evaluated, sourceVersion: string): { bytes: number; target: FsTargetLike } {
    const { item, target } = evaluated;
    if (!item.eligible || !target) {
      if (item.reason === "too_large") throw new BridgeError("file/too-large", undefined, { limit: BOT_TASK_EXPORT_MAX_BYTES });
      throw new BridgeError("file/not-found");
    }
    if (item.sourceVersion !== sourceVersion) throw new BridgeError("file/conflict");
    return { bytes: item.bytes, target };
  }

  private async confirmVersion(target: FsTargetLike, sourceVersion: string, bytes: number, signal: AbortSignal): Promise<void> {
    const info = await this.files.statTarget(target, signal);
    if (info?.type !== "file" || info.version !== sourceVersion || info.size !== bytes) throw new BridgeError("file/conflict");
  }

  /** Full-content SHA-256 streamed from one resolved target under one version pin; cached per version. */
  private async digest(
    target: FsTargetLike, sessionId: string, source: BotTaskExportSource, sourceVersion: string, bytes: number,
    signal: AbortSignal, step: () => void,
  ): Promise<string> {
    const key = JSON.stringify([sessionId, source.seq, source.index, sourceVersion, bytes]);
    const cached = this.digests.get(key);
    if (cached !== undefined) {
      this.digests.delete(key);
      this.digests.set(key, cached);
      return cached;
    }
    const hash = createHash("sha256");
    for (let offset = 0; offset < bytes; offset += BOT_TASK_EXPORT_CHUNK_BYTES) {
      const length = Math.min(BOT_TASK_EXPORT_CHUNK_BYTES, bytes - offset);
      const window = await this.files.readWindow(target, { offset, length }, signal);
      step();
      if (window.byteLength !== length) throw new BridgeError("file/conflict");
      hash.update(window);
    }
    await this.confirmVersion(target, sourceVersion, bytes, signal);
    step();
    const digest = hash.digest("hex");
    this.digests.set(key, digest);
    while (this.digests.size > this.digestCacheSize) this.digests.delete(this.digests.keys().next().value!);
    return digest;
  }
}
