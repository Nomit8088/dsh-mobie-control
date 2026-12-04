import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { link, mkdir, mkdtemp, realpath, rename, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import test from "node:test";
import {
  BridgeError, CAP_NAS, NAS_LIMITS, PLATFORM_NAS_AUTHORIZE_PATH, PLATFORM_NAS_REPORT_PATH,
  platformSigningBytes,
} from "@dsh-mobile/protocol";
import { Bridge } from "../src/bridge.ts";
import { Config } from "../src/config.ts";
import { buildAccountContextV2 } from "../src/platform-handshake.ts";
import { sha256Hex } from "../src/platform-http.ts";
import { PlatformNasFiles } from "../src/platform-nas.ts";
import { PlatformPlane } from "../src/platform-plane.ts";
import { MobileConnection, MobileTransport } from "../src/transport.ts";

const hostId = `h_${"1".repeat(32)}`;
const identifier = (prefix, byte) => prefix + Buffer.alloc(16, byte).toString("base64url");
const resourceId = identifier("nas_", 1);
const unavailableId = identifier("nas_", 2);
const unknownId = identifier("nas_", 3);
const confinedHost = ["darwin", "linux"].includes(process.platform);
const local = { skip: !confinedHost && "NAS path confinement unavailable on this platform" };
const current = () => {};
const reauthorize = async () => {};
const isError = code => error => error.code === code;
const origin = "https://gateway.example.com";

async function filesystem(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "bridge-nas-")));
  const root = join(home, "share");
  await mkdir(root);
  t.after(() => rm(home, { recursive: true, force: true }));
  return { home, root };
}

const readArgs = (path, rest = {}) => ({ resourceId, path, offset: 0, length: 5, ...rest });
const directoryArgs = (path = []) => ({ resourceId, path });

test("operator config validates resource IDs, absolute paths, and the root limit", () => {
  const root = process.platform === "win32" ? "C:\\share" : "/share";
  assert.deepEqual(Config({ platformNasRoots: { [resourceId]: root } }).platformNasRoots, { [resourceId]: root });
  assert.throws(() => Config({ platformNasRoots: { [resourceId]: "relative/share" } }), /platformNasRoots/);
  assert.throws(() => new PlatformNasFiles({ other: root }), /platformNasRoots/);
  assert.throws(() => new PlatformNasFiles({ [resourceId]: `${root}/../share` }), /platformNasRoots/);
  assert.throws(() => new PlatformNasFiles(Object.fromEntries(Array.from({ length: NAS_LIMITS.resources + 1 },
    (_, index) => [identifier("nas_", index), root]))), /platformNasRoots/);
});

test("reports all configured shares, rejects symlinks and replaced root identities", local, async (t) => {
  const { home, root } = await filesystem(t);
  const symlinkRoot = join(home, "symlink");
  await symlink(root, symlinkRoot);
  const nas = new PlatformNasFiles({ [resourceId]: root, [unavailableId]: symlinkRoot, [unknownId]: join(home, "missing") });
  assert.deepEqual((await nas.report()).resources, [
    { resourceId, readable: true }, { resourceId: unavailableId, readable: false }, { resourceId: unknownId, readable: false },
  ]);
  const saved = join(home, "original");
  await rename(root, saved);
  await mkdir(root);
  await writeFile(join(root, "replacement"), "different share");
  assert.equal(await nas.readable(resourceId), false);
  assert.equal((await nas.report()).resources[0].readable, false);
  await assert.rejects(nas.read(readArgs(["replacement"]), current, reauthorize, 4096), isError("resource/not-found"));
  await rm(root, { recursive: true });
  await rename(saved, root);
  assert.equal((await nas.report()).resources[0].readable, true);
});

