/** Fixed-window display coalescing, including cancelled callbacks already queued by a runtime. */
import test from "node:test";
import assert from "node:assert/strict";
import { createStreamPublisher, isCoalescibleChatChunk, STREAM_PUBLISH_INTERVAL_MS } from "../src/store/stream-publisher.ts";

function fixture() {
  const jobs = [], published = [];
  const publisher = createStreamPublisher((value) => published.push(value), {
    schedule(run, delay) { const job = { run, delay, cancelled: false }; jobs.push(job); return job; },
    cancel(job) { job.cancelled = true; },
  });
  return { jobs, published, publisher };
}

test("a burst shares one fixed 32ms window and publishes only its latest complete value", () => {
  const { jobs, published, publisher } = fixture();
  publisher.push("a", true);
  publisher.push("ab", true);
  publisher.push("abc", true);
  assert.equal(jobs.length, 1, "later chunks do not postpone the first deadline");
  assert.equal(jobs[0].delay, STREAM_PUBLISH_INTERVAL_MS);
  assert.equal(STREAM_PUBLISH_INTERVAL_MS, 32);
  assert.deepEqual(published, []);
  jobs[0].run();
  assert.deepEqual(published, ["abc"]);
  publisher.push("abcd", true);
  assert.equal(jobs.length, 2, "later chunks start the next window");
  jobs[1].run();
  assert.deepEqual(published, ["abc", "abcd"]);
});

test("an immediate snapshot supersedes pending text and rejects its cancelled callback", () => {
  const { jobs, published, publisher } = fixture();
  publisher.push("old text", true);
  publisher.push("durable snapshot");
  assert.deepEqual(published, ["durable snapshot"]);
  assert.equal(jobs[0].cancelled, true);
  publisher.push("new attempt", true);
  jobs[0].run(); // a callback already in the runtime queue ignores clearTimeout
  assert.deepEqual(published, ["durable snapshot"]);
  jobs[1].run();
  assert.deepEqual(published, ["durable snapshot", "new attempt"]);
});

test("flush settles the pending value once and invalidates the old callback", () => {
  const { jobs, published, publisher } = fixture();
  publisher.push("latest", true);
  publisher.flush();
  publisher.flush();
  jobs[0].run();
  assert.deepEqual(published, ["latest"]);
});

test("clear drops an old scope while allowing a new scope to schedule", () => {
  const { jobs, published, publisher } = fixture();
  publisher.push("old host", true);
  publisher.clear();
  publisher.push("new host", true);
  jobs[0].run();
  assert.deepEqual(published, []);
  jobs[1].run();
  assert.deepEqual(published, ["new host"]);
});

test("dispose rejects queued callbacks and all future immediate/deferred values", () => {
  const { jobs, published, publisher } = fixture();
  publisher.push("old session", true);
  publisher.dispose();
  publisher.push("late immediate");
  publisher.push("late chunk", true);
  publisher.flush();
  jobs[0].run();
  assert.deepEqual(published, []);
  assert.equal(jobs.length, 1);
});

function chat() {
  return {
    sessionId: "main", metrics: null, items: [], lastSeq: 0, cursor: 0, hasMore: false,
    loadingHistory: false, resyncRequired: 0, truncatedEvents: 0, unknownEvents: 0,
    streaming: { attemptId: "a1", startedAfterSeq: 0, turn: 1, step: 1, revision: 1, nextIndex: 0, text: "" },
  };
}
function nextChunk(before) {
  return { ...before, streaming: { ...before.streaming, revision: before.streaming.revision + 1, nextIndex: before.streaming.nextIndex + 1, text: "next", reasoningText: "why" } };
}

test("only a continuous chunk with unchanged durable/semantic state is coalescible", () => {
  const before = chat(), next = nextChunk(before);
  assert.equal(isCoalescibleChatChunk(before, next), true);
  const critical = [
    { ...next, streaming: undefined },
    { ...next, resyncRequired: 1 },
    { ...next, lastError: "bad index" },
    { ...next, lastSeq: 1 },
    { ...next, items: [...next.items] },
    { ...next, queue: { status: "unknown" } },
    { ...next, metrics: { turns: 1 } },
    { ...next, futureProjection: "new semantic field" },
    { ...next, streaming: { ...next.streaming, attemptId: "a2" } },
    { ...next, streaming: { ...next.streaming, revision: 4 } },
    { ...next, streaming: { ...next.streaming, nextIndex: 3 } },
    { ...next, streaming: { ...next.streaming, pendingSettlement: { seq: 1, eventType: "assistant/message" } } },
    { ...next, streaming: { ...next.streaming, retainedUntilStepEnd: true } },
    { ...next, streaming: { ...next.streaming, futureMeaning: true } },
  ];
  for (const state of critical) assert.equal(isCoalescibleChatChunk(before, state), false);
  assert.equal(isCoalescibleChatChunk({ ...before, streaming: undefined }, next), false, "start publishes immediately");
  assert.equal(isCoalescibleChatChunk({ ...before, resyncRequired: 1 }, { ...next, resyncRequired: 1 }), false);
});
