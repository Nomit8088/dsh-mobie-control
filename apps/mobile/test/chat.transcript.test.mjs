import assert from "node:assert/strict";
import test from "node:test";

import { buildChatRows, createChatReducer } from "../src/chat/reducer.ts";
import { historyCursor, transcriptRows } from "../src/chat/transcript.ts";

const message = (key, kind, time) => ({ kind: "item", key, item: { kind, time, text: key } });
const at = (date, hours, minutes) => new Date(2026, 10, date, hours, minutes).getTime();
const label = (day) => `2026年11月${day}日`;
const dateRow = (key, day) => ({ kind: "date", key: `date:${key}`, label: label(day) });

test("local day dividers follow message chronology across older history pages", () => {
  const newest = message("latest", "assistant", at(21, 0, 2));
  const prompt = message("prompt", "user", at(21, 0, 0));
  const earlierToday = message("earlier-today", "assistant", at(21, 0, 0));
  const yesterday = message("yesterday", "user", at(20, 23, 59));
  const activity = { kind: "tool-group", key: "tools", items: [] };
  assert.deepEqual(transcriptRows([newest, activity, prompt]), [newest, activity, prompt, dateRow("prompt", 21)]);
  assert.deepEqual(transcriptRows([newest, activity, prompt, earlierToday, yesterday]),
    [newest, activity, prompt, earlierToday, dateRow("earlier-today", 21), yesterday, dateRow("yesterday", 20)]);
});

test("a missing timestamp preserves the message without inserting a day", () => {
  const invalid = message("unknown-time", "assistant", 0);
  const previous = message("dated", "user", at(20, 18, 31));
  assert.deepEqual(transcriptRows([invalid, previous]), [invalid, previous, dateRow("dated", 20)]);
});

const event = (seq, type, data = {}, surfaceOp) => ({ seq, type, time: at(21, 0, seq), data, surfaceOp });
import { fullAnswers } from '../src/chat/answer-copy.ts';
const assistant = (seq, turn, value = `Reply ${seq}`) => event(seq, "assistant/message", {
  turn, message: { role: "assistant", content: [{ type: "text", text: value }] },
}, "append");
const end = (seq, turn) => event(seq, "turn/end", { turn, reason: { kind: "completed" } });
const page = (events, hasMore = false) => ({ records: events.map(event => ({ type: "event", event })), hasMore });
const snapshot = (reducer, events) => reducer.applySnapshot({ ...page(events, true), cursor: events.at(-1).seq, projections: {} }, "session");
const points = (reducer) => {
  const state = reducer.getState();
  return transcriptRows(buildChatRows(state, []), state.turnForkPoints).flatMap(row =>
    row.kind === "item" && row.forkPoint ? [[row.item.seq, row.forkPoint]] : []);
};

test("a history-only window distinguishes an empty session from event zero or a clipped page", () => {
  assert.equal(historyCursor(page([])), -1);
  assert.equal(historyCursor(page([event(0, "turn/start")])), 0);
  assert.equal(historyCursor(page([], true)), 0);
  assert.equal(historyCursor(page([end(4, 1)], true)), 4);
});

test("only the closing assistant reply gets a fork point after the durable inclusive turn end", () => {
  const reducer = createChatReducer("session");
  snapshot(reducer, [event(1, "turn/start", { turn: 1 }), assistant(2, 1), event(3, "tool/call"),
    event(4, "tool/result"), assistant(5, 1), event(6, "step/end", { turn: 1, step: 2 })]);
  assert.deepEqual(points(reducer), []);
  reducer.applyEvent(end(7, 1));
  reducer.applyEvent(event(8, "turn/start", { turn: 2 }));
  reducer.applyEvent(assistant(9, 2));
  assert.deepEqual(points(reducer), [[5, { atSeq: 7, turn: 1, time: at(21, 0, 7) }]]);
  reducer.applyEvent(end(10, 2));
  assert.deepEqual(points(reducer), [
    [9, { atSeq: 10, turn: 2, time: at(21, 0, 10) }],
    [5, { atSeq: 7, turn: 1, time: at(21, 0, 7) }],
  ]);
});

test('real reducer and transcript keep multi-step copied answers separate without user or fork rows', () => {
  const reducer = createChatReducer('session');
  snapshot(reducer, [assistant(1, 1, '前一轮'), assistant(2, 2, '第一段'), event(3, 'tool/call'),
    event(4, 'tool/result'), assistant(5, 2, '第二段')]);
  const rows = transcriptRows(buildChatRows(reducer.getState(), []));
  assert.deepEqual([...fullAnswers(rows).values()], ['第一段\n\n第二段', '前一轮']);
});

test("older coordinate-less history needs both durable boundaries and a contiguous page seam", () => {
  const reducer = createChatReducer("session");
  snapshot(reducer, [assistant(4), end(5)]);
  assert.deepEqual(points(reducer), []);
  reducer.prependHistory(page([event(2, "turn/start"), event(3, "step/start")]));
  assert.deepEqual(points(reducer), [[4, { atSeq: 5, time: at(21, 0, 5) }]]);

  snapshot(reducer, [assistant(4), end(5)]);
  reducer.prependHistory(page([event(2, "turn/start")]));
  assert.deepEqual(points(reducer), []);
});

test("partial history can prove a reply by matching turn coordinates and excludes ambiguous ends", () => {
  const reducer = createChatReducer("session");
  snapshot(reducer, [assistant(4, 1), end(5, 1)]);
  assert.deepEqual(points(reducer), [[4, { atSeq: 5, turn: 1, time: at(21, 0, 5) }]]);
  snapshot(reducer, [assistant(4, 1), end(5, 2)]);
  assert.deepEqual(points(reducer), []);
  snapshot(reducer, [assistant(4, 1), end(6, 1)]);
  assert.deepEqual(points(reducer), []);
  snapshot(reducer, [assistant(4, 1), event(5, "tool/call"), end(6, 1)]);
  assert.deepEqual(points(reducer), []);
  snapshot(reducer, [assistant(4, 1), event(5, "session/end-seed"),
    event(6, "turn/end", { turn: 1, reason: { kind: "forked" } })]);
  assert.deepEqual(points(reducer), []);
});

test("the latest native changes event is placed after its own turn and before newer replies", () => {
  const reducer = createChatReducer("session");
  snapshot(reducer, [assistant(2, 1), event(3, "workspace/changes", { turn: 1 }), end(4, 1),
    event(5, "turn/start", { turn: 2 }), assistant(6, 2)]);
  reducer.applyEvent(event(7, "workspace/changes", { turn: 1 }));
  const state = reducer.getState();
  const rows = transcriptRows(buildChatRows(state, []), state.turnForkPoints, state.turnDiffMarkers);
  assert.deepEqual(rows.flatMap((row) => row.kind === "turnDiff" ? [row.eventSeq] :
    row.kind === "item" && row.item.kind === "assistant" ? [row.item.seq] : []), [6, 7, 2]);
  assert.equal(state.unknownEvents, 0);
});

test("history paging updates a marker position while retaining its latest comparison", () => {
  const reducer = createChatReducer("session");
  snapshot(reducer, [assistant(7, 2), event(8, "workspace/changes", { turn: 1 })]);
  reducer.prependHistory(page([assistant(3, 1), event(4, "workspace/changes", { turn: 1 }), end(5, 1)]));
  assert.deepEqual([...reducer.getState().turnDiffMarkers.values()], [{ eventSeq: 8, endSeq: 5 }]);
  snapshot(reducer, [assistant(1, 1)]);
  assert.equal(reducer.getState().turnDiffMarkers, undefined);
});
