/**
 * Pure bounded volatile image thumbnail cache & concurrency-limited loader.
 *
 * Security & memory invariants:
 *  - Zero React Native imports so `node --test` exercises every path directly.
 *  - Only accepts safe raster MIME types (`image/png`, `image/jpeg`, `image/webp`, `image/gif`).
 *  - Strict LRU eviction by both entry count and raw byte budget (data URIs add ~1.33× JS string overhead).
 *  - Returns referentially stable {@link ThumbnailState} objects for React `useSyncExternalStore`.
 *  - Load queue limits in-flight requests to `maxConcurrency` (default 2, matching
 *    Bridge `SESSION_ATTACHMENT_LIMITS.maxInFlight`), deduplicates requests,
 *    applies error cooldown, frees evicted state entries, supports StrictMode remounts,
 *    and drops stale results after scope invalidation.
 */
import { encodeBase64 } from "../preview/model.ts";

export const SAFE_THUMBNAIL_IMAGE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
] as const;

export type SafeThumbnailImageMimeType = (typeof SAFE_THUMBNAIL_IMAGE_MIME_TYPES)[number];

export function isSafeThumbnailImageMimeType(value: string | undefined): value is SafeThumbnailImageMimeType {
  return value !== undefined && (SAFE_THUMBNAIL_IMAGE_MIME_TYPES as readonly string[]).includes(value);
}

export function buildImageDataUri(mediaType: string, bytes: Uint8Array): string | null {
  if (!isSafeThumbnailImageMimeType(mediaType) || bytes.byteLength <= 0) return null;
  return `data:${mediaType};base64,${encodeBase64(bytes)}`;
}

export type ThumbnailState =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly uri: string; readonly width?: number; readonly height?: number }
  | { readonly status: "error" };

export const IDLE_THUMBNAIL_STATE: ThumbnailState = { status: "idle" };
export const LOADING_THUMBNAIL_STATE: ThumbnailState = { status: "loading" };
export const ERROR_THUMBNAIL_STATE: ThumbnailState = { status: "error" };

export interface ImageThumbnailEntry {
  readonly key: string;
  readonly scopeKey: string;
  readonly attachmentId: string;
  readonly mediaType: SafeThumbnailImageMimeType;
  readonly byteLength: number;
  readonly dataUri: string;
  /** Stable snapshot object for React `useSyncExternalStore`. */
  readonly readyState: ThumbnailState;
  readonly bytes?: Uint8Array;
  readonly width?: number;
  readonly height?: number;
}

export interface ThumbnailCacheLimits {
  readonly maxEntries?: number;
  readonly maxBytes?: number;
  readonly maxSingleBytes?: number;
}

export const IMAGE_THUMBNAIL_DEFAULTS = {
  maxEntries: 10,
  maxBytes: 8 * 1024 * 1024,
  maxSingleBytes: 8 * 1024 * 1024,
  maxConcurrency: 2,
  errorCooldownMs: 30_000,
} as const;

function makeThumbnailKey(scopeKey: string, attachmentId: string): string {
  return JSON.stringify([scopeKey, attachmentId]);
}

/**
 * Bounded volatile RAM cache for image thumbnails (never persisted to disk).
 * Shared by Bot session freshly-sent images and any scoped caller that already holds bytes.
 */
export class VolatileImageThumbnailCache {
  private readonly entries = new Map<string, ImageThumbnailEntry>();
  private readonly listeners = new Set<() => void>();
  private readonly evictionListeners = new Set<(scopeKey: string, attachmentId: string) => void>();
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly maxSingleBytes: number;
  private totalBytes = 0;

