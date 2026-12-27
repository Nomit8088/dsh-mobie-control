/**
 * P4-D: task deliverable snapshot file cards, verified chunked read, phone copy cache, explicit snapshot and
 * delete, offline / host-offline behaviour and capability gating, over the real WSS harness.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import ts from "typescript";
import {
  BOT_CAP_CORE,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_MANAGED_SKILLS,
  BOT_CAP_TASKS,
  BOT_CAP_TASKS_EXECUTE,
  BOT_CAP_TASKS_VIEW,
  BOT_CAP_TASK_FILES,
  BOT_CAP_THREADS,
  BOT_TASK_FILE_CHUNK_BYTES,
  encodeBotFrame,
} from "@dsh-mobile/protocol";
import { BotTaskSnapshotCache } from "../src/store/bot-task-cache.ts";
import {
  TASK_FILE_SAVE_WARNING,
  TASK_FILE_UNSUPPORTED_TEXT,
  TaskFileByteCache,
  createMemoryTaskFileCacheOps,
  humanizeTaskFileError,
  readVerifiedTaskFile,
  taskFileCacheKey,
  taskFileCacheKeyMaterial,
  withTaskFileRetirement,
} from "../src/store/bot-task-files.ts";
import { BOT_CLIENT_CAPS, supportsBotTaskFiles } from "../src/transport/bot-connection.ts";
import { codexColors, metrics } from "../src/ui/codex/palette.ts";
import { describeTaskFileState, taskFileActionGate } from "../src/ui/codex/bot-task-file-view.ts";
import { HOST_1, SPACE_1, createMemoryStore, createTaskHarness, makeTaskView, sha256Hex, waitFor } from "./support/bot-task-harness.mjs";

const FILE_CAPS = [
  BOT_CAP_CORE, BOT_CAP_DSH_DISPATCH, BOT_CAP_MANAGED_SKILLS, BOT_CAP_THREADS,
  BOT_CAP_TASKS, BOT_CAP_TASKS_VIEW, BOT_CAP_TASKS_EXECUTE, BOT_CAP_TASK_FILES,
];
const FILE_MARKERS = {
  dshDispatch: true, managedSkillSpaceId: SPACE_1, tasks: true, tasksView: true, tasksExecute: true, taskFiles: true,
};
const SECRET_NAME = "secret-roadmap.md";

function contentOf(size) {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + 7) & 0xff;
  return bytes;
}

function makeFile(extra = {}) {
  return {
    snapshotId: "fs_1",
    taskId: "task_1",
    hostId: HOST_1,
    name: "design.md",
    bytes: 0,
    mime: "text/markdown",
    state: "ready",
    pinned: false,
    storedAt: 1_000,
    expiresAt: 9_000_000,
    updatedAt: 1_000,
    ...extra,
  };
}

/** Fake node file service. `state.files` maps snapshotId → { view, bytes }. */
function fileNode(state) {
  return (frame, replyOk, replyErr) => {
    const a = frame.args;
    switch (frame.method) {
      case "bot/task/list":
        return replyOk({ items: [state.task()], syncedAt: 1_500 });
      case "bot/task/get":
        if (state.denyGet) return replyErr("permission/denied", "denied");
        return replyOk({
          task: state.task(),
          commands: [state.task().latestCommand],
          pendingHints: [],
          files: [...state.files.values()].map(f => f.view),
          syncedAt: 1_500,
        });
      case "bot/task/events":
        return replyOk({ taskId: a.taskId, revision: 2, events: [], nextSeq: 0, hasMore: false, resetRequired: false, syncedAt: 1_500 });
      case "bot/task/context/read":
        return replyOk({ items: [], digest: "a".repeat(64), revision: 1, deniedActions: [] });
      case "bot/dsh/connection":
        return replyOk({ botEnabled: state.botEnabled ?? true, hosts: [] });
      case "bot/task/file/list":
        return replyOk({ items: [...state.files.values()].map(f => f.view).filter(v => !a.taskId || v.taskId === a.taskId), syncedAt: 2_000 });
      case "bot/task/file/exports":
        return replyOk({
          taskId: a.taskId,
          truncated: false,
          syncedAt: 2_100,
          items: [
            { exportId: "ex_ok", name: "report.md", bytes: 12, mime: "text/markdown", eligible: true },
            { exportId: "ex_env", name: "secrets.env", bytes: 20, eligible: false, reason: "type_denied" },
          ],
        });
      case "bot/task/file/snapshot": {
        const bytes = new TextEncoder().encode("hello report");
        const view = makeFile({ snapshotId: "fs_new", name: "report.md", bytes: bytes.length, digest: sha256Hex(bytes), updatedAt: 2_200 });
        state.files.set(view.snapshotId, { view, bytes });
        return replyOk({ file: view });
      }
      case "bot/task/file/read": {
        if (state.readError) return replyErr(state.readError, `cannot read ${SECRET_NAME}`);
        const entry = state.files.get(a.snapshotId);
        if (!entry) return replyErr("file/not-found", `unknown ${SECRET_NAME}`);
        if (entry.view.state !== "ready") return replyErr("file/not-ready", "not ready");
        if (a.digest !== entry.view.digest) return replyErr("file/conflict", "digest");
        const slice = entry.bytes.subarray(a.offset, Math.min(entry.bytes.length, a.offset + a.length));
        let chunk = {
          snapshotId: a.snapshotId,
          digest: a.digest,
          offset: a.offset,
          length: slice.length,
          bytes: entry.bytes.length,
          data: Buffer.from(slice).toString("base64"),
          eof: a.offset + slice.length === entry.bytes.length,
        };
        if (state.tamper) chunk = state.tamper(chunk, entry) ?? chunk;
        return replyOk(chunk);
      }
      case "bot/task/file/change": {
        const entry = state.files.get(a.snapshotId);
        if (!entry) return replyErr("file/not-found", "gone");
        if (a.action === "delete") {
          state.files.delete(a.snapshotId);
          return replyOk({ snapshotId: a.snapshotId, state: "deleted", pinned: false, revision: 3 });
        }
        entry.view = { ...entry.view, pinned: a.action === "pin" };
        return replyOk({ snapshotId: a.snapshotId, state: entry.view.state, pinned: entry.view.pinned, revision: 2 });
      }
      default:
        return replyErr("protocol/unknown-method", frame.method);
    }
  };
}

