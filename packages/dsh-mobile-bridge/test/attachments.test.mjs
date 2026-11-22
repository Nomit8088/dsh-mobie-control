/**
 * Bridge attachment staging + DSH prompt mapping (docs/shared/protocol.md §5.10).
 *
 * The service is driven with a fake clock and a fake `fileUploads`, so every
 * ordering / retry / expiry rule is deterministic and no real DSH is needed.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { BridgeError, CAP_ATTACHMENT } from "@dsh-mobile/protocol";
import { AttachmentService } from "../src/attachments.ts";
import { Bridge } from "../src/bridge.ts";
import { SessionService } from "../src/sessions.ts";
import { base64Encode } from "../../mobile-protocol/src/index.ts";

const SCOPE = { deviceId: "d1", bindingId: "b1" };

function bytes(length, seed = 37) {
  const out = new Uint8Array(length);
  for (let index = 0; index < length; index += 1) out[index] = (index * seed + 11) & 0xff;
  return out;
}

function encoded(data) {
  return base64Encode(data instanceof Uint8Array ? data : new Uint8Array(data));
}

function assertCode(fn, code, label) {
  assert.throws(fn, (error) => error.code === code, label ?? "expected " + code);
}

async function assertCodeAsync(promise, code, label) {
  await assert.rejects(promise, (error) => error.code === code, label ?? "expected " + code);
}

/** A service with small, deterministic limits and a fake upload backend. */
function fakeService(overrides = {}) {
  const state = { now: 1_000_000 };
  const uploads = [];
  let attachmentCounter = 0;
  const fileUploads = {
    async uploadStream(input) {
      const chunks = [];
      for await (const chunk of input.data) chunks.push(Buffer.from(chunk));
      uploads.push({ sessionId: input.sessionId, name: input.name, bytes: Buffer.concat(chunks) });
      return { receiptId: "rcpt_" + uploads.length };
    },
  };
  const logs = [];
  const service = new AttachmentService({
    fileUploads,
    limits: { maxBytes: 1024, chunkBytes: 16, maxCount: 3, ttlMs: 60_000 },
    now: () => state.now,
    expiryGraceMs: 5_000,
    newAttachmentId: () => "att_" + String((attachmentCounter += 1)).padStart(10, "0"),
    log: (_level, message) => logs.push(message),
    ...overrides,
  });
  return {
    service,
    fileUploads,
    uploads,
    logs,
    clock: {
      get now() {
        return state.now;
      },
      advance(ms) {
        state.now += ms;
      },
    },
  };
}

/** begin + chunk everything + commit, with the fake clock kept still. */
async function stage(service, options) {
  const uploadId = options.uploadId ?? "u_0123456789";
  const sessionId = options.sessionId ?? "s1";
  const data = options.data;
  const begin = service.begin(
    {
      uploadId,
      sessionId,
      kind: options.kind,
      ...(options.name === undefined ? {} : { name: options.name }),
      ...(options.mediaType === undefined ? {} : { mediaType: options.mediaType }),
      byteLength: options.byteLength ?? data.length,
    },
    options.scope ?? SCOPE,
  );
  let offset = 0;
  let index = 0;
  while (offset < data.length) {
    const end = Math.min(offset + service.chunkBytes, data.length);
    service.chunk({ uploadId, index, data: encoded(data.subarray(offset, end)) }, options.scope ?? SCOPE);
    offset = end;
    index += 1;
  }
  const committed = await service.commit({ uploadId }, options.scope ?? SCOPE);
  return { begin, committed };
}

function imageOptions(data, extra = {}) {
  return { kind: "image", mediaType: "image/png", name: "pixel.png", data, ...extra };
}

// ---------------------------------------------------------------------------
// begin / chunk state machine
// ---------------------------------------------------------------------------

test("begin is idempotent and resumes from the served nextIndex", () => {
  const { service, clock } = fakeService();
  const args = { uploadId: "u_beginresume", sessionId: "s1", kind: "image", name: "a.png", mediaType: "image/png", byteLength: 40 };
  const first = service.begin(args, SCOPE);
  assert.deepEqual(first, {
    uploadId: "u_beginresume",
    received: 0,
    nextIndex: 0,
    chunkBytes: 16,
    expiresAt: clock.now + 60_000,
  });
  assert.deepEqual(service.begin(args, SCOPE), first, "same params is a no-op");

  service.chunk({ uploadId: args.uploadId, index: 0, data: encoded(bytes(16)) }, SCOPE);
  const resumed = service.begin(args, SCOPE);
  assert.equal(resumed.received, 16);
  assert.equal(resumed.nextIndex, 1);
  assert.equal(resumed.expiresAt, first.expiresAt, "resume does not extend the staging TTL");

  assertCode(() => service.begin({ ...args, byteLength: 41 }, SCOPE), "attachment/conflict", "byteLength change");
  assertCode(() => service.begin({ ...args, sessionId: "other" }, SCOPE), "attachment/conflict", "session change");
  assertCode(() => service.begin({ ...args, mediaType: "image/gif" }, SCOPE), "attachment/conflict", "mediaType change");
  assertCode(() => service.begin({ ...args, name: "b.png" }, SCOPE), "attachment/conflict", "name change");
});

