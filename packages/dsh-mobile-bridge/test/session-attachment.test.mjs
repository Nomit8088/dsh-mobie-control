import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { SessionAttachmentService } from "../src/session-attachment.ts";
import { Bridge } from "../src/bridge.ts";
import { BridgeError, CAP_SESSION_ATTACHMENT, SESSION_ATTACHMENT_LIMITS as LIMITS, parseSessionAttachmentValue } from "@dsh-mobile/protocol";

const rejected = (code) => (error) => error.code === code;
const deferred = () => { let resolve; const promise = new Promise((yes) => { resolve = yes; }); return { promise, resolve }; };
function image(bytes = 100000, extra = {}) {
  const data = Buffer.alloc(bytes, 12);
  return { attachment: { attachmentId: `sha256:${createHash("sha256").update(data).digest("hex")}`, mediaType: "image/png", bytes, width: 100, height: 100, ...extra }, data: data.toString("base64") };
}
function history(attachment, seq = 0) {
  const content = [{ type: "image", attachment }];
  return { cursor: seq, records: [{ type: "event", event: { type: "user/message", seq, data: { role: "user", content } } }], hasMore: seq > 0 };
}
function fixture(options = {}) {
  let loaded = options.image ?? image(); let calls = 0; let now = 0; let allowed = true;
  const controller = {
    events: async ({ address }) => address.sessionId === "s1" ? history(loaded.attachment) : { cursor: -1, records: [], hasMore: false },
    attachment: async (args) => { calls++; assert.deepEqual(args, { sessionId: "s1", attachment: loaded.attachment }); return loaded; },
  };
  const service = new SessionAttachmentService(controller, options.budget ?? 1024 * 1024, () => now);
  const ctx = { connectionId: "c1", generation: 1, scope: { deviceId: "d1", bindingId: "b1" }, requestId: "r1", authorize() { if (!allowed) throw new BridgeError("auth/binding-revoked"); } };
  const args = { sessionId: "s1", attachmentId: loaded.attachment.attachmentId };
  return { service, controller, ctx, args, get calls() { return calls; }, setImage(value) { loaded = value; }, advance(ms) { now += ms; }, revoke() { allowed = false; } };
}

test("durable image windows reconstruct exact data with bounded frames and scoped cache reuse", async () => {
  const h = fixture({ budget: 1024 }); const windows = [];
  let offset = 0;
  for (;;) {
    const value = parseSessionAttachmentValue(await h.service.read(h.ctx, { ...h.args, offset }));
    assert.equal(value.offset, offset); assert.ok(value.length > 0); assert.ok(value.length < LIMITS.chunkBytes);
    assert.ok(Buffer.byteLength(JSON.stringify({ t: "res", id: "r1", ok: true, value })) <= 1024);
    windows.push(Buffer.from(value.data, "base64")); offset += value.length;
    if (value.eof) break;
  }
  assert.equal(h.calls, 1, "one host authorization and image load per transfer, not per wire chunk");
  assert.deepEqual(Buffer.concat(windows), Buffer.alloc(100000, 12));
  const eof = await h.service.read(h.ctx, { ...h.args, offset });
  assert.equal(eof.length, 0); assert.equal(eof.eof, true);
  await assert.rejects(h.service.read(h.ctx, { ...h.args, offset: offset + 1 }), rejected("protocol/args-invalid"));
});

test("RC1 pins the first events cut and reads only references from that session's user messages", async () => {
  const h = fixture();
  const loaded = image();
  const cursors = [];
  h.controller.events = async ({ address, beforeSeq, throughSeq, ...args }, signal) => {
    assert.equal(address.kind, "session");
    assert.deepEqual(args, { maxMessages: 200 });
    assert.equal(signal.aborted, false);
    cursors.push([beforeSeq, throughSeq]);
    const page = history(loaded.attachment, beforeSeq === undefined ? 1 : 0);
    page.cursor = 1;
    if (beforeSeq === undefined || address.sessionId !== "s1") page.records[0].event.type = "tool/result";
    return page;
  };
  await assert.rejects(h.service.read(h.ctx, { ...h.args, sessionId: "foreign" }), rejected("session/attachment-invalid"));
  assert.equal(h.calls, 0);
  await h.service.read(h.ctx, h.args);
  assert.deepEqual(cursors, [[undefined, undefined], [1, 1], [undefined, undefined], [1, 1]]);
  assert.equal(h.calls, 1);
});

test("missing history, stalled paging and loss of authority never issue a host image read", async () => {
  const h = fixture();
  h.controller.page = h.controller.events;
  h.controller.events = undefined;
  assert.equal(h.service.available, false);
  await assert.rejects(h.service.read(h.ctx, h.args), rejected("session/attachment-unavailable"));
  h.controller.events = async () => ({ ...history(image(3).attachment), hasMore: true });
  await assert.rejects(h.service.read(h.ctx, h.args), rejected("session/attachment-read-failed"));
  h.controller.events = async () => { h.revoke(); return history(image().attachment); };
  await assert.rejects(h.service.read(h.ctx, h.args), rejected("auth/binding-revoked"));
  assert.equal(h.calls, 0);
});

