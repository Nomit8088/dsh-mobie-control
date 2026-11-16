/**
 * KeyValueStore backed by expo-secure-store (Android Keystore encryption).
 *
 * `createSecureStore(prefix)` creates a namespaced store: every logical key the
 * caller uses is stored as `prefix + key`, so the bootstrap can hand different
 * namespaces to different consumers (settings / protocol client / host
 * bindings) without them knowing about each other. `keys()` still reports the
 * caller-facing logical keys.
 *
 * Two Android specifics are handled here:
 * - SecureStore keys may only contain alphanumerics, '.', '-', '_' (no slashes),
 *   so logical keys are hex-encoded into a physical `k_<hex>` key;
 * - the value size is documented with a 2048-byte limit, and a HostBinding +
 *   signed certificate easily exceeds it. Values are therefore chunked into
 *   <1800-byte pieces with a small manifest, and transparently re-assembled on
 *   get(). Small values stay single-key.
 *
 * Update ordering (A11) and deletion honesty (A12):
 * - every chunked write claims a fresh generation tag, so the pieces of the new
 *   value never overwrite the pieces of the old one; the base key holds the
 *   manifest and is written last, so it is the commit point. A failure before
 *   that commit leaves the previous manifest and chunks byte-for-byte intact
 *   (the not-yet-committed chunks are rolled back);
 * - deleting a key removes its chunk records first and the manifest last, and a
 *   real delete failure is propagated instead of being reported as success.
 */
import * as SecureStore from "expo-secure-store";

import type { KeyValueStore } from "../contracts/storage.ts";

const CHUNK_SUFFIX = "_c";
const GEN_SUFFIX = "_g";
const SINGLE_VALUE_MAX_BYTES = 1800;
const INDEX_LOGICAL_SUFFIX = "__dsh_kv_index";
const TEXT_ENCODER_AVAILABLE = typeof TextEncoder !== "undefined";

/** UTF-8 byte length without relying on TextEncoder being present in Hermes. */
export function utf8ByteLength(value: string): number {
  if (TEXT_ENCODER_AVAILABLE) return new TextEncoder().encode(value).length;
  let bytes = 0;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return bytes;
}

/** Split a string into pieces whose UTF-8 encoding stays under the budget. */
export function splitUtf8Chunks(value: string, maxBytes: number): string[] {
  const chunks: string[] = [];
  let current = "";
  let currentBytes = 0;
  for (const char of value) {
    const charBytes = utf8ByteLength(char);
    if (currentBytes + charBytes > maxBytes && current.length > 0) {
      chunks.push(current);
      current = "";
      currentBytes = 0;
    }
    current += char;
    currentBytes += charBytes;
  }
  if (current.length > 0 || chunks.length === 0) chunks.push(current);
  return chunks;
}

function hexEncode(value: string): string {
  let result = "";
  for (let index = 0; index < value.length; index += 1) {
    result += value.charCodeAt(index).toString(16).padStart(4, "0");
  }
  return result;
}

/** Map a logical (namespaced) key to the physical SecureStore key alphabet. */
export function physicalKey(logicalKey: string): string {
  return "k_" + hexEncode(logicalKey);
}

interface ChunkManifest {
  __dsh_chunks: number;
  /**
   * Generation tag of a chunked value written by the "write new chunks first"
   * path (A11). Absent on manifests written by the previous layout, whose chunks
   * live at `<base>_c<i>`; tagged manifests use `<base>_g<gen>_c<i>`.
   */
  __dsh_gen?: string;
}

/** Generation tokens only use SecureStore's key alphabet (alphanumerics). */
const GEN_PATTERN = /^[0-9a-z]{1,32}$/;

function isChunkManifest(value: unknown): value is ChunkManifest {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  if (typeof record.__dsh_chunks !== "number" || !Number.isSafeInteger(record.__dsh_chunks) || record.__dsh_chunks <= 0) return false;
  if (record.__dsh_gen === undefined) return true;
  return typeof record.__dsh_gen === "string" && GEN_PATTERN.test(record.__dsh_gen);
}

function chunkKeyFor(base: string, manifest: ChunkManifest, index: number): string {
  const generation = manifest.__dsh_gen;
  const prefix = generation === undefined ? base + CHUNK_SUFFIX : base + GEN_SUFFIX + generation + CHUNK_SUFFIX;
  return prefix + String(index);
}

function newGeneration(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/**
 * Deletes one physical key.
 *
 * A key that is already absent is deleted idempotently (nothing to do); a real
 * storage failure is re-thrown so callers can report it instead of pretending the
 * value is gone (A12). expo-secure-store does not distinguish "missing" from
 * "failed" in its error, so the outcome is re-checked by reading the key.
 */
async function deletePhysical(key: string): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(key);
    return;
  } catch (error) {
    let remaining: string | null;
    try {
      remaining = await SecureStore.getItemAsync(key);
    } catch {
      throw error;
    }
    if (remaining === null) return;
    throw error;
  }
}

/** Best-effort delete used only for records that must not fail the operation. */
async function deleteQuietly(key: string): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(key);
  } catch {
    // Abandoned/rolled-back records are unreachable legacy data, never the value
    // the caller asked for: failing here would report a failed write that did
    // commit (or a failed delete whose records are already gone).
  }
}

/** Strictly delete every chunk of `manifest`, then the manifest (A12). */
async function deleteChunkLayout(physical: string, manifest: ChunkManifest): Promise<void> {
  for (let index = 0; index < manifest.__dsh_chunks; index += 1) {
    await deletePhysical(chunkKeyFor(physical, manifest, index));
  }
  await deletePhysical(physical);
}

