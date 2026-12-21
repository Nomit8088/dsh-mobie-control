import assert from "node:assert/strict";
import { createHash, randomBytes, sign, verify } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { WebSocket } from "ws";
import { CoordLedger } from "../lib/coord-ledger.js";
import { BotThreadStore } from "../lib/thread-store.js";
import {
  BOT_CAP_CORE,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_MANAGED_SKILLS,
  BOT_CAP_SKILLS,
  BOT_CAP_TASKS,
  BOT_CAP_TASKS_VIEW,
  BOT_CAP_TASK_FILES,
  BOT_CAP_TASK_INTERACTIONS,
  BOT_CAP_THREADS,
  BOT_TASK_EXPORT_CHUNK_BYTES,
  BOT_TASK_PATH,
  BotError,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  PLATFORM_BOT_NODE_TASK_LEASES_PATH,
  b64urlEncode,
  botMainThreadId,
  botTaskProofSigningBytes,
  botTaskSigningBytes,
  computeBotBindingId,
  encodeBotFrame,
  parseBotContextV1,
  parseBotServerFrame,
  parseBotTaskFileChangeResponse,
  parseBotTaskFileExportsResponse,
  parseBotTaskFileListResponse,
  parseBotTaskFileReadResponse,
  parseBotTaskFileSnapshotResponse,
  parseBotTaskGetResponse,
  parseBotTaskHello,
  parseBotTaskOffer,
  trustKeyWindows,
} from "@dsh-mobile/protocol";
import { taskHash } from "@dsh-mobile/protocol/task-journal";
import {
  BotAdmissionController,
  BotAppHandshakeClient,
  BotLedger,
  BotPlatformSync,
  BotWssServer,
  createBotRuntimeServer,
  generateBotEd25519KeyPair,
  nodeSha256Hex,
  projectUserBotDescriptor,
  signBotEnvelope,
} from "../lib/index.js";
import { BotDshDispatch } from "../lib/dsh-dispatch.js";
import { createDshTaskExportReader, createDshTaskPendingReader } from "../lib/dsh-task-call.js";
import { ALL_DSH_TASK_ACTIONS, dshTaskActions, validateBotRuntimeConfig } from "../lib/config.js";
import { TaskService } from "../lib/task-service.js";
import { TaskFileStore, createTaskFileAuthorityCheck } from "../lib/task-files.js";
import { botKid, botTrustState } from "./trust-helper.mjs";

const VIEW_CAPS = [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_SKILLS, BOT_CAP_MANAGED_SKILLS, BOT_CAP_DSH_DISPATCH, BOT_CAP_TASKS, BOT_CAP_TASKS_VIEW];
const FILE_CAPS = [...VIEW_CAPS, BOT_CAP_TASK_INTERACTIONS, BOT_CAP_TASK_FILES];
const sha = buf => createHash("sha256").update(buf).digest("hex");

// ---------------------------------------------------------------------------
// Fake Bridge export host: declared files by (seq,index), versions, and fault injection.
// ---------------------------------------------------------------------------
function createFakeExportHost() {
  const files = new Map();
  const calls = { list: 0, chunk: 0 };
  const hooks = { beforeChunk: null, listItems: null };
  const host = {
    files, calls, hooks,
    put(seq, index, name, content, version = "v1", mime = "text/markdown") {
      files.set(`${seq}:${index}`, { seq, index, name, content: Buffer.from(content), version, mime });
    },
    reader(target) {
      return {
        async list(t) {
          calls.list++;
          const items = hooks.listItems ? hooks.listItems() : [...files.values()].map(f => ({
            source: { seq: f.seq, index: f.index }, sourceVersion: f.version, name: f.name, bytes: f.content.length, mime: f.mime, eligible: true,
          }));
          return { taskId: t.taskId, sessionId: t.sessionId, truncated: false, items };
        },
        async chunk(t, req) {
          calls.chunk++;
          await hooks.beforeChunk?.(req, calls.chunk);
          const f = files.get(`${req.source.seq}:${req.source.index}`);
          if (!f) throw Object.assign(new Error("absent"), { code: "file/not-found" });
          const data = f.content.subarray(req.offset, req.offset + req.length);
          const eof = req.offset + data.length === f.content.length;
          return {
            source: req.source, sourceVersion: f.version, offset: req.offset, length: data.length, bytes: f.content.length,
            data: data.toString("base64"), eof, ...(eof ? { digest: f.digestOverride ?? sha(f.content) } : {}),
          };
        },
      };
    },
  };
  return host;
}

// ---------------------------------------------------------------------------
// Direct store fixture (TaskService + TaskFileStore on one in-memory DB).
// ---------------------------------------------------------------------------
async function createStoreFixture(t, { quotaBytes, retentionMs, responseWaitMs, hostId: hostIdOpt, accountId = "acc_owner1" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bot-p4d-store-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const clock = { time: 1_000_000 };
  const tasks = new TaskService({ db, now: () => clock.time });
  const store = new TaskFileStore({ db, tasks, dataDir: dir, now: () => clock.time, quotaBytes, retentionMs, responseWaitMs });
  t.after(() => store.close());
  const hostId = hostIdOpt ?? "h_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const mkScope = (over = {}) => ({
    platformId: "plat_p4d", nodeId: "bn_0123456789abcdef0123456789abcdef", accountId, botId: "bot_p4d",
    spaceId: "space_dev1", threadId: `main:bot_p4d:${accountId}`, deviceId: "d_0123456789abcdef0123456789abcdef",
    deviceEpoch: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1, ...over,
  });
  const scope = mkScope();
  const hostState = { grantEpoch: 5, switchRevision: 1, online: true, allowed: true };
  const resolveHost = id => id === hostId && hostState.allowed
    ? { grantEpoch: hostState.grantEpoch, switchRevision: hostState.switchRevision, online: hostState.online } : null;
  const fake = createFakeExportHost();
  const access = { allowed: true };

  const seedTask = async (actor = scope, sessionId = "sess_a1") => {
    const messages = new Map([["m1", { messageId: "m1", threadId: actor.threadId, spaceId: actor.spaceId, sourceRevision: 1, source: "human", text: "Write design doc." }]]);
    const candidate = {
      hostId, projectId: "proj", workspaceId: "ws", versionFamily: "4.5.x", ...(sessionId ? { sessionId } : {}), title: "WS",
      registered: true, archived: false, online: true, environmentRevision: 1, catalogRevision: 1, grantEpoch: 5, policyRevision: 1,
      switchRevision: 1, enforceableActions: ["inspect"], connectorRevisions: {}, skillIds: [],
    };
    const sources = {
      assertAccess() {}, async readMessage(id) { return messages.get(id) ?? null; },
      matchesSnapshot: () => true, async discover() { return [candidate]; },
    };
    const r = await tasks.handle(actor, "bot/task/resolve", { hostId, messageIds: ["m1"] }, sources);
    const b = await tasks.handle(actor, "bot/task/context/build", { operationId: `b${randomBytes(3).toString("hex")}`, routeId: r.routes[0].routeId, messageIds: ["m1"] }, sources);
    const p = await tasks.handle(actor, "bot/task/prepare", { operationId: `p${randomBytes(3).toString("hex")}`, routeId: r.routes[0].routeId, contextId: b.contextId, actions: ["inspect"] }, sources);
    await tasks.handle(actor, "bot/task/confirm", { operationId: `c${randomBytes(3).toString("hex")}`, taskId: p.taskId, previewId: p.previewId, digest: p.digest, decision: "allow" }, sources);
    return p.taskId;
  };

  const ctx = (actor = scope, over = {}) => ({
    scope: actor,
    assertAccess: () => { if (!access.allowed) throw Object.assign(new Error("revoked"), { name: "BotError", code: "permission/denied" }); },
    resolveHost,
    createReader: (authorize, signal) => fake.reader(),
    ...over,
  });

  const exportsFor = async (taskId, actor = scope) => store.exports(ctx(actor), taskId);
  const snapshotOf = async (taskId, name, actor = scope) => {
    const ex = await exportsFor(taskId, actor);
    const item = ex.items.find(i => i.name === name);
    assert.ok(item, `export ${name}`);
    return store.snapshot(ctx(actor), taskId, item.exportId);
  };
  const readAll = async (file, actor = scope) => {
    const parts = [];
    let offset = 0;
    for (;;) {
      const r = await store.read(ctx(actor), { snapshotId: file.snapshotId, digest: file.digest, offset, length: 128 * 1024 });
      assert.ok(parseBotTaskFileReadResponse(r));
      parts.push(Buffer.from(r.data, "base64"));
      offset += r.length;
      if (r.eof) break;
    }
    return Buffer.concat(parts);
  };
  const dirFiles = sub => existsSync(join(dir, "task-files", sub)) ? readdirSync(join(dir, "task-files", sub)) : [];
  return { db, dir, clock, tasks, store, scope, mkScope, hostId, hostState, fake, access, seedTask, ctx, exportsFor, snapshotOf, readAll, dirFiles };
}