function newState(size = BOT_TASK_FILE_CHUNK_BYTES * 2 + 1234, taskExtra = {}) {
  const bytes = contentOf(size);
  const files = new Map();
  files.set("fs_1", { view: makeFile({ bytes: size, digest: sha256Hex(bytes) }), bytes });
  files.set("fs_wait", { view: makeFile({ snapshotId: "fs_wait", name: "draft.md", bytes: 10, state: "copying" }), bytes: new Uint8Array(10) });
  return { files, task: () => makeTaskView(taskExtra) };
}

async function openWithFiles(t, state, extra = {}) {
  const ops = createMemoryTaskFileCacheOps();
  const taskFileCache = new TaskFileByteCache(ops);
  const h = await createTaskHarness(t, {
    caps: FILE_CAPS,
    markers: FILE_MARKERS,
    handleTask: fileNode(state),
    taskCache: storage => new BotTaskSnapshotCache(storage),
    taskFileCache,
    ...extra,
  });
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.tasks.loaded === true);
  await h.store.openTaskDetail("task_1");
  await waitFor(() => h.store.getSnapshot().active?.tasks.detail?.loading === false);
  return { h, ops, taskFileCache };
}

const fileCalls = calls => calls.filter(c => c.method.startsWith("bot/task/file/"));
const methodsOf = calls => calls.map(c => c.method);

// ---------------------------------------------------------------------------
// Capability gating
// ---------------------------------------------------------------------------

test("client advertises BOT_CAP_TASK_FILES and supportsBotTaskFiles requires cap + marker + tasks view", () => {
  assert.ok(BOT_CLIENT_CAPS.includes(BOT_CAP_TASK_FILES));
  const ctx = {
    negotiatedCaps: FILE_CAPS, dshDispatch: true, managedSkillSpaceId: SPACE_1, tasks: true, tasksView: true, taskFiles: true,
  };
  assert.equal(supportsBotTaskFiles(ctx), true);
  assert.equal(supportsBotTaskFiles({ ...ctx, taskFiles: undefined }), false);
  assert.equal(supportsBotTaskFiles({ ...ctx, negotiatedCaps: FILE_CAPS.filter(c => c !== BOT_CAP_TASK_FILES) }), false);
  assert.equal(supportsBotTaskFiles({ ...ctx, tasksView: undefined }), false);
  assert.equal(supportsBotTaskFiles(null), false);
});

test("old node without the cap: zero file RPCs from every store entry point", async t => {
  const state = newState(64);
  const h = await createTaskHarness(t, { handleTask: fileNode(state), taskCache: storage => new BotTaskSnapshotCache(storage) });
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.tasks.loaded === true);
  await h.store.openTaskDetail("task_1");
  await waitFor(() => h.store.getSnapshot().active?.tasks.detail?.loading === false);
  assert.equal(supportsBotTaskFiles(h.store.getSnapshot().active.context), false);

  const list = await h.store.listTaskFiles("task_1");
  const exports = await h.store.listTaskFileExports("task_1");
  const snap = await h.store.snapshotTaskFile("task_1", "ex_ok");
  const read = await h.store.readTaskFile("fs_1");
  const pin = await h.store.changeTaskFile("fs_1", "pin");
  for (const res of [list, exports, read, pin]) {
    assert.equal(res.ok, false);
    assert.equal(res.message, TASK_FILE_UNSUPPORTED_TEXT);
  }
  assert.equal(snap.ok, false);
  assert.deepEqual(fileCalls(h.rpcCalls), []);
});

// ---------------------------------------------------------------------------
// Verified chunked read
// ---------------------------------------------------------------------------

test("list + multi-chunk read round trip verifies digest, caches the phone copy and serves it without RPC", async t => {
  const state = newState();
  const { h, ops } = await openWithFiles(t, state);

  // Opening the detail and reconnecting never snapshots or reads.
  assert.deepEqual(fileCalls(h.rpcCalls), []);

  const list = await h.store.listTaskFiles("task_1");
  assert.equal(list.ok, true);
  assert.deepEqual(list.value.items.map(i => i.snapshotId).sort(), ["fs_1", "fs_wait"]);
  assert.equal(h.store.getSnapshot().active.tasks.files.syncedAt, 2_000);

  const before = h.rpcCalls.length;
  const read = await h.store.readTaskFile("fs_1");
  assert.equal(read.ok, true, read.message);
  assert.equal(read.value.fromLocalCopy, false);
  assert.deepEqual(Buffer.from(read.value.bytes), Buffer.from(state.files.get("fs_1").bytes));
  const reads = h.rpcCalls.slice(before).filter(c => c.method === "bot/task/file/read");
  assert.equal(reads.length, 3);
  assert.deepEqual(reads.map(c => c.args.offset), [0, BOT_TASK_FILE_CHUNK_BYTES, BOT_TASK_FILE_CHUNK_BYTES * 2]);
  assert.ok(reads.every(c => c.args.length <= BOT_TASK_FILE_CHUNK_BYTES && c.args.digest === state.files.get("fs_1").view.digest));
  assert.ok(reads.every(c => c.args.threadId === "thr_main"));
  assert.equal(h.store.getSnapshot().active.tasks.files.localCopies.fs_1, true);
  assert.equal(ops.files.size, 1);

  const again = h.rpcCalls.length;
  const cached = await h.store.readTaskFile("fs_1");
  assert.equal(cached.ok, true);
  assert.equal(cached.value.fromLocalCopy, true);
  // Connected: one 1-byte live probe with the expected digest, never a full re-download.
  const probe = h.rpcCalls.slice(again);
  assert.deepEqual(methodsOf(probe), ["bot/task/file/read"]);
  assert.deepEqual([probe[0].args.offset, probe[0].args.length, probe[0].args.digest], [0, 1, state.files.get("fs_1").view.digest]);
});

