import test from "node:test";
import assert from "node:assert/strict";
import { createChatReducer, createEmptyChatState } from "../src/chat/reducer.ts";
import {
  normalizeSessionMetrics,
  sessionProjectionAsOfSeq,
  unwrapSessionProjections,
} from "../src/ui/codex/session-metrics.ts";

const stats = (turns = 12, steps = 37) => ({
  turns, steps, llmMs: 90000, toolMs: 5000, ttftMs: 60000,
  ttftSteps: 20, decodeMs: 2000, decodeTokens: 150,
});
const values = () => ({
  sessionStats: stats(),
  tokenUsage: { uncachedInputTokens: 100, cacheReadTokens: 600, cacheWriteTokens: 300, outputTokens: 200 },
  contextPressure: { pressureTokens: 23000, projectedTokens: 19000, contextWindow: 128000 },
  contextBreakdown: { systemTokens: 1000, toolsTokens: 2000, messageTokens: 5000 },
  todos: [{ content: "verify", status: "in_progress" }],
  goal: { objective: "ship", phase: "active" },
});
const event = (seq, type = "step/end", turn = 1, step = 1) => ({ type, seq, time: seq * 100, data: { turn, step } });
const record = (seq, type = "step/end") => ({ type: "event", event: event(seq, type) });
const snapshot = (projections = {}, records = [record(99)], cursor = 99) => ({
  cursor, records, hasMore: true, projections,
});

test("normalizes whole-session stats with DSH decode and input-cache semantics", () => {
  assert.deepEqual(normalizeSessionMetrics(values()), {
    turns: 12, steps: 37, tokensPerSecond: 75,
    inputTokens: 1000, outputTokens: 200, cachedTokens: 600, cacheHitPercent: 60,
    contextTokens: 19000, contextLimit: 128000,
  });
});

test("normalizes authoritative projections and leaves migration hints out of statistics", () => {
  const projectionValues = values();
  for (const wrapper of [
    projectionValues,
    { asOfSeq: 125, values: projectionValues },
    { kind: "sequenced", asOfSeq: 125, values: projectionValues },
  ]) {
    assert.equal(unwrapSessionProjections(wrapper), projectionValues);
    assert.equal(normalizeSessionMetrics(wrapper).turns, 12);
  }
  const migration = { kind: "migration-required", values: projectionValues };
  assert.equal(unwrapSessionProjections(migration), projectionValues);
  assert.equal(normalizeSessionMetrics(migration), null);
  assert.equal(sessionProjectionAsOfSeq({ asOfSeq: 125, values: projectionValues }), 125);
  assert.equal(sessionProjectionAsOfSeq({ asOfSeq: -1, values: {} }), -1);
  assert.equal(sessionProjectionAsOfSeq({ kind: "sequenced", asOfSeq: 125, values: projectionValues }), 125);
  assert.equal(sessionProjectionAsOfSeq({ kind: "migration-required", asOfSeq: 125, values: projectionValues }), undefined);
});

test("unknown or malformed projection envelopes do not invent metrics", () => {
  for (const value of [undefined, null, [], "invalid", {}, { values: null }, { values: [] },
    { kind: "future", values: values() }, { kind: "cached", asOfSeq: 1000, values: values() }]) {
    assert.equal(normalizeSessionMetrics(value), null);
  }
  assert.equal(sessionProjectionAsOfSeq({ asOfSeq: NaN, values: {} }), undefined);
  assert.equal(sessionProjectionAsOfSeq({ asOfSeq: -2, values: {} }), undefined);
});

test("partial projections leave unknown figures undefined instead of treating them as zero", () => {
  const actual = normalizeSessionMetrics({
    sessionStats: { turns: 2 }, tokenUsage: { cacheReadTokens: 10, outputTokens: 4 },
    contextPressure: { contextWindow: 64000 },
  });
  assert.deepEqual(actual, { turns: 2, cachedTokens: 10, outputTokens: 4, contextLimit: 64000 });
  assert.equal(actual.steps, undefined);
  assert.equal(actual.inputTokens, undefined);
  assert.equal(actual.cacheHitPercent, undefined);
  assert.equal(actual.tokensPerSecond, undefined);
  assert.equal(actual.cost, undefined);
});

