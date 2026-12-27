import { afterTaskHandles, coordinates, taskContext, taskEnvironments, taskReadWorkspaces, taskRegistry, taskSession, taskWorkspace } from "./fixtures/task-environment.mjs";
import assert from "node:assert/strict";
import { createHash, randomBytes, sign, verify } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import test from "node:test";
import {
  BOT_DSH_PATH,
  BOT_TASK_EXPORT_CHUNK_BYTES,
  BOT_TASK_EXPORT_MAX_BYTES,
  BOT_TASK_EXPORT_MAX_ITEMS,
  BOT_TASK_OPTIONAL_METHODS,
  BOT_TASK_PATH,
  botTaskProofSigningBytes,
  botTaskSigningBytes,
  parseBotTaskExportChunkResponse,
  parseBotTaskExportListResponse,
} from "@dsh-mobile/protocol";
import { taskHash } from "@dsh-mobile/protocol/task-journal";
import { Bridge } from "../src/bridge.ts";
import { FileService } from "../src/files.ts";
import { PlatformPlane } from "../src/platform-plane.ts";
import { CordisTaskHost, TASK_READ_WINDOW_MS } from "../src/task-cordis-host.ts";
import { PendingManager } from "../src/pending.ts";
import { CLOSE_CODES } from "@dsh-mobile/protocol";
import { once } from "node:events";
import { fixture, issuer, listener, nonce, rpc, send } from "./bot-dsh-fixture.mjs";
import { verifyEd25519 } from "../src/platform-http.ts";
import { trustBundleFor } from "./trust-fixture.mjs";

const rejectedWith = (code) => (err) => err?.code === code;
const denied = rejectedWith("permission/denied");
const EXPORT_METHODS = ["task/export/list", "task/export/chunk"];

async function createTaskPlaneFixture(t, { taskDiscovery = true, taskWrites = false, taskInteractions = true, taskExports = true } = {}) {
  const base = await fixture(t, false, false);
  const dataDir = mkdtempSync(join(tmpdir(), "bridge-p4d-plane-"));
  class P4dPlane extends PlatformPlane {
    hasDomainAuthority() { return true; }
    time() { return { now: base.now, lastTrustedNow: base.now - 5000, trusted: true }; }
  }
  const plane = new P4dPlane({
    hostId: base.hostId,
    hostName: "P4D-Fixture",
    hostIdentity: { publicKey: base.host.raw, privateKey: base.host.privateKey.export({ type: "pkcs8", format: "der" }) },
    origin: "https://gateway.bot-dsh.example.com",
    platformId: issuer,
    dataDir,
    dshVersion: "fixture",
    bridgeVersion: "fixture",
    taskDiscovery,
    taskWrites,
    taskInteractions,
    taskExports,
  });
  t.after(async () => {
    await plane.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });
  plane.trust.load();
  assert.equal(plane.trust.bootstrap(trustBundleFor(issuer, base.gateway.b64), verifyEd25519).ok, true);
  plane.authority.load({ freshOk: true });
  plane.healthy = true;
  const policy = base.plane.authority.effectivePolicy();
  plane.authority.mutate((draft) => {
    draft.policy = structuredClone(policy);
    draft.policyRevision = policy.policyRevision;
  });
  /** Commit a new policy revision on THIS plane (a revocation when `change` drops the grant). */
  const install = (change = (p) => p) => plane.authority.mutate((draft) => {
    const revision = draft.policyRevision + 1;
    draft.policy = { ...change(structuredClone(policy)), policyRevision: revision };
    draft.policyRevision = revision;
  });
  const pin = randomBytes(32);
  const wsOrigin = "wss://fixture.ts.net:8877";
  await plane.reportBusinessEndpoint({ socketUrl: wsOrigin + "/mobile/v3", tlsSpkiSha256B64: pin.toString("base64") }, wsOrigin + BOT_DSH_PATH);
  plane.hasCoordinatedTestAuthority = () => true;

  const actor = {
    platformId: issuer,
    nodeId: base.lease().payload.nodeId,
    accountId: base.accountId,
    threadId: "main",
    botId: "demo",
    spaceId: "space",
    deviceId: "device",
    deviceEpoch: 1,
    accountEpoch: base.authEpoch.account,
    nodeEpoch: base.authEpoch.node,
    botGrantEpoch: 1,
  };

  function makeTaskOffer(requestedCaps, { taskId = "task_1", scope = actor } = {}) {
    const { signature: _sig, ...legacy } = base.lease();
    const isDiscover = requestedCaps[0] === "task/discover";
    const unsigned = {
      ...legacy,
      purpose: "bot-task-lease",
      payload: {
        ...legacy.payload,
        policyRevision: plane.authority.effectivePolicy().policyRevision,
        tlsSpkiSha256B64: pin.toString("base64url"),
        tailnetEndpoint: wsOrigin + BOT_TASK_PATH,
        capabilities: isDiscover ? ["task/discover"] : [...new Set(requestedCaps)],
        requestedCaps,
        ...(isDiscover ? { purpose: "discover" } : { purpose: "task", taskId }),
        scopeDigest: taskHash(scope),
      },
    };
    return {
      t: "platform/task-offer",
      schemaVersion: 2,
      connectionNonce: nonce(),
      lease: { ...unsigned, signature: sign(null, botTaskSigningBytes(unsigned), base.gateway.privateKey).toString("base64url") },
    };
  }

  return { ...base, plane, wsOrigin, actor, makeTaskOffer, install };
}

async function openTaskSocket(t, f, onRequest, offer) {
  const { open } = await listener(t, f, { tasks: true, onRequest });
  const socket = await open(BOT_TASK_PATH);
  const challenge = await send(socket, offer);
  assert.equal(challenge.t, "platform/task-challenge", JSON.stringify(challenge));
  const digest = taskHash(offer);
  assert.equal(verify(null, botTaskProofSigningBytes("host-proof", digest, challenge.nonce), f.host.publicKey, Buffer.from(challenge.hostProof, "base64url")), true);
  const proof = sign(null, botTaskProofSigningBytes("bot-node-proof", digest, challenge.nonce), f.node.privateKey);
  const accepted = await send(socket, { t: "platform/task-hello", schemaVersion: 2, botNodeProof: proof.toString("base64url") });
  assert.deepEqual(accepted, { t: "platform/task-accepted", schemaVersion: 2 });
  return socket;
}

