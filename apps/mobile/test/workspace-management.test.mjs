import assert from "node:assert/strict";
import test from "node:test";
import { WORKSPACE_MANAGEMENT_METHODS } from "@dsh-mobile/protocol";
import { WorkspaceOperations } from "../src/store/workspace-management.ts";
import { fixture as checkedHost } from "../../../packages/dsh-mobile-bridge/test/fixtures/checked-workspace.mjs";
import { connectExclusive, connectShared, fixture, ok } from "./platform-business-harness.mjs";

const caps = ["session/list", "workspace/list", "control/catalog", ...WORKSPACE_MANAGEMENT_METHODS];
const actions = { rename: true, reorder: true, remove: true, preview: true, archive: true };
const failed = code => ({ ok: false, error: { code } });
const noPermission = { code: "permission/denied" };
const operationUnknown = { code: "operation/unknown" };
const conflict = { code: "revision/conflict" };

function memory() {
  const values = new Map();
  return {
    values,
    async get(key) { return values.get(key) ?? null; },
    async set(key, value) { assert.ok(key.length <= 200); values.set(key, value); },
    async delete(key) { values.delete(key); },
    async keys(start) { return [...values.keys()].filter(k => k.startsWith(start)); },
  };
}

// Real platform handshake. Business requests only reach this isolated registry.
async function setup(t, options = {}) {
  const identity = options.identity ?? fixture({ shared: options.shared });
  const storage = options.storage ?? memory();
  const operations = new WorkspaceOperations(storage);
  const rows = ["a", "b", "c"].map(workspaceId => ({ workspaceId, title: "官网改版", sessionCount: 1 }));
  const calls = [];
  const preferences = [];
  const rpc = async frame => {
    const { method, args } = frame;
    calls.push({ method, args });
    const custom = await options.rpc?.(frame, rows);
    if (custom) return custom;
    switch (method) {
      case "host/info": return ok({ caps: options.caps ?? caps });
      case "workspace/list": return ok({ items: rows, archivedSessionIds: [] });
      case "session/list": return ok({ items: [{ sessionId: "s1", workspaceId: "a" }] });
      case "control/catalog": return ok({ models: [], canSelectModel: false, canManageWorkspaces: true });
      case "workspace/management/get": return ok({
        workspaceId: args.workspaceId, workspaceIds: rows.map(row => row.workspaceId),
        title: rows.find(row => row.workspaceId === args.workspaceId).title, revision: "r1", orderRevision: "o1", actions,
        removeImpact: { complete: true, total: 126, unarchived: 126, blockedBy: [] },
      });
      case "workspace/archive/preview": return ok({ ...args, complete: true, revision: "r1", unarchived: 126,
        eligible: args.includePinned ? 110 : 109, previewId: args.includePinned ? "with-pins" : "default",
        expiresAt: identity.now + 60_000,
        skippedByReason: { active: 1, pending: 1, worktree: 2, unknown: 12, ...(args.includePinned ? {} : { pinned: 1 }) } });
      default: throw Error(`unexpected ${method}`);
    }
  };
  const { store } = await (options.shared ? connectShared : connectExclusive)(t, identity, {
    workspaceOperations: options.noStorage ? undefined : operations, rpc,
    recent: { recordConnection() {}, reconcileLists() {}, setPreferredWorkspace(scope, id, recent) { preferences.push([scope.hostId, id, recent]); } },
  });
  store.setForeground(true);
  return { store, manage: store.workspaceManagement, calls, identity, storage, operations, rows, preferences };
}

function bridge(t, count) {
  const host = checkedHost(t, count);
  const identity = fixture();
  const storage = memory();
  host.scope.time = identity.now;
  const rpc = async ({ method, args }) => {
    if (method === "workspace/list") return ok({ archivedSessionIds: host.registry.archivedSessionIds,
      items: host.rows.map(row => ({ workspaceId: row.id, title: row.title, sessionCount: 1 })) });
    if (method === "session/list") return ok({ items: [{ sessionId: "s1", workspaceId: host.workspace.id }] });
    if (!WORKSPACE_MANAGEMENT_METHODS.includes(method)) return;
    if (args.operationId && !method.endsWith("/status")) {
      const row = JSON.parse([...storage.values.values()][0]);
      assert.deepEqual(Object.keys(row).sort(), ["action", "createdAt", "operationId", "workspaceId"]);
      assert.equal(row.operationId, args.operationId);
    }
    try { return ok(await host.rpc(method, args)); }
    catch (error) { return failed(error.code); }
  };
  return { host, connect: supported => setup(t, { storage, identity, rpc, caps: supported }) };
}

