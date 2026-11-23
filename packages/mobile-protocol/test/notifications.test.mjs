import test from "node:test";
import assert from "node:assert/strict";
import { CAP_NOTIFICATION_PENDING, CAP_NOTIFICATION_SUBSCRIBE, parseNotificationSubscribeArgs, parseNotificationEventFrame, parsePendingNotificationFrame, encodeFrame } from "../src/index.ts";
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
  const pushEventId = "pe_" + "a".repeat(64);
  assert.deepEqual(parseNotificationEventFrame({ ...frame, event: { ...event, pushEventId } }).event, { ...event, pushEventId });
  for (const outcome of ["succeeded", "failed", "error", "cancelled", "interrupted", "unknown"]) {
    assert.equal(parseNotificationEventFrame({ ...frame, event: { ...event, outcome, future: true } }).event.outcome, outcome);
  }
  for (const patch of [{ outcome: "complete" }, { turn: -1 }, { seq: NaN }, { at: Infinity }, { reason: "" }, { pushEventId: "old" }, { cursor: { hostBootId: "boot", seq: -1 } }]) {
    assert.throws(() => parseNotificationEventFrame({ ...frame, event: { ...event, ...patch } }), error => error.code === "protocol/bad-frame");
  }
});

test("optional pending lifecycle separates live open from closure with the same push ID", () => {
  assert.equal(CAP_NOTIFICATION_PENDING, "notification/pending");
  const event = { id: "pe_" + "b".repeat(64), kind: "question", state: "opened", sessionId: "session", pendingId: "pending", at: 1234, expiresAt: 1235 };
  const frame = { t: CAP_NOTIFICATION_PENDING, event };
  assert.deepEqual(parsePendingNotificationFrame(JSON.parse(encodeFrame(frame))), frame);
  const closed = { ...frame, event: { ...event, state: "closed", at: 1236 } };
  assert.deepEqual(parsePendingNotificationFrame(closed), closed);
  for (const patch of [{ expiresAt: 1234 }, { kind: "pending/list" }, { state: "restored" }, { id: "legacy" }, { pendingId: "" }]) {
    assert.throws(() => parsePendingNotificationFrame({ ...frame, event: { ...event, ...patch } }), error => error.code === "protocol/bad-frame");
  }
});
