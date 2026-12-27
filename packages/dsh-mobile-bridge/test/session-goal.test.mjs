import test from "node:test";
import assert from "node:assert/strict";
import { GoalService } from "../src/goals.ts";
import { Bridge } from "../src/bridge.ts";
import { BridgeError } from "@dsh-mobile/protocol";

const ref = { id: "g1", revision: 2 };
const initial = { ...ref, objective: "完成任务", phase: "active", maxGoalRounds: 8, roundsStarted: 3, createdAt: 100, updatedAt: 200, activation: "disarmed" };
function fixture(override = {}) {
  const calls = [], agent = { id: "s1", session: { id: "s1" }, status: "running" };
  let current = { ...initial };
  function mutate(kind, target, expected, patch = {}) {
    assert.equal(target, agent);
    calls.push({ kind, ref: expected, patch });
    if (!current) throw Object.assign(new Error("none"), { code: "GOAL_NOT_FOUND" });
    if (expected.id !== current.id || expected.revision !== current.revision) throw Object.assign(new Error("stale"), { code: "GOAL_STALE_REVISION" });
    if (kind === "clear") { const cleared = { id: current.id, revision: current.revision + 1 }; current = undefined; return cleared; }
    current = { ...current, ...patch, revision: current.revision + 1 };
    return current;
  }
  const host = {
    get(target) { assert.equal(target, agent); return current; },
    edit: (target, expected, patch) => mutate("edit", target, expected, patch),
    pause: (target, expected) => mutate("pause", target, expected, { phase: "paused", activation: "disarmed" }),
    resume: (target, expected) => mutate("resume", target, expected, { phase: "active", activation: "armed" }),
    clear: (target, expected) => mutate("clear", target, expected), ...override,
  };
  const ctx = { get: name => name === "goals" ? host : undefined, sessionController: { resolveAgent: async sessionId => sessionId === "s1" ? { agent } : { error: { code: "session/not-found" } } } };
  const service = new GoalService(ctx, ctx.sessionController);
  return { service, ctx, calls, host };
}

test("live get retains disarmed activation and distinguishes absence from failure", async () => {
  assert.deepEqual(await fixture().service.get({ sessionId: "s1" }), { goal: initial });
  assert.deepEqual(await fixture({ get: () => undefined }).service.get({ sessionId: "s1" }), { goal: null });
  await assert.rejects(fixture({ get: () => { throw new Error("private path"); } }).service.get({ sessionId: "s1" }), error => error.code === "goal/operation-failed" && !error.message.includes("private path"));
  await assert.rejects(fixture({ get: () => null }).service.get({ sessionId: "s1" }), error => error.code === "goal/operation-failed");
  await assert.rejects(fixture({ get: () => ({ ...initial, activation: undefined }) }).service.get({ sessionId: "s1" }), error => error.code === "goal/operation-failed");
});

test("edit passes exact expected ref and permits a cap below already admitted rounds", async () => {
  const { service, calls } = fixture();
  const value = await service.update({ sessionId: "s1", ref, action: { kind: "edit", objective: "更新目标", maxGoalRounds: 1 } });
  assert.equal(value.goal.objective, "更新目标");
  assert.equal(value.goal.maxGoalRounds, 1);
  assert.equal(value.goal.activation, "disarmed");
  assert.deepEqual(calls[0], { kind: "edit", ref, patch: { objective: "更新目标", maxGoalRounds: 1 } });
  await assert.rejects(service.update({ sessionId: "s1", ref, action: { kind: "pause" } }), error => error.code === "goal/stale-revision" && error.retryable === false);
});

test("goal update rechecks shared authorization after agent resolution", async () => {
  const { service, ctx, calls } = fixture();
  const resolve = ctx.sessionController.resolveAgent;
  let current = true;
  ctx.sessionController.resolveAgent = async (id) => {
    const value = await resolve(id);
    current = false;
    return value;
  };
  await assert.rejects(service.update({ sessionId: "s1", ref, action: { kind: "pause" } }, () => {
    if (!current) throw new BridgeError("session/not-found");
  }), { code: "session/not-found" });
  assert.deepEqual(calls, []);
});