/**
 * In-memory host fs + session log with `deliverables/presented` declarations.
 * `links` maps a symlink path to its target. The fake fs deliberately does NOT canonicalize (`processPath` is the
 * display path, `contains` is lexical), so only the export service's own realpath check can catch a link escape.
 */
function createHostFiles({ declarations, sessions = [{ sessionId: "s3", cwd: "/work" }], links = {} } = {}) {
  const disk = new Map();
  const counts = { reads: 0, stats: 0, roots: 0, pages: 0 };
  const put = (path, bytes, version, extra = {}) => disk.set(path, { bytes: typeof bytes === "string" ? Buffer.from(bytes) : bytes, version, ...extra });
  const follow = (path) => {
    for (let hops = 0; hops < 8; hops++) {
      const link = Object.keys(links).find((l) => path === l || path.startsWith(l + "/"));
      if (!link) return path;
      path = links[link] + path.slice(link.length);
    }
    throw Object.assign(new Error("ELOOP"), { code: "ELOOP" });
  };
  const exists = (path) => disk.has(path) || [...disk.keys()].some((k) => k.startsWith(path + "/"));
  let readHook;
  const fs = {
    resolve: async (name, opts) => ({ path: posix.resolve(opts?.cwd ?? "/", name) }),
    processPath: (target) => target.path,
    contains: (root, target) => target.path === root.path || target.path.startsWith(root.path + "/"),
    stat: async (target) => {
      counts.stats++;
      const entry = disk.get(follow(target.path));
      if (!entry) return undefined;
      return { size: entry.size ?? entry.bytes.length, ...(entry.version === undefined ? {} : { version: entry.version }), type: entry.type ?? "file" };
    },
    readByteRange: async (target, range, signal) => {
      counts.reads++;
      readHook?.(target, range);
      signal?.throwIfAborted();
      const entry = disk.get(follow(target.path));
      if (entry.size !== undefined) return new Uint8Array(Math.max(0, Math.min(range.length, entry.size - range.offset)));
      return entry.bytes.subarray(range.offset, range.offset + range.length);
    },
  };
  const realpath = async (path) => {
    const real = follow(path);
    if (!exists(real)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return real;
  };
  const records = Object.entries(declarations).map(([seq, files]) => ({
    type: "event",
    event: { seq: Number(seq), type: "deliverables/presented", time: 1, data: { turn: 1, callId: "c" + seq, files: files.map((path) => ({ path })) } },
  }));
  const files = new FileService({
    fs,
    realpath,
    workspaceRoot: async id => { counts.roots++; return sessions.find(session => session.sessionId === id)?.cwd; },
    sessions: {
      page: async () => { counts.pages++; return { records, hasMore: false }; },
    },
  });
  return { fs, files, disk, put, counts, links, setReadHook(fn) { readHook = fn; } };
}

function createExportBridge(f, host, { enabled = true, bound = () => true } = {}) {
  const bridge = new Bridge(
    { get: () => undefined },
    { platformTaskExportsEnabled: enabled },
    {
      taskWrites: false,
      now: () => f.now,
      taskBindingVerifier: (actor, taskId, sessionId) =>
        actor.accountId === f.actor.accountId && actor.nodeId === f.actor.nodeId && taskId === "task_1" && sessionId === "s3" && bound() === true,
    },
  );
  bridge.files = host.files;
  bridge.workspaces = taskReadWorkspaces;
  return bridge;
}

function directCall(f, bridge, method, args, { lease, actor = f.actor, authorize = () => {} } = {}) {
  return bridge.handleTaskRequest(
    {
      taskWrites: false,
      connectionId: "conn-p4d",
      accountId: actor.accountId,
      nodeId: actor.nodeId,
      taskLease: lease ?? f.makeTaskOffer([method], { taskId: args.taskId ?? "task_1", scope: actor }).lease,
      authorize,
    },
    { id: "req", method, args },
  );
}

const listArgs = (f, patch = {}) => ({ taskId: "task_1", sessionId: "s3", bindingRevision: 1, scope: f.actor, ...patch });
const chunkArgs = (f, patch = {}) => ({
  taskId: "task_1", sessionId: "s3", bindingRevision: 1, scope: f.actor,
  source: { seq: 42, index: 0 }, sourceVersion: "v1", offset: 0, length: BOT_TASK_EXPORT_CHUNK_BYTES, ...patch,
});

function standardHost() {
  const host = createHostFiles({
    declarations: {
      40: ["/other/notes.md"],
      42: [
        "design.md", "secrets.env", ".env", "id_rsa", "server.pem", "tool.exe", "big.md", "missing.md", "noversion.md", "subdir", "report.md",
        "empty.md",
      ],
    },
  });
  host.put("/work/design.md", "# Design\n\nThe design body.\n", "v1");
  host.put("/work/secrets.env", "TOKEN=1", "e1");
  host.put("/work/.env", "TOKEN=2", "e2");
  host.put("/work/id_rsa", "PRIVATE", "k1");
  host.put("/work/server.pem", "PEM", "p1");
  host.put("/work/tool.exe", "MZ", "x1");
  host.put("/work/big.md", Buffer.alloc(0), "b1", { size: BOT_TASK_EXPORT_MAX_BYTES + 1 });
  host.put("/work/noversion.md", "no version", undefined);
  host.put("/work/subdir", Buffer.alloc(0), "d1", { type: "directory" });
  host.put("/other/notes.md", "outside", "v7");
  const big = randomBytes(BOT_TASK_EXPORT_CHUNK_BYTES * 2 + 1234);
  host.put("/work/report.md", big, "r1");
  host.put("/work/empty.md", Buffer.alloc(0), "z1");
  return { host, big };
}

test("task/export/list classifies declarations in contract order, returns basenames only, and passes the protocol parser", async (t) => {
  const f = await createTaskPlaneFixture(t);
  const { host } = standardHost();
  const bridge = createExportBridge(f, host);
  const res = await directCall(f, bridge, "task/export/list", listArgs(f));
  assert.equal(res.ok, true, JSON.stringify(res));
  const value = res.value;
  assert.deepEqual(parseBotTaskExportListResponse(value), value);
  assert.equal(value.taskId, "task_1");
  assert.equal(value.sessionId, "s3");
  assert.equal(value.truncated, false);
  const byName = new Map(value.items.map((item) => [item.name, item]));
  assert.deepEqual(byName.get("design.md"), {
    source: { seq: 42, index: 0 }, sourceVersion: "v1", name: "design.md", bytes: 27, mime: "text/markdown", eligible: true,
  });
  assert.deepEqual(byName.get("notes.md"), {
    source: { seq: 40, index: 0 }, sourceVersion: "v7", name: "notes.md", bytes: 7, mime: "text/markdown", eligible: false, reason: "out_of_workspace",
  });
  for (const name of ["secrets.env", ".env", "id_rsa", "server.pem", "tool.exe"]) {
    assert.equal(byName.get(name)?.eligible, false, name);
    assert.equal(byName.get(name)?.reason, "type_denied", name);
    assert.equal(byName.get(name)?.mime, undefined, name);
  }
  assert.equal(byName.get("big.md").reason, "too_large");
  assert.equal(byName.get("big.md").bytes, BOT_TASK_EXPORT_MAX_BYTES + 1);
  for (const name of ["missing.md", "noversion.md", "subdir"]) assert.equal(byName.get(name)?.reason, "absent", name);
  assert.equal(byName.get("report.md").eligible, true);
  assert.deepEqual(byName.get("empty.md"), {
    source: { seq: 42, index: 11 }, sourceVersion: "z1", name: "empty.md", bytes: 0, mime: "text/markdown", eligible: true,
  });
  const wire = JSON.stringify(value);
  for (const forbidden of ["/work", "/other", "TOKEN", "PRIVATE", "c42", "turn", "callId", "path"]) {
    assert.equal(wire.includes(forbidden), false, `list must not leak ${forbidden}`);
  }
  t.diagnostic("sample list item: " + JSON.stringify(byName.get("design.md")));
  t.diagnostic("sample ineligible item: " + JSON.stringify(byName.get("secrets.env")));
});

test("task/export/list marks unknown workspace and truncates at BOT_TASK_EXPORT_MAX_ITEMS", async (t) => {
  const f = await createTaskPlaneFixture(t);
  const unknown = createHostFiles({ declarations: { 5: ["/work/a.md"] }, sessions: [{ sessionId: "s3" }] });
  unknown.put("/work/a.md", "a", "a1");
  const res = await directCall(f, createExportBridge(f, unknown), "task/export/list", listArgs(f));
  assert.deepEqual(res.value.items, [
    { source: { seq: 5, index: 0 }, sourceVersion: "a1", name: "a.md", bytes: 1, mime: "text/markdown", eligible: false, reason: "unknown_workspace" },
  ]);

  const many = createHostFiles({ declarations: { 7: Array.from({ length: BOT_TASK_EXPORT_MAX_ITEMS + 3 }, (_, i) => `f${i}.txt`) } });
  for (let i = 0; i < BOT_TASK_EXPORT_MAX_ITEMS + 3; i++) many.put(`/work/f${i}.txt`, "x", "x" + i);
  const capped = await directCall(f, createExportBridge(f, many), "task/export/list", listArgs(f));
  assert.equal(capped.value.items.length, BOT_TASK_EXPORT_MAX_ITEMS);
  assert.equal(capped.value.truncated, true);
  assert.deepEqual(parseBotTaskExportListResponse(capped.value), capped.value);
});

test("task/export/chunk round-trips a multi-chunk file with the full SHA-256 only on eof", async (t) => {
  const f = await createTaskPlaneFixture(t);
  const { host, big } = standardHost();
  const bridge = createExportBridge(f, host);
  const source = { seq: 42, index: 10 };
  const parts = [];
  let offset = 0;
  for (;;) {
    const res = await directCall(f, bridge, "task/export/chunk", chunkArgs(f, { source, sourceVersion: "r1", offset }));
    assert.equal(res.ok, true, JSON.stringify(res));
    const chunk = res.value;
    assert.deepEqual(parseBotTaskExportChunkResponse(chunk), chunk);
    assert.equal(chunk.offset, offset);
    assert.equal(chunk.bytes, big.length);
    assert.equal("digest" in chunk, chunk.eof);
    parts.push(Buffer.from(chunk.data, "base64"));
    offset += chunk.length;
    if (chunk.eof) {
      assert.equal(chunk.digest, createHash("sha256").update(big).digest("hex"));
      break;
    }
    assert.equal(chunk.length, BOT_TASK_EXPORT_CHUNK_BYTES);
  }
  assert.equal(parts.length, 3);
  assert.deepEqual(Buffer.concat(parts), big);

  const small = await directCall(f, bridge, "task/export/chunk", chunkArgs(f));
  assert.equal(small.value.eof, true);
  assert.equal(Buffer.from(small.value.data, "base64").toString(), "# Design\n\nThe design body.\n");
  assert.equal(small.value.digest, createHash("sha256").update("# Design\n\nThe design body.\n").digest("hex"));
  t.diagnostic("sample eof chunk: " + JSON.stringify(small.value));
});

test("task/export/chunk serves a zero-byte declared file as one empty eof chunk with the empty-content digest", async (t) => {
  const f = await createTaskPlaneFixture(t);
  const { host } = standardHost();
  const bridge = createExportBridge(f, host);
  const res = await directCall(f, bridge, "task/export/chunk", chunkArgs(f, { source: { seq: 42, index: 11 }, sourceVersion: "z1", offset: 0, length: 1 }));
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.deepEqual(res.value, {
    source: { seq: 42, index: 11 }, sourceVersion: "z1", offset: 0, length: 0, bytes: 0, data: "", eof: true,
    digest: createHash("sha256").update(Buffer.alloc(0)).digest("hex"),
  });
  assert.deepEqual(parseBotTaskExportChunkResponse(res.value), res.value);
  // A non-zero offset is past the end of an empty file.
  await assert.rejects(
    directCall(f, bridge, "task/export/chunk", chunkArgs(f, { source: { seq: 42, index: 11 }, sourceVersion: "z1", offset: 1, length: 1 })),
    rejectedWith("protocol/args-invalid"),
  );
  t.diagnostic("zero-byte chunk: " + JSON.stringify(res.value));
});

test("task/export/chunk never splices versions: pre-read, mid-window, between chunks and during hashing all conflict", async (t) => {
  const f = await createTaskPlaneFixture(t);
  const source = { seq: 42, index: 10 };

  // Stale expected version.
  {
    const { host } = standardHost();
    await assert.rejects(directCall(f, createExportBridge(f, host), "task/export/chunk", chunkArgs(f, { source, sourceVersion: "old" })), rejectedWith("file/conflict"));
  }
  // Version changes while the window is being read.
  {
    const { host } = standardHost();
    host.setReadHook((target, range) => {
      if (target.path === "/work/report.md" && range.length === BOT_TASK_EXPORT_CHUNK_BYTES) host.disk.get(target.path).version = "r2";
    });
    await assert.rejects(directCall(f, createExportBridge(f, host), "task/export/chunk", chunkArgs(f, { source, sourceVersion: "r1" })), rejectedWith("file/conflict"));
  }
  // Version changes between chunks: the next chunk with the old version is refused.
  {
    const { host } = standardHost();
    const bridge = createExportBridge(f, host);
    const first = await directCall(f, bridge, "task/export/chunk", chunkArgs(f, { source, sourceVersion: "r1" }));
    assert.equal(first.ok, true);
    host.put("/work/report.md", randomBytes(BOT_TASK_EXPORT_CHUNK_BYTES * 2 + 1234), "r2");
    await assert.rejects(
      directCall(f, bridge, "task/export/chunk", chunkArgs(f, { source, sourceVersion: "r1", offset: first.value.length })),
      rejectedWith("file/conflict"),
    );
  }
  // Version changes while the eof chunk re-hashes the whole file.
  {
    const { host } = standardHost();
    const bridge = createExportBridge(f, host);
    let armed = false;
    host.setReadHook((target, range) => {
      if (armed && target.path === "/work/report.md" && range.offset === 0 && range.length === BOT_TASK_EXPORT_CHUNK_BYTES) {
        host.disk.get(target.path).version = "r3";
      }
    });
    armed = true;
    await assert.rejects(
      directCall(f, bridge, "task/export/chunk", chunkArgs(f, { source, sourceVersion: "r1", offset: BOT_TASK_EXPORT_CHUNK_BYTES * 2 })),
      rejectedWith("file/conflict"),
    );
  }
});

test("task/export/chunk re-checks eligibility and refuses ineligible or invalid windows", async (t) => {
  const f = await createTaskPlaneFixture(t);
  const { host } = standardHost();
  const bridge = createExportBridge(f, host);
  const at = (index, sourceVersion) => chunkArgs(f, { source: { seq: 42, index }, sourceVersion });
  await assert.rejects(directCall(f, bridge, "task/export/chunk", at(1, "e1")), rejectedWith("file/not-found"), "type_denied");
  await assert.rejects(directCall(f, bridge, "task/export/chunk", at(4, "p1")), rejectedWith("file/not-found"), "pem");
  await assert.rejects(directCall(f, bridge, "task/export/chunk", at(6, "b1")), rejectedWith("file/too-large"));
  await assert.rejects(directCall(f, bridge, "task/export/chunk", at(7, "m1")), rejectedWith("file/not-found"));
  await assert.rejects(directCall(f, bridge, "task/export/chunk", chunkArgs(f, { source: { seq: 40, index: 0 }, sourceVersion: "v7" })), rejectedWith("file/not-found"), "out_of_workspace");
  await assert.rejects(directCall(f, bridge, "task/export/chunk", chunkArgs(f, { source: { seq: 99, index: 0 } })), rejectedWith("file/not-found"));
  // design.md moves out of the workspace (e.g. declaration now resolves elsewhere) after listing.
  host.disk.delete("/work/design.md");
  await assert.rejects(directCall(f, bridge, "task/export/chunk", chunkArgs(f)), rejectedWith("file/not-found"));
  host.put("/work/design.md", "# Design\n\nThe design body.\n", "v1");
  await assert.rejects(directCall(f, bridge, "task/export/chunk", chunkArgs(f, { offset: 28 })), rejectedWith("protocol/args-invalid"));
  for (const bad of [
    { length: BOT_TASK_EXPORT_CHUNK_BYTES + 1 },
    { length: 0 },
    { offset: -1 },
    { offset: 1.5 },
    { sourceVersion: "" },
    { sourceVersion: 7 },
    { source: { seq: 42 } },
    { source: { seq: 42, index: 0, path: "/etc/passwd" } },
    { source: { seq: -1, index: 0 } },
  ]) {
    await assert.rejects(directCall(f, bridge, "task/export/chunk", chunkArgs(f, bad)), denied, JSON.stringify(bad));
  }
});

test("export methods enforce lease, actor, task and binding gates with taskWrites=false", async (t) => {
  const f = await createTaskPlaneFixture(t);
  const { host } = standardHost();
  let isBound = true;
  const bridge = createExportBridge(f, host, { bound: () => isBound });

  for (const method of EXPORT_METHODS) {
    const args = method === "task/export/list" ? listArgs(f) : chunkArgs(f);
    assert.equal((await directCall(f, bridge, method, args)).ok, true, method);
    // Unbound session, other task, wrong actor, multi-cap lease, wrong single cap, extra or missing keys.
    await assert.rejects(directCall(f, bridge, method, { ...args, sessionId: "s_private" }), denied);
    await assert.rejects(directCall(f, bridge, method, { ...args, taskId: "task_2" }), denied);
    await assert.rejects(
      directCall(f, bridge, method, { ...args, taskId: "task_2" }, { lease: f.makeTaskOffer([method], { taskId: "task_1" }).lease }),
      denied,
    );
    await assert.rejects(directCall(f, bridge, method, { ...args, scope: { ...f.actor, deviceId: "other" } }, {
      lease: f.makeTaskOffer([method]).lease,
    }), denied);
    await assert.rejects(directCall(f, bridge, method, args, { lease: f.makeTaskOffer(EXPORT_METHODS).lease }), denied);
    await assert.rejects(directCall(f, bridge, method, args, { lease: f.makeTaskOffer(["task/pending"]).lease }), denied);
    await assert.rejects(directCall(f, bridge, method, args, { lease: f.makeTaskOffer(["task/discover"]).lease }), denied);
    await assert.rejects(directCall(f, bridge, method, { ...args, extra: 1 }), denied);
    const { bindingRevision: _drop, ...missing } = args;
    await assert.rejects(directCall(f, bridge, method, missing), denied);
    await assert.rejects(directCall(f, bridge, method, { ...args, bindingRevision: 0 }), denied);
    isBound = false;
    await assert.rejects(directCall(f, bridge, method, args), denied);
    isBound = true;
  }
  // The chunk args shape is not accepted for list, nor list args for chunk.
  await assert.rejects(directCall(f, bridge, "task/export/list", chunkArgs(f)), denied);
  await assert.rejects(directCall(f, bridge, "task/export/chunk", listArgs(f)), denied);

  // Binding withdrawn mid-copy: the read stops before any bytes are returned.
  const midHost = standardHost().host;
  let binding = true;
  const midBridge = createExportBridge(f, midHost, { bound: () => binding });
  midHost.setReadHook((_target, range) => { if (range.length > 4096) binding = false; });
  await assert.rejects(directCall(f, midBridge, "task/export/chunk", chunkArgs(f, { source: { seq: 42, index: 10 }, sourceVersion: "r1" })), denied);

  // Connection authority revoked after the host read: no reply.
  let checks = 0;
  await assert.rejects(
    directCall(f, bridge, "task/export/list", listArgs(f), { authorize() { if (++checks >= 3) throw new Error("revoked-mid-call"); } }),
    /revoked-mid-call/,
  );

  // Without cordisTaskHost or a verifier, exports fail closed.
  const noVerifier = new Bridge({ get: () => undefined }, { platformTaskExportsEnabled: true }, { taskWrites: false, now: () => f.now });
  noVerifier.workspaces = taskReadWorkspaces;
  noVerifier.files = host.files;
  await assert.rejects(directCall(f, noVerifier, "task/export/list", listArgs(f)), denied);
  // No host fs service: file/unavailable, never a partial list.
  const noFiles = createExportBridge(f, host);
  noFiles.files = undefined;
  await assert.rejects(directCall(f, noFiles, "task/export/list", listArgs(f)), rejectedWith("file/unavailable"));
});

test("platformTaskExportsEnabled off: export methods are denied, not advertised, and leases are refused", async (t) => {
  const f = await createTaskPlaneFixture(t, { taskExports: false });
  const { host } = standardHost();
  const off = createExportBridge(f, host, { enabled: false });
  await assert.rejects(directCall(f, off, "task/export/list", listArgs(f)), denied);
  await assert.rejects(directCall(f, off, "task/export/chunk", chunkArgs(f)), denied);

  let caps;
  f.plane.control.registerHost = async (req) => { caps = req.botTaskCapabilities; return {}; };
  await f.plane.registerHost();
  assert.deepEqual(caps, ["task/discover", "task/pending"]);
  for (const method of EXPORT_METHODS) {
    assert.equal(f.plane.createBotDshHandshake(true).offer(f.makeTaskOffer([method])).code, "permission/denied", method);
  }
  assert.equal(f.plane.createBotDshHandshake(true).offer(f.makeTaskOffer(["task/pending"])).t, "platform/task-challenge");

  // Bridge wiring: the plane gets taskExports only when the flag, task mode, and a FileService are all present.
  const dir = mkdtempSync(join(tmpdir(), "bridge-p4d-start-"));
  afterTaskHandles(t, () => rmSync(dir, { recursive: true, force: true }));
  for (const [config, withFiles, expected] of [
    [{ platformTaskDiscoveryEnabled: true }, true, false],
    [{ platformTaskDiscoveryEnabled: true, platformTaskExportsEnabled: true }, false, false],
    [{ platformTaskExportsEnabled: true }, true, false],
    [{ platformTaskDiscoveryEnabled: true, platformTaskExportsEnabled: true }, true, true],
  ]) {
    const b = new Bridge(
      { get: () => undefined, logger: { info() {}, warn() {}, error() {} } },
      { dataDir: dir, platformOrigin: "https://gateway.bot-dsh.example.com", platformId: issuer, platformControlEnabled: false, ...config },
      {
        transport: { origin: "https://gateway.bot-dsh.example.com", async send() { return { status: 503, text: "{}", headers: {}, json: () => ({}) }; } },
        now: () => f.now,
      },
    );
    b.hostId = f.hostId;
    b.hostName = "P4D-Host";
    b.hostIdentity = { publicKey: f.host.raw, privateKey: f.host.privateKey.export({ type: "pkcs8", format: "der" }) };
    if (withFiles) b.files = host.files;
    const plane = await b.startPlatformPlane();
    t.after(() => plane?.stop());
    assert.equal(plane?.taskExports, expected, JSON.stringify({ config, withFiles }));
  }
});

test("registration advertises export methods and an HTTP 400 drops every optional read method, then recovers", async (t) => {
  const f = await createTaskPlaneFixture(t, { taskInteractions: true, taskExports: true });
  const bodies = [];
  let gatewaySupportsOptional = false;
  f.plane.control.registerHost = async (req) => {
    bodies.push(req);
    if (!gatewaySupportsOptional && req.botTaskCapabilities?.some((m) => BOT_TASK_OPTIONAL_METHODS.includes(m))) {
      throw new Error('control: host registration failed (400) {"error":"request/invalid"}');
    }
    return { approval: "approved", hostId: f.hostId };
  };
  assert.equal((await f.plane.registerHost()).approval, "approved");
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[0].botTaskCapabilities, ["task/discover", "task/pending", ...EXPORT_METHODS]);
  assert.deepEqual(bodies[1].botTaskCapabilities, ["task/discover"]);
  for (const method of ["task/pending", ...EXPORT_METHODS]) {
    assert.equal(f.plane.createBotDshHandshake(true).offer(f.makeTaskOffer([method])).code, "permission/denied", method);
  }
  assert.equal(f.plane.createBotDshHandshake(true).offer(f.makeTaskOffer(["task/discover"])).t, "platform/task-challenge");

  gatewaySupportsOptional = true;
  await f.plane.registerHost();
  assert.deepEqual(bodies[2].botTaskCapabilities, ["task/discover", "task/pending", ...EXPORT_METHODS]);
  for (const method of ["task/pending", ...EXPORT_METHODS]) {
    assert.equal(f.plane.createBotDshHandshake(true).offer(f.makeTaskOffer([method])).t, "platform/task-challenge", method);
  }
  assert.equal(f.plane.createBotDshHandshake(true).offer(f.makeTaskOffer(EXPORT_METHODS)).code, "permission/denied", "compound lease");
  for (const write of ["task/bind", "task/submit", "task/status", "task/context/put"]) {
    assert.equal(f.plane.createBotDshHandshake(true).offer(f.makeTaskOffer([write])).code, "permission/denied", write);
  }

  // Exports alone (no pending manager) still advertise and fall back the same way.
  const solo = await createTaskPlaneFixture(t, { taskDiscovery: false, taskInteractions: false, taskExports: true });
  const soloBodies = [];
  solo.plane.control.registerHost = async (req) => {
    soloBodies.push(req);
    if (req.botTaskCapabilities?.includes("task/export/list")) throw Object.assign(new Error("bad"), { status: 400 });
    return { approval: "approved", hostId: solo.hostId };
  };
  await solo.plane.registerHost();
  assert.deepEqual(soloBodies[0].botTaskCapabilities, EXPORT_METHODS);
  assert.equal("botTaskCapabilities" in soloBodies[1], false);
  assert.equal("botTaskEndpoint" in soloBodies[1], false);
});