test("P4-D store: ready snapshot is readable while the host is offline; chunks are verified; bot/task/get-style files view", async t => {
  const f = await createStoreFixture(t);
  const taskId = await f.seedTask();
  const body = randomBytes(300 * 1024); // 3 chunks
  f.fake.put(42, 0, "design.md", body, "v1");
  f.fake.put(42, 1, "notes.txt", "short", "v7", "text/plain");

  const ex = await f.exportsFor(taskId);
  assert.ok(parseBotTaskFileExportsResponse(ex));
  assert.equal(ex.items.length, 2);
  assert.ok(ex.items.every(i => /^fx_[0-9a-f]{64}$/.test(i.exportId)), "exportId is an opaque node token");
  assert.equal(JSON.stringify(ex).includes("seq"), false, "coordinates never reach the App");

  const snap = await f.snapshotOf(taskId, "design.md");
  assert.ok(parseBotTaskFileSnapshotResponse(snap));
  assert.equal(snap.file.state, "ready");
  assert.equal(snap.file.digest, sha(body));
  assert.equal(snap.file.bytes, body.length);
  assert.equal(snap.file.pinned, false);
  assert.equal(snap.file.expiresAt, f.clock.time + 90 * 24 * 3600_000);
  assert.equal(f.fake.calls.chunk, 3);
  assert.deepEqual(f.dirFiles("staging"), [], "no staging leftovers");

  // Host goes offline: exports refuse, read still works from the node copy.
  f.hostState.online = false;
  await assert.rejects(f.exportsFor(taskId), { code: "dsh/host-offline" });
  const chunkCalls = f.fake.calls.chunk;
  assert.deepEqual(await f.readAll(snap.file), body);
  assert.equal(f.fake.calls.chunk, chunkCalls, "reads never contact the host");

  // An offline snapshot attempt is recorded as failed(host_offline), not ready.
  const ex2 = await (async () => { f.hostState.online = true; const e = await f.exportsFor(taskId); f.hostState.online = false; return e; })();
  const notes = ex2.items.find(i => i.name === "notes.txt");
  const offlineSnap = await f.store.snapshot(f.ctx(), taskId, notes.exportId);
  assert.equal(offlineSnap.file.state, "failed");
  assert.equal(offlineSnap.file.reason, "host_offline");
  assert.equal(offlineSnap.file.digest, undefined);

  const files = f.store.filesForTask(f.scope, taskId, id => ({ grantEpoch: 5, switchRevision: 1 }));
  assert.equal(files.length, 2);
  assert.ok(files.some(x => x.snapshotId === snap.file.snapshotId && x.state === "ready"));
  // Exports now report the existing ready snapshot.
  f.hostState.online = true;
  const ex3 = await f.exportsFor(taskId);
  assert.equal(ex3.items.find(i => i.name === "design.md").snapshotId, snap.file.snapshotId);
});

test("P4-D store: mid-copy version change -> conflict(source_changed); no blob, not readable, no splicing; quota released", async t => {
  const f = await createStoreFixture(t);
  const taskId = await f.seedTask();
  const v1 = Buffer.alloc(200 * 1024, 0x61);
  const v2 = Buffer.alloc(200 * 1024, 0x62);
  f.fake.put(42, 0, "design.md", v1, "v1");
  const ex = await f.exportsFor(taskId);
  f.fake.hooks.beforeChunk = (req, n) => { if (n === 2) f.fake.put(42, 0, "design.md", v2, "v2"); };
  const snap = await f.store.snapshot(f.ctx(), taskId, ex.items[0].exportId);
  assert.equal(snap.file.state, "conflict");
  assert.equal(snap.file.reason, "source_changed");
  assert.equal(snap.file.digest, undefined);
  assert.deepEqual(f.dirFiles("blobs"), []);
  assert.deepEqual(f.dirFiles("staging"), []);
  assert.equal(f.store.usage(f.scope.accountId, f.scope.botId, f.scope.spaceId), 0);
  await assert.rejects(f.store.read(f.ctx(), { snapshotId: snap.file.snapshotId, digest: sha(v1), offset: 0, length: 10 }), { code: "file/not-ready" });
  const listed = f.store.list(f.ctx(), { taskId });
  assert.ok(parseBotTaskFileListResponse(listed));
  assert.equal(listed.items.filter(i => i.state === "ready").length, 0, "nothing usable");

  // The new version snapshots cleanly with a different id; still no spliced content.
  f.fake.hooks.beforeChunk = null;
  const snap2 = await f.snapshotOf(taskId, "design.md");
  assert.equal(snap2.file.state, "ready");
  assert.notEqual(snap2.file.snapshotId, snap.file.snapshotId);
  assert.deepEqual(await f.readAll(snap2.file), v2);
});

test("P4-D store: revoke before the last chunk -> revoked, staging cleaned, quota released", async t => {
  const f = await createStoreFixture(t);
  const taskId = await f.seedTask();
  f.fake.put(42, 0, "design.md", randomBytes(300 * 1024), "v1");
  const ex = await f.exportsFor(taskId);
  let stagedSeen = 0;
  f.fake.hooks.beforeChunk = (req, n) => {
    if (n === 3) { stagedSeen = f.dirFiles("staging").length; f.hostState.grantEpoch = 6; }
  };
  const snap = await f.store.snapshot(f.ctx(), taskId, ex.items[0].exportId);
  assert.equal(stagedSeen, 1, "copy was staged before revocation");
  assert.equal(snap.file.state, "revoked");
  assert.equal(snap.file.reason, "revoked");
  assert.deepEqual(f.dirFiles("staging"), []);
  assert.deepEqual(f.dirFiles("blobs"), []);
  assert.equal(f.store.usage(f.scope.accountId, f.scope.botId, f.scope.spaceId), 0);
});

test("P4-D store: quota exhausted -> file/quota-exceeded and nothing published; digest mismatch -> failed", async t => {
  const f = await createStoreFixture(t, { quotaBytes: 1000 });
  const taskId = await f.seedTask();
  f.fake.put(42, 0, "a.md", Buffer.alloc(600, 1), "v1");
  f.fake.put(42, 1, "b.md", Buffer.alloc(600, 2), "v1");
  f.fake.put(42, 2, "c.md", Buffer.alloc(100, 3), "v1");
  const a = await f.snapshotOf(taskId, "a.md");
  assert.equal(a.file.state, "ready");
  const before = f.store.list(f.ctx(), { taskId }).items.length;
  const ex = await f.exportsFor(taskId);
  const chunkCalls = f.fake.calls.chunk;
  await assert.rejects(f.store.snapshot(f.ctx(), taskId, ex.items.find(i => i.name === "b.md").exportId), { code: "file/quota-exceeded" });
  assert.equal(f.fake.calls.chunk, chunkCalls, "no bytes copied over quota");
  assert.equal(f.store.list(f.ctx(), { taskId }).items.length, before, "no record for rejected snapshot");
  assert.deepEqual(f.dirFiles("staging"), []);

  // Digest mismatch: host reports a wrong eof digest.
  f.fake.files.get("42:2").digestOverride = "0".repeat(64);
  const c = await f.store.snapshot(f.ctx(), taskId, ex.items.find(i => i.name === "c.md").exportId);
  assert.equal(c.file.state, "failed");
  assert.equal(c.file.reason, "digest_mismatch");
  assert.equal(f.dirFiles("blobs").length, 1, "only a.md's blob exists");
  assert.equal(f.store.usage(f.scope.accountId, f.scope.botId, f.scope.spaceId), 600);
});

test("P4-D store: same version is idempotent; new version gets a new id and the old one stays readable", async t => {
  const f = await createStoreFixture(t);
  const taskId = await f.seedTask();
  f.fake.put(42, 0, "design.md", "first draft", "v1");
  const s1 = await f.snapshotOf(taskId, "design.md");
  const calls = f.fake.calls.chunk;
  const again = await f.snapshotOf(taskId, "design.md");
  assert.equal(again.file.snapshotId, s1.file.snapshotId);
  assert.equal(f.fake.calls.chunk, calls, "idempotent snapshot copies nothing");

  f.fake.put(42, 0, "design.md", "second draft, longer", "v2");
  const s2 = await f.snapshotOf(taskId, "design.md");
  assert.notEqual(s2.file.snapshotId, s1.file.snapshotId);
  assert.equal((await f.readAll(s1.file)).toString(), "first draft");
  assert.equal((await f.readAll(s2.file)).toString(), "second draft, longer");
  // Exports for the old version token map to the new version only.
  const ex = await f.exportsFor(taskId);
  assert.equal(ex.items[0].snapshotId, s2.file.snapshotId);
});

test("P4-D store: cross-bot / cross-space / cross-account snapshot probes -> file/not-found without the name", async t => {
  const f = await createStoreFixture(t);
  const taskId = await f.seedTask();
  f.fake.put(42, 0, "secret-plan.md", "classified", "v1");
  const snap = await f.snapshotOf(taskId, "secret-plan.md");
  for (const other of [
    f.mkScope({ botId: "bot_other", threadId: "main:bot_other:acc_owner1" }),
    f.mkScope({ spaceId: "space_other" }),
    f.mkScope({ accountId: "acc_other", threadId: "main:bot_p4d:acc_other" }),
  ]) {
    for (const op of [
      () => f.store.read(f.ctx(other), { snapshotId: snap.file.snapshotId, digest: snap.file.digest, offset: 0, length: 4 }),
      () => f.store.change(f.ctx(other), { snapshotId: snap.file.snapshotId, action: "delete" }),
    ]) {
      await assert.rejects(op(), err => err.code === "file/not-found" && !String(err.message).includes("secret-plan"));
    }
    assert.equal(f.store.list(f.ctx(other), {}).items.length, 0);
    await assert.rejects(f.store.exports(f.ctx(other), taskId), { code: "permission/denied" });
  }
  await assert.rejects(f.store.read(f.ctx(), { snapshotId: "fs_" + "0".repeat(32), digest: snap.file.digest, offset: 0, length: 4 }), { code: "file/not-found" });
  // Read requires the matching digest and a valid range.
  await assert.rejects(f.store.read(f.ctx(), { snapshotId: snap.file.snapshotId, digest: "f".repeat(64), offset: 0, length: 4 }), { code: "file/conflict" });
  await assert.rejects(f.store.read(f.ctx(), { snapshotId: snap.file.snapshotId, digest: snap.file.digest, offset: 10, length: 4 }), { code: "deliverable/invalid-range" });
  await assert.rejects(f.store.read(f.ctx(), { snapshotId: snap.file.snapshotId, digest: snap.file.digest, offset: 0, length: 128 * 1024 + 1 }), { code: "deliverable/invalid-range" });
  // Runtime access is re-checked on every read.
  f.access.allowed = false;
  await assert.rejects(f.store.read(f.ctx(), { snapshotId: snap.file.snapshotId, digest: snap.file.digest, offset: 0, length: 4 }), { code: "permission/denied" });
  f.access.allowed = true;
  // A dropped host grant blocks reads immediately (no name leak).
  f.hostState.grantEpoch = 9;
  await assert.rejects(f.store.read(f.ctx(), { snapshotId: snap.file.snapshotId, digest: snap.file.digest, offset: 0, length: 4 }), { code: "file/not-found" });
});

