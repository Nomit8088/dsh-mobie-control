/**
 * Pure attachment logic tests (no Expo / React Native imports):
 * chunk splitting + base64 round-trip, size/count validation, id generation and
 * image normalisation helpers.
 *
 * Run with: node --test apps/mobile/test/attachment.logic.test.mjs
 */
import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_LIMITS, base64Decode, base64Encode } from "@dsh-mobile/protocol";
import { splitIntoChunks, uploadChunkBytes, nextReceived } from "../src/attachments/bytes.ts";
import {
  ATTACHMENT_UNAVAILABLE_TEXT,
  DEFAULT_ATTACHMENT_LIMITS,
  IMAGE_QUALITY_STEPS,
  MAX_ATTACHMENT_CHUNK_BYTES,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_DIMENSION,
  attachmentCountError,
  attachmentSizeError,
  formatByteSize,
  imageMediaTypeOf,
  imageResizeFor,
  imageTargetMaxBytes,
  isAttachmentLocalId,
  isSupportedImageMediaType,
  jpegNameFor,
  makeAttachmentLocalId,
  normalizeAttachmentLimits,
} from "../src/attachments/limits.ts";

function payload(length) {
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index += 1) bytes[index] = (index * 37 + 11) % 256;
  return bytes;
}

function concat(parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

test("splitIntoChunks: exact, partial, empty and invalid chunk sizes", () => {
  const exact = splitIntoChunks(payload(20), 10);
  assert.equal(exact.length, 2);
  assert.deepEqual([...exact[0]], [...payload(20).subarray(0, 10)]);
  assert.deepEqual([...exact[1]], [...payload(20).subarray(10, 20)]);

  const partial = splitIntoChunks(payload(25), 10);
  assert.equal(partial.length, 3);
  assert.equal(partial[2].length, 5);
  assert.deepEqual(concat(partial), payload(25));

  assert.deepEqual(splitIntoChunks(new Uint8Array(0), 10), []);
  assert.throws(() => splitIntoChunks(payload(1), 0), RangeError);
  assert.throws(() => splitIntoChunks(payload(1), -1), RangeError);
  assert.throws(() => splitIntoChunks(payload(1), 1.5), RangeError);
});

test("splitIntoChunks chunks base64 round-trip to the original bytes", () => {
  const original = payload(1024 + 7);
  const chunks = splitIntoChunks(original, 300);
  const encoded = chunks.map((chunk) => base64Encode(chunk));
  // Standard base64 with padding (bridge decodes with a strict decoder).
  for (const text of encoded) {
    assert.match(text, /^[A-Za-z0-9+/]*={0,2}$/);
  }
  const decoded = encoded.map((text) => base64Decode(text));
  assert.deepEqual(concat(decoded), original);
});

test("splitIntoChunks never exceeds the 96 KiB bridge chunk cap", () => {
  const chunks = splitIntoChunks(payload(MAX_ATTACHMENT_CHUNK_BYTES * 2 + 1), MAX_ATTACHMENT_CHUNK_BYTES);
  assert.equal(chunks.length, 3);
  assert.equal(chunks[0].length, MAX_ATTACHMENT_CHUNK_BYTES);
  assert.equal(chunks[2].length, 1);
});

test("uploadChunkBytes: min(server, hello limit, frozen 96 KiB)", () => {
  assert.equal(uploadChunkBytes(8, 96 * 1024), 8);
  assert.equal(uploadChunkBytes(512 * 1024, 64 * 1024), 64 * 1024);
  assert.equal(uploadChunkBytes(512 * 1024, 512 * 1024), MAX_ATTACHMENT_CHUNK_BYTES);
  // Invalid server value falls back to the hello limit (clamped to 96 KiB).
  assert.equal(uploadChunkBytes(Number.NaN, 100 * 1024), MAX_ATTACHMENT_CHUNK_BYTES);
  assert.equal(uploadChunkBytes(-1, 32 * 1024), 32 * 1024);
});

test("nextReceived clamps to the declared total", () => {
  assert.equal(nextReceived(0, 10, 25), 10);
  assert.equal(nextReceived(20, 10, 25), 25);
  assert.equal(nextReceived(25, 10, 25), 25);
  assert.equal(nextReceived(-5, 4, 25), 4);
});

test("default attachment limits mirror the protocol defaults", () => {
  assert.deepEqual(DEFAULT_ATTACHMENT_LIMITS, {
    maxBytes: DEFAULT_LIMITS.attachmentMaxBytes,
    chunkBytes: DEFAULT_LIMITS.attachmentChunkBytes,
    maxCount: DEFAULT_LIMITS.attachmentMaxCount,
    ttlMs: DEFAULT_LIMITS.attachmentTtlMs,
  });
  assert.equal(DEFAULT_ATTACHMENT_LIMITS.maxCount, 6);
  assert.equal(DEFAULT_ATTACHMENT_LIMITS.chunkBytes, 96 * 1024);
});

test("normalizeAttachmentLimits keeps defaults for invalid values", () => {
  assert.deepEqual(normalizeAttachmentLimits(undefined), DEFAULT_ATTACHMENT_LIMITS);
  assert.deepEqual(normalizeAttachmentLimits(null), DEFAULT_ATTACHMENT_LIMITS);
  assert.deepEqual(
    normalizeAttachmentLimits({ maxBytes: 1000, chunkBytes: -1, maxCount: 2.5, ttlMs: 60000 }),
    {
      maxBytes: 1000,
      chunkBytes: DEFAULT_ATTACHMENT_LIMITS.chunkBytes,
      maxCount: DEFAULT_ATTACHMENT_LIMITS.maxCount,
      ttlMs: 60000,
    },
  );
});

test("makeAttachmentLocalId: u_ prefix, URL-safe and deterministic", () => {
  const localId = makeAttachmentLocalId(1_760_000_000_000, () => 0.5);
  assert.match(localId, /^u_[a-z0-9]+$/);
  assert.ok(isAttachmentLocalId(localId));
  assert.equal(localId, makeAttachmentLocalId(1_760_000_000_000, () => 0.5));
  assert.ok(localId.length >= 8 && localId.length <= 128);
  assert.equal(isAttachmentLocalId("short"), false);
  assert.equal(isAttachmentLocalId("u_has space"), false);
  assert.equal(isAttachmentLocalId("u_" + "a".repeat(200)), false);
});

test("formatByteSize and attachmentSizeError use localized limits", () => {
  assert.equal(formatByteSize(512), "512 B");
  assert.equal(formatByteSize(1536), "1.5 KB");
  assert.equal(formatByteSize(20 * 1024 * 1024), "20 MB");
  assert.equal(attachmentSizeError(1024, 2048), undefined);
  assert.match(attachmentSizeError(4096, 2048), /文件超过大小上限/);
  assert.match(attachmentSizeError(4096, 2048, "image"), /图片超过大小上限/);
  assert.match(attachmentSizeError(4096, 2048), /4 KB/);
  assert.match(attachmentSizeError(Number.NaN, 2048), /无法读取文件大小/);
});

test("attachmentCountError reports the remaining slots", () => {
  assert.equal(attachmentCountError(2, 2), undefined);
  assert.match(attachmentCountError(3, 2), /最多还能添加 2 个附件/);
  assert.match(attachmentCountError(1, 0), /附件数量已达上限/);
});

test("image helpers: target cap, JPEG name, resize hint, media types", () => {
  assert.equal(imageTargetMaxBytes({ maxBytes: 50 * 1024 * 1024, chunkBytes: 96 * 1024, maxCount: 6, ttlMs: 1 }), MAX_IMAGE_BYTES);
  assert.equal(imageTargetMaxBytes({ maxBytes: 2 * 1024 * 1024, chunkBytes: 96 * 1024, maxCount: 6, ttlMs: 1 }), 2 * 1024 * 1024);

  assert.equal(jpegNameFor("IMG_0001.HEIC", "fallback.jpg"), "IMG_0001.jpg");
  assert.equal(jpegNameFor("photo", "fallback.jpg"), "photo.jpg");
  assert.equal(jpegNameFor(undefined, "photo-1.jpg"), "photo-1.jpg");
  assert.equal(jpegNameFor("   ", "photo-1.jpg"), "photo-1.jpg");

  assert.equal(imageResizeFor(1024, 768), undefined);
  assert.deepEqual(imageResizeFor(4096, 2048), { width: MAX_IMAGE_DIMENSION });
  assert.deepEqual(imageResizeFor(2000, 4000), { height: MAX_IMAGE_DIMENSION });
  assert.equal(imageResizeFor(0, 4000), undefined);
  assert.deepEqual(IMAGE_QUALITY_STEPS, [0.8, 0.6, 0.4]);

  assert.equal(isSupportedImageMediaType("image/jpeg"), true);
  assert.equal(isSupportedImageMediaType("IMAGE/PNG"), true);
  assert.equal(isSupportedImageMediaType("application/pdf"), false);
  assert.equal(imageMediaTypeOf("image/webp"), "image/webp");
  assert.equal(imageMediaTypeOf("text/plain"), undefined);
});

test("attachment unavailable copy is localized", () => {
  assert.match(ATTACHMENT_UNAVAILABLE_TEXT, /当前电脑不支持附件发送/);
});