test("TLS /mobile/bot-v2 export list and a full 128 KiB chunk fit the wire with taskWrites=false", { timeout: 10_000 }, async (t) => {
  const f = await createTaskPlaneFixture(t);
  const { host, big } = standardHost();
  const bridge = createExportBridge(f, host);
  const listSocket = await openTaskSocket(t, f, (scope, frame) => {
    assert.equal(scope.taskWrites, false);
    return bridge.handleTaskRequest(scope, frame);
  }, f.makeTaskOffer(["task/export/list"]));
  const listed = await rpc(listSocket, "task/export/list", listArgs(f));
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.deepEqual(parseBotTaskExportListResponse(listed.value), listed.value);
  const wrong = await rpc(listSocket, "task/export/chunk", chunkArgs(f));
  assert.equal(wrong.error.code, "permission/denied", "list lease cannot read chunks");

  const chunkSocket = await openTaskSocket(t, f, (scope, frame) => bridge.handleTaskRequest(scope, frame), f.makeTaskOffer(["task/export/chunk"]));
  const first = await rpc(chunkSocket, "task/export/chunk", chunkArgs(f, { source: { seq: 42, index: 10 }, sourceVersion: "r1" }));
  assert.equal(first.ok, true, JSON.stringify(first).slice(0, 300));
  assert.equal(first.value.length, BOT_TASK_EXPORT_CHUNK_BYTES);
  assert.deepEqual(Buffer.from(first.value.data, "base64"), big.subarray(0, BOT_TASK_EXPORT_CHUNK_BYTES));
  const conflict = await rpc(chunkSocket, "task/export/chunk", chunkArgs(f, { sourceVersion: "stale" }));
  assert.equal(conflict.error.code, "file/conflict");
  assert.equal(JSON.stringify(conflict).includes("/work"), false);
  const pending = await rpc(chunkSocket, "task/pending", listArgs(f));
  assert.equal(pending.error.code, "permission/denied");

  // Zero-byte file over the wire.
  const empty = await rpc(chunkSocket, "task/export/chunk", chunkArgs(f, { source: { seq: 42, index: 11 }, sourceVersion: "z1", length: 1 }));
  assert.equal(empty.ok, true, JSON.stringify(empty));
  assert.deepEqual(parseBotTaskExportChunkResponse(empty.value), empty.value);
  assert.equal(empty.value.digest, createHash("sha256").digest("hex"));

  // The v2 res-error frame carries the BridgeError code unchanged and no host details.
  const wireError = async (patch) => {
    const res = await rpc(chunkSocket, "task/export/chunk", chunkArgs(f, patch));
    assert.equal(res.ok, false, JSON.stringify(patch));
    assert.equal("details" in res.error, false, JSON.stringify(res.error));
    assert.equal(JSON.stringify(res).includes("/work"), false);
    return res.error.code;
  };
  host.setReadHook((target, range) => {
    if (target.path === "/work/report.md" && range.length === BOT_TASK_EXPORT_CHUNK_BYTES) host.disk.get(target.path).version = "r9";
  });
  assert.equal(await wireError({ source: { seq: 42, index: 10 }, sourceVersion: "r1" }), "file/conflict", "mid-read drift");
  host.setReadHook(undefined);
  assert.equal(await wireError({ source: { seq: 42, index: 7 }, sourceVersion: "m1" }), "file/not-found");
  assert.equal(await wireError({ source: { seq: 99, index: 0 } }), "file/not-found");
  assert.equal(await wireError({ source: { seq: 42, index: 6 }, sourceVersion: "b1" }), "file/too-large");
  assert.equal(await wireError({ source: { seq: 42, index: 1 }, sourceVersion: "e1" }), "file/not-found", "type_denied");
  assert.equal(await wireError({ source: { seq: 40, index: 0 }, sourceVersion: "v7" }), "file/not-found", "out_of_workspace");
  assert.equal(await wireError({ offset: 28 }), "protocol/args-invalid", "offset past eof");
});

