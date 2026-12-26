import assert from "node:assert/strict";
import test from "node:test";
import { connectExclusive, connectShared, fixture, HISTORY, ok } from "./platform-business-harness.mjs";
import { PlatformBusinessRpcError } from "../src/protocol/platform-client.ts";
import { failureLabel, teamFailureLabel } from "../src/screens/platform-chat/helpers.ts";

const collaboration = ["session/timeline/get", "session/timeline/update", "session/team/get", "session/team/update", "session/activity/send"];
const caps = ["session/list", "session/history", "session/activity", "session/activity/history", ...collaboration];
const timeline = { sessionId: "S", enabled: true, activeTreeId: "tree", error: null,
  trees: [{ id: "tree", title: "计划", description: "", createdAt: 10, tasks: [{ id: "task", title: "任务", parent: null,
    description: "", status: "active", done: [1, 2], timeShare: 1, note: "", details: "", priority: null, createdAt: 10, updatedAt: 20 }] }],
  reports: [{ id: "report", level: 0, start: 10, end: 20, source: "model", children: [],
    summary: { progress: ["进行中"], uncertainties: [], userActions: [] } }], annotations: [] };
const target = { kind: "task", tree: "tree", task: "task" };
const control = { action: "control", intent: "pause", text: "暂缓", target };
const agent = { id: "C", parentSessionId: "S", mode: "continuable", depth: 1, activity: "inactive", historyAvailable: true, hasChildren: true };
const activity = { sessionId: "S", support: { subagents: true, jobs: true, jobOutput: true, jobKill: true },
  subagents: [agent, { ...agent, id: "nested", parentSessionId: "C", depth: 2, activity: "running" },
    { ...agent, id: "once", mode: "one-shot" }, { ...agent, id: "broken", diagnostic: "corrupt" },
    { ...agent, id: "hidden", historyAvailable: false }], jobs: [], truncated: false };

async function open(t, { shared = false, capabilities = caps, override } = {}) {
  const calls = [];
  const host = fixture({ shared });
  const connected = await (shared ? connectShared : connectExclusive)(t, host, { rpc: ({ method, args }) => {
    calls.push({ method, args });
    const result = override?.(method, args);
    if (result !== undefined) return result;
    switch (method) {
      case "host/info": return ok({ host: { dshVersion: "2.4.1" }, caps: capabilities });
      case "session/list": return ok({ items: [{ sessionId: "S" }, { sessionId: "T" }] });
      case "session/history": return ok(HISTORY);
      case "session/activity": return ok(activity);
      case "session/timeline/get": return ok(timeline);
      case "session/timeline/update": return ok({ ...timeline, notification: "unknown" });
      case "session/team/get": return ok({ sessionId: "S", enabled: false });
      case "session/team/update": return ok({ sessionId: "S", enabled: args.enabled });
      case "session/activity/send": return ok({ sessionId: "S", childSessionId: args.childSessionId, messageId: "message" });
      default: throw new Error(method);
    }
  } });
  await connected.store.openHistory("S");
  return { ...connected, calls, host };
}