test("only returns confined regular files and bounded directory entries", local, async (t) => {
  const { home, root } = await filesystem(t);
  const outside = join(home, "outside");
  await mkdir(outside);
  await writeFile(join(outside, "secret"), "outside share");
  await symlink(outside, join(root, "directory-link"));
  await symlink(join(outside, "secret"), join(root, "file-link"));
  await link(join(outside, "secret"), join(root, "hard-link"));
  await mkdir(join(root, "folder"));
  await writeFile(join(root, "folder", "document"), "file body");
  const nas = new PlatformNasFiles({ [resourceId]: root });
  await nas.report();
  assert.deepEqual(await nas.directory(directoryArgs(), current, reauthorize, 4096), {
    entries: [{ name: "folder", kind: "directory", size: null }], truncated: false,
  });
  assert.deepEqual(await nas.directory(directoryArgs(["folder"]), current, reauthorize, 4096), {
    entries: [{ name: "document", kind: "file", size: 9 }], truncated: false,
  });
  await assert.rejects(nas.directory(directoryArgs(["directory-link"]), current, reauthorize, 4096), error => {
    assert.equal(error.code, "resource/not-found");
    assert.ok(!error.message.includes(home));
    return true;
  });
  for (const path of [["file-link"], ["directory-link", "secret"], ["hard-link"], ["folder"]]) {
    await assert.rejects(nas.read(readArgs(path), current, reauthorize, 4096), isError("resource/not-found"));
  }
  await Promise.all(Array.from({ length: NAS_LIMITS.entries + 1 }, (_, index) => writeFile(join(root, "folder", `file-${index}`), "x")));
  const bounded = await nas.directory(directoryArgs(["folder"]), current, reauthorize, 64 * 1024);
  assert.equal(bounded.entries.length, NAS_LIMITS.entries);
  assert.equal(bounded.truncated, true);
  assert.deepEqual(await nas.directory(directoryArgs(["folder"]), current, reauthorize, 1), { entries: [], truncated: true });
});

test("reads only a byte window and retires changed or oversized files", local, async (t) => {
  const { root } = await filesystem(t);
  const file = join(root, "document");
  await writeFile(file, "hello world");
  const nas = new PlatformNasFiles({ [resourceId]: root });
  await nas.report();
  const first = await nas.read(readArgs(["document"]), current, reauthorize, 4096);
  assert.deepEqual(first, { bytesBase64: Buffer.from("hello").toString("base64"), offset: 0, size: 11, version: first.version });
  assert.match(first.version, /^[0-9a-f]{64}$/);
  const last = await nas.read(readArgs(["document"], { offset: 5, length: 10, version: first.version }), current, reauthorize, 4096);
  assert.equal(Buffer.from(last.bytesBase64, "base64").toString(), " world");
  assert.equal((await nas.read(readArgs(["document"], { offset: 11, version: first.version }), current, reauthorize, 4096)).bytesBase64, "");
  const replace = async () => {
    await rename(file, join(root, "old"));
    await writeFile(file, "other world");
  };
  await assert.rejects(nas.read(readArgs(["document"]), current, replace, 4096), isError("file/conflict"));
  await assert.rejects(nas.read(readArgs(["document"], { offset: 5, version: first.version }), current, reauthorize, 4096), isError("file/conflict"));
  await assert.rejects(nas.read(readArgs(["document"]), current, reauthorize, 4), isError("transport/frame-too-large"));
  await truncate(file, NAS_LIMITS.fileBytes + 1);
  await assert.rejects(nas.read(readArgs(["document"]), current, reauthorize, 4096), isError("file/too-large"));
});

function signedLease(host = hostId) {
  const now = Date.now();
  return { schemaVersion: 1, purpose: "business-lease", issuer: "plat_fixture", audience: { kind: "host", hostId: host },
    kid: "a".repeat(64), signature: Buffer.alloc(64).toString("base64url"), payload: {
      schemaVersion: 1, accountId: identifier("acc_", 1), hostId: host, registrationId: identifier("reg_", 1), deviceId: `d_${"2".repeat(32)}`,
      leaseId: identifier("lease_", 1), loginSessionId: identifier("ls_", 1), deviceKeyFingerprint: "a".repeat(64),
      authEpoch: { account: 1, host: 1, registration: 1, membership: 1, grant: 1 }, policyRevision: 1,
      issuedAt: now - 1_000, expiresAt: now + 60_000, loginAbsoluteExpiresAt: now + 60_000,
    } };
}