test("begin rejects malformed ids, kinds, media types and oversized declarations", () => {
  const { service } = fakeService();
  const valid = { uploadId: "u_validation1", sessionId: "s1", kind: "image", mediaType: "image/png", byteLength: 4 };
  assertCode(() => service.begin({ ...valid, uploadId: "short" }, SCOPE), "protocol/args-invalid");
  assertCode(() => service.begin({ ...valid, uploadId: "u_has space" }, SCOPE), "protocol/args-invalid");
  assertCode(() => service.begin({ ...valid, kind: "video" }, SCOPE), "protocol/args-invalid");
  assertCode(() => service.begin({ ...valid, mediaType: "image/bmp" }, SCOPE), "protocol/args-invalid");
  assert.doesNotThrow(() => service.begin({ ...valid, kind: "file", mediaType: undefined }, SCOPE), "file needs no mediaType");
  assertCode(() => service.begin({ ...valid, kind: "file", mediaType: "image/png" }, SCOPE), "protocol/args-invalid", "file mediaType forbidden");
  assertCode(() => service.begin({ ...valid, byteLength: 0 }, SCOPE), "protocol/args-invalid");
  assertCode(() => service.begin({ ...valid, byteLength: 1025 }, SCOPE), "attachment/too-large");
});

test("display names are reduced to a safe basename instead of rejecting the upload", async () => {
  const { service } = fakeService();
  const { committed } = await stage(
    service,
    imageOptions(bytes(4), { uploadId: "u_namepath01", name: "../gallery/IMG_0001.jpg" }),
  );
  assert.equal(committed.name, "IMG_0001.jpg");
  assert.match(committed.name, /^[^/\\]+$/);

  const file = await stage(service, { kind: "file", name: "C:\\docs\\notes.txt", data: bytes(4), uploadId: "u_namepath02" });
  assert.equal(file.committed.name, "notes.txt");

  const noName = await stage(service, { kind: "file", data: bytes(4), uploadId: "u_namepath03" });
  assert.equal(noName.committed.name, "attachment");
});

test("chunk enforces order, duplicate retry, base64 and declared byteLength", async () => {
  const { service } = fakeService();
  const uploadId = "u_chunkrules1";
  const data = bytes(40);
  service.begin({ uploadId, sessionId: "s1", kind: "image", mediaType: "image/png", byteLength: 40 }, SCOPE);
  const first = encoded(data.subarray(0, 16));

  assertCode(() => service.chunk({ uploadId, index: 1, data: first }, SCOPE), "attachment/invalid-chunk", "index jump");
  const c0 = service.chunk({ uploadId, index: 0, data: first }, SCOPE);
  assert.deepEqual(c0, { received: 16, nextIndex: 1 });
  assert.deepEqual(service.chunk({ uploadId, index: 0, data: first }, SCOPE), c0, "identical retry is idempotent");
  assertCode(() => service.chunk({ uploadId, index: 0, data: encoded(data.subarray(1, 17)) }, SCOPE), "attachment/invalid-chunk", "changed retry");
  assertCode(() => service.chunk({ uploadId, index: 2, data: encoded(data.subarray(16, 32)) }, SCOPE), "attachment/invalid-chunk", "skip");
  assertCode(() => service.chunk({ uploadId, index: 1, data: "!!!!" }, SCOPE), "attachment/invalid-chunk", "bad base64");
  assertCode(() => service.chunk({ uploadId, index: 1, data: "" }, SCOPE), "attachment/invalid-chunk", "empty chunk");
  assertCode(() => service.chunk({ uploadId, index: 1, data: encoded(bytes(17)) }, SCOPE), "attachment/invalid-chunk", "chunk over chunkBytes");
  assert.equal(service.chunk({ uploadId, index: 1, data: encoded(data.subarray(16, 32)) }, SCOPE).nextIndex, 2);

  // More bytes than the declared byteLength.
  const overflowId = "u_chunkoverfl";
  service.begin({ uploadId: overflowId, sessionId: "s1", kind: "image", mediaType: "image/png", byteLength: 20 }, SCOPE);
  service.chunk({ uploadId: overflowId, index: 0, data: encoded(bytes(16)) }, SCOPE);
  assertCode(() => service.chunk({ uploadId: overflowId, index: 1, data: encoded(bytes(16)) }, SCOPE), "attachment/too-large");
  await assertCodeAsync(service.commit({ uploadId: overflowId }, SCOPE), "attachment/invalid-chunk", "incomplete");
});