test("zero token and timing denominators preserve true zeros but omit ratios", () => {
  assert.deepEqual(normalizeSessionMetrics({
    sessionStats: { ...stats(0, 0), decodeMs: 0, decodeTokens: 0 },
    tokenUsage: { uncachedInputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
    contextPressure: { projectedTokens: 0, contextWindow: 0 },
  }), { turns: 0, steps: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, contextTokens: 0 });
  assert.equal(normalizeSessionMetrics({ sessionStats: { decodeMs: 100, decodeTokens: 0 } }).tokensPerSecond, 0);
  assert.equal(normalizeSessionMetrics({ tokenUsage: { uncachedInputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } }).cacheHitPercent, 0);
});

test("rejects invalid numbers and does not derive billing cost or context from breakdown", () => {
  assert.equal(normalizeSessionMetrics({
    sessionStats: { turns: -1, steps: 2.5, decodeMs: NaN, decodeTokens: Infinity },
    tokenUsage: { uncachedInputTokens: "100", cacheReadTokens: -2, cacheWriteTokens: Infinity },
    contextPressure: { projectedTokens: NaN, pressureTokens: -1, contextWindow: -1 },
    contextBreakdown: { systemTokens: 100, toolsTokens: 200, messageTokens: 300 },
    cost: 10,
  }), null);
});

test("context occupancy prefers projected value, falls back to pressure, never clamps to capacity", () => {
  assert.deepEqual(normalizeSessionMetrics({ contextPressure: { projectedTokens: 0, pressureTokens: 20, contextWindow: 10 } }), {
    contextTokens: 0, contextLimit: 10,
  });
  assert.deepEqual(normalizeSessionMetrics({ contextPressure: { projectedTokens: "unknown", pressureTokens: 20, contextWindow: 10 } }), {
    contextTokens: 20, contextLimit: 10,
  });
});

test("snapshot unwrapping preserves progress and raw timing/context projections", () => {
  const reducer = createChatReducer("s1");
  assert.equal(createEmptyChatState("s1").metrics, null);
  const projectionValues = values();
  reducer.applySnapshot(snapshot({ asOfSeq: 99, values: projectionValues }), "s1");
  const state = reducer.getState();
  assert.equal(state.metrics.steps, 37);
  assert.deepEqual(state.todos, projectionValues.todos);
  assert.deepEqual(state.goal, projectionValues.goal);
  assert.deepEqual(state.projections.contextBreakdown, projectionValues.contextBreakdown);
  assert.equal(state.projections.sessionStats.ttftMs, 60000);
  assert.equal(state.projectionAsOfSeq, 99);
});

test("partial chat windows and history pages cannot alter authoritative cumulative totals", () => {
  const reducer = createChatReducer("s1");
  reducer.applySnapshot(snapshot({ asOfSeq: 99, values: values() }), "s1");
  const metrics = reducer.getState().metrics;
  reducer.prependHistory({ records: [record(20), record(21), record(99)], hasMore: true });
  assert.deepEqual(reducer.getState().metrics, metrics);
  reducer.prependHistory({ records: [record(20), record(21)], hasMore: false });
  assert.deepEqual(reducer.getState().metrics, metrics);
  const live = event(100);
  reducer.applyEvent(live);
  reducer.applyEvent(live);
  assert.deepEqual(reducer.getState().metrics, metrics);
});

test("stream turn coordinates never replace session-wide counts", () => {
  const reducer = createChatReducer("s1");
  reducer.applySnapshot({ ...snapshot({ values: values(), asOfSeq: 99 }), assistantStream: {
    revision: 1, activeAttempt: { attemptId: "a", turn: 900, step: 999, startedAfterSeq: 99, nextIndex: 0, stream: [] },
  } }, "s1");
  assert.equal(reducer.getState().streaming.turn, 900);
  assert.equal(reducer.getState().metrics.turns, 12);
  assert.equal(reducer.getState().metrics.steps, 37);
});

test("applyProjections updates figures and progress without modifying chat window/cursor", () => {
  const reducer = createChatReducer("s1");
  reducer.applySnapshot(snapshot({ values: values(), asOfSeq: 99 }), "s1");
  const before = reducer.getState();
  let notified = 0;
  reducer.subscribe(() => notified++);
  reducer.applyProjections({ kind: "sequenced", asOfSeq: 100, values: {
    ...values(), sessionStats: stats(13, 40), todos: [{ content: "done", status: "completed" }], goal: { phase: "complete" },
  } });
  const state = reducer.getState();
  assert.equal(state.metrics.turns, 13);
  assert.equal(state.metrics.steps, 40);
  assert.equal(state.items, before.items);
  assert.equal(state.cursor, before.cursor);
  assert.equal(state.lastSeq, before.lastSeq);
  assert.deepEqual(state.todos, [{ content: "done", status: "completed" }]);
  assert.deepEqual(state.goal, { phase: "complete" });
  assert.equal(notified, 1);
});

test("sequenced polls reject older projection blocks without comparing against chat cursor", () => {
  const reducer = createChatReducer("s1");
  reducer.applySnapshot(snapshot({ values: values(), asOfSeq: 90 }), "s1");
  reducer.applyProjections({ kind: "sequenced", asOfSeq: 95, values: { sessionStats: stats(13, 40) } });
  assert.equal(reducer.getState().metrics.turns, 13);
  const state = reducer.getState();
  reducer.applyProjections({ kind: "sequenced", asOfSeq: 94, values: { sessionStats: stats(1, 1) } });
  assert.equal(reducer.getState(), state);
  reducer.applyProjections({ kind: "cached", asOfSeq: 1000, values: { sessionStats: stats(1, 1) } });
  assert.equal(reducer.getState(), state);
});

test("missing authoritative values clear prior figures and migration has no sequenced watermark", () => {
  const reducer = createChatReducer("s1");
  reducer.applySnapshot(snapshot({ values: values(), asOfSeq: 99 }), "s1");
  reducer.applyProjections({ kind: "migration-required", values: { ...values(), todos: [] } });
  assert.equal(reducer.getState().metrics, null);
  assert.equal(reducer.getState().projectionAsOfSeq, undefined);
  assert.deepEqual(reducer.getState().todos, []);
  reducer.applyProjections({ sessionStats: stats(1, 2) });
  assert.equal(reducer.getState().metrics.steps, 2);
});

test("resnapshot and session switches replace totals, including unknown values", () => {
  const reducer = createChatReducer("s1");
  reducer.applySnapshot(snapshot({ values: values(), asOfSeq: 99 }), "s1");
  reducer.applySnapshot(snapshot({ sessionStats: stats(2, 3) }, [], 2), "s1");
  assert.equal(reducer.getState().metrics.steps, 3);
  assert.equal(reducer.getState().metrics.cacheHitPercent, undefined);
  reducer.applySnapshot(snapshot({}, [], 0), "s2");
  assert.equal(reducer.getState().sessionId, "s2");
  assert.equal(reducer.getState().metrics, null);
  assert.equal(reducer.getState().projectionAsOfSeq, undefined);
  reducer.applyProjections({ kind: "sequenced", asOfSeq: 1, values: { sessionStats: stats(1, 1) } });
  assert.equal(reducer.getState().metrics.steps, 1);
});
