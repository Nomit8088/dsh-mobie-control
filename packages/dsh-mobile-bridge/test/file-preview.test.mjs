import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { FileService } from "../src/files.ts";
import { Bridge } from "../src/bridge.ts";
import { FilePreviewService, resourcePathOf } from "../src/file-preview.ts";
import { BridgeError, CAP_FILE_PREVIEW, CAP_FILE_RESOURCE } from "@dsh-mobile/protocol";

const encode = text => new TextEncoder().encode(text);
const args = { sessionId: "s1", target: { seq: 9, index: 0 } };
const pdfArgs = { ...args, format: "pdf" };
const rejected = code => error => error.code === code;
function fixture(name = "report.docx", converter, clock = Date.now) {
  const source = "D:\\ws\\docs\\" + name;
  const disk = new Map([[source, { bytes: encode("office bytes"), version: "s-v1" }], ["D:\\ws\\docs\\nested\\main.js", { bytes: encode("hello()"), version: "r-v1" }], ["D:\\ws\\docs\\photo.png", { bytes: new Uint8Array([0, 1, 2]), version: "i-v1" }]]);
  const aliases = new Map();
  let readHook;
  const fs = {
    resolve: async (name, opts) => { const absolute = path.win32.resolve(opts?.cwd ?? "D:\\ws", name); return { path: aliases.get(absolute) ?? absolute }; },
    processPath: target => target.path,
    contains: (root, target) => target.path === root.path || target.path.startsWith(root.path + "\\"),
    stat: async target => { const entry = disk.get(target.path); return entry && { size: entry.bytes.length, version: entry.version, type: entry.type ?? "file" }; },
    readByteRange: async (target, range, signal) => { if (readHook) await readHook(target, range, signal); signal?.throwIfAborted(); return disk.get(target.path).bytes.subarray(range.offset, range.offset + range.length); },
  };
  const files = new FileService({ fs, workspaceRoot: async () => 'D:\\ws', sessions: {
    page: async () => ({ records: [{ event: { seq: 9, type: "deliverables/presented", data: { turn: 1, callId: "c1", files: [{ path: source }] } } }] }),
    list: async () => ({ items: [{ sessionId: "s1", cwd: "D:\\ws" }] }),
  } });
  let calls = 0;
  const defaultConverter = { generation: "g1", convert: async (request, signal) => { calls++; const read = await request.source.read(signal, 64 * 1024 * 1024); assert.equal(read.version, "s-v1"); return { pdf: encode("%PDF-1.7\nbody"), generation: "g1", missingFonts: ["Noto Sans"] }; } };
  const service = new FilePreviewService(files, fs, converter ?? defaultConverter, clock);
  let allowed = true;
  const context = { connectionId: "conn1", scope: { deviceId: "d1", bindingId: "b1" }, authorize() { if (!allowed) throw new BridgeError("auth/binding-revoked"); } };
  return { service, context, source, disk, aliases, fs, files, converter: defaultConverter, get calls() { return calls; }, revoke() { allowed = false; }, readHook(fn) { readHook = fn; } };
}

test("resource paths decode once, normalize child paths and reject escaping/encoded paths", () => {
  assert.equal(resourcePathOf("./nested/main.js"), "nested/main.js");
  assert.equal(resourcePathOf("image%20one.png"), "image one.png");
  for (const value of ["../main.js", "nested/../main.js", "/main.js", "C:/main.js", "\\main.js", "https://x/main.js", "nested\\main.js", "a\0.png", "%2e%2e/main.js", "%252e%252e/main.js", "nested%2fmain.js", "a%5cb.png", "a%00.png", "a.png?x", "a.png#x", "%", "a//b.png", "a.png%3fx"]) assert.throws(() => resourcePathOf(value), rejected("file/resource-forbidden"), value);
});

