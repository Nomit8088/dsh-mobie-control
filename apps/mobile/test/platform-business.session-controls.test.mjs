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
