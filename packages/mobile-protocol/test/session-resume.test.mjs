import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { BRIDGE_CAPABILITIES, CAP_SESSION_RESUME, isSessionResume, sessionResumeInput } from "../src/index.ts";
import { prepareSessionResume } from "../../../apps/mobile/src/protocol/session-resume.ts";

const event = seq => ({ type: "event", event: { type: "tool/result", seq, time: 3, data: { "测/试": [1.5, "🐋"] } } });
const digest = records => createHash("sha256").update(sessionResumeInput("s1", records)).digest("hex");

test("session resume binds the complete wire records, order and session to a bounded hint", () => {
  assert.ok(BRIDGE_CAPABILITIES.includes(CAP_SESSION_RESUME));
  const records = [event(7), { ...event(8), truncated: true, originalBytes: 900 }];
  const { resume } = prepareSessionResume(BRIDGE_CAPABILITIES, "s1", records).args;
  assert.deepEqual(resume, { count: 2, digest: digest(records) });
  assert.ok(isSessionResume(resume));
  assert.notEqual(resume.digest, digest(records.toReversed()));
  assert.notEqual(resume.digest, digest([event(7), event(8)]));
  assert.notEqual(resume.digest, prepareSessionResume(BRIDGE_CAPABILITIES, "s2", records).args.resume.digest);
  for (const candidate of [null, [], {}, { ...resume, extra: true }, { ...resume, digest: "g".repeat(64) },
    ...[0, -1, 2.5, "2", 2 ** 53].map(count => ({ ...resume, count }))]) assert.equal(isSessionResume(candidate), false);
});

test("the App accepts full legacy replies and rejects unoffered or unverifiable deltas", () => {
  const records = [event(4)];
  const snapshot = { records: [event(5)], cursor: 5, hasMore: true, projections: {} };
  const full = { subId: "new", snapshot };
  const partial = { ...full, resumedDigest: digest([...records, ...snapshot.records]) };
  for (const request of [prepareSessionResume([], "s1", records), prepareSessionResume(BRIDGE_CAPABILITIES, "s1", [])]) {
    assert.deepEqual(request.args, {});
    assert.equal(request.restore(full), snapshot);
    assert.equal(request.restore(partial), undefined);
  }
  const request = prepareSessionResume(BRIDGE_CAPABILITIES, "s1", records);
  assert.equal(request.restore(full), snapshot);
  assert.deepEqual(request.restore(partial), { ...snapshot, records: [event(4), event(5)] });
  assert.equal(request.restore({ ...partial, snapshot: { ...snapshot, records: null } }), undefined);
  assert.equal(request.restore({ ...partial, snapshot: { ...snapshot, records: [] } }), undefined);
  records[0].event.data = "changed while awaiting the reply";
  assert.equal(request.restore(partial), undefined);
});