test("T10 归档恢复保留原任务引用，过期交付物不能重新读取或补传", async t => {
  const f = await createStoreFixture(t, { retentionMs: 1000 });
  const taskId = await f.seedTask();
  f.fake.put(42, 0, "draft.md", "fixture", "v1");
  const { file } = await f.snapshotOf(taskId, "draft.md");
  assert.equal((await f.readAll(file)).toString(), "fixture");
  const threads = new BotThreadStore(f.db);
  threads.ensureMainThread(f.scope.botId, f.scope.accountId, f.clock.time);
  const coord = new CoordLedger(f.db);
  const view = { ...f.scope, visible: row => row.auth.hostId === f.hostId };
  const sourceRef = JSON.stringify([taskId, "cmd", "req"]);
  const item = coord.start({ ...f.scope, sourceRef, route: "managed", requestId: "req", sourceMessageId: "m1",
    auth: { hostId: f.hostId, grantEpoch: 5, switchRevision: 1 } },
    { revision: 0, kind: "progress", summary: "已受理", at: f.clock.time, delivery: "accepted" },
    { title: "文档复核", maxPerBot: 10 });
  assert.ok(coord.append(item, { revision: 1, kind: "final", runId: "run", evidenceRef: "fixture", execution: "succeeded",
    summary: "隔离终态", at: f.clock.time }));
  const { goalId } = coord.row(item);
  const id = coord.topics.get(view, goalId).topicThreadId;
  const calls = { ...f.fake.calls };
  f.clock.time += 7 * 86_400_000;
  assert.equal(f.store.prune(), 1);
  await f.store.settle();
  const [candidate] = coord.topics.preview(view, f.clock.time);
  assert.ok(coord.topics.archive(view, candidate, f.clock.time));
  assert.ok(coord.topics.get(view, goalId).archived);
  assert.equal(coord.topics.update(view, id, { archived: false }, ++f.clock.time).threadId, id);
  assert.equal(coord.row(item).sourceRef, sourceRef);
  assert.equal(f.store.list(f.ctx(), { taskId }).items[0].state, "expired");
  await assert.rejects(f.readAll(file), { code: "file/not-ready" });
  assert.deepEqual(f.fake.calls, calls);
});

test("P4-D store: pin/unpin/delete; expiry prunes unpinned only; revocation marks revoked and deletes blobs", async t => {
  const f = await createStoreFixture(t, { retentionMs: 1000 });
  const taskId = await f.seedTask();
  f.fake.put(42, 0, "keep.md", "keep me", "v1");
  f.fake.put(42, 1, "drop.md", "drop me", "v1");
  f.fake.put(42, 2, "gone.md", "delete me", "v1");
  const keep = await f.snapshotOf(taskId, "keep.md");
  const drop = await f.snapshotOf(taskId, "drop.md");
  const gone = await f.snapshotOf(taskId, "gone.md");

  const pinned = await f.store.change(f.ctx(), { snapshotId: keep.file.snapshotId, action: "pin" });
  assert.ok(parseBotTaskFileChangeResponse(pinned));
  assert.deepEqual({ state: pinned.state, pinned: pinned.pinned }, { state: "ready", pinned: true });
  assert.ok(pinned.revision > 1);
  const unpinned = await f.store.change(f.ctx(), { snapshotId: keep.file.snapshotId, action: "unpin" });
  assert.equal(unpinned.pinned, false);
  await f.store.change(f.ctx(), { snapshotId: keep.file.snapshotId, action: "pin" });

  const del = await f.store.change(f.ctx(), { snapshotId: gone.file.snapshotId, action: "delete" });
  assert.equal(del.state, "deleted");
  await assert.rejects(f.store.read(f.ctx(), { snapshotId: gone.file.snapshotId, digest: gone.file.digest, offset: 0, length: 4 }), { code: "file/not-found" });
  assert.equal(f.dirFiles("blobs").length, 2);

  f.clock.time += 5_000;
  assert.equal(f.store.prune(), 1);
  await f.store.settle();
  const views = f.store.list(f.ctx(), { taskId }).items;
  assert.equal(views.find(v => v.snapshotId === drop.file.snapshotId).state, "expired");
  assert.equal(views.find(v => v.snapshotId === drop.file.snapshotId).reason, "expired");
  assert.equal(views.find(v => v.snapshotId === keep.file.snapshotId).state, "ready", "pinned survives expiry");
  assert.equal(f.dirFiles("blobs").length, 1);
  assert.equal((await f.readAll(keep.file)).toString(), "keep me");

  // Revocation (positive evidence) marks the scope revoked and deletes blobs; "unknown" never deletes.
  assert.equal(f.store.revokeUnauthorized(() => "unknown"), 0);
  assert.equal(f.store.revokeUnauthorized(s => s.grantEpoch === 5 ? "revoked" : "ok"), 1);
  await f.store.settle();
  assert.deepEqual(f.dirFiles("blobs"), []);
  const after = f.store.list(f.ctx(), { taskId }).items.find(v => v.snapshotId === keep.file.snapshotId);
  assert.equal(after.state, "revoked");
  await assert.rejects(f.store.read(f.ctx(), { snapshotId: keep.file.snapshotId, digest: keep.file.digest, offset: 0, length: 4 }), { code: "file/not-ready" });
  assert.equal(f.store.usage(f.scope.accountId, f.scope.botId, f.scope.spaceId), 0);
});

test("P4-D store: unbound task exports nothing; ineligible items map to file/type-denied and file/too-large", async t => {
  const f = await createStoreFixture(t);
  const unbound = await f.seedTask(f.scope, null);
  const empty = await f.exportsFor(unbound);
  assert.deepEqual(empty.items, []);
  assert.equal(f.fake.calls.list, 0, "unbound task never contacts the host");

  const taskId = await f.seedTask(f.mkScope({ threadId: "main:bot_p4d:acc_owner1" }), "sess_b2");
  f.fake.hooks.listItems = () => [
    { source: { seq: 1, index: 0 }, name: "secrets.env", bytes: 20, eligible: false, reason: "type_denied" },
    { source: { seq: 1, index: 1 }, name: "huge.pdf", bytes: 99, eligible: false, reason: "too_large" },
  ];
  const ex = await f.exportsFor(taskId);
  await assert.rejects(f.store.snapshot(f.ctx(), taskId, ex.items[0].exportId), { code: "file/type-denied" });
  await assert.rejects(f.store.snapshot(f.ctx(), taskId, ex.items[1].exportId), { code: "file/too-large" });
  await assert.rejects(f.store.snapshot(f.ctx(), taskId, "fx_" + "0".repeat(64)), { code: "file/not-found" });
});

test("P4-D store: a long copy answers `copying`, finishes in the background, and becomes readable", async t => {
  const f = await createStoreFixture(t, { responseWaitMs: 0 });
  const taskId = await f.seedTask();
  f.fake.put(42, 0, "slow.md", randomBytes(140 * 1024), "v1");
  let release;
  const gate = new Promise(r => { release = r; });
  f.fake.hooks.beforeChunk = async (_req, n) => { if (n === 1) await gate; };
  const snap = await f.snapshotOf(taskId, "slow.md");
  assert.equal(snap.file.state, "copying");
  await assert.rejects(f.store.read(f.ctx(), { snapshotId: snap.file.snapshotId, digest: "a".repeat(64), offset: 0, length: 1 }), { code: "file/not-ready" });
  // Concurrent request for the same version returns the in-flight snapshot.
  const dup = await f.snapshotOf(taskId, "slow.md");
  assert.equal(dup.file.snapshotId, snap.file.snapshotId);
  release();
  await f.store.waitForCopy(snap.file.snapshotId);
  const ready = f.store.list(f.ctx(), { taskId }).items.find(i => i.snapshotId === snap.file.snapshotId);
  assert.equal(ready.state, "ready");
});

