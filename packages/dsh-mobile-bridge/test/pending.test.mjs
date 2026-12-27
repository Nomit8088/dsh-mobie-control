import { test } from "node:test";
import assert from "node:assert/strict";
import { PendingManager } from "../src/pending.ts";
import { dispatchExtensionRpc } from "../src/bridge-rpc-extensions.ts";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createHarness(options = {}) {
  const frames = [];
  const sent = [];
  const answered = [];
  let nextOutcome = true;
  const manager = new PendingManager({
    owner: { respond: options.ownerImpl ?? (async () => ({ ok: nextOutcome })) },
    activeAgent: options.activeAgent ?? (id => ({ id, session: { id } })),
    userQuestions: { answer: options.answerImpl ?? (() => true) },
    sessions: {
      projections: options.projections ?? (async () => ({ kind: "sequenced", asOfSeq: 10, values: { userQuestions: { active: [], settled: [] } } })),
      resolveAgent: () => assert.fail("answering must not activate a cold Agent"),
      page: options.pageImpl ?? (async () => ({ records: [], hasMore: false })),
    },
    broadcast: (frame) => frames.push(frame),
    sendTo: (connection, frame) => sent.push({ connection, frame }),
    log: () => undefined,
    cancelGraceMs: options.cancelGraceMs,
    ...(options.workspaceIdForSession === undefined ? {} : { workspaceIdForSession: options.workspaceIdForSession }),
    ...(options.watchSession === undefined ? {} : { watchSession: options.watchSession }),
  });
  return {
    manager,
    frames,
    sent,
    answered,
    setOwnerOutcome(value) { nextOutcome = value; },
  };
}

for (const kind of ["approval", "question"]) {
  test(`${kind}: a lost reply stays unknown and never sends the request again`, async () => {
    let attempts = 0;
    const harness = createHarness({ ownerImpl: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("response lost after sending");
      return { ok: true };
    } });
    harness.manager.onWaterfall(kind === "question" ? { ...questionEvent, request: { ...questionEvent.request, wait: undefined } } : {
      type: "waterfall", event: "approval/request", eventId: "evt-retry", agentId: "s1", request: { toolName: "pwsh" },
    });
    const pendingId = harness.manager.list().items[0].pendingId;
    const payload = kind === "approval" ? { value: "allowed-once" } : { answers: [{ id: "q1", selected: ["A"] }] };
    for (let i = 0; i < 2; ++i) {
      await assert.rejects(harness.manager.respond("d1", "b1", pendingId, kind, payload), { code: "operation/unknown" });
    }
    assert.equal(attempts, 1);
    assert.equal(harness.manager.list().items[0].answerable, false);
    harness.manager.dispose();
  });
}

test("concurrent identical answers wait for the same upstream acknowledgement; conflicting answers fail", async () => {
  let finish;
  let attempts = 0;
  const harness = createHarness({ ownerImpl: () => {
    attempts += 1;
    return new Promise((resolve) => { finish = resolve; });
  } });
  harness.manager.onWaterfall({ type: "waterfall", event: "approval/request", eventId: "evt-parallel", agentId: "s1", request: {} });
  const pendingId = harness.manager.list().items[0].pendingId;
  const first = harness.manager.respond("d1", "b1", pendingId, "approval", { value: "allowed-once" });
  let duplicateFinished = false;
  const second = harness.manager.respond("d2", "b2", pendingId, "approval", { value: "allowed-once" }).then((value) => { duplicateFinished = true; return value; });
  await Promise.resolve();
  assert.equal(duplicateFinished, false, "in-flight is not an acknowledgement");
  await assert.rejects(harness.manager.respond("d2", "b2", pendingId, "approval", { value: "rejected" }), (error) => error.code === "interaction/conflict");
  finish({ ok: true });
  assert.equal((await first).duplicate, false);
  assert.equal((await second).duplicate, true);
  assert.equal(attempts, 1);
  harness.manager.dispose();
});

test("a rejected answer never becomes successful on a second click", async () => {
  const harness = createHarness();
  harness.setOwnerOutcome(false);
  harness.manager.onWaterfall({ type: "waterfall", event: "approval/request", eventId: "evt-rejected", agentId: "s1", request: {} });
  const pendingId = harness.manager.list().items[0].pendingId;
  await assert.rejects(harness.manager.respond("d1", "b1", pendingId, "approval", { value: "allowed-once" }), (error) => error.code === "internal/upstream-error");
  await assert.rejects(harness.manager.respond("d1", "b1", pendingId, "approval", { value: "allowed-once" }), (error) => error.code === "interaction/unavailable");
  harness.manager.dispose();
});

