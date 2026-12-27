import { test } from "node:test";
import assert from "node:assert/strict";
import { SessionService } from "../src/sessions.ts";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));


test("dispose aborts a pending snapshot and cannot resurrect its subscription", async () => {
  let release;
  let signal;
  const service = new SessionService({ follow(_args, observedSignal) {
    signal = observedSignal;
    return { [Symbol.asyncIterator]() { return this; }, next: () => new Promise((resolve) => { release = resolve; }) };
  } }, {});
  const pending = service.subscribe(sink(), { sessionId: "s1" });
  service.dispose();
  assert.equal(signal.aborted, true);
  release({ done: false, value: { type: "snapshot", cursor: 0, records: [], projections: {} } });
  await assert.rejects(pending, /bridge is stopping/);
  assert.deepEqual(service.activeSubscriptionIds(), []);
});

test("dispose closes internal and phone follows and drops late durable events", async () => {
  const signals = [];
  const late = [];
  const events = [];
  const service = new SessionService({ follow(_args, signal) {
    signals.push(signal);
    let opened = false;
    return { [Symbol.asyncIterator]() { return this; }, next() {
      if (!opened) { opened = true; return Promise.resolve({ done: false, value: { type: "snapshot", cursor: 0, records: [], projections: {} } }); }
      return new Promise((resolve) => { late.push(resolve); });
    } };
  } }, { onSessionEvent: (_sessionId, event) => events.push(event) });
  const target = sink();
  await service.subscribe(target, { sessionId: "s1" });
  await service.watchInternal("s2");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(service.activeSubscriptionIds().length, 2);
  service.dispose();
  assert.equal(signals.every((signal) => signal.aborted), true);
  assert.deepEqual(service.activeSubscriptionIds(), []);
  for (const resolve of late) resolve({ done: false, value: { type: "event", event: { type: "approval/decided", seq: 1, time: 1, data: {} } } });
  await Promise.resolve();
  assert.deepEqual(events, []);
  assert.deepEqual(target.frames, []);
});


function sink() {
  return { id: "conn-test", frames: [], send(frame) { this.frames.push(frame); return true; } };
}

function serviceWithFrames(frames) {
  const controller = {
    follow() {
      return (async function* generate() {
        for (const frame of frames) yield frame;
        // Keep the stream open: a real follow stays subscribed until cancelled.
        await new Promise(() => undefined);
      })();
    },
    list: async () => ({ items: [] }),
    create: async () => ({ sessionId: "s1" }),
    rename: async () => ({ title: "t", seq: 1 }),
    fork: async () => ({ sessionId: "s2" }),
    prompt: async () => ({ accepted: true }),
    cancel: () => ({ accepted: true }),
    events: async () => ({ cursor: -1, records: [], hasMore: false }),
    projections: async () => null,
    resolveAgent: async () => ({ agent: {} }),
  };
  return new SessionService(controller, {});
}

test("a newly created hidden blank session can be subscribed and becomes visible after its first prompt", async (t) => {
  const rows = [];
  const follows = [];
  let startTurn;
  const turn = new Promise((resolve) => { startTurn = resolve; });
  const service = new SessionService({
    create: async () => {
      rows.push({ sessionId: "created", blank: true });
      return { sessionId: "created" };
    },
    list: async () => ({ items: rows }),
    follow(request) {
      follows.push(request.address.sessionId);
      return (async function* () {
        yield { type: "snapshot", cursor: 0, records: [], hasMore: false, projections: {} };
        await turn;
        yield { type: "event", event: { type: "turn/start", seq: 1, time: 1, data: {} } };
        await new Promise(() => undefined);
      })();
    },
    prompt: async (request) => {
      assert.equal(request.sessionId, "created");
      return { accepted: true };
    },
  }, {});
  t.after(() => service.dispose());
  const created = await service.create({});
  assert.equal(created.sessionId, "created");
  assert.deepEqual((await service.list()).items, []);
  assert.equal((await service.listPage()).total, 0);
  const target = sink();
  const opened = await service.subscribe(target, { sessionId: created.sessionId });
  assert.ok(opened.subId);
  assert.deepEqual(opened.snapshot.records, []);
  assert.deepEqual(follows, [created.sessionId], "subscribe does not require list membership");
  await service.prompt({ sessionId: created.sessionId, requestId: "first", mode: "queue", content: [{ type: "text", text: "hello" }] });
  assert.deepEqual((await service.list()).items, [], "an accepted prompt may not have started its first turn yet");
  rows[0] = { ...rows[0], blank: false };
  startTurn();
  await new Promise(setImmediate);
  assert.equal(target.frames.some((frame) => frame.t === "event" && frame.event.type === "turn/start"), true);
  assert.deepEqual((await service.list()).items.map((item) => item.sessionId), [created.sessionId]);
  assert.equal((await service.listPage()).total, 1);
});