// ---------------------------------------------------------------------------
// P4-D review fixes
// ---------------------------------------------------------------------------

/** Real CordisTaskHost with an adjustable trusted clock; binds task_1 to a fresh session in ws1. */
async function createCordisReadFixture(t, f) {
  const dir = mkdtempSync(join(tmpdir(), "bridge-p4d-cordis-"));
  afterTaskHandles(t, () => rmSync(dir, { recursive: true, force: true }));
  let now = f.now;
  let liveGrant = 8;
  const wsSessions = ["s_native"];
  const created = new Map();
  const host = new CordisTaskHost({
    host: taskContext(created),
    taskEnvironments, agents: () => new Map(wsSessions.map(id => [id, { status: "idle", inbox: { nextTurn: [], nextStep: [] } }])),
    dbPath: join(dir, "task-host.sqlite"),
    hostId: f.hostId,
    sessionController: {
      async create({ sessionId }) {
        wsSessions.push(sessionId);
        created.set(sessionId, { ...taskSession(sessionId), id: sessionId, seq: 0, snapshotEvents: () => [] });
        return { sessionId };
      },
      async prompt() { return { accepted: true }; },
      async cancel() { return { accepted: true }; },
    },
    sessions: () => ({
      get: (sid) => created.get(sid) ?? (sid === "s_native" ? { id: sid, seq: 0, snapshotEvents: () => [] } : undefined),
      async flush(session) { return created.get(session.id) === session; },
    }),
    workspaceRegistry: () => taskRegistry([taskWorkspace('ws1',wsSessions)]),
    authorityReady: () => true,
    time: () => ({ now, trusted: true }),
    grant: (acc, node) => (acc === f.actor.accountId && node === f.actor.nodeId ? liveGrant : undefined),
    controlPollAgeMs: () => 50,
  });
  t.after(() => host.close());
  await host.recover();
  const payload = { scope: f.actor, target: { ...coordinates, hostId: f.hostId, workspaceId: "ws1", grantEpoch: 8 }, actions: ["inspect"], expiresAt: f.now + 300_000 };
  const command = {
    platformId: f.actor.platformId, accountId: f.actor.accountId, nodeId: f.actor.nodeId, botId: f.actor.botId, spaceId: f.actor.spaceId,
    hostId: f.hostId, taskId: "task_1", commandId: "cmd_bind_p4d", kind: "bind", revision: 0, payloadDigest: taskHash(payload),
  };
  const bound = await host.run(command, payload, false, () => {}, f.actor);
  assert.ok(bound.sessionId);
  return {
    host,
    sessionId: bound.sessionId,
    wsSessions,
    setNow(v) { now = v; },
    revokeGrant() { liveGrant = undefined; },
  };
}

