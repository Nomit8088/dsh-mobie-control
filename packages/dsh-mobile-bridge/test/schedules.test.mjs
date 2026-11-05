import test from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { ScheduleService, mapScheduleError } from "../src/schedules.ts";
import { SCHEDULE_MAX_PROMPT_BYTES } from "@dsh-mobile/protocol";

const record = { id: "task1", kind: "every", title: "巡查", prompt: "核对服务状态", scheduledAt: "2026-11-05T10:00:00.000Z", everySeconds: 60 };
const cas = { sessionId: "session1", id: record.id, expected: record, expectedStatus: "active" };
const receipt = { scheduledAt: record.scheduledAt, deliveredAt: "2026-11-05T10:00:01.000Z", messageId: "m1" };
const isCode = code => error => error.code === code && error.retryable === false;
function fixture(overrides = {}, extended = true) {
  const calls = []; let current = structuredClone(record), status = "active"; const runs = new Map();
  function compare(request) {
    if (request.sessionId !== cas.sessionId || request.id !== record.id || !current) return { id: request.id, code: "schedule_not_found" };
    if (!isDeepStrictEqual(request.expected, current) || request.expectedStatus !== undefined && request.expectedStatus !== status) return { id: request.id, code: "schedule_conflict" };
    return undefined;
  }
  const host = {
    capabilities() { return { version: 1, pause: true, resume: true, run: true }; },
    catalog() { calls.push(["catalog"]); return current ? [{ ...current, sessionId: cas.sessionId, status, lastDelivery: receipt, internalHostPath: "secret" }] : []; },
    history(request) { calls.push(["history", request]); return { id: request.id, records: [{ ...receipt, prompt: "immutable sent content", rawEvent: "hidden" }], earlierRecordsUnavailable: true, earlierRecordsPruned: false, retention: { days: 30, records: 200 }, nextBefore: "m1" }; },
    update(request) { calls.push(["update", request]); const conflict = compare(request); if (conflict) return conflict; current = { ...current, ...(request.title === undefined ? {} : { title: request.title }), ...(request.prompt === undefined ? {} : { prompt: request.prompt }) }; return { id: request.id, updated: true, record: current }; },
    delete(request) { calls.push(["delete", request]); const conflict = compare(request); if (conflict) return conflict; current = undefined; return { id: request.id, deleted: true }; },
    pause(request) { calls.push(["pause", request]); const conflict = compare(request); if (conflict) return conflict; const changed = status !== "paused"; status = "paused"; return { id: request.id, changed, record: current, status }; },
    resume(request) { calls.push(["resume", request]); const conflict = compare(request); if (conflict) return conflict; const changed = status !== "active"; status = "active"; return { id: request.id, changed, record: current, status }; },
    run(request) { calls.push(["run", request]); const previous = runs.get(request.requestId); if (previous) return previous; const conflict = compare(request); if (conflict) return conflict; const result = { id: request.id, requestId: request.requestId, outcome: "accepted", messageId: receipt.messageId, deliveredAt: receipt.deliveredAt }; runs.set(request.requestId, result); return result; },
    ...overrides,
  };
  if (!extended) delete host.capabilities;
  const service = new ScheduleService({ get: name => { assert.equal(name, "schedule"); return host; } });
  return { service, host, calls };
}

test("reads use Host catalog without activating Agents and preserve exact binding/status", async () => {
  const { service } = fixture();
  const value = await service.catalog(); assert.equal(value.schedules.length, 1); assert.equal(value.schedules[0].internalHostPath, undefined);
  assert.deepEqual((await service.get({ sessionId: cas.sessionId, id: record.id })).schedule, value.schedules[0]);
  await assert.rejects(service.get({ sessionId: "other-session", id: record.id }), isCode("schedule/not-found"));
  await assert.rejects(service.get({ sessionId: cas.sessionId, id: "other-task" }), isCode("schedule/not-found"));
});