async function connect(t, root) {
  const bridge = new Bridge({ sessionController: {}, get: () => undefined }, { platformNasRoots: { [resourceId]: root } });
  const lease = signedLease();
  const principal = { ...lease.payload, bindingId: `b_${"3".repeat(32)}` };
  const context = buildAccountContextV2(principal, { mode: "shared" }, lease.payload.expiresAt);
  bridge.store = { current: { devices: { [principal.deviceId]: { deviceId: principal.deviceId } },
    bindings: { [principal.bindingId]: { bindingId: principal.bindingId, deviceId: principal.deviceId, hostId,
      authEpoch: 1, role: "operator", certificateExpiresAt: lease.payload.expiresAt } } } };
  const calls = [];
  const fixture = { allowed: true, beforeAuthorize: undefined };
  const admission = { recheckConnection: () => fixture.allowed ? { admit: true } : { admit: false, code: "permission/denied" } };
  bridge.platformPlane = { admission, control: { async authorizeNas(input) {
    assert.strictEqual(input.lease, lease);
    calls.push(input.resourceId);
    await fixture.beforeAuthorize?.(calls.length, input.resourceId);
    return { resources: (input.resourceId === null ? [resourceId, unknownId] : [input.resourceId])
      .map(id => ({ resourceId: id, displayName: "Share" })) };
  } } };
  const sent = [];
  const socket = { readyState: 1, on() { return this; }, close() {},
    send(data, done) { sent.push(JSON.parse(data)); done?.(); } };
  const transport = new MobileTransport({ platformTransport: { admission, createSession: () => undefined,
    capabilities: () => bridge.platformCapabilities(true) } }, {
    onRequest: (connection, frame) => bridge.handleRequest(connection, frame), onClose() {},
  }, () => {});
  const connection = new MobileConnection(transport, socket, "100.64.0.1", Date.now);
  transport.connections.add(connection);
  assert.equal(connection.acceptPlatform(principal, context, { principal, signedLease: lease, mode: "shared" }), true);
  t.after(() => connection.close(1000, "fixture complete", false));
  await bridge.nas.report();
  let next = 0;
  return { bridge, sent, connection, calls, fixture, async rpc(method, args = {}) {
    const id = `req-${++next}`;
    await connection.handleRequest({ t: "req", id, method, args });
    return sent.find(frame => frame.t === "res" && frame.id === id);
  } };
}

test("mobile/v3 dispatch validates paths, intersects grants, and requires platform admission", local, async (t) => {
  const { root } = await filesystem(t);
  await writeFile(join(root, "document"), "hello world");
  const { bridge, connection, rpc, calls, fixture } = await connect(t, root);
  assert.equal(bridge.capabilities().includes(CAP_NAS), false);
  const request = { t: "req", id: "unadmitted", method: "nas/list", args: {} };
  const bindingOnly = { bindingId: connection.bindingId, authEpoch: connection.authEpoch };
  for (const unadmitted of [
    bindingOnly,
    { ...bindingOnly, platformAuthorization: connection.platformAuthorization },
    { ...bindingOnly, platformPrincipal: connection.platformPrincipal },
  ]) {
    assert.equal((await bridge.handleRequest(unadmitted, request)).error.code, "protocol/not-authenticated");
  }
  assert.ok(connection.negotiatedCapabilities.includes(CAP_NAS));
  const caps = connection.negotiatedCapabilities;
  connection.negotiatedCapabilities = [];
  assert.equal((await rpc("nas/list")).error.code, "protocol/unsupported-capability");
  connection.negotiatedCapabilities = caps;
  for (const args of [readArgs(["..", "document"]), readArgs(["folder/document"]), readArgs(["\\document"]),
    readArgs(["document"], { offset: 1 }), readArgs(["document"], { length: NAS_LIMITS.chunkBytes + 1 }),
    { ...readArgs(["document"]), lease: signedLease() }]) {
    assert.equal((await rpc("nas/read", args)).error.code, "protocol/args-invalid");
  }
  assert.equal((await rpc("nas/list", { choice: unknownId })).error.code, "protocol/args-invalid");
  assert.deepEqual(calls, []);
  assert.deepEqual((await rpc("nas/list")).value, { resources: [{ resourceId, displayName: "Share" }] });
  assert.deepEqual(calls, [null, null]);
  let touched = false;
  const original = bridge.nas.read.bind(bridge.nas);
  bridge.nas.read = (...args) => { touched = true; return original(...args); };
  fixture.beforeAuthorize = () => { throw new BridgeError("permission/denied"); };
  assert.equal((await rpc("nas/read", readArgs(["document"]))).error.code, "permission/denied");
  assert.equal(touched, false);
  fixture.beforeAuthorize = undefined;
  assert.equal((await rpc("nas/read", readArgs(["document"]))).value.bytesBase64, "aGVsbG8=");
  assert.equal(touched, true);
});

test("retires NAS results when Gateway or the exact connection loses authorization during I/O", local, async (t) => {
  const { root } = await filesystem(t);
  await writeFile(join(root, "document"), "hello world");
  const { connection, rpc, calls, fixture, sent } = await connect(t, root);
  fixture.beforeAuthorize = count => { if (count === 2) throw new BridgeError("permission/denied"); };
  assert.equal((await rpc("nas/directory", directoryArgs())).error.code, "permission/denied");
  assert.deepEqual(calls, [resourceId, resourceId]);
  fixture.beforeAuthorize = count => { if (count === 4) connection.close(1000, "disconnected", false); };
  assert.equal(await rpc("nas/read", readArgs(["document"])), undefined);
  assert.deepEqual(calls, [resourceId, resourceId, resourceId, resourceId]);
  assert.ok(!JSON.stringify(sent).includes("aGVsbG8="));
});

