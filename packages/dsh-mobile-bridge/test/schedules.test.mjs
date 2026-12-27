import test from "node:test";
import assert from "node:assert/strict";
import { ScheduleService } from "../src/schedules.ts";
import { SCHEDULE_CAPABILITIES, SCHEDULE_MAX_PROMPT_BYTES } from "@dsh-mobile/protocol";

const record = { id: "task1", kind: "every", title: "巡查", prompt: "核对服务状态", scheduledAt: "2026-11-05T10:00:00.000Z", everySeconds: 60 };
const cas = { sessionId: "session1", id: record.id, expected: record, expectedStatus: "active" };
const isCode = code => error => error.code === code && error.retryable === false;

test("RC1 target-based schedules and obsolete per-session extensions never enable mobile schedule operations", async () => {
  const selector = { sessionId: cas.sessionId, id: record.id };
  for (const kind of ["session", "new_once", "new", "obsolete"]) {
    const calls = [];
    const target = kind === "session" ? { kind, sessionId: cas.sessionId }
      : { kind, ...(kind === "new_once" && { sessionId: "reserved" }), create: { workspaceId: "other" } };
    const host = {
      catalog() { calls.push("catalog"); return [{ ...record, target, status: "active" }]; },
      history() { calls.push("history"); return { id: record.id, records: [{ sessionId: "other" }] }; },
      run() { calls.push("run"); },
      edit() { calls.push("edit"); },
    };
    if (kind === "obsolete") Object.assign(host, {
      capabilities: () => ({ version: 1, pause: true, resume: true, run: true }),
      update: host.edit, delete: host.edit, pause: host.edit, resume: host.edit,
    });
    const service = new ScheduleService({ get: () => host });
    for (const cap of SCHEDULE_CAPABILITIES) assert.equal(service[`${cap.split("/")[1]}Available`], false, cap);
    for (const [method, args] of [["catalog", {}], ["get", selector], ["history", selector], ["update", { ...cas, title: "修改" }],
      ["delete", cas], ["pause", cas], ["resume", { ...cas, expectedStatus: "paused" }], ["run", { ...cas, requestId: "r1" }]]) {
      await assert.rejects(service[method](args), isCode("schedule/unavailable"), method);
    }
    assert.deepEqual(calls, []);
  }
});

test("direct schedule calls still validate protocol arguments without touching a host", async () => {
  let calls = 0;
  const service = new ScheduleService({ get() { calls++; throw new Error("must not lookup"); } });
  for (const method of ["pause", "resume", "delete"]) await assert.rejects(service[method]({ ...cas, expected: { ...record, status: "active" } }), isCode("schedule/invalid-params"));
  await assert.rejects(service.run({ ...cas, requestId: "" }), isCode("schedule/invalid-params"));
  await assert.rejects(service.update({ ...cas, change: { kind: "at", at: "2026-11-05T10:00:00" } }), isCode("schedule/invalid-params"));
  const big = { ...record, prompt: "a".repeat(SCHEDULE_MAX_PROMPT_BYTES + 1) };
  await assert.rejects(service.delete({ ...cas, expected: big }), isCode("schedule/limit-exceeded"));
  assert.equal(calls, 0);
});
