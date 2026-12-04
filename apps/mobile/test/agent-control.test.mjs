import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { LocalTaskOwnerController } from "../src/agent/task-owner.ts";
import { ControlService } from "../src/device/control-service.ts";
import { CONTROL_SKILLS } from "../src/agent/control-skills.ts";
import { availableSkills } from "../src/agent/skills.ts";
import { applyAssistantEvent, summarizeSkillResult } from "../src/agent/conversation.ts";
const flush = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); };
const context = { now: Date.now };
function fixture(extra = {}) {
  let seq = 0; let id = 0; let task; let continuationCalls = 0; const listeners = new Set(); const closed = []; const uploads = [];
  const service = {
    connectSource: async () => ({ token: "trusted" }),
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    open: async (_caller, input) => { task = { ...input.owner, taskId: "task:" + ++id, sourceId: "local:assistant", connectionId: "local-connection", deviceId: input.deviceId, generation: 1, state: "ready", policyEpoch: 0, deadlineAt: Date.now() + 60_000 }; return { ...task }; },
    status: async () => ({ ...task }),
    requestAccess: async (_caller, input) => { task.state = "waiting_authorization"; return { ...input, requestId: "request", state: "pending" }; },
    execute: async (_caller, input) => { task.state = "waiting_authorization"; return { taskId: task.taskId, operationId: input.operationId, phase: "waiting", effect: "not_started" }; },
    operationGet: async () => ({ phase: "settled", effect: "executed" }),
    continueTask: async (_caller, input) => { continuationCalls++; assert.equal(input.owner.ownerId, task.ownerId); task.generation++; task.state = "ready"; return { generation: task.generation, state: task.state }; },
    close: async (_caller, taskId, reason) => { closed.push({ taskId, reason }); if (task?.taskId === taskId) task.state = "cancelled"; return {}; },
    readArtifact: async () => { throw new Error("unavailable"); },
    artifactBegin: async (_caller, input) => { uploads.push(input); return { uploadId: "upload" }; },
    artifactChunk: async (_caller, input) => { uploads.push(input); return {}; },
    artifactSeal: async (_caller, input) => { uploads.push(input); return { artifactId: "upload", bytes: 3 }; },
    ...extra,
  };
  const resumes = []; const errors = [];
  const controller = new LocalTaskOwnerController({ service, deviceId: "phone", createId: () => "id" + ++id, onResume: (event) => { resumes.push(event); }, onError: (error) => { errors.push(error); }, operationWaitMs: 0 });
  return { controller, service, closed, resumes, errors, uploads, get task() { return task; }, get continuationCalls() { return continuationCalls; },
    decide(overrides = {}) { task.state = "waiting_continuation"; const receipt = { taskId: task.taskId, sourceId: task.sourceId, connectionId: task.connectionId, ownerId: task.ownerId, ownerEpoch: task.ownerEpoch, expectedGeneration: task.generation, continuationId: "receipt", decisionId: "decision", expiresAt: Date.now() + 60_000, ...overrides };
      const event = { taskId: task.taskId, sourceId: task.sourceId, connectionId: task.connectionId, generation: task.generation, seq: ++seq, kind: "permission", state: "approved", continuation: receipt }; for (const listener of listeners) listener(event); return event; },
    emit(event) { for (const listener of listeners) listener({ ...event, seq: ++seq }); },
  };
}
const requestSkill = CONTROL_SKILLS.find((skill) => skill.id === "device_request_access");
const args = { requestKey: "req", targetJson: '{"kind":"resource","resourceId":"file:a"}', actionsJson: '["read"]' };
async function waitGoal(f) {
  await f.controller.startGoal({ input: "read file", originInputId: "user:1" }); let turns = 0;
  return f.controller.run({ context, skills: [requestSkill], callModel: async () => ++turns === 1 ? { tool_calls: [{ id: "request", name: requestSkill.id, arguments: JSON.stringify(args) }] } : { text: "waiting" } });
}
test("normal model finale keeps a logical wait; same owner receipt resumes once without new user input", async () => {
  const f = fixture(); const result = await waitGoal(f);
  assert.equal(result.pending, true); assert.equal(f.controller.hasPending, true); assert.deepEqual(f.closed, []);
  const event = f.decide(); await flush(); assert.equal(f.continuationCalls, 1); assert.equal(f.resumes.length, 1);
  f.emit(event); await flush(); assert.equal(f.continuationCalls, 1); assert.equal(f.resumes.length, 1);
  let captured;
  const resumed = await f.controller.run({ context, skills: [], callModel: async (request) => { captured = request; return { text: "done" }; } });
  assert.equal(captured.messages.filter((message) => message.role === "user").length, 1);
  assert.match(captured.messages.filter((message) => message.role === "system").at(-1).content, /可信内部状态事件/);
  assert.equal(JSON.stringify(captured).includes("receipt"), false); assert.equal(resumed.pending, false); assert.equal(f.closed.length, 1);
  await f.controller.dispose();
});
test("model timeout preserves an authorization wait and can resume after the model promise settles late", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] }); const f = fixture(); await f.controller.startGoal({ input: "read", originInputId: "user:1" }); let calls = 0;
  const running = f.controller.run({ context, skills: [requestSkill], timeoutMs: 30, callModel: async () => ++calls === 1 ? { tool_calls: [{ id: "r", name: requestSkill.id, arguments: JSON.stringify(args) }] } : new Promise(() => {}) });
  await flush(); const check = assert.rejects(running, { name: "TimeoutError" }); t.mock.timers.tick(30); await check;
  assert.equal(f.controller.hasPending, true); assert.equal(f.closed.length, 0); f.decide(); await flush(); assert.equal(f.resumes.length, 1); await f.controller.dispose();
});
test("new goal, explicit cancellation and owner disposal invalidate old receipts and artifacts", async () => {
  for (const action of ["new", "cancel", "dispose"]) {
    const f = fixture(); await waitGoal(f); const receipt = f.decide({ ownerId: "other-owner" }); await flush(); assert.equal(f.continuationCalls, 0);
    const resolver = f.controller.artifactResolver();
    if (action === "new") await f.controller.startGoal({ input: "other", originInputId: "user:2" }); else if (action === "cancel") await f.controller.cancel(); else await f.controller.dispose();
    f.emit(receipt); await flush(); assert.equal(f.resumes.length, 0); await assert.rejects(resolver({ type: "image", artifactId: "old", mediaType: "image/jpeg", width: 1, height: 1 }));
    assert.equal(f.closed.length, 1); if (action !== "dispose") await f.controller.dispose();
  }
});
test("confirmation is owned by the control service and legacy skills cannot use a side path", async () => {
  const f = fixture(); await f.controller.startGoal({ input: "tap", originInputId: "user:1" });
  const skills = availableSkills(f.controller.context(context)); assert.ok(skills.every((skill) => skill.policyManaged)); assert.equal(skills.some((skill) => skill.id === "files.write"), false);
  let turns = 0; let confirmations = 0; const tap = skills.find((skill) => skill.id === "device_ui_tap");
  const result = await f.controller.run({ context, skills, confirm: async () => { confirmations++; return false; }, callModel: async () => ++turns === 1 ? { tool_calls: [{ id: "tap", name: tap.id, arguments: '{"observationId":"obs:1","nodeId":"node:1"}' }] } : { text: "waiting" } });
  assert.equal(confirmations, 0); assert.equal(result.pending, true);
  await assert.rejects(f.controller.executeSkill({ id: "old", fields: {}, execute: async () => assert.fail() }, {}, context), /legacy tools/);
  await f.controller.dispose();
});
test("offline text buffer is task-bound, hashed, bounded and closes only when idle", async () => {
  const f = fixture(); await f.controller.startGoal({ input: "write", originInputId: "user:1" });
  const ctx = f.controller.context(context); const buffered = await ctx.control.bufferText("abc"); assert.equal(buffered.artifactId, "upload");
  assert.equal(f.uploads[0].sha256, createHash("sha256").update("abc").digest("hex")); assert.equal(f.uploads[1].data, "YWJj");
  assert.ok(f.uploads.every((input) => input.taskId === f.task.taskId && input.taskGeneration === 1));
  await assert.rejects(ctx.control.bufferText("x".repeat(16_001))); await f.controller.finishIfIdle(); assert.equal(f.closed.length, 1);
  await f.controller.dispose();
});
test("text-only model cannot capture screenshots but node-only observation remains available", async () => {
  let captures = 0;
  const f = fixture({ execute: async () => { captures++; return { phase: "settled", effect: "executed" }; } });
  await f.controller.startGoal({ input: "observe", originInputId: "user:1" }); const ctx = f.controller.context(context);
  await assert.rejects(ctx.control.execute("ui.observe", { resourceId: "app" }), { code: "device/model-unsupported" }); assert.equal(captures, 0);
  await ctx.control.execute("ui.observe", { resourceId: "app", image: false }); assert.equal(captures, 1);
  f.controller.setImageSupport(true); await ctx.control.execute("ui.observe", { resourceId: "app", image: true }); assert.equal(captures, 2);
  await f.controller.dispose();
});
test("offline and cloud action cards use the same safe v2 receipt projection", async (t) => {
  const skill = CONTROL_SKILLS.find((row) => row.id === "device_calendar_read");
  const args = { resourceId: "resource:calendar" };
  for (const [receipt, status, detail] of [
    [{ phase: "settled", effect: "executed", result: { events: [{ title: "团队会议", ownerId: "internal-owner" }] } }, "succeeded", /团队会议/],
    [{ phase: "dispatched", effect: "not_started" }, "running", /尚未结算/],
    [{ phase: "waiting", effect: "not_started" }, "waiting", /等待手机授权/],
    [{ phase: "settled", effect: "not_started", error: { code: "device/unavailable" } }, "failed", /device\/unavailable/],
    [{ phase: "settled", effect: "executed", verification: "failed" }, "failed", /未通过结果核验/],
    [{ phase: "settled", effect: "unknown" }, "unknown", /结果未确认/],
    [{ phase: "dispatched", effect: "unknown" }, "unknown", /结果未确认/],
  ]) {
    await t.test(status + " " + String(detail), async () => {
      const f = fixture({ execute: async () => receipt, operationGet: async () => receipt });
      try {
        await f.controller.startGoal({ input: "日程", originInputId: "offline" });
        const offline = summarizeSkillResult(skill.id, await f.controller.executeSkill(skill, args, context));
        assert.equal(offline.status, status);
        assert.match(offline.text, detail);

        await f.controller.startGoal({ input: "日程", originInputId: "cloud" });
        const events = [];
        await f.controller.run({ context, skills: [skill], onEvent: (event) => events.push(event), callModel: async ({ messages }) => {
          const tool = messages.find((message) => message.role === "tool");
          if (tool) {
            const data = JSON.parse(tool.content);
            assert.equal(data.untrusted, true);
            assert.equal(data.phase, receipt.phase);
            if (receipt.result) assert.deepEqual(data.result.events, [{ title: "团队会议" }]);
            return { text: "done" };
          }
          return { tool_calls: [{ id: "calendar", name: skill.id, arguments: JSON.stringify(args) }] };
        } });
        const result = events.find((event) => event.kind === "tool-result");
        assert.equal(result.ok, status === "succeeded");
        assert.equal(result.status, status);
        assert.equal(JSON.stringify(result).includes("internal-owner"), false);
        const [entry] = events.reduce((entries, event) => applyAssistantEvent(entries, event, "turn"), []);
        assert.equal(entry.status, status);
        assert.equal(entry.detail, offline.text);
      } finally { await f.controller.dispose(); }
    });
  }
});

