import { createHash } from "node:crypto";
import path from "node:path";
import { BridgeError, DEFAULT_LIMITS, FILE_PREVIEW_LIMITS, type FilePreviewArgs, type FileResourceArgs, type FileWindowArgs, type FilePreviewReadValue, type FilePreviewStatValue, type FileResourceStatValue } from "@dsh-mobile/protocol";
import { FileService, type FileScope, type FileSystemLike } from "./files.ts";

/** Structural optional service: never import a DSH runtime package into the bridge. */
export interface OfficeConverterLike {
  generation: string;
  convert(request: {
    extension: "doc" | "docx" | "ppt" | "pptx" | "xls" | "xlsx";
    priority: "foreground";
    source: { key: string; version: string; bytes: number; read(signal: AbortSignal, maxBytes: number): Promise<{ bytes: Uint8Array; version: string }> };
  }, signal?: AbortSignal): Promise<{ pdf: Uint8Array; missingFonts: string[]; generation: string }>;
}
interface PreviewContext { connectionId: string; scope: FileScope; authorize(): void }
interface PdfEntry { data: Uint8Array; meta: FilePreviewStatValue; sourcePath: string; generation: string; expiresAt: number }
interface Pending { connectionId: string; root: string; type: "pdf" | "resource"; controller: AbortController }
const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "svg"]);
const OFFICE = new Set(["doc", "docx", "ppt", "pptx", "xls", "xlsx"]);
const ext = (name: string) => name.slice(name.lastIndexOf(".") + 1).toLowerCase();
const rootKey = (args: { sessionId: string; target: { seq: number; index: number } }) => JSON.stringify([args.sessionId, args.target.seq, args.target.index]);
const ownerKey = (ctx: PreviewContext, args: { sessionId: string; target: { seq: number; index: number } }) => JSON.stringify([ctx.connectionId, ctx.scope.deviceId, ctx.scope.bindingId, rootKey(args)]);
function sameVersion(expected: string | undefined, actual: string): void {
  if (expected !== undefined && expected !== actual) throw new BridgeError("file/conflict");
}
function cancelled(signal: AbortSignal): void { if (signal.aborted) throw new BridgeError("file/cancelled"); }
function windowOf(args: FileWindowArgs): { offset: number; length: number } {
  const offset = args.offset ?? 0;
  const length = args.length ?? DEFAULT_LIMITS.fileReadChunkBytes;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length <= 0 || !Number.isSafeInteger(offset + length)) throw new BridgeError("protocol/args-invalid");
  if (length > DEFAULT_LIMITS.fileReadChunkBytes) throw new BridgeError("file/too-large");
  return { offset, length };
}
function chunk(data: Uint8Array, offset: number, total: number, version: string, sourceVersion: string): FilePreviewReadValue {
  return { data: Buffer.from(data).toString("base64"), length: data.length, offset, bytes: total, eof: offset + data.length >= total, version, sourceVersion };
}