test("CET-084 · shared, legacy, withheld catalog and missing lookup capabilities cannot enable writes", async t => {
  const shared = await setup(t, { shared: true });
  const legacy = await setup(t, { caps: ["workspace/list", "control/catalog", "workspace/remove", "workspace/rename"] });
  for (const { manage, calls } of [shared, legacy]) {
    assert.equal(await manage.canManage(), false);
    await assert.rejects(manage.get("a"), noPermission);
    assert.equal(calls.some(c => c.method === "control/catalog"), false);
  }
  const denied = await setup(t, { rpc: ({ method }) => method === "control/catalog"
    ? ok({ models: [], canSelectModel: true, canManageWorkspaces: false }) : undefined });
  assert.equal(await denied.manage.canManage(), false);
  await assert.rejects(denied.manage.get("a"), noPermission);
  for (const options of [{ noStorage: true }, { caps: caps.filter(cap => !cap.endsWith("/status")) }]) {
    const { manage } = await setup(t, options);
    const info = await manage.get("a");
    assert.deepEqual(info.actions, { rename: false, reorder: false, remove: false, archive: false, preview: true });
    await assert.rejects(manage.remove(info), noPermission);
    const readOnly = await manage.preview("a", false);
    assert.equal(readOnly.previewId, undefined);
    await assert.rejects(manage.archive(readOnly), noPermission);
  }
});

test("CET-084 · move before an anchor or to end, rename by ID, remove current registration and refresh selection", async t => {
  const { host, connect } = bridge(t);
  const { store, manage, calls, preferences, storage, identity } = await connect();
  assert.equal(await manage.canManage(), true);
  await assert.rejects(manage.get(""), noPermission);
  await manage.reorder(await manage.get("last"), "example");
  assert.deepEqual(store.getSnapshot().workspaces.map(w => w.workspaceId), ["last", "example", "another"]);
  await manage.reorder(await manage.get("example"));
  assert.deepEqual(store.getSnapshot().workspaces.map(w => w.workspaceId), ["last", "another", "example"]);
  await manage.rename(await manage.get("another"), "新名称");
  assert.deepEqual(host.rows.map(w => w.title), ["官网改版", "新名称", "官网改版"]);
  store.selectWorkspace("another");
  await manage.remove(await manage.get("another"));
  assert.equal(store.getSnapshot().workspaceId, "last");
  assert.deepEqual(preferences, [[identity.verifiedBinding.hostId, "last", false]]);
  assert.equal(await manage.recover(), null);
  assert.equal(storage.values.size, 0);
  const writes = calls.filter(c => c.args.operationId);
  assert.equal(new Set(writes.map(c => c.args.operationId)).size, 4);
  assert.deepEqual(writes.map(c => Object.keys(c.args).sort()), [
    ["beforeWorkspaceId", "operationId", "orderRevision", "workspaceId"], ["operationId", "orderRevision", "workspaceId"],
    ["operationId", "revision", "title", "workspaceId"], ["operationId", "revision", "workspaceId"],
  ]);
});

test("CET-084 · stale names, changed order, invalid input and revoked authority never write or retry", async t => {
  let allowed = true;
  const { store, manage, calls, rows, storage } = await setup(t, { rpc({ method }) {
    if (!allowed && method === "control/catalog") return ok({ models: [], canSelectModel: false, canManageWorkspaces: false });
    if (method === "workspace/reorder") return failed("revision/conflict");
  } });
  rows[0].title = "桌面已修改";
  await assert.rejects(manage.get("a"), conflict);
  assert.equal(store.getSnapshot().workspaces[0].title, "桌面已修改");
  rows.reverse();
  await assert.rejects(manage.get("a"), conflict);
  for (const name of ["", " ", " prefixed", "bad\nname", "x".repeat(257)]) {
    await assert.rejects(manage.rename(await manage.get("a"), name), { code: "protocol/args-invalid" });
  }
  const withdrawn = await manage.get("a");
  allowed = false;
  await assert.rejects(manage.remove(withdrawn), noPermission);
  allowed = true;
  const old = await manage.get("a");
  store.setForeground(false);
  store.setForeground(true);
  await assert.rejects(manage.remove(old), noPermission);
  await assert.rejects(manage.reorder(await manage.get("a"), "b"), conflict);
  assert.equal(storage.values.size, 0);
  assert.equal(calls.filter(c => c.args.operationId).length, 1);
});