test("connected phone-copy reads re-check the node: gone, conflict or not-ready wipe the copy and report", async t => {
  for (const code of ["file/not-found", "file/conflict", "file/not-ready"]) {
    const state = newState(64);
    const { h, ops } = await openWithFiles(t, state);
    const previous = await h.store.readTaskFile("fs_1");
    assert.equal(previous.value.isCurrent(), true);
    assert.equal(ops.files.size, 1);
    state.readError = code;
    const res = await h.store.readTaskFile("fs_1");
    assert.equal(res.ok, false, code);
    assert.equal(res.code, code);
    assert.equal(res.message, humanizeTaskFileError(code));
    assert.equal(previous.value.isCurrent(), false, "a rejected copy cannot still be exported from its preview");
    await waitFor(() => ops.files.size === 0);
    assert.equal(h.store.getSnapshot().active.tasks.files.localCopies.fs_1, undefined);
  }
});

test("chunk digest / offset / size / hash tampering is rejected and nothing is cached or spliced", async t => {
  const tampers = [
    chunk => ({ ...chunk, digest: "f".repeat(64) }),
    chunk => (chunk.offset > 0 ? { ...chunk, offset: chunk.offset - 1 } : chunk),
    chunk => ({ ...chunk, snapshotId: "fs_other" }),
    (chunk, entry) => {
      // Valid framing, wrong bytes: only the final total hash can catch it.
      if (!chunk.eof) return chunk;
      const forged = Buffer.from(chunk.data, "base64");
      forged[0] ^= 0xff;
      return { ...chunk, data: forged.toString("base64") };
    },
  ];
  for (const tamper of tampers) {
    const state = newState();
    state.tamper = tamper;
    const { h, ops } = await openWithFiles(t, state);
    const res = await h.store.readTaskFile("fs_1");
    assert.equal(res.ok, false);
    assert.match(res.message, /完整性校验失败/);
    assert.equal(ops.files.size, 0);
    assert.deepEqual(await ops.readIndex(), []);
    assert.equal(h.store.getSnapshot().active.tasks.files?.localCopies.fs_1, undefined);
  }
});

test("readVerifiedTaskFile rejects false EOF, short totals and oversize; accepts short windows", async () => {
  const bytes = contentOf(10);
  const digest = sha256Hex(bytes);
  const serve = patch => async ({ offset, length }) => {
    const slice = bytes.subarray(offset, Math.min(bytes.length, offset + Math.min(length, 4)));
    return {
      snapshotId: "fs_1", digest, offset, length: slice.length, bytes: bytes.length,
      data: Buffer.from(slice).toString("base64"), eof: offset + slice.length === bytes.length, ...patch?.(offset),
    };
  };
  const base = { snapshotId: "fs_1", digest, bytes: bytes.length, sha256Hex, isCurrent: () => true };
  const ok = await readVerifiedTaskFile({ ...base, request: serve() });
  assert.deepEqual(Buffer.from(ok), Buffer.from(bytes));
  await assert.rejects(readVerifiedTaskFile({ ...base, request: serve(() => ({ bytes: 12 })) }));
  await assert.rejects(readVerifiedTaskFile({ ...base, bytes: 9, request: serve() }));
  await assert.rejects(readVerifiedTaskFile({ ...base, bytes: 17 * 1024 * 1024, request: serve() }), /exceeds|too-large|snapshot size/);
  await assert.rejects(readVerifiedTaskFile({ ...base, isCurrent: () => false, request: serve() }));
});

test("non-ready snapshots are refused locally with zero RPC", async t => {
  const { h } = await openWithFiles(t, newState(64));
  const before = h.rpcCalls.length;
  const res = await h.store.readTaskFile("fs_wait");
  assert.equal(res.ok, false);
  assert.equal(res.code, "file/not-ready");
  const unknown = await h.store.readTaskFile("fs_missing");
  assert.equal(unknown.code, "file/not-found");
  assert.equal(h.rpcCalls.length, before);
});

test("node errors map to honest Chinese messages without leaking file names", async t => {
  for (const code of ["file/not-found", "file/conflict", "file/quota-exceeded", "file/type-denied", "file/too-large", "file/not-ready"]) {
    const message = humanizeTaskFileError(code);
    assert.ok(message && /[\u4e00-\u9fa5]/.test(message), code);
  }
  for (const code of ["file/conflict", "file/not-found"]) {
    const state = newState(64);
    const { h, ops } = await openWithFiles(t, state);
    state.readError = code;
    const res = await h.store.readTaskFile("fs_1");
    assert.equal(res.ok, false);
    assert.equal(res.code, code);
    assert.equal(res.message, humanizeTaskFileError(code));
    assert.doesNotMatch(res.message, new RegExp(SECRET_NAME));
    assert.doesNotMatch(h.store.getSnapshot().active.tasks.files.error, new RegExp(SECRET_NAME));
    assert.equal(ops.files.size, 0);
  }
});

// ---------------------------------------------------------------------------
// Explicit snapshot, exports, pin and delete
// ---------------------------------------------------------------------------

test("snapshot is explicit-only; exports list shows eligible and ineligible items; reconnect issues zero snapshot", async t => {
  const state = newState(64);
  const { h } = await openWithFiles(t, state);
  await h.store.refreshTaskDetail("task_1");
  await h.store.reconnectActive();
  await waitFor(() => h.store.getSnapshot().active?.connectionState === "connected");
  await h.store.openTaskDetail("task_1");
  await waitFor(() => h.store.getSnapshot().active?.tasks.detail?.loading === false);
  assert.deepEqual(h.rpcCalls.filter(c => c.method === "bot/task/file/snapshot"), []);

  // Snapshot of an export not in the fetched list is refused locally.
  assert.equal((await h.store.snapshotTaskFile("task_1", "ex_ok")).ok, false);
  const exp = await h.store.listTaskFileExports("task_1");
  assert.equal(exp.ok, true);
  assert.deepEqual(exp.value.map(i => i.eligible), [true, false]);
  const denied = await h.store.snapshotTaskFile("task_1", "ex_env");
  assert.equal(denied.code, "file/type-denied");
  assert.deepEqual(h.rpcCalls.filter(c => c.method === "bot/task/file/snapshot"), []);

  const snap = await h.store.snapshotTaskFile("task_1", "ex_ok");
  assert.equal(snap.ok, true);
  const calls = h.rpcCalls.filter(c => c.method === "bot/task/file/snapshot");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args.exportId, "ex_ok");
  const files = h.store.getSnapshot().active.tasks.detail.files;
  assert.ok(files.some(f => f.snapshotId === "fs_new" && f.state === "ready"));
  // The P4-C offline snapshot persisted the new file card too.
  const cached = h.taskCache.getLatestBotSnapshot(h.nodeId, h.botId, 3);
  assert.ok(cached.details.task_1.files.some(f => f.snapshotId === "fs_new"));
});