test("P4-D production reader: createDshTaskExportReader speaks task/export/list|chunk with exact keys and no command", async t => {
  const issuer = "plat_p4d_prod";
  const nodeKeyPair = generateBotEd25519KeyPair();
  const hostKeyPair = generateBotEd25519KeyPair();
  const leafKeyPair = generateBotEd25519KeyPair();
  const nodeId = `bn_${nodeKeyPair.fingerprint.slice(0, 32)}`;
  const hostId = `h_${hostKeyPair.fingerprint.slice(0, 32)}`;
  const accountId = `acc_${b64urlEncode(randomBytes(16))}`;
  const now = 50_000;
  const dshLeafKey = { ...trustKeyWindows(0), kid: leafKeyPair.fingerprint, algorithm: "Ed25519", publicKey: leafKeyPair.publicKeyB64Url,
    domain: "dsh", purposes: ["bot-task-lease", "bot-task-directory"] };
  const keyset = { issuer, schemaVersion: 2, version: 1, root: { kid: hostKeyPair.fingerprint, publicKey: hostKeyPair.publicKeyB64Url },
    keys: [dshLeafKey], issuedAt: 0, expiresAt: now + 3_600_000, revokedKeys: [] };
  const endpoint = { tailnetEndpoint: `wss://host-prod.ts.net:8888${BOT_TASK_PATH}`, tlsSpkiSha256B64: "A".repeat(43) };
  const caps = ["task/discover", "task/pending", "task/export/list", "task/export/chunk"];
  const dir = { ...endpoint, schemaVersion: 1, accountId, hostId, nodeId, nodeKeyFingerprint: nodeKeyPair.fingerprint,
    hostPublicKey: hostKeyPair.publicKeyB64Url, authEpoch: { account: 1, host: 2, membership: 3, node: 1 }, botHostGrantEpoch: 5,
    policyRevision: 1, issuedAt: now, expiresAt: now + 25_000, capabilities: caps };
  const sync = new BotPlatformSync({ config: { platformId: issuer, nodeId }, ledger: { getKeyset: () => keyset }, nodeKeyPair, admission: {} });
  sync.getTrustedTime = () => ({ now, trusted: true, lastTrustedNow: now });
  const leases = [];
  sync.authenticatedNodeRequest = async ({ path, body, reauthorize }) => {
    reauthorize();
    const isLease = path === PLATFORM_BOT_NODE_TASK_LEASES_PATH;
    if (isLease) leases.push(body.requestedCaps);
    const unsigned = { schemaVersion: 1, issuer, kid: dshLeafKey.kid, ...(isLease
      ? { purpose: "bot-task-lease", audience: { kind: "host", hostId }, payload: { ...dir, leaseId: `lease_${b64urlEncode(randomBytes(16))}`,
        requestedCaps: body.requestedCaps, purpose: body.purpose, taskId: body.taskId, scopeDigest: body.scopeDigest } }
      : { purpose: "bot-task-directory", audience: { kind: "node", nodeId }, payload: dir }) };
    return { status: 200, body: { ...unsigned, signature: sign(null, botTaskSigningBytes(unsigned), leafKeyPair.privateKey).toString("base64url") } };
  };
  const content = Buffer.from("# design\n");
  const frames = [];
  const dial = async () => {
    const nonce = randomBytes(32).toString("base64url");
    let offerDigest, nextReply;
    return {
      send(text) {
        const frame = JSON.parse(text);
        if (parseBotTaskOffer(frame)) {
          offerDigest = nodeSha256Hex(Buffer.from(text));
          nextReply = { t: "platform/task-challenge", schemaVersion: 2, nonce,
            hostProof: sign(null, botTaskProofSigningBytes("host-proof", offerDigest, nonce), hostKeyPair.privateKey).toString("base64url") };
        } else if (parseBotTaskHello(frame)) {
          assert.ok(verify(null, botTaskProofSigningBytes("bot-node-proof", offerDigest, nonce), nodeKeyPair.publicKey, Buffer.from(frame.botNodeProof, "base64url")));
          nextReply = { t: "platform/task-accepted", schemaVersion: 2 };
        } else {
          frames.push(frame);
          assert.equal(Object.hasOwn(frame.args, "command"), false);
          if (frame.method === "task/export/list") {
            assert.equal(Object.keys(frame.args).sort().join(","), "bindingRevision,scope,sessionId,taskId");
            nextReply = { t: "res", id: frame.id, ok: true, value: { taskId: frame.args.taskId, sessionId: frame.args.sessionId, truncated: false,
              items: [{ source: { seq: 42, index: 0 }, sourceVersion: "v1", name: "design.md", bytes: content.length, mime: "text/markdown", eligible: true }] } };
          } else if (frame.args.sourceVersion !== "v1") {
            nextReply = { t: "res", id: frame.id, ok: false, error: { code: "file/conflict", message: "changed" } };
          } else {
            assert.equal(Object.keys(frame.args).sort().join(","), "bindingRevision,length,offset,scope,sessionId,source,sourceVersion,taskId");
            nextReply = { t: "res", id: frame.id, ok: true, value: { source: frame.args.source, sourceVersion: "v1", offset: 0,
              length: content.length, bytes: content.length, data: content.toString("base64"), eof: true, digest: sha(content) } };
          }
        }
      },
      async next() { return JSON.stringify(nextReply); },
      close() {},
    };
  };
  const scope = { platformId: issuer, nodeId, accountId, botId: "bot_x", spaceId: "space_x", threadId: "main:bot_x:acc",
    deviceId: "d_0123456789abcdef0123456789abcdef", deviceEpoch: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1 };
  const target = { taskId: "task_wire_1", hostId, sessionId: "sess_wire_1", bindingRevision: 2 };
  const reader = createDshTaskExportReader({ sync, nodeKeyPair, dial, scope, authorize: () => {}, signal: new AbortController().signal,
    resolveGrantEpoch: id => (id === hostId ? 5 : undefined) });
  const list = await reader.list(target);
  assert.equal(list.items[0].name, "design.md");
  const chunk = await reader.chunk(target, { source: { seq: 42, index: 0 }, sourceVersion: "v1", offset: 0, length: BOT_TASK_EXPORT_CHUNK_BYTES });
  assert.equal(Buffer.from(chunk.data, "base64").toString(), "# design\n");
  assert.deepEqual(leases, [["task/export/list"], ["task/export/chunk"]], "one lease per read method");
  await assert.rejects(reader.chunk(target, { source: { seq: 42, index: 0 }, sourceVersion: "v0", offset: 0, length: 16 }), { code: "file/conflict" });
  const noGrant = createDshTaskExportReader({ sync, nodeKeyPair, dial, scope, authorize: () => {}, signal: new AbortController().signal, resolveGrantEpoch: () => undefined });
  await assert.rejects(noGrant.list(target), { code: "permission/denied" });
});

// Mock Gateway directory/lease + Bridge v2 socket that accepts several sequential req frames per connection.
function createMockBridge({ clock, caps = ["task/discover", "task/pending", "task/export/list", "task/export/chunk"], onReq }) {
  const issuer = "plat_p4d_bridge";
  const nodeKeyPair = generateBotEd25519KeyPair();
  const hostKeyPair = generateBotEd25519KeyPair();
  const leafKeyPair = generateBotEd25519KeyPair();
  const nodeId = `bn_${nodeKeyPair.fingerprint.slice(0, 32)}`;
  const hostId = `h_${hostKeyPair.fingerprint.slice(0, 32)}`;
  const accountId = `acc_${b64urlEncode(randomBytes(16))}`;
  const dshLeafKey = { ...trustKeyWindows(0), kid: leafKeyPair.fingerprint, algorithm: "Ed25519", publicKey: leafKeyPair.publicKeyB64Url,
    domain: "dsh", purposes: ["bot-task-lease", "bot-task-directory"] };
  const keyset = { issuer, schemaVersion: 2, version: 1, root: { kid: hostKeyPair.fingerprint, publicKey: hostKeyPair.publicKeyB64Url },
    keys: [dshLeafKey], issuedAt: 0, expiresAt: clock.time + 86_400_000, revokedKeys: [] };
  const endpoint = { tailnetEndpoint: `wss://host-prod.ts.net:8888${BOT_TASK_PATH}`, tlsSpkiSha256B64: "A".repeat(43) };
  const stats = { directories: 0, leases: [], dials: 0, frames: 0 };
  const sync = new BotPlatformSync({ config: { platformId: issuer, nodeId }, ledger: { getKeyset: () => keyset }, nodeKeyPair, admission: {} });
  sync.getTrustedTime = () => ({ now: clock.time, trusted: true, lastTrustedNow: clock.time });
  sync.authenticatedNodeRequest = async ({ path, body, reauthorize }) => {
    reauthorize();
    const dir = { ...endpoint, schemaVersion: 1, accountId, hostId, nodeId, nodeKeyFingerprint: nodeKeyPair.fingerprint,
      hostPublicKey: hostKeyPair.publicKeyB64Url, authEpoch: { account: 1, host: 2, membership: 3, node: 1 }, botHostGrantEpoch: 5,
      policyRevision: 1, issuedAt: clock.time, expiresAt: clock.time + 25_000, capabilities: caps };
    const isLease = path === PLATFORM_BOT_NODE_TASK_LEASES_PATH;
    if (isLease) stats.leases.push(body.requestedCaps[0]); else stats.directories++;
    const unsigned = { schemaVersion: 1, issuer, kid: dshLeafKey.kid, ...(isLease
      ? { purpose: "bot-task-lease", audience: { kind: "host", hostId }, payload: { ...dir, leaseId: `lease_${b64urlEncode(randomBytes(16))}`,
        requestedCaps: body.requestedCaps, purpose: body.purpose, taskId: body.taskId, scopeDigest: body.scopeDigest } }
      : { purpose: "bot-task-directory", audience: { kind: "node", nodeId }, payload: dir }) };
    return { status: 200, body: { ...unsigned, signature: sign(null, botTaskSigningBytes(unsigned), leafKeyPair.privateKey).toString("base64url") } };
  };
  const dial = async () => {
    stats.dials++;
    const nonce = randomBytes(32).toString("base64url");
    let offerDigest, nextReply, broken = false;
    const conn = { requests: 0 };
    return {
      send(text) {
        const frame = JSON.parse(text);
        if (parseBotTaskOffer(frame)) {
          offerDigest = nodeSha256Hex(Buffer.from(text));
          nextReply = { t: "platform/task-challenge", schemaVersion: 2, nonce,
            hostProof: sign(null, botTaskProofSigningBytes("host-proof", offerDigest, nonce), hostKeyPair.privateKey).toString("base64url") };
        } else if (parseBotTaskHello(frame)) {
          assert.ok(verify(null, botTaskProofSigningBytes("bot-node-proof", offerDigest, nonce), nodeKeyPair.publicKey, Buffer.from(frame.botNodeProof, "base64url")));
          nextReply = { t: "platform/task-accepted", schemaVersion: 2 };
        } else {
          stats.frames++;
          conn.requests++;
          assert.equal(Object.hasOwn(frame.args, "command"), false);
          const out = onReq(frame, conn);
          if (out === "drop") { broken = true; return; }
          nextReply = out.error ? { t: "res", id: frame.id, ok: false, error: out.error } : { t: "res", id: frame.id, ok: true, value: out.value };
        }
      },
      async next() { if (broken) throw new Error("socket closed"); return JSON.stringify(nextReply); },
      close() {},
    };
  };
  return { sync, dial, nodeKeyPair, hostId, accountId, stats };
}