test("staging is scoped to device + binding + session", async () => {
  const { service } = fakeService();
  const uploadId = "u_ownership1";
  service.begin({ uploadId, sessionId: "s1", kind: "image", mediaType: "image/png", byteLength: 8 }, SCOPE);
  const foreign = { deviceId: "d2", bindingId: "b1" };
  assertCode(() => service.chunk({ uploadId, index: 0, data: encoded(bytes(8)) }, foreign), "attachment/not-found", "other device");
  assertCode(() => service.chunk({ uploadId, index: 0, data: encoded(bytes(8)) }, { deviceId: "d1", bindingId: "b2" }), "attachment/not-found", "other binding");
  assertCodeAsync(service.commit({ uploadId }, foreign), "attachment/not-found", "commit other device");

  // A different device may mint the same uploadId: it gets its own staging slot.
  service.begin({ uploadId, sessionId: "s2", kind: "image", mediaType: "image/png", byteLength: 8 }, foreign);
  service.chunk({ uploadId, index: 0, data: encoded(bytes(8)) }, SCOPE);
  const committed = await service.commit({ uploadId }, SCOPE);
  const parts = service.resolvePromptContent(
    { sessionId: "s1", content: [{ type: "image", attachmentId: committed.attachmentId }] },
    SCOPE,
  );
  assert.equal(parts[0].type, "image");
  assertCode(
    () => service.resolvePromptContent({ sessionId: "s2", content: [{ type: "image", attachmentId: committed.attachmentId }] }, SCOPE),
    "attachment/not-found",
    "other session",
  );
  assertCode(
    () => service.resolvePromptContent({ sessionId: "s1", content: [{ type: "image", attachmentId: committed.attachmentId }] }, foreign),
    "attachment/not-found",
    "other device",
  );
});

// ---------------------------------------------------------------------------
// commit: image base64, file receipt, idempotency, error mapping
// ---------------------------------------------------------------------------

test("image commit keeps canonical base64 and resolves to a DSH image part", async () => {
  const { service } = fakeService();
  const data = bytes(30);
  const { committed } = await stage(service, imageOptions(data));
  assert.match(committed.attachmentId, /^att_[A-Za-z0-9_-]{8,96}$/);
  assert.equal(committed.kind, "image");
  assert.equal(committed.mediaType, "image/png");
  assert.equal(committed.name, "pixel.png");
  assert.equal(committed.byteLength, 30);

  const repeat = await service.commit({ uploadId: "u_0123456789" }, SCOPE);
  assert.equal(repeat.attachmentId, committed.attachmentId, "commit is idempotent");

  const parts = service.resolvePromptContent(
    {
      sessionId: "s1",
      content: [
        { type: "text", text: "看这张图" },
        { type: "image", attachmentId: committed.attachmentId },
      ],
    },
    SCOPE,
  );
  assert.deepEqual(parts[0], { type: "text", text: "看这张图" });
  assert.deepEqual(parts[1], { type: "image", mediaType: "image/png", data: encoded(data), name: "pixel.png" });
});

test("an image without a display name omits the optional image name", async () => {
  const { service } = fakeService();
  const data = bytes(10);
  const { committed } = await stage(service, { kind: "image", mediaType: "image/jpeg", data });
  assert.equal(committed.name, "image.jpg");
  const parts = service.resolvePromptContent(
    { sessionId: "s1", content: [{ type: "image", attachmentId: committed.attachmentId }] },
    SCOPE,
  );
  assert.deepEqual(parts[0], { type: "image", mediaType: "image/jpeg", data: encoded(data) });
  assert.equal("name" in parts[0], false);
});