test("delete requires the confirmation flag; pin toggles", async t => {
  const state = newState(64);
  const { h, ops } = await openWithFiles(t, state);
  assert.equal((await h.store.readTaskFile("fs_1")).ok, true);
  assert.equal(ops.files.size, 1);

  const before = h.rpcCalls.length;
  const unconfirmed = await h.store.changeTaskFile("fs_1", "delete");
  assert.equal(unconfirmed.ok, false);
  assert.equal(unconfirmed.code, "confirmation/required");
  assert.equal(h.rpcCalls.length, before);

  const pinned = await h.store.changeTaskFile("fs_1", "pin");
  assert.equal(pinned.ok, true);
  assert.equal(h.store.getSnapshot().active.tasks.detail.files.find(f => f.snapshotId === "fs_1").pinned, true);

  const deleted = await h.store.changeTaskFile("fs_1", "delete", { confirmed: true });
  assert.equal(deleted.ok, true);
  assert.equal(h.store.getSnapshot().active.tasks.detail.files.some(f => f.snapshotId === "fs_1"), false);
  await waitFor(() => ops.files.size === 0);
});

// ---------------------------------------------------------------------------
// Offline, host offline
// ---------------------------------------------------------------------------

test("phone offline: cached snapshot metadata stays visible and only a cached phone copy is readable", async t => {
  const state = newState(64);
  state.files.set("fs_2", { view: makeFile({ snapshotId: "fs_2", name: "notes.md", bytes: 5, digest: sha256Hex(contentOf(5)) }), bytes: contentOf(5) });
  const { h } = await openWithFiles(t, state);
  assert.equal((await h.store.readTaskFile("fs_1")).ok, true);

  h.dropSockets();
  await waitFor(() => h.store.getSnapshot().active?.connectionState === "offline");
  await h.store.openTaskDetail("task_1");
  const detail = h.store.getSnapshot().active.tasks.detail;
  assert.ok(detail.files.some(f => f.snapshotId === "fs_2"), "file cards come from the P4-C cache");
  const offlineCalls = h.rpcCalls.length;

  const local = await h.store.readTaskFile("fs_1");
  assert.equal(local.ok, true);
  assert.equal(local.value.fromLocalCopy, true);
  assert.equal(local.value.isCurrent(), true);
  const missing = await h.store.readTaskFile("fs_2");
  assert.equal(missing.ok, false);
  assert.match(missing.message, /本机没有该文件的缓存副本/);
  const exp = await h.store.listTaskFileExports("task_1");
  assert.equal(exp.ok, false);
  assert.equal(h.rpcCalls.length, offlineCalls);

  await h.store.checkTaskFileLocalCopies("task_1");
  assert.deepEqual(h.store.getSnapshot().active.tasks.files.localCopies, { fs_1: true });
  h.store.closeTaskDetail();
  assert.equal(local.value.isCurrent(), false);
});

test("source computer offline: ready snapshots still read from the node; exports refused with 目标电脑离线", async t => {
  const state = newState(64, { target: { ...makeTaskView().target, hostOnline: false } });
  const { h } = await openWithFiles(t, state);
  assert.equal((await h.store.readTaskFile("fs_1")).ok, true);
  const before = h.rpcCalls.length;
  const exp = await h.store.listTaskFileExports("task_1");
  assert.equal(exp.ok, false);
  assert.equal(exp.message, "目标电脑离线");
  assert.equal(h.rpcCalls.length, before);
});

// ---------------------------------------------------------------------------
// Wipes and cache key
// ---------------------------------------------------------------------------

test("task preview and picker callbacks expire with the task, digest or permission", async t => {
  const state = newState(64);
  const { h } = await openWithFiles(t, state);
  const first = await h.store.readTaskFile("fs_1");
  assert.equal(first.value.isCurrent(), true);
  h.store.closeTaskDetail();
  await h.store.openTaskDetail("task_1");
  assert.equal(first.value.isCurrent(), false, "reopening the same task must not revive a picker");
  const cached = await h.store.readTaskFile("fs_1");
  assert.equal(cached.value.isCurrent(), true);
  state.files.get("fs_1").view.digest = sha256Hex(contentOf(65));
  await h.store.listTaskFiles("task_1");
  assert.equal(cached.value.isCurrent(), false);
  state.files.get("fs_1").view.digest = sha256Hex(contentOf(64));
  await h.store.listTaskFiles("task_1");
  const next = await h.store.readTaskFile("fs_1");
  assert.equal(next.value.isCurrent(), true);
  state.denyGet = true;
  await h.store.refreshTaskDetail();
  assert.equal(next.value.isCurrent(), false);
});

test("permission denial, bot revocation, toggle-off and logout wipe cached snapshot bytes", async t => {
  // Permission denied on a file read.
  {
    const state = newState(64);
    const { h, ops } = await openWithFiles(t, state);
    assert.equal((await h.store.readTaskFile("fs_1")).ok, true);
    assert.equal(ops.files.size, 1);
    state.readError = "permission/denied";
    // fs_1 is served from the phone copy; a second, uncached snapshot forces a node read that gets denied.
    state.files.set("fs_3", { view: makeFile({ snapshotId: "fs_3", bytes: 4, digest: sha256Hex(contentOf(4)) }), bytes: contentOf(4) });
    await h.store.listTaskFiles("task_1");
    const res = await h.store.readTaskFile("fs_3");
    assert.equal(res.ok, false);
    assert.equal(res.code, "permission/denied");
    await waitFor(() => ops.files.size === 0);
    assert.equal(h.store.getSnapshot().active.tasks.detail, null);
  }
  // bot/access/revoked.
  {
    const { h, ops } = await openWithFiles(t, newState(64));
    assert.equal((await h.store.readTaskFile("fs_1")).ok, true);
    for (const ws of h.activeSockets) {
      ws.send(encodeBotFrame({ t: "bot/access/revoked", nodeId: h.nodeId, botId: h.botId, accountId: h.accountId, reason: "grant_revoked", at: Date.now() }));
    }
    await waitFor(() => h.store.getSnapshot().active?.connectionState === "revoked");
    await waitFor(() => ops.files.size === 0);
  }
  // DSH toggle-off.
  {
    const state = newState(64);
    const { h, ops } = await openWithFiles(t, state);
    assert.equal((await h.store.readTaskFile("fs_1")).ok, true);
    state.botEnabled = false;
    await h.store.dshConnection(h.store.getSnapshot().active.context, { action: "toggle", botEnabled: false });
    await waitFor(() => ops.files.size === 0);
  }
  // Logout.
  {
    const { h, ops } = await openWithFiles(t, newState(64));
    assert.equal((await h.store.readTaskFile("fs_1")).ok, true);
    await h.store.retireLogin();
    assert.equal(ops.files.size, 0);
    assert.deepEqual(await ops.readIndex(), []);
  }
});