test("CET-084 · failed durable reservation and cancellation during save prevent dispatch", async t => {
  const storage = memory();
  const { manage, calls } = await setup(t, { storage });
  let current = true;
  const save = storage.set;
  storage.set = async () => {};
  await assert.rejects(manage.remove(await manage.get("b")), { code: "workspace/storage" });
  storage.set = async (key, value) => { await save(key, value); throw Error("interrupted write"); };
  await assert.rejects(manage.remove(await manage.get("b")), { code: "workspace/storage" });
  assert.equal(await manage.recover(), null);
  storage.set = async (key, value) => { await save(key, value); current = false; };
  await assert.rejects(manage.remove(await manage.get("b"), () => current), conflict);
  assert.equal(storage.values.size, 0);
  assert.equal(calls.some(c => c.args.operationId), false);
});

test("CET-084 · a desktop rename between review and preview cannot authorize a batch under a stale name", async t => {
  const { host, connect } = bridge(t);
  const { manage, store, calls } = await connect();
  await manage.get("example");
  host.workspace.title = "桌面已改名";
  await assert.rejects(manage.preview("example", false), conflict);
  assert.equal(store.getSnapshot().workspaces[0].title, host.workspace.title);
  assert.equal((await manage.get("example")).title, host.workspace.title);
  assert.ok((await manage.preview("example", false)).previewId);
  assert.equal(calls.some(call => call.args.operationId), false);
  assert.deepEqual(host.writes, []);
});

test("CET-084 · a completion with fewer successes than confirmed candidates keeps the operation locked", async t => {
  const { manage, calls } = await setup(t, { rpc({ method, args }) {
    if (method !== "workspace/archive/commit") return;
    return ok({ workspaceId: args.workspaceId, operationId: args.operationId, state: "completed", unarchivedAtPreview: 126,
      counts: { archived: 108, skipped: 18, failed: 0, unknown: 0, remaining: 0 },
      items: [{ sessionId: "s1", result: "archived" }], nextCursor: "page-2" });
  } });
  await manage.get("a");
  const plan = await manage.preview("a", false);
  assert.equal(plan.eligible, 109);
  await assert.rejects(manage.archive(plan), operationUnknown);
  const sent = calls.filter(call => call.method === "workspace/archive/commit");
  assert.equal(sent.length, 1);
  assert.equal((await manage.recover()).operationId, sent[0].args.operationId);
});

test("CET-084 · 126-member preview, pinned option invalidation, restart and paged read-only reconciliation", async t => {
  const { host, connect } = bridge(t, 127);
  host.registry.archivedSessionIds.push("s126");
  host.facts.set("s0", { active: true });
  host.pending.add("s1");
  for (let i = 2; i < 16; i++) host.facts.set(`s${i}`, i < 4 ? { worktree: true } : { unknown: true });
  host.registry.pinnedSessionIds.push("s16");
  host.checked.fail = new Set(["s21", "s125"]);
  host.checked.lost = new Set(["s120"]);
  const first = await connect();
  assert.equal(first.store.getSnapshot().sessions.length, 1);
  const info = await first.manage.get("example");
  assert.equal(info.actions.remove, false);
  await assert.rejects(first.manage.remove(info), noPermission);
  const initial = await first.manage.preview("example", false);
  assert.equal(initial.eligible, 109);
  assert.equal((await first.manage.preview("example", true)).eligible, 110);
  await assert.rejects(first.manage.archive(initial), noPermission);
  const plan = await first.manage.preview("example", false);
  const started = first.manage.archive(plan);
  await assert.rejects(first.manage.archive(plan), noPermission);
  assert.deepEqual((await started).counts, { archived: 106, skipped: 17, failed: 2, unknown: 1, remaining: 0 });
  const original = await first.manage.recover();
  assert.equal(first.calls.filter(c => c.method === "workspace/archive/commit").length, 1);
  assert.equal(host.writes.length, 109);
  first.store.disconnect();
  host.restart();
  const second = await connect(caps.filter(cap => !cap.endsWith("commit")));
  const recovered = await second.manage.recover();
  assert.deepEqual(recovered, original);
  await assert.rejects(second.manage.status({ ...recovered, operationId: "other" }), noPermission);
  let result = await second.manage.status(recovered);
  assert.deepEqual(result.counts, { archived: 107, skipped: 17, failed: 2, unknown: 0, remaining: 0 });
  const all = [...result.items];
  while (result.nextCursor) {
    result = await second.manage.archivePage(result);
    all.push(...result.items);
  }
  assert.deepEqual(all.map(item => item.sessionId), host.sessions.slice(0, 126));
  assert.equal(await second.manage.recover(), null);
  assert.equal(host.writes.length, 109);
  assert.deepEqual(host.reads, [host.writes.find(w => w.sessionId === "s120").requestId]);
  assert.ok(second.calls.filter(c => c.args.operationId).every(c => c.method === "workspace/archive/status" && c.args.operationId === original.operationId));
});