test("read methods outlive the 5-minute route expiry on a real CordisTaskHost; gone targets are dsh/target-changed, revoked roots permission/denied", async (t) => {
  const f = await createTaskPlaneFixture(t);
  const c = await createCordisReadFixture(t, f);
  const sid = c.sessionId;
  const host = createHostFiles({ declarations: { 42: ["design.md"] }, sessions: [{ sessionId: sid, cwd: "/work" }] });
  host.put("/work/design.md", "# Design\n", "v1");

  const pending = new PendingManager({
    activeAgent: id => ({id,session:{id}}),
    owner: { respond: async () => ({ ok: true }) },
    userQuestions: { answer: () => true },
    sessions: { projections: async () => ({ kind: "sequenced", asOfSeq: 1, values: { userQuestions: { active: [], settled: [] } } }), resolveAgent: async () => ({ id: sid }), page: async () => ({ records: [], hasMore: false }) },
    broadcast: () => {}, sendTo: () => {}, log: () => {}, now: () => f.now,
  });
  t.after(() => pending.dispose());
  const bridge = new Bridge({ get: () => undefined }, { platformTaskExportsEnabled: true }, { taskWrites: false, now: () => f.now });
  bridge.files = host.files;
  bridge.workspaces = taskReadWorkspaces;
  bridge.cordisTaskHost = c.host;
  bridge.pending = pending;

  const args = (method, patch = {}) => method === "task/export/chunk"
    ? chunkArgs(f, { sessionId: sid, source: { seq: 42, index: 0 }, sourceVersion: "v1", ...patch })
    : listArgs(f, { sessionId: sid, ...patch });
  const call = (method, patch) => directCall(f, bridge, method, args(method, patch));
  const all = ["task/pending", "task/export/list", "task/export/chunk"];

  for (const method of all) assert.equal((await call(method)).ok, true, method);

  // Ten minutes later: past the bind expiresAt (now + 5 min). The write gate is closed, read methods still work.
  c.setNow(f.now + 10 * 60_000);
  assert.equal(c.host.isTaskSessionBound(f.actor, "task_1", sid), false, "write gate keeps the route expiry");
  assert.equal(c.host.taskSessionReadState(f.actor, "task_1", sid), "readable");
  for (const method of all) {
    const res = await call(method);
    assert.equal(res.ok, true, method);
  }
  const late = await call("task/export/chunk");
  assert.equal(late.value.digest, createHash("sha256").update("# Design\n").digest("hex"));

  // Unbound session and session moved out of its workspace: non-destructive dsh/target-changed.
  const gone = rejectedWith("dsh/target-changed");
  for (const method of all) {
    await assert.rejects(directCall(f, bridge, method, args(method, { sessionId: "s_never_bound" })), gone, method);
  }
  const idx = c.wsSessions.indexOf(sid);
  c.wsSessions.splice(idx, 1);
  for (const method of all) await assert.rejects(call(method), gone, method);
  c.wsSessions.push(sid);

  // Wrong task for a bound session is a real authority failure.
  const otherTask = { taskId: "task_2" };
  await assert.rejects(
    directCall(f, bridge, "task/export/list", args("task/export/list", otherTask), { lease: f.makeTaskOffer(["task/export/list"], { taskId: "task_2" }).lease }),
    denied,
  );

  // Past the documented read window the binding is gone (not revoked).
  c.setNow(f.now + 300_000 + TASK_READ_WINDOW_MS);
  for (const method of all) await assert.rejects(call(method), gone, method);
  c.setNow(f.now + 10 * 60_000);

  // Grant revocation tombstones the root: permission/denied, and it stays denied.
  c.revokeGrant();
  for (const method of all) await assert.rejects(call(method), denied, method);
  await c.host.reconcileGrants();
  assert.equal(c.host.taskSessionReadState(f.actor, "task_1", sid), "denied");
  for (const method of all) await assert.rejects(call(method), denied, method);
});