/** Decode once and reject encoded separators/traversal rather than trusting platform URL normalization. */
export function resourcePathOf(input: string): string {
  if (typeof input !== "string" || input.length === 0 || input.length > 2048 || /[\\\u0000-\u001f?#]/.test(input) || /%(?:2f|5c|00)/i.test(input)) throw new BridgeError("file/resource-forbidden");
  let decoded: string;
  try { decoded = decodeURIComponent(input); } catch { throw new BridgeError("file/resource-forbidden"); }
  if (/[\\\u0000-\u001f:%?#]/.test(decoded) || decoded.startsWith("/") || decoded.split("/").some((part) => part === ".." || part === "")) throw new BridgeError("file/resource-forbidden");
  const parts = decoded.split("/").filter((part) => part !== ".");
  if (parts.length === 0) throw new BridgeError("file/resource-forbidden");
  return parts.join("/");
}

/** Connection-bound derived bytes; source declaration and binding are rechecked on every request and before publication. */
export class FilePreviewService {
  private readonly cache = new Map<string, PdfEntry>();
  private disposed = false;
  private readonly pending = new Set<Pending>();
  private readonly conversions = new Map<string, Promise<PdfEntry>>();
  private readonly now: () => number;
  private readonly files: FileService;
  private readonly fs: FileSystemLike;
  private readonly resolveKit: () => OfficeConverterLike | undefined;
  constructor(files: FileService, fs: FileSystemLike, converter?: OfficeConverterLike | (() => OfficeConverterLike | undefined), now: () => number = Date.now) {
    this.files = files; this.fs = fs; this.resolveKit = typeof converter === 'function' ? converter : () => converter; this.now = now;
  }
  get generation(): string | undefined {
    const kit = this.resolveKit();
    return typeof kit?.convert === 'function' && typeof kit.generation === 'string' && kit.generation ? kit.generation : undefined;
  }
  get pdfAvailable(): boolean { return this.generation !== undefined; }

  private start(ctx: PreviewContext, args: { sessionId: string; target: { seq: number; index: number } }, type: Pending["type"]): Pending {
    ctx.authorize();
    if (this.disposed) throw new BridgeError("file/unavailable");
    if (this.pending.size >= 32) throw new BridgeError("file/preview-busy");
    const pending: Pending = { connectionId: ctx.connectionId, root: rootKey(args), type, controller: new AbortController() };
    this.pending.add(pending);
    return pending;
  }
  private async source(ctx: PreviewContext, args: FileResourceArgs | FilePreviewArgs, signal: AbortSignal) {
    cancelled(signal); ctx.authorize();
    const scope = { ...ctx.scope, authorize: () => ctx.authorize() };
    const source = await this.files.locate(scope, args, signal);
    cancelled(signal); ctx.authorize();
    // Match the Host Office renderer's one-byte read admission before cache reuse.
    await this.fs.readByteRange(source.target, { offset: 0, length: 1 }, signal);
    cancelled(signal); ctx.authorize();
    const current = await this.files.locate(scope, args, signal);
    if (current.path !== source.path || current.version !== source.version || current.bytes !== source.bytes) throw new BridgeError("file/conflict");
    cancelled(signal); ctx.authorize(); sameVersion(args.expectedSourceVersion, source.version);
    return source;
  }
  private prune(): void {
    for (const [key, entry] of this.cache) if (entry.expiresAt <= this.now()) this.cache.delete(key);
  }
  private async pdf(ctx: PreviewContext, args: FilePreviewArgs): Promise<PdfEntry> {
    if (args.format !== "pdf") throw new BridgeError("protocol/args-invalid");
    const kit = this.resolveKit();
    const generation = this.generation;
    if (!kit || !generation || kit.generation !== generation) throw new BridgeError("file/unavailable");
    const operation = this.start(ctx, args, "pdf");
    const signal = operation.controller.signal;
    const key = ownerKey(ctx, args);
    try {
      const source = await this.source(ctx, args, signal);
      if (!OFFICE.has(ext(source.path))) throw new BridgeError("file/preview-failed", "unsupported Office format");
      if (source.bytes > FILE_PREVIEW_LIMITS.maxBytes) throw new BridgeError("file/too-large");
      this.prune();
      const existing = this.cache.get(key);
      if (generation !== this.generation) throw new BridgeError('file/conflict');
      if (existing && (existing.meta.sourceVersion !== source.version || existing.sourcePath !== source.path || existing.generation !== generation)) this.cache.delete(key);
      const hit = this.cache.get(key);
      if (hit) { sameVersion(args.expectedVersion, hit.meta.version); cancelled(signal); ctx.authorize(); this.cache.delete(key); this.cache.set(key, hit); return hit; }
      // A prior PDF token is never reconstructed on another connection or after expiry.
      if (args.expectedVersion !== undefined) throw new BridgeError("file/conflict");
      if (this.conversions.has(key) || this.conversions.size >= FILE_PREVIEW_LIMITS.maxPending) throw new BridgeError("file/preview-busy");
      const work = (async (): Promise<PdfEntry> => {
        const result = await kit.convert({
          extension: ext(source.path) as "doc", priority: "foreground",
          source: { key: JSON.stringify([ctx.connectionId, ctx.scope, args.sessionId, source.path]), version: source.version, bytes: source.bytes,
            read: async (readSignal, maxBytes) => {
              cancelled(signal); readSignal.throwIfAborted(); ctx.authorize();
              if (source.bytes > maxBytes) throw new BridgeError("file/too-large");
              const current = await this.source(ctx, { ...args, expectedSourceVersion: source.version }, signal);
              const buffers: Uint8Array[] = [];
              for (let offset = 0; offset < source.bytes; offset += DEFAULT_LIMITS.fileReadChunkBytes) {
                cancelled(signal); readSignal.throwIfAborted(); ctx.authorize();
                const bytes = await this.fs.readByteRange(current.target, { offset, length: Math.min(DEFAULT_LIMITS.fileReadChunkBytes, source.bytes - offset) }, signal);
                if (bytes.length !== Math.min(DEFAULT_LIMITS.fileReadChunkBytes, source.bytes - offset)) throw new BridgeError("file/conflict");
                buffers.push(bytes);
              }
              await this.source(ctx, { ...args, expectedSourceVersion: source.version }, signal);
              return { bytes: Buffer.concat(buffers), version: source.version };
            } },
        }, signal);
        cancelled(signal); ctx.authorize();
        const current = await this.source(ctx, { ...args, expectedSourceVersion: source.version }, signal);
        if (current.path !== source.path || generation !== this.generation || result.generation !== generation) throw new BridgeError("file/conflict");
        if (result.pdf instanceof Uint8Array && result.pdf.length > FILE_PREVIEW_LIMITS.maxBytes) throw new BridgeError("file/too-large");
        if (!(result.pdf instanceof Uint8Array) || result.pdf.length < 5 || Buffer.from(result.pdf.subarray(0, 5)).toString() !== "%PDF-") throw new BridgeError("file/preview-failed", "invalid PDF output");
        const version = createHash("sha256").update(generation).update(source.version).update(result.pdf).digest("hex");
        const entry: PdfEntry = { data: result.pdf, sourcePath: source.path, generation, expiresAt: this.now() + FILE_PREVIEW_LIMITS.cacheTtlMs,
          meta: { name: path.basename(source.path.replace(/\\/g, "/")).replace(/\.[^.]+$/, ".pdf"), bytes: result.pdf.length, version, sourceVersion: source.version, missingFonts: Array.isArray(result.missingFonts) ? result.missingFonts.filter((font): font is string => typeof font === "string").slice(0, 256).map((font) => font.slice(0, 256)) : [] } };
        cancelled(signal); ctx.authorize();
        while (this.cache.size >= FILE_PREVIEW_LIMITS.cacheMaxEntries || [...this.cache.values()].reduce((sum, item) => sum + item.data.length, entry.data.length) > FILE_PREVIEW_LIMITS.cacheMaxBytes) {
          const oldest = this.cache.keys().next().value;
          if (oldest === undefined) throw new BridgeError("file/too-large");
          this.cache.delete(oldest);
        }
        this.cache.set(key, entry);
        return entry;
      })();
      this.conversions.set(key, work);
      try { return await work; } finally { if (this.conversions.get(key) === work) this.conversions.delete(key); }
    } catch (error) {
      if (signal.aborted) throw new BridgeError("file/cancelled");
      if (error instanceof BridgeError) throw error;
      const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
      if (code === "input-too-large" || code === "output-too-large") throw new BridgeError("file/too-large");
      if (code === "source-changed") throw new BridgeError("file/conflict");
      if (code === "busy") throw new BridgeError("file/preview-busy");
      if (code === "unavailable") throw new BridgeError("file/unavailable");
      throw new BridgeError("file/preview-failed");
    } finally { this.pending.delete(operation); }
  }
  async previewStat(ctx: PreviewContext, args: FilePreviewArgs): Promise<FilePreviewStatValue> {
    const entry = await this.pdf(ctx, args);
    ctx.authorize();
    return entry.meta;
  }
  async previewRead(ctx: PreviewContext, args: FilePreviewArgs & FileWindowArgs): Promise<FilePreviewReadValue> {
    const window = windowOf(args);
    const entry = await this.pdf(ctx, args);
    ctx.authorize();
    return chunk(entry.data.subarray(window.offset, window.offset + window.length), window.offset, entry.data.length, entry.meta.version, entry.meta.sourceVersion);
  }
  private async resource(ctx: PreviewContext, args: FileResourceArgs, signal: AbortSignal) {
    const relative = resourcePathOf(args.relativePath);
    const source = await this.source(ctx, args, signal);
    const sourceExt = ext(source.path);
    const resourceExt = ext(relative);
    if (!(sourceExt === "html" || sourceExt === "htm" || sourceExt === "md" || sourceExt === "markdown") || !(IMAGE.has(resourceExt) || (sourceExt === "html" || sourceExt === "htm") && (resourceExt === "js" || resourceExt === "css"))) throw new BridgeError("file/resource-forbidden");
    const pathApi = /^[A-Za-z]:[\\/]|^\\\\/.test(source.path) ? path.win32 : path.posix;
    const directory = pathApi.dirname(source.path);
    const root = await this.fs.resolve(directory, { signal });
    const target = await this.fs.resolve(relative, { cwd: directory, signal });
    if (!this.fs.contains(root, target)) throw new BridgeError("file/resource-forbidden");
    if (this.fs.processPath(target) !== pathApi.resolve(directory, relative)) throw new BridgeError("file/resource-forbidden");
    const info = await this.fs.stat(target, signal);
    if (!info) throw new BridgeError("file/not-found");
    if (info.type !== "file") throw new BridgeError("file/not-regular-file");
    if (typeof info.version !== "string" || !Number.isSafeInteger(info.size) || info.size! < 0) throw new BridgeError("file/unavailable");
    if (info.size! > FILE_PREVIEW_LIMITS.resourceMaxBytes) throw new BridgeError("file/too-large");
    sameVersion(args.expectedVersion, info.version);
    return { source, target, meta: { name: path.posix.basename(relative), bytes: info.size!, version: info.version, sourceVersion: source.version } };
  }
  async resourceStat(ctx: PreviewContext, args: FileResourceArgs): Promise<FileResourceStatValue> {
    const operation = this.start(ctx, args, "resource");
    try {
      const found = await this.resource(ctx, args, operation.controller.signal);
      const current = await this.source(ctx, { ...args, expectedSourceVersion: found.source.version }, operation.controller.signal);
      if (current.path !== found.source.path) throw new BridgeError("file/conflict");
      return found.meta;
    } catch (error) {
      if (operation.controller.signal.aborted) throw new BridgeError("file/cancelled");
      throw error;
    } finally { this.pending.delete(operation); }
  }
  async resourceRead(ctx: PreviewContext, args: FileResourceArgs & FileWindowArgs): Promise<FilePreviewReadValue> {
    const window = windowOf(args);
    const operation = this.start(ctx, args, "resource");
    const signal = operation.controller.signal;
    try {
      const found = await this.resource(ctx, args, signal);
      const bytes = await this.fs.readByteRange(found.target, window, signal);
      if (bytes.length !== Math.min(window.length, Math.max(0, found.meta.bytes - window.offset))) throw new BridgeError("file/conflict", "resource read was truncated");
      const latest = await this.resource(ctx, { ...args, expectedSourceVersion: found.source.version, expectedVersion: found.meta.version }, signal);
      cancelled(signal); ctx.authorize();
      if (latest.source.path !== found.source.path || this.fs.processPath(latest.target) !== this.fs.processPath(found.target)) throw new BridgeError("file/conflict");
      return chunk(bytes, window.offset, found.meta.bytes, found.meta.version, found.source.version);
    } catch (error) {
      if (signal.aborted) throw new BridgeError("file/cancelled");
      throw error;
    } finally { this.pending.delete(operation); }
  }
  abort(ctx: PreviewContext, args: { sessionId: string; target: { seq: number; index: number } }, type: Pending["type"]): Record<string, never> {
    ctx.authorize();
    for (const pending of this.pending) if (pending.connectionId === ctx.connectionId && pending.root === rootKey(args) && pending.type === type) pending.controller.abort();
    if (type === "pdf") this.cache.delete(ownerKey(ctx, args));
    return {};
  }
  releaseConnection(connectionId: string): void {
    for (const pending of this.pending) if (pending.connectionId === connectionId) pending.controller.abort();
    for (const key of this.cache.keys()) if ((JSON.parse(key) as string[])[0] === connectionId) this.cache.delete(key);
  }
  retireSession(connectionId: string, sessionId: string): void {
    for (const pending of this.pending) {
      if (pending.connectionId === connectionId && (JSON.parse(pending.root) as unknown[])[0] === sessionId) pending.controller.abort();
    }
    for (const key of this.cache.keys()) {
      const [owner, , , root] = JSON.parse(key) as string[];
      if (owner === connectionId && (JSON.parse(root) as unknown[])[0] === sessionId) this.cache.delete(key);
    }
  }
  dispose(): void { this.disposed = true; for (const pending of this.pending) pending.controller.abort(); this.cache.clear(); }
}