for (const action of ["rename", "remove"]) test(`CET-084 · lost ${action} survives restart; only the original receipt settles it`, async t => {
  const { host, connect } = bridge(t);
  const first = await connect();
  host.checked.lost = new Set([action]);
  const info = await first.manage.get("example");
  await assert.rejects(action === "rename" ? first.manage.rename(info, "电脑已改名") : first.manage.remove(info), operationUnknown);
  const pending = await first.manage.recover();
  first.store.disconnect();
  host.restart();
  const { manage, store } = await connect(["workspace/list", "control/catalog", "workspace/operation/status"]);
  const current = store.getSnapshot().workspaces.find(w => w.workspaceId === "example");
  if (action === "rename") assert.equal(current.title, "电脑已改名");
  else assert.equal(current, undefined);
  assert.deepEqual(await manage.recover(), pending);
  assert.equal((await manage.status(pending)).state, "completed");
  assert.equal(await manage.recover(), null);
  assert.equal(host.writes.length, 1);
  assert.deepEqual(host.reads, [host.writes[0].requestId]);
});

test("CET-084 · closing after dispatch retains a lookup key, even if the response arrives", async t => {
  const { host, connect } = bridge(t);
  const { manage, calls } = await connect();
  let visible = true;
  host.checked.after = () => { visible = false; };
  await assert.rejects(manage.reorder(await manage.get("example"), undefined, () => visible), operationUnknown);
  const original = await manage.recover();
  assert.equal(original.action, "reorder");
  assert.equal((await manage.status(original)).state, "completed");
  assert.equal(await manage.recover(), null);
  assert.deepEqual(calls.filter(c => c.args.operationId).map(c => c.method), ["workspace/reorder", "workspace/operation/status"]);
  assert.equal(host.writes.length, 1);
});

test("CET-084 · expired/incomplete preview and a forged ticket cannot be committed", async t => {
  let complete = true;
  const { manage, calls, identity } = await setup(t, { rpc: ({ method, args }) => method === "workspace/archive/preview" && !complete
    ? ok({ ...args, complete, unarchived: 1, eligible: 0, revision: "p1", skippedByReason: { unknown: 1 } }) : undefined });
  await manage.get("a");
  const plan = await manage.preview("a", false);
  await assert.rejects(manage.archive({ ...plan, includePinned: true }), noPermission);
  identity.now += 60_001;
  await assert.rejects(manage.archive(plan), conflict);
  complete = false;
  await manage.get("a");
  await assert.rejects(manage.archive(await manage.preview("a", false)), noPermission);
  assert.equal(calls.some(c => c.method === "workspace/archive/commit"), false);
});

test("CET-084 · missing or mismatched response locks the original intent; a different login or host cannot see it", async t => {
  const storage = memory();
  let status = 0;
  const { manage, identity, calls, operations, store } = await setup(t, { storage, rpc({ method, args }) {
    if (method === "workspace/rename/checked") return ok({ state: "completed", workspaceId: "different", operationId: args.operationId, action: "rename", revision: "r2" });
    if (method !== "workspace/operation/status") return;
    ++status;
    if (status === 1) return failed("operation/unknown");
    return ok({ ...args, state: "unknown", action: status === 2 ? "remove" : "rename" });
  } });
  await assert.rejects(manage.rename(await manage.get("a"), "敏感标题"), operationUnknown);
  const op = await manage.recover();
  assert.ok(op);
  await assert.rejects(manage.rename(await manage.get("a"), "重试"), operationUnknown);
  assert.ok(![...storage.values.values()][0].includes("敏感标题"));
  await assert.rejects(manage.status(op), operationUnknown);
  await assert.rejects(manage.status(op), { code: "protocol/bad-frame" });
  assert.equal((await manage.status(op)).state, "unknown");
  const anotherHost = await setup(t, { storage, identity: fixture({ identity: identity.identity, hostId: `h_${"4".repeat(32)}` }) });
  const anotherLogin = await setup(t, { storage, identity: fixture({ identity: { ...identity.identity, loginSessionId: undefined } }) });
  for (const other of [anotherHost, anotherLogin]) {
    assert.equal(await other.manage.recover(), null);
    await assert.rejects(other.manage.status(op), noPermission);
    assert.equal(other.calls.some(c => c.args.operationId), false);
  }
  assert.deepEqual(await manage.recover(), op);
  assert.equal(calls.filter(c => c.method === "workspace/rename/checked").length, 1);
  await operations.retireScope(store.getSnapshot().active);
  assert.equal(await manage.recover(), null);
});
