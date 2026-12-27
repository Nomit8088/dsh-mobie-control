import { test } from "node:test";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { WorkspaceService } from "../src/workspaces.ts";
import { SessionService, mapCreateError } from "../src/sessions.ts";
import { BridgeError } from "../../mobile-protocol/src/errors.ts";

function registry(workspaces, archived = []) {
  const envs = new Map(workspaces.map(({ defaultEnvironmentId: id, environment }) => [id, environment]));
  return {
    list: () => workspaces,
    get: (id) => workspaces.find((workspace) => workspace.id === id),
    resolveBySession: id => workspaces.find(item => item.sessionIds.includes(id)),
    environments: { get: id => envs.get(id), mainDirectory: id => envs.get(id).resources[0].path },
    archivedSessionIds: archived,
    add(item) {
      workspaces.push(item);
      envs.set(item.defaultEnvironmentId, item.environment);
    },
  };
}

function workspace(id, path, sessionIds = []) {
  return {
    id,
    defaultEnvironmentId: `e-${id}`,
    environment: { id: `e-${id}`, resources: [{ kind: "dir", path }] },
    title: path.split(/[\\/]/).filter(Boolean).pop() ?? path,
    createdAt: "2026-10-18T00:00:00.000Z",
    updatedAt: "2026-10-19T00:00:00.000Z",
    sessionIds,
  };
}

/** Controller whose create() succeeds and echoes the canonical path. */
function controller(store) {
  const calls = [];
  return {
    calls,
    async create(request) {
      calls.push(request);
      store?.add(workspace("ws-created", request.path));
      return { workspace: { workspaceId: "ws-created", path: request.path, title: "created" } };
    },
  };
}

test("list projects registry order and counts only visible sessions", () => {
  const service = new WorkspaceService(
    registry([workspace("w1", "D:/a", ["s1", "s2"]), workspace("w2", "D:/b", ["s3"])]),
    controller(),
  );
  const value = service.list([
    { sessionId: "s1", workspaceId: "w1" },
    { sessionId: "s3", workspaceId: "w2" },
    { sessionId: "s9" }, // Ungrouped: must not inflate any workspace count
  ]);
  assert.deepEqual(value.items.map((item) => item.workspaceId), ["w1", "w2"]);
  assert.equal(value.items[0].sessionCount, 1, "archived/hidden sessions are already excluded from the input");
  assert.equal(value.items[1].sessionCount, 1);
});

test("ownershipIndex maps accounted sessions and leaves strays ungrouped", () => {
  const service = new WorkspaceService(registry([workspace("w1", "D:/a", ["s1", "s2"])]), controller());
  const index = service.ownershipIndex();
  assert.equal(index.get("s1"), "w1");
  assert.equal(index.get("s2"), "w1");
  assert.equal(index.get("s3"), undefined);
  assert.equal(service.workspaceIdFor("s3"), undefined);
});

test("list reports the archived set from the registry", () => {
  const service = new WorkspaceService(registry([workspace("w1", "D:/a")], ["gone-1", "gone-2"]), controller());
  assert.deepEqual(service.list([]).archivedSessionIds, ["gone-1", "gone-2"]);
});

test("runningCount rides on the same scan so unopened workspaces can report activity", () => {
  // The phone loads only the current workspace's page, so this count is the only
  // way a workspace the user is NOT looking at can show that an agent is working.
  const service = new WorkspaceService(
    registry([workspace("w1", "D:/a", ["s1", "s2", "s3"]), workspace("w2", "D:/b", ["s4"]), workspace("w3", "D:/c")]),
    controller(),
  );
  const value = service.list([
    { sessionId: "s1", workspaceId: "w1", running: true },
    { sessionId: "s2", workspaceId: "w1", running: true },
    { sessionId: "s3", workspaceId: "w1", running: false },
    { sessionId: "s4", workspaceId: "w2", running: true },
    // Ungrouped running sessions must not inflate any workspace.
    { sessionId: "s9", running: true },
  ]);
  assert.deepEqual(value.items.map((item) => [item.workspaceId, item.sessionCount, item.runningCount]), [
    ["w1", 3, 2],
    ["w2", 1, 1],
    // An idle workspace is a fact the host can see, so it is 0 — not absent.
    ["w3", 0, 0],
  ]);
});