test("resource bytes require an HTML/Markdown source and remain in its resolved directory", async () => {
  const h = fixture("index.html");
  const req = { ...args, relativePath: "nested/main.js", expectedSourceVersion: "s-v1" };
  const meta = await h.service.resourceStat(h.context, req);
  assert.deepEqual(meta, { name: "main.js", bytes: 7, version: "r-v1", sourceVersion: "s-v1" });
  const result = await h.service.resourceRead(h.context, { ...req, expectedVersion: meta.version, offset: 2, length: 3 });
  assert.equal(Buffer.from(result.data, "base64").toString(), "llo");
  assert.equal(result.eof, false);
  const end = await h.service.resourceRead(h.context, { ...req, offset: 99 });
  assert.equal(end.length, 0); assert.equal(end.eof, true);
  h.aliases.set("D:\\ws\\docs\\nested\\main.js", "D:\\secret\\main.js");
  await assert.rejects(h.service.resourceRead(h.context, req), rejected("file/resource-forbidden"));
  const md = fixture("guide.md");
  await assert.rejects(md.service.resourceStat(md.context, req), rejected("file/resource-forbidden"));
  assert.equal((await md.service.resourceStat(md.context, { ...args, relativePath: "photo.png" })).name, "photo.png");
  const doc = fixture();
  await assert.rejects(doc.service.resourceStat(doc.context, { ...args, relativePath: "photo.png" }), rejected("file/resource-forbidden"));
});

test("resource refuses invalid kind, size, source/resource version and oversized windows", async () => {
  const h = fixture("index.html");
  const req = { ...args, relativePath: "photo.png" };
  await assert.rejects(h.service.resourceStat(h.context, { ...req, expectedSourceVersion: "old" }), rejected("file/conflict"));
  await assert.rejects(h.service.resourceRead(h.context, { ...req, expectedVersion: "old" }), rejected("file/conflict"));
  for (const range of [{ offset: -1 }, { length: 0 }, { length: 262145 }, { offset: Number.MAX_SAFE_INTEGER, length: 1 }]) await assert.rejects(h.service.resourceRead(h.context, { ...req, ...range }), error => ["protocol/args-invalid", "file/too-large"].includes(error.code));
  h.disk.get("D:\\ws\\docs\\photo.png").type = "directory";
  await assert.rejects(h.service.resourceStat(h.context, req), rejected("file/not-regular-file"));
  h.disk.get("D:\\ws\\docs\\photo.png").type = "file";
  h.disk.get("D:\\ws\\docs\\photo.png").bytes = new Uint8Array(4 * 1024 * 1024 + 1);
  await assert.rejects(h.service.resourceStat(h.context, req), rejected("file/too-large"));
});

test("resource read rechecks source, dependency and authorization after IO", async () => {
  for (const change of ["source", "resource", "auth"]) {
    const h = fixture("index.html");
    h.readHook(target => {
      if (target.path.endsWith("photo.png")) {
        if (change === "source") h.disk.get(h.source).version = "s-v2";
        if (change === "resource") h.disk.get(target.path).version = "i-v2";
        if (change === "auth") h.revoke();
      }
    });
    await assert.rejects(h.service.resourceRead(h.context, { ...args, relativePath: "photo.png" }), rejected(change === "auth" ? "auth/binding-revoked" : "file/conflict"));
  }
});

test("Office conversion is bounded and cached per connection with version-pinned windows", async () => {
  const h = fixture();
  const meta = await h.service.previewStat(h.context, { ...pdfArgs, expectedSourceVersion: "s-v1" });
  assert.equal(meta.name, "report.pdf"); assert.deepEqual(meta.missingFonts, ["Noto Sans"]);
  let joined = "";
  for (let offset = 0; offset < meta.bytes; offset += 4) {
    const value = await h.service.previewRead(h.context, { ...pdfArgs, expectedSourceVersion: meta.sourceVersion, expectedVersion: meta.version, offset, length: 4 });
    joined += Buffer.from(value.data, "base64").toString();
    assert.equal(value.eof, offset + 4 >= meta.bytes);
  }
  assert.equal(joined, "%PDF-1.7\nbody"); assert.equal(h.calls, 1);
  await assert.rejects(h.service.previewRead({ ...h.context, connectionId: "conn2" }, { ...pdfArgs, expectedVersion: meta.version }), rejected("file/conflict"));
  await assert.rejects(h.service.previewRead({ ...h.context, scope: { deviceId: "d2", bindingId: "b2" } }, { ...pdfArgs, expectedVersion: meta.version }), rejected("file/conflict"));
  h.disk.get(h.source).version = "s-v2";
  await assert.rejects(h.service.previewRead(h.context, { ...pdfArgs, expectedVersion: meta.version }), rejected("file/conflict"));
});

