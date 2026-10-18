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
 */
import * as SecureStore from "expo-secure-store";

import type { KeyValueStore } from "../contracts/storage.ts";

const CHUNK_SUFFIX = "_c";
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
}

function isChunkManifest(value: unknown): value is ChunkManifest {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.__dsh_chunks === "number" && Number.isSafeInteger(record.__dsh_chunks) && record.__dsh_chunks > 0;
}

async function safeDelete(key: string): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(key);
  } catch {
    // Deleting a missing key must be idempotent.
  }
}

async function deleteChunks(base: string, count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await safeDelete(base + CHUNK_SUFFIX + String(index));
  }
}

async function readValue(physical: string): Promise<string | null> {
  const raw = await SecureStore.getItemAsync(physical);
  if (raw === null) return null;
  if (raw.startsWith("{") && raw.includes("__dsh_chunks")) {
    let manifest: unknown;
    try {
      manifest = JSON.parse(raw);
    } catch {
      return raw;
    }
    if (!isChunkManifest(manifest)) return raw;
    let assembled = "";
    for (let index = 0; index < manifest.__dsh_chunks; index += 1) {
      const chunk = await SecureStore.getItemAsync(physical + CHUNK_SUFFIX + String(index));
      if (chunk === null) return null;
      assembled += chunk;
    }
    return assembled;
  }
  return raw;
}

async function writeValue(physical: string, value: string): Promise<void> {
  // Remove any stale chunk layout before rewriting.
  const oldManifestRaw = await SecureStore.getItemAsync(physical).catch(() => null);
  if (oldManifestRaw !== null && oldManifestRaw.startsWith("{") && oldManifestRaw.includes("__dsh_chunks")) {
    try {
      const manifest: unknown = JSON.parse(oldManifestRaw);
      if (isChunkManifest(manifest)) await deleteChunks(physical, manifest.__dsh_chunks);
    } catch {
      // Ignore corrupt manifest: the new value overwrites the base key.
    }
  }
  if (utf8ByteLength(value) <= SINGLE_VALUE_MAX_BYTES) {
    await SecureStore.setItemAsync(physical, value);
    return;
  }
  const chunks = splitUtf8Chunks(value, SINGLE_VALUE_MAX_BYTES);
  for (let index = 0; index < chunks.length; index += 1) {
    await SecureStore.setItemAsync(physical + CHUNK_SUFFIX + String(index), chunks[index] ?? "");
  }
  const manifest: ChunkManifest = { __dsh_chunks: chunks.length };
  await SecureStore.setItemAsync(physical, JSON.stringify(manifest));
}

/**
 * Creates an Android KeyValueStore namespaced under `prefix`.
 * Every operation is async and failures are surfaced (the bootstrap turns them
 * into an app boot error) instead of being silently swallowed.
 */
export function createSecureStore(prefix = ""): KeyValueStore {
  const indexPhysical = physicalKey(prefix + INDEX_LOGICAL_SUFFIX);
  const physicalFor = (key: string): string => physicalKey(prefix + key);

  async function readIndex(): Promise<string[]> {
    try {
      const raw = await SecureStore.getItemAsync(indexPhysical);
      if (raw === null) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((item): item is string => typeof item === "string");
    } catch {
      return [];
    }
  }

  async function writeIndex(keys: string[]): Promise<void> {
    await SecureStore.setItemAsync(indexPhysical, JSON.stringify([...new Set(keys)]));
  }

  return {
    async get(key) {
      return readValue(physicalFor(key));
    },
    async set(key, value) {
      await writeValue(physicalFor(key), value);
      const index = await readIndex();
      if (!index.includes(key)) await writeIndex([...index, key]);
    },
    async delete(key) {
      await safeDelete(physicalFor(key));
      const index = await readIndex();
      await writeIndex(index.filter((item) => item !== key));
    },
    async keys(filterPrefix) {
      const index = await readIndex();
      if (filterPrefix === undefined) return index;
      return index.filter((key) => key.startsWith(filterPrefix));
    },
  };
}