test("collaboration uses selected-session UUID writes and a direct message receipt, including nested agents", async (t) => {
  const { store, calls } = await open(t);
  await Promise.all([store.refreshTimeline(), store.loadTeam(), store.refreshActivity()]);
  assert.deepEqual(store.getSnapshot().timeline, timeline);
  assert.equal(store.getSnapshot().team.enabled, false);
  const actions = [control, { action: "priority", tree: "tree", task: "task", priority: "P1" },
    { action: "annotate", target: { kind: "report", report: "report" }, text: "补充" }];
  for (const action of actions) assert.equal((await store.updateTimeline(action)).notification, "unknown");
  assert.equal(store.getSnapshot().timeline.trees[0].tasks[0].status, "active");
  await store.setTeamEnabled(true);
  assert.equal(store.getSnapshot().team.enabled, true);
  await store.setTeamEnabled(false);
  for (const childSessionId of ["C", "nested"]) {
    assert.deepEqual(await store.sendSubagentMessage(childSessionId, "  追加  "), { sessionId: "S", childSessionId, messageId: "message" });
  }
  const writes = calls.filter(({ args }) => args.operationId);
  assert.equal(writes.length, 7);
  assert.equal(new Set(writes.map(({ args }) => args.operationId)).size, writes.length);
  for (const { args } of writes) {
    assert.match(args.operationId, /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
    assert.equal(args.sessionId, "S");
  }
  assert.deepEqual(writes.slice(0, 3).map(({ args: { sessionId, operationId, ...action } }) => action), actions);
  assert.equal(writes.at(-1).args.text, "  追加  ");
  assert.equal(calls.some(({ method }) => method === "session/send"), false);
  await store.openHistory("T");
  for (const field of ["timeline", "team", "activity"]) assert.equal(store.getSnapshot()[field], null);
});

test("old or shared hosts cannot dispatch collaboration methods, even with a visible activity roster", async (t) => {
  for (const options of [{ shared: true }, { capabilities: caps.filter((cap) => !collaboration.includes(cap)) }]) {
    const { store, calls } = await open(t, options);
    await store.refreshActivity();
    for (const denied of [() => store.refreshTimeline(), () => store.loadTeam(), () => store.updateTimeline(control),
      () => store.setTeamEnabled(true), () => store.sendSubagentMessage("C", "hello")]) await assert.rejects(denied, { code: "permission/denied" });
    assert.equal(calls.some(({ method }) => collaboration.includes(method)), false);
  }
});

test("ineligible agents, invalid actions and malformed or cross-session data never enter the active view", async (t) => {
  const replies = new Map();
  const { store, calls } = await open(t, { override: (method) => replies.get(method) });
  await Promise.all([store.refreshTimeline(), store.refreshActivity(), store.loadTeam()]);
  for (const id of ["S", "unknown", "once", "broken", "hidden"]) await assert.rejects(store.sendSubagentMessage(id, "hi"), { code: "permission/denied" });
  for (const text of ["   ", "a".repeat(16001)]) await assert.rejects(store.sendSubagentMessage("C", text), { code: "request/invalid" });
  await assert.rejects(store.updateTimeline({ ...control, target: { kind: "report", report: "report" } }), { code: "request/invalid" });
  await assert.rejects(store.updateTimeline({ ...control, text: "a".repeat(4001) }), { code: "request/invalid" });
  assert.equal(calls.some(({ args }) => args.operationId), false);
  replies.set("session/activity", ok({ ...activity, subagents: [agent, agent] }));
  replies.set("session/timeline/get", ok({ ...timeline, reports: [{}] }));
  replies.set("session/team/update", ok({ sessionId: "T", enabled: true }));
  replies.set("session/activity/send", ok({ sessionId: "S", childSessionId: "nested", messageId: "other" }));
  for (const invalid of [() => store.refreshActivity(), () => store.refreshTimeline(), () => store.setTeamEnabled(true),
    () => store.sendSubagentMessage("C", "hello")]) await assert.rejects(invalid, { code: "protocol/bad-frame" });
  assert.equal(store.getSnapshot().team.enabled, false);
  assert.deepEqual(store.getSnapshot().timeline, timeline);
  assert.deepEqual(store.getSnapshot().activity, activity);
});

test("delayed reads cannot undo a confirmed write or cross a reselected session", async (t) => {
  const pending = new Map();
  const { store } = await open(t, { override: (method) => pending.get(method)?.promise });
  await Promise.all([store.refreshTimeline(), store.loadTeam()]);
  const team = Promise.withResolvers(), old = Promise.withResolvers();
  pending.set("session/team/get", team);
  pending.set("session/timeline/get", old);
  const stale = Promise.all([store.loadTeam(), store.refreshTimeline()]);
  await Promise.all([store.setTeamEnabled(true), store.updateTimeline(control)]);
  team.resolve(ok({ sessionId: "S", enabled: false }));
  old.resolve(ok({ ...timeline, enabled: false }));
  await stale;
  assert.equal(store.getSnapshot().team.enabled, true);
  assert.equal(store.getSnapshot().timeline.enabled, true);
  const delayed = Promise.withResolvers();
  pending.set("session/timeline/get", delayed);
  const rejected = assert.rejects(store.refreshTimeline(), { code: "resource/not-found" });
  await store.openHistory("T");
  await store.openHistory("S");
  delayed.resolve(ok(timeline));
  await rejected;
  assert.equal(store.getSnapshot().timeline, null);
});

test("disconnection rejects an in-flight child send and reconnecting never replays it", async (t) => {
  const sent = Promise.withResolvers(), delayed = Promise.withResolvers();
  const { store, host, calls } = await open(t, { override(method) {
    if (method === "session/activity/send") { sent.resolve(); return delayed.promise; }
  } });
  await store.refreshActivity();
  const rejected = assert.rejects(store.sendSubagentMessage("C", "hello"), { code: "authority/unavailable" });
  await sent.promise;
  store.disconnect();
  await rejected;
  delayed.resolve(ok({ sessionId: "S", childSessionId: "C", messageId: "late" }));
  assert.deepEqual(await store.connect({ hostId: host.verifiedBinding.hostId, registrationId: host.registrationId }), { ok: true });
  await store.loadCapabilities();
  await store.listSessions();
  await store.openHistory("S");
  assert.equal(store.getSnapshot().activity, null);
  assert.equal(calls.filter(({ method }) => method === "session/activity/send").length, 1);
});

test("losing read capabilities clears collaboration data and blocks pending and future writes", async (t) => {
  const capabilities = [...caps];
  const sent = Promise.withResolvers(), response = Promise.withResolvers();
  const { store, calls } = await open(t, { capabilities, override(method) {
    if (method === "session/team/update") { sent.resolve(); return response.promise; }
  } });
  await Promise.all([store.refreshActivity(), store.refreshTimeline(), store.loadTeam()]);
  const rejected = assert.rejects(store.setTeamEnabled(true), { code: "permission/denied" });
  await sent.promise;
  for (const cap of ["session/team/get", "session/timeline/get", "session/activity"]) capabilities.splice(capabilities.indexOf(cap), 1);
  await store.loadCapabilities();
  response.resolve(ok({ sessionId: "S", enabled: true }));
  await rejected;
  for (const field of ["team", "timeline", "activity"]) assert.equal(store.getSnapshot()[field], null);
  await assert.rejects(store.updateTimeline(control), { code: "permission/denied" });
  await assert.rejects(store.sendSubagentMessage("C", "hello"), { code: "permission/denied" });
  assert.equal(calls.filter(({ args }) => args.operationId).length, 1);
});

test("team error details and host version are preserved for accurate failure labels", async (t) => {
  const { store } = await open(t, {
    override(method) {
      if (method === "session/team/update") {
        return {
          ok: false,
          error: {
            code: "operation/unknown",
            details: { reason: "state-applied-with-error", observedEnabled: true, requestedEnabled: true, upstreamCode: "SQLITE_READONLY" },
          },
        };
      }
    },
  });
  assert.equal(store.getSnapshot().hostVersion, "2.4.1");
  await store.loadTeam();
  let caught;
  try { await store.setTeamEnabled(true); } catch (error) { caught = error; }
  assert.ok(caught instanceof PlatformBusinessRpcError);
  assert.equal(caught.code, "operation/unknown");
  assert.equal(caught.details?.reason, "state-applied-with-error");
  assert.equal(caught.details?.observedEnabled, true);
  assert.equal(caught.details?.upstreamCode, "SQLITE_READONLY");
  assert.match(teamFailureLabel(caught, "fallback"), /宿主状态已变更.*持久化.*已开启.*SQLITE_READONLY/);
  assert.match(failureLabel(new PlatformBusinessRpcError("permission/denied", { reason: "not-owner" }), "fb"), /固定所有者/);
  assert.match(failureLabel(new PlatformBusinessRpcError("permission/denied", { reason: "not-exclusive" }), "fb"), /独占实例/);
  assert.match(failureLabel(new PlatformBusinessRpcError("permission/denied", { reason: "missing-permission" }), "fb"), /缺少.*权限/);
  assert.match(failureLabel(new PlatformBusinessRpcError("protocol/unsupported-capability", { reason: "not-negotiated" }), "fb"), /重新连接/);
  assert.match(failureLabel(new PlatformBusinessRpcError("control/operation-failed", { reason: "invalid-readback" }), "fb"), /状态异常/);
  assert.match(failureLabel(new PlatformBusinessRpcError("control/operation-failed", { reason: "readback-mismatch" }), "fb"), /不一致/);
});