test("Office source mutation and authorization revocation after convert prevent publication", async () => {
  for (const change of ["source", "auth"]) {
    let h;
    const converter = { generation: "g1", convert: async () => {
      if (change === "source") h.disk.get(h.source).version = "s-v2";
      else h.revoke();
      return { pdf: encode("%PDF-valid"), missingFonts: [], generation: "g1" };
    } };
    h = fixture("report.docx", converter);
    await assert.rejects(h.service.previewStat(h.context, pdfArgs), rejected(change === "auth" ? "auth/binding-revoked" : "file/conflict"));
  }
});

test("Office cache expires, provider generation invalidates it, abort clears it", async () => {
  let now = 0;
  const h = fixture("report.docx", undefined, () => now);
  const meta = await h.service.previewStat(h.context, pdfArgs);
  now = 300001;
  await assert.rejects(h.service.previewRead(h.context, { ...pdfArgs, expectedVersion: meta.version }), rejected("file/conflict"));
  const meta2 = await h.service.previewStat(h.context, pdfArgs);
  h.service.abort(h.context, args, "pdf");
  await assert.rejects(h.service.previewRead(h.context, { ...pdfArgs, expectedVersion: meta2.version }), rejected("file/conflict"));
  const meta3 = await h.service.previewStat(h.context, pdfArgs);
  h.converter.generation = "g2";
  await assert.rejects(h.service.previewRead(h.context, { ...pdfArgs, expectedVersion: meta3.version }), rejected("file/conflict"));
});

test("conversion abort and connection release reject even converters ignoring cancellation", async () => {
  for (const release of [false, true]) {
    let finish, started;
    const ready = new Promise(resolve => { started = resolve; });
    const converter = { generation: "g1", convert: () => { started(); return new Promise(resolve => { finish = resolve; }); } };
    const h = fixture("report.docx", converter);
    const pending = h.service.previewStat(h.context, pdfArgs);
    await ready;
    if (release) h.service.releaseConnection("conn1"); else h.service.abort(h.context, args, "pdf");
    finish({ pdf: encode("%PDF-valid"), missingFonts: [], generation: "g1" });
    await assert.rejects(pending, rejected("file/cancelled"));
    assert.equal(h.service.cache.size, 0);
  }
});

test("conversion failures and malformed output are safe and do not cache", async () => {
  for (const result of [new Error("engine secret diagnostic"), { pdf: encode("bad"), missingFonts: [], generation: "g1" }, { pdf: encode("%PDF-valid"), generation: "wrong", missingFonts: [] }]) {
    const h = fixture("report.docx", { generation: "g1", convert: async () => { if (result instanceof Error) throw result; return result; } });
    await assert.rejects(h.service.previewStat(h.context, pdfArgs), error => ["file/preview-failed", "file/conflict"].includes(error.code) && !error.message.includes("secret"));
    assert.equal(h.service.cache.size, 0);
  }
});

test("new capability constants are independent optional extensions", () => {
  assert.equal(CAP_FILE_PREVIEW, "file/preview"); assert.equal(CAP_FILE_RESOURCE, "file/resource");
});