test("revocation remains authoritative while matching answers are in flight", async () => {
  let finish;
  const harness = createHarness({ ownerImpl: () => new Promise((resolve) => { finish = resolve; }) });
  harness.manager.onWaterfall({ type: "waterfall", event: "approval/request", eventId: "evt-revoke-race", agentId: "s1", request: {} });
  const pendingId = harness.manager.list().items[0].pendingId;
  const first = harness.manager.respond("d1", "b1", pendingId, "approval", { value: "allowed-once" });
  const duplicate = harness.manager.respond("d2", "b2", pendingId, "approval", { value: "allowed-once" });
  const firstRejected = assert.rejects(first, (error) => error.code === "interaction/revoked");
  const duplicateRejected = assert.rejects(duplicate, (error) => error.code === "interaction/revoked");
  harness.manager.onBindingRevoked("b1", []);
  await assert.rejects(harness.manager.respond("d2", "b2", pendingId, "approval", { value: "allowed-once" }), (error) => error.code === "interaction/revoked");
  finish({ ok: true });
  await Promise.all([firstRejected, duplicateRejected]);
  harness.manager.dispose();
});

const questionEvent = {
  type: "waterfall",
  event: "user-questions/request",
  eventId: "evt-q1",
  agentId: "s1",
  request: {
    questions: [{ id: "q1", question: "choose?", options: [{ label: "A" }, { label: "B" }] }],
    wait: { callId: "call-q1", timed: true },
  },
};

const toolResultPending = {
  type: "tool/result",
  seq: 20,
  time: Date.now(),
  data: { message: { toolCallId: "call-q1", content: [{ type: "text", text: JSON.stringify({ pending: true, callId: "call-q1", message: "pending" }) }] } },
};

const toolResultAnswers = {
  type: "tool/result",
  seq: 21,
  time: Date.now(),
  data: { message: { toolCallId: "call-q1", content: [{ type: "text", text: JSON.stringify({ answers: [{ id: "q1", selected: ["A"] }] }) }] } },
};

const approvalEvent = { type: "waterfall", event: "approval/request", eventId: "evt-a", agentId: "s1",
  request: { toolName: "pwsh", callId: "a", displayReason: { en: "Run command", zh: "执行命令" } } };
const payload = { answers: [{ id: "q1", selected: ["A"] }] };
const asked = { type: "approval/asked", seq: 30, time: 1, data: { id: "audit", toolName: "pwsh", callId: "a" } };
const decided = { type: "approval/decided", seq: 31, time: 2, data: { id: "audit", outcome: "allowed-once" } };

test("only a sequenced projection may migrate or settle a question", async t => {
  let projection;
  const { manager, frames } = createHarness({ projections: async () => projection });
  t.after(() => manager.dispose());
  manager.onWaterfall(questionEvent);
  const continued = { callId: "call-q1", state: "continued" };
  const settled = { callId: "call-q1", ...payload };
  for (const baseline of [{ kind: "migration-required" }, { kind: "sequenced" }, { kind: "sequenced", asOfSeq: NaN }]) {
    for (const userQuestions of [{ active: [continued], settled: [] }, { active: [], settled: [settled] }]) {
      projection = { ...baseline, values: { userQuestions } };
      await manager.pollQuestionEvidence();
      assert.equal(manager.list().items[0]?.phase, "open");
    }
  }
  projection = { kind: "sequenced", asOfSeq: 22, values: { userQuestions: { active: [], settled: [settled] } } };
  await manager.pollQuestionEvidence();
  assert.equal(frames.at(-1).reason, "settled");
});

test("a stale or ambiguous projection cannot overwrite a later continued question", async t => {
  let projection;
  const { manager } = createHarness({ projections: async () => projection });
  t.after(() => manager.dispose());
  manager.onWaterfall(questionEvent);
  manager.onSessionEvent("s1", toolResultPending);
  const answer = { callId: "call-q1", ...payload };
  for (const [asOfSeq, settled] of [[19, [answer]], [21, [answer, answer]]]) {
    projection = { kind: "sequenced", asOfSeq, values: { userQuestions: { active: [], settled } } };
    await manager.pollQuestionEvidence();
    assert.equal(manager.list().items[0]?.phase, "continued");
  }
});