test("resume rearms without prompting or stopping and clear returns a tombstone", async () => {
  const { service, calls } = fixture();
  const resumed = await service.update({ sessionId: "s1", ref, action: { kind: "resume" } });
  assert.equal(resumed.goal.activation, "armed");
  assert.deepEqual(await service.update({ sessionId: "s1", ref: { id: "g1", revision: 3 }, action: { kind: "clear" } }), { goal: null, cleared: { id: "g1", revision: 4 } });
  assert.deepEqual(await service.get({ sessionId: "s1" }), { goal: null });
  assert.deepEqual(calls.map(call => call.kind), ["resume", "clear"]);
});

test("host transition and stale-agent errors preserve distinct non-retryable wire outcomes", async () => {
  for (const [hostCode, code] of [["GOAL_NOT_FOUND", "goal/not-found"], ["GOAL_INVALID_TRANSITION", "goal/invalid-transition"], ["GOAL_AGENT_NOT_LIVE", "goal/unavailable"], ["GOAL_INVALID_MAX_ROUNDS", "goal/invalid-params"], ["__proto__", "goal/operation-failed"], ["UNRECOGNIZED", "goal/operation-failed"]]) {
    const { service } = fixture({ pause() { throw Object.assign(new Error("raw private error"), { code: hostCode }); } });
    await assert.rejects(service.update({ sessionId: "s1", ref, action: { kind: "pause" } }), error => error.code === code && error.retryable === false);
  }
  await assert.rejects(fixture().service.get({ sessionId: "other" }), error => error.code === "session/not-found");
});

function rpcFixture(override) {
  const { ctx, calls, host } = fixture(override);
  const bridge = new Bridge(ctx, { dataDir: ".tmp/unused-session-goal" });
  bridge.workspaces = { available: true, captureSessionEnvironment: async () => ({ identity: 'env' }), environmentCurrent: () => true };
  bridge.store = { current: { version: 3 } };
  let admitted = { admit: true };
  bridge.platformPlane = { admission: { recheckConnection: () => admitted } };
  const connection = {
    platformPrincipal: { accountId: "acc_1" }, platformAuthorization: { mode: "exclusive" },
    bindingId: "b1", deviceId: "d1", authEpoch: 1, capturePublicationGuard: () => () => {}, close() {},
  };
  return { bridge, calls, host, deny: (code = "auth/role-forbidden") => { admitted = { admit: false, code }; }, rpc: (method, args) => bridge.handleRequest(connection, { t: "req", id: "r1", method, args }) };
}

test("read and mutation capabilities are independently gated on real local Goal methods", () => {
  const { bridge, host } = rpcFixture();
  assert.equal(bridge.capabilities().includes("session/goal/get"), true);
  assert.equal(bridge.capabilities().includes("session/goal/update"), true);
  host.resume = undefined;
  assert.equal(bridge.capabilities().includes("session/goal/get"), true);
  assert.equal(bridge.capabilities().includes("session/goal/update"), false);
  host.get = undefined;
  assert.equal(bridge.capabilities().includes("session/goal/get"), false);
});

test("RPC dispatch validates goal updates before invoking host", async () => {
  const { rpc, calls } = rpcFixture();
  assert.deepEqual((await rpc("session/goal/get", { sessionId: "s1" })).value, { goal: initial });
  for (const action of [{ kind: "create" }, { kind: "edit" }, { kind: "edit", objective: " " }, { kind: "edit", maxGoalRounds: 0 }, { kind: "pause", extra: 1 }]) {
    const response = await rpc("session/goal/update", { sessionId: "s1", ref, action });
    assert.equal(response.ok, false);
    assert.equal(response.error.code, "goal/invalid-params");
  }
  assert.deepEqual(calls, []);
  assert.equal((await rpc("session/goal/update", { sessionId: "s1", ref, action: { kind: "pause" } })).value.goal.phase, "paused");
});

test("goal/update rejects a denied connection before host lookup or mutation", async () => {
  const { deny, rpc, calls, host } = rpcFixture();
  deny("auth/role-forbidden");
  let reads = 0;
  host.get = () => { reads += 1; return initial; };
  const result = await rpc("session/goal/update", { sessionId: "s1", ref, action: { kind: "clear" } });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "auth/role-forbidden");
  assert.equal(reads, 0);
  assert.deepEqual(calls, []);
});
