import { test } from "node:test";
import assert from "node:assert/strict";
import { PendingManager } from "../src/pending.ts";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createHarness(options = {}) {
  const frames = [];
  const sent = [];
  const answered = [];
  let nextOutcome = true;
  const manager = new PendingManager({
    owner: { respond: options.ownerImpl ?? (async () => ({ ok: nextOutcome })) },
    userQuestions: { answer: options.answerImpl ?? (() => true) },
    sessions: {
      projections: async () => ({ kind: "sequenced", asOfSeq: 10, values: { userQuestions: { active: [], settled: [] } } }),
      resolveAgent: async () => ({ id: "s1" }),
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
  test(`${kind}: a failed first submission retries upstream instead of returning cached success`, async () => {
    let attempts = 0;
    const harness = createHarness({ ownerImpl: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('cannot get required service "webServer" in inactive context');
      return { ok: true };
    } });
    harness.manager.onWaterfall(kind === "question" ? { ...questionEvent, request: { ...questionEvent.request, wait: undefined } } : {
      type: "waterfall", event: "approval/request", eventId: "evt-retry", agentId: "s1", request: { toolName: "pwsh" },
    });
    const pendingId = harness.manager.list().items[0].pendingId;
    const payload = kind === "approval" ? { value: "allowed-once" } : { answers: [{ id: "q1", selected: ["A"] }] };
    await assert.rejects(harness.manager.respond("d1", "b1", pendingId, kind, payload), /inactive context/);
    assert.equal(harness.manager.debugState().live[0].settleState, "pending");
    const retried = await harness.manager.respond("d1", "b1", pendingId, kind, payload);
    assert.equal(attempts, 2, "retry must actually send to DSH");
    assert.equal(retried.duplicate, false);
    assert.equal(retried.settleState, "submitted");
    const duplicate = await harness.manager.respond("d1", "b1", pendingId, kind, payload);
    assert.equal(duplicate.duplicate, true);
    assert.equal(attempts, 2, "an acknowledged submission stays idempotent");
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

test("timed open question settles from tool/result answers and leaves pending/list", () => {
  const harness = createHarness();
  harness.manager.onWaterfall(questionEvent);
  const listed = harness.manager.list();
  assert.equal(listed.items.length, 1);
  const pendingId = listed.items[0].pendingId;
  harness.manager.onSessionEvent("s1", toolResultPending);
  const migrated = harness.frames.filter((frame) => frame.t === "question/request" && frame.phase === "continued");
  assert.equal(migrated.length, 1, "open -> continued must be broadcast");
  harness.manager.onSessionEvent("s1", toolResultAnswers);
  const closed = harness.frames.filter((frame) => frame.t === "interaction/closed" && frame.pendingId === pendingId);
  assert.equal(closed.length, 1);
  assert.equal(closed[0].reason, "settled");
  assert.deepEqual(closed[0].outcome, { value: { answers: [{ id: "q1", selected: ["A"] }] } });
  assert.equal(harness.manager.list().items.length, 0, "settled question must leave pending/list");
});

test("legacy open question settles from the ask_user_question tool result when it has no wait.callId", () => {
  const harness = createHarness();
  harness.manager.onSessionEvent("s1", { type: "tool/call", seq: 10, time: Date.now(), data: { name: "ask_user_question", callId: "call-legacy", arguments: "{}" } });
  harness.manager.onWaterfall({ type: "waterfall", event: "user-questions/request", eventId: "evt-q2", agentId: "s1", request: { questions: [{ id: "q1", question: "legacy?" }] } });
  const item = harness.manager.list().items[0];
  assert.equal(item.callId, "call-legacy", "bridge correlates the tool/call id for a legacy question");
  const respondPromise = harness.manager.respond("d1", "b1", item.pendingId, "question", { answers: [{ id: "q1", selected: ["B"] }] });
  return respondPromise.then((value) => {
    assert.equal(value.submitted, true);
    harness.manager.onSessionEvent("s1", { type: "tool/result", seq: 11, time: Date.now(), data: { message: { toolCallId: "call-legacy", content: [{ type: "text", text: JSON.stringify({ answers: [{ id: "q1", selected: ["B"] }] }) }] } } });
    const closed = harness.frames.filter((frame) => frame.t === "interaction/closed" && frame.reason === "settled");
    assert.equal(closed.length, 1);
    assert.equal(harness.manager.list().items.length, 0);
  });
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