test("file commit uploads once through fileUploads and the prompt cites the receipt", async () => {
  const { service, uploads } = fakeService();
  const data = bytes(35, 7);
  const uploadId = "u_filecommit1";
  service.begin({ uploadId, sessionId: "s1", kind: "file", name: "notes.bin", byteLength: data.length }, SCOPE);
  service.chunk({ uploadId, index: 0, data: encoded(data.subarray(0, 16)) }, SCOPE);
  service.chunk({ uploadId, index: 1, data: encoded(data.subarray(16, 32)) }, SCOPE);
  service.chunk({ uploadId, index: 2, data: encoded(data.subarray(32)) }, SCOPE);

  const [first, second] = await Promise.all([service.commit({ uploadId }, SCOPE), service.commit({ uploadId }, SCOPE)]);
  assert.equal(first.attachmentId, second.attachmentId, "concurrent commits coalesce");
  assert.equal(uploads.length, 1, "uploadStream runs exactly once");
  assert.equal(uploads[0].sessionId, "s1");
  assert.equal(uploads[0].name, "notes.bin");
  assert.equal(Buffer.compare(uploads[0].bytes, Buffer.from(data)), 0);

  const repeat = await service.commit({ uploadId }, SCOPE);
  assert.equal(repeat.attachmentId, first.attachmentId);
  assert.equal(uploads.length, 1, "a later retry must not upload again");

  const parts = service.resolvePromptContent(
    { sessionId: "s1", content: [{ type: "file", attachmentId: first.attachmentId }] },
    SCOPE,
  );
  assert.deepEqual(parts, [{ type: "file", receiptId: "rcpt_1" }]);
});

test("fileUploads errors keep their session mapping; a missing service is unavailable", async () => {
  const invalid = fakeService({
    fileUploads: {
      async uploadStream() {
        const error = new Error("bad attachment");
        error.code = "session/attachment-invalid";
        throw error;
      },
    },
  });
  const data = bytes(8);
  invalid.service.begin({ uploadId: "u_err00001", sessionId: "s1", kind: "file", byteLength: 8 }, SCOPE);
  invalid.service.chunk({ uploadId: "u_err00001", index: 0, data: encoded(data) }, SCOPE);
  await assertCodeAsync(invalid.service.commit({ uploadId: "u_err00001" }, SCOPE), "session/attachment-invalid");

  const notFound = fakeService({
    fileUploads: {
      async uploadStream() {
        const error = new Error("gone");
        error.code = "session/not-found";
        throw error;
      },
    },
  });
  notFound.service.begin({ uploadId: "u_err00002", sessionId: "s1", kind: "file", byteLength: 8 }, SCOPE);
  notFound.service.chunk({ uploadId: "u_err00002", index: 0, data: encoded(data) }, SCOPE);
  await assertCodeAsync(notFound.service.commit({ uploadId: "u_err00002" }, SCOPE), "session/not-found");

  const noService = fakeService({ fileUploads: undefined });
  assert.equal(noService.service.available, false);
  noService.service.begin({ uploadId: "u_err00003", sessionId: "s1", kind: "file", byteLength: 8 }, SCOPE);
  noService.service.chunk({ uploadId: "u_err00003", index: 0, data: encoded(data) }, SCOPE);
  await assertCodeAsync(noService.service.commit({ uploadId: "u_err00003" }, SCOPE), "attachment/unavailable");
});

// ---------------------------------------------------------------------------
// TTL, abort, memory bounds
// ---------------------------------------------------------------------------

test("expiry frees bytes, answers attachment/expired, then not-found after the grace window", async () => {
  const { service, clock } = fakeService();
  const data = bytes(10);
  const uploadId = "u_expiry0001";
  const args = { uploadId, sessionId: "s1", kind: "image", mediaType: "image/png", byteLength: 10 };
  service.begin(args, SCOPE);
  service.chunk({ uploadId, index: 0, data: encoded(data) }, SCOPE);
  const committed = await service.commit({ uploadId }, SCOPE);
  assert.equal(service.reservedByteCount, 10, "committed image stays counted while alive");

  clock.advance(60_001);
  assertCode(
    () => service.resolvePromptContent({ sessionId: "s1", content: [{ type: "image", attachmentId: committed.attachmentId }] }, SCOPE),
    "attachment/expired",
  );
  assertCode(() => service.chunk({ uploadId, index: 0, data: encoded(data) }, SCOPE), "attachment/expired");
  await assertCodeAsync(service.commit({ uploadId }, SCOPE), "attachment/expired");
  assertCode(() => service.begin(args, SCOPE), "attachment/expired");
  assert.equal(service.reservedByteCount, 0, "expiry releases the memory reservation");

  clock.advance(5_001);
  service.maintain();
  assertCode(
    () => service.resolvePromptContent({ sessionId: "s1", content: [{ type: "image", attachmentId: committed.attachmentId }] }, SCOPE),
    "attachment/not-found",
  );
  assert.equal(service.begin(args, SCOPE).received, 0, "the uploadId is reusable once the tombstone is gone");
});