test("matching image data on a malformed page or a changed cut cannot prove membership", async () => {
  for (const invalid of [{ cursor: 2 }, { cursor: 1, hasMore: true }, { cursor: 1, records: history(image().attachment, 1).records }]) {
    const h = fixture();
    h.controller.events = async ({ beforeSeq }) => beforeSeq === undefined
      ? history(image(3).attachment, 1) : { ...history(image().attachment), ...invalid };
    await assert.rejects(h.service.read(h.ctx, h.args), rejected("session/attachment-read-failed"));
    assert.equal(h.calls, 0);
  }
});

test("retiring the session aborts in-flight event reads and lost host support cannot release image bytes", async () => {
  const h = fixture();
  const gate = deferred(), started = deferred();
  h.controller.events = async (_request, signal) => { started.resolve(signal); return gate.promise; };
  const reading = h.service.read(h.ctx, h.args);
  const signal = await started.promise;
  h.service.retireSession(h.ctx.connectionId, h.args.sessionId);
  gate.resolve(history(image().attachment));
  await assert.rejects(reading, rejected("session/attachment-unavailable"));
  assert.equal(signal.aborted, true);
  assert.equal(h.calls, 0);
  const second = fixture();
  second.controller.attachment = async () => { delete second.controller.events; return image(); };
  await assert.rejects(second.service.read(second.ctx, second.args), rejected("session/attachment-unavailable"));
  assert.equal(second.service.cache.size, 0);
});

test("input validation rejects upload ids, paths, unsafe offsets and oversized windows before host access", async () => {
  const h = fixture();
  for (const change of [{ attachmentId: "att_upload" }, { attachmentId: "../../secret" }, { sessionId: "" }, { offset: -1 }, { offset: 1.5 }, { offset: LIMITS.maxBytes + 1 }, { length: 0 }, { length: LIMITS.chunkBytes + 1 }, { path: "C:/secret" }]) {
    await assert.rejects(h.service.read(h.ctx, { ...h.args, ...change }), rejected("protocol/args-invalid"));
  }
  assert.equal(h.calls, 0);
});

test("host metadata, canonical base64, digest and image limits are checked before publication", async () => {
  for (const change of [
    { attachment: { ...image().attachment, width: 0 } }, { attachment: { ...image().attachment, mediaType: "image/svg+xml" } },
    { attachment: { ...image().attachment, attachmentId: "other" } }, { data: "broken" },
    { data: Buffer.alloc(100000, 13).toString("base64") },
  ]) {
    const h = fixture(); h.setImage({ ...image(), ...change });
    await assert.rejects(h.service.read(h.ctx, h.args), rejected("session/attachment-invalid"));
  }
  for (const extra of [{ bytes: LIMITS.maxBytes + 1 }, { width: LIMITS.maxDimension + 1 }, { width: 4097, height: 4096 }]) {
    const h = fixture(); h.setImage(image(100000, extra));
    await assert.rejects(h.service.read(h.ctx, h.args), rejected("session/attachment-too-large"));
  }
  const large = fixture({ image: image(LIMITS.maxBytes, { width: 4096, height: 4096 }) });
  assert.equal((await large.service.read(large.ctx, large.args)).length, LIMITS.chunkBytes);
});

test("cache keys isolate session, connection, binding and generation and expire without retaining unlimited bytes", async () => {
  const h = fixture();
  await h.service.read(h.ctx, h.args);
  for (const ctx of [{ ...h.ctx, connectionId: "other" }, { ...h.ctx, generation: 2 }, { ...h.ctx, scope: { deviceId: "other", bindingId: "b1" } }, { ...h.ctx, scope: { deviceId: "d1", bindingId: "other" } }]) await h.service.read(ctx, h.args);
  assert.equal(h.calls, 5);
  assert.ok(h.service.cache.size <= LIMITS.cacheMaxEntries);
  assert.ok([...h.service.cache.values()].reduce((sum, entry) => sum + entry.data.length, 0) <= LIMITS.cacheMaxBytes);
  h.advance(LIMITS.cacheTtlMs);
  await h.service.read(h.ctx, h.args); assert.equal(h.calls, 6);
  h.controller.attachment = async () => { throw Object.assign(new Error("not referenced by this session"), { code: "session/attachment-invalid" }); };
  await assert.rejects(h.service.read(h.ctx, { ...h.args, sessionId: "foreign-session" }), rejected("session/attachment-invalid"));
});

test("authorization and connection release block cached bytes and late host results", async () => {
  for (const action of ["revoke", "release", "dispose"]) {
    const h = fixture(); const gate = deferred(); const started = deferred();
    h.controller.attachment = () => { started.resolve(); return gate.promise; };
    const waiting = h.service.read(h.ctx, h.args);
    await started.promise;
    if (action === "revoke") h.revoke(); else if (action === "release") h.service.releaseConnection(h.ctx.connectionId); else h.service.dispose();
    gate.resolve(image());
    await assert.rejects(waiting, rejected(action === "revoke" ? "auth/binding-revoked" : "session/attachment-unavailable"));
    assert.equal(h.service.cache.size, 0);
  }
  const h = fixture(); await h.service.read(h.ctx, h.args); h.revoke();
  await assert.rejects(h.service.read(h.ctx, h.args), rejected("auth/binding-revoked"));
});

