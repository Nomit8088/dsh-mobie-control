/**
 * Pure byte helpers for attachment chunking (protocol §5.10.2).
 *
 * Free of Expo/React imports so `node --test` can exercise the exact chunking
 * logic the platform business file upload path feeds to the bridge.
 */
import { MAX_ATTACHMENT_CHUNK_BYTES } from "./limits.ts";

/**
 * Split a byte buffer into sequential upload chunks.
 * The last chunk may be shorter; an empty buffer yields no chunks.
 * Views are subarrays (no copy) — callers must not mutate the source while a
 * upload is in flight.
 */
export function splitIntoChunks(bytes: Uint8Array, chunkBytes: number): Uint8Array[] {
  if (!Number.isSafeInteger(chunkBytes) || chunkBytes <= 0) {
    throw new RangeError("chunkBytes must be a positive safe integer");
  }
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
    chunks.push(bytes.subarray(offset, Math.min(offset + chunkBytes, bytes.length)));
  }
  return chunks;
}

/**
 * Raw-byte chunk size for one `attachment/chunk`.
 * `serverChunkBytes` is `attachment/begin.chunkBytes`; the phone never exceeds
 * it, the hello limits, or the frozen 96 KiB inbound-frame budget.
 */
export function uploadChunkBytes(serverChunkBytes: number, limitChunkBytes: number): number {
  const candidates = [serverChunkBytes, limitChunkBytes, MAX_ATTACHMENT_CHUNK_BYTES].filter(
    (value) => Number.isSafeInteger(value) && value > 0,
  );
  if (candidates.length === 0) return MAX_ATTACHMENT_CHUNK_BYTES;
  return Math.min(...candidates);
}

/** Bytes staged after appending one chunk; clamped to the declared total. */
export function nextReceived(received: number, chunkLength: number, total: number): number {
  return Math.min(Math.max(0, received) + Math.max(0, chunkLength), Math.max(0, total));
}