test("dsh/target-changed on exports or snapshot is non-destructive: honest text, task and snapshots kept", async t => {
  const state = newState(64);
  const { h, ops } = await openWithFiles(t, state);
  assert.equal((await h.store.readTaskFile("fs_1")).ok, true);
  assert.equal((await h.store.listTaskFileExports("task_1")).ok, true);
  const base = fileNode(state);
  h.setTaskHandler((frame, ok, err, ws) =>
    frame.method === "bot/task/file/exports" || frame.method === "bot/task/file/snapshot"
      ? err("dsh/target-changed", "binding gone")
      : base(frame, ok, err, ws));
  const snap = await h.store.snapshotTaskFile("task_1", "ex_ok");
  const exp = await h.store.listTaskFileExports("task_1");
  for (const res of [snap, exp]) {
    assert.equal(res.ok, false);
    assert.equal(res.code, "dsh/target-changed");
    assert.equal(res.message, "原会话已解除绑定或已变更，暂不能导入；已保存的快照不受影响");
  }
  const tasks = h.store.getSnapshot().active.tasks;
  assert.equal(tasks.detail?.taskId, "task_1", "task detail is not evicted");
  assert.ok(tasks.items.some(i => i.taskId === "task_1"));
  assert.ok(tasks.detail.files.some(f => f.snapshotId === "fs_1"));
  assert.deepEqual(tasks.files.exports.items, []);
  assert.notEqual(tasks.degradedReason, "no_permission");
  assert.ok(h.taskCache.getLatestBotSnapshot(h.nodeId, h.botId, 3)?.details.task_1);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(ops.files.size, 1, "phone copy survives a stale binding");
});

test("detail.files is capped at 100 newest so the persisted P4-C detail reloads", async t => {
  const state = newState(64);
  for (let i = 0; i < 160; i++) {
    const view = makeFile({ snapshotId: `fs_m${i}`, name: `m${i}.md`, bytes: 1, digest: sha256Hex(contentOf(1)), updatedAt: 10_000 + i });
    state.files.set(view.snapshotId, { view, bytes: contentOf(1) });
  }
  const { h } = await openWithFiles(t, state);
  // Node list paginates at 50: serve pages with cursors.
  const base = fileNode(state);
  h.setTaskHandler((frame, ok, err, ws) => {
    if (frame.method !== "bot/task/file/list") return base(frame, ok, err, ws);
    const views = [...state.files.values()].map(f => f.view);
    const start = frame.args.cursor ? Number(frame.args.cursor.slice(2)) : 0;
    const page = views.slice(start, start + 50);
    return ok({ items: page, ...(start + 50 < views.length ? { nextCursor: `c_${start + 50}` } : {}), syncedAt: 2_000 });
  });
  const list = await h.store.listTaskFiles("task_1");
  assert.equal(list.ok, true);
  assert.ok(list.value.items.length > 100);
  const files = h.store.getSnapshot().active.tasks.detail.files;
  assert.equal(files.length, 100);
  assert.ok(files.some(f => f.snapshotId === "fs_m159"), "newest kept");
  assert.equal(files.some(f => f.snapshotId === "fs_m0"), false, "oldest dropped");
  await h.taskCache.flush();

  const reloaded = new BotTaskSnapshotCache(h.storage);
  await reloaded.init(h.session);
  reloaded.confirmRegistration({ registrationId: h.registrationId, epoch: h.regEpoch() });
  const detail = reloaded.getLatestBotSnapshot(h.nodeId, h.botId, 3)?.details.task_1;
  assert.ok(detail, "persisted detail parses after reload");
  assert.ok(detail.files.length <= 100 && detail.files.length > 0);
});

test("directory reconcile and grant change wipe phone copies of removed or re-granted bots", async () => {
  const ops = createMemoryTaskFileCacheOps();
  const bytes = new TaskFileByteCache(ops);
  const scopeFor = (botId, botGrantEpoch) => ({
    platformId: "plat", platformOrigin: "https://p.example", accountId: "acc_1", loginSessionId: "ls_1",
    deviceId: "dev_1", deviceKeyFingerprint: "f".repeat(64), registrationId: "reg_1", registrationEpoch: 1,
    nodeId: "bn_1", botId, botGrantEpoch, spaceId: SPACE_1, threadId: "thr_main",
  });
  const put = (key, botId, grant) => bytes.put(key, {
    scope: scopeFor(botId, grant), hostId: HOST_1, taskId: "task_1", snapshotId: key, digest: "a".repeat(64), name: "a.md",
  }, contentOf(3));
  await put("k_keep", "bot_a", 3);
  await put("k_gone", "bot_b", 1);
  await put("k_regrant", "bot_c", 1);
  // Through the task-cache proxy, exactly as BotStore.refreshBotDirectory calls it.
  const taskCache = new BotTaskSnapshotCache(createMemoryStore());
  const proxied = withTaskFileRetirement(taskCache, bytes);
  proxied.reconcileDirectory(new Map([["bn_1:bot_a", 3], ["bn_1:bot_c", 2]]));
  await bytes.flush();
  assert.equal(await bytes.has("k_keep"), true);
  assert.equal(await bytes.has("k_gone"), false, "bot missing from the live directory");
  assert.equal(await bytes.has("k_regrant"), false, "grant epoch differs");

  // Connect path: retireOtherGrants keeps the current grant only.
  await put("k_old", "bot_a", 2);
  proxied.retireOtherGrants("bn_1", "bot_a", 3);
  await bytes.flush();
  assert.equal(await bytes.has("k_keep"), true);
  assert.equal(await bytes.has("k_old"), false);
  // Index carries tags and grant, never file names.
  const index = await ops.readIndex();
  assert.ok(index.every(e => e.name === "" && typeof e.grant === "number" && typeof e.bot === "string"));
});

