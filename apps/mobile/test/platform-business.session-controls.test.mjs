import assert from "node:assert/strict";
import test from "node:test";
import { connectShared, fixture, HISTORY, ok } from "./platform-business-harness.mjs";

const defaultModel = { provider: "host-provider", model: "host-model" };
const modelOption = { ...defaultModel, id: "host-provider/host-model", label: "Host Model", reasoningEfforts: ["off", "high"] };
const catalog = { models: [modelOption], presets: [], permissions: [], canSelectModel: true, canSelectPreset: false,
  canSelectPermission: false, canManageWorkspaces: false };
const commands = [{ name: "context", description: "Show context" }, { name: "attach", description: "Requires a file", attachments: true }];

function hostInfo(method) {
  switch (method) {
    case "host/info": return ok({ caps: ["session/list", "session/history", "session/settings/get", "session/settings/update",
      "control/catalog", "command/list", "command/execute", "skill/list"] });
    case "session/list": return ok({ items: [{ sessionId: "S" }, { sessionId: "T" }] });
    case "session/history": return ok(HISTORY);
  }
}

function settings(sessionId, model = defaultModel) {
  return { sessionId, model, blank: false, running: false };
}

test("managed controls read host options, confirm model and effort, and explicitly execute only a listed command", async (t) => {
  const calls = [];
  const { store } = await connectShared(t, fixture({ shared: true }), { rpc: ({ method, args }) => {
    calls.push({ method, args });
    switch (method) {
      case "control/catalog": return ok(catalog);
      case "session/settings/get": return ok(settings(args.sessionId));
      case "session/settings/update": return ok(settings(args.sessionId, args.model));
      case "command/list": return ok({ commands });
      case "command/execute": return ok({ kind: "success", commandId: "recorded", text: "Context summary" });
      default: return hostInfo(method);
    }
  } });
  await store.openHistory("S");
  assert.deepEqual(await store.loadSessionModel(), { catalog, settings: settings("S") });
  const model = { ...defaultModel, reasoningEffort: "high" };
  assert.deepEqual(await store.updateSessionModel(model), settings("S", model));
  const update = calls.find((row) => row.method === "session/settings/update").args;
  assert.match(update.operationId, /^bop_[\w-]{22}$/);
  assert.equal(update.sessionId, "S");
  assert.deepEqual(update.model, model);

  await assert.rejects(store.executeCommand("context"), { code: "permission/denied" });
  assert.deepEqual(await store.listCommands(), commands);
  await assert.rejects(store.executeCommand("attach"), { code: "permission/denied" });
  await assert.rejects(store.executeCommand("unknown"), { code: "permission/denied" });
  assert.deepEqual(await store.executeCommand("context", "  summary  "), { kind: "success", commandId: "recorded", text: "Context summary" });
  const executions = calls.filter((row) => row.method === "command/execute");
  assert.equal(executions.length, 1);
  const execution = executions[0].args;
  assert.match(execution.operationId, /^bop_[\w-]{22}$/);
  assert.deepEqual(execution, { sessionId: "S", operationId: execution.operationId, requestId: execution.operationId.slice(4), name: "context", args: "summary" });
});

test("an unknown compact survives reconnect in its original session and reads back the same operation without replay", async (t) => {
  const host = fixture({ shared: true });
  let dispatched;
  let executions = 0;
  let settlementAvailable = false;
  const { store } = await connectShared(t, host, { rpc: ({ method, args }) => {
    if (method === "command/list") return ok({ commands: [{ name: "compact", description: "Compact history" }] });
    if (method === "command/execute") {
      executions++;
      dispatched = args.operationId;
      return { ok: false, error: { code: "operation/unknown" } };
    }
    if (method === "session/operation/get") {
      assert.equal(args.operationId, dispatched);
      return settlementAvailable ? ok({ operationId: dispatched, sessionId: "S", status: "committed" })
        : { ok: false, error: { code: "resource/not-found" } };
    }
    return hostInfo(method);
  } });
  await store.openHistory("S");
  await store.listCommands();
  await assert.rejects(store.executeCommand("compact"), { code: "operation/unknown" });
  assert.equal(store.getPendingCompaction().operationId, dispatched);
  assert.equal(store.getPendingCompaction().status, "unknown");
  await assert.rejects(store.executeCommand("compact"), { code: "operation/unknown" });
  assert.equal(executions, 1);

  await store.openHistory("T");
  assert.equal(store.getPendingCompaction(), undefined);
  store.disconnect();
  assert.deepEqual(await store.connect({ hostId: host.verifiedBinding.hostId, registrationId: host.registrationId }), { ok: true });
  await store.loadCapabilities();
  await store.listSessions();
  await store.openHistory("S");
  assert.equal(store.getPendingCompaction().operationId, dispatched);
  assert.equal(await store.readCommandOperation(dispatched), "unknown");
  assert.equal(store.getSnapshot().sessionId, "S");
  settlementAvailable = true;
  assert.equal(await store.readCommandOperation(dispatched), "success");
  store.clearPendingCompaction(dispatched);
  assert.equal(store.getPendingCompaction(), undefined);
  assert.equal(executions, 1);
});

