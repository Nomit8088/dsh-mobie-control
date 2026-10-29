/** Canonical session images: bounded reads, integrity checks and an ephemeral LRU. */
import { sha256 } from "@noble/hashes/sha2.js";
import {
  base64Decode, base64Encode, parseSessionAttachmentValue, SESSION_ATTACHMENT_LIMITS,
  type SessionAttachmentArgs, type SessionAttachmentValue,
} from "@dsh-mobile/protocol";

export interface MessageImageReaderOptions {
  sessionId: string;
  read: (args: SessionAttachmentArgs) => Promise<SessionAttachmentValue>;
  /** Checks the captured host, binding, session and connection generation. */
  isCurrent: () => boolean;
  /** Encoded JS string budget; active native Image surfaces have a separate lifetime. */
  cacheBytes?: number;
  maxConcurrent?: number;
}
interface ImageLoad {
  promise: Promise<string>;
  controller: AbortController;
  consumers: Set<symbol>;
  retained: boolean;
}
interface Waiter { resolve: () => void; reject: (error: Error) => void; detach: () => void }
const DEFAULT_CACHE_BYTES = 16 * 1024 * 1024;
const MAX_WAITERS = 64;
const cancelled = () => new Error("图片读取已取消");

function digestOf(bytes: Uint8Array): string {
  return "sha256:" + Array.from(sha256(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** One reader belongs to exactly one live session binding; it never persists URIs. */
export class MessageImageReader {
  private readonly options: MessageImageReaderOptions;
  private readonly cache = new Map<string, string>();
  private readonly pending = new Map<string, ImageLoad>();
  private readonly waiters: Waiter[] = [];
  private cacheSize = 0;
  private active = 0;
  private epoch = 0;

  constructor(options: MessageImageReaderOptions) { this.options = options; }

  load(attachmentId: string, signal?: AbortSignal): Promise<string> {
    try { this.check(this.epoch, signal); } catch (error) { return Promise.reject(error); }
    if (!/^sha256:[a-f0-9]{64}$/.test(attachmentId)) return Promise.reject(new Error("图片引用无效"));
    const cached = this.cache.get(attachmentId);
    if (cached !== undefined) {
      this.cache.delete(attachmentId); this.cache.set(attachmentId, cached);
      return Promise.resolve(cached);
    }
    let job = this.pending.get(attachmentId);
    if (!job) {
      const controller = new AbortController();
      job = { controller, consumers: new Set(), retained: false, promise: this.fetch(attachmentId, this.epoch, controller.signal) };
      this.pending.set(attachmentId, job);
      const created = job;
      void job.promise.finally(() => { if (this.pending.get(attachmentId) === created) this.pending.delete(attachmentId); }).catch(() => undefined);
    }
    // Calls without a lifecycle signal retain the shared read until settlement.
    if (!signal) { job.retained = true; return job.promise; }
    const shared = job;
    const consumer = Symbol();
    shared.consumers.add(consumer);
    return new Promise<string>((resolve, reject) => {
      const detach = () => { signal.removeEventListener("abort", abort); shared.consumers.delete(consumer); };
      const abort = () => {
        detach(); reject(cancelled());
        if (!shared.retained && shared.consumers.size === 0) {
          if (this.pending.get(attachmentId) === shared) this.pending.delete(attachmentId);
          shared.controller.abort();
        }
      };
      signal.addEventListener("abort", abort, { once: true });
      shared.promise.then(uri => { detach(); if (signal.aborted) reject(cancelled()); else resolve(uri); }, error => { detach(); reject(error); });
    });
  }

  /** Releases cached sources and invalidates every in-flight/queued publication. */
  clear(): void {
    this.epoch += 1;
    this.cache.clear(); this.cacheSize = 0;
    for (const job of this.pending.values()) job.controller.abort();
    this.pending.clear();
  }

  private check(epoch: number, signal?: AbortSignal): void {
    if (epoch !== this.epoch || !this.options.isCurrent()) throw new Error("图片所属会话或连接已变化");
    if (signal?.aborted) throw cancelled();
  }

  private async acquire(epoch: number, signal: AbortSignal): Promise<void> {
    this.check(epoch, signal);
    const limit = Math.max(1, Math.min(2, this.options.maxConcurrent ?? 2));
    if (this.active < limit) { this.active += 1; return; }
    if (this.waiters.length >= MAX_WAITERS) throw new Error("图片较多，请稍后点击重试");
    await new Promise<void>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject, detach: () => signal.removeEventListener("abort", abort) };
      const abort = () => {
        const index = this.waiters.indexOf(waiter);
        if (index >= 0) this.waiters.splice(index, 1);
        waiter.detach(); reject(cancelled());
      };
      this.waiters.push(waiter); signal.addEventListener("abort", abort, { once: true });
    });
    // The releasing request transfers its slot directly to this waiter.
    try { this.check(epoch, signal); } catch (error) { this.release(); throw error; }
  }

  private release(): void {
    const next = this.waiters.shift();
    if (next) { next.detach(); next.resolve(); }
    else this.active -= 1;
  }

  private async fetch(attachmentId: string, epoch: number, signal: AbortSignal): Promise<string> {
    await this.acquire(epoch, signal);
    try {
      let offset = 0;
      let output: Uint8Array | undefined;
      let first: SessionAttachmentValue | undefined;
      for (;;) {
        this.check(epoch, signal);
        const window = parseSessionAttachmentValue(await this.options.read({
          sessionId: this.options.sessionId, attachmentId, offset, length: SESSION_ATTACHMENT_LIMITS.chunkBytes,
        }));
        this.check(epoch, signal);
        if (window.attachmentId !== attachmentId || window.offset !== offset) throw new Error("图片窗口与引用不匹配");
        if (first === undefined) { first = window; output = new Uint8Array(window.bytes); }
        else if (window.bytes !== first.bytes || window.mediaType !== first.mediaType || window.width !== first.width || window.height !== first.height) throw new Error("图片内容已变化");
        const chunk = base64Decode(window.data);
        if (chunk.length !== window.length || chunk.length > SESSION_ATTACHMENT_LIMITS.chunkBytes || offset + chunk.length > output!.length) throw new Error("图片数据不完整");
        output!.set(chunk, offset); offset += chunk.length;
        if (window.eof) {
          if (offset !== output!.length) throw new Error("图片数据被提前截断");
          break;
        }
        if (chunk.length === 0 || offset >= output!.length) throw new Error("图片数据缺少结束标记");
      }
      if (digestOf(output!) !== attachmentId) throw new Error("图片完整性校验失败");
      this.check(epoch, signal);
      const uri = `data:${first!.mediaType};base64,${base64Encode(output!)}`;
      const cost = uri.length * 2;
      const budget = Math.max(0, this.options.cacheBytes ?? DEFAULT_CACHE_BYTES);
      if (cost <= budget) {
        while (this.cacheSize + cost > budget && this.cache.size > 0) {
          const oldest = this.cache.keys().next().value!;
          this.cacheSize -= this.cache.get(oldest)!.length * 2; this.cache.delete(oldest);
        }
        this.cache.set(attachmentId, uri); this.cacheSize += cost;
      }
      return uri;
    } finally { this.release(); }
  }
}