const chunkReply = (content, version) => frame => {
  if (frame.method === "task/export/list") {
    return { value: { taskId: frame.args.taskId, sessionId: frame.args.sessionId, truncated: false,
      items: [{ source: { seq: 42, index: 0 }, sourceVersion: version, name: "big.pdf", bytes: content.length, mime: "application/pdf", eligible: true }] } };
  }
  const { offset, length } = frame.args;
  const data = content.subarray(offset, offset + length);
  const eof = offset + data.length === content.length;
  return { value: { source: frame.args.source, sourceVersion: version, offset, length: data.length, bytes: content.length,
    data: data.toString("base64"), eof, ...(eof ? { digest: sha(content) } : {}) } };
};

test("P4-D P0-2: a 16 MiB (128-chunk) copy reuses one chunk lease; renewals only on socket loss or near expiry", async t => {
  const clock = { time: 1_000_000 };
  const content = randomBytes(16 * 1024 * 1024);
  const reply = chunkReply(content, "v1");
  let sent = 0;
  const bridge = createMockBridge({ clock, onReq: (frame, conn) => {
    if (frame.method === "task/export/chunk") {
      sent++;
      if (sent === 40) return "drop"; // forced renewal 1: socket lost mid-copy
      if (sent === 90) clock.time += 23_000; // forced renewal 2: lease within 3 s of expiry for the next chunk
    }
    return reply(frame, conn);
  } });
  const f = await createStoreFixture(t, { hostId: bridge.hostId, accountId: bridge.accountId });
  f.clock.time = clock.time;
  const taskId = await f.seedTask();
  const ctx = f.ctx(f.scope, { createReader: (authorize, signal) => createDshTaskExportReader({
    sync: bridge.sync, nodeKeyPair: bridge.nodeKeyPair, dial: bridge.dial, scope: f.scope, authorize, signal,
    resolveGrantEpoch: id => (id === bridge.hostId ? 5 : undefined) }) });
  const ex = await f.store.exports(ctx, taskId);
  const snap = await f.store.snapshot(ctx, taskId, ex.items[0].exportId);
  assert.equal(snap.file.state, "ready", JSON.stringify(snap));
  assert.equal(snap.file.digest, sha(content));
  const chunkLeases = bridge.stats.leases.filter(m => m === "task/export/chunk").length;
  assert.equal(chunkLeases, 3, `1 initial + 2 forced renewals, got ${chunkLeases}`);
  assert.equal(bridge.stats.leases.filter(m => m === "task/export/list").length, 1);
  assert.equal(bridge.stats.directories, 4);
  assert.equal(bridge.stats.dials, 4);
  assert.equal(sent, 129, "128 chunks + one re-request of the dropped chunk");
  assert.deepEqual(await f.readAll(snap.file), content);
});

test("P4-D P0-1: Bridge-side permission/denied or target-changed is non-destructive while local authority holds", async t => {
  const f = await createStoreFixture(t);
  const taskId = await f.seedTask();
  f.fake.put(42, 0, "keep.md", "kept", "v1");
  f.fake.put(42, 1, "deny.md", "denied", "v1");
  const keep = await f.snapshotOf(taskId, "keep.md");
  const ex = await f.exportsFor(taskId);
  for (const code of ["permission/denied", "dsh/target-changed"]) {
    f.fake.hooks.beforeChunk = () => { throw new BotError(code); };
    const snap = await f.store.snapshot(f.ctx(), taskId, ex.items.find(i => i.name === "deny.md").exportId);
    assert.equal(snap.file.state, "failed", code);
    assert.equal(snap.file.reason, "copy_failed", code);
  }
  f.fake.hooks.beforeChunk = null;
  const still = f.store.list(f.ctx(), { taskId }).items.find(i => i.snapshotId === keep.file.snapshotId);
  assert.equal(still.state, "ready", "other snapshots untouched");
  assert.equal((await f.readAll(keep.file)).toString(), "kept");
  // exports surfaces a Bridge denial as dsh/target-changed.
  const listDenied = { ...f.ctx(), createReader: () => ({ list: async () => { throw new BotError("permission/denied"); }, chunk: async () => { throw new Error("x"); } }) };
  await assert.rejects(f.store.exports(listDenied, taskId), { code: "dsh/target-changed" });
  // A local grant drop is still a revocation.
  f.fake.hooks.beforeChunk = () => { f.hostState.grantEpoch = 6; throw new BotError("permission/denied"); };
  f.fake.put(42, 1, "deny.md", "denied v2", "v2");
  const ex2 = await f.exportsFor(taskId);
  const revoked = await f.store.snapshot(f.ctx(), taskId, ex2.items.find(i => i.name === "deny.md").exportId);
  assert.equal(revoked.file.state, "revoked");
});

test("P4-D P0-1: pending-hint reader treats a Bridge permission/denied as unknown (null), not a revocation", async t => {
  const clock = { time: 1_000_000 };
  for (const code of ["permission/denied", "dsh/target-changed"]) {
    const bridge = createMockBridge({ clock, onReq: () => ({ error: { code, message: "binding mismatch" } }) });
    const scope = { platformId: "plat_p4d_bridge", nodeId: "bn_0123456789abcdef0123456789abcdef", accountId: bridge.accountId, botId: "bot_x",
      spaceId: "space_x", threadId: "main:bot_x:acc", deviceId: "d_0123456789abcdef0123456789abcdef", deviceEpoch: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1 };
    const reader = createDshTaskPendingReader({ sync: bridge.sync, nodeKeyPair: bridge.nodeKeyPair, dial: bridge.dial, scope,
      authorize: () => {}, signal: new AbortController().signal, resolveGrantEpoch: () => 5 });
    assert.equal(await reader({ taskId: "task_1", hostId: bridge.hostId, sessionId: "sess_1", bindingRevision: 2 }), null, code);
    // Local grant loss still throws.
    let grant = 5;
    const revokedReader = createDshTaskPendingReader({ sync: bridge.sync, nodeKeyPair: bridge.nodeKeyPair, dial: async (...a) => { grant++; return bridge.dial(...a); },
      scope, authorize: () => {}, signal: new AbortController().signal, resolveGrantEpoch: () => grant });
    await assert.rejects(revokedReader({ taskId: "task_1", hostId: bridge.hostId, sessionId: "sess_1", bindingRevision: 2 }), { code: "permission/denied" });
  }
});

test("P4-D concurrency caps: 2 copies per quota scope, 4 per node; excess gets retryable transport/rate-limited", async t => {
  const f = await createStoreFixture(t, { responseWaitMs: 0 });
  let release;
  const gate = new Promise(r => { release = r; });
  f.fake.hooks.beforeChunk = async () => { await gate; };
  for (let i = 0; i < 3; i++) f.fake.put(42, i, `f${i}.md`, `body ${i}`, "v1");
  const scopes = [f.scope, f.mkScope({ spaceId: "space_b" }), f.mkScope({ spaceId: "space_c" })];
  const tasks = [];
  for (const [i, s] of scopes.entries()) tasks.push(await f.seedTask(s, `sess_cap_${i}`));
  const started = [];
  for (const name of ["f0.md", "f1.md"]) started.push(await f.snapshotOf(tasks[0], name, scopes[0]));
  assert.ok(started.every(x => x.file.state === "copying"));
  await assert.rejects(f.snapshotOf(tasks[0], "f2.md", scopes[0]), err => err.code === "transport/rate-limited" && err.retryable === true);
  for (const name of ["f0.md", "f1.md"]) started.push(await f.snapshotOf(tasks[1], name, scopes[1]));
  await assert.rejects(f.snapshotOf(tasks[2], "f0.md", scopes[2]), { code: "transport/rate-limited" });
  release();
  for (const s of started) await f.store.waitForCopy(s.file.snapshotId);
  // Hold the newly admitted copy too. A zero response timeout can lose to a fast disk.
  const next = Promise.withResolvers();
  f.fake.hooks.beforeChunk = () => next.promise;
  let after;
  try {
    after = await f.snapshotOf(tasks[2], "f0.md", scopes[2]);
    assert.equal(after.file.state, "copying", "slot freed after copies finish");
  } finally { next.resolve(); }
  await f.store.waitForCopy(after.file.snapshotId);
  assert.equal(f.store.list(f.ctx(scopes[2]), {}).items[0].state, "ready");
});

test("P4-D restart: pending/copying rows become failed(copy_failed); a late copy never publishes", async t => {
  const f = await createStoreFixture(t, { responseWaitMs: 0 });
  const taskId = await f.seedTask();
  f.fake.put(42, 0, "slow.md", "late body", "v1");
  let release;
  const gate = new Promise(r => { release = r; });
  f.fake.hooks.beforeChunk = async () => { await gate; };
  const snap = await f.snapshotOf(taskId, "slow.md");
  assert.equal(snap.file.state, "copying");
  const restarted = new TaskFileStore({ db: f.db, tasks: f.tasks, dataDir: f.dir, now: () => f.clock.time });
  t.after(() => restarted.close());
  const row = restarted.list(f.ctx(), { taskId }).items.find(i => i.snapshotId === snap.file.snapshotId);
  assert.equal(row.state, "failed");
  assert.equal(row.reason, "copy_failed");
  release();
  await f.store.waitForCopy(snap.file.snapshotId);
  await f.store.settle();
  assert.equal(restarted.list(f.ctx(), { taskId }).items.find(i => i.snapshotId === snap.file.snapshotId).state, "failed");
  assert.deepEqual(f.dirFiles("blobs"), []);
  assert.equal(restarted.usage(f.scope.accountId, f.scope.botId, f.scope.spaceId), 0);
});

