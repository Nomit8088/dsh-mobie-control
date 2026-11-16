/**
 * Real AppClient attachment upload tests against the fake mobile/v2 bridge:
 * begin/chunk/commit wiring, chunk size + base64 payloads, resume from a
 * partially staged upload, capability gating, non-retryable abort and
 * `sendContent`.
 *
 * Run with: node --test apps/mobile/test/attachment.client.test.mjs
 */
import assert from "node:assert/strict";
import test from "node:test";

import { BRIDGE_CAPABILITIES, base64Decode } from "@dsh-mobile/protocol";
import { createAppClient } from "../src/protocol/app-client.ts";
import { createNodeCrypto } from "../src/transport/node.ts";
import { FakeTransport, createFakeBridge, sleep } from "./protocol.fake-peer.mjs";

async function waitUntil(predicate, timeoutMs = 8_000, label = "condition") {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await predicate();
    if (result !== undefined && result !== false && result !== null) return result;
    await sleep(5);
  }
  throw new Error("timeout waiting for " + label);
}

class MemoryStore {
  constructor() {
    this.map = new Map();
  }
  async get(key) {
    return this.map.get(key) ?? null;
  }
  async set(key, value) {
    this.map.set(key, value);
  }
  async delete(key) {
    this.map.delete(key);
  }
  async keys(prefix = "") {
    return [...this.map.keys()].filter((key) => key.startsWith(prefix));
  }
}

function makeEvents() {
  return {
    onPhase: () => undefined,
    onEvent: () => undefined,
    onAssistant: () => undefined,
    onSubEnd: () => undefined,
    onApproval: () => undefined,
    onQuestion: () => undefined,
    onInteractionClosed: () => undefined,
    onBindingRevoked: () => undefined,
    onResyncRequired: () => undefined,
    onAssistantRebaseline: () => undefined,
  };
}

async function makeApp(bridgeOptions = {}) {
  const transport = new FakeTransport();
  const crypto = createNodeCrypto();
  const device = await crypto.ensureIdentity();
  const bridge = await createFakeBridge(transport, { expectedDevice: device, ...bridgeOptions });
  const binding = await bridge.hostBinding({
    deviceId: device.deviceId,
    devicePubKey: device.publicKeyB64url,
  });
  const client = createAppClient({
    transport,
    crypto,
    store: new MemoryStore(),
    events: makeEvents(),
    appVersion: "0.0.1-test",
    platform: "test",
    backoff: { minMs: 10, maxMs: 40 },
  });
  await client.connectHost(binding);
  return { transport, bridge, binding, client };
}

function payload(length) {
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index += 1) bytes[index] = (index * 29 + 5) % 256;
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

/**
 * Minimal bridge-side attachment staging emulation (protocol §5.10.2):
 * idempotent begin, sequential chunks, idempotent commit and abort.
 */
function serveAttachments(bridge, options = {}) {
  const chunkBytes = options.chunkBytes ?? 8;
  const uploads = new Map();
  const requests = { begin: [], chunk: [], commit: [], abort: [] };
  if (options.seed !== undefined) {
    uploads.set(options.uploadId, {
      uploadId: options.uploadId,
      bytes: options.seed.slice(),
      name: "seed.bin",
      kind: "file",
    });
  }
  bridge.on("attachment/begin", (args) => {
    requests.begin.push(args);
    let upload = uploads.get(args.uploadId);
    if (upload === undefined) {
      upload = { uploadId: args.uploadId, bytes: new Uint8Array(0), name: args.name, kind: args.kind, mediaType: args.mediaType };
      uploads.set(args.uploadId, upload);
    }
    return {
      uploadId: upload.uploadId,
      received: upload.bytes.length,
      nextIndex: Math.ceil(upload.bytes.length / chunkBytes),
      chunkBytes,
      expiresAt: Date.now() + 60_000,
    };
  });
  bridge.on("attachment/chunk", (args) => {
    requests.chunk.push({ index: args.index, data: args.data });
    const upload = uploads.get(args.uploadId);
    if (upload === undefined) {
      return { __error: { code: "attachment/not-found", message: "unknown upload", retryable: false } };
    }
    if (options.failChunkAt !== undefined && args.index === options.failChunkAt) {
      return { __error: { code: "attachment/invalid-chunk", message: "forced chunk failure", retryable: false } };
    }
    const chunk = base64Decode(args.data);
    upload.bytes = concat([upload.bytes, chunk]);
    return { received: upload.bytes.length, nextIndex: args.index + 1 };
  });
  bridge.on("attachment/commit", (args) => {
    requests.commit.push(args);
    const upload = uploads.get(args.uploadId);
    if (upload === undefined) {
      return { __error: { code: "attachment/not-found", message: "unknown upload", retryable: false } };
    }
    return {
      attachmentId: "att_" + args.uploadId,
      kind: upload.kind ?? "file",
      name: upload.name ?? args.uploadId,
      ...(upload.mediaType === undefined ? {} : { mediaType: upload.mediaType }),
      byteLength: upload.bytes.length,
      expiresAt: Date.now() + 30 * 60_000,
    };
  });
  bridge.on("attachment/abort", (args) => {
    requests.abort.push(args);
    uploads.delete(args.uploadId);
    return {};
  });
  return { requests, uploads, chunkBytes };
}

