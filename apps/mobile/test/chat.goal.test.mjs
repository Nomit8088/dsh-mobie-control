import test from "node:test";
import assert from "node:assert/strict";
import { createChatReducer } from "../src/chat/index.ts";
import { parseGoalProjection } from "../src/chat/goal.ts";
const goal = (revision = 1, phase = "active") => ({ id: "g1", revision, objective: "完成目标", phase, maxGoalRounds: 8 });
const projection = (revision = 1, seq = 10, phase = "active") => ({ kind: "sequenced", asOfSeq: seq, values: { goal: { goal: goal(revision, phase), roundsStarted: 2, createdAt: 1, updatedAt: 2 } } });
const change = (seq, revision, operation = "pause") => ({ seq, type: "goal/change", time: 1, data: { kind: "goal/change", version: 1, operation, goal: goal(revision, operation === "pause" ? "paused" : "active"), roundsStarted: 2, createdAt: 1, updatedAt: 2 } });
const empty = () => { const r = createChatReducer("s1"); r.applySnapshot({ records: [], cursor: 0, hasMore: false }, "s1"); return r; };
test("nested goal facts expose CAS identity, rounds and budget without inventing activation", () => {
  const parsed = parseGoalProjection(projection().values.goal);
  assert.deepEqual(parsed, { ...goal(), roundsStarted: 2 });
  assert.equal(parsed.activation, undefined);
  assert.deepEqual(parseGoalProjection({ objective: "旧目标", phase: "active" }), { objective: "旧目标", phase: "active" });
  for (const value of [null, {}, { goal: {} }]) assert.equal(parseGoalProjection(value), null);
  for (const snapshot of [{ ...goal(), revision: 0 }, { ...goal(), phase: "future-pausing" }, { objective: "部分目标" }]) {
    const fallback = parseGoalProjection({ goal: snapshot, roundsStarted: 1 });
    assert.equal(fallback.objective, snapshot.objective);
    assert.equal(fallback.readOnly, true);
    assert.equal(fallback.id, undefined);
  }
});
test("goal/change updates immediately and lower-watermark projection cannot restore old phase", () => {
  const r = empty(); r.applyProjections(projection());
  // Normal stream records must be contiguous; initialize cursor at the cut first.
  r.applySnapshot({ records: [], cursor: 10, projections: projection() }, "s1");
  r.applyEvent(change(11, 2));
  assert.equal(r.getState().goal.phase, "paused");
  assert.equal(r.getState().goal.revision, 2);
  assert.equal(r.getState().goalAsOfSeq, 11);
  r.applyProjections(projection(1, 10));
  assert.equal(r.getState().goal.revision, 2);
  r.applyProjections(projection(2, 11, "paused"));
  assert.equal(r.getState().goal.phase, "paused");
});
test("clear tombstone stays clear through old poll and prepended history", () => {
  const r = empty(); r.applySnapshot({ records: [], cursor: 10, projections: projection() }, "s1");
  r.applyEvent({ seq: 11, type: "goal/change", time: 1, data: { kind: "goal/change", version: 1, operation: "clear", cleared: { id: "g1", revision: 2 }, clearedAt: 1 } });
  assert.equal(r.getState().goal, null);
  r.applyProjections(projection(1, 10));
  r.prependHistory({ records: [change(3, 1, "create")], hasMore: false });
  assert.equal(r.getState().goal, null);
});
test("a snapshot folds the latest goal event when it has no goal projection", () => {
  const r = empty(); r.applySnapshot({ records: [change(8, 1, "create"), change(9, 2)], cursor: 9 }, "s1");
  assert.equal(r.getState().goal.revision, 2);
  assert.equal(r.getState().goal.phase, "paused");
});
test("legacy unsequenced projection remains refreshable before durable goal facts", () => {
  const r = empty();
  r.applyProjections({ goal: { objective: "旧一", phase: "active" } });
  r.applyProjections({ goal: { objective: "旧二", phase: "paused" } });
  assert.equal(r.getState().goal.objective, "旧二");
});