function controlFixture(t) {
  const keys = generateKeyPairSync("ed25519");
  const hostIdentity = { publicKey: keys.publicKey.export({ format: "der", type: "spki" }).subarray(-32),
    privateKey: keys.privateKey.export({ format: "der", type: "pkcs8" }) };
  const response = (status, json) => ({ status, headers: {}, json: () => json });
  const requests = [];
  const fixture = { handle: () => response(404) };
  const plane = new PlatformPlane({ origin, platformId: "plat_fixture", dataDir: ".", hostId,
    hostName: "test", hostIdentity, dshVersion: "test", bridgeVersion: "test", transport: {
      origin, async send(request) {
        if (request.path === "/api/v1/auth/challenges") {
          const body = JSON.parse(request.body);
          assert.equal(body.hostId, hostId);
          assert.equal(body.deviceId, null);
          const issuedAt = Date.now();
          return response(201, { schemaVersion: 1, challengeId: identifier("ch_", 1), nonce: Buffer.alloc(32).toString("base64url"),
            purpose: "host-control", issuer: "plat_fixture", audience: { kind: "platform", platformId: "plat_fixture" },
            subject: null, loginSessionId: null, leaseId: null, bindingId: null, connectionNonce: null, origin, method: "POST",
            path: body.path, bodyDigest: body.bodyDigest, issuedAt, expiresAt: issuedAt + 30_000 });
        }
        const proof = JSON.parse(Buffer.from(request.headers["X-Platform-Proof"], "base64url"));
        const { signature, ...unsigned } = proof;
        assert.equal(unsigned.purpose, "host-proof");
        assert.equal(unsigned.issuer, hostId);
        assert.equal(unsigned.payload.challenge.path, request.path);
        assert.equal(unsigned.payload.challenge.bodyDigest, sha256Hex(request.body));
        assert.equal(verify(null, platformSigningBytes(unsigned), keys.publicKey, Buffer.from(signature, "base64url")), true);
        requests.push({ path: request.path, body: JSON.parse(request.body) });
        return fixture.handle(request.path);
      },
    } });
  t.after(() => plane.stop());
  return { plane, fixture, response, requests };
}

test("signed NAS host control binds the request body and rejects old or malformed authorization", async (t) => {
  const { plane, fixture, response, requests } = controlFixture(t);
  const payload = { resources: [{ resourceId, readable: true }] };
  const lease = signedLease();
  assert.equal(await plane.control.reportNas(payload), false);
  await assert.rejects(plane.control.authorizeNas({ lease, resourceId }), isError("authority/unavailable"));
  assert.deepEqual(requests, [
    { path: PLATFORM_NAS_REPORT_PATH, body: payload },
    { path: PLATFORM_NAS_AUTHORIZE_PATH, body: { lease, resourceId } },
  ]);
  fixture.handle = path => response(200, path === PLATFORM_NAS_REPORT_PATH ? { reported: true }
    : { resources: [{ resourceId: unknownId, displayName: "Wrong resource" }] });
  assert.equal(await plane.control.reportNas(payload), true);
  await assert.rejects(plane.control.authorizeNas({ lease, resourceId }), isError("permission/denied"));
  await assert.rejects(plane.control.authorizeNas({ lease: signedLease(`h_${"2".repeat(32)}`), resourceId }), isError("request/invalid"));
});

test("NAS reporting refreshes independently and stops scheduling on shutdown", { timeout: 3000 }, async (t) => {
  const { plane, fixture, response, requests } = controlFixture(t);
  const { promise, resolve } = Promise.withResolvers();
  const { promise: started, resolve: start } = Promise.withResolvers();
  const { promise: refreshed, resolve: refresh } = Promise.withResolvers();
  const keepAlive = setTimeout(1000, undefined, { signal: t.signal }).catch(() => undefined);
  let probes = 0;
  fixture.handle = () => {
    if (requests.length === 2) refresh();
    return response(200, { reported: true });
  };
  plane.startNasReporting({ async report() {
    if (++probes === 1) { start(); await promise; }
    return { resources: [{ resourceId, readable: probes > 1 }] };
  } }, 1);
  await started;
  assert.deepEqual(requests, []);
  resolve();
  await refreshed;
  await plane.stop();
  await setTimeout(10);
  assert.deepEqual(requests.map(({ body }) => body.resources), [[{ resourceId, readable: false }], [{ resourceId, readable: true }]]);
  void keepAlive;
});