  constructor(limits: ThumbnailCacheLimits = {}) {
    this.maxEntries = limits.maxEntries ?? IMAGE_THUMBNAIL_DEFAULTS.maxEntries;
    this.maxBytes = limits.maxBytes ?? IMAGE_THUMBNAIL_DEFAULTS.maxBytes;
    this.maxSingleBytes = limits.maxSingleBytes ?? IMAGE_THUMBNAIL_DEFAULTS.maxSingleBytes;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  onEvict = (listener: (scopeKey: string, attachmentId: string) => void): (() => void) => {
    this.evictionListeners.add(listener);
    return () => {
      this.evictionListeners.delete(listener);
    };
  };

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  private emitEvict(scopeKey: string, attachmentId: string): void {
    for (const listener of this.evictionListeners) listener(scopeKey, attachmentId);
  }

  get(scopeKey: string, attachmentId: string): ImageThumbnailEntry | null {
    const key = makeThumbnailKey(scopeKey, attachmentId);
    const entry = this.entries.get(key);
    if (!entry) return null;
    // Refresh LRU position without triggering subscriber renders.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }

  set(
    scopeKey: string,
    attachmentId: string,
    input: {
      readonly mediaType: string;
      readonly bytes: Uint8Array;
      readonly width?: number | undefined;
      readonly height?: number | undefined;
      readonly keepBytes?: boolean | undefined;
    },
  ): ImageThumbnailEntry | null {
    if (!isSafeThumbnailImageMimeType(input.mediaType)) return null;
    const byteLength = input.bytes.byteLength;
    if (byteLength <= 0 || byteLength > this.maxSingleBytes || byteLength > this.maxBytes) return null;
    const dataUri = buildImageDataUri(input.mediaType, input.bytes);
    if (!dataUri) return null;
    const key = makeThumbnailKey(scopeKey, attachmentId);
    const existing = this.entries.get(key);
    if (existing) {
      this.totalBytes -= existing.byteLength;
      this.entries.delete(key);
    }
    const width = input.width !== undefined && input.width > 0 ? input.width : undefined;
    const height = input.height !== undefined && input.height > 0 ? input.height : undefined;
    const readyState: ThumbnailState = {
      status: "ready",
      uri: dataUri,
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
    };
    const entry: ImageThumbnailEntry = {
      key,
      scopeKey,
      attachmentId,
      mediaType: input.mediaType,
      byteLength,
      dataUri,
      readyState,
      ...(input.keepBytes === false ? {} : { bytes: input.bytes }),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
    };
    this.entries.set(key, entry);
    this.totalBytes += byteLength;
    const evicted: Array<{ scopeKey: string; attachmentId: string }> = [];
    while (this.entries.size > this.maxEntries || this.totalBytes > this.maxBytes) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.entries.get(oldestKey)!;
      this.totalBytes -= oldest.byteLength;
      this.entries.delete(oldestKey);
      evicted.push({ scopeKey: oldest.scopeKey, attachmentId: oldest.attachmentId });
    }
    for (const item of evicted) this.emitEvict(item.scopeKey, item.attachmentId);
    this.emit();
    return entry;
  }

  clearScope(scopeKey: string): void {
    const evicted: Array<{ scopeKey: string; attachmentId: string }> = [];
    for (const [key, entry] of this.entries) {
      if (entry.scopeKey === scopeKey) {
        this.totalBytes -= entry.byteLength;
        this.entries.delete(key);
        evicted.push({ scopeKey: entry.scopeKey, attachmentId: entry.attachmentId });
      }
    }
    if (evicted.length > 0) {
      for (const item of evicted) this.emitEvict(item.scopeKey, item.attachmentId);
      this.emit();
    }
  }

  clear(): void {
    if (this.entries.size === 0) return;
    const evicted = Array.from(this.entries.values(), entry => ({
      scopeKey: entry.scopeKey,
      attachmentId: entry.attachmentId,
    }));
    this.entries.clear();
    this.totalBytes = 0;
    for (const item of evicted) this.emitEvict(item.scopeKey, item.attachmentId);
    this.emit();
  }

  get size(): number {
    return this.entries.size;
  }

  get bytes(): number {
    return this.totalBytes;
  }
}

export interface ThumbnailSourceReader {
  /** Whether `request()` / `retry()` can load uncached bytes from a remote source (false for read-only RAM caches). */
  readonly canFetch?: boolean | undefined;
  get(attachmentId: string): ThumbnailState;
  subscribe(listener: () => void): () => void;
  request(attachmentId: string): void;
  retry(attachmentId: string): void;
}

export interface LoadedThumbnailPayload {
  readonly mediaType: string;
  readonly bytes: Uint8Array;
  readonly width?: number;
  readonly height?: number;
}

/**
 * Concurrency-limited lazy thumbnail loader for a single session scope.
 * Matches Bridge `session/attachment` limits (`maxInFlight = 2`) by queueing excess requests.
 */
export class ThumbnailLoadQueue implements ThumbnailSourceReader {
  readonly canFetch = true;
  private readonly cache: VolatileImageThumbnailCache;
  private readonly scopeKey: string;
  private readonly loader: (attachmentId: string, signal: AbortSignal) => Promise<LoadedThumbnailPayload>;
  private readonly maxConcurrency: number;
  private readonly errorCooldownMs: number;
  private readonly now: () => number;

  private readonly pendingQueue: string[] = [];
  private readonly inFlight = new Map<string, AbortController>();
  private readonly errors = new Map<string, number>();
  private readonly transientStates = new Map<string, ThumbnailState>();
  private readonly listeners = new Set<() => void>();
  private detachEvict: (() => void) | null = null;
  private disposed = false;

  constructor(options: {
    readonly scopeKey: string;
    readonly loader: (attachmentId: string, signal: AbortSignal) => Promise<LoadedThumbnailPayload>;
    readonly cache?: VolatileImageThumbnailCache;
    readonly maxConcurrency?: number;
    readonly errorCooldownMs?: number;
    readonly now?: () => number;
  }) {
    this.scopeKey = options.scopeKey;
    this.loader = options.loader;
    this.cache = options.cache ?? new VolatileImageThumbnailCache({
      maxEntries: IMAGE_THUMBNAIL_DEFAULTS.maxEntries,
      maxBytes: IMAGE_THUMBNAIL_DEFAULTS.maxBytes,
    });
    this.maxConcurrency = Math.max(1, options.maxConcurrency ?? IMAGE_THUMBNAIL_DEFAULTS.maxConcurrency);
    this.errorCooldownMs = options.errorCooldownMs ?? IMAGE_THUMBNAIL_DEFAULTS.errorCooldownMs;
    this.now = options.now ?? Date.now;
    this.bindEviction();
  }