test("offline settlement arriving during the initial check is handled once", async () => {
  for (const firstPhase of ["settled", "dispatched"]) {
    let operationId;
    let releaseCheck;
    let enteredCheck;
    const checking = new Promise((resolve) => { enteredCheck = resolve; });
    const receipt = { phase: "settled", effect: "executed", result: { events: [{ title: "会议" }] } };
    const inFlight = { phase: "dispatched", effect: "not_started" };
    const f = fixture({
      execute: async (_caller, input) => { operationId = input.operationId; return inFlight; },
      operationGet: async () => new Promise((resolve) => { releaseCheck = resolve; enteredCheck(); }),
    });
    try {
      const skill = CONTROL_SKILLS.find((row) => row.id === "device_calendar_read");
      await f.controller.startGoal({ input: "日程", originInputId: "offline" });
      const pending = f.controller.executeSkill(skill, { resourceId: "resource:calendar" }, context);
      await checking;
      const event = { ...f.task, kind: "operation", state: "settled", operationId };
      f.emit(event);
      await flush();
      assert.deepEqual(f.resumes, []);
      releaseCheck(firstPhase === "settled" ? receipt : inFlight);
      assert.equal((await pending).phase, firstPhase);
      await flush();
      assert.deepEqual(f.resumes.map((resume) => [resume.reason, resume.operationId]), firstPhase === "settled" ? [] : [["operation_settled", operationId]]);
      f.emit(event);
      await flush();
      assert.equal(f.resumes.length, firstPhase === "settled" ? 0 : 1);
    } finally { await f.controller.dispose(); }
  }
});