test("a timed waterfall cancellation followed by a pending result keeps the same continued question on reconnect", async t => {
  const agent = { id: "s1", session: { id: "s1" } };
  const effects = [];
  const { manager, frames } = createHarness({ cancelGraceMs: 5, activeAgent: () => agent,
    answerImpl: (...args) => { effects.push(args); return true; } });
  t.after(() => manager.dispose());
  manager.onOwnerReady({ clientId: "one", generation: 1 });
  manager.onWaterfall(questionEvent);
  const { pendingId } = manager.list().items[0];
  manager.onCancel(questionEvent.eventId);
  manager.onSessionEvent("s1", toolResultPending);
  manager.onCancel(questionEvent.eventId);
  assert.equal(frames.filter(frame => frame.t === "question/request" && frame.phase === "continued").length, 1);
  manager.onOwnerDisconnect("lost");
  manager.onOwnerReady({ clientId: "two", generation: 2 });
  await sleep(30);
  assert.equal(manager.list().items[0]?.pendingId, pendingId);
  const respond = () => manager.respond("d", "b", pendingId, "question", payload, () => {}, "op");
  assert.equal((await respond()).settleState, "queued");
  assert.equal((await respond()).duplicate, true);
  assert.deepEqual(effects, [[agent, "call-q1", payload]]);
  assert.equal(manager.settledAnswerEvidence("d", "b", pendingId, "question", "op", () => true), undefined);
  manager.onSessionEvent("s1", { type: "user/message", seq: 21, time: 1, data: {
    source: { kind: "user-question-reply", callId: "call-q1", outcome: "answered" },
    content: [{ type: "text", text: JSON.stringify({ kind: "answer_to_pending_question", callId: "call-q1", ...payload }) }],
  } });
  assert.equal(frames.at(-1).reason, "settled");
  assert.equal(manager.settledAnswerEvidence("d", "b", pendingId, "question", "op", () => true)?.settleState, "settled");
});

test("a continued answer requires the live Agent of this session", async t => {
  for (const agent of [undefined, { id: "wrong", session: { id: "s1" } }, { id: "s1", session: { id: "wrong" } }]) {
    const { manager } = createHarness({ activeAgent: () => agent, answerImpl: () => assert.fail("wrong Agent") });
    t.after(() => manager.dispose());
    manager.onWaterfall(questionEvent);
    manager.onSessionEvent("s1", { ...toolResultPending, data: { message: { toolCallId: "call-q1", content: [] }, error: { code: "TOOL_OUTCOME_UNKNOWN" } } });
    assert.equal(manager.list().items[0]?.phase, "continued");
    await assert.rejects(manager.respond("d", "b", manager.list().items[0].pendingId, "question", payload), { code: "interaction/unavailable" });
  }
});

test("failed tool results and unrelated answers cannot confirm a question", t => {
  const { manager, frames } = createHarness();
  t.after(() => manager.dispose());
  manager.onWaterfall(questionEvent);
  manager.onSessionEvent("s1", { ...toolResultAnswers, data: { ...toolResultAnswers.data, error: { code: "FAILED" } } });
  assert.equal(frames.at(-1).reason, "closed-unconfirmed");
  manager.onWaterfall({ ...questionEvent, eventId: "unbound", request: { questions: questionEvent.request.questions } });
  manager.onSessionEvent("s1", toolResultAnswers);
  assert.equal(manager.list().items.length, 1);
});

test("a continued reply waits for its user message even if a tool result carries matching answers", t => {
  const { manager } = createHarness();
  t.after(() => manager.dispose());
  manager.onWaterfall(questionEvent);
  manager.onSessionEvent("s1", toolResultPending);
  manager.onSessionEvent("s1", toolResultAnswers);
  assert.equal(manager.list().items[0]?.phase, "continued");
});

test("the losing mobile response is never attributed a matching Web decision", async t => {
  const reply = Promise.withResolvers();
  const { manager, frames } = createHarness({ ownerImpl: () => reply.promise });
  t.after(() => manager.dispose());
  manager.onSessionEvent("s1", asked);
  manager.onWaterfall(approvalEvent);
  const { pendingId } = manager.list().items[0];
  const answer = manager.respond("d", "b", pendingId, "approval", { value: "allowed-once" }, () => {}, "op");
  manager.onCancel(approvalEvent.eventId);
  manager.onSessionEvent("s1", decided);
  reply.resolve({ ok: true });
  const result = await answer;
  assert.equal(result.settleState, "submitted");
  assert.equal(manager.settledAnswerEvidence("d", "b", pendingId, "approval", "op", () => true), undefined);
  assert.equal(frames.at(-1).external, true);
  assert.equal(frames.at(-1).byDeviceId, undefined);
  assert.equal(frames.filter(frame => frame.t === "interaction/closed").length, 1);
});