  private bindEviction(): void {
    if (this.detachEvict) return;
    this.detachEvict = this.cache.onEvict((scopeKey, attachmentId) => {
      if (scopeKey !== this.scopeKey) return;
      if (this.transientStates.get(attachmentId)?.status === "ready") {
        this.transientStates.delete(attachmentId);
      }
      this.emit();
    });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  private setTransient(attachmentId: string, next: ThumbnailState): void {
    if (this.transientStates.get(attachmentId) === next) return;
    this.transientStates.set(attachmentId, next);
    this.emit();
  }

  /** Re-arm after React StrictMode simulated unmount; no-op when already active. */
  mount(): void {
    if (!this.disposed) return;
    this.disposed = false;
    this.bindEviction();
  }

  get = (attachmentId: string): ThumbnailState => {
    if (this.disposed) return IDLE_THUMBNAIL_STATE;
    const cached = this.cache.get(this.scopeKey, attachmentId);
    if (cached) {
      this.transientStates.delete(attachmentId);
      return cached.readyState;
    }
    const existing = this.transientStates.get(attachmentId);
    // Never return a stale ready state after LRU eviction.
    if (existing?.status === "ready") {
      this.transientStates.delete(attachmentId);
      return IDLE_THUMBNAIL_STATE;
    }
    return existing ?? IDLE_THUMBNAIL_STATE;
  };

  request = (attachmentId: string): void => {
    if (this.disposed || !attachmentId) return;
    if (this.cache.get(this.scopeKey, attachmentId)) return;
    if (this.inFlight.has(attachmentId) || this.pendingQueue.includes(attachmentId)) return;
    const failedAt = this.errors.get(attachmentId);
    if (failedAt !== undefined && this.now() - failedAt < this.errorCooldownMs) return;
    this.pendingQueue.push(attachmentId);
    this.setTransient(attachmentId, LOADING_THUMBNAIL_STATE);
    this.pump();
  };

  retry = (attachmentId: string): void => {
    if (this.disposed || !attachmentId) return;
    this.errors.delete(attachmentId);
    if (this.cache.get(this.scopeKey, attachmentId)) {
      this.emit();
      return;
    }
    if (this.inFlight.has(attachmentId) || this.pendingQueue.includes(attachmentId)) return;
    // Prioritize explicit user retries ahead of background scrolling.
    this.pendingQueue.unshift(attachmentId);
    this.setTransient(attachmentId, LOADING_THUMBNAIL_STATE);
    this.pump();
  };

  private pump(): void {
    while (!this.disposed && this.inFlight.size < this.maxConcurrency && this.pendingQueue.length > 0) {
      const attachmentId = this.pendingQueue.shift()!;
      if (this.cache.get(this.scopeKey, attachmentId)) {
        this.transientStates.delete(attachmentId);
        this.emit();
        continue;
      }
      const controller = new AbortController();
      this.inFlight.set(attachmentId, controller);
      this.setTransient(attachmentId, LOADING_THUMBNAIL_STATE);
      void this.loader(attachmentId, controller.signal).then(
        payload => {
          if (this.disposed || controller.signal.aborted || this.inFlight.get(attachmentId) !== controller) return;
          this.inFlight.delete(attachmentId);
          const stored = this.cache.set(this.scopeKey, attachmentId, {
            mediaType: payload.mediaType,
            bytes: payload.bytes,
            width: payload.width,
            height: payload.height,
            keepBytes: false,
          });
          if (stored) {
            this.errors.delete(attachmentId);
            this.transientStates.delete(attachmentId);
            this.emit();
          } else {
            this.errors.set(attachmentId, this.now());
            this.setTransient(attachmentId, ERROR_THUMBNAIL_STATE);
          }
          this.pump();
        },
        () => {
          if (this.disposed || controller.signal.aborted || this.inFlight.get(attachmentId) !== controller) return;
          this.inFlight.delete(attachmentId);
          this.errors.set(attachmentId, this.now());
          this.setTransient(attachmentId, ERROR_THUMBNAIL_STATE);
          this.pump();
        },
      );
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pendingQueue.length = 0;
    for (const controller of this.inFlight.values()) controller.abort();
    this.inFlight.clear();
    this.errors.clear();
    this.transientStates.clear();
    this.cache.clearScope(this.scopeKey);
    this.detachEvict?.();
    this.detachEvict = null;
    this.emit();
  }
}