function rpcFixture(name = "report.docx") {
  const h = fixture(name);
  const bridge = new Bridge({ sessionController: {}, get: () => undefined }, { dataDir: ".tmp/unused-preview" });
  bridge.workspaces = { available: true, captureSessionEnvironment: async () => ({ identity: 'env' }), environmentCurrent: () => true };
  bridge.files = h.files; bridge.filePreviews = h.service;
  bridge.store = { current: { version: 3 } };
  let admitted = { admit: true };
  bridge.platformPlane = { admission: { recheckConnection: () => admitted } };
  const connection = {
    id: "conn1", state: "ready", bindingId: "b1", deviceId: "d1", authEpoch: 1,
    platformPrincipal: { accountId: "acc_1" }, platformAuthorization: { mode: "exclusive" },
    capturePublicationGuard: () => () => { if (!admitted.admit) throw new BridgeError(admitted.code); },
    negotiatedCapabilities: [CAP_FILE_PREVIEW, CAP_FILE_RESOURCE], close() {}, send() { return true; },
  };
  return { h, bridge, connection, deny: (code = "auth/binding-revoked") => { admitted = { admit: false, code }; }, rpc: (method, value) => bridge.handleRequest(connection, { t: "req", id: "r1", method, args: value }) };
}

test('RC1 converter must remain mounted with the same generation until delivery', async () => {
  const h = fixture();
  let kit = h.converter;
  const service = new FilePreviewService(h.files, h.fs, () => kit);
  assert.equal(service.pdfAvailable, true);
  const first = await service.previewStat(h.context, pdfArgs);
  kit = undefined;
  assert.equal(service.pdfAvailable, false);
  await assert.rejects(service.previewRead(h.context, { ...pdfArgs, expectedVersion: first.version }), rejected('file/unavailable'));
  kit = { ...h.converter, generation: 'g2' };
  await assert.rejects(service.previewRead(h.context, { ...pdfArgs, expectedVersion: first.version }), rejected('file/conflict'));
  kit = { generation: 'g2', async convert() { kit = undefined; return { pdf: encode('%PDF-1.7'), generation: 'g2' }; } };
  await assert.rejects(service.previewStat(h.context, pdfArgs), rejected('file/conflict'));
});

test("dispatch gates new capabilities, validates inputs and retains old file semantics", async () => {
  const { bridge, connection, rpc } = rpcFixture();
  assert.equal(bridge.capabilities().includes(CAP_FILE_PREVIEW), true);
  assert.equal(bridge.capabilities().includes(CAP_FILE_RESOURCE), true);
  connection.negotiatedCapabilities = [];
  assert.equal((await rpc("file/preview/stat", pdfArgs)).error.code, "protocol/unsupported-capability");
  assert.equal((await rpc("file/resource/stat", { ...args, relativePath: "photo.png" })).error.code, "protocol/unsupported-capability");
  assert.equal((await rpc("file/stat", args)).error.code, 'protocol/unsupported-capability');
  connection.negotiatedCapabilities = ['file'];
  assert.equal((await rpc("file/stat", args)).ok, true);
  connection.negotiatedCapabilities = [CAP_FILE_PREVIEW, CAP_FILE_RESOURCE];
  assert.equal((await rpc("file/preview/stat", { ...pdfArgs, format: "html" })).error.code, "protocol/args-invalid");
  assert.equal((await rpc("file/preview/stat", { ...pdfArgs, target: { seq: -1, index: 0 } })).error.code, "protocol/args-invalid");
  assert.equal((await rpc("file/preview/stat", { ...pdfArgs, expectedSourceVersion: 1 })).error.code, "protocol/args-invalid");
  const converted = await rpc("file/preview/stat", pdfArgs);
  assert.equal(converted.ok, true);
  assert.equal((await rpc("file/preview/read", { ...pdfArgs, expectedVersion: converted.value.version, length: 4 })).value.length, 4);
  assert.equal((await rpc("file/preview/abort", pdfArgs)).ok, true);
  assert.equal((await rpc("file/preview/read", { ...pdfArgs, expectedVersion: converted.value.version })).error.code, "file/conflict");
});

test("dispatch rejects closed peers, expired leases and revoked bindings", async () => {
  for (const mode of ["closed", "expired", "revoked"]) {
    const { connection, deny, rpc } = rpcFixture();
    if (mode === "closed") connection.state = "closed";
    if (mode === "expired") deny("auth/expired");
    if (mode === "revoked") deny("auth/binding-revoked");
    assert.equal((await rpc("file/preview/stat", pdfArgs)).ok, false, mode);
  }
});

