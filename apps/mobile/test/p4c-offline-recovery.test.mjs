/**
 * P4-C: phone offline snapshots, host-offline vs node-offline vs revoked,
 * phone-local drafts and read-only reconnect recovery.
 *
 * Invariants under test:
 *  - Snapshots live in a dedicated Keystore record isolated by the 13-tuple scope; tampered or
 *    wrong-owner records fail closed.
 *  - Cold offline open hydrates read-only from cache with ZERO task RPCs.
 *  - Local drafts are phone-only; reconnect marks them `reverify_required` and NEVER sends,
 *    calls `bot/task/status`, or auto-submits. Re-verification uses only `bot/task/get`.
 *  - Revocation, permission denial, toggle-off and logout wipe cached snapshots and drafts.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BotCache } from "../src/store/bot-cache.ts";
import { BotStore } from "../src/store/bot-store.ts";
import {
  BOT_TASK_CACHE_LIMITS,
  BOT_TASK_CACHE_STORAGE_KEY,
  BotTaskSnapshotCache,
  botTaskCacheScopeKey,
} from "../src/store/bot-task-cache.ts";
import {
  canExplicitlyReconcileCommand,
  describeLocalDraftStatus,
  describeTaskDegradedBanner,
  describeTaskHostOfflineBanner,
} from "../src/ui/codex/bot-task-view.ts";
import {
  DIGEST_B,
  HOST_1,
  HOST_2,
  SPACE_1,
  createMemoryStore,
  createTaskHarness,
  makeEvent,
  makeTaskView,
  waitFor,
} from "./support/bot-task-harness.mjs";

const OWNER = {
  platformId: "plat_c",
  platformOrigin: "https://platform.example.com",
  accountId: "acc_c",
  loginSessionId: "ls_c",
  deviceId: "dev_c",
  deviceKeyFingerprint: "f".repeat(64),
};
const REG = { registrationId: "reg_c", epoch: 1 };
const NODE = "bn_" + "a".repeat(32);

function scopeOf(extra = {}) {
  return {
    ...OWNER,
    registrationId: REG.registrationId,
    registrationEpoch: REG.epoch,
    nodeId: NODE,
    botId: "research",
    botGrantEpoch: 3,
    spaceId: SPACE_1,
    threadId: "thr_main",
    ...extra,
  };
}

function draftOf(extra = {}) {
  return {
    taskId: "task_1",
    hostId: HOST_1,
    sessionId: "sess_1",
    expectedRevision: 2,
    contextId: "ctx_1",
    contextDigest: "a".repeat(64),
    text: "补充：先跑单测",
    savedAt: 1_000,
    status: "local_draft",
    statusDetail: "仅暂存于本机加密草稿（未送达节点）",
    ...extra,
  };
}

function detailOf(task) {
  return { task, commands: [task.latestCommand], pendingHints: [], files: [], syncedAt: task.syncedAt };
}

async function newCache(storage = createMemoryStore()) {
  const cache = new BotTaskSnapshotCache(storage, () => 5_000);
  await cache.init(OWNER);
  cache.confirmRegistration(REG);
  return { cache, storage };
}

function sendOrStatus(calls) {
  return calls.filter(c => c.method === "bot/task/send" || c.method === "bot/task/status");
}

// ---------------------------------------------------------------------------
// Pure cache
// ---------------------------------------------------------------------------

test("cache isolates by 13-tuple scope, persists across reload, and fails closed on tamper or owner change", async () => {
  const { cache, storage } = await newCache();
  const scope = scopeOf();
  const task = makeTaskView();
  cache.recordListSnapshot(scope, [task], 1_200, { completeUnfiltered: true });
  cache.recordDetailSnapshot(scope, detailOf(task));
  assert.equal(cache.saveLocalDraft(scope, draftOf()), true);
  await cache.flush();

  assert.equal(cache.getScopeSnapshot(scope)?.items.length, 1);
  assert.equal(cache.getScopeSnapshot(scope)?.details.task_1?.task.taskId, "task_1");
  // Every isolation dimension yields a different key and no data.
  for (const extra of [
    { botGrantEpoch: 4 },
    { threadId: "thr_second" },
    { spaceId: `space_${"b".repeat(32)}` },
    { botId: "other" },
  ]) {
    assert.notEqual(botTaskCacheScopeKey(scopeOf(extra)), botTaskCacheScopeKey(scope));
    assert.equal(cache.getScopeSnapshot(scopeOf(extra)), null, JSON.stringify(extra));
  }
  assert.equal(cache.getLatestBotSnapshot(NODE, "research", 4), null);
  assert.equal(cache.getLatestBotSnapshot(NODE, "research", 3)?.items[0].taskId, "task_1");

  // Items outside the scope's space/thread are dropped on write.
  cache.recordListSnapshot(scopeOf(), [makeTaskView({ taskId: "task_x", originThreadId: "thr_second" })], 1_300);
  assert.equal(cache.getScopeSnapshot(scope)?.items.length, 0);
  cache.recordListSnapshot(scope, [task], 1_400, { completeUnfiltered: true });
  await cache.flush();

  // Persisted record carries no credentials or approval bodies.
  const raw = storage.map.get(BOT_TASK_CACHE_STORAGE_KEY);
  assert.ok(raw);
  for (const forbidden of ["lease", "token", "commandText", "diffText", "signature"]) {
    assert.equal(raw.includes(forbidden), false, forbidden);
  }

  // Reload from storage restores the same scope.
  const reloaded = new BotTaskSnapshotCache(storage, () => 6_000);
  await reloaded.init(OWNER);
  reloaded.confirmRegistration(REG);
  assert.equal(reloaded.getScopeSnapshot(scope)?.items[0].taskId, "task_1");
  assert.equal(reloaded.getScopeSnapshot(scope)?.drafts.task_1?.text, "补充：先跑单测");

  // Different login session → record deleted on init.
  const other = new BotTaskSnapshotCache(storage);
  await other.init({ ...OWNER, loginSessionId: "ls_other" });
  assert.equal(storage.map.has(BOT_TASK_CACHE_STORAGE_KEY), false);

  // Tampered record → deleted, nothing readable.
  storage.map.set(BOT_TASK_CACHE_STORAGE_KEY, raw.replace('"task_1"', '"../../etc"'));
  const tampered = new BotTaskSnapshotCache(storage);
  await tampered.init(OWNER);
  tampered.confirmRegistration(REG);
  assert.equal(tampered.getScopeSnapshot(scope)?.items.some(i => i.taskId === "../../etc") ?? false, false);

  storage.map.set(BOT_TASK_CACHE_STORAGE_KEY, "{not json");
  const broken = new BotTaskSnapshotCache(storage);
  await broken.init(OWNER);
  assert.equal(storage.map.has(BOT_TASK_CACHE_STORAGE_KEY), false);
});

test("cache enforces limits and registration epoch, retires by bot/host/task/login", async () => {
  const { cache, storage } = await newCache();
  const scope = scopeOf();

  // Draft limits.
  assert.equal(cache.saveLocalDraft(scope, draftOf({ text: "x".repeat(BOT_TASK_CACHE_LIMITS.maxDraftChars + 1) })), false);
  assert.equal(cache.saveLocalDraft(scope, draftOf({ status: "queued" })), false);
  for (let i = 0; i < BOT_TASK_CACHE_LIMITS.maxDraftsPerScope + 3; i++) {
    cache.saveLocalDraft(scope, draftOf({ taskId: `task_d${i}`, savedAt: 1_000 + i }));
  }
  assert.ok(Object.keys(cache.getScopeSnapshot(scope).drafts).length <= BOT_TASK_CACHE_LIMITS.maxDraftsPerScope);

  // Task cap per scope.
  const many = Array.from({ length: BOT_TASK_CACHE_LIMITS.maxTasksPerScope + 5 }, (_, i) =>
    makeTaskView({ taskId: `task_${i}` }));
  cache.recordListSnapshot(scope, many, 1_200, { completeUnfiltered: true });
  assert.equal(cache.getScopeSnapshot(scope).items.length, BOT_TASK_CACHE_LIMITS.maxTasksPerScope);
  await cache.flush();
  assert.ok(storage.map.get(BOT_TASK_CACHE_STORAGE_KEY).length <= BOT_TASK_CACHE_LIMITS.maxRecordBytes);

  // Writes for a non-current registration epoch are ignored.
  cache.recordListSnapshot(scopeOf({ registrationEpoch: 2 }), [makeTaskView()], 1_300);
  assert.equal(cache.getScopeSnapshot(scopeOf({ registrationEpoch: 2 })), null);

  // evictTask removes item, detail and draft for that task only.
  cache.recordListSnapshot(scope, [makeTaskView(), makeTaskView({ taskId: "task_2", target: { ...makeTaskView().target, hostId: HOST_2 } })], 1_400, { completeUnfiltered: true });
  cache.recordDetailSnapshot(scope, detailOf(makeTaskView()));
  cache.saveLocalDraft(scope, draftOf());
  cache.evictTask(scope, "task_1");
  let snap = cache.getScopeSnapshot(scope);
  assert.deepEqual(snap.items.map(i => i.taskId), ["task_2"]);
  assert.equal(snap.details.task_1, undefined);
  assert.equal(snap.drafts.task_1, undefined);

  // retireHost drops only that computer's tasks.
  cache.recordListSnapshot(scope, [makeTaskView(), makeTaskView({ taskId: "task_2", target: { ...makeTaskView().target, hostId: HOST_2 } })], 1_500, { completeUnfiltered: true });
  cache.retireHost(HOST_2);
  snap = cache.getScopeSnapshot(scope);
  assert.deepEqual(snap.items.map(i => i.taskId), ["task_1"]);

  // retireBot removes every scope of that bot.
  cache.recordListSnapshot(scopeOf({ threadId: "thr_second" }), [makeTaskView({ originThreadId: "thr_second" })], 1_600);
  cache.retireBot(NODE, "research");
  assert.equal(cache.getLatestBotSnapshot(NODE, "research"), null);

  // Registration epoch change wipes older scopes.
  cache.recordListSnapshot(scope, [makeTaskView()], 1_700);
  cache.confirmRegistration({ registrationId: REG.registrationId, epoch: 2 });
  assert.equal(cache.getLatestBotSnapshot(NODE, "research"), null);

  // retireLogin durably deletes the record.
  cache.confirmRegistration(REG);
  cache.recordListSnapshot(scope, [makeTaskView()], 1_800);
  await cache.flush();
  assert.ok(storage.map.has(BOT_TASK_CACHE_STORAGE_KEY));
  await cache.retireLogin();
  assert.equal(storage.map.has(BOT_TASK_CACHE_STORAGE_KEY), false);
  assert.equal(cache.saveLocalDraft(scope, draftOf()), false);
});

// ---------------------------------------------------------------------------
// Presentation: node offline vs host offline vs revoked
// ---------------------------------------------------------------------------

test("node-offline, host-offline and revoked are presented distinctly; host-offline blocks status reconcile", () => {
  const nodeOffline = describeTaskDegradedBanner("offline", 1_500);
  assert.equal(nodeOffline.title, "Bot 节点离线 · 本机加密只读快照");
  assert.match(nodeOffline.body, /不会自动发送或重试命令/);
  assert.equal(describeTaskDegradedBanner("revoked", null).title, "权限已撤销");

  const hostOff = makeTaskView({ target: { ...makeTaskView().target, hostOnline: false } });
  assert.equal(describeTaskHostOfflineBanner(hostOff, true)?.title, "目标电脑离线 · Bot 节点在线");
  // When the node itself is offline only the node banner applies.
  assert.equal(describeTaskHostOfflineBanner(hostOff, false), null);
  assert.equal(describeTaskHostOfflineBanner(makeTaskView(), true), null);

  const opts = { executeSupported: true, connected: true, offlineReadOnly: false, revoked: false };
  const liveTask = makeTaskView({ canExecute: true });
  const hostOffTask = { ...liveTask, target: { ...liveTask.target, hostOnline: false } };
  assert.equal(canExplicitlyReconcileCommand(hostOffTask, liveTask.latestCommand, opts).allowed, false);
  assert.match(canExplicitlyReconcileCommand(hostOffTask, liveTask.latestCommand, opts).reason, /目标电脑当前离线/);
  assert.equal(canExplicitlyReconcileCommand(liveTask, liveTask.latestCommand, { ...opts, connected: false }).allowed, false);
  assert.equal(canExplicitlyReconcileCommand(liveTask, liveTask.latestCommand, { ...opts, revoked: true }).reason, "权限已撤销");

  assert.equal(describeLocalDraftStatus("local_draft").label, "本机草稿");
  assert.equal(describeLocalDraftStatus("reverify_required").label, "重连待核验");
  assert.equal(describeLocalDraftStatus("stale_target").label, "目标已变更");

  // The App must never claim P5 node-queue semantics for a phone draft.
  const modal = readFileSync(new URL("../src/ui/codex/BotTaskCenterModal.tsx", import.meta.url), "utf8");
  const store = readFileSync(new URL("../src/store/bot-store.ts", import.meta.url), "utf8");
  for (const src of [modal, store]) {
    assert.equal(src.includes("已存入节点队列"), false);
  }
  assert.ok(modal.includes("仅暂存于本机加密草稿（未送达节点"));
});

// ---------------------------------------------------------------------------
// BotStore integration over real WSS
// ---------------------------------------------------------------------------

function standardHandler(state) {
  return (frame, replyOk, replyErr) => {
    switch (frame.method) {
      case "bot/task/list":
        if (state.denyList) return replyErr("permission/denied", "denied");
        return replyOk({ items: state.tasks(), syncedAt: state.syncedAt });
      case "bot/task/get": {
        if (state.denyGet) return replyErr("permission/denied", "denied");
        const task = state.tasks().find(t => t.taskId === frame.args.taskId);
        if (!task) return replyErr("dsh/target-changed", "gone");
        return replyOk({ task, commands: [task.latestCommand], pendingHints: [], files: [], syncedAt: state.syncedAt });
      }
      case "bot/task/events":
        return replyOk({
          taskId: frame.args.taskId,
          revision: 2,
          events: [makeEvent(1)],
          nextSeq: 1,
          hasMore: false,
          resetRequired: false,
          syncedAt: state.syncedAt,
        });
      case "bot/task/context/read":
        return replyOk({ items: [], digest: "a".repeat(64), revision: 1, deniedActions: [] });
      case "bot/dsh/connection":
        return replyOk({ botEnabled: false, hosts: [] });
      default:
        return replyErr("protocol/unknown-method", frame.method);
    }
  };
}

test("cold offline open hydrates a read-only snapshot from the Keystore cache with zero task RPCs", async t => {
  const state = { syncedAt: 1_500, tasks: () => [makeTaskView({ syncedAt: 1_500 })] };
  const h = await createTaskHarness(t, {
    handleTask: standardHandler(state),
    taskCache: storage => new BotTaskSnapshotCache(storage),
  });
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.tasks.loaded === true);
  await h.store.openTaskDetail("task_1");
  assert.equal(h.store.getSnapshot().active.tasks.snapshotSource, "live");
  await h.taskCache.flush();
  assert.ok(h.storage.map.has(BOT_TASK_CACHE_STORAGE_KEY));

  h.store.setForeground(false);
  h.store.closeBot();
  await h.closeServer();
  const callsBefore = h.rpcCalls.length;

  // New process: fresh caches over the same encrypted storage; node unreachable.
  const cache2 = new BotCache(h.storage);
  await cache2.init(h.session);
  const taskCache2 = new BotTaskSnapshotCache(h.storage);
  await taskCache2.init(h.session);
  const store2 = new BotStore({
    account: h.account,
    crypto: h.crypto,
    publicTransport: h.publicTransport,
    cache: cache2,
    taskCache: taskCache2,
    heartbeatIntervalMs: 60_000,
  });
  store2.syncSession();
  store2.confirmRegistration({ registrationId: h.registrationId, epoch: h.regEpoch() });
  t.after(() => store2.closeBot());

  await store2.openBot(h.nodeId, h.botId);
  await waitFor(() => store2.getSnapshot().active?.connectionState === "offline");
  const tasks = store2.getSnapshot().active.tasks;
  assert.equal(tasks.snapshotSource, "cache");
  assert.equal(tasks.degradedReason, "offline");
  assert.equal(tasks.executeSupported, false);
  assert.equal(tasks.items[0]?.taskId, "task_1");
  assert.equal(tasks.syncedAt, 1_500);

  // Opening detail offline serves the cached detail without RPCs.
  await store2.openTaskDetail("task_1");
  assert.equal(store2.getSnapshot().active.tasks.detail?.task.taskId, "task_1");
  assert.equal(h.rpcCalls.length, callsBefore);
});

test("local draft lifecycle: save offline, reconnect marks reverify_required with zero send/status, explicit reverify via get only", async t => {
  let revision = 2;
  const state = { syncedAt: 1_500, tasks: () => [makeTaskView({ revision, syncedAt: state.syncedAt })] };
  const h = await createTaskHarness(t, {
    handleTask: standardHandler(state),
    taskCache: storage => new BotTaskSnapshotCache(storage),
  });
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.tasks.loaded === true);

  // Validation.
  assert.equal(h.store.saveTaskLocalDraft("task_1", "   ").ok, false);
  assert.equal(h.store.saveTaskLocalDraft("task_1", "x".repeat(4_001)).ok, false);
  assert.equal(h.store.saveTaskLocalDraft("task_missing", "hi").ok, false);

  // Node goes offline; draft is saved on the phone only.
  h.dropSockets();
  await waitFor(() => h.store.getSnapshot().active?.connectionState === "offline");
  const offlineCalls = h.rpcCalls.length;
  const saved = h.store.saveTaskLocalDraft("task_1", "补充：先跑单测");
  assert.equal(saved.ok, true);
  assert.equal(saved.draft.status, "local_draft");
  assert.equal(saved.draft.statusDetail, "仅暂存于本机加密草稿（未送达节点）");
  assert.equal(h.store.getSnapshot().active.tasks.localDrafts.task_1.text, "补充：先跑单测");
  const offlineVerify = await h.store.reverifyTaskLocalDraft("task_1");
  assert.equal(offlineVerify.status, "offline");
  assert.equal(h.rpcCalls.length, offlineCalls, "offline draft save/verify must not hit the network");
  await h.taskCache.flush();
  assert.match(h.storage.map.get(BOT_TASK_CACHE_STORAGE_KEY), /task_1/);

  // Reconnect: drafts need re-verification; nothing is sent.
  await h.store.reconnectActive();
  await waitFor(() => h.store.getSnapshot().active?.connectionState === "connected"
    && h.store.getSnapshot().active?.tasks.localDrafts.task_1?.status === "reverify_required");
  await waitFor(() => h.store.getSnapshot().active.tasks.snapshotSource === "live");
  assert.deepEqual(sendOrStatus(h.rpcCalls), []);

  // Explicit reverify, task unchanged → verified, uses only bot/task/get.
  const beforeVerify = h.rpcCalls.length;
  const ok = await h.store.reverifyTaskLocalDraft("task_1");
  assert.equal(ok.status, "verified");
  assert.equal(ok.draft.status, "local_draft");
  assert.ok(ok.draft.verifiedAt);
  assert.deepEqual(h.rpcCalls.slice(beforeVerify).map(c => c.method), ["bot/task/get"]);

  // Task moved on → stale_target, draft kept for the user to decide.
  revision = 3;
  const stale = await h.store.reverifyTaskLocalDraft("task_1");
  assert.equal(stale.status, "stale_target");
  assert.equal(h.store.getSnapshot().active.tasks.localDrafts.task_1.status, "stale_target");
  assert.deepEqual(sendOrStatus(h.rpcCalls), []);

  // Discard removes it from memory and storage.
  h.store.discardTaskLocalDraft("task_1");
  assert.equal(h.store.getSnapshot().active.tasks.localDrafts.task_1, undefined);
  await h.taskCache.flush();
  const scopeSnap = h.taskCache.getLatestBotSnapshot(h.nodeId, h.botId, 3);
  assert.equal(scopeSnap?.drafts.task_1, undefined);

  // Target removed upstream → draft cleared as revoked.
  revision = 2;
  h.store.saveTaskLocalDraft("task_1", "again");
  state.tasks = () => [];
  const gone = await h.store.reverifyTaskLocalDraft("task_1");
  assert.equal(gone.status, "revoked");
  assert.equal(h.store.getSnapshot().active.tasks.localDrafts.task_1, undefined);
  assert.deepEqual(sendOrStatus(h.rpcCalls), []);
});

test("per-task denial evicts that task; list denial and toggle-off wipe cached snapshots and drafts; logout deletes the record", async t => {
  const state = {
    syncedAt: 1_500,
    tasks: () => [makeTaskView(), makeTaskView({ taskId: "task_2", contextDigest: DIGEST_B })],
  };
  const h = await createTaskHarness(t, {
    handleTask: standardHandler(state),
    taskCache: storage => new BotTaskSnapshotCache(storage),
  });
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.tasks.items.length === 2);
  h.store.saveTaskLocalDraft("task_1", "d1");
  h.store.saveTaskLocalDraft("task_2", "d2");

  // Per-task denial on detail → only that task is evicted from memory and cache.
  state.denyGet = true;
  await h.store.openTaskDetail("task_1");
  state.denyGet = false;
  let tasks = h.store.getSnapshot().active.tasks;
  assert.deepEqual(tasks.items.map(i => i.taskId), ["task_2"]);
  assert.equal(tasks.localDrafts.task_1, undefined);
  assert.equal(tasks.localDrafts.task_2?.text, "d2");
  let cached = h.taskCache.getLatestBotSnapshot(h.nodeId, h.botId, 3);
  assert.equal(cached.items.some(i => i.taskId === "task_1"), false);
  assert.equal(cached.drafts.task_1, undefined);

  // List-level denial → whole Bot wiped.
  state.denyList = true;
  await h.store.refreshTasks();
  tasks = h.store.getSnapshot().active.tasks;
  assert.equal(tasks.degradedReason, "no_permission");
  assert.equal(tasks.items.length, 0);
  assert.deepEqual(tasks.localDrafts, {});
  assert.equal(h.taskCache.getLatestBotSnapshot(h.nodeId, h.botId, 3), null);
  state.denyList = false;

  // Re-populate, then toggle DSH off → wiped.
  await h.store.refreshTasks();
  h.store.saveTaskLocalDraft("task_1", "d1");
  assert.ok(h.taskCache.getLatestBotSnapshot(h.nodeId, h.botId, 3));
  await h.store.dshConnection(h.store.getSnapshot().active.context, { action: "toggle", botEnabled: false });
  assert.equal(h.store.getSnapshot().active.tasks.items.length, 0);
  assert.equal(h.taskCache.getLatestBotSnapshot(h.nodeId, h.botId, 3), null);

  // Logout deletes the encrypted record.
  await h.store.refreshTasks();
  await h.taskCache.flush();
  await h.store.retireLogin();
  assert.equal(h.storage.map.has(BOT_TASK_CACHE_STORAGE_KEY), false);
  assert.deepEqual(sendOrStatus(h.rpcCalls), []);
});

test("bot/access/revoked wipes cached snapshots and drafts and blocks draft save", async t => {
  const state = { syncedAt: 1_500, tasks: () => [makeTaskView()] };
  const h = await createTaskHarness(t, {
    handleTask: standardHandler(state),
    taskCache: storage => new BotTaskSnapshotCache(storage),
  });
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.tasks.loaded === true);
  h.store.saveTaskLocalDraft("task_1", "d1");
  assert.ok(h.taskCache.getLatestBotSnapshot(h.nodeId, h.botId, 3));

  const { encodeBotFrame } = await import("@dsh-mobile/protocol");
  for (const ws of h.activeSockets) {
    ws.send(encodeBotFrame({
      t: "bot/access/revoked",
      nodeId: h.nodeId,
      botId: h.botId,
      accountId: h.accountId,
      reason: "grant_revoked",
      at: Date.now(),
    }));
  }
  await waitFor(() => h.store.getSnapshot().active?.connectionState === "revoked");
  const tasks = h.store.getSnapshot().active.tasks;
  assert.equal(tasks.items.length, 0);
  assert.deepEqual(tasks.localDrafts, {});
  assert.equal(h.taskCache.getLatestBotSnapshot(h.nodeId, h.botId, 3), null);
  assert.equal(h.store.saveTaskLocalDraft("task_1", "x").ok, false);
  assert.equal((await h.store.reverifyTaskLocalDraft("task_1")).status, "revoked");
  assert.deepEqual(sendOrStatus(h.rpcCalls), []);
});

// ---------------------------------------------------------------------------
// P4-C review regressions
// ---------------------------------------------------------------------------

test("review P0: a late reverify response after toggle-off or list denial never writes wiped data back", async t => {
  for (const wipe of ["toggle", "deny"]) {
    let release;
    const state = { syncedAt: 1_500, tasks: () => [makeTaskView()] };
    const base = standardHandler(state);
    const h = await createTaskHarness(t, {
      taskCache: storage => new BotTaskSnapshotCache(storage),
      handleTask: (frame, replyOk, replyErr, ws) => {
        if (frame.method === "bot/task/get" && release === null) {
          release = () => base(frame, replyOk, replyErr, ws);
          return;
        }
        return base(frame, replyOk, replyErr, ws);
      },
    });
    await h.store.openBot(h.nodeId, h.botId);
    await waitFor(() => h.store.getSnapshot().active?.tasks.loaded === true);
    assert.equal(h.store.saveTaskLocalDraft("task_1", "d").ok, true);

    release = null;
    const pending = h.store.reverifyTaskLocalDraft("task_1");
    await waitFor(() => typeof release === "function");
    if (wipe === "toggle") {
      await h.store.dshConnection(h.store.getSnapshot().active.context, { action: "toggle", botEnabled: false });
    } else {
      state.denyList = true;
      await h.store.refreshTasks();
    }
    assert.equal(h.taskCache.getLatestBotSnapshot(h.nodeId, h.botId, 3), null, wipe);
    release();
    const res = await pending;
    assert.notEqual(res.status, "verified", wipe);
    await h.taskCache.flush();
    assert.equal(h.taskCache.getLatestBotSnapshot(h.nodeId, h.botId, 3), null, `${wipe}: wiped data written back`);
    assert.equal(h.storage.map.has(BOT_TASK_CACHE_STORAGE_KEY), false, wipe);
  }
});

test("review P1: directory reconcile, grant change on connect, and host revoke retire cached snapshots", async () => {
  const { cache } = await newCache();
  cache.recordListSnapshot(scopeOf(), [makeTaskView()], 1_200);
  cache.recordListSnapshot(scopeOf({ botId: "other" }), [makeTaskView()], 1_200);
  // Unknown grant → never hydrate.
  assert.equal(cache.getLatestBotSnapshot(NODE, "research"), null);
  // Bot missing from the live directory (no chat-cache entry needed) → retired.
  cache.reconcileDirectory(new Map([[`${NODE}:research`, 3]]));
  assert.ok(cache.getLatestBotSnapshot(NODE, "research", 3));
  assert.equal(cache.getLatestBotSnapshot(NODE, "other", 3), null);
  // Grant change → retired.
  cache.reconcileDirectory(new Map([[`${NODE}:research`, 4]]));
  assert.equal(cache.getLatestBotSnapshot(NODE, "research", 3), null);

  cache.recordListSnapshot(scopeOf(), [makeTaskView()], 1_300);
  cache.recordListSnapshot(scopeOf({ botGrantEpoch: 4 }), [makeTaskView()], 1_300);
  cache.retireOtherGrants(NODE, "research", 4);
  assert.equal(cache.getLatestBotSnapshot(NODE, "research", 3), null);
  assert.ok(cache.getLatestBotSnapshot(NODE, "research", 4));

  const s4 = scopeOf({ botGrantEpoch: 4 });
  const hostTwo = makeTaskView({ taskId: "task_2", target: { ...makeTaskView().target, hostId: HOST_2 } });
  cache.recordListSnapshot(s4, [makeTaskView(), hostTwo], 1_400, { completeUnfiltered: true });
  cache.saveLocalDraft(s4, draftOf({ taskId: "task_2", hostId: HOST_2 }));
  cache.retireHostsExcept(NODE, "research", new Set([HOST_1]));
  const snap = cache.getScopeSnapshot(s4);
  assert.deepEqual(snap.items.map(i => i.taskId), ["task_1"]);
  assert.equal(snap.drafts.task_2, undefined);
});

test("review P1: store prunes revoked hosts via bot/dsh/connection; draft save reports failure when nothing persisted", async t => {
  const state = {
    syncedAt: 1_500,
    tasks: () => [makeTaskView(), makeTaskView({ taskId: "task_2", target: { ...makeTaskView().target, hostId: HOST_2 } })],
  };
  const base = standardHandler(state);
  const h = await createTaskHarness(t, {
    taskCache: storage => new BotTaskSnapshotCache(storage),
    handleTask: (frame, replyOk, replyErr, ws) => frame.method === "bot/dsh/connection"
      ? replyOk({ botEnabled: true, hosts: [{ hostId: HOST_1, displayName: "Mac", displayAlias: null, online: true }] })
      : base(frame, replyOk, replyErr, ws),
  });
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => h.store.getSnapshot().active?.tasks.items.length === 2);
  h.store.saveTaskLocalDraft("task_2", "d2");
  await h.store.dshConnection(h.store.getSnapshot().active.context, { action: "list" });
  const snap = h.taskCache.getLatestBotSnapshot(h.nodeId, h.botId, 3);
  assert.deepEqual(snap.items.map(i => i.taskId), ["task_1"]);
  assert.equal(snap.drafts.task_2, undefined);

  // Without a task cache the draft is not persisted and the store says so honestly.
  const bare = await createTaskHarness(t, { handleTask: standardHandler(state) });
  await bare.store.openBot(bare.nodeId, bare.botId);
  await waitFor(() => bare.store.getSnapshot().active?.tasks.loaded === true);
  const res = bare.store.saveTaskLocalDraft("task_1", "x");
  assert.equal(res.ok, false);
  assert.equal(bare.store.getSnapshot().active.tasks.localDrafts.task_1, undefined);
});

test("review P2: reserved task ids, detail/draft pruning with items, and account switch delete the record", async () => {
  const { cache, storage } = await newCache();
  const scope = scopeOf();
  cache.recordListSnapshot(scope, [makeTaskView({ taskId: "__proto__" }), makeTaskView()], 1_200);
  assert.deepEqual(cache.getScopeSnapshot(scope).items.map(i => i.taskId), ["task_1"]);
  assert.equal(cache.saveLocalDraft(scope, draftOf({ taskId: "constructor" })), false);

  // Details/drafts of tasks that fall out of the 30-item window are dropped.
  const many = Array.from({ length: BOT_TASK_CACHE_LIMITS.maxTasksPerScope }, (_, i) => makeTaskView({ taskId: `task_${i}` }));
  cache.recordListSnapshot(scope, many, 1_300, { completeUnfiltered: true });
  const oldest = many.at(-1);
  cache.recordDetailSnapshot(scope, detailOf(oldest));
  cache.saveLocalDraft(scope, draftOf({ taskId: oldest.taskId }));
  cache.recordDetailSnapshot(scope, detailOf(makeTaskView({ taskId: "task_new" })));
  const snap = cache.getScopeSnapshot(scope);
  assert.equal(snap.items.length, BOT_TASK_CACHE_LIMITS.maxTasksPerScope);
  const kept = new Set(snap.items.map(i => i.taskId));
  for (const id of [...Object.keys(snap.details), ...Object.keys(snap.drafts)]) assert.ok(kept.has(id), id);

  await cache.flush();
  assert.ok(storage.map.has(BOT_TASK_CACHE_STORAGE_KEY));
  cache.setSession({ ...OWNER, accountId: "acc_other" });
  await cache.flush();
  assert.equal(storage.map.has(BOT_TASK_CACHE_STORAGE_KEY), false);
});

test("review P2: byte limit holds with large details across many scopes", async () => {
  const { cache, storage } = await newCache();
  const longSummary = "长".repeat(500);
  for (let s = 0; s < BOT_TASK_CACHE_LIMITS.maxScopes + 4; s++) {
    const scope = scopeOf({ threadId: `thr_${s}` });
    const items = Array.from({ length: 10 }, (_, i) => makeTaskView({ taskId: `task_${i}`, originThreadId: `thr_${s}`, summary: longSummary }));
    cache.recordListSnapshot(scope, items, 1_000 + s);
    for (const item of items.slice(0, 3)) cache.recordDetailSnapshot(scope, detailOf(item));
  }
  await cache.flush();
  const raw = storage.map.get(BOT_TASK_CACHE_STORAGE_KEY);
  assert.ok(raw);
  assert.ok(Buffer.byteLength(raw, "utf8") <= BOT_TASK_CACHE_LIMITS.maxRecordBytes);
  assert.ok(JSON.parse(raw).scopes.length <= BOT_TASK_CACHE_LIMITS.maxScopes);
});