test("uploadAttachment: begin -> sequential chunks -> commit with base64 payloads", async () => {
  const harness = await makeApp();
  const server = serveAttachments(harness.bridge, { chunkBytes: 9 });
  const bytes = payload(25);
  const progress = [];
  const uploaded = await harness.client.uploadAttachment(
    "s_1",
    {
      localId: "u_happy00000001",
      kind: "image",
      name: "IMG_0001.jpg",
      mediaType: "image/jpeg",
      byteLength: bytes.length,
      bytes,
    },
    (received, total) => progress.push([received, total]),
  );

  assert.equal(server.requests.begin.length, 1);
  assert.deepEqual(server.requests.begin[0], {
    uploadId: "u_happy00000001",
    sessionId: "s_1",
    kind: "image",
    name: "IMG_0001.jpg",
    mediaType: "image/jpeg",
    byteLength: 25,
  });
  assert.deepEqual(server.requests.chunk.map((chunk) => chunk.index), [0, 1, 2]);
  for (const chunk of server.requests.chunk) {
    assert.match(chunk.data, /^[A-Za-z0-9+/]*={0,2}$/);
  }
  assert.deepEqual(concat(server.requests.chunk.map((chunk) => base64Decode(chunk.data))), bytes);
  assert.deepEqual(server.requests.commit, [{ uploadId: "u_happy00000001" }]);
  assert.equal(uploaded.attachmentId, "att_u_happy00000001");
  assert.equal(uploaded.byteLength, 25);
  assert.equal(uploaded.kind, "image");
  assert.equal(uploaded.mediaType, "image/jpeg");
  assert.deepEqual(progress[0], [0, 25]);
  assert.deepEqual(progress[progress.length - 1], [25, 25]);
  // hello_ok limits feed the client surface with defaults from the bridge.
  assert.equal(harness.client.attachmentLimits.chunkBytes, 96 * 1024);
  assert.equal(harness.client.attachmentLimits.maxCount, 6);
  await harness.client.disconnect();
});

test("uploadAttachment: resumes from a partially staged upload (nextIndex/received)", async () => {
  const harness = await makeApp();
  const bytes = payload(25);
  const server = serveAttachments(harness.bridge, {
    chunkBytes: 10,
    uploadId: "u_resume0000001",
    seed: bytes.subarray(0, 10),
  });
  const progress = [];
  const uploaded = await harness.client.uploadAttachment(
    "s_1",
    { localId: "u_resume0000001", kind: "file", name: "report.bin", byteLength: bytes.length, bytes },
    (received, total) => progress.push([received, total]),
  );
  assert.deepEqual(server.requests.chunk.map((chunk) => chunk.index), [1, 2]);
  assert.deepEqual(concat(server.requests.chunk.map((chunk) => base64Decode(chunk.data))), bytes.subarray(10));
  assert.deepEqual(server.uploads.get("u_resume0000001").bytes, bytes);
  assert.deepEqual(progress[0], [10, 25]);
  assert.equal(uploaded.attachmentId, "att_u_resume0000001");
  await harness.client.disconnect();
});

test("uploadAttachment: reports attachment/unavailable when the host lacks the cap", async () => {
  const harness = await makeApp({
    caps: BRIDGE_CAPABILITIES.filter((cap) => cap !== "attachment"),
  });
  const server = serveAttachments(harness.bridge);
  await assert.rejects(
    harness.client.uploadAttachment("s_1", {
      localId: "u_nocap00000001",
      kind: "file",
      name: "a.txt",
      byteLength: 1,
      bytes: new Uint8Array([1]),
    }),
    (error) => {
      assert.equal(error.code, "attachment/unavailable");
      assert.equal(error.retryable, false);
      return true;
    },
  );
  assert.equal(server.requests.begin.length, 0);
  await harness.client.disconnect();
});

test("uploadAttachment: non-retryable chunk failure aborts the staged upload", async () => {
  const harness = await makeApp();
  const bytes = payload(30);
  const server = serveAttachments(harness.bridge, { chunkBytes: 10, failChunkAt: 1 });
  await assert.rejects(
    harness.client.uploadAttachment("s_1", {
      localId: "u_fail000000001",
      kind: "file",
      name: "fail.bin",
      byteLength: bytes.length,
      bytes,
    }),
    (error) => {
      assert.equal(error.code, "attachment/invalid-chunk");
      assert.equal(error.retryable, false);
      return true;
    },
  );
  assert.deepEqual(server.requests.abort, [{ uploadId: "u_fail000000001" }]);
  await harness.client.disconnect();
});

