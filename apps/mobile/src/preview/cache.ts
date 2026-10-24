/**
 * Deliverable cache (protocol §5.11, S16): downloaded files live under the
 * system-clearable cache directory with an LRU budget, keyed by
 * host+session+coordinates+version so two hosts cannot cross-wire the same
 * session coordinates. The orchestration here is RN-free; the physical file
 * operations are injected (`DeliverableCacheOps`), which keeps the LRU and
 * verification rules unit-testable.
 *
 * Verification honesty: until the host ships a content digest there is no
 * strong integrity proof — a completed download is marked `verified` only
 * after the three weak checks (size match, single version, EOF) all pass.
 * Never present a `.part` file as a complete deliverable.
 */
import type { FileStatValue } from "@dsh-mobile/protocol";
import { downloadDeliverable, type DeliverableFileApi, type DeliverableRef } from "./reader.ts";

export interface DeliverableCacheEntry {
  key: string;
  name: string;
  ext: string;
  bytes: number;
  lastAccessMs: number;
  /** Version pin the entry was downloaded under; absent for version-less hosts. */
  version?: string;
  /** True once size+version+eof all checked. Advisory-only until then. */
  verified: boolean;
}

/** Physical operations the expo-file-system adapter provides. */
export interface DeliverableCacheOps {
  /** Append raw bytes to `<key>.part`, creating it when absent. */
  appendPart(key: string, chunk: Uint8Array): Promise<void>;
  /** Delete `<key>.part` if present (idempotent). */
  discardPart(key: string): Promise<void>;
  /** Rename `<key>.part` → `<key>.<ext>` and record its size. */
  promote(key: string, ext: string): Promise<number>;
  readText(key: string, ext: string): Promise<string>;
  readBytes(key: string, ext: string): Promise<Uint8Array>;
  removeEntry(key: string, ext: string): Promise<void>;
  /**
   * Optional wholesale wipe of the cache directory, including `.part` leftovers
   * and `index.json`. Used by {@link DeliverableCache.clearAll} for the
   * "forget this computer" release path; adapters that cannot wipe report
   * absence and the cache falls back to per-entry removal.
   */
  clearAll?(): Promise<void>;
  readIndex(): Promise<DeliverableCacheEntry[]>;
  writeIndex(entries: DeliverableCacheEntry[]): Promise<void>;
  now(): number;
}

export const DEFAULT_CACHE_MAX_BYTES = 256 * 1024 * 1024;

/** Keys of entries to evict, least-recently-used first, to get under budget. */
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

/** File name for a cache entry; the extension survives so ACTION_VIEW resolves. */
export function cacheFileName(key: string, ext: string): string {
  return ext.length === 0 ? key : key + "." + ext;
}

export class DeliverableCache {
  private index: DeliverableCacheEntry[] | null = null;
  private readonly ops: DeliverableCacheOps;
  private readonly maxBytes: number;

  constructor(ops: DeliverableCacheOps, maxBytes: number = DEFAULT_CACHE_MAX_BYTES) {
    this.ops = ops;
    this.maxBytes = maxBytes;
  }

  private async ensureIndex(): Promise<DeliverableCacheEntry[]> {
    if (this.index === null) this.index = await this.ops.readIndex();
    return this.index;
  }

  private async saveIndex(entries: DeliverableCacheEntry[]): Promise<void> {
    this.index = entries;
    await this.ops.writeIndex(entries);
  }

  /** Verified entry for this key, or null. Touches LRU order on hit. */
  async lookup(key: string): Promise<DeliverableCacheEntry | null> {
    const entries = await this.ensureIndex();
    const found = entries.find((entry) => entry.key === key);
    if (found === undefined || !found.verified) return null;
    found.lastAccessMs = this.ops.now();
    await this.saveIndex(entries);
    return found;
  }

  /**
   * Return a verified cache entry, downloading through `api` when absent.
   * Throws the underlying WireError from the host (conflict/too-large/…);
   * partial downloads are always discarded before propagating.
   */
  async fetch(
    key: string,
    ref: DeliverableRef,
    meta: FileStatValue,
    api: DeliverableFileApi,
    options: { chunkBytes: number; signal?: AbortSignal; onProgress?: (received: number, total: number | undefined) => void },
  ): Promise<DeliverableCacheEntry> {
    const cached = await this.lookup(key);
    if (cached !== undefined && cached !== null && (meta.version === undefined || cached.version === meta.version)) {
      return cached;
    }
    await this.ops.discardPart(key);
    const purpose = meta.kind === "text" ? "preview" : "download";
    let received = 0;
    let version = meta.version;
    try {
      const outcome = await downloadDeliverable(
        api,
        ref,
        {
          chunkBytes: options.chunkBytes,
          purpose,
          ...(version === undefined ? {} : { expectedVersion: version }),
          ...(options.signal === undefined ? {} : { signal: options.signal }),
          ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
        },
        async (chunk) => {
          await this.ops.appendPart(key, chunk);
          received += chunk.length;
        },
      );
      version = outcome.version ?? version;
      // Three weak checks: same version throughout (enforced per window by the
      // host), byte count matches stat when known, and EOF was reached.
      const sizeOk = meta.bytes === undefined || outcome.received === meta.bytes;
      const verified = sizeOk && received === outcome.received;
      const ext = extensionOf(meta.name);
      const bytes = await this.ops.promote(key, ext);
      const entry: DeliverableCacheEntry = {
        key,
        name: meta.name,
        ext,
        bytes,
        lastAccessMs: this.ops.now(),
        ...(version === undefined ? {} : { version }),
        verified,
      };
      const entries = (await this.ensureIndex()).filter((candidate) => candidate.key !== key);
      entries.push(entry);
      await this.saveIndex(entries);
      await this.evict(key);
      return entry;
    } catch (error) {
      // A conflict mid-stream invalidates every chunk already written; any
      // other failure leaves a partial that must never read as complete.
      await this.ops.discardPart(key).catch(() => undefined);
      throw error;
    }
  }

  async readText(key: string, ext: string): Promise<string> {
    return this.ops.readText(key, ext);
  }

  async readBytes(key: string, ext: string): Promise<Uint8Array> {
    return this.ops.readBytes(key, ext);
  }

  /**
   * Release path: drop every cached deliverable — promoted entries, in-flight
   * `.part` files and the index. Called when the user forgets the host that
   * produced them; keeping those bytes would leave one computer's files on a
   * phone that no longer trusts it.
   *
   * Best-effort per file (one undeletable file must not block the reset), but
   * the index is ALWAYS cleared first, so nothing can be reported as a
   * verified cache hit afterwards.
   */
  async clearAll(): Promise<void> {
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

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/**
 * Cache key material — join with a separator that cannot appear in the parts.
 * The final key is the injected hash of this string (adapter: expo-crypto).
 */
export function cacheKeyMaterial(hostId: string, sessionId: string, seq: number, index: number, version: string | undefined): string {
  return [hostId, sessionId, String(seq), String(index), version ?? ""].join("\u0000");
}
