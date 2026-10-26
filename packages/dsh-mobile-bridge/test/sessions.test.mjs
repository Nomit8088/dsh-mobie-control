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
    search: async () => ({ items: [], hasMore: false }),
    create: async () => ({ sessionId: "s1" }),
    rename: async () => ({ title: "t", seq: 1 }),
    fork: async () => ({ sessionId: "s2" }),
    prompt: async () => ({ accepted: true }),
    cancel: () => ({ accepted: true }),
    page: async () => ({ records: [], hasMore: false }),
    projections: async () => null,
    resolveAgent: async () => ({ agent: {} }),
  };
  return new SessionService(controller, {});
}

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