test("host work is globally bounded even if disconnected host operations ignore cancellation", async () => {
  const h = fixture(); const gates = [deferred(), deferred()]; let index = 0;
  const started = deferred();
  h.controller.attachment = () => { if (index === 1) started.resolve(); return gates[index++].promise; };
  const first = h.service.read(h.ctx, h.args); const second = h.service.read({ ...h.ctx, connectionId: "c2" }, h.args);
  await started.promise;
  h.service.releaseConnection("c1");
  await assert.rejects(h.service.read({ ...h.ctx, connectionId: "c3" }, h.args), rejected("session/attachment-busy"));
  gates.forEach((gate) => gate.resolve(image()));
  await assert.rejects(first, rejected("session/attachment-unavailable")); await second;
  assert.equal(h.service.pending.size, 0);
});

test("missing host method and host errors degrade safely without leaking host diagnostics", async () => {
  const h = fixture();
  for (const code of ["session/not-found", "session/attachment-invalid", "gateway/internal"]) {
    h.controller.attachment = async () => { throw Object.assign(new Error("C:/private/secret"), { code }); };
    await assert.rejects(h.service.read(h.ctx, h.args), (error) => error.code === (code === "gateway/internal" ? "session/attachment-read-failed" : code) && !error.message.includes("secret"));
  }
  h.controller.attachment = undefined;
  assert.equal(h.service.available, false);
  await assert.rejects(h.service.read(h.ctx, h.args), rejected("session/attachment-unavailable"));
  const tiny = fixture({ budget: 1 });
  await assert.rejects(tiny.service.read(tiny.ctx, tiny.args), rejected("transport/frame-too-large"));
});

function rpcFixture() {
  const loaded = image(32); const ctx = { sessionController: { events: async () => history(loaded.attachment), attachment: async () => loaded }, get: () => undefined };
  const bridge = new Bridge(ctx, { dataDir: ".tmp/unused-history-image" });
  bridge.store = { current: { version: 3 } };
  let admitted = { admit: true };
  bridge.platformPlane = { admission: { recheckConnection: () => admitted } };
  const connection = {
    id: "c1", generation: 1, state: "ready", bindingId: "b1", deviceId: "d1", authEpoch: 1,
    platformPrincipal: { accountId: "acc_1" }, platformAuthorization: { mode: "exclusive" },
    capturePublicationGuard: () => () => { if (!admitted.admit) throw new BridgeError(admitted.code); },
    negotiatedCapabilities: [CAP_SESSION_ATTACHMENT], close() {}, send() { return true; },
  };
  const args = { sessionId: "s1", attachmentId: loaded.attachment.attachmentId };
  return { bridge, ctx, connection, args, deny: (code = "auth/binding-revoked") => { admitted = { admit: false, code }; }, rpc: () => bridge.handleRequest(connection, { t: "req", id: "r1", method: CAP_SESSION_ATTACHMENT, args }) };
}

test("a host without a session controller does not advertise durable image reads", async () => {
  const h = fixture();
  const service = new SessionAttachmentService(undefined);
  assert.equal(service.available, false);
  await assert.rejects(service.read(h.ctx, h.args), rejected("session/attachment-unavailable"));
  const bridge = new Bridge({ get: () => undefined }, { dataDir: ".tmp/unused-history-image" });
  assert.equal(bridge.capabilities().includes(CAP_SESSION_ATTACHMENT), false);
});

test("dispatch advertises only actual host support and requires negotiated read capability", async () => {
  const h = rpcFixture();
  assert.equal(h.bridge.capabilities().includes(CAP_SESSION_ATTACHMENT), true);
  assert.equal((await h.rpc()).ok, true);
  h.connection.negotiatedCapabilities = [];
  assert.equal((await h.rpc()).error.code, "protocol/unsupported-capability");
  h.ctx.sessionController.attachment = undefined;
  assert.equal(h.bridge.capabilities().includes(CAP_SESSION_ATTACHMENT), false);
  assert.equal((await h.rpc()).error.code, "session/attachment-unavailable");
});

test("dispatch rechecks binding, lease, revocation and generation before releasing asynchronous data", async () => {
  for (const change of ["closed", "expired", "revoked", "generation"]) {
    const h = rpcFixture(); const gate = deferred(); const started = deferred();
    h.ctx.sessionController.attachment = () => { started.resolve(); return gate.promise; };
    const waiting = h.rpc();
    await started.promise;
    if (change === "closed") h.connection.state = "closed";
    if (change === "expired") h.deny("auth/expired");
    if (change === "revoked") h.deny("auth/binding-revoked");
    if (change === "generation") h.connection.generation++;
    gate.resolve(image(32));
    const result = await waiting; assert.equal(result.ok, false, change); assert.equal(result.value, undefined);
  }
});