test("runningCount counts only sessions the phone may actually see", () => {
  // `list()` is fed the already-filtered visible rows (§5.8.2), so an archived
  // running session is absent from the input and cannot be counted.
  const service = new WorkspaceService(registry([workspace("w1", "D:/a", ["s-live", "s-archived"])], ["s-archived"]), controller());
  const value = service.list([{ sessionId: "s-live", workspaceId: "w1", running: true }]);
  assert.equal(value.items[0].runningCount, 1);
  assert.equal(value.items[0].sessionCount, 1);
});

const defaultWorkspacePath = realpathSync.native(process.cwd());

test("a configured default workspace is reported without any create call", () => {
  const ctrl = controller();
  const service = new WorkspaceService(registry([workspace("w1", defaultWorkspacePath)]), ctrl, { defaultWorkspacePath });
  const value = service.list([]);
  assert.equal(value.defaultWorkspaceId, "w1");
  assert.equal(ctrl.calls.length, 0, "reporting a default must not create anything");
});

test("resolveDefault reuses an existing workspace for the configured path", async () => {
  const ctrl = controller();
  const service = new WorkspaceService(registry([workspace("w1", defaultWorkspacePath)]), ctrl, { defaultWorkspacePath });
  assert.equal(await service.resolveDefault(), "w1");
  assert.equal(ctrl.calls.length, 0);
});

test("resolveDefault creates the workspace when the path is not yet registered", async () => {
  const store = registry([]);
  const ctrl = controller(store);
  const service = new WorkspaceService(store, ctrl, { defaultWorkspacePath });
  assert.equal(await service.resolveDefault(), "ws-created");
  assert.deepEqual(ctrl.calls, [{ path: defaultWorkspacePath }]);
});

test("resolveDefault memoizes concurrent resolution into one create call", async () => {
  const store = registry([]);
  const ctrl = controller(store);
  const service = new WorkspaceService(store, ctrl, { defaultWorkspacePath });
  const results = await Promise.all([service.resolveDefault(), service.resolveDefault(), service.resolveDefault()]);
  assert.deepEqual(results, ["ws-created", "ws-created", "ws-created"]);
  assert.equal(ctrl.calls.length, 1, "concurrent resolves must share one create");
});

test("a failing create surfaces as workspace/default-unavailable, never as silence", async () => {
  const failing = {
    async create() {
      throw new BridgeError("workspace/invalid-path", "no such directory");
    },
  };
  const service = new WorkspaceService(registry([]), failing, { defaultWorkspacePath });
  await assert.rejects(
    () => service.resolveDefault(),
    (error) => error.code === "workspace/default-unavailable" && error.details.path === defaultWorkspacePath && !error.message.includes("no such directory"),
  );
});

test("a host without a workspace registry does not advertise the capability", () => {
  const service = new WorkspaceService(undefined, undefined);
  assert.equal(service.available, false);
  assert.throws(() => service.list([]), (error) => error.code === "workspace/unavailable");
  assert.deepEqual(service.archivedSessionIds(), []);
  assert.equal(service.ownershipIndex().size, 0);
});

test("sessions carry the derived workspaceId and hide subagent rows", async () => {
  const ctrl = {
    async list() {
      return {
        items: [
          { sessionId: "s1", cwd: "D:/a" },
          { sessionId: "s2", cwd: "D:/a", origin: "subagent" },
        ],
      };
    },
  };
  const service = new SessionService(ctrl, {
    workspaceOwnership: () => new Map([["s1", "w1"]]),
    archivedSessionIds: () => [],
  });
  const value = await service.list();
  assert.equal(value.items.length, 1);
  assert.equal(value.items[0].sessionId, "s1");
  assert.equal(value.items[0].workspaceId, "w1");
});