test("staged uploads expire too and images work without fileUploads", async () => {
  const { service, clock } = fakeService({ fileUploads: undefined });
  assert.equal(service.available, false);
  const uploadId = "u_stagedexp1";
  service.begin({ uploadId, sessionId: "s1", kind: "image", mediaType: "image/png", byteLength: 8 }, SCOPE);
  clock.advance(60_001);
  assertCode(() => service.chunk({ uploadId, index: 0, data: encoded(bytes(8)) }, SCOPE), "attachment/expired");

  // Image staging/commit does not depend on the DSH file service.
  const secondId = "u_imageonly1";
  service.begin({ uploadId: secondId, sessionId: "s1", kind: "image", mediaType: "image/png", byteLength: 8 }, SCOPE);
  service.chunk({ uploadId: secondId, index: 0, data: encoded(bytes(8)) }, SCOPE);
  const committed = await service.commit({ uploadId: secondId }, SCOPE);
  assert.equal(committed.kind, "image");
});

test("abort is idempotent and only discards staged uploads", async () => {
  const { service } = fakeService();
  const uploadId = "u_abort00001";
  service.begin({ uploadId, sessionId: "s1", kind: "image", mediaType: "image/png", byteLength: 8 }, SCOPE);
  assert.ok(service.reservedByteCount > 0);
  assert.deepEqual(service.abort({ uploadId }, SCOPE), {});
  assert.equal(service.reservedByteCount, 0);
  assert.deepEqual(service.abort({ uploadId }, SCOPE), {}, "second abort is a no-op");
  assert.deepEqual(service.abort({ uploadId: "u_doesnotexist" }, SCOPE), {}, "unknown abort succeeds");
  assertCode(() => service.chunk({ uploadId, index: 0, data: encoded(bytes(8)) }, SCOPE), "attachment/not-found");
  await assertCodeAsync(service.commit({ uploadId }, SCOPE), "attachment/not-found");

  // Aborting a committed attachment must not break a prompt that cites it.
  const committed = await stage(service, imageOptions(bytes(8), { uploadId: "u_abort00002" }));
  assert.deepEqual(service.abort({ uploadId: "u_abort00002" }, SCOPE), {});
  const parts = service.resolvePromptContent(
    { sessionId: "s1", content: [{ type: "image", attachmentId: committed.committed.attachmentId }] },
    SCOPE,
  );
  assert.equal(parts[0].type, "image");
});

test("concurrent-upload and staging-memory caps reject with attachment/too-large", () => {
  const concurrent = fakeService({ maxActiveUploads: 2 });
  const begin = (service, uploadId, byteLength) =>
    service.begin({ uploadId, sessionId: "s1", kind: "image", mediaType: "image/png", byteLength }, SCOPE);
  begin(concurrent.service, "u_cap0000001", 8);
  begin(concurrent.service, "u_cap0000002", 8);
  assertCode(() => begin(concurrent.service, "u_cap0000003", 8), "attachment/too-large", "active upload cap");
  concurrent.service.abort({ uploadId: "u_cap0000001" }, SCOPE);
  begin(concurrent.service, "u_cap0000003", 8);

  const memory = fakeService({ maxStagedBytes: 24 });
  begin(memory.service, "u_cap0000011", 8);
  begin(memory.service, "u_cap0000012", 8);
  begin(memory.service, "u_cap0000013", 8);
  assertCode(() => begin(memory.service, "u_cap0000014", 1), "attachment/too-large", "staging memory cap");
  memory.service.abort({ uploadId: "u_cap0000012" }, SCOPE);
  begin(memory.service, "u_cap0000014", 8);
});

// ---------------------------------------------------------------------------
// prompt content resolution
// ---------------------------------------------------------------------------

test("prompt resolution enforces attachmentMaxCount and sendable content", async () => {
  const { service } = fakeService();
  const ids = [];
  for (let index = 0; index < 4; index += 1) {
    const { committed } = await stage(service, imageOptions(bytes(4), { uploadId: "u_count0000" + index }));
    ids.push(committed.attachmentId);
  }
  const content = (count) => Array.from({ length: count }, (_, index) => ({ type: "image", attachmentId: ids[index] }));
  assert.equal(service.resolvePromptContent({ sessionId: "s1", content: content(3) }, SCOPE).length, 3);
  assertCode(() => service.resolvePromptContent({ sessionId: "s1", content: content(4) }, SCOPE), "attachment/too-large");

  assertCode(() => service.resolvePromptContent({ sessionId: "s1", content: [] }, SCOPE), "protocol/args-invalid");
  assertCode(
    () => service.resolvePromptContent({ sessionId: "s1", content: [{ type: "text", text: "   \n " }] }, SCOPE),
    "protocol/args-invalid",
    "whitespace-only prompt",
  );
  assertCode(
    () => service.resolvePromptContent({ sessionId: "s1", content: [{ type: "audio", attachmentId: "att_whatever1" }] }, SCOPE),
    "protocol/args-invalid",
    "unsupported part",
  );
  assertCode(
    () => service.resolvePromptContent({ sessionId: "s1", content: [{ type: "image", attachmentId: "att_missing01" }] }, SCOPE),
    "attachment/not-found",
    "unknown attachment",
  );
  const stagedOnly = await (async () => {
    service.begin({ uploadId: "u_stagedonly", sessionId: "s1", kind: "image", mediaType: "image/png", byteLength: 4 }, SCOPE);
    return "att_notcommitted";
  })();
  assertCode(
    () => service.resolvePromptContent({ sessionId: "s1", content: [{ type: "image", attachmentId: stagedOnly }] }, SCOPE),
    "attachment/not-found",
  );
});