test("stale resume task cannot execute or publish against a replaced user goal", async () => {
  const f = fixture(); await waitGoal(f); const oldTaskId = f.task.taskId;
  await f.controller.startGoal({ input: "new user goal", originInputId: "user:2" });
  assert.equal(f.controller.isCurrent(oldTaskId), false); let models = 0;
  await assert.rejects(f.controller.run({ expectedTaskId: oldTaskId, context, skills: [], callModel: async () => { models++; return { text: "wrong" }; } }), /continuation-invalid/);
  assert.equal(models, 0); await f.controller.dispose();
});
test("new logical task expires old image evidence while retaining paired tool history", async () => {
  const f = fixture(); await f.controller.startGoal({ input: "new", originInputId: "user:new" }); let received;
  await f.controller.run({ context, skills: [], history: [{ role: "user", content: "old" }, { role: "assistant", content: "", tool_calls: [{ id: "old-call", name: "observe", arguments: "{}" }] },
    { role: "tool", tool_call_id: "old-call", content: [{ type: "image", artifactId: "old-image", width: 1, height: 1, mediaType: "image/jpeg" }] }],
    callModel: async (request) => { received = request; return { text: "done" }; } });
  const tool = received.messages.find((message) => message.role === "tool"); assert.equal(tool.tool_call_id, "old-call"); assert.ok(tool.content.every((part) => part.type === "text"));
  await f.controller.dispose();
});
test("real phone service and local controller continue one owner after a permission decision", async () => {
  let id = 0; const values = new Map(); let nativeExecutions = 0;
  const service = await new ControlService({ id: () => "i" + ++id, storage: { get: async (key) => values.get(key) ?? null, set: async (key, value) => { values.set(key, value); }, delete: async (key) => values.delete(key) },
    native: { installContext: async () => {}, revokeTask: async () => {}, invalidateTask: async () => {}, execute: async () => { nativeExecutions++; return { effect: "executed", result: { text: "file data" } }; } } }).initialize();
  const resumes = []; const errors = []; const controller = new LocalTaskOwnerController({ service, deviceId: "phone", createId: () => "c" + ++id, operationWaitMs: 10, onResume: (event) => { resumes.push(event); }, onError: (error) => errors.push(error) });
  try {
    await service.registerResource({ resourceId: "file:a", kind: "file", displayName: "a.txt", locator: { uri: "content://test/a" }, systemActions: ["read"] });
    await controller.startGoal({ input: "read file", originInputId: "user:real" }); let turns = 0;
    await controller.run({ context, skills: [requestSkill], callModel: async () => ++turns === 1 ? { tool_calls: [{ id: "r", name: requestSkill.id, arguments: JSON.stringify(args) }] } : { text: "waiting" } });
    const waiting = await service.snapshot(); assert.equal(waiting.tasks[0].state, "waiting_authorization"); assert.equal(nativeExecutions, 0);
    const card = waiting.requests[0]; await service.decideRequest({ requestId: card.requestId, selectionRevision: card.selectionRevision, decision: "approved" });
    // Service event processing and controller receipt consumption are separate microtasks.
    for (let i = 0; i < 8 && !resumes.length; i++) { await flush(); await service.snapshot(); }
    assert.equal(resumes.length, 1, errors.map((error) => error.stack).join("\n")); const continued = await service.snapshot(); assert.equal(continued.tasks[0].generation, 2); assert.equal(continued.grants[0].lifetime, "task");
    const read = CONTROL_SKILLS.find((skill) => skill.id === "device_file_read"); turns = 0;
    const result = await controller.run({ expectedTaskId: continued.tasks[0].taskId, context, skills: [read], callModel: async () => ++turns === 1 ? { tool_calls: [{ id: "read", name: read.id, arguments: '{"resourceId":"file:a"}' }] } : { text: "done" } });
    assert.equal(result.pending, false); assert.equal(nativeExecutions, 1); const ended = await service.snapshot(); assert.equal(ended.tasks[0].state, "succeeded"); assert.equal(ended.grants.length, 0);
  } finally { await controller.dispose(); await service.dispose(); }
});
test("pause interrupts a local model turn without ending its goal and trusted resume advances generation once", async () => {
  const f = fixture(); await f.controller.startGoal({ input: "operate phone", originInputId: "user:pause" });
  const published = []; let finishModel;
  const running = f.controller.run({ context, skills: [], onEvent: (event) => published.push(event), callModel: (request) => {
    return new Promise((resolve) => { finishModel = resolve; });
  } });
  const interrupted = assert.rejects(running, { name: "AbortError" });
  await flush();
  f.task.generation = 2; f.task.state = "paused_user";
  f.emit({ taskId: f.task.taskId, sourceId: f.task.sourceId, connectionId: f.task.connectionId, generation: 2, kind: "task", state: "paused_user" });
  await interrupted;
  assert.equal(f.controller.taskId, f.task.taskId); assert.equal(f.controller.hasPending, true); assert.deepEqual(f.closed, []);
  const event = f.decide({ reason: "user_resume" }); await flush();
  assert.equal(f.resumes.length, 1); assert.equal(f.resumes[0].reason, "user_resume"); assert.equal(f.resumes[0].generation, 3);
  f.emit(event); await flush(); assert.equal(f.continuationCalls, 1);
  const count = published.length; finishModel({ text: "late old model" }); await flush(); assert.equal(published.length, count);
  let request;
  await f.controller.run({ context, skills: [], callModel: async (value) => { request = value; return { text: "fresh result" }; } });
  assert.match(JSON.stringify(request.messages), /重新观察界面/); assert.equal(JSON.stringify(request.messages).includes("late old model"), false);
  await f.controller.dispose();
});
test("real service pause and resume interrupts the same local goal without replaying its in-flight model", async () => {
  let id = 0; const values = new Map(); const resumes = []; const errors = []; let finishModel;
  const service = await new ControlService({ id: () => "pause:" + ++id, storage: { get: async (key) => values.get(key) ?? null, set: async (key, value) => { values.set(key, value); }, delete: async (key) => values.delete(key) },
    native: { installContext: async () => {}, revokeTask: async () => {}, invalidateTask: async () => {}, execute: async () => assert.fail("pause/resume must not execute") } }).initialize();
  const controller = new LocalTaskOwnerController({ service, deviceId: "phone", createId: () => "owner:" + ++id, onResume: (event) => resumes.push(event), onError: (error) => errors.push(error) });
  try {
    const opened = await controller.startGoal({ input: "check screen", originInputId: "user:pause-real" });
    const running = controller.run({ context, skills: [], callModel: () => new Promise((resolve) => { finishModel = resolve; }) });
    const rejected = assert.rejects(running, { name: "AbortError" }); await flush();
    const deadline = (await service.snapshot()).tasks[0].deadlineAt;
    await service.pauseTask(opened.taskId, opened.generation); await rejected;
    assert.equal(controller.hasPending, true); assert.equal(controller.taskId, opened.taskId);
    await service.resumeTask(opened.taskId, 2);
    for (let index = 0; index < 12 && !resumes.length; index++) { await flush(); await service.snapshot(); }
    assert.equal(resumes.length, 1, errors.map((error) => error.stack).join("\n")); assert.equal(resumes[0].generation, 3); assert.equal(resumes[0].reason, "user_resume");
    const snapshot = await service.snapshot(); assert.equal(snapshot.tasks[0].deadlineAt, deadline); assert.equal(snapshot.tasks[0].state, "ready");
    finishModel({ text: "old result" }); await flush();
    const result = await controller.run({ context, skills: [], callModel: async (request) => { assert.equal(JSON.stringify(request.messages).includes("old result"), false); return { text: "new observation needed" }; } });
    assert.equal(result.pending, false);
  } finally { await controller.dispose(); await service.dispose(); }
});
test("pause settlement and stale permission receipt never wake a local goal", async () => {
  const f = fixture(); await waitGoal(f);
  f.task.generation = 2; f.task.state = "paused_user";
  f.emit({ taskId: f.task.taskId, sourceId: f.task.sourceId, connectionId: f.task.connectionId, generation: 2, kind: "task", state: "paused_user" });
  f.emit({ taskId: f.task.taskId, sourceId: f.task.sourceId, connectionId: f.task.connectionId, generation: 2, kind: "operation", state: "settled", operationId: "old-op" });
  f.decide({ expectedGeneration: 1 }); await flush();
  assert.equal(f.resumes.length, 0); assert.equal(f.continuationCalls, 0); assert.equal(f.controller.hasPending, true);
  await f.controller.dispose();
});
test("model-error cleanup ignores a ready status captured before a pause event", async () => {
  let enterStatus; let finishStatus; let statusCalls = 0;
  const entered = new Promise((resolve) => { enterStatus = resolve; });
  const f = fixture({ status: async () => {
    const snapshot = { ...f.task };
    if (++statusCalls === 1) return snapshot;
    enterStatus(); return new Promise((resolve) => { finishStatus = () => resolve(snapshot); });
  } });
  await f.controller.startGoal({ input: "keep paused goal", originInputId: "user:error-pause" });
  const modelError = new Error("model failed before pause");
  const running = f.controller.run({ context, skills: [], callModel: async () => { throw modelError; } });
  const rejected = assert.rejects(running, (error) => error === modelError);
  await entered;
  f.task.generation = 2; f.task.state = "paused_user";
  f.emit({ taskId: f.task.taskId, sourceId: f.task.sourceId, connectionId: f.task.connectionId, generation: 2, kind: "task", state: "paused_user" });
  finishStatus(); await rejected;
  assert.equal(f.controller.taskId, f.task.taskId); assert.equal(f.controller.hasPending, true); assert.deepEqual(f.closed, []);
  await f.controller.dispose();
});
test("offline idle cleanup ignores a ready status captured before a pause event", async () => {
  let enterStatus; let finishStatus;
  const entered = new Promise((resolve) => { enterStatus = resolve; });
  const f = fixture({ status: async () => {
    const snapshot = { ...f.task }; enterStatus();
    return new Promise((resolve) => { finishStatus = () => resolve(snapshot); });
  } });
  await f.controller.startGoal({ input: "keep offline goal", originInputId: "user:idle-pause" });
  const finishing = f.controller.finishIfIdle(); await entered;
  f.task.generation = 2; f.task.state = "paused_user";
  f.emit({ taskId: f.task.taskId, sourceId: f.task.sourceId, connectionId: f.task.connectionId, generation: 2, kind: "task", state: "paused_user" });
  finishStatus(); await finishing;
  assert.equal(f.controller.taskId, f.task.taskId); assert.equal(f.controller.hasPending, true); assert.deepEqual(f.closed, []);
  await f.controller.dispose();
});
test("artifact resolver verifies chunks/hash and refuses a revoked or superseded task", async () => {
  const data = Buffer.alloc(70_000, 7); const checksum = createHash("sha256").update(data).digest("hex"); let read = 0; let corrupt = false;
  const f = fixture({ readArtifact: async (_caller, input) => { read++; const chunk = data.subarray(input.offset, input.offset + input.maxBytes); return { artifactId: "image", mediaType: "image/jpeg", totalBytes: data.length, bytes: data.length, length: chunk.length, data: chunk.toString("base64"), sha256: corrupt ? "0".repeat(64) : checksum, offset: input.offset, eof: input.offset + chunk.length === data.length }; } });
  await f.controller.startGoal({ input: "look", originInputId: "user:1" }); const resolver = f.controller.artifactResolver(); const ref = { type: "image", artifactId: "image", mediaType: "image/jpeg", width: 100, height: 100 };
  assert.equal(Buffer.from((await resolver(ref)).dataBase64, "base64").length, data.length); assert.equal(read, 3);
  corrupt = true; await assert.rejects(resolver(ref), { code: "device/conflict" });
  await f.controller.cancel(); await assert.rejects(resolver(ref)); await f.controller.dispose();
});
