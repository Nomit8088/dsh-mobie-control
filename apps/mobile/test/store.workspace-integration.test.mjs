/**
 * Store-level workspace behaviour (protocol §5.8/§5.9) with the fake AppClient.
 *
 * These cover the wiring the pure helpers cannot: what the store actually sends
 * on create, how a host without the capability degrades, and how filter state
 * survives a host refresh.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { createAppStore } from "../src/store/store.ts";
import { createFakeDeps } from "../src/store/fake-client.ts";
import { UNGROUPED_KEY } from "../src/store/workspaces.ts";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function workspaceRow(workspaceId, title, sessionCount = 0) {
  return {
    workspaceId,
    title,
    path: `D:/projects/${title}`,
    sessionCount,
    createdAt: "2026-10-18T00:00:00.000Z",
    updatedAt: "2026-10-19T00:00:00.000Z",
  };
}

/** A store connected to a fake host that advertises workspace support. */
async function connectedStore(options = {}) {
  const deps = createFakeDeps({
    workspaces: [workspaceRow("w1", "alpha", 1), workspaceRow("w2", "beta", 1)],
    defaultWorkspaceId: "w1",
    ...options,
  });
  const store = createAppStore(deps);
  await store.getState().init();
  await store.getState().connectCurrentHost();
  await flush();
  return { deps, store };
}

function lastCall(deps, method) {
  const calls = deps.client.calls.filter((call) => call.method === method);
  return calls[calls.length - 1];
}

test("connect loads workspaces alongside sessions", async () => {
  const { deps, store } = await connectedStore();
  const calls = deps.client.calls.map((call) => call.method);
  assert.ok(calls.includes("refreshWorkspaces"), "connecting must fetch the workspace list");
  const state = store.getState();
  assert.equal(state.workspaces?.items.length, 2);
  assert.equal(state.workspaces?.defaultWorkspaceId, "w1");
});

test("a host without the capability leaves workspaces null instead of erroring", async () => {
  const deps = createFakeDeps({ workspaceCapability: false });
  const store = createAppStore(deps);
  await store.getState().init();
  await store.getState().connectCurrentHost();
  await flush();
  const state = store.getState();
  assert.equal(state.workspaces, null, "the UI falls back to a flat list");
  assert.equal(state.workspacesError, undefined, "a missing capability is not an error");
});

test("create uses the same resolved current workspace as the visible session list", async () => {
  const { deps, store } = await connectedStore();
  await store.getState().createSession();
  await store.getState().sendChatMessage("first message", "queue");
  const call = lastCall(deps, "createSession");
  assert.deepEqual(call.args, { workspaceId: "w1" });
  assert.deepEqual(store.getState().workspaceFilter, ["w1"]);
  assert.equal(store.getState().createWorkspaceId, "w1");
});

test("an explicit workspaceId wins over the host default", async () => {
  const { deps, store } = await connectedStore();
  await store.getState().createSession({ workspaceId: "w2" });
  await store.getState().sendChatMessage("first message", "queue");
  assert.deepEqual(lastCall(deps, "createSession").args, { workspaceId: "w2" });
});

test("a remembered choice applies to later creates", async () => {
  const { deps, store } = await connectedStore();
  store.getState().setCreateWorkspace("w2");
  await store.getState().createSession();
  await store.getState().sendChatMessage("first message", "queue");
  assert.deepEqual(lastCall(deps, "createSession").args, { workspaceId: "w2" });
});

test("allowUngrouped opts out of the default for one call", async () => {
  const { deps, store } = await connectedStore();
  await store.getState().createSession({ allowUngrouped: true });
  await store.getState().sendChatMessage("first message", "queue");
  assert.deepEqual(lastCall(deps, "createSession").args, { allowUngrouped: true });
});

test("a workspace/not-found failure produces actionable copy and no retry", async () => {
  const error = new Error("workspace gone");
  error.code = "workspace/not-found";
  const deps = createFakeDeps({
    failCreate: error,
    workspaces: [workspaceRow("w1", "alpha")],
    defaultWorkspaceId: "w1",
  });
  const store = createAppStore(deps);
  await store.getState().init();
  await store.getState().connectCurrentHost();
  await flush();
  const before = deps.client.calls.filter((call) => call.method === "createSession").length;
  await store.getState().createSession();
  const ok = await store.getState().sendChatMessage("first message", "queue");
  assert.equal(ok, false);
  assert.match(store.getState().sendError ?? "", /目标工作区已不存在/);
  assert.equal(
    deps.client.calls.filter((call) => call.method === "createSession").length,
    before + 1,
    "create must never auto-retry (§4.4)",
  );
});