test("logs carry ids and byte counts only, never payload base64 or names", async () => {
  const { service, logs } = fakeService();
  const data = bytes(24, 5);
  await stage(service, imageOptions(data));
  assert.ok(logs.length > 0);
  const payload = encoded(data);
  for (const line of logs) {
    assert.equal(line.includes(payload.slice(0, 12)), false, "no base64 payload in logs");
    assert.equal(line.includes("pixel.png"), false, "no file name in logs");
  }
});

// ---------------------------------------------------------------------------
// bridge wiring: dispatch, capability gating, content mapping
// ---------------------------------------------------------------------------

function fakeFileUploads() {
  const calls = [];
  return {
    calls,
    service: {
      async uploadStream(input) {
        const chunks = [];
        for await (const chunk of input.data) chunks.push(Buffer.from(chunk));
        calls.push({ sessionId: input.sessionId, name: input.name, bytes: Buffer.concat(chunks) });
        return { receiptId: "rcpt_dispatch_" + calls.length };
      },
    },
  };
}

function bridgeFixture({ attachments, platformCaps, authorize = () => undefined } = {}) {
  const bridge = new Bridge({ get: () => undefined }, { dataDir: ".tmp/unused-attachment-dispatch" });
  const now = Date.now();
  bridge.store = {
    current: {
      devices: { d1: { deviceId: "d1" } },
      bindings: {
        b1: {
          bindingId: "b1",
          deviceId: "d1",
          role: "operator",
          authEpoch: 1,
          certificateExpiresAt: now + 60_000,
        },
      },
    },
  };
  const prompts = [];
  bridge.sessions = {
    prompt: async (args) => {
      prompts.push(args);
      return { accepted: true };
    },
  };
  if (attachments !== undefined) bridge.attachments = attachments;
  const connection = { bindingId: "b1", deviceId: "d1", authEpoch: 1, close: () => undefined };
  if (platformCaps !== undefined) {
    bridge.store = { current: { devices: {}, bindings: {} } };
    bridge.platformPlane = { admission: { recheckConnection: () => ({ admit: true }) } };
    Object.assign(connection, { platformMode: true, platformPrincipal: { accountId: "account1" },
      platformAuthorization: { mode: "exclusive" }, negotiatedCapabilities: platformCaps, capturePublicationGuard: () => authorize });
  }
  const rpc = (method, args) => bridge.handleRequest(connection, { t: "req", id: "r1", method, args });
  return { bridge, prompts, rpc };
}

function liveAttachments() {
  const backend = fakeFileUploads();
  return {
    backend,
    service: new AttachmentService({ fileUploads: backend.service, limits: { maxBytes: 1024, chunkBytes: 16, maxCount: 3, ttlMs: 60_000 } }),
  };
}

test("the attachment capability is advertised only when fileUploads is available", () => {
  const live = liveAttachments();
  const withService = bridgeFixture({ attachments: live.service });
  assert.ok(withService.bridge.capabilities().includes("attachment"));

  const noBackend = new AttachmentService({});
  const withoutBackend = bridgeFixture({ attachments: noBackend });
  assert.equal(withoutBackend.bridge.capabilities().includes("attachment"), false);

  const neverStarted = bridgeFixture({});
  assert.equal(neverStarted.bridge.capabilities().includes("attachment"), false);
});

