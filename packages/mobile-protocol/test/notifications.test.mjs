import test from "node:test";
import assert from "node:assert/strict";
import { CAP_NOTIFICATION_SUBSCRIBE, parseNotificationSubscribeArgs, parseNotificationEventFrame, encodeFrame } from "../src/index.ts";
const event = { id: "boot:1", cursor: { hostBootId: "boot", seq: 1 }, kind: "session/turn-ended", sessionId: "main", turn: 2, seq: 30, at: 1234, outcome: "succeeded", reason: "completed", workspaceId: "w1" };
test("optional subscription has a validated host-boot-scoped nonnegative safe cursor", () => {
  assert.equal(CAP_NOTIFICATION_SUBSCRIBE, "notification/subscribe");
  assert.deepEqual(parseNotificationSubscribeArgs({}), {});
  assert.deepEqual(parseNotificationSubscribeArgs({ cursor: event.cursor }), { cursor: event.cursor });
  for (const cursor of [null, {}, { hostBootId: "", seq: 0 }, { hostBootId: "boot", seq: -1 }, { hostBootId: "boot", seq: 0.5 }, { hostBootId: "boot", seq: Number.MAX_SAFE_INTEGER + 1 }]) {
    assert.throws(() => parseNotificationSubscribeArgs({ cursor }), error => error.code === "protocol/args-invalid");
  }
});
test("notification event roundtrips while retaining terminal distinctions and ignoring future fields", () => {
  const frame = { t: "notification/event", event };
  assert.deepEqual(parseNotificationEventFrame(JSON.parse(encodeFrame(frame))), frame);
  for (const outcome of ["succeeded", "failed", "error", "cancelled", "interrupted", "unknown"]) {
    assert.equal(parseNotificationEventFrame({ ...frame, event: { ...event, outcome, future: true } }).event.outcome, outcome);
  }
  for (const patch of [{ outcome: "complete" }, { turn: -1 }, { seq: NaN }, { at: Infinity }, { reason: "" }, { cursor: { hostBootId: "boot", seq: -1 } }]) {
    assert.throws(() => parseNotificationEventFrame({ ...frame, event: { ...event, ...patch } }), error => error.code === "protocol/bad-frame");
  }
});