test("an attach failure tells the user the session exists but is ungrouped", async () => {
  const error = new Error("attached failed");
  error.code = "workspace/attach-failed";
  const deps = createFakeDeps({ failCreate: error, workspaces: [workspaceRow("w1", "alpha")] });
  const store = createAppStore(deps);
  await store.getState().init();
  await store.getState().connectCurrentHost();
  await flush();
  await store.getState().createSession();
  await store.getState().sendChatMessage("first message", "queue");
  assert.match(store.getState().sendError ?? "", /未能归入工作区/);
});

test("a missing configured default is reported, never silently ignored", async () => {
  const error = new Error("default missing");
  error.code = "workspace/default-unavailable";
  const deps = createFakeDeps({ failCreate: error, workspaces: [workspaceRow("w1", "alpha")] });
  const store = createAppStore(deps);
  await store.getState().init();
  await store.getState().connectCurrentHost();
  await flush();
  await store.getState().createSession();
  await store.getState().sendChatMessage("first message", "queue");
  assert.match(store.getState().sendError ?? "", /默认工作区不可用/);
});

test("selectWorkspace switches both the filter and the new-session target", async () => {
  const { store } = await connectedStore();
  store.getState().selectWorkspace("w2");
  assert.deepEqual(store.getState().workspaceFilter, ["w2"]);
  assert.equal(store.getState().createWorkspaceId, "w2");
  store.getState().selectWorkspace(undefined);
  assert.deepEqual(store.getState().workspaceFilter, ["w1"]);
  assert.equal(store.getState().createWorkspaceId, "w1");
});

test("a refreshed list drops filter entries for workspaces that disappeared", async () => {
  const { deps, store } = await connectedStore();
  store.getState().setWorkspaceFilter(["w1", "w2"]);
  deps.client.setWorkspaces?.([workspaceRow("w2", "beta", 1)]);
  await store.getState().refreshWorkspaces();
  assert.deepEqual(store.getState().workspaceFilter, ["w2"], "a deleted workspace must not keep filtering");
});

test("the Ungrouped sentinel survives a refresh as a filter entry", async () => {
  const { deps, store } = await connectedStore();
  store.getState().setWorkspaceFilter([UNGROUPED_KEY]);
  deps.client.setWorkspaces?.([workspaceRow("w1", "alpha", 1)]);
  await store.getState().refreshWorkspaces();
  assert.deepEqual(store.getState().workspaceFilter, [UNGROUPED_KEY]);
});

test("first creation waits for workspace list reconciliation and uses the first fallback when host default vanished", async () => {
  let resolve;
  const list = new Promise((yes) => { resolve = yes; });
  const deps = createFakeDeps();
  deps.client.refreshWorkspaces = () => list;
  const store = createAppStore(deps);
  try {
    await store.getState().init();
    const created = store.getState().createSession();
    await flush();
    assert.equal(deps.client.calls.some((call) => call.method === "createSession"), false);
    resolve({ items: [workspaceRow("w2", "beta"), workspaceRow("w3", "gamma")], defaultWorkspaceId: "removed", archivedSessionIds: [] });
    assert.equal(await created, true);
    assert.equal(await store.getState().sendChatMessage("first message", "queue"), true);
    assert.equal(store.getState().createWorkspaceId, "w2");
    assert.deepEqual(store.getState().workspaceFilter, ["w2"]);
    assert.deepEqual(lastCall(deps, "createSession").args, { workspaceId: "w2" });
  } finally { store.getState().dispose(); }
});

test("explicit ungrouped selection filters unowned sessions and opts out on creation", async () => {
  const { deps, store } = await connectedStore();
  try {
    store.getState().selectWorkspace(UNGROUPED_KEY);
    assert.equal(store.getState().createWorkspaceId, UNGROUPED_KEY);
    assert.deepEqual(store.getState().workspaceFilter, [UNGROUPED_KEY]);
    assert.equal(await store.getState().createSession(), true);
    assert.equal(await store.getState().sendChatMessage("first message", "queue"), true);
    assert.deepEqual(lastCall(deps, "createSession").args, { allowUngrouped: true });
  } finally { store.getState().dispose(); }
});

test("pending cards keep the workspace forwarded by the bridge", async () => {
  const { deps, store } = await connectedStore();
  deps.client.emitApproval?.({
    t: "approval/request",
    pendingId: "p_ws",
    sessionId: "s_1",
    agentId: "a_1",
    toolName: "bash",
    createdAt: 1_760_000_000_000,
    answerable: true,
    workspaceId: "w2",
  });
  await flush();
  assert.equal(store.getState().pending.p_ws?.workspaceId, "w2", "the approval centre groups by this");
});