/** Read the manifest of the currently committed chunked layout, if any. */
async function readCommittedManifest(physical: string, strict = false): Promise<ChunkManifest | null> {
  const raw = await SecureStore.getItemAsync(physical);
  if (raw === null || !raw.startsWith("{") || !raw.includes("__dsh_chunks")) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isChunkManifest(parsed)) return parsed;
  } catch (error) {
    if (strict) throw error;
  }
  if (strict) throw new Error("SecureStore chunk manifest is corrupt");
  return null;
}

async function readValue(physical: string, strict = false): Promise<string | null> {
  const raw = await SecureStore.getItemAsync(physical);
  if (raw === null) return null;
  if (raw.startsWith("{") && raw.includes("__dsh_chunks")) {
    let manifest: unknown;
    try {
      manifest = JSON.parse(raw);
    } catch (error) {
      if (strict) throw error;
      return raw;
    }
    if (!isChunkManifest(manifest)) {
      if (strict) throw new Error("SecureStore chunk manifest is corrupt");
      return raw;
    }
    let assembled = "";
    for (let index = 0; index < manifest.__dsh_chunks; index += 1) {
      const chunk = await SecureStore.getItemAsync(chunkKeyFor(physical, manifest, index));
      if (chunk === null) {
        if (strict) throw new Error("SecureStore committed chunk is missing");
        return null;
      }
      assembled += chunk;
    }
    return assembled;
  }
  return raw;
}

/** Drop the chunk records of a layout whose manifest is no longer the current one. */
async function dropSupersededChunks(physical: string, manifest: ChunkManifest): Promise<void> {
  for (let index = 0; index < manifest.__dsh_chunks; index += 1) {
    await deleteQuietly(chunkKeyFor(physical, manifest, index));
  }
}

/**
 * Write `value` at `physical` without ever destroying the committed value first.
 *
 * Chunked values are written under a fresh generation tag and the manifest is
 * written last: until that manifest write succeeds, reads still resolve through
 * the previous manifest and its chunks. A failure while writing chunks rolls the
 * partially written generation back and re-throws, so the caller sees the error
 * while the old binding stays readable (A11).
 */
async function writeValue(physical: string, value: string, strict = false): Promise<void> {
  const previous = await readCommittedManifest(physical, strict).catch((error: unknown) => { if (strict) throw error; return null; });
  if (utf8ByteLength(value) <= SINGLE_VALUE_MAX_BYTES) {
    // Single-key path unchanged: the base key is the whole value and its write is
    // the commit point.
    await SecureStore.setItemAsync(physical, value);
    if (previous !== null) await dropSupersededChunks(physical, previous);
    return;
  }
  const chunks = splitUtf8Chunks(value, SINGLE_VALUE_MAX_BYTES);
  const manifest: ChunkManifest = { __dsh_chunks: chunks.length, __dsh_gen: newGeneration() };
  const writtenKeys: string[] = [];
  try {
    for (let index = 0; index < chunks.length; index += 1) {
      const chunkKey = chunkKeyFor(physical, manifest, index);
      writtenKeys.push(chunkKey);
      await SecureStore.setItemAsync(chunkKey, chunks[index] ?? "");
    }
    // Commit point: reads only switch to the new chunks once this succeeds.
    await SecureStore.setItemAsync(physical, JSON.stringify(manifest));
  } catch (error) {
    for (const key of writtenKeys) await deleteQuietly(key);
    throw error;
  }
  if (previous !== null) await dropSupersededChunks(physical, previous);
}

/**
 * Creates an Android KeyValueStore namespaced under `prefix`.
 * UI callers retain tolerant index reads. `strict` is reserved for migrations:
 * index I/O/corruption and incomplete committed chunks abort startup instead of
 * allowing a purge to report success while old authority remains on disk.
 */
export function createSecureStore(prefix = "", options: { strict?: boolean } = {}): KeyValueStore {
  const strict = options.strict === true;
  const indexPhysical = physicalKey(prefix + INDEX_LOGICAL_SUFFIX);
  const physicalFor = (key: string): string => physicalKey(prefix + key);

  async function readIndex(): Promise<string[]> {
    try {
      const raw = await SecureStore.getItemAsync(indexPhysical);
      if (raw === null) return [];
      const parsed: unknown = JSON.parse(raw);
      if (strict && (!Array.isArray(parsed) || parsed.some((item: unknown) => typeof item !== "string"))) {
        throw new Error("SecureStore key index is corrupt");
      }
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((item): item is string => typeof item === "string");
    } catch (error) {
      if (strict) throw error;
      return [];
    }
  }

  async function writeIndex(keys: string[]): Promise<void> {
    await SecureStore.setItemAsync(indexPhysical, JSON.stringify([...new Set(keys)]));
  }

  return {
    async get(key) {
      return readValue(physicalFor(key), strict);
    },
    async set(key, value) {
      // Migrations must prove the index readable before mutating a value.
      const before = strict ? await readIndex() : undefined;
      await writeValue(physicalFor(key), value, strict);
      const index = before ?? await readIndex();
      if (!index.includes(key)) await writeIndex([...index, key]);
    },
    async delete(key) {
      // Delete the value first: chunk records, then the manifest. A real storage
      // failure is propagated (and the index keeps the key) instead of reporting
      // a success the user could rely on when the secret is still there (A12).
      const before = strict ? await readIndex() : undefined;
      const physical = physicalFor(key);
      const committed = await readCommittedManifest(physical, strict);
      if (committed !== null) {
        await deleteChunkLayout(physical, committed);
      } else {
        await deletePhysical(physical);
      }
      const index = before ?? await readIndex();
      await writeIndex(index.filter((item) => item !== key));
    },
    async keys(filterPrefix) {
      const index = await readIndex();
      if (filterPrefix === undefined) return index;
      return index.filter((key) => key.startsWith(filterPrefix));
    },
  };
}