test("symlink escape and sensitive directories are ineligible even though the fs reports in-workspace", async (t) => {
  const f = await createTaskPlaneFixture(t);
  const host = createHostFiles({
    declarations: { 42: ["link.md", "inside.md", ".ssh/notes.md", "repo/.git/HEAD.txt", "docs/.aws/report.md", "dirlink/escape.md", "alias.md", "ok/fine.md"] },
    links: { "/work/link.md": "/secret/creds.md", "/work/dirlink": "/secret", "/work/alias.md": "/work/.env", "/work/inside.md": "/work/ok/fine.md" },
  });
  host.put("/secret/creds.md", "SECRET", "s1");
  host.put("/secret/escape.md", "SECRET2", "s2");
  host.put("/work/.env", "TOKEN", "e1");
  host.put("/work/ok/fine.md", "fine", "f1");
  host.put("/work/.ssh/notes.md", "ssh", "h1");
  host.put("/work/repo/.git/HEAD.txt", "ref", "g1");
  host.put("/work/docs/.aws/report.md", "aws", "a1");
  const bridge = createExportBridge(f, host);
  const res = await directCall(f, bridge, "task/export/list", listArgs(f));
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.deepEqual(parseBotTaskExportListResponse(res.value), res.value);
  const reasons = Object.fromEntries(res.value.items.map((item) => [`${item.source.index}:${item.name}`, item.reason ?? "eligible"]));
  assert.deepEqual(reasons, {
    "0:link.md": "out_of_workspace",
    "1:inside.md": "eligible",
    "2:notes.md": "type_denied",
    "3:HEAD.txt": "type_denied",
    "4:report.md": "type_denied",
    "5:escape.md": "out_of_workspace",
    "6:alias.md": "type_denied",
    "7:fine.md": "eligible",
  });
  assert.equal(JSON.stringify(res.value).includes("secret"), false);
  for (const [index, version] of [[0, "s1"], [5, "s2"], [2, "h1"], [6, "e1"]]) {
    await assert.rejects(
      directCall(f, bridge, "task/export/chunk", chunkArgs(f, { source: { seq: 42, index }, sourceVersion: version })),
      rejectedWith("file/not-found"),
      String(index),
    );
  }
  const okChunk = await directCall(f, bridge, "task/export/chunk", chunkArgs(f, { source: { seq: 42, index: 1 }, sourceVersion: "f1" }));
  assert.equal(Buffer.from(okChunk.value.data, "base64").toString(), "fine");

  // A link created after listing is caught at chunk time.
  host.links["/work/ok/fine.md"] = "/secret/creds.md";
  host.put("/work/ok/fine.md", "fine", "f1");
  await assert.rejects(
    directCall(f, bridge, "task/export/chunk", chunkArgs(f, { source: { seq: 42, index: 7 }, sourceVersion: "f1" })),
    rejectedWith("file/not-found"),
  );
});