test("a Web cancellation arriving after the durable decision still prevents claiming the phone operation", async t => {
  const reply = Promise.withResolvers();
  const { manager, frames } = createHarness({ ownerImpl: () => reply.promise });
  t.after(() => manager.dispose());
  manager.onWaterfall(approvalEvent);
  const { pendingId } = manager.list().items[0];
  const result = manager.respond("d", "b", pendingId, "approval", { value: "allowed-once" }, () => {}, "op");
  manager.onSessionEvent("s1", asked);
  manager.onSessionEvent("s1", decided);
  manager.onCancel(approvalEvent.eventId);
  reply.resolve({ ok: true });
  assert.equal((await result).settleState, "submitted");
  assert.equal(manager.settledAnswerEvidence("d", "b", pendingId, "approval", "op", () => true), undefined);
  assert.equal(frames.at(-1).byDeviceId, undefined);
});

test("an owner change during a projection read cannot route an old click through the replacement stream", async t => {
  const reading = Promise.withResolvers();
  let calls = 0;
  const { manager } = createHarness({ projections: () => reading.promise, ownerImpl: async () => { calls++; return { ok: true }; } });
  t.after(() => manager.dispose());
  manager.onOwnerReady({ clientId: "one", generation: 1 });
  manager.onWaterfall(questionEvent);
  const { pendingId } = manager.list().items[0];
  const result = manager.respond("d", "b", pendingId, "question", payload);
  manager.onOwnerDisconnect("gone");
  manager.onOwnerReady({ clientId: "two", generation: 2 });
  manager.onWaterfall(questionEvent);
  reading.resolve(null);
  await assert.rejects(result, { code: "interaction/unavailable" });
  assert.equal(calls, 0);
});

test("redelivery must match the current session and request before an old owner handle may be answered", async t => {
  let effects = 0;
  const { manager } = createHarness({ ownerImpl: async () => { effects++; return { ok: true }; } });
  t.after(() => manager.dispose());
  manager.onOwnerReady({ clientId: "one", generation: 1 });
  manager.onWaterfall(approvalEvent);
  const { pendingId, displayReason } = manager.list().items[0];
  assert.equal(displayReason, "执行命令");
  const submit = () => manager.respond("d", "b", pendingId, "approval", { value: "rejected" });
  manager.onOwnerDisconnect("lost");
  await assert.rejects(submit(), { code: "interaction/unavailable" });
  manager.onOwnerReady({ clientId: "two", generation: 2 });
  manager.onWaterfall({ ...approvalEvent, agentId: "other" });
  manager.onWaterfall({ ...approvalEvent, request: { ...approvalEvent.request, reason: "changed" } });
  await assert.rejects(submit(), { code: "interaction/unavailable" });
  manager.onWaterfall(approvalEvent);
  assert.equal(manager.list().items[0].pendingId, pendingId);
  assert.equal((await submit()).settleState, "submitted");
  manager.onOwnerDisconnect("lost reply");
  manager.onOwnerReady({ clientId: "three", generation: 3 });
  manager.onWaterfall(approvalEvent);
  assert.equal((await submit()).duplicate, true);
  assert.equal(effects, 1);
});

test("a Web cancellation immediately disables the old handle and recovers the audit pair missed by a late watcher", async t => {
  const reads = [];
  const { manager, frames } = createHarness({ cancelGraceMs: 5, pageImpl: async request => {
    reads.push(request);
    return { records: [asked, decided].map(event => ({ type: "event", event })), hasMore: false };
  } });
  t.after(() => manager.dispose());
  manager.onWaterfall(approvalEvent);
  manager.onCancel(approvalEvent.eventId);
  await assert.rejects(manager.respond("d", "b", manager.list().items[0].pendingId, "approval", { value: "rejected" }), { code: "interaction/unavailable" });
  await sleep(30);
  assert.deepEqual(reads, [{ sessionId: "s1", maxMessages: 50 }]);
  assert.equal(frames.at(-1).outcome?.value, "allowed-once");
  assert.equal(frames.at(-1).external, true);
});