test("store connect path retires phone copies from other grant epochs of the same bot", async t => {
  const ops = createMemoryTaskFileCacheOps();
  const taskFileCache = new TaskFileByteCache(ops);
  const h0 = await createTaskHarness(t, {
    caps: FILE_CAPS, markers: FILE_MARKERS, handleTask: fileNode(newState(64)),
    taskCache: storage => new BotTaskSnapshotCache(storage), taskFileCache,
  });
  // Let the foreground directory refresh (which reconciles grants itself) settle first, then spy on the
  // connect-path retirement specifically.
  await h0.store.refreshDirectory();
  await taskFileCache.flush();
  const retired = [];
  const original = taskFileCache.retireOtherGrants.bind(taskFileCache);
  taskFileCache.retireOtherGrants = (...args) => { retired.push(args); return original(...args); };
  // Seed a copy for this bot under an older grant, then connect under grant 3.
  await taskFileCache.put("k_stale", {
    scope: {
      platformId: h0.session.platformId, platformOrigin: h0.session.platformOrigin, accountId: h0.session.accountId,
      loginSessionId: h0.session.loginSessionId, deviceId: h0.session.deviceId, deviceKeyFingerprint: h0.session.deviceKeyFingerprint,
      registrationId: h0.registrationId, registrationEpoch: h0.regEpoch(), nodeId: h0.nodeId, botId: h0.botId,
      botGrantEpoch: 2, spaceId: SPACE_1, threadId: "thr_main",
    },
    hostId: HOST_1, taskId: "task_1", snapshotId: "fs_old", digest: "a".repeat(64), name: "a.md",
  }, contentOf(3));
  assert.equal(await taskFileCache.has("k_stale"), true);
  await h0.store.openBot(h0.nodeId, h0.botId);
  await waitFor(() => h0.store.getSnapshot().active?.connectionState === "connected");
  await waitFor(() => retired.length > 0);
  assert.deepEqual(retired[0], [h0.nodeId, h0.botId, 3]);
  await taskFileCache.flush();
  assert.equal(await taskFileCache.has("k_stale"), false);
});

test("phone copy cache key binds account, login, registration, node, bot, grant, space, snapshot and digest", () => {
  const scope = {
    platformId: "plat", platformOrigin: "https://p.example", accountId: "acc_1", loginSessionId: "ls_1",
    deviceId: "dev_1", deviceKeyFingerprint: "f".repeat(64), registrationId: "reg_1", registrationEpoch: 1,
    nodeId: "bn_1", botId: "bot_1", botGrantEpoch: 3, spaceId: SPACE_1, threadId: "thr_main",
  };
  const digest = "a".repeat(64);
  const material = JSON.parse(taskFileCacheKeyMaterial(scope, "fs_1", digest));
  for (const part of ["acc_1", "bn_1", "bot_1", SPACE_1, "fs_1", digest]) assert.ok(material.includes(part), part);
  const base = taskFileCacheKey(scope, "fs_1", digest);
  for (const patch of [
    { accountId: "acc_2" }, { loginSessionId: "ls_2" }, { registrationEpoch: 2 }, { nodeId: "bn_2" }, { botId: "bot_2" },
    { botGrantEpoch: 4 }, { spaceId: `space_${"c".repeat(32)}` },
  ]) {
    assert.notEqual(taskFileCacheKey({ ...scope, ...patch }, "fs_1", digest), base, JSON.stringify(patch));
  }
  assert.notEqual(taskFileCacheKey(scope, "fs_2", digest), base);
  assert.notEqual(taskFileCacheKey(scope, "fs_1", "b".repeat(64)), base);
  // Same task snapshot viewed from another thread maps to the same copy.
  assert.equal(taskFileCacheKey({ ...scope, threadId: "thr_second" }, "fs_1", digest), base);
});

test("byte cache wipes by bot, task, host and owner while a queued write is in flight", async () => {
  const ops = createMemoryTaskFileCacheOps();
  const cache = new TaskFileByteCache(ops);
  const scope = {
    platformId: "plat", platformOrigin: "https://p.example", accountId: "acc_1", loginSessionId: "ls_1",
    deviceId: "dev_1", deviceKeyFingerprint: "f".repeat(64), registrationId: "reg_1", registrationEpoch: 1,
    nodeId: "bn_1", botId: "bot_1", botGrantEpoch: 3, spaceId: SPACE_1, threadId: "thr_main",
  };
  const place = (snapshotId, extra = {}) => ({ scope, hostId: HOST_1, taskId: "task_1", snapshotId, digest: "a".repeat(64), name: "a.md", ...extra });
  await cache.put("k1", place("fs_1"), contentOf(3));
  await cache.put("k2", place("fs_2", { taskId: "task_2" }), contentOf(3));
  await cache.retireTask("bn_1", "bot_1", "task_2");
  assert.equal(await cache.has("k1"), true);
  assert.equal(await cache.has("k2"), false);
  await cache.retireHostsExcept("bn_1", "bot_1", new Set([HOST_1]));
  assert.equal(await cache.has("k1"), true);
  const write = cache.put("k3", place("fs_3"), contentOf(3));
  const wipe = cache.retireBot("bn_1", "bot_1");
  await Promise.all([write, wipe]);
  assert.equal(ops.files.size, 0);
});

// ---------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------

