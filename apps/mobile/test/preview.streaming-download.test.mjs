import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NAS_LIMITS } from "@dsh-mobile/protocol";
import { downloadDeliverableToSink } from "../src/preview/reader.ts";
import { createPlatformNasClient } from "../src/protocol/platform-nas.ts";

function nodeTempSink(dir, name) {
  const path = join(dir, name);
  writeFileSync(path, Buffer.alloc(0));
  let byteLength = 0;
  let cleaned = false;
  return {
    get cleaned() { return cleaned; },
    write(chunk) {
      appendFileSync(path, chunk);
      byteLength += chunk.length;
    },
    reset() {
      writeFileSync(path, Buffer.alloc(0));
      byteLength = 0;
    },
    finish() {
      return { uri: path, byteLength };
    },
    cleanup() {
      cleaned = true;
      rmSync(path, { force: true });
    },
  };
}

test("downloadDeliverableToSink streams chunks directly to temp file and cleans up on abort", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cetus-stream-dl-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const payload = Buffer.from("hello-streaming-chunk-data!");
  const sink = nodeTempSink(dir, "bundle.bin");
  const outcome = await downloadDeliverableToSink({
    stat: async () => ({ name: "bundle.bin", kind: "binary", inWorkspace: true, bytes: payload.length, version: "v1" }),
    read: async ({ offset = 0 }) => {
      const slice = payload.subarray(offset, offset + 10);
      return {
        kind: "binary", offset, length: slice.length, bytes: payload.length,
        data: slice.toString("base64"), version: "v1", eof: offset + slice.length >= payload.length,
      };
    },
  }, { sessionId: "s1", seq: 1, index: 0 }, { chunkBytes: 10, purpose: "download", expectedVersion: "v1" }, sink);

  assert.equal(outcome.byteLength, payload.length);
  assert.deepEqual(readFileSync(outcome.uri), payload);

  const abortedSink = nodeTempSink(dir, "aborted.bin");
  const controller = new AbortController();
  await assert.rejects(downloadDeliverableToSink({
    stat: async () => ({ name: "aborted.bin", kind: "binary", inWorkspace: true, bytes: payload.length, version: "v1" }),
    read: async () => {
      controller.abort();
      return { kind: "binary", offset: 0, length: 5, bytes: payload.length, data: payload.subarray(0, 5).toString("base64"), version: "v1", eof: false };
    },
  }, { sessionId: "s1", seq: 1, index: 0 }, { chunkBytes: 5, purpose: "download", signal: controller.signal }, abortedSink), { name: "AbortError" });
  assert.equal(abortedSink.cleaned, true);
  assert.equal(existsSync(join(dir, "aborted.bin")), false);
});

test("PlatformNasClient.readToSink streams chunks without full allocation and cleans up on conflict", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cetus-nas-stream-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const data = Buffer.alloc(NAS_LIMITS.chunkBytes + 17, 0x42);
  let version = "a".repeat(64);
  const client = createPlatformNasClient({
    request: async (method, args) => {
      assert.equal(method, "nas/read");
      const slice = data.subarray(args.offset, args.offset + args.length);
      return { bytesBase64: slice.toString("base64"), offset: args.offset, size: data.length, version };
    },
  }, () => "ready");

  const sink = nodeTempSink(dir, "nas.bin");
  const target = { resourceId: `nas_${Buffer.alloc(16, 2).toString("base64url")}`, path: ["big.bin"] };
  const result = await client.readToSink(target, { signal: new AbortController().signal, isCurrent: () => true }, NAS_LIMITS.fileBytes, sink);
  assert.equal(result.byteLength, data.length);
  assert.deepEqual(readFileSync(result.uri), data);

  const conflictSink = nodeTempSink(dir, "conflict.bin");
  let call = 0;
  const conflictClient = createPlatformNasClient({
    request: async (_method, args) => {
      call += 1;
      const v = call === 1 ? "a".repeat(64) : "b".repeat(64);
      const slice = data.subarray(args.offset, args.offset + args.length);
      return { bytesBase64: slice.toString("base64"), offset: args.offset, size: data.length, version: v };
    },
  }, () => "ready");
  await assert.rejects(
    conflictClient.readToSink(target, { signal: new AbortController().signal, isCurrent: () => true }, NAS_LIMITS.fileBytes, conflictSink),
    { code: "file/conflict" },
  );
  assert.equal(conflictSink.cleaned, true);
  assert.equal(existsSync(join(dir, "conflict.bin")), false);
});