test("out of order, truncated, or invalid approval pairs never confirm a result", async t => {
  for (const record of [
    { event: { ...decided, seq: 29 } }, { event: decided, truncated: true },
    { event: { ...decided, data: { id: "audit", outcome: "approved" } } },
  ]) {
    const { manager, frames } = createHarness({ pageImpl: async () => ({ records: [record], hasMore: false }) });
    t.after(() => manager.dispose());
    manager.onWaterfall(approvalEvent);
    manager.onSessionEvent("s1", asked);
    await manager.closeAfterEvidenceCheck([...manager.live.values()][0], "closed-unconfirmed", { external: true });
    assert.equal(frames.at(-1).reason, "closed-unconfirmed");
    assert.equal(frames.at(-1).outcome, undefined);
    manager.onWaterfall(approvalEvent);
    assert.equal(manager.list().items.length, 0, "redelivery must not recreate a closed card");
  }
});

test("a missing owner redelivery checks the audit log once and expires the retained answer without another close", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 100_000 });
  let reads = 0;
  const { manager, frames } = createHarness({ pageImpl: async () => {
    reads++;
    return { records: [asked, decided].map(event => ({ type: "event", event })), hasMore: false };
  } });
  t.after(() => manager.dispose());
  manager.onOwnerReady({ clientId: "one", generation: 1 });
  manager.onWaterfall(approvalEvent);
  const { pendingId } = manager.list().items[0];
  manager.onOwnerDisconnect("lost");
  t.mock.timers.tick(100_000);
  manager.onOwnerReady({ clientId: "two", generation: 2 });
  t.mock.timers.tick(2000);
  await new Promise(setImmediate);
  assert.equal(reads, 1);
  assert.equal(frames.at(-1).reason, "settled");
  t.mock.timers.tick(60_000);
  assert.equal(manager.sessionIdFor(pendingId), "s1");
  t.mock.timers.tick(3_540_001);
  assert.equal(manager.sessionIdFor(pendingId), undefined);
  assert.equal(manager.byEventId.has(approvalEvent.eventId), false);
});

test("confirmed deletion retires only that session, including in-flight and replayed cards", async t => {
  const reply = Promise.withResolvers();
  const { manager, frames } = createHarness({ ownerImpl: () => reply.promise });
  t.after(() => manager.dispose());
  manager.onWaterfall(approvalEvent);
  manager.onWaterfall({ ...questionEvent, agentId: "s2" });
  const { pendingId } = manager.list().items[0];
  const answer = manager.respond("d", "b", pendingId, "approval", { value: "rejected" });
  manager.onSessionDeleted("s1");
  reply.resolve({ ok: false });
  await assert.rejects(answer, { code: "interaction/revoked" });
  manager.onWaterfall(approvalEvent);
  assert.deepEqual(manager.list().items.map(x => x.sessionId), ["s2"]);
  assert.deepEqual(manager.taskPendingHints("task_1", "s1").hints, []);
  assert.equal(manager.sessionIdFor(pendingId), undefined);
  assert.deepEqual(frames.filter(frame => frame.t === "interaction/closed").map(frame => frame.reason), ["revoked"]);
});

test("exclusive answers verify the requested session, batch and authorization before host admission", async t => {
  let allowed = true, effects = 0;
  const { manager } = createHarness({ projections: async () => { allowed = false; }, ownerImpl: async () => { effects++; return { ok: true }; } });
  t.after(() => manager.dispose());
  manager.onWaterfall(questionEvent);
  const { pendingId } = manager.list().items[0];
  const rpc = args => dispatchExtensionRpc({ pending: () => manager, objectGuard() { if (!allowed) throw new Error("revoked"); },
    captureLocalScope: async (id, check) => ({ check }) },
    { deviceId: "d", bindingId: "b" }, { id: "r", method: "question/respond", args: { pendingId, ...args } });
  await assert.rejects(rpc({ sessionId: "other", ...payload }), { code: "session/not-found" });
  await assert.rejects(rpc({ answers: {} }), { code: "protocol/args-invalid", message: "answers must be an array" });
  await assert.rejects(rpc({ answers: [{ id: "other", selected: [] }] }), { code: "protocol/args-invalid" });
  await assert.rejects(rpc(payload), /revoked/);
  assert.equal(effects, 0);
});

