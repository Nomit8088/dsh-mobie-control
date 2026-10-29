import test from "node:test";
import assert from "node:assert/strict";
import { BRIDGE_CAPABILITIES, CAP_FILE, CAP_FILE_PREVIEW, CAP_FILE_RESOURCE, DEFAULT_LIMITS, FILE_PREVIEW_LIMITS } from "../src/constants.ts";
import { encodeFrame, parseInboundFrame, frameByteLength, makeResOk } from "../src/frames.ts";

test("derived preview and resource requests roundtrip without changing original file methods", () => {
  assert.ok(BRIDGE_CAPABILITIES.includes(CAP_FILE));
  assert.ok(BRIDGE_CAPABILITIES.includes(CAP_FILE_PREVIEW));
  assert.ok(BRIDGE_CAPABILITIES.includes(CAP_FILE_RESOURCE));
  const target = { seq: 7, index: 1 };
  for (const [method, args] of [
    ["file/preview/stat", { sessionId: "s1", target, format: "pdf", expectedSourceVersion: "source-v1" }],
    ["file/preview/read", { sessionId: "s1", target, format: "pdf", expectedSourceVersion: "source-v1", expectedVersion: "pdf-v1", offset: 256, length: 256 }],
    ["file/preview/abort", { sessionId: "s1", target, format: "pdf" }],
    ["file/resource/stat", { sessionId: "s1", target, relativePath: "images/hello%20world.png", expectedSourceVersion: "source-v1" }],
    ["file/resource/read", { sessionId: "s1", target, relativePath: "main.js", expectedVersion: "resource-v1", offset: 0, length: 256 }],
    ["file/resource/abort", { sessionId: "s1", target }],
  ]) {
    const frame = { t: "req", id: "r1", method, args };
    assert.deepEqual(parseInboundFrame(encodeFrame(frame)), frame);
    assert.equal("path" in args, false);
  }
});

test("derived binary windows fit outbound frames and shared limits bound source and retained PDF", () => {
  const value = { data: Buffer.alloc(DEFAULT_LIMITS.fileReadChunkBytes).toString("base64"), length: DEFAULT_LIMITS.fileReadChunkBytes, offset: 0, bytes: FILE_PREVIEW_LIMITS.maxBytes, eof: false, version: "v".repeat(64), sourceVersion: "source-v1" };
  assert.ok(frameByteLength(makeResOk("r1", value)) < DEFAULT_LIMITS.maxFrameBytes);
  assert.ok(FILE_PREVIEW_LIMITS.resourceMaxBytes <= DEFAULT_LIMITS.fileMaxBytes);
  assert.ok(FILE_PREVIEW_LIMITS.maxBytes <= FILE_PREVIEW_LIMITS.cacheMaxBytes);
  assert.ok(FILE_PREVIEW_LIMITS.cacheMaxEntries > 0);
  assert.ok(FILE_PREVIEW_LIMITS.cacheTtlMs > 0);
});