test("managed exclusive attachments use the canonical capability and fence file completion", async () => {
  let authorized = true;
  let revokeOnUpload = false;
  const attachments = new AttachmentService({ fileUploads: { async uploadStream({ data }) {
    for await (const _chunk of data) { /* Consume the authorized chunks. */ }
    if (revokeOnUpload) authorized = false;
    return { receiptId: "managed-file-receipt" };
  } } });
  const denied = bridgeFixture({ attachments, platformCaps: ["attachment/begin"] });
  const payload = { uploadId: "u_managed_01", sessionId: "s1", kind: "file", name: "sample.txt", byteLength: 1 };
  assert.equal((await denied.rpc("attachment/begin", payload)).error.code, "attachment/unavailable");
  const { rpc, prompts } = bridgeFixture({ attachments, platformCaps: [CAP_ATTACHMENT], authorize: () => {
    if (!authorized) throw new BridgeError("auth/binding-revoked");
  } });
  assert.ok((await rpc("host/info", {})).value.caps.includes(CAP_ATTACHMENT));
  assert.equal((await rpc("attachment/begin", payload)).ok, true);
  assert.equal((await rpc("attachment/chunk", { uploadId: payload.uploadId, index: 0, data: "QQ==" })).ok, true);
  const commit = await rpc("attachment/commit", { uploadId: payload.uploadId });
  assert.equal(commit.ok, true);
  const send = await rpc("session/send", { sessionId: payload.sessionId, requestId: "req-managed1", content: [
    { type: "file", attachmentId: commit.value.attachmentId },
  ] });
  assert.equal(send.ok, true);
  assert.equal(prompts.length, 1);
  assert.equal((await rpc("attachment/begin", { ...payload, uploadId: "u_managed_02" })).ok, true);
  assert.equal((await rpc("attachment/chunk", { uploadId: "u_managed_02", index: 0, data: "QQ==" })).ok, true);
  revokeOnUpload = true;
  assert.equal((await rpc("attachment/commit", { uploadId: "u_managed_02" })).error.code, "auth/binding-revoked");
});

test("bridge dispatches attachment methods with connection scope and resolves send content", async () => {
  const live = liveAttachments();
  const { prompts, rpc } = bridgeFixture({ attachments: live.service });
  const data = bytes(20, 13);

  const begin = await rpc("attachment/begin", {
    uploadId: "u_dispatch001",
    sessionId: "s1",
    kind: "image",
    name: "shot.png",
    mediaType: "image/png",
    byteLength: data.length,
  });
  assert.equal(begin.ok, true);
  assert.equal(begin.value.received, 0);
  assert.equal(begin.value.chunkBytes, 16);

  const chunk = await rpc("attachment/chunk", { uploadId: "u_dispatch001", index: 0, data: encoded(data.subarray(0, 16)) });
  assert.equal(chunk.ok, true);
  assert.equal(chunk.value.received, 16);
  const last = await rpc("attachment/chunk", { uploadId: "u_dispatch001", index: 1, data: encoded(data.subarray(16)) });
  assert.equal(last.ok, true);

  const commit = await rpc("attachment/commit", { uploadId: "u_dispatch001" });
  assert.equal(commit.ok, true);
  assert.match(commit.value.attachmentId, /^att_/);

  const send = await rpc("session/send", {
    sessionId: "s1",
    requestId: "r_dispatch01",
    mode: "queue",
    content: [
      { type: "text", text: "看看这张截图" },
      { type: "image", attachmentId: commit.value.attachmentId },
    ],
  });
  assert.equal(send.ok, true);
  assert.deepEqual(prompts[0].content, [
    { type: "text", text: "看看这张截图" },
    {
      type: "image",
      mediaType: "image/png",
      data: encoded(data),
      name: "shot.png",
    },
  ]);
  assert.deepEqual(prompts[0].contentHashMaterial, [
    { type: "text", text: "看看这张截图" },
    { type: "image", attachmentId: commit.value.attachmentId },
  ]);
});

test("bridge file attachment reaches the prompt as a receipt", async () => {
  const live = liveAttachments();
  const { prompts, rpc } = bridgeFixture({ attachments: live.service });
  const data = bytes(23, 3);
  assert.equal(
    (
      await rpc("attachment/begin", {
        uploadId: "u_filebridge1",
        sessionId: "s1",
        kind: "file",
        name: "log.txt",
        byteLength: data.length,
      })
    ).ok,
    true,
  );
  assert.equal((await rpc("attachment/chunk", { uploadId: "u_filebridge1", index: 0, data: encoded(data.subarray(0, 16)) })).ok, true);
  assert.equal((await rpc("attachment/chunk", { uploadId: "u_filebridge1", index: 1, data: encoded(data.subarray(16)) })).ok, true);
  const commit = await rpc("attachment/commit", { uploadId: "u_filebridge1" });
  assert.equal(commit.ok, true);
  assert.equal(live.backend.calls.length, 1);
  assert.equal(live.backend.calls[0].name, "log.txt");

  const send = await rpc("session/send", {
    sessionId: "s1",
    requestId: "r_filebridge",
    content: [{ type: "file", attachmentId: commit.value.attachmentId }],
  });
  assert.equal(send.ok, true);
  assert.deepEqual(prompts[0].content, [{ type: "file", receiptId: "rcpt_dispatch_1" }]);
});