test("exclusive approval checks the owning environment only for a new grant, leaving refusals and lookups available", async t => {
  const captures = [], effects = [];
  const ready = Promise.withResolvers();
  const { manager } = createHarness({ ownerImpl: async (event, result) => { effects.push([event, result.value]); return { ok: true }; } });
  t.after(() => manager.dispose());
  const rpc = (pendingId, value) => dispatchExtensionRpc({ pending: () => manager, objectGuard() {},
    async captureLocalScope(id, guard) { captures.push(id); guard(); await ready.promise; return { check: guard }; } },
  { deviceId: "d", bindingId: "b" }, { id: "r", method: "approval/respond", args: { pendingId, value } });
  manager.onWaterfall(approvalEvent);
  const { pendingId } = manager.list().items[0];
  await assert.rejects(rpc(pendingId, "always"), { code: "protocol/args-invalid", message: "approval value must be allowed-once or rejected" });
  const first = rpc(pendingId, "allowed-once");
  const duplicate = rpc(pendingId, "allowed-once");
  await assert.rejects(rpc(pendingId, "rejected"), { code: "interaction/conflict" });
  assert.deepEqual(effects, []);
  ready.resolve();
  assert.equal((await first).value.duplicate, false);
  assert.equal((await duplicate).value.duplicate, true);
  assert.equal((await rpc(pendingId, "allowed-once")).value.duplicate, true);
  manager.onWaterfall({ ...approvalEvent, eventId: "decline" });
  await rpc(manager.list().items.at(-1).pendingId, "rejected");
  assert.deepEqual(captures, ["s1"]);
  assert.deepEqual(effects, [["evt-a", "allowed-once"], ["decline", "rejected"]]);
});

test("changing environments while resolving a question prevents both possible answer paths", async t => {
  for (const state of ["open", "continued"]) {
    let current = true, calls = 0;
    const { manager } = createHarness({ projections: async () => {
      current = false;
      return { kind: "sequenced", asOfSeq: 5, values: { userQuestions: { active: [{ callId: "call-q1", state }], settled: [] } } };
    }, ownerImpl: async () => { calls++; return { ok: true }; }, answerImpl: () => { calls++; return true; } });
    t.after(() => manager.dispose());
    manager.onWaterfall(questionEvent);
    const { pendingId } = manager.list().items[0];
    await assert.rejects(dispatchExtensionRpc({ pending: () => manager, objectGuard() {},
      async captureLocalScope(id) {
        assert.equal(id, "s1");
        assert.ok(current);
        return { check() { if (!current) throw new Error("environment changed"); } };
      } }, { deviceId: "d", bindingId: "b" }, { id: "r", method: "question/respond", args: { pendingId, ...payload } }), /environment changed/);
    assert.equal(calls, 0);
  }
});

test("timed open question settles from tool/result answers and leaves pending/list", () => {
  const harness = createHarness();
  harness.manager.onWaterfall(questionEvent);
  const listed = harness.manager.list();
  assert.equal(listed.items.length, 1);
  const pendingId = listed.items[0].pendingId;
  harness.manager.onSessionEvent("s1", toolResultAnswers);
  const closed = harness.frames.filter((frame) => frame.t === "interaction/closed" && frame.pendingId === pendingId);
  assert.equal(closed.length, 1);
  assert.equal(closed[0].reason, "settled");
  assert.deepEqual(closed[0].outcome, { value: { answers: [{ id: "q1", selected: ["A"] }] } });
  assert.equal(harness.manager.list().items.length, 0, "settled question must leave pending/list");
});

test("RC1 blocking questions without wait.callId require an exact, unique tool call before settling", () => {
  const harness = createHarness();
  const request = { questions: questionEvent.request.questions };
  harness.manager.onSessionEvent("s1", { type: "tool/call", seq: 9, time: Date.now(), data: { name: "ask_user_question", callId: "call-legacy", arguments: JSON.stringify(request) } });
  harness.manager.onSessionEvent("s1", { type: "tool/call", seq: 10, time: Date.now(), data: { name: "ask_user_question", callId: "unrelated", arguments: '{"questions":[{"id":"q1","question":"different?"}]}' } });
  harness.manager.onWaterfall({ type: "waterfall", event: "user-questions/request", eventId: "evt-q2", agentId: "s1", request });
  const item = harness.manager.list().items[0];
  assert.equal(item.callId, "call-legacy", "bridge correlates the tool/call id for a legacy question");
  const respondPromise = harness.manager.respond("d1", "b1", item.pendingId, "question", { answers: [{ id: "q1", selected: ["B"] }] }, () => {}, "op");
  return respondPromise.then((value) => {
    assert.equal(value.submitted, true);
    harness.manager.onSessionEvent("s1", { type: "tool/result", seq: 11, time: Date.now(), data: { message: { toolCallId: "call-legacy", content: [{ type: "text", text: JSON.stringify({ answers: [{ id: "q1", selected: ["B"] }] }) }] } } });
    const closed = harness.frames.filter((frame) => frame.t === "interaction/closed" && frame.reason === "settled");
    assert.equal(closed.length, 1);
    assert.equal(harness.manager.list().items.length, 0);
  });
});

