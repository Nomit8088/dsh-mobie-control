import assert from "node:assert/strict";
import test from "node:test";
import {
  BOT_CAP_DISPATCH_RECEIPTS,
  BOT_DSH_CONFIG_METHODS,
  BOT_DSH_DISPATCH_WATCH,
  BOT_DSH_DISPATCH_WATCH_HEADER,
  BOT_DSH_DISPATCH_WATCH_METHODS,
  isBotDispatchTaskChanged,
  isBotDshDispatchWatchMethod,
  parseDshConfigInspectReply,
  parseDshDispatchChangedEvent,
  parseDshDispatchUnwatchArgs,
  parseDshDispatchUnwatchReply,
  parseDshDispatchWatchArgs,
  parseDshDispatchWatchReply,
} from "@dsh-mobile/protocol";

const SEND_REQ = `bot_${"a".repeat(32)}`;

test("CET-066: dispatch watch constants stay isolated from Gateway lease methods", () => {
  assert.equal(BOT_CAP_DISPATCH_RECEIPTS, "bot/v1/dispatch-receipts");
  assert.equal(BOT_DSH_DISPATCH_WATCH, "dispatch/watch-v1");
  assert.equal(BOT_DSH_DISPATCH_WATCH_HEADER, "x-cetus-dispatch-watch");
  assert.deepEqual([...BOT_DSH_DISPATCH_WATCH_METHODS], ["dispatch/watch", "dispatch/unwatch"]);
  assert.equal(isBotDshDispatchWatchMethod("dispatch/watch"), true);
  assert.equal(isBotDshDispatchWatchMethod("dispatch/unwatch"), true);
  assert.equal(isBotDshDispatchWatchMethod("dispatch/inspect"), false);
  // Existing Gateway-signed lease method list must remain unchanged for full backward compatibility.
  assert.deepEqual([...BOT_DSH_CONFIG_METHODS], [
    "dispatch/catalog",
    "dispatch/open",
    "dispatch/send",
    "dispatch/inspect",
  ]);
  // `bot/private/changed(kind:"task")` strict shape must remain unchanged.
  assert.equal(isBotDispatchTaskChanged({
    schemaVersion: 1, t: "bot/private/changed", threadId: "topic_1", kind: "task", id: "att_1", revision: 2,
  }), true);
  assert.equal(isBotDispatchTaskChanged({
    schemaVersion: 1, t: "bot/private/changed", threadId: "topic_1", kind: "task", id: "att_1", revision: 2, extra: true,
  }), false);
});

test("CET-066: strict parsers for dispatch watch RPCs and zero-content event frame", () => {
  const watchArgs = {
    schemaVersion: 1,
    dispatchId: "dsp_1",
    attemptId: "att_1",
    sendRequestId: SEND_REQ,
    sessionId: "sess_1",
  };
  assert.deepEqual(parseDshDispatchWatchArgs(watchArgs), watchArgs);
  assert.equal(parseDshDispatchWatchArgs({ ...watchArgs, extra: "leak" }), null);
  assert.equal(parseDshDispatchWatchArgs({ ...watchArgs, sendRequestId: "bad" }), null);

  const watchReply = { watching: true, dispatchId: "dsp_1", attemptId: "att_1", sessionId: "sess_1" };
  assert.deepEqual(parseDshDispatchWatchReply(watchReply), watchReply);
  assert.equal(parseDshDispatchWatchReply({ ...watchReply, watching: false }), null);

  const unwatchArgs = { schemaVersion: 1, dispatchId: "dsp_1", attemptId: "att_1" };
  assert.deepEqual(parseDshDispatchUnwatchArgs(unwatchArgs), unwatchArgs);
  assert.equal(parseDshDispatchUnwatchArgs({ ...unwatchArgs, sessionId: "extra" }), null);
  assert.deepEqual(parseDshDispatchUnwatchReply({ unwatched: true }), { unwatched: true });
  assert.equal(parseDshDispatchUnwatchReply({ unwatched: false }), null);

  for (const eventKind of ["step_start", "assistant_message", "turn_end", "needs_user", "pending_resolved"]) {
    const ev = {
      t: "event",
      event: "dispatch/changed",
      schemaVersion: 1,
      dispatchId: "dsp_1",
      attemptId: "att_1",
      sessionId: "sess_1",
      eventKind,
      seq: 0,
      at: 1_700_000_000_000,
    };
    assert.deepEqual(parseDshDispatchChangedEvent(ev), ev);
  }
  assert.equal(parseDshDispatchChangedEvent({
    t: "event",
    event: "dispatch/changed",
    schemaVersion: 1,
    dispatchId: "dsp_1",
    attemptId: "att_1",
    sessionId: "sess_1",
    eventKind: "unknown_kind",
    seq: 1,
    at: 1_700_000_000_000,
  }), null);
  assert.equal(parseDshDispatchChangedEvent({
    t: "event",
    event: "dispatch/changed",
    schemaVersion: 1,
    dispatchId: "dsp_1",
    attemptId: "att_1",
    sessionId: "sess_1",
    eventKind: "assistant_message",
    seq: 2,
    at: 1_700_000_000_000,
    text: "must-never-carry-content",
  }), null);
});

test("CET-066: DshConfigInspectReply supports optional pendingInteraction without breaking legacy replies", () => {
  const legacy = {
    delivery: "accepted",
    revision: 2,
    verification: "pending",
    observedAt: 1_000_000,
  };
  assert.deepEqual(parseDshConfigInspectReply(legacy), legacy);
  assert.deepEqual(parseDshConfigInspectReply({ ...legacy, pendingInteraction: true }), { ...legacy, pendingInteraction: true });
  assert.deepEqual(parseDshConfigInspectReply({ ...legacy, pendingInteraction: false }), { ...legacy, pendingInteraction: false });
  assert.equal(parseDshConfigInspectReply({ ...legacy, pendingInteraction: "yes" }), null);
});