test("text-only sends keep working and malformed attachment args fail before staging", async () => {
  const live = liveAttachments();
  const { bridge, prompts, rpc } = bridgeFixture({ attachments: live.service });

  const send = await rpc("session/send", {
    sessionId: "s1",
    requestId: "r_textonly01",
    content: [{ type: "text", text: "hello" }],
  });
  assert.equal(send.ok, true);
  assert.deepEqual(prompts[0].content, [{ type: "text", text: "hello" }]);
  assert.deepEqual(prompts[0].contentHashMaterial, [{ type: "text", text: "hello" }]);

  const invalid = [
    ["attachment/begin", { uploadId: "short", sessionId: "s1", kind: "image", mediaType: "image/png", byteLength: 4 }],
    ["attachment/begin", { uploadId: "u_invalid001", sessionId: "s1", kind: "video", byteLength: 4 }],
    ["attachment/begin", { uploadId: "u_invalid002", sessionId: "s1", kind: "image", mediaType: "image/bmp", byteLength: 4 }],
    ["attachment/begin", { uploadId: "u_invalid003", sessionId: "s1", kind: "image", mediaType: "image/png", byteLength: 0 }],
    ["attachment/begin", { uploadId: "u_invalid004", sessionId: "s1", kind: "file", mediaType: "image/png", byteLength: 4 }],
    ["attachment/chunk", { uploadId: "u_invalid005", index: -1, data: encoded(bytes(4)) }],
    ["attachment/chunk", { uploadId: "u_invalid006", index: 0, data: "" }],
    ["attachment/commit", { uploadId: "bad id" }],
    ["attachment/abort", {}],
    ["session/send", { sessionId: "s1", requestId: "r_badcontent", content: [{ type: "text", text: "   " }] }],
    ["session/send", { sessionId: "s1", requestId: "r_badcontent", content: [{ type: "image", attachmentId: "att_short" }] }],
    ["session/send", { sessionId: "s1", requestId: "r_badcontent", content: [{ type: "unknown" }] }],
    ["session/send", { sessionId: "s1", requestId: "r_badcontent", content: [] }],
  ];
  for (const [method, args] of invalid) {
    const response = await rpc(method, args);
    assert.equal(response.ok, false, method + " " + JSON.stringify(args));
    assert.equal(response.error.code, "protocol/args-invalid", method);
  }
  assert.equal(bridge.attachments.activeUploadCount, 0, "nothing was staged by a rejected call");
});

test("session/send with a revoked binding is rejected before attachment resolution", async () => {
  const live = liveAttachments();
  const { bridge, prompts, rpc } = bridgeFixture({ attachments: live.service });
  bridge.store.current.bindings.b1.revokedAt = Date.now();
  const response = await rpc("session/send", {
    sessionId: "s1",
    requestId: "r_revoked001",
    content: [{ type: "image", attachmentId: "att_whatever1" }],
  });
  assert.equal(response.ok, false);
  assert.equal(response.error.code, "auth/binding-revoked");
  assert.equal(prompts.length, 0);
});

test("requestId idempotency hashes attachment ids, never the image base64", async () => {
  const { service } = fakeService();
  const data = bytes(12);
  const first = await stage(service, imageOptions(data, { uploadId: "u_hashfirst01" }));
  const second = await stage(service, imageOptions(bytes(12, 9), { uploadId: "u_hashsecond1" }));
  const calls = [];
  const controller = {
    prompt: async (request) => {
      calls.push(request);
      return { accepted: true };
    },
  };
  const sessions = new SessionService(controller, {});
  const attempt = (attachmentId) => {
    const content = service.resolvePromptContent(
      { sessionId: "s1", content: [{ type: "text", text: "pic" }, { type: "image", attachmentId }] },
      SCOPE,
    );
    return sessions.prompt({
      sessionId: "s1",
      requestId: "r_hashcase01",
      mode: "queue",
      content,
      contentHashMaterial: [
        { type: "text", text: "pic" },
        { type: "image", attachmentId },
      ],
    });
  };

  const accepted = await attempt(first.committed.attachmentId);
  assert.equal(accepted.duplicate, undefined);
  const duplicate = await attempt(first.committed.attachmentId);
  assert.equal(duplicate.duplicate, true);
  assert.equal(calls.length, 1, "the same requestId + content must coalesce");
  assert.equal(calls[0].content[1].data, encoded(data), "DSH received the image bytes once");

  await assertCodeAsync(attempt(second.committed.attachmentId), "session/request-id-conflict", "different content under the same requestId");
});