test("identical parallel blocking questions remain unconfirmed without a call identifier", t => {
  const { manager } = createHarness();
  t.after(() => manager.dispose());
  const request = { questions: questionEvent.request.questions };
  for (const seq of [1, 2]) manager.onSessionEvent("s1", { type: "tool/call", seq, time: 1,
    data: { name: "ask_user_question", callId: `call-q${seq}`, arguments: JSON.stringify(request) } });
  manager.onWaterfall({ ...questionEvent, request });
  manager.onSessionEvent("s1", toolResultAnswers);
  assert.equal(manager.list().items[0]?.callId, "");
});

test("continued answer settles from user-question-reply user/message", async () => {
  const harness = createHarness();
  harness.manager.onWaterfall(questionEvent);
  harness.manager.onSessionEvent("s1", toolResultPending);
  const item = harness.manager.list().items[0];
  const value = await harness.manager.respond("d1", "b1", item.pendingId, "question", { answers: [{ id: "q1", selected: ["A"] }] });
  assert.equal(value.settleState, "queued");
  harness.manager.onSessionEvent("s1", {
    type: "user/message",
    seq: 22,
    time: Date.now(),
    data: { source: { kind: "user-question-reply", callId: "call-q1", outcome: "answered" }, content: [{ type: "text", text: JSON.stringify({ answers: [{ id: "q1", selected: ["A"] }] }) }] },
  });
  const closed = harness.frames.filter((frame) => frame.t === "interaction/closed" && frame.reason === "settled");
  assert.equal(closed.length, 1);
  assert.equal(harness.manager.list().items.length, 0);
});

test("answered-by-binding pending closes revoked; a later answer returns interaction/revoked", async () => {
  const harness = createHarness();
  harness.manager.onWaterfall({ type: "waterfall", event: "approval/request", eventId: "evt-a1", agentId: "s1", request: { toolName: "pwsh" } });
  const item = harness.manager.list().items[0];
  const submitted = await harness.manager.respond("d1", "b1", item.pendingId, "approval", { value: "allowed-once" });
  assert.equal(submitted.settleState, "submitted");
  harness.manager.onBindingRevoked("b1", []);
  const closed = harness.frames.filter((frame) => frame.t === "interaction/closed" && frame.pendingId === item.pendingId);
  assert.equal(closed.length, 1);
  assert.equal(closed[0].reason, "revoked");
  await assert.rejects(
    () => harness.manager.respond("d1", "b1", item.pendingId, "approval", { value: "allowed-once" }),
    (error) => error.code === "interaction/revoked",
  );
});

test("building revocation notifies the revoked device without closing pendings for other devices", () => {
  const harness = createHarness();
  harness.manager.onWaterfall({ type: "waterfall", event: "approval/request", eventId: "evt-a2", agentId: "s1", request: { toolName: "pwsh" } });
  const item = harness.manager.list().items[0];
  const connection = { id: "conn-b", send: () => true };
  harness.manager.onDeviceRevoked("device-b", [connection]);
  assert.equal(harness.sent.length, 1);
  assert.equal(harness.sent[0].connection.id, "conn-b");
  assert.equal(harness.sent[0].frame.reason, "revoked");
  assert.equal(harness.manager.list().items.length, 1, "pending stays live for other devices");
  assert.equal(harness.manager.list().items[0].pendingId, item.pendingId);
});

test("REPLY_QUEUED from userQuestions.answer maps to interaction/conflict", async () => {
  const harness = createHarness({
    answerImpl: () => {
      const error = new Error("answer already queued");
      error.code = "REPLY_QUEUED";
      throw error;
    },
  });
  harness.manager.onWaterfall(questionEvent);
  harness.manager.onSessionEvent("s1", toolResultPending);
  const item = harness.manager.list().items[0];
  await assert.rejects(
    () => harness.manager.respond("d1", "b1", item.pendingId, "question", { answers: [{ id: "q1", selected: ["A"] }] }),
    (error) => error.code === "interaction/conflict",
  );
});