test("archived sessions are hidden from list and search alike", async () => {
  const ctrl = {
    async list() {
      return { items: [{ sessionId: "s1", cwd: "D:/a" }, { sessionId: "s2", cwd: "D:/a" }] };
    },
    async *searchStream() {
      yield { type: "matches", items: [{ sessionId: "s2", cwd: "D:/a" }] };
      yield { type: "done", available: true, complete: true, hasMore: false };
    },
  };
  const service = new SessionService(ctrl, { archivedSessionIds: () => ["s2"] });
  assert.deepEqual((await service.list()).items.map((row) => row.sessionId), ["s1"]);
  assert.deepEqual((await service.search({ query: "x" })).items, []);
});

test("blank true is hidden while false and missing remain visible without titles", async () => {
  const rows = [
    { sessionId: "blank", cwd: "D:/a", blank: true },
    { sessionId: "nonblank", cwd: "D:/a", blank: false },
    { sessionId: "unknown", cwd: "D:/a" },
  ];
  const service = new SessionService({ list: async () => ({ items: rows }) }, { archivedSessionIds: () => [] });
  const value = await service.list();
  assert.deepEqual(value.items.map((item) => item.sessionId), ["nonblank", "unknown"]);
  assert.equal(value.items[0].blank, false);
  assert.equal(Object.hasOwn(value.items[1], "blank"), false, "unknown must not become false");
});

test("create rejects workspaceId together with cwd before calling upstream", async () => {
  let called = false;
  const ctrl = {
    async create() {
      called = true;
      return { sessionId: "s1" };
    },
  };
  const service = new SessionService(ctrl, {});
  await assert.rejects(
    () => service.create({ workspaceId: "w1", cwd: "D:/a" }),
    (error) => error.code === "protocol/args-invalid",
  );
  assert.equal(called, false);
});

test("create reports the workspace it was given so the phone can place the row", async () => {
  const ctrl = {
    async create(request) {
      assert.equal(request.workspaceId, "w1");
      return { sessionId: "s1" };
    },
  };
  const service = new SessionService(ctrl, {});
  assert.deepEqual(await service.create({ workspaceId: "w1" }), { sessionId: "s1", workspaceId: "w1" });
});

test("create without a workspace omits the field instead of inventing one", async () => {
  const ctrl = { async create() { return { sessionId: "s1" }; } };
  const service = new SessionService(ctrl, {});
  assert.deepEqual(await service.create({}), { sessionId: "s1" });
});

test("an explicit cwd stays ungrouped even when it matches the default main directory", async () => {
  const store = registry([workspace("w1", defaultWorkspacePath)]);
  const workspaces = new WorkspaceService(store, controller(store), { defaultWorkspacePath });
  const ctrl = { async create(request) {
    assert.deepEqual(request, { cwd: defaultWorkspacePath });
    return { sessionId: "unowned" };
  } };
  const sessions = new SessionService(ctrl, { workspaceOwnership: () => workspaces.ownershipIndex() });
  assert.deepEqual(await sessions.create({ cwd: defaultWorkspacePath }), { sessionId: "unowned" });
  assert.equal(workspaces.workspaceIdFor("unowned"), undefined);
});

test("create maps workspace failures to distinct phone-facing codes", () => {
  assert.equal(mapCreateError({ code: "workspace/not-found", message: "gone" }).code, "workspace/not-found");
  const attach = mapCreateError({
    code: "session/workspace-attach-failed",
    message: "created but ungrouped",
    details: { sessionId: "s1", workspaceId: "w1" },
  });
  assert.equal(attach.code, "workspace/attach-failed");
  assert.deepEqual(attach.details, { sessionId: "s1", workspaceId: "w1" });
  assert.equal(mapCreateError({ code: "gateway/bad-request", message: "both" }).code, "protocol/args-invalid");
});
