/** Version-pinned deliverable cache with serialized disk transactions and LRU eviction. */
import type { FileStatValue } from "@dsh-mobile/protocol";
import { downloadDeliverable, type DeliverableFileApi, type DeliverableRef } from "./reader.ts";

export interface DeliverableCacheEntry {
  key: string;
  name: string;
  ext: string;
  bytes: number;
  lastAccessMs: number;
  version?: string;
  /** Size + version + EOF validation, not a cryptographic digest. */
  verified: boolean;
}

export interface DeliverableCacheOps {
  appendPart(key: string, chunk: Uint8Array): Promise<void>;
  discardPart(key: string): Promise<void>;
  promote(key: string, ext: string): Promise<number>;
  readText(key: string, ext: string): Promise<string>;
  readBytes(key: string, ext: string): Promise<Uint8Array>;
  removeEntry(key: string, ext: string): Promise<void>;
  clearAll?(): Promise<void>;
  readIndex(): Promise<DeliverableCacheEntry[]>;
  writeIndex(entries: DeliverableCacheEntry[]): Promise<void>;
  now(): number;
}

export const DEFAULT_CACHE_MAX_BYTES = 256 * 1024 * 1024;

export function evictionPlan(entries: readonly DeliverableCacheEntry[], maxBytes: number, keepKey?: string): string[] {
  const total = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  if (total <= maxBytes) return [];
  const ordered = [...entries].sort((a, b) => a.lastAccessMs - b.lastAccessMs);
  const doomed: string[] = [];
  let budget = total;
  for (const entry of ordered) {
    if (budget <= maxBytes) break;
    if (entry.key === keepKey) continue;
    doomed.push(entry.key);
    budget -= entry.bytes;
  }
  return doomed;
}

export function cacheFileName(key: string, ext: string): string {
  return ext.length === 0 ? key : key + "." + ext;
}

type FetchOptions = { chunkBytes: number; signal?: AbortSignal; skipCache?: boolean; onProgress?: (received: number, total: number | undefined) => void };

export class DeliverableCache {
  private index: DeliverableCacheEntry[] | null = null;
  private readonly ops: DeliverableCacheOps;
  private readonly maxBytes: number;
  private epoch = 0;
  private operationTail: Promise<unknown> = Promise.resolve();

  constructor(ops: DeliverableCacheOps, maxBytes: number = DEFAULT_CACHE_MAX_BYTES) {
    this.ops = ops;
    this.maxBytes = maxBytes;
  }