test("uploadAttachment: local validation fails before any network call", async () => {
  const harness = await makeApp({ limits: { attachmentMaxBytes: 4 } });
  const server = serveAttachments(harness.bridge);
  await assert.rejects(
    harness.client.uploadAttachment("s_1", {
      localId: "u_toolarge000001",
      kind: "file",
      name: "big.bin",
      byteLength: 5,
      bytes: payload(5),
    }),
    (error) => {
      assert.equal(error.code, "attachment/too-large");
      assert.equal(error.retryable, false);
      assert.match(error.message, /5 B/);
      return true;
    },
  );
  await assert.rejects(
    harness.client.uploadAttachment("s_1", {
      localId: "u_mismatch000001",
      kind: "file",
      name: "x.bin",
      byteLength: 3,
      bytes: payload(2),
    }),
    (error) => {
      assert.equal(error.code, "protocol/args-invalid");
      return true;
    },
  );
  assert.equal(server.requests.begin.length, 0);
  await harness.client.disconnect();
});

test("sendContent: sends the exact content array with a stable requestId", async () => {
  const harness = await makeApp();
  const content = [
    { type: "text", text: "看看这张图" },
    { type: "image", attachmentId: "att_abc" },
    { type: "file", attachmentId: "att_def" },
  ];
  const sent = await harness.client.sendContent("s_1", "r_attach_send_01", content, "queue");
  assert.equal(sent.accepted, true);
  await waitUntil(() => harness.bridge.reqsFor("session/send").length === 1, 2_000, "session/send request");
  const request = harness.bridge.reqsFor("session/send")[0];
  assert.equal(request.args.requestId, "r_attach_send_01");
  assert.equal(request.args.sessionId, "s_1");
  assert.deepEqual(request.args.content, content);
  await assert.rejects(
    harness.client.sendContent("s_1", "r_attach_send_02", [], "queue"),
    (error) => {
      assert.equal(error.code, "protocol/args-invalid");
      return true;
    },
  );
  // sendMessage delegates to the same content path.
  await harness.client.sendMessage("s_1", "纯文本", "queue", "r_attach_send_03");
  await waitUntil(() => harness.bridge.reqsFor("session/send").length === 2, 2_000, "text send");
  assert.deepEqual(harness.bridge.reqsFor("session/send")[1].args.content, [{ type: "text", text: "纯文本" }]);
  await harness.client.disconnect();
});

const durableImageId = "sha256:" + "a".repeat(64);
const imageWindow = { attachmentId: durableImageId, mediaType: "image/png", width: 1, height: 1, bytes: 1, offset: 0, length: 1, data: "AQ==", eof: true };

test("sessionAttachment gates old hosts without dispatching an unsupported RPC", async () => {
  const harness = await makeApp({ caps: BRIDGE_CAPABILITIES.filter(cap => cap !== "session/attachment") });
  try {
    await assert.rejects(harness.client.sessionAttachment({ sessionId: "s_1", attachmentId: durableImageId }));
    assert.equal(harness.bridge.reqsFor("session/attachment").length, 0);
  } finally { await harness.client.disconnect(); }
});

test("sessionAttachment uses the authenticated session ref and validates args/response", async () => {
  const harness = await makeApp();
  try {
    harness.bridge.on("session/attachment", () => imageWindow);
    const args = { sessionId: "s_1", attachmentId: durableImageId, offset: 0, length: 1 };
    assert.deepEqual(await harness.client.sessionAttachment(args), imageWindow);
    assert.deepEqual(harness.bridge.reqsFor("session/attachment")[0].args, args);
    await assert.rejects(harness.client.sessionAttachment({ ...args, attachmentId: "file:///secret" }));
    assert.equal(harness.bridge.reqsFor("session/attachment").length, 1);
    harness.bridge.on("session/attachment", () => ({ ...imageWindow, mediaType: "image/svg+xml" }));
    await assert.rejects(harness.client.sessionAttachment(args));
  } finally { await harness.client.disconnect(); }
});

test("sessionAttachment discards a reply when the connection is replaced", async () => {
  const harness = await makeApp();
  let release;
  const held = new Promise(resolve => { release = resolve; });
  harness.bridge.on("session/attachment", async () => { await held; return imageWindow; });
  const result = harness.client.sessionAttachment({ sessionId: "s_1", attachmentId: durableImageId });
  const rejected = assert.rejects(result);
  await waitUntil(() => harness.bridge.reqsFor("session/attachment").length === 1);
  await harness.client.disconnect(); release();
  await rejected;
});
