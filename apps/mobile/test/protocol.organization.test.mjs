/**
 * App data-layer protocol tests for the session-organization contract
 * (docs/archive/handoff/2026-10-21-session-organization.md §1.2/§3.1):
 * the `archived` filter on `session/list`, the five organization mutations and
 * session/fork at wire level, plus the §2.3 rule that an absent
 * `workspace/list.pinnedSessionIds` is never normalized into an empty array.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { AppClientImpl } from "../src/protocol/app-client.ts";
import { createNodeCrypto } from "../src/transport/node.ts";
import { FakeTransport, createFakeBridge, sleep, wireError } from "./protocol.fake-peer.mjs";

class MemoryStore {
  constructor() {
    this.map = new Map();
  }
  async get(key) {
    return this.map.get(key) ?? null;
  }
  async set(key, value) {
    this.map.set(key, value);
  }
  async delete(key) {
    this.map.delete(key);
  }
  async keys(prefix = "") {
    return [...this.map.keys()].filter((key) => key.startsWith(prefix));
  }
}

function makeEvents() {
  return {
    onPhase: () => undefined,
    onEvent: () => undefined,
    onAssistant: () => undefined,
    onSubEnd: () => undefined,
    onApproval: () => undefined,
    onQuestion: () => undefined,
    onInteractionClosed: () => undefined,
    onBindingRevoked: () => undefined,
    onResyncRequired: () => undefined,
    onAssistantRebaseline: () => undefined,
  };
}

/** Connected client with a mounted fake bridge; `client` is the concrete impl. */
async function makeApp(options = {}) {
  const transport = new FakeTransport();
  const crypto = createNodeCrypto();
  const device = await crypto.ensureIdentity();
  const bridge = await createFakeBridge(transport, {
    expectedDevice: device,
    ...(options.bridgeOptions ?? {}),
  });
  const binding = await bridge.hostBinding({ deviceId: device.deviceId, devicePubKey: device.publicKeyB64url });
  const client = new AppClientImpl({
    transport,
    crypto,
    store: new MemoryStore(),
    events: makeEvents(),
    appVersion: "0.0.1",
    platform: "test",
    backoff: { minMs: 5, maxMs: 15 },
  });
  await client.connectHost(binding);
  return { transport, bridge, client };
}

// ---------------------------------------------------------------------------
// session/list archived filter
// ---------------------------------------------------------------------------

test("session/list omits archived by default so a v1 host keeps seeing hidden rows", async () => {
  const { bridge, client } = await makeApp();
  bridge.listItems = [{ sessionId: "s_1", title: "One" }];
  const sessions = await client.refreshSessions();
  assert.equal(sessions.length, 1);
  const req = bridge.reqsFor("session/list").at(-1);
  assert.deepEqual(req.args, {}, "absent must stay absent, not be materialized as an explicit mode");
});

test("each filter mode is emitted verbatim on the wire", async () => {
  const { bridge, client } = await makeApp();
  for (const mode of ["hide", "show", "only"]) {
    await client.refreshSessions({ archived: mode });
    assert.deepEqual(bridge.reqsFor("session/list").at(-1).args, { archived: mode });
  }
  assert.equal(bridge.reqsFor("session/list").length, 3);
});

// ---------------------------------------------------------------------------
// Organization mutations
// ---------------------------------------------------------------------------

test("archiveSession sends stopActivity only when asked and returns the host's set", async () => {
  const { bridge, client } = await makeApp();
  bridge.on("session/archive", (args) => {
    assert.deepEqual(args, { sessionId: "s_1" });
    return { archivedSessionIds: ["s_9", "s_1"] };
  });
  assert.deepEqual(await client.archiveSession("s_1"), ["s_9", "s_1"]);

  let stopArgs;
  bridge.on("session/archive", (args) => {
    stopArgs = args;
    return { archivedSessionIds: ["s_1"] };
  });
  assert.deepEqual(await client.archiveSession("s_1", { stopActivity: true }), ["s_1"]);
  assert.deepEqual(stopArgs, { sessionId: "s_1", stopActivity: true }, "stopActivity is a boolean, never sent as false");
});

test("a refused archive keeps the frozen session/active wire code and is not retried", async () => {
  const { bridge, client } = await makeApp();
  bridge.on("session/archive", (args) => {
    assert.deepEqual(args, { sessionId: "s_1", stopActivity: true });
    return { __error: wireError("session/active", "会话正在运行") };
  });
  await assert.rejects(
    () => client.archiveSession("s_1", { stopActivity: true }),
    (error) => {
      assert.equal(error.code, "session/active");
      assert.equal(error.message, "会话正在运行");
      return true;
    },
  );
  assert.equal(bridge.reqsFor("session/archive").length, 1, "§4.4: non-idempotent mutations are never auto-retried");
});

test("unarchive/pin/unpin return the complete set from the host", async () => {
  const { bridge, client } = await makeApp();
  bridge.on("session/unarchive", () => ({ archivedSessionIds: ["s_9"] }));
  bridge.on("session/pin", () => ({ pinnedSessionIds: ["s_2", "s_1"] }));
  bridge.on("session/unpin", () => ({ pinnedSessionIds: [] }));

  assert.deepEqual(await client.unarchiveSession("s_1"), ["s_9"]);
  assert.deepEqual(await client.pinSession("s_1"), ["s_2", "s_1"]);
  assert.deepEqual(await client.unpinSession("s_1"), []);
  assert.deepEqual(bridge.reqsFor("session/unarchive").at(-1).args, { sessionId: "s_1" });
  assert.deepEqual(bridge.reqsFor("session/pin").at(-1).args, { sessionId: "s_1" });
  assert.deepEqual(bridge.reqsFor("session/unpin").at(-1).args, { sessionId: "s_1" });
});