test("host work is bounded: one workspace lookup per list/chunk, streamed digest, and cached eof digest on retry", async (t) => {
  const f = await createTaskPlaneFixture(t);
  const { host, big } = standardHost();
  const bridge = createExportBridge(f, host);

  const before = { ...host.counts };
  await directCall(f, bridge, "task/export/list", listArgs(f));
  assert.equal(host.counts.roots - before.roots, 1, "list resolves the workspace once");
  assert.equal(host.counts.reads - before.reads, 0, "list never reads file bytes");

  const source = { seq: 42, index: 10 };
  const lastOffset = BOT_TASK_EXPORT_CHUNK_BYTES * 2;
  const c0 = { ...host.counts };
  const mid = await directCall(f, bridge, "task/export/chunk", chunkArgs(f, { source, sourceVersion: "r1", offset: 0 }));
  assert.equal(mid.value.eof, false);
  assert.equal(host.counts.roots - c0.roots, 1, "chunk resolves the workspace once");
  assert.equal(host.counts.pages - c0.pages, 1, "chunk reads the declaration once");
  assert.equal(host.counts.reads - c0.reads, 1, "non-eof chunk reads one window");

  const c1 = { ...host.counts };
  const eof = await directCall(f, bridge, "task/export/chunk", chunkArgs(f, { source, sourceVersion: "r1", offset: lastOffset }));
  assert.equal(eof.value.eof, true);
  assert.equal(eof.value.digest, createHash("sha256").update(big).digest("hex"));
  assert.equal(host.counts.reads - c1.reads, 1 + 3, "eof = one window + one streamed pass of 3 windows");
  assert.equal(host.counts.roots - c1.roots, 1);

  const c2 = { ...host.counts };
  const retry = await directCall(f, bridge, "task/export/chunk", chunkArgs(f, { source, sourceVersion: "r1", offset: lastOffset }));
  assert.equal(retry.value.digest, eof.value.digest);
  assert.equal(host.counts.reads - c2.reads, 1, "retried eof chunk uses the cached digest");

  // A new version is never served from the cache.
  host.put("/work/report.md", randomBytes(big.length), "r2");
  await assert.rejects(
    directCall(f, bridge, "task/export/chunk", chunkArgs(f, { source, sourceVersion: "r1", offset: lastOffset })),
    rejectedWith("file/conflict"),
  );
});