test("upstream seq gap ends the subscription with sub_end resync-required", async () => {
  const target = sink();
  const service = serviceWithFrames([
    { type: "snapshot", cursor: 10, records: [], hasMore: false, projections: {} },
    { type: "event", event: { type: "user/message", seq: 12, time: 1, data: {} } },
  ]);
  const { subId, snapshot } = await service.subscribe(target, { sessionId: "s1", assistantStream: true });
  assert.equal(snapshot.cursor, 10);
  await sleep(60);
  const end = target.frames.find((frame) => frame.t === "sub_end");
  assert.ok(end, "sub_end must be sent for a missing seq");
  assert.equal(end.subId, subId);
  assert.equal(end.reason, "resync-required");
  assert.equal(target.frames.filter((frame) => frame.t === "event").length, 0, "the gap event must not be forwarded");
});

test("contiguous upstream events are forwarded without sub_end", async () => {
  const target = sink();
  const service = serviceWithFrames([
    { type: "snapshot", cursor: 10, records: [], hasMore: false, projections: {} },
    { type: "event", event: { type: "user/message", seq: 11, time: 1, data: {} } },
    { type: "assistant-stream", frame: { type: "start", attemptId: "a1", revision: 1, startedAfterSeq: 10, turn: 1, step: 1 } },
  ]);
  await service.subscribe(target, { sessionId: "s1", assistantStream: true });
  await sleep(60);
  assert.equal(target.frames.filter((frame) => frame.t === "event").length, 1);
  assert.equal(target.frames.filter((frame) => frame.t === "assistant").length, 1);
  assert.equal(target.frames.filter((frame) => frame.t === "sub_end").length, 0);
});

test("confirmed deletion retires only affected follows and preserves accepted request evidence across revocation", async (t) => {
  const signals = [], invalidated = [];
  let authorized = true, sent = 0;
  const service = new SessionService({
    async *follow(_, signal) {
      signals.push(signal);
      yield { type: "snapshot", cursor: -1, records: [], hasMore: false, projections: {} };
      await new Promise(() => {});
    },
    async prompt() { sent++; authorized = false; return { accepted: true }; },
  }, { summaryEnricher: { invalidate: (id) => invalidated.push(id) } });
  t.after(() => service.dispose());
  const input = { sessionId: "s1", requestId: "r", mode: "queue", content: [{ type: "text", text: "once" }] };
  const check = () => { if (!authorized) throw Error("revoked"); };
  await assert.rejects(service.prompt(input, check), /revoked/);
  await service.subscribe(sink(), { sessionId: "s1" });
  await service.subscribe({ ...sink(), id: "another" }, { sessionId: "s1" });
  await service.watchInternal("s1");
  const keep = await service.subscribe(sink(), { sessionId: "s2" });
  service.retireDeletedSession("s1");
  assert.deepEqual(signals.map((signal) => signal.aborted), [true, true, true, false]);
  assert.deepEqual(service.activeSubscriptionIds(), [keep.subId]);
  assert.deepEqual(invalidated, ["s1", "s1"]);
  authorized = true;
  assert.deepEqual(await service.prompt(input, check), { accepted: true, duplicate: true });
  await assert.rejects(service.prompt({ ...input, content: [] }, check), { code: "session/request-id-conflict" });
  assert.equal(sent, 1);
});