test("history forwards exclusive cursor and bounded default page without fabricated prompts", async () => {
  const { service, calls } = fixture(); const value = await service.history({ sessionId: cas.sessionId, id: record.id, before: "m-old" });
  assert.deepEqual(calls[0], ["history", { sessionId: cas.sessionId, id: record.id, before: "m-old", limit: 20 }]);
  assert.equal(value.records[0].prompt, "immutable sent content"); assert.equal(value.records[0].rawEvent, undefined);
  assert.equal(value.earlierRecordsUnavailable, true); assert.equal(value.nextBefore, "m1");
});

test("extension capability version and actual per-verb method both gate advertised availability", () => {
  const { service, host } = fixture();
  for (const key of ["read", "history", "update", "delete", "pause", "resume", "run"]) assert.equal(service[`${key}Available`], true);
  host.capabilities = () => ({ version: 2, pause: true, resume: true, run: true });
  for (const key of ["delete", "pause", "resume", "run"]) assert.equal(service[`${key}Available`], false);
  assert.equal(service.readAvailable, true);
  host.capabilities = () => ({ version: 1, pause: true, resume: true, run: false });
  assert.equal(service.runAvailable, false); assert.equal(service.pauseAvailable, true);
  host.pause = undefined; assert.equal(service.pauseAvailable, false);
  host.catalog = undefined; assert.equal(service.readAvailable, false);
});

test("legacy Hosts retain record-CAS editing but cannot advertise or invoke unguarded deletion", async () => {
  const { service, calls } = fixture({}, false);
  assert.equal(service.updateAvailable, true); assert.equal(service.deleteAvailable, false);
  await service.update({ ...cas, title: "新名称" });
  assert.deepEqual(calls[0], ["update", { sessionId: cas.sessionId, id: record.id, expected: record, title: "新名称" }]);
  await assert.rejects(service.update({ ...cas, expectedStatus: "paused", title: "新名称" }), isCode("schedule/unsupported"));
  for (const key of ["pause", "resume", "delete"]) await assert.rejects(service[key](cas), isCode("schedule/unsupported"));
  await assert.rejects(service.run({ ...cas, requestId: "r1" }), isCode("schedule/unsupported"));
  assert.equal(calls.length, 1);
});

test("pause, edit while paused and resume preserve original target and exact state CAS", async () => {
  const { service, calls } = fixture(); const paused = await service.pause(cas);
  assert.equal(paused.status, "paused"); assert.deepEqual(paused.record, record);
  await assert.rejects(service.resume(cas), isCode("schedule/conflict"));
  const value = await service.update({ ...cas, expectedStatus: "paused", title: "暂停时编辑" });
  assert.equal(value.schedule.status, "paused"); assert.equal(value.schedule.scheduledAt, record.scheduledAt);
  const resumed = await service.resume({ ...cas, expected: { ...record, title: "暂停时编辑" }, expectedStatus: "paused" });
  assert.equal(resumed.status, "active"); assert.equal(resumed.record.scheduledAt, record.scheduledAt);
  assert.deepEqual(calls[0], ["pause", cas]);
});

test("delete sends complete CAS to the extension and never emulates CAS with pre-read", async () => {
  const { service, calls } = fixture();
  await assert.rejects(service.delete({ ...cas, expected: { ...record, title: "stale" } }), isCode("schedule/conflict"));
  assert.deepEqual(await service.delete(cas), { id: record.id, deleted: true });
  assert.equal(calls.some(([name]) => name === "catalog"), false);
  assert.deepEqual(calls[1], ["delete", cas]);
});

test("run uses original task/session and stable request ID without creating Sessions or timers", async () => {
  const { service, calls } = fixture(); const request = { ...cas, requestId: "stable-request" };
  const first = await service.run(request), repeated = await service.run(request);
  assert.deepEqual(first, repeated); assert.equal(first.outcome, "accepted");
  assert.deepEqual(calls, [["run", request], ["run", request]]);
  assert.equal((await service.get({ sessionId: cas.sessionId, id: record.id })).schedule.scheduledAt, record.scheduledAt);
});