test("resource abort is connection-isolated and cancels matching in-flight IO", async () => {
  const h = fixture("index.html");
  let release, started;
  const ready = new Promise(resolve => { started = resolve; });
  h.readHook(async target => { if (target.path.endsWith("photo.png")) { started(); await new Promise(resolve => { release = resolve; }); } });
  const pending = h.service.resourceRead(h.context, { ...args, relativePath: "photo.png" });
  await ready;
  h.service.abort({ ...h.context, connectionId: "other" }, args, "resource");
  assert.equal([...h.service.pending][0].controller.signal.aborted, false);
  h.service.abort(h.context, args, "resource");
  assert.equal([...h.service.pending][0].controller.signal.aborted, true);
  release();
  await assert.rejects(pending);
});

test("global conversion concurrency is bounded until running jobs settle", async () => {
  const finish = [], started = [];
  const converter = { generation: "g1", convert: () => new Promise(resolve => { finish.push(resolve); started.shift()?.(); }) };
  const h = fixture("report.docx", converter);
  const work = [];
  for (let index = 0; index < 2; index++) {
    const ready = new Promise(resolve => started.push(resolve));
    work.push(h.service.previewStat({ ...h.context, connectionId: "conn" + index }, pdfArgs));
    await ready;
  }
  await assert.rejects(h.service.previewStat({ ...h.context, connectionId: "conn3" }, pdfArgs), rejected("file/preview-busy"));
  for (const resolve of finish) resolve({ pdf: encode("%PDF-valid"), missingFonts: [], generation: "g1" });
  await Promise.all(work);
});

test("cached PDF still requires source read authority and an intact source version", async () => {
  const h = fixture();
  const meta = await h.service.previewStat(h.context, pdfArgs);
  h.readHook(target => { if (target.path === h.source) throw new BridgeError("file/resource-forbidden"); });
  await assert.rejects(h.service.previewRead(h.context, { ...pdfArgs, expectedVersion: meta.version }), rejected("file/resource-forbidden"));
  h.readHook(undefined);
  h.disk.get(h.source).version = undefined;
  await assert.rejects(h.service.previewStat(h.context, pdfArgs), rejected("file/unavailable"));
});

test("disposed preview service cannot restart a conversion", async () => {
  const h = fixture();
  h.service.dispose();
  await assert.rejects(h.service.previewStat(h.context, pdfArgs), rejected("file/unavailable"));
  assert.equal(h.calls, 0);
});

test("resource windows refuse a silently short filesystem read", async () => {
  const h = fixture("index.html");
  const original = h.fs.readByteRange;
  h.fs.readByteRange = async (target, range, signal) => {
    const bytes = await original(target, range, signal);
    return target.path.endsWith("photo.png") ? bytes.subarray(0, 1) : bytes;
  };
  await assert.rejects(h.service.resourceRead(h.context, { ...args, relativePath: "photo.png" }), rejected("file/conflict"));
});

test("converter domain errors remain bounded wire errors with no engine diagnostics", async () => {
  for (const [code, expected] of [["input-too-large", "file/too-large"], ["output-too-large", "file/too-large"], ["source-changed", "file/conflict"], ["busy", "file/preview-busy"], ["unavailable", "file/unavailable"]]) {
    const h = fixture("report.docx", { generation: "g1", convert: async () => { throw Object.assign(new Error("private engine details"), { code }); } });
    await assert.rejects(h.service.previewStat(h.context, pdfArgs), error => error.code === expected && !error.message.includes("private"));
  }
});

test("cache entry count is bounded and missing converter withholds PDF capability", async () => {
  const h = fixture();
  for (let index = 0; index < 10; index++) await h.service.previewStat({ ...h.context, connectionId: "conn" + index }, pdfArgs);
  assert.equal(h.service.cache.size, 8);
  assert.equal(new FilePreviewService(h.files, h.fs).pdfAvailable, false);
});
