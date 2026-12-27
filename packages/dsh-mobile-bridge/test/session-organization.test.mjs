/**
 * Session organization (docs/shared/protocol.md §5.8):
 * archive-filter visibility, the bridge-owned manual order, and the five
 * organization verbs.
 *
 * Ordering baseline: `session/list` keeps the upstream order and only applies a
 * BRIDGE-OWNED manual order inside the container it belongs to. DSH's registry
 * `sessionIds` is membership, not display order (the desktop sorts by
 * `updatedAt`), so projecting it would flip the phone's list to "oldest first".
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Bridge } from "../src/bridge.ts";
import { BridgeStore, newStoreData } from "../src/store.ts";
import { WorkspaceService } from "../src/workspaces.ts";
import {
  SessionService,
  UNGROUPED_CONTAINER_KEY,
  containerKeyFor,
  effectiveContainerOrder,
  projectSessionOrder,
  reorderContainer,
} from "../src/sessions.ts";

const ORGANIZATION_CAPS = ["session/archive", "session/unarchive", "session/pin", "session/unpin", "session/reorder"];

// ---------------------------------------------------------------- pure ordering

function summaries(...entries) {
  return entries.map(([sessionId, workspaceId]) => ({ sessionId, ...(workspaceId === undefined ? {} : { workspaceId }) }));
}

test("containerKeyFor maps an unaccounted session to the sentinel container", () => {
  assert.equal(containerKeyFor("w1"), "w1");
  assert.equal(containerKeyFor(undefined), UNGROUPED_CONTAINER_KEY);
});

test("effectiveContainerOrder puts unknown members first and drops departed ones", () => {
  assert.deepEqual(effectiveContainerOrder(["a", "b", "c"], undefined), ["a", "b", "c"]);
  assert.deepEqual(effectiveContainerOrder(["a", "b", "c"], []), ["a", "b", "c"]);
  assert.deepEqual(effectiveContainerOrder(["a", "new", "b"], ["b", "a"]), ["new", "b", "a"]);
  assert.deepEqual(effectiveContainerOrder(["a", "b"], ["b", "gone", "a"]), ["b", "a"]);
  assert.deepEqual(effectiveContainerOrder([], ["a"]), []);
});

test("reorderContainer moves before an anchor, appends without one, and ignores a self anchor", () => {
  assert.deepEqual(reorderContainer(["a", "b", "c"], "c", "a"), ["c", "a", "b"]);
  assert.deepEqual(reorderContainer(["a", "b", "c"], "a", undefined), ["b", "c", "a"]);
  assert.deepEqual(reorderContainer(["a", "b", "c"], "b", "b"), ["a", "b", "c"]);
  assert.deepEqual(reorderContainer(["a", "b", "c"], "a", "gone"), ["b", "c", "a"]);
  assert.deepEqual(reorderContainer(["a", "b", "c"], "new", "b"), ["a", "new", "b", "c"]);
});

test("without a saved manual order the upstream order is returned untouched", () => {
  const items = summaries(["s3", "wa"], ["s1"], ["s2", "wb"]);
  assert.deepEqual(projectSessionOrder(items, undefined).map((row) => row.sessionId), ["s3", "s1", "s2"]);
  assert.deepEqual(projectSessionOrder(items, [], {}).map((row) => row.sessionId), ["s3", "s1", "s2"]);
});

test("pinned sessions lead in pin order and leave the remainder untouched", () => {
  const items = summaries(["s1", "wa"], ["s2", "wb"], ["s3", "wa"]);
  assert.deepEqual(projectSessionOrder(items, ["s3", "s1"]).map((row) => row.sessionId), ["s3", "s1", "s2"]);
  // A pinned id the phone cannot see (archived away) is skipped, not invented.
  assert.deepEqual(projectSessionOrder(items, ["missing", "s2"]).map((row) => row.sessionId), ["s2", "s1", "s3"]);
});

test("a saved order permutes only its own container, inside the slots it holds", () => {
  const items = summaries(["a1", "wa"], ["b1", "wb"], ["a2", "wa"], ["a3", "wa"], ["b2", "wb"]);
  const out = projectSessionOrder(items, undefined, { wa: ["a3", "a1", "a2"] });
  assert.deepEqual(out.map((row) => row.sessionId), ["a3", "b1", "a1", "a2", "b2"]);
});

test("a session the saved order predates surfaces first in its container", () => {
  const items = summaries(["a1", "wa"], ["a2", "wa"], ["aNew", "wa"]);
  const out = projectSessionOrder(items, undefined, { wa: ["a2", "a1"] });
  assert.deepEqual(out.map((row) => row.sessionId), ["aNew", "a2", "a1"]);
});

test("the ungrouped sentinel is the container of sessions without a workspaceId", () => {
  const items = summaries(["u1"], ["w1", "wa"], ["u2"]);
  const out = projectSessionOrder(items, undefined, { [UNGROUPED_CONTAINER_KEY]: ["u2", "u1"] });
  assert.deepEqual(out.map((row) => row.sessionId), ["u2", "w1", "u1"]);
});

// ------------------------------------------------------------- session service

function sessionService(ids, options = {}) {
  const rows = ids.map((sessionId) => ({ sessionId, cwd: "D:/a" }));
  const controller = {
    list: async () => ({ items: rows }),
    async *searchStream() {
      yield { type: "matches", items: rows };
      yield { type: "done", available: true, complete: true, hasMore: false };
    },
  };
  return new SessionService(controller, options);
}

test("archived rows follow the three filter modes and carry the archived flag", async () => {
  const service = sessionService(["s1", "s2", "s3"], { archivedSessionIds: () => ["s2"] });
  assert.deepEqual((await service.list()).items.map((row) => row.sessionId), ["s1", "s3"], "hide is the default");
  assert.deepEqual((await service.list({ archived: "hide" })).items.map((row) => row.sessionId), ["s1", "s3"]);

  const shown = await service.list({ archived: "show" });
  assert.deepEqual(shown.items.map((row) => row.sessionId), ["s1", "s2", "s3"]);
  assert.equal(shown.items.find((row) => row.sessionId === "s2").archived, true);
  assert.equal(shown.items.find((row) => row.sessionId === "s1").archived, undefined);

  const only = await service.list({ archived: "only" });
  assert.deepEqual(only.items.map((row) => row.sessionId), ["s2"]);
  assert.equal(only.items[0].archived, true);
});

test("search applies the same filter but never reorders the relevance ranking", async () => {
  const service = sessionService(["s9", "s2", "s1"], {
    archivedSessionIds: () => ["s2"],
    pinnedSessionIds: () => ["s1"],
  });
  const shown = await service.search({ query: "x", archived: "show" });
  assert.deepEqual(shown.items.map((row) => row.sessionId), ["s9", "s2", "s1"]);
  assert.equal(shown.items.find((row) => row.sessionId === "s1").pinned, true);
  assert.deepEqual((await service.search({ query: "x" })).items.map((row) => row.sessionId), ["s9", "s1"]);
  assert.deepEqual((await service.search({ query: "x", archived: "only" })).items.map((row) => row.sessionId), ["s2"]);
});

test("subagent rows stay invisible in every filter mode", async () => {
  const rows = [
    { sessionId: "s1" },
    { sessionId: "sub", origin: "subagent" },
  ];
  const service = new SessionService({ list: async () => ({ items: rows }) }, {});
  for (const mode of [undefined, "hide", "show", "only"]) {
    const value = await service.list(mode === undefined ? {} : { archived: mode });
    assert.deepEqual(value.items.map((row) => row.sessionId), mode === "only" ? [] : ["s1"]);
  }
});

test("pinned rows are flagged and projected first, in pin order", async () => {
  const service = sessionService(["s1", "s2", "s3"], { pinnedSessionIds: () => ["s3", "s1"] });
  const value = await service.list();
  assert.deepEqual(value.items.map((row) => row.sessionId), ["s3", "s1", "s2"]);
  assert.equal(value.items[0].pinned, true);
  assert.equal(value.items[2].pinned, undefined);
});

test("a host without a pin set neither flags nor reorders rows", async () => {
  const service = sessionService(["s1", "s2"], {});
  const value = await service.list();
  assert.deepEqual(value.items.map((row) => row.sessionId), ["s1", "s2"]);
  assert.equal(value.items.every((row) => row.pinned === undefined), true);
});

test("list applies a saved manual order inside the owning container only", async () => {
  const service = sessionService(["a1", "b1", "a2", "a3", "b2"], {
    workspaceOwnership: () => new Map([["a1", "wa"], ["a2", "wa"], ["a3", "wa"], ["b1", "wb"], ["b2", "wb"]]),
    manualOrder: { get: (key) => (key === "wa" ? ["a3", "a1", "a2"] : undefined), set: async () => undefined },
  });
  assert.deepEqual((await service.list()).items.map((row) => row.sessionId), ["a3", "b1", "a1", "a2", "b2"]);
});

test("ungrouped sessions read their saved order from the sentinel container", async () => {
  const service = sessionService(["u1", "u2", "w1"], {
    workspaceOwnership: () => new Map([["w1", "wa"]]),
    manualOrder: {
      get: (key) => (key === UNGROUPED_CONTAINER_KEY ? ["u2", "u1"] : undefined),
      set: async () => undefined,
    },
  });
  assert.deepEqual((await service.list()).items.map((row) => row.sessionId), ["u2", "u1", "w1"]);
});

// ----------------------------------------------------------- workspace service

function workspace(id, path, sessionIds = []) {
  return {
    id,
    defaultEnvironmentId: `e-${id}`,
    title: path.split(/[\\/]/).filter(Boolean).pop() ?? path,
    createdAt: "2026-10-18T00:00:00.000Z",
    updatedAt: "2026-10-19T00:00:00.000Z",
    sessionIds,
  };
}

function organizationFixture({ controller: overrides = {}, pinned } = {}) {
  const workspaces = [workspace("w1", "D:/a", ["s1", "s2"]), workspace("w2", "D:/b", ["s9"])];
  const calls = [];
  const registry = {
    list: () => workspaces,
    get: (id) => workspaces.find((item) => item.id === id),
    resolveBySession: id => workspaces.find(item => item.sessionIds.includes(id)),
    environments: {
      mainDirectory: id => id === 'e-w1' ? 'D:/a' : 'D:/b',
      get(id) { return { id, resources: [{ kind: 'dir', path: this.mainDirectory(id) }] }; },
    },
    archivedSessionIds: [],
    ...(pinned === undefined ? {} : { pinnedSessionIds: pinned }),
  };
  const controller = {
    create: async () => ({ workspace: { workspaceId: "w1", path: "D:/a", title: "a" } }),
    archiveSession: async (request) => {
      calls.push(["archiveSession", request]);
      return { archivedSessionIds: [request.sessionId] };
    },
    unarchiveSession: async (request) => {
      calls.push(["unarchiveSession", request]);
      return { archivedSessionIds: [] };
    },
    pinSession: async (request) => {
      calls.push(["pinSession", request]);
      return { pinnedSessionIds: [request.sessionId] };
    },
    unpinSession: async (request) => {
      calls.push(["unpinSession", request]);
      return { pinnedSessionIds: [] };
    },
    insertSessionBefore: async (request) => {
      calls.push(["insertSessionBefore", request]);
      return { workspace: { workspaceId: request.workspaceId, path: "D:/a", title: "a", sessionIds: [] } };
    },
    ...overrides,
  };
  const manualOrders = new Map();
  const manualOrder = {
    get: (key) => manualOrders.get(key),
    set: async (key, ids) => {
      calls.push(["manualOrder", key, [...ids]]);
      manualOrders.set(key, [...ids]);
    },
  };
  const logs = [];
  const service = new WorkspaceService(registry, controller, {
    manualOrder,
    log: (level, message) => logs.push([level, message]),
  });
  return { service, calls, manualOrders, logs };
}

test("archiveSession passes stopActivity through and returns the host archive set", async () => {
  const { service, calls } = organizationFixture();
  assert.deepEqual(await service.archiveSession({ sessionId: "s1", stopActivity: true }), { archivedSessionIds: ["s1"] });
  // `false` and omission are equivalent upstream, so the bridge forwards whatever it got.
  assert.deepEqual(await service.archiveSession({ sessionId: "s2", stopActivity: false }), { archivedSessionIds: ["s2"] });
  assert.deepEqual(await service.archiveSession({ sessionId: "s3" }), { archivedSessionIds: ["s3"] });
  assert.deepEqual(calls, [
    ["archiveSession", { sessionId: "s1", stopActivity: true }],
    ["archiveSession", { sessionId: "s2", stopActivity: false }],
    ["archiveSession", { sessionId: "s3" }],
  ]);
  await assert.rejects(() => service.archiveSession({ sessionId: "s1", stopActivity: "yes" }), (error) => error.code === "protocol/args-invalid");
});

test("a running session maps to session/active and keeps the host activity details", async () => {
  const { service } = organizationFixture({
    controller: {
      archiveSession: async () => {
        throw Object.assign(new Error("session s1 still has running work"), {
          code: "workspace/session-active",
          details: { sessionId: "s1", activity: [{ kind: "turn" }] },
        });
      },
    },
  });
  await assert.rejects(
    () => service.archiveSession({ sessionId: "s1" }),
    (error) => error.code === "session/active" && error.details.activity.length === 1,
  );
});

test("unknown sessions stay session/not-found and other failures use the verb code", async () => {
  const notFound = organizationFixture({
    controller: {
      pinSession: async () => {
        throw Object.assign(new Error("gone"), { code: "session/not-found" });
      },
    },
  });
  await assert.rejects(() => notFound.service.pinSession({ sessionId: "s1" }), (error) => error.code === "session/not-found");

  // The host reports "pinning an archived session" as a generic gateway/bad-request.
  const archivedPin = organizationFixture({
    controller: {
      pinSession: async () => {
        throw Object.assign(new Error("archived sessions cannot be pinned"), { code: "gateway/bad-request" });
      },
    },
  });
  await assert.rejects(() => archivedPin.service.pinSession({ sessionId: "s1" }), (error) => error.code === "session/pin-failed");

  const cases = [
    ["archiveSession", "session/archive-failed"],
    ["unarchiveSession", "session/unarchive-failed"],
    ["pinSession", "session/pin-failed"],
    ["unpinSession", "session/unpin-failed"],
  ];
  for (const [verb, code] of cases) {
    const broken = organizationFixture({
      controller: {
        [verb]: async () => {
          throw new Error("host exploded");
        },
      },
    });
    await assert.rejects(() => broken.service[verb]({ sessionId: "s1" }), (error) => error.code === code);
  }
});

test("a malformed host receipt never reaches the phone", async () => {
  const { service } = organizationFixture({ controller: { pinSession: async () => ({ pinnedSessionIds: "s1" }) } });
  await assert.rejects(() => service.pinSession({ sessionId: "s1" }), (error) => error.code === "internal/upstream-error");
});

test("the organization surface needs all five controller verbs", async () => {
  const partial = organizationFixture({ controller: { insertSessionBefore: undefined } });
  assert.equal(partial.service.organizationAvailable, false);
  await assert.rejects(() => partial.service.pinSession({ sessionId: "s1" }), (error) => error.code === "workspace/unavailable");
  await assert.rejects(() => partial.service.reorderSession({ sessionId: "s1" }, []), (error) => error.code === "workspace/unavailable");
  assert.deepEqual(partial.calls, []);
  assert.equal(new WorkspaceService(undefined, undefined).organizationAvailable, false);
  assert.equal(organizationFixture().service.organizationAvailable, true);
});

test("reorderSession writes the bridge order and mirrors it into the registry", async () => {
  const { service, calls, manualOrders, logs } = organizationFixture();
  const sessions = [
    { sessionId: "s1", workspaceId: "w1" },
    { sessionId: "s2", workspaceId: "w1" },
    { sessionId: "s9", workspaceId: "w2" },
  ];
  const value = await service.reorderSession({ sessionId: "s2", beforeSessionId: "s1" }, sessions);
  assert.deepEqual(value, { workspaceId: "w1", sessionIds: ["s2", "s1"] });
  assert.deepEqual(manualOrders.get("w1"), ["s2", "s1"]);
  assert.deepEqual(calls, [
    ["manualOrder", "w1", ["s2", "s1"]],
    ["insertSessionBefore", { workspaceId: "w1", sessionId: "s2", beforeSessionId: "s1" }],
  ]);
  assert.deepEqual(logs, []);
});

test("reorderSession appends at the end when no anchor is given", async () => {
  const { service, calls } = organizationFixture();
  const sessions = [
    { sessionId: "s1", workspaceId: "w1" },
    { sessionId: "s2", workspaceId: "w1" },
  ];
  assert.deepEqual(await service.reorderSession({ sessionId: "s1" }, sessions), { workspaceId: "w1", sessionIds: ["s2", "s1"] });
  assert.deepEqual(calls.at(-1), ["insertSessionBefore", { workspaceId: "w1", sessionId: "s1" }]);
});

test("a session the saved order predates stays first across a reorder", async () => {
  const { service, manualOrders } = organizationFixture();
  manualOrders.set("w1", ["s1", "s2"]);
  const sessions = [
    { sessionId: "s1", workspaceId: "w1" },
    { sessionId: "s2", workspaceId: "w1" },
    { sessionId: "s3", workspaceId: "w1" },
  ];
  const value = await service.reorderSession({ sessionId: "s1" }, sessions);
  assert.deepEqual(value.sessionIds, ["s3", "s2", "s1"]);
});

test("an ungrouped session reorders in the sentinel container with no registry write", async () => {
  const { service, calls, manualOrders } = organizationFixture();
  const sessions = [{ sessionId: "u1" }, { sessionId: "u2" }, { sessionId: "s1", workspaceId: "w1" }];
  const value = await service.reorderSession({ sessionId: "u2", beforeSessionId: "u1", workspaceId: UNGROUPED_CONTAINER_KEY }, sessions);
  assert.deepEqual(value, { workspaceId: UNGROUPED_CONTAINER_KEY, sessionIds: ["u2", "u1"] });
  assert.deepEqual(manualOrders.get(UNGROUPED_CONTAINER_KEY), ["u2", "u1"]);
  assert.deepEqual(calls, [["manualOrder", UNGROUPED_CONTAINER_KEY, ["u2", "u1"]]]);
});

test("reorderSession rejects a workspaceId or anchor that disagrees with the container", async () => {
  const { service, calls } = organizationFixture();
  const sessions = [
    { sessionId: "s1", workspaceId: "w1" },
    { sessionId: "s9", workspaceId: "w2" },
  ];
  await assert.rejects(() => service.reorderSession({ sessionId: "s1", workspaceId: "w2" }, sessions), (error) => error.code === "protocol/args-invalid");
  await assert.rejects(() => service.reorderSession({ sessionId: "s1", beforeSessionId: "s9" }, sessions), (error) => error.code === "protocol/args-invalid");
  await assert.rejects(() => service.reorderSession({ sessionId: "", beforeSessionId: undefined }, sessions), (error) => error.code === "protocol/args-invalid");
  assert.deepEqual(calls, []);
});

test("a failing registry mirror only logs: the phone order still lands", async () => {
  const { service, manualOrders, logs } = organizationFixture({
    controller: {
      insertSessionBefore: async () => {
        throw new Error("workspace/move-invalid");
      },
    },
  });
  const sessions = [
    { sessionId: "s1", workspaceId: "w1" },
    { sessionId: "s2", workspaceId: "w1" },
  ];
  const value = await service.reorderSession({ sessionId: "s2", beforeSessionId: "s1" }, sessions);
  assert.deepEqual(value.sessionIds, ["s2", "s1"]);
  assert.deepEqual(manualOrders.get("w1"), ["s2", "s1"]);
  assert.equal(logs.length, 1);
  assert.equal(logs[0][0], "warn");
});

test("workspace/list reports the pin set only when the registry exposes one", () => {
  const withPins = organizationFixture({ pinned: ["s2", "s1"] });
  assert.deepEqual(withPins.service.list([]).pinnedSessionIds, ["s2", "s1"]);
  assert.deepEqual(withPins.service.pinnedSessionIds(), ["s2", "s1"]);

  const without = organizationFixture({});
  assert.equal(without.service.list([]).pinnedSessionIds, undefined);
  assert.equal(without.service.pinnedSessionIds(), undefined);
});

// --------------------------------------------------------------- rpc dispatch

function bridgeFixture() {
  const bridge = new Bridge({ get: () => undefined }, { dataDir: ".tmp/unused-session-organization" });
  bridge.store = { current: { version: 3 } };
  bridge.platformPlane = { admission: { recheckConnection: () => ({ admit: true }) } };
  const calls = [];
  bridge.sessions = {
    searchAvailable: true,
    list: async (args) => {
      calls.push(["list", args]);
      return { items: [] };
    },
    search: async (args, scope) => {
      assert.equal(scope.fullAccess, true);
      assert.equal(scope.connectionId, "conn1");
      calls.push(["search", args]);
      return { items: [], hasMore: false };
    },
    listVisible: async () => [],
  };
  bridge.workspaces = {
    available: true,
    organizationAvailable: true,
    archiveSession: async (args) => {
      calls.push(["archive", args]);
      return { archivedSessionIds: ["s1"] };
    },
    unarchiveSession: async (args) => {
      calls.push(["unarchive", args]);
      return { archivedSessionIds: [] };
    },
    pinSession: async (args) => {
      calls.push(["pin", args]);
      return { pinnedSessionIds: ["s1"] };
    },
    unpinSession: async (args) => {
      calls.push(["unpin", args]);
      return { pinnedSessionIds: [] };
    },
    reorderSession: async (args, sessions) => {
      calls.push(["reorder", args, sessions]);
      return { workspaceId: "w1", sessionIds: ["s1"] };
    },
  };
  const connection = {
    id: "conn1", generation: 1, negotiatedCapabilities: ["session/search"],
    platformPrincipal: { accountId: "acc_1" }, platformAuthorization: { mode: "exclusive" },
    bindingId: "b1", deviceId: "d1", authEpoch: 1, capturePublicationGuard: () => () => {}, close: () => undefined,
  };
  const rpc = (method, args) => bridge.handleRequest(connection, { t: "req", id: "r1", method, args });
  return { bridge, calls, rpc, connection };
}

test("search negotiation distinguishes full and restricted providers and honors the connection offer", async () => {
  const { bridge, calls, rpc, connection } = bridgeFixture();
  const hasSearch = (shared, caps) => bridge.platformCapabilities(shared, undefined, caps).includes("session/search");
  assert.equal(hasSearch(false), true);
  assert.equal(hasSearch(true), false);
  bridge.sessions.searchAvailable = false;
  bridge.sessions.scopedSearchAvailable = true;
  assert.equal(hasSearch(false), false);
  assert.equal(hasSearch(true), true);
  assert.equal(hasSearch(true, []), false);
  connection.negotiatedCapabilities = [];
  const result = await rpc("session/search", { query: "x" });
  assert.equal(result.error.code, "protocol/unsupported-capability");
  assert.deepEqual(calls, []);
});

test("session/list and session/search parse the optional archived filter", async () => {
  const { calls, rpc } = bridgeFixture();
  assert.equal((await rpc("session/list", {})).ok, true);
  assert.equal((await rpc("session/list", { archived: "show" })).ok, true);
  assert.equal((await rpc("session/search", { query: "x", archived: "only", cursor: "page-2" })).ok, true);
  assert.deepEqual(calls, [
    ["list", {}],
    ["list", { archived: "show" }],
    ["search", { query: "x", archived: "only", cursor: "page-2" }],
  ]);
});

test("an illegal archived filter is rejected instead of silently defaulted", async () => {
  const { calls, rpc } = bridgeFixture();
  for (const archived of ["all", "", "SHOW", 1, null, true, ["show"]]) {
    const response = await rpc("session/list", { archived });
    assert.equal(response.ok, false, "archived=" + JSON.stringify(archived));
    assert.equal(response.error.code, "protocol/args-invalid");
  }
  assert.deepEqual(calls, []);
});

test("the five organization methods dispatch to the validated adapter", async () => {
  const { calls, rpc } = bridgeFixture();
  assert.equal((await rpc("session/archive", { sessionId: "s1", stopActivity: true })).ok, true);
  assert.equal((await rpc("session/unarchive", { sessionId: "s1" })).ok, true);
  assert.equal((await rpc("session/pin", { sessionId: "s1" })).ok, true);
  assert.equal((await rpc("session/unpin", { sessionId: "s1" })).ok, true);
  const reorder = await rpc("session/reorder", { sessionId: "s1", beforeSessionId: "s2", workspaceId: "w1" });
  assert.equal(reorder.ok, true);
  assert.deepEqual(calls.map((call) => call[0]), ["archive", "unarchive", "pin", "unpin", "list", "reorder"]);
  assert.deepEqual(calls[0][1], { sessionId: "s1", stopActivity: true });
  // Membership for the move is the COMPLETE (show) view, not the caller's filter.
  assert.deepEqual(calls[4][1], { archived: "show" });
  assert.deepEqual(calls[5][1], { sessionId: "s1", beforeSessionId: "s2", workspaceId: "w1" });
});

test("organization methods require a sessionId before reaching the adapter", async () => {
  const { calls, rpc } = bridgeFixture();
  for (const method of ORGANIZATION_CAPS) {
    const response = await rpc(method, {});
    assert.equal(response.ok, false, method);
    assert.equal(response.error.code, "protocol/args-invalid");
  }
  assert.deepEqual(calls, []);
});

test("capability advertisement withholds organization without the full surface", () => {
  const { bridge } = bridgeFixture();
  bridge.workspaces = { available: true, organizationAvailable: false };
  const partial = bridge.capabilities();
  assert.ok(partial.includes("workspace/list"));
  for (const cap of ORGANIZATION_CAPS) assert.equal(partial.includes(cap), false, cap);

  bridge.workspaces = { available: true, organizationAvailable: true };
  const full = bridge.capabilities();
  for (const cap of ORGANIZATION_CAPS) assert.ok(full.includes(cap), cap);
});

test("a host with no workspace registry advertises no organization capability", () => {
  const bridge = new Bridge({ get: () => undefined }, {});
  const caps = bridge.capabilities();
  for (const cap of ORGANIZATION_CAPS) assert.equal(caps.includes(cap), false, cap);
  assert.equal(caps.includes("workspace/list"), false);
});

// ------------------------------------------------------------------ durability

test("manualOrders survive a reload and a pre-feature store reads as no order", async () => {
  const root = join(process.cwd(), ".tmp", "unit-session-organization", String(process.pid));
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  try {
    const store = new BridgeStore({ dataDir: root });
    await store.initialize(
      newStoreData({
        host: { hostId: "h_test", hostName: "test", publicKey: "pk", privateKey: "sk", createdAt: 1 },
        tls: { certPem: "unused", keyPem: "unused", spkiFingerprint: "fp", createdAt: 1, hostName: "test" },
      }),
    );
    // A store written before this feature has no `manualOrders` key at all, and
    // Ordering is optional within the current authorization generation.
    assert.equal(store.current.manualOrders, undefined);
    assert.equal(store.current.version, 3);

    await store.mutate((state) => {
      const orders = state.manualOrders ?? {};
      orders.w1 = ["s2", "s1"];
      orders[UNGROUPED_CONTAINER_KEY] = ["u2", "u1"];
      state.manualOrders = orders;
    });

    const reloaded = new BridgeStore({ dataDir: root });
    const data = await reloaded.load();
    assert.deepEqual(data.manualOrders, { w1: ["s2", "s1"], [UNGROUPED_CONTAINER_KEY]: ["u2", "u1"] });
    assert.equal(data.version, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