test("reorderSession sends beforeSessionId only when present and keeps the sentinel container opaque", async () => {
  const { bridge, client } = await makeApp();
  bridge.on("session/reorder", (args) => {
    if (args.beforeSessionId === undefined) {
      return { workspaceId: "__ungrouped__", sessionIds: ["s_2", "s_1"] };
    }
    return { workspaceId: "w1", sessionIds: ["s_1", "s_2"] };
  });

  const moved = await client.reorderSession("s_1", "s_2");
  assert.deepEqual(moved, { workspaceId: "w1", sessionIds: ["s_1", "s_2"] });
  assert.deepEqual(bridge.reqsFor("session/reorder").at(-1).args, { sessionId: "s_1", beforeSessionId: "s_2" });

  // An ungrouped session is reorderable: the sentinel container must pass through
  // unvalidated (the phone has no "known workspace" requirement here).
  const appended = await client.reorderSession("s_1");
  assert.deepEqual(appended, { workspaceId: "__ungrouped__", sessionIds: ["s_2", "s_1"] });
  assert.deepEqual(bridge.reqsFor("session/reorder").at(-1).args, { sessionId: "s_1" });
});

test("a reorder failure surfaces session/reorder-failed without a retry", async () => {
  const { bridge, client } = await makeApp();
  bridge.on("session/reorder", () => ({ __error: wireError("session/reorder-failed", "ordering rejected") }));
  await assert.rejects(
    () => client.reorderSession("s_1", "s_2"),
    (error) => error.code === "session/reorder-failed",
  );
  assert.equal(bridge.reqsFor("session/reorder").length, 1);
});

test("forkSession returns the new session id and propagates fork failures", async () => {
  const { bridge, client } = await makeApp();
  bridge.on("session/fork", () => ({ sessionId: "s_forked" }));
  assert.deepEqual(await client.forkSession("s_1"), { sessionId: "s_forked" });
  assert.deepEqual(bridge.reqsFor("session/fork").at(-1).args, { sessionId: "s_1" });

  bridge.on("session/fork", () => ({ __error: wireError("session/fork-failed", "fork rejected") }));
  await assert.rejects(() => client.forkSession("s_1"), (error) => error.code === "session/fork-failed");
});

// ---------------------------------------------------------------------------
// workspace/list pinnedSessionIds (§2.1/§5.8.4)
// ---------------------------------------------------------------------------

test("workspace/list keeps an absent pin set absent instead of fabricating an empty array", async () => {
  const { bridge, client } = await makeApp();
  bridge.on("workspace/list", () => ({
    items: [{ workspaceId: "w1", title: "alpha", path: "D:/alpha", sessionCount: 1, createdAt: "a", updatedAt: "b" }],
    archivedSessionIds: ["s_9"],
  }));
  const value = await client.refreshWorkspaces();
  assert.deepEqual(value.archivedSessionIds, ["s_9"]);
  assert.equal("pinnedSessionIds" in value, false, "an older host exposes no pin set at all");
});

test("workspace/list carries the pin set through in host order", async () => {
  const { bridge, client } = await makeApp();
  bridge.on("workspace/list", () => ({
    items: [],
    archivedSessionIds: [],
    pinnedSessionIds: ["s_2", "s_1"],
  }));
  const value = await client.refreshWorkspaces();
  assert.deepEqual(value.pinnedSessionIds, ["s_2", "s_1"]);
});

test("a host without workspace/list still gets a null workspaces value", async () => {
  // Keep every required cap negotiable, but advertise no workspace/list: the
  // bridge must then never be asked for it.
  const { bridge, client } = await makeApp({
    bridgeOptions: {
      helloOkMutator: (frame) => ({ ...frame, caps: frame.caps.filter((cap) => cap !== "workspace/list") }),
    },
  });
  assert.equal(client.capabilities.includes("workspace/list"), false);
  assert.equal(await client.refreshWorkspaces(), null);
  assert.equal(bridge.reqsFor("workspace/list").length, 0, "no call is made without the capability");
});

// ---------------------------------------------------------------------------
// Recovery keeps the v1 default when no filter is supplied
// ---------------------------------------------------------------------------

test("recovery's internal session/list keeps the omitted (v1 hide) default", async () => {
  // This covers the LEGACY host shape: a host without `session/list/page`
  // still gets the global list during recovery, and it must keep the v1
  // default (no `archived` argument).
  const { bridge, client } = await makeApp({
    bridgeOptions: {
      helloOkMutator: (frame) => ({ ...frame, caps: frame.caps.filter((cap) => cap !== "session/list/page") }),
    },
  });
  bridge.listItems = [];
  const before = bridge.reqsFor("session/list").length;
  bridge.drop(4009, "host-restart");
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline && bridge.reqsFor("session/list").length <= before) await sleep(5);
  const recoveryReqs = bridge.reqsFor("session/list").slice(before);
  assert.equal(recoveryReqs.length, 1, "recovery re-reads the list exactly once");
  assert.deepEqual(recoveryReqs[0].args, {});
  // A reconnect really happened (not a no-op drop): the phase went through the
  // retry path back to ready.
  while (Date.now() < deadline && client.phase.kind !== "ready") await sleep(5);
  assert.equal(client.phase.kind, "ready");
});

test("a host that serves the scoped page skips the global list during recovery", async () => {
  const { bridge, client } = await makeApp();
  bridge.listItems = [];
  const before = bridge.reqsFor("session/list").length;
  bridge.drop(4009, "host-restart");
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline && client.phase.kind !== "ready") await sleep(5);
  assert.equal(client.phase.kind, "ready");
  assert.equal(
    bridge.reqsFor("session/list").length,
    before,
    "the store reads the current scope instead of scanning every session",
  );
});