test("presentation covers all 7 snapshot states and gates actions honestly", () => {
  const states = ["pending", "copying", "ready", "conflict", "failed", "expired", "revoked"];
  const labels = new Set(states.map(s => describeTaskFileState(s).label));
  assert.equal(labels.size, 7);
  assert.deepEqual(states.filter(s => describeTaskFileState(s).readable), ["ready"]);
  const ready = makeFile({ bytes: 3, digest: "a".repeat(64) });
  assert.equal(taskFileActionGate(ready, { connected: true, localCopy: false, busy: false }).preview, true);
  assert.equal(taskFileActionGate(ready, { connected: false, localCopy: false, busy: false }).preview, false);
  assert.equal(taskFileActionGate(ready, { connected: false, localCopy: true, busy: false }).preview, true);
  assert.equal(taskFileActionGate(makeFile({ state: "copying" }), { connected: true, localCopy: false, busy: false }).preview, false);
});

const modalUrl = new URL("../src/ui/codex/BotTaskCenterModal.tsx", import.meta.url).href;
const alerts = [];
globalThis.__p4dAlerts = alerts;
const stubs = {
  react: "export const useEffect = () => {};",
  "react/jsx-runtime": "export const Fragment = 'Fragment'; export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx;",
  "react-native": "export const ActivityIndicator = 'ActivityIndicator', BackHandler = { addEventListener: () => ({ remove() {} }) },"
    + " Keyboard = { dismiss() {} }, Pressable = 'Pressable', ScrollView = 'ScrollView', StyleSheet = { create: s => s }, Text = 'Text', View = 'View',"
    + " Alert = { alert: (...args) => globalThis.__p4dAlerts.push(args) };",
  "../hooks/useScreenInsets.ts": "export const useScreenInsets = () => ({ top: 0, bottom: 0, left: 0, right: 0 });",
  "./icons.tsx": "export const AlertCircleIcon = 'AlertCircleIcon', ChevronRightIcon = 'ChevronRightIcon', LaptopIcon = 'LaptopIcon', RefreshIcon = 'RefreshIcon';",
  "./Motion.tsx": "export const BusyIndicator = 'BusyIndicator';",
  "./Primitives.tsx": "export const ActionButton = 'ActionButton', Card = 'Card', Hint = 'Hint', Pill = 'Pill', text = (size, opts) => ({ fontSize: size, ...opts });",
  "./tokens.ts": "export const { metrics, colors } = globalThis.__p4dPalette; export const useCodexColors = () => colors, useCodexFonts = () => metrics.font;",
  "./TopBar.tsx": "export const TopBar = 'TopBar', TopBarBackButton = 'TopBarBackButton', TopBarTitle = 'TopBarTitle';",
};
globalThis.__p4dPalette = { colors: codexColors("dark"), metrics };
const prefix = "cetus-p4d-ui-test:";
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return context.parentURL === modalUrl && Object.hasOwn(stubs, specifier)
      ? { url: prefix + specifier, shortCircuit: true } : next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith(prefix)) return { format: "module", shortCircuit: true, source: stubs[url.slice(prefix.length)] };
    if (url !== modalUrl) return next(url, context);
    return {
      format: "module",
      shortCircuit: true,
      source: ts.transpileModule(readFileSync(new URL(url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
      }).outputText,
    };
  },
});
const { BotTaskCenterOverlay } = await import(modalUrl);
hooks.deregister();

// Expand function components (TaskFilesSection) so their output is inspected like host nodes.
const expand = node => (node && typeof node.type === "function" ? expand(node.type(node.props)) : node);
const kids = node => [expand(node)?.props?.children].flat(Infinity).map(expand).filter(child => child && typeof child === "object");
const all = node => { const n = expand(node); return n ? [n, ...kids(n).flatMap(all)] : []; };
const allText = node => all(node).flatMap(n => {
  if (n.type === "Text" || n.type === "Hint") return [[n.props?.children].flat(Infinity).join("")];
  if (n.type === "ActionButton") return [String(n.props?.label ?? "")];
  return [];
}).join("\n");
const button = (tree, label) => all(tree).find(n => n.type === "ActionButton" && n.props?.label === label);
const noop = () => {};

function detailOf(task, files) {
  return {
    taskId: task.taskId, task, commands: [], pendingHints: [], files, syncedAt: 1_700_000_000_000,
    loading: false, reconciling: false, reconcileMessage: null, error: null, evidence: null, events: null,
  };
}

function overlay(overrides = {}, tasksPatch = {}) {
  const task = tasksPatch.task ?? makeTaskView();
  const files = tasksPatch.files ?? [];
  return BotTaskCenterOverlay({
    visible: true,
    botTitle: "助手",
    connectionState: "connected",
    offlineReadOnly: false,
    tasks: {
      supported: true, baseSupported: true, executeSupported: true, degradedReason: "none", snapshotSource: "live",
      scopeKey: "k", hostFilter: null, stateFilter: "all", knownHosts: [], items: [task], summaryItems: [task],
      nextCursor: null, loading: false, loadingMore: false, loaded: true, syncedAt: 1, error: null,
      selectedTaskId: task.taskId, detail: detailOf(task, files), localDrafts: {}, files: tasksPatch.filesState ?? null,
    },
    onClose: noop, onReconnect: noop, onRefreshList: noop, onLoadMoreList: noop, onChangeFilter: noop, onSelectTask: noop,
    onCloseDetail: noop, onRefreshDetail: noop, onLoadMoreEvidence: noop, onLoadMoreEvents: noop, onReconcileStatus: noop,
    onOpenWorkbench: noop,
    ...overrides,
  });
}