test("one task/export/chunk lease serves sequential chunk frames; recheck runs per frame and a revoke between frames closes the connection", { timeout: 10_000 }, async (t) => {
  const f = await createTaskPlaneFixture(t);
  const { host, big } = standardHost();
  const bridge = createExportBridge(f, host);
  let frames = 0;
  const socket = await openTaskSocket(t, f, (scope, frame) => {
    frames++;
    return bridge.handleTaskRequest(scope, frame);
  }, f.makeTaskOffer(["task/export/chunk"]));

  const parts = [];
  let offset = 0;
  let digest;
  for (let i = 0; i < 3; i++) {
    const res = await rpc(socket, "task/export/chunk", chunkArgs(f, { source: { seq: 42, index: 10 }, sourceVersion: "r1", offset }));
    assert.equal(res.ok, true, `frame ${i}`);
    parts.push(Buffer.from(res.value.data, "base64"));
    offset += res.value.length;
    digest = res.value.digest;
  }
  assert.equal(frames, 3);
  assert.deepEqual(Buffer.concat(parts), big);
  assert.equal(digest, createHash("sha256").update(big).digest("hex"));
  // A fourth frame on the same lease still works (small file).
  assert.equal((await rpc(socket, "task/export/chunk", chunkArgs(f))).ok, true);

  // Per-frame recheck: a non-export method on the chunk lease is refused without closing the socket.
  assert.equal((await rpc(socket, "task/export/list", listArgs(f))).error.code, "permission/denied");

  // Revoke the grant between frames: the connection closes with the revoked code and the next frame gets no reply.
  const closed = once(socket, "close");
  f.install((policy) => ({ ...policy, botHostGrants: [] }));
  const [code] = await closed;
  assert.equal(code, CLOSE_CODES.revoked);
  assert.equal(frames, 5, "no request reached the handler after revocation");

  // A list-lease connection that sends a chunk frame is refused.
  f.install();
  const listSocket = await openTaskSocket(t, f, (scope, frame) => bridge.handleTaskRequest(scope, frame), f.makeTaskOffer(["task/export/list"]));
  const refused = await rpc(listSocket, "task/export/chunk", chunkArgs(f));
  assert.equal(refused.ok, false);
  assert.equal(refused.error.code, "permission/denied");
});