test("P4-D orphan reclaim: rows of an unreachable owner (new device epoch) are revoked and release quota", async t => {
  const f = await createStoreFixture(t, { quotaBytes: 100 });
  const taskId = await f.seedTask();
  f.fake.put(42, 0, "a.md", Buffer.alloc(80, 1), "v1");
  const a = await f.snapshotOf(taskId, "a.md");
  await f.store.change(f.ctx(), { snapshotId: a.file.snapshotId, action: "pin" });
  assert.equal(f.store.usage(f.scope.accountId, f.scope.botId, f.scope.spaceId), 80);
  // Same account/bot/space, re-registered device: the old owner can never be reached again.
  assert.equal(f.store.revokeUnauthorized(s => (s.deviceEpoch === 1 ? "revoked" : "ok")), 1);
  await f.store.settle();
  assert.equal(f.store.usage(f.scope.accountId, f.scope.botId, f.scope.spaceId), 0, "pinned orphan no longer holds quota");
  assert.deepEqual(f.dirFiles("blobs"), []);
});

// ---------------------------------------------------------------------------
// WSS fixture: real admission, transport gating, bot/task/get files, revocation hook.
// ---------------------------------------------------------------------------
function connectWs(url) {
  const ws = new WebSocket(url);
  const queue = [];
  const waiters = [];
  let closed = false;
  ws.on("message", raw => {
    const frame = parseBotServerFrame(raw.toString("utf8"));
    const idx = waiters.findIndex(w => w.predicate(frame));
    if (idx !== -1) { const [w] = waiters.splice(idx, 1); clearTimeout(w.timer); w.resolve(frame); } else queue.push(frame);
  });
  ws.on("close", () => { closed = true; for (const w of waiters.splice(0)) { clearTimeout(w.timer); w.reject(new Error("ws closed")); } });
  const open = new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
  let seq = 0;
  return {
    waitOpen: () => open,
    send: frame => ws.send(encodeBotFrame(frame)),
    waitForFrame(predicate, timeoutMs = 5_000) {
      const idx = queue.findIndex(predicate);
      if (idx !== -1) return Promise.resolve(queue.splice(idx, 1)[0]);
      if (closed) return Promise.reject(new Error("ws already closed"));
      return new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error("frame timeout")), timeoutMs); waiters.push({ predicate, resolve, reject, timer }); });
    },
    async handshake(client, caps) {
      this.send(client.createOffer(caps));
      const ch = await this.waitForFrame(f => f.t === "bot/challenge" || f.t === "bot/rejected");
      if (ch.t === "bot/rejected") return ch;
      const resp = client.respondToChallenge(ch);
      this.send(resp.hello);
      return this.waitForFrame(f => f.t === "bot/accepted" || f.t === "bot/rejected");
    },
    async rpc(method, args = {}) { const id = `r_${++seq}`; this.send({ t: "req", id, method, args }); return this.waitForFrame(f => f.t === "res" && f.id === id); },
    close() { if (!closed) ws.terminate(); },
  };
}