  /** One transaction owns .part files and the index until every outstanding write settles. */
  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationTail.then(operation, operation);
    this.operationTail = result.catch(() => undefined);
    return result;
  }

  private async ensureIndex(): Promise<DeliverableCacheEntry[]> {
    if (this.index === null) this.index = await this.ops.readIndex();
    return this.index;
  }

  private async saveIndex(entries: DeliverableCacheEntry[]): Promise<void> {
    this.index = entries;
    await this.ops.writeIndex(entries);
  }

  async lookup(key: string): Promise<DeliverableCacheEntry | null> {
    const entries = await this.ensureIndex();
    const found = entries.find((entry) => entry.key === key);
    if (found === undefined || !found.verified) return null;
    found.lastAccessMs = this.ops.now();
    await this.saveIndex(entries);
    return found;
  }

  async fetch(key: string, ref: DeliverableRef, meta: FileStatValue, api: DeliverableFileApi, options: FetchOptions): Promise<DeliverableCacheEntry> {
    const epoch = this.epoch;
    return this.exclusive(() => this.fetchTransaction(key, ref, meta, api, options, epoch));
  }

  private async fetchTransaction(key: string, ref: DeliverableRef, meta: FileStatValue, api: DeliverableFileApi, options: FetchOptions, epoch: number): Promise<DeliverableCacheEntry> {
    const check = () => { if (options.signal?.aborted || epoch !== this.epoch) throw new Error("download aborted"); };
    check();
    // A host without versions cannot establish freshness on a subsequent open.
    const cached = options.skipCache || meta.version === undefined ? null : await this.lookup(key);
    check();
    if (cached !== null && cached.version === meta.version) return cached;
    await this.ops.discardPart(key);
    check();
    let received = 0;
    let promoted = false;
    const ext = extensionOf(meta.name);
    try {
      const outcome = await downloadDeliverable(api, ref, {
        chunkBytes: options.chunkBytes,
        purpose: meta.kind === "text" ? "preview" : "download",
        expectedVersion: meta.version,
        signal: options.signal,
        onProgress: options.onProgress,
      }, async (chunk) => {
        check();
        await this.ops.appendPart(key, chunk);
        check();
        received += chunk.length;
      });
      check();
      if (outcome.received !== received || meta.bytes !== undefined && received !== meta.bytes) throw new Error("deliverable byte count does not match stat");
      const bytes = await this.ops.promote(key, ext);
      promoted = true;
      check();
      if (bytes !== received) throw new Error("cached deliverable byte count does not match download");
      const entry: DeliverableCacheEntry = {
        key, name: meta.name, ext, bytes, lastAccessMs: this.ops.now(),
        ...(outcome.version ?? meta.version ? { version: outcome.version ?? meta.version } : {}),
        verified: true,
      };
      const entries = (await this.ensureIndex()).filter((candidate) => candidate.key !== key);
      check();
      entries.push(entry);
      await this.saveIndex(entries);
      check();
      await this.evict(key);
      check();
      return entry;
    } catch (error) {
      await this.ops.discardPart(key).catch(() => undefined);
      if (promoted) {
        await this.ops.removeEntry(key, ext).catch(() => undefined);
        await this.saveIndex((this.index ?? []).filter((entry) => entry.key !== key)).catch(() => undefined);
      }
      throw error;
    }
  }

  async readText(key: string, ext: string): Promise<string> { return this.ops.readText(key, ext); }
  async readBytes(key: string, ext: string): Promise<Uint8Array> { return this.ops.readBytes(key, ext); }

  /** Invalidate admitted downloads immediately, then wipe after their writes have settled. */
  async clearAll(): Promise<void> {
    this.epoch += 1;
    return this.exclusive(async () => {
      const entries = await this.ensureIndex();
      this.index = [];
      await this.ops.writeIndex([]).catch(() => undefined);
      if (this.ops.clearAll !== undefined) {
        await this.ops.clearAll().catch(() => undefined);
        return;
      }
      for (const entry of entries) {
        await this.ops.discardPart(entry.key).catch(() => undefined);
        await this.ops.removeEntry(entry.key, entry.ext).catch(() => undefined);
      }
    });
  }

  private async evict(keepKey: string): Promise<void> {
    const entries = await this.ensureIndex();
    const doomed = evictionPlan(entries, this.maxBytes, keepKey);
    if (doomed.length === 0) return;
    for (const key of doomed) {
      const entry = entries.find((candidate) => candidate.key === key);
      await this.ops.removeEntry(key, entry?.ext ?? "").catch(() => undefined);
    }
    await this.saveIndex(entries.filter((entry) => !doomed.includes(entry.key)));
  }
}

/**
 * Rename the finished part only after the move settles. Reading `size` first
 * observes the previous file or zero and rejects a complete download.
 */
export async function promoteCachedPart(
  part: { exists: boolean; move(target: unknown, options: { overwrite: boolean }): Promise<void> | void },
  target: { size: number | null | undefined },
): Promise<number> {
  if (!part.exists) throw new Error("deliverable part vanished before promote");
  await part.move(target, { overwrite: true });
  const bytes = target.size ?? 0;
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error("cached deliverable size is invalid");
  return bytes;
}

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/** Identity includes host + binding in the caller's hostId scope; no path enters a key. */
export function cacheKeyMaterial(hostId: string, sessionId: string, seq: number, index: number, version: string | undefined): string {
  return [hostId, sessionId, String(seq), String(index), version ?? ""].join("\u0000");
}