test("cancel frame without durable evidence closes closed-unconfirmed after the grace", async () => {
  const harness = createHarness({ cancelGraceMs: 20 });
  harness.manager.onWaterfall({ type: "waterfall", event: "approval/request", eventId: "evt-cancel-1", agentId: "s1", request: { toolName: "pwsh" } });
  const item = harness.manager.list().items[0];
  harness.manager.onCancel("evt-cancel-1");
  await sleep(70);
  const closed = harness.frames.filter((frame) => frame.t === "interaction/closed" && frame.pendingId === item.pendingId);
  assert.equal(closed.length, 1);
  assert.equal(closed[0].reason, "closed-unconfirmed");
  assert.equal(harness.manager.list().items.length, 0);
});

test("a pending card carries the derived workspaceId for grouping", () => {
  const harness = createHarness({ workspaceIdForSession: (sessionId) => (sessionId === "s1" ? "w1" : undefined) });
  harness.manager.onWaterfall({ type: "waterfall", event: "approval/request", eventId: "evt-ws-1", agentId: "s1", request: { toolName: "pwsh" } });
  const frame = harness.frames.find((candidate) => candidate.t === "approval/request");
  assert.equal(frame.workspaceId, "w1", "the pushed frame must let the phone group the card");
  assert.equal(harness.manager.list().items[0].workspaceId, "w1", "pending/list must agree with the pushed frame");
});

test("a pending whose host has no workspace support simply omits workspaceId", () => {
  const harness = createHarness();
  harness.manager.onWaterfall({ type: "waterfall", event: "approval/request", eventId: "evt-ws-2", agentId: "s1", request: { toolName: "pwsh" } });
  const frame = harness.frames.find((candidate) => candidate.t === "approval/request");
  assert.equal("workspaceId" in frame, false);
  assert.equal("workspaceId" in harness.manager.list().items[0], false);
});

test("an approval answered on the desktop settles from durable approval/decided", async () => {
  const harness = createHarness({
    cancelGraceMs: 10,
    pageImpl: async () => ({
      records: [
        {
          type: "event",
          event: {
            type: "approval/decided",
            seq: 31,
            time: Date.now(),
            data: { id: "audit-1", outcome: "rejected" },
          },
        },
      ],
      hasMore: false,
    }),
  });
  // The bridge learns the audit id from the forwarded approval/asked event.
  harness.manager.onSessionEvent("s1", { type: "approval/asked", seq: 30, time: Date.now(), data: { id: "audit-1", toolName: "pwsh" } });
  harness.manager.onWaterfall({ type: "waterfall", event: "approval/request", eventId: "evt-ext-1", agentId: "s1", request: { toolName: "pwsh" } });
  const item = harness.manager.list().items[0];
  // The desktop answers: our owner client only sees a reason-less cancel.
  harness.manager.onCancel("evt-ext-1");
  await sleep(120);
  const closed = harness.frames.filter((frame) => frame.t === "interaction/closed" && frame.pendingId === item.pendingId);
  assert.equal(closed.length, 1);
  assert.equal(closed[0].reason, "settled", "durable evidence upgrades the close to a real outcome");
  assert.deepEqual(closed[0].outcome, { value: "rejected" }, "the phone learns what the desktop chose");
  assert.equal(closed[0].outcomeSource, "durable");
  assert.equal(closed[0].external, true);
});

test("without durable evidence an externally answered approval stays closed-unconfirmed", async () => {
  const harness = createHarness({ cancelGraceMs: 10 });
  harness.manager.onWaterfall({ type: "waterfall", event: "approval/request", eventId: "evt-ext-2", agentId: "s1", request: { toolName: "pwsh" } });
  const item = harness.manager.list().items[0];
  harness.manager.onCancel("evt-ext-2");
  await sleep(120);
  const closed = harness.frames.filter((frame) => frame.t === "interaction/closed" && frame.pendingId === item.pendingId);
  assert.equal(closed.length, 1);
  assert.equal(closed[0].reason, "closed-unconfirmed", "no evidence must never be reported as settled");
  assert.equal(closed[0].outcome, undefined);
});

test("a new pending asks the bridge to watch its session for settlement evidence", () => {
  const watched = [];
  const harness = createHarness({ watchSession: (sessionId) => watched.push(sessionId) });
  harness.manager.onWaterfall({ type: "waterfall", event: "approval/request", eventId: "evt-watch-1", agentId: "s1", request: { toolName: "pwsh" } });
  assert.deepEqual(watched, ["s1"], "settlement evidence lives in the session log");
});
