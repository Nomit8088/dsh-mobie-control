/**
 * Deliverable byte reader (protocol §5.11): chunked window reads over the
 * pinned mobile/v3 socket, with version-conflict handling and cooperative
 * abort. RN-free on purpose so the window loop, conflict rules and base64
 * decode stay unit-testable under `node --test`.
 *
 * Security invariants (docs/shared/security.md):
 *  - the App sends ONLY `{sessionId, seq, index}` coordinates, never a path;
 *  - `kind === "binary"` must be requested with `purpose:"download"` — the
 *    host refuses `preview` anyway; the client refuses first to avoid a
 *    wasted round trip;
 *  - a `file/conflict` mid-download invalidates every chunk already fetched:
 *    the caller must discard its `.part` file and restart from offset 0.
 */
import type { DeliverableKind, FileReadValue, FileStatValue } from "@dsh-mobile/protocol";

/** Coordinates of one declared deliverable. `seq`/`index` are session-scoped. */
export interface DeliverableRef {
  sessionId: string;
  seq: number;
  index: number;
}

/** Minimal host API the reader needs (bound to the platform business file APIs). */
export interface DeliverableFileApi {
  stat(args: { sessionId: string; target: { seq: number; index: number }; expectedVersion?: string }): Promise<FileStatValue>;
  read(args: {
    sessionId: string;
    target: { seq: number; index: number };
    offset?: number;
    length?: number;
    purpose?: "preview" | "download";
    expectedVersion?: string;
  }): Promise<FileReadValue>;
}

const BASE64_LOOKUP = (() => {
  const table = new Int8Array(128).fill(-1);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let index = 0; index < alphabet.length; index += 1) {
    table[alphabet.charCodeAt(index)] = index;
  }
  return table;
})();

/**
 * Standard base64 (with padding) → bytes. Whitespace is ignored; anything
 * outside the alphabet or more than two `=` pads throws.
 */
export function decodeBase64(input: string): Uint8Array {
  const values: number[] = [];
  let padding = 0;
  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index);
    if (code === 61 /* = */) {
      padding += 1;
      continue;
    }
    if (code === 10 || code === 13 || code === 32) continue;
    const value = code < 128 ? (tableAt(code) ?? -1) : -1;
    if (value < 0) throw new Error("decodeBase64: invalid character at " + index);
    values.push(value);
  }
  if (padding > 2) throw new Error("decodeBase64: invalid padding");
  const out = new Uint8Array(Math.floor((values.length * 3) / 4));
  let outIndex = 0;
  let buffer = 0;
  let bits = 0;
  for (const value of values) {
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[outIndex] = (buffer >> bits) & 0xff;
      outIndex += 1;
    }
  }
  return out.subarray(0, outIndex);
}

function tableAt(code: number): number | undefined {
  const value = BASE64_LOOKUP[code];
  return value === -1 ? undefined : value;
}

/** Preview is only for text content; everything else is download-only. */
export function purposeForKind(kind: DeliverableKind | undefined): "preview" | "download" {
  return kind === "text" ? "preview" : "download";
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

export function abortError(): Error {
  const error = new Error("aborted");
  error.name = "AbortError";
  return error;
}

export interface DownloadOptions {
  /** Raw-byte cap per window; must be ≤ the host's `fileReadChunkBytes`. */
  chunkBytes: number;
  purpose: "preview" | "download";
  /** Version pin from a prior `file/stat`; every window re-checks it. */
  expectedVersion?: string;
  signal?: AbortSignal;
  onProgress?: (received: number, total: number | undefined) => void;
}

export interface DownloadOutcome {
  /** Version the completed download was read under. */
  version?: string;
  received: number;
}

/** Streaming byte destination backed by temp storage so large downloads stay off JS heap. */
export interface DownloadTempSink {
  write(chunk: Uint8Array): void | Promise<void>;
  reset(): void | Promise<void>;
  finish(): { uri: string; byteLength: number };
  cleanup(): void;
}

export interface TempDownloadOutcome extends DownloadOutcome {
  uri: string;
  byteLength: number;
}

/**
 * Stream one deliverable to `sink(chunk, offset)` in sequential windows until
 * EOF. Chunks arrive in order and are never re-delivered; on `file/conflict`
 * the error propagates and the caller must discard partial output (the
 * assembled bytes would mix two file versions).
 */
export async function downloadDeliverable(
  api: DeliverableFileApi,
  ref: DeliverableRef,
  options: DownloadOptions,
  sink: (chunk: Uint8Array, offset: number) => Promise<void>,
): Promise<DownloadOutcome> {
  let offset = 0;
  let received = 0;
  let version = options.expectedVersion;
  for (;;) {
    if (options.signal?.aborted) throw abortError();
    const value: FileReadValue = await api.read({
      sessionId: ref.sessionId,
      target: { seq: ref.seq, index: ref.index },
      offset,
      length: options.chunkBytes,
      purpose: options.purpose,
      ...(version === undefined ? {} : { expectedVersion: version }),
    });
    if (options.signal?.aborted) throw abortError();
    if (version !== undefined && value.version !== version) throw new Error("deliverable version changed during download");
    if (value.version !== undefined) version = value.version;
    const chunk = decodeBase64(value.data);
    if (value.offset !== offset || value.length !== chunk.length || chunk.length > options.chunkBytes || received + chunk.length > 64 * 1024 * 1024) throw new Error("invalid deliverable byte window");
    if (value.bytes !== undefined && (offset + chunk.length > value.bytes || value.eof && offset + chunk.length !== value.bytes)) throw new Error("incomplete deliverable byte window");
    if (chunk.length > 0) {
      await sink(chunk, offset);
      received += chunk.length;
      offset += chunk.length;
      options.onProgress?.(received, value.bytes);
    }
    // eof when the host knows the size, else an empty window is the only
    // reliable terminator (readByteRange returns empty at/past EOF).
    if (value.eof || chunk.length === 0) {
      return { ...(version === undefined ? {} : { version }), received };
    }
  }
}

/** Stream deliverable chunks into a disposable temp sink, cleaning up on abort or error. */
export async function downloadDeliverableToSink(
  api: DeliverableFileApi,
  ref: DeliverableRef,
  options: DownloadOptions,
  sink: DownloadTempSink,
): Promise<TempDownloadOutcome> {
  try {
    const outcome = await downloadDeliverable(api, ref, options, async (chunk) => {
      await sink.write(chunk);
    });
    const completed = sink.finish();
    return { ...outcome, ...completed };
  } catch (error) {
    sink.cleanup();
    throw error;
  }
}