test("run unknown and thrown dispatch errors never cause automatic replay", async () => {
  let calls = 0;
  const { service } = fixture({ run(request) { calls++; return { id: request.id, requestId: request.requestId, outcome: "unknown" }; } });
  assert.deepEqual(await service.run({ ...cas, requestId: "r1" }), { id: record.id, requestId: "r1", outcome: "unknown" }); assert.equal(calls, 1);
  const failing = fixture({ run() { calls++; throw new Error("private host failure after dispatch"); } }).service;
  await assert.rejects(failing.run({ ...cas, requestId: "r2" }), error => error.code === "schedule/result-unknown" && !error.message.includes("private"));
  assert.equal(calls, 2);
});

test("all structured Host refusals preserve distinct safe nonretryable errors", async () => {
  const errors = { schedule_not_found: "not-found", schedule_conflict: "conflict", schedule_ended: "ended", subagent_session: "forbidden", request_conflict: "request-conflict", run_limit_reached: "run-limit-reached", invalid_request: "invalid-params", invalid_rule: "invalid-params", internal_error: "operation-failed", __proto__: "ignored" };
  for (const [code, suffix] of Object.entries(errors)) {
    const { service } = fixture({ run: () => ({ code, message: "private stack trace" }) });
    await assert.rejects(service.run({ ...cas, requestId: "r1" }), error => error.code === `schedule/${suffix}` && error.retryable === false && !error.message.includes("private"));
  }
  await assert.rejects(fixture({ history: () => ({ code: "delivery_cursor_not_found" }) }).service.history({ sessionId: cas.sessionId, id: record.id }), isCode("schedule/cursor-not-found"));
  assert.equal(mapScheduleError({ code: "__proto__" }).code, "schedule/operation-failed");
});

test("invalid mutation arguments never invoke Host methods or capability queries", async () => {
  let calls = 0; const service = new ScheduleService({ get() { calls++; throw new Error("must not lookup"); } });
  for (const method of ["pause", "resume", "delete"]) await assert.rejects(service[method]({ ...cas, expected: { ...record, status: "active" } }), isCode("schedule/invalid-params"));
  await assert.rejects(service.run({ ...cas, requestId: "" }), isCode("schedule/invalid-params"));
  await assert.rejects(service.update({ ...cas, change: { kind: "at", at: "2026-11-05T10:00:00" } }), isCode("schedule/invalid-params"));
  assert.equal(calls, 0);
});

test("mismatched and malformed Host responses are never reported as successful task mutations", async () => {
  for (const [method, value, request] of [
    ["run", { id: "wrong", requestId: "r", outcome: "accepted" }, { ...cas, requestId: "r" }],
    ["pause", { id: record.id, changed: true, record, status: "active" }, cas],
    ["delete", { id: "wrong", deleted: true }, cas],
    ["update", { id: record.id, updated: true, record: { ...record, id: "wrong" } }, { ...cas, title: "new" }],
    ["update", { id: record.id, updated: true, record: { ...record, prompt: undefined } }, { ...cas, title: "new" }],
  ]) await assert.rejects(fixture({ [method]: () => value }).service[method](request), isCode("schedule/result-unknown"));
  await assert.rejects(fixture({ catalog: () => [undefined] }).service.catalog(), isCode("schedule/operation-failed"));
});

test("unavailable services do not turn failures into authoritative empty catalogs", async () => {
  const absent = new ScheduleService({ get() { throw new Error("not composed"); } });
  assert.equal(absent.readAvailable, false); await assert.rejects(absent.catalog(), isCode("schedule/unavailable"));
  await assert.rejects(fixture({ catalog() { throw new Error("private FS path"); } }).service.catalog(), isCode("schedule/operation-failed"));
  assert.deepEqual(await fixture({ catalog: () => [] }).service.catalog(), { schedules: [] });
});

test("oversized records produce explicit mobile budget errors without truncating CAS", async () => {
  const big = { ...record, prompt: "a".repeat(SCHEDULE_MAX_PROMPT_BYTES + 1) };
  await assert.rejects(fixture({ catalog: () => [{ ...big, sessionId: cas.sessionId, status: "active" }] }).service.catalog(), isCode("schedule/limit-exceeded"));
  const { service, calls } = fixture(); await assert.rejects(service.delete({ ...cas, expected: big }), isCode("schedule/limit-exceeded")); assert.equal(calls.length, 0);
});