test("task detail renders file cards, warns before save, confirms delete and lists exports with reasons", () => {
  alerts.length = 0;
  const ready = makeFile({ bytes: 1834, digest: "a".repeat(64), pinned: true });
  const failed = makeFile({ snapshotId: "fs_f", name: "big.bin", bytes: 5, state: "failed", reason: "too_large" });
  let saved = null;
  let deleted = null;
  const tree = overlay({
    taskFilesSupported: true,
    onSaveFile: id => { saved = id; },
    onDeleteFile: id => { deleted = id; },
    onPreviewFile: noop, onToggleFilePin: noop, onLoadFileExports: noop, onSnapshotFile: noop, onRefreshFiles: noop,
  }, {
    files: [ready, failed],
    filesState: {
      taskId: "task_1", syncedAt: 2_000, loading: false, error: null, notice: null, busy: {}, localCopies: { fs_1: true },
      exports: { items: [
        { exportId: "ex_ok", name: "report.md", bytes: 12, eligible: true },
        { exportId: "ex_env", name: "secrets.env", bytes: 20, eligible: false, reason: "type_denied" },
      ], truncated: false, syncedAt: 2_100, loading: false, error: null },
    },
  });
  const textOut = allText(tree);
  assert.match(textOut, /交付文件/);
  assert.match(textOut, /可阅读/);
  assert.match(textOut, /复制失败/);
  assert.match(textOut, /超过快照大小上限/);
  assert.match(textOut, /本机已缓存副本/);
  assert.match(textOut, /★ design\.md/);
  assert.match(textOut, /从原会话导入/);
  assert.match(textOut, /该文件类型不允许生成快照/);
  assert.doesNotMatch(textOut, /已存入节点队列/);
  // Only the eligible export gets a button.
  assert.ok(button(tree, "生成快照"));
  assert.equal(all(tree).filter(n => n.type === "ActionButton" && /生成快照/.test(n.props?.label ?? "")).length, 1);
  // Failed snapshot has no preview / save.
  assert.equal(all(tree).filter(n => n.type === "ActionButton" && n.props?.label === "预览").length, 1);

  button(tree, "保存到手机").props.onPress();
  assert.equal(saved, null, "save never proceeds without the warning");
  const [title, message, actions] = alerts.at(-1);
  assert.match(title, /保存到手机/);
  assert.match(message, new RegExp(TASK_FILE_SAVE_WARNING));
  actions.find(a => a.style !== "cancel").onPress();
  assert.equal(saved, "fs_1");

  all(tree).filter(n => n.type === "ActionButton" && n.props?.label === "删除")[0].props.onPress();
  assert.equal(deleted, null);
  alerts.at(-1)[2].find(a => a.style === "destructive").onPress();
  assert.equal(deleted, "fs_1");

  // Every new control declares a 44dp target and a TalkBack label.
  for (const node of all(tree).filter(n => n.type === "ActionButton")) {
    assert.ok(node.props.style?.minHeight >= 44, node.props.label);
  }
});

test("old node shows only the workbench entry; host offline disables import with 目标电脑离线", () => {
  const old = overlay({ taskFilesSupported: false });
  const oldText = allText(old);
  assert.match(oldText, new RegExp(TASK_FILE_UNSUPPORTED_TEXT));
  assert.ok(button(old, "前往原工作台"));
  assert.doesNotMatch(oldText, /从原会话导入/);

  const offlineHost = overlay({ taskFilesSupported: true, onLoadFileExports: noop, onPreviewFile: noop }, {
    task: makeTaskView({ target: { ...makeTaskView().target, hostOnline: false } }),
    files: [makeFile({ bytes: 3, digest: "a".repeat(64) })],
  });
  const offText = allText(offlineHost);
  assert.match(offText, /目标电脑离线：已就绪的快照保存在 Bot 节点，仍可阅读/);
  assert.equal(button(offlineHost, "查看可导入文件").props.disabled, true);
  assert.equal(button(offlineHost, "预览").props.disabled, false);
});

test("P4-C draft controls: 44dp, maxLength and confirmed discard", () => {
  alerts.length = 0;
  let discarded = null;
  const task = makeTaskView({ target: { ...makeTaskView().target, hostOnline: false } });
  const tree = BotTaskCenterOverlay({
    visible: true, botTitle: "助手", connectionState: "offline", offlineReadOnly: true,
    tasks: {
      supported: true, baseSupported: true, executeSupported: false, degradedReason: "offline", snapshotSource: "cache",
      scopeKey: "k", hostFilter: null, stateFilter: "all", knownHosts: [], items: [task], summaryItems: [task],
      nextCursor: null, loading: false, loadingMore: false, loaded: true, syncedAt: 1, error: null,
      selectedTaskId: task.taskId, detail: detailOf(task, []),
      localDrafts: { task_1: { taskId: "task_1", hostId: HOST_1, sessionId: "sess_1", expectedRevision: 2, contextId: "ctx_1", contextDigest: "a".repeat(64), text: "d", savedAt: 1, status: "local_draft", statusDetail: "x" } },
    },
    onClose: noop, onReconnect: noop, onRefreshList: noop, onLoadMoreList: noop, onChangeFilter: noop, onSelectTask: noop,
    onCloseDetail: noop, onRefreshDetail: noop, onLoadMoreEvidence: noop, onLoadMoreEvents: noop, onReconcileStatus: noop,
    onOpenWorkbench: noop, onSaveLocalDraft: noop, onReverifyLocalDraft: noop, onDiscardLocalDraft: id => { discarded = id; },
  });
  for (const label of ["保存到本机草稿", "核验原任务状态", "丢弃草稿", "重连并安全刷新"]) {
    assert.ok(button(tree, label)?.props.style?.minHeight >= 44, label);
  }
  const input = all(tree).find(n => n.props?.accessibilityLabel === "本机离线补充草稿输入框");
  assert.equal(input.props.maxLength, 4_000);
  button(tree, "丢弃草稿").props.onPress();
  assert.equal(discarded, null);
  alerts.at(-1)[2].find(a => a.style === "destructive").onPress();
  assert.equal(discarded, "task_1");
});

test("BotChatScreen wires file actions, delete confirmation and the save warning; no queue wording", () => {
  const chat = readFileSync(new URL("../src/screens/BotChatScreen.tsx", import.meta.url), "utf8");
  const modal = readFileSync(new URL("../src/ui/codex/BotTaskCenterModal.tsx", import.meta.url), "utf8");
  assert.match(chat, /taskFilesSupported=\{taskFilesSupported\}/);
  assert.match(chat, /changeTaskFile\(snapshotId, "delete", \{ confirmed: true \}\)/);
  assert.match(chat, /Alert\.alert\("保存到手机？", `\$\{TASK_FILE_SAVE_WARNING\}/);
  assert.match(chat, /botStore\?\.snapshotTaskFile\(taskId, exportId\)/);
  for (const src of [chat, modal]) {
    assert.doesNotMatch(src, /已存入节点队列/);
    assert.doesNotMatch(src, /节点队列/);
  }
  assert.match(modal, /TASK_FILE_SAVE_WARNING/);
});