test("model replies from a previous selected session cannot populate the new session", async (t) => {
  let finish;
  const { store } = await connectShared(t, fixture({ shared: true }), { rpc: ({ method, args }) => {
    if (method === "control/catalog") return ok(catalog);
    if (method === "session/settings/get") {
      if (args.sessionId === "T") return ok(settings("T"));
      return new Promise((resolve) => { finish = () => resolve(ok(settings("S"))); });
    }
    return hostInfo(method);
  } });
  await store.openHistory("S");
  const first = store.loadSessionModel();
  const rejected = assert.rejects(first, { code: "resource/not-found" });
  await store.openHistory("T");
  assert.deepEqual((await store.loadSessionModel()).settings, settings("T"));
  assert.equal(typeof finish, "function");
  finish();
  await rejected;
});

test("permission and agent preset updates send operationId, allow mid-turn permission change, and reject invalid IDs", async (t) => {
  const fullCatalog = {
    models: [modelOption],
    presets: [{ id: "coder", label: "Coder", description: "Default coder" }, { id: "reviewer", label: "Reviewer" }],
    permissions: [
      { id: "read-only", label: "Read Only", description: "No writes" },
      { id: "workspace-write", label: "Workspace" },
      { id: "danger-full-access", label: "Full Access", description: "Unrestricted" },
    ],
    canSelectModel: true,
    canSelectPreset: true,
    canSelectPermission: true,
    canManageWorkspaces: false,
  };
  let currentSettings = { sessionId: "S", model: defaultModel, preset: "coder", permission: "read-only", blank: true, running: true };
  const updates = [];
  const { store } = await connectShared(t, fixture({ shared: true }), { rpc: ({ method, args }) => {
    switch (method) {
      case "control/catalog": return ok(fullCatalog);
      case "session/settings/get": return ok(currentSettings);
      case "session/settings/update": {
        updates.push(args);
        currentSettings = {
          ...currentSettings,
          ...(args.permission ? { permission: args.permission } : {}),
          ...(args.preset ? { preset: args.preset } : {}),
        };
        return ok(currentSettings);
      }
      default: return hostInfo(method);
    }
  } });
  await store.openHistory("S");
  const loaded = await store.loadSessionModel();
  assert.deepEqual(loaded.catalog, fullCatalog);
  assert.equal(loaded.settings.permission, "read-only");
  assert.equal(loaded.settings.preset, "coder");

  await assert.rejects(() => store.updateSessionPermission("custom"), { code: "authority/unavailable" });
  await assert.rejects(() => store.updateSessionPermission("workspace-write\n/model x"), { code: "authority/unavailable" });
  const permUpdated = await store.updateSessionPermission("danger-full-access");
  assert.equal(permUpdated.permission, "danger-full-access");
  assert.match(updates[0].operationId, /^bop_[\w-]{22}$/);

  await assert.rejects(() => store.updateSessionPreset("  coder  "), { code: "authority/unavailable" });
  const presetUpdated = await store.updateSessionPreset("reviewer");
  assert.equal(presetUpdated.preset, "reviewer");
  assert.equal(updates[1].preset, "reviewer");
  assert.match(updates[1].operationId, /^bop_[\w-]{22}$/);

  const inFlight = store.updateSessionPermission("workspace-write");
  const stale = assert.rejects(inFlight, { code: "resource/not-found" });
  await store.openHistory("T");
  await stale;
});