async function createWssFixture(t, { withStore = true, cachedOnline = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bot-p4d-wss-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const clock = { now: Date.now() };
  const gatewayKey = generateBotEd25519KeyPair();
  const nodeKey = generateBotEd25519KeyPair();
  const deviceKey = generateBotEd25519KeyPair();
  const platformId = "plat_p4d";
  const platformOrigin = "https://platform.example.com";
  const nodeId = "bn_0123456789abcdef0123456789abcdef";
  const botId = "bot_p4d";
  const accountId = `acc_${b64urlEncode(randomBytes(16))}`;
  const registrationId = `reg_${b64urlEncode(randomBytes(16))}`;
  const deviceId = "d_0123456789abcdef0123456789abcdef";
  const loginSessionId = `ls_${b64urlEncode(randomBytes(16))}`;
  const leaseId = `lease_${b64urlEncode(randomBytes(16))}`;
  const hostA = "h_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const spaceId = `space_${randomBytes(16).toString("hex")}`;
  const threadId = botMainThreadId(botId, accountId);
  const keyset = botTrustState(platformId, gatewayKey.publicKeyB64Url, clock.now).keyset;
  const authEpoch = { account: 1, node: 1, registration: 1, botGrant: 1 };
  const bindingId = computeBotBindingId({ platformId, platformOrigin, nodeId, botId, accountId, registrationId, deviceId, deviceKeyFingerprint: deviceKey.fingerprint }, nodeSha256Hex);
  const binding = { schemaVersion: 1, platformId, platformOrigin, nodeId, botId, accountId, registrationId, deviceId,
    deviceKeyFingerprint: deviceKey.fingerprint, bindingId, transport: "public-wss", socketUrl: "wss://bots.example.com/bot/v1",
    tlsSpkiSha256B64: null, nodePublicKey: nodeKey.publicKeyB64Url, nodeKeyFingerprint: nodeKey.fingerprint, definitionRevision: 1,
    grantEpoch: 1, leaseId, expiresAt: clock.now + 3_600_000 };
  const signedLease = signBotEnvelope({ schemaVersion: 1, purpose: "bot-lease", issuer: platformId, audience: { kind: "bot-node", nodeId },
    kid: botKid(gatewayKey.publicKeyB64Url), payload: { schemaVersion: 1, nodeId, botId, accountId, registrationId, deviceId, leaseId,
      loginSessionId, deviceKeyFingerprint: deviceKey.fingerprint, authEpoch, policyRevision: 1, issuedAt: clock.now - 1_000,
      expiresAt: clock.now + 3_600_000, loginAbsoluteExpiresAt: clock.now + 86_400_000 } }, gatewayKey.privateKey);
  let hostAGrant = 5;
  let policyRev = 1;
  const buildPolicy = () => signBotEnvelope({
    schemaVersion: 1, purpose: "bot-policy", issuer: platformId, audience: { kind: "bot-node", nodeId }, kid: botKid(gatewayKey.publicKeyB64Url),
    payload: {
      schemaVersion: 1, nodeId, policyRevision: policyRev++, nodeEpoch: 1, nodeStatus: "enabled", nodeApproval: "approved",
      issuedAt: clock.now - 1_000, expiresAt: clock.now + 3_600_000,
      bots: [{ botId, status: "enabled", definitionRevision: 1, allowedModels: ["mock/a"], capabilityPacks: ["core"] }],
      accountPolicies: [{ accountId, status: "enabled",
        permissions: { search: false, browser: false, schedules: false, connectors: false, dshDispatch: true },
        allowedModels: ["mock/a"], defaultModel: "mock/a", quotas: DEFAULT_BOT_ACCOUNT_QUOTAS, policyRevision: 1,
        dshHosts: hostAGrant !== null ? [{ hostId: hostA, displayName: "Dev Mac A", displayAlias: "Studio A",
          tailnetEndpoint: "wss://host-a.ts.net:3780/mobile/bot-v1", tlsSpkiSha256B64: "A".repeat(43), grantEpoch: hostAGrant }] : [] }],
      grants: [{ botId, accountId, role: "user", status: "enabled", grantEpoch: 1 }],
      subjectEpochs: [{ nodeId, botId, accountId, registrationId, deviceId, devicePublicKey: deviceKey.publicKeyB64Url,
        deviceKeyFingerprint: deviceKey.fingerprint, authEpoch, accountStatus: "active", registrationStatus: "enabled", registrationApproval: "approved" }],
      revokedLoginSessions: [],
    },
  }, gatewayKey.privateKey);
  let currentPolicy = buildPolicy();
  const config = validateBotRuntimeConfig({
    nodeId, platformId, platformOrigin, dataDir: dir, listenPort: 0, models: [{ id: "mock/a", inputModalities: ["text"] }],
    bots: [{ botId, displayName: "P4D Bot", ownerAccountId: accountId }],
    dshDispatch: { enabled: true, taskFiles: withStore }, skills: { managedSpaces: [{ spaceId, accountId, botId, resources: [] }] },
  });
  const ledger = new BotLedger(join(dir, "ledger.sqlite"), { now: () => clock.now });
  t.after(() => ledger.close());
  const seedCmd = { schemaVersion: 1, platformId, nodeId, botId, ownerAccountId: accountId, operationId: `op_${b64urlEncode(randomBytes(16))}`,
    revision: 1, issuedAt: clock.now, expiresAt: clock.now + 60_000, change: { type: "upsert", displayName: "P4D Bot", avatar: null } };
  const botDef = ledger.beginPersonalOperation(seedCmd, "fixture");
  ledger.finishPersonalOperation({ operationId: seedCmd.operationId, botId, revision: 1, status: "applied",
    descriptor: projectUserBotDescriptor(botDef, ["mock/a"], ["core"]), error: null });
  ledger.setDshDispatchEnabled(botId, accountId, true);
  const admission = new BotAdmissionController({
    config, nodeKeyPair: nodeKey, ledger,
    getNodeCapabilities: () => ({ webSearch: false, webRead: false, browser: false, schedules: false, googleConnector: false, dshDispatch: true }),
    getTime: () => ({ now: clock.now, trusted: true, lastTrustedNow: clock.now }),
    getKeyset: () => keyset, getSignedPolicy: () => currentPolicy, managedSkillsEnabled: true, taskFilesEnabled: withStore,
    getSkillContext: () => ({ maxPrivateSkills: 5, publicCount: 0, privateCount: 0 }),
  });
  const store = withStore ? ledger.enableTaskFiles({ dataDir: dir, now: () => clock.now, authority: createTaskFileAuthorityCheck({ admission, ledger }) }) : undefined;
  if (store) t.after(() => store.close());
  const fakeSync = { getTrustedTime: () => ({ now: clock.now, trusted: true, lastTrustedNow: clock.now }) };
  const dshDispatch = new BotDshDispatch({ admission, ledger, nodeKeyPair: nodeKey,
    dial: async () => { throw new Error("unexpected raw dial"); }, issueLease: async () => { throw new Error("unexpected v1 lease"); },
    taskSync: () => fakeSync, taskWrites: false, taskActions: dshTaskActions(config),
    ...(store ? { onEnforcePolicy: () => { store.enforce(); } } : {}) });
  const fake = createFakeExportHost();
  const hostOnline = { value: true };
  const readerCalls = [];
  const server = new BotWssServer({
    admission, engine: { readTaskText: () => null }, ledger, sandbox: {}, host: "127.0.0.1", port: 0, now: () => clock.now,
    dshDispatch, dshTaskWrites: false,
    isHostOnline: cachedOnline ? (hostId, session) => dshDispatch.cachedHostOnline(session, hostId) : () => hostOnline.value,
    ...(store ? { taskFiles: store, createTaskExportReader: params => { readerCalls.push(params.scope.threadId); return fake.reader(); } } : {}),
  });
  const { url } = await server.listen();
  t.after(async () => { dshDispatch.close(); await server.close(); });
  const scope = { platformId, nodeId, accountId, botId, threadId, spaceId, deviceId, deviceEpoch: 1, accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1 };
  const seedTask = async () => {
    const msgId = `m_${randomBytes(4).toString("hex")}`;
    const text = "Draft the design doc.";
    ledger.rememberTaskInput(scope, msgId, text);
    const rev = ledger.getDshDispatchSettings(botId, accountId).revision;
    const sources = {
      assertAccess() {}, async readMessage(id) { return id === msgId ? ledger.taskInput(scope, id, text) : null; },
      async discover() {
        return [{ hostId: hostA, projectId: "demo", versionFamily: "default", workspaceId: "ws_a", sessionId: "sess_a1", title: "Host A WS",
          registered: true, archived: false, online: true, running: false, environmentRevision: 0, catalogRevision: 0, grantEpoch: hostAGrant,
          policyRevision: 1, switchRevision: rev, enforceableActions: [...ALL_DSH_TASK_ACTIONS], skillIds: [], connectorRevisions: {}, expiresAt: clock.now + 600_000 }];
      },
    };
    const r = await ledger.tasks.handle(scope, "bot/task/resolve", { hostId: hostA, messageIds: [msgId] }, sources);
    const b = await ledger.tasks.handle(scope, "bot/task/context/build", { operationId: `b_${msgId}`, routeId: r.routes[0].routeId, messageIds: [msgId] }, sources);
    const p = await ledger.tasks.handle(scope, "bot/task/prepare", { operationId: `p_${msgId}`, routeId: r.routes[0].routeId, contextId: b.contextId, actions: ["inspect"] }, sources);
    await ledger.tasks.handle(scope, "bot/task/confirm", { operationId: `c_${msgId}`, taskId: p.taskId, previewId: p.previewId, digest: p.digest, decision: "allow" }, sources);
    return p.taskId;
  };
  const client = () => new BotAppHandshakeClient({ binding, lease: signedLease, deviceKeyPair: deviceKey,
    time: () => ({ now: clock.now, trusted: true, lastTrustedNow: clock.now }) });
  return {
    url, clock, ledger, store, fake, hostOnline, readerCalls, scope, threadId, botId, accountId, hostA, seedTask, client, dshDispatch,
    setHostAGrant(next) { hostAGrant = next; currentPolicy = buildPolicy(); dshDispatch.enforcePolicy(); },
  };
}

test("P4-D WSS: capability gating, full file flow over the wire, bot/task/get files, host offline reads, revocation hook", async t => {
  const f = await createWssFixture(t);
  const taskId = await f.seedTask();
  f.fake.put(42, 0, "design.md", "# Design\nv1 body\n", "v1");
  f.fake.put(42, 1, "secrets.env", "TOKEN=x", "v1", "text/plain");
  f.fake.hooks.listItems = () => [
    { source: { seq: 42, index: 0 }, sourceVersion: f.fake.files.get("42:0").version, name: "design.md", bytes: f.fake.files.get("42:0").content.length, mime: "text/markdown", eligible: true },
    { source: { seq: 42, index: 1 }, name: "secrets.env", bytes: 7, eligible: false, reason: "type_denied" },
  ];

  // Old client: no BOT_CAP_TASK_FILES -> no marker; file RPCs unavailable; get returns files: [].
  const legacy = connectWs(f.url);
  t.after(() => legacy.close());
  await legacy.waitOpen();
  const legacyAcc = await legacy.handshake(f.client(), VIEW_CAPS);
  assert.equal(legacyAcc.t, "bot/accepted");
  assert.equal(legacyAcc.context.taskFiles, undefined);
  const denied = await legacy.rpc("bot/task/file/list", { threadId: f.threadId });
  assert.equal(denied.ok, false);
  assert.equal(denied.error.code, "capability/unavailable");

  const ws = connectWs(f.url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const acc = await ws.handshake(f.client(), FILE_CAPS);
  assert.equal(acc.t, "bot/accepted", JSON.stringify(acc));
  assert.ok(parseBotContextV1(acc.context));
  assert.equal(acc.context.taskFiles, true);
  assert.equal(acc.context.negotiatedCaps.includes(BOT_CAP_TASK_FILES), true);
  assert.equal(acc.context.tasksExecute, undefined, "task files never require taskWrites");

  const samples = {};
  const ex = await ws.rpc("bot/task/file/exports", { threadId: f.threadId, taskId });
  assert.equal(ex.ok, true, JSON.stringify(ex));
  assert.ok(parseBotTaskFileExportsResponse(ex.value));
  samples.exports = ex.value;
  const design = ex.value.items.find(i => i.name === "design.md");
  const secret = ex.value.items.find(i => i.name === "secrets.env");
  const deniedSnap = await ws.rpc("bot/task/file/snapshot", { threadId: f.threadId, taskId, exportId: secret.exportId });
  assert.equal(deniedSnap.error.code, "file/type-denied");

  const snap = await ws.rpc("bot/task/file/snapshot", { threadId: f.threadId, taskId, exportId: design.exportId });
  assert.equal(snap.ok, true, JSON.stringify(snap));
  assert.ok(parseBotTaskFileSnapshotResponse(snap.value));
  assert.equal(snap.value.file.state, "ready");
  samples.snapshot = snap.value;
  const file = snap.value.file;

  f.hostOnline.value = false;
  const read = await ws.rpc("bot/task/file/read", { threadId: f.threadId, snapshotId: file.snapshotId, digest: file.digest, offset: 0, length: 1024 });
  assert.equal(read.ok, true, JSON.stringify(read));
  assert.ok(parseBotTaskFileReadResponse(read.value));
  assert.equal(Buffer.from(read.value.data, "base64").toString(), "# Design\nv1 body\n");
  samples.read = read.value;
  const offlineExports = await ws.rpc("bot/task/file/exports", { threadId: f.threadId, taskId });
  assert.equal(offlineExports.error.code, "dsh/host-offline");
  const badDigest = await ws.rpc("bot/task/file/read", { threadId: f.threadId, snapshotId: file.snapshotId, digest: "0".repeat(64), offset: 0, length: 16 });
  assert.equal(badDigest.error.code, "file/conflict");

  const get = await ws.rpc("bot/task/get", { threadId: f.threadId, taskId });
  assert.equal(get.ok, true);
  assert.ok(parseBotTaskGetResponse(get.value));
  assert.deepEqual(get.value.files.map(x => x.snapshotId), [file.snapshotId]);
  const legacyGet = await legacy.rpc("bot/task/get", { threadId: f.threadId, taskId });
  assert.deepEqual(legacyGet.value.files, [], "old client sees no files");

  const pin = await ws.rpc("bot/task/file/change", { threadId: f.threadId, snapshotId: file.snapshotId, action: "pin" });
  assert.equal(pin.ok, true);
  assert.ok(parseBotTaskFileChangeResponse(pin.value));
  samples.change = pin.value;
  const list = await ws.rpc("bot/task/file/list", { threadId: f.threadId, taskId });
  assert.equal(list.ok, true);
  assert.ok(parseBotTaskFileListResponse(list.value));
  samples.list = list.value;
  assert.equal(list.value.items[0].pinned, true);
  const probe = await ws.rpc("bot/task/file/read", { threadId: f.threadId, snapshotId: "fs_" + "1".repeat(32), digest: file.digest, offset: 0, length: 4 });
  assert.equal(probe.error.code, "file/not-found");
  assert.equal(String(probe.error.message).includes("design"), false);

  // Host grant drops in the signed policy -> enforcePolicy() revokes and deletes the blob, reads blocked.
  f.setHostAGrant(6);
  await f.store.settle();
  const revokedRows = f.ledger.taskFiles.list({ scope: f.scope, assertAccess() {}, resolveHost: () => ({ grantEpoch: 5, switchRevision: 1 }) }, {}).items;
  assert.equal(revokedRows[0].state, "revoked");
  assert.equal(revokedRows[0].reason, "revoked");
  const afterRevoke = await ws.rpc("bot/task/file/read", { threadId: f.threadId, snapshotId: file.snapshotId, digest: file.digest, offset: 0, length: 4 });
  assert.equal(afterRevoke.ok, false);

  // Real sample JSON for the report.
  process.stdout.write(`P4D_SAMPLES ${JSON.stringify(samples)}\n`);
});

test("P4-D WSS: node without a snapshot store never advertises task files", async t => {
  const f = await createWssFixture(t, { withStore: false });
  const ws = connectWs(f.url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const acc = await ws.handshake(f.client(), FILE_CAPS);
  assert.equal(acc.t, "bot/accepted");
  assert.equal(acc.context.taskFiles, undefined);
  assert.equal(acc.context.negotiatedCaps.includes(BOT_CAP_TASK_FILES), false);
  const res = await ws.rpc("bot/task/file/list", { threadId: f.threadId });
  assert.equal(res.error.code, "capability/unavailable");
});

test("P4-D DSH toggle-off revokes the bot's snapshots; config defaults keep task files off", async t => {
  const f = await createWssFixture(t);
  const taskId = await f.seedTask();
  f.fake.put(42, 0, "design.md", "doc", "v1");
  const ctx = { scope: f.scope, assertAccess() {}, resolveHost: () => ({ grantEpoch: 5, switchRevision: f.ledger.getDshDispatchSettings(f.botId, f.accountId).revision, online: true }), createReader: () => f.fake.reader() };
  const ex = await f.store.exports(ctx, taskId);
  const snap = await f.store.snapshot(ctx, taskId, ex.items[0].exportId);
  assert.equal(snap.file.state, "ready");
  // Toggle through the same path the bot/dsh/connection RPC uses.
  f.ledger.setDshDispatchEnabled(f.botId, f.accountId, false);
  f.dshDispatch.enforcePolicy();
  await f.store.settle();
  const row = f.store.list({ ...ctx, resolveHost: () => ({ grantEpoch: 5, switchRevision: 1 }) }, {}).items[0];
  assert.equal(row.state, "revoked");

  assert.throws(() => validateBotRuntimeConfig({ nodeId: "bn_0123456789abcdef0123456789abcdef", platformId: "p", platformOrigin: "https://x.example.com",
    dataDir: "/tmp/x", models: [{ id: "m/a", inputModalities: ["text"] }], bots: [], dshDispatch: { enabled: true, taskFiles: "yes" } }));
});

test("P4-D createBotRuntimeServer: taskFiles default off; opt-in advertises the cap; listing never dials", async t => {
  for (const taskFiles of [undefined, true]) {
    const dir = mkdtempSync(join(tmpdir(), "bot-p4d-rt-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const now = Date.now();
    const gatewayKey = generateBotEd25519KeyPair();
    const nodeKey = generateBotEd25519KeyPair();
    const deviceKey = generateBotEd25519KeyPair();
    const platformId = "plat_p4d_rt";
    const platformOrigin = "https://platform.example.com";
    const nodeId = `bn_${nodeKey.fingerprint.slice(0, 32)}`;
    const hostA = "h_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const botId = "bot_p4d_rt";
    const accountId = `acc_${b64urlEncode(randomBytes(16))}`;
    const registrationId = `reg_${b64urlEncode(randomBytes(16))}`;
    const deviceId = "d_0123456789abcdef0123456789abcdef";
    const loginSessionId = `ls_${b64urlEncode(randomBytes(16))}`;
    const leaseId = `lease_${b64urlEncode(randomBytes(16))}`;
    const spaceId = `space_${randomBytes(16).toString("hex")}`;
    const keyset = botTrustState(platformId, gatewayKey.publicKeyB64Url, now).keyset;
    const authEpoch = { account: 1, node: 1, registration: 1, botGrant: 1 };
    const signedPolicy = signBotEnvelope({ schemaVersion: 1, purpose: "bot-policy", issuer: platformId, audience: { kind: "bot-node", nodeId },
      kid: botKid(gatewayKey.publicKeyB64Url), payload: { schemaVersion: 1, nodeId, policyRevision: 1, nodeEpoch: 1, nodeStatus: "enabled",
        nodeApproval: "approved", issuedAt: now - 1_000, expiresAt: now + 3_600_000,
        bots: [{ botId, status: "enabled", definitionRevision: 1, allowedModels: ["mock/a"], capabilityPacks: ["core"] }],
        accountPolicies: [{ accountId, status: "enabled", permissions: { search: false, browser: false, schedules: false, connectors: false, dshDispatch: true },
          allowedModels: ["mock/a"], defaultModel: "mock/a", quotas: DEFAULT_BOT_ACCOUNT_QUOTAS, policyRevision: 1,
          dshHosts: [{ hostId: hostA, displayName: "Mac", displayAlias: null, tailnetEndpoint: "wss://host-a.ts.net:3780/mobile/bot-v1",
            tlsSpkiSha256B64: "A".repeat(43), grantEpoch: 5 }] }],
        grants: [{ botId, accountId, role: "user", status: "enabled", grantEpoch: 1 }],
        subjectEpochs: [{ nodeId, botId, accountId, registrationId, deviceId, devicePublicKey: deviceKey.publicKeyB64Url,
          deviceKeyFingerprint: deviceKey.fingerprint, authEpoch, accountStatus: "active", registrationStatus: "enabled", registrationApproval: "approved" }],
        revokedLoginSessions: [] } }, gatewayKey.privateKey);
    let dials = 0;
    const runtime = createBotRuntimeServer({
      config: validateBotRuntimeConfig({ nodeId, platformId, platformOrigin, dataDir: dir, listenPort: 0,
        models: [{ id: "mock/a", inputModalities: ["text"] }], bots: [{ botId, displayName: "RT", ownerAccountId: accountId }],
        dshDispatch: { enabled: true, ...(taskFiles ? { taskFiles } : {}) }, skills: { managedSpaces: [{ spaceId, accountId, botId, resources: [] }] } }),
      nodeKeyPair: nodeKey, getTime: () => ({ now, trusted: true, lastTrustedNow: now }), getKeyset: () => keyset, getSignedPolicy: () => signedPolicy,
      dshDialer: async () => { dials++; throw new Error("no dial"); }, platformSync: { enabled: true, autoStart: false },
    });
    t.after(async () => { await runtime.stop(); });
    assert.equal(Boolean(runtime.ledger.taskFiles), taskFiles === true);
    const operationId = `op_${b64urlEncode(randomBytes(16))}`;
    const def = runtime.ledger.beginPersonalOperation({ schemaVersion: 1, platformId, nodeId, botId, ownerAccountId: accountId,
      operationId, revision: 1, issuedAt: now, expiresAt: now + 60_000,
      change: { type: "upsert", displayName: "RT", avatar: null } }, "fixture");
    runtime.ledger.finishPersonalOperation({ operationId, botId, revision: 1, status: "applied",
      descriptor: projectUserBotDescriptor(def, ["mock/a"], ["core"]), error: null });
    runtime.ledger.setDshDispatchEnabled(botId, accountId, true);
    const { url } = await runtime.start();
    const bindingId = computeBotBindingId({ platformId, platformOrigin, nodeId, botId, accountId, registrationId, deviceId, deviceKeyFingerprint: deviceKey.fingerprint }, nodeSha256Hex);
    const client = new BotAppHandshakeClient({
      binding: { schemaVersion: 1, platformId, platformOrigin, nodeId, botId, accountId, registrationId, deviceId, deviceKeyFingerprint: deviceKey.fingerprint,
        bindingId, transport: "public-wss", socketUrl: "wss://bots.example.com/bot/v1", tlsSpkiSha256B64: null, nodePublicKey: nodeKey.publicKeyB64Url,
        nodeKeyFingerprint: nodeKey.fingerprint, definitionRevision: 1, grantEpoch: 1, leaseId, expiresAt: now + 3_600_000 },
      lease: signBotEnvelope({ schemaVersion: 1, purpose: "bot-lease", issuer: platformId, audience: { kind: "bot-node", nodeId }, kid: botKid(gatewayKey.publicKeyB64Url),
        payload: { schemaVersion: 1, nodeId, botId, accountId, registrationId, deviceId, leaseId, loginSessionId, deviceKeyFingerprint: deviceKey.fingerprint,
          authEpoch, policyRevision: 1, issuedAt: now - 1_000, expiresAt: now + 3_600_000, loginAbsoluteExpiresAt: now + 86_400_000 } }, gatewayKey.privateKey),
      deviceKeyPair: deviceKey, time: () => ({ now, trusted: true, lastTrustedNow: now }),
    });
    const ws = connectWs(url);
    t.after(() => ws.close());
    await ws.waitOpen();
    const acc = await ws.handshake(client, FILE_CAPS);
    assert.equal(acc.t, "bot/accepted", JSON.stringify(acc));
    assert.equal(acc.context.taskFiles, taskFiles === true ? true : undefined);
    assert.equal(acc.context.negotiatedCaps.includes(BOT_CAP_TASK_FILES), taskFiles === true);
    const list = await ws.rpc("bot/task/file/list", { threadId: botMainThreadId(botId, accountId) });
    if (taskFiles) {
      assert.equal(list.ok, true, JSON.stringify(list));
      assert.deepEqual(list.value.items, []);
    } else {
      assert.equal(list.error.code, "capability/unavailable");
    }
    assert.equal(dials, 0, "list never dials");
    ws.close();
  }
});

test("P4-D cachedHostOnline: undefined until a list_hosts probe, then the probe result for the current grant only; never dials", async t => {
  const f = await createWssFixture(t, { cachedOnline: true });
  const taskId = await f.seedTask();
  const ws = connectWs(f.url);
  t.after(() => ws.close());
  await ws.waitOpen();
  const acc = await ws.handshake(f.client(), FILE_CAPS);
  assert.equal(acc.t, "bot/accepted");
  const before = await ws.rpc("bot/task/get", { threadId: f.threadId, taskId });
  assert.equal(before.ok, true, JSON.stringify(before));
  assert.equal(Object.hasOwn(before.value.task.target, "hostOnline"), false, "no probe: reachability unknown, never claimed offline");
  // list_hosts probes the host (the fixture lease issuer fails, so the probe records offline).
  const listed = await ws.rpc("bot/dsh/connection", { action: "list" });
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.equal(listed.value.hosts[0].online, false);
  const after = await ws.rpc("bot/task/get", { threadId: f.threadId, taskId });
  assert.equal(after.value.task.target.hostOnline, false);
  assert.equal(after.value.task.verificationReason, "host_offline");
  // A new grant epoch invalidates the cached probe: back to unknown.
  f.setHostAGrant(6);
  const regrant = await ws.rpc("bot/task/list", { threadId: f.threadId });
  assert.equal(regrant.ok, true);
  assert.equal(regrant.value.items.length, 0, "old-grant task hidden after re-grant");
});
