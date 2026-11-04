import test from "node:test";
import assert from "node:assert/strict";
import { ChatRowsCache, buildChatRows, createChatReducer, createEmptyChatState } from "../src/chat/index.ts";
import {
  assistantChunk,
  assistantEnd,
  assistantMessage,
  assistantStart,
  compactionCheckpointMessage,
  page,
  snapshot,
  stepEnd,
  toolCall,
  toolResult,
  userMessage,
} from "../../../tools/reducer-fixtures/build.mjs";

const scope = "host:binding:session:generation";
const tool = (id, seq) => ({ kind: "tool", id, seq, callId: id, toolName: "bash", status: "running" });
const reply = (id, seq) => ({ kind: "assistant", id, seq, time: 0, text: id });
const stateWith = (items, extra = {}) => ({ ...createEmptyChatState("s"), items, ...extra });
const durableRows = (rows) => rows.filter((row) => row.kind === "item" || row.kind === "tool-group");

function project(cache, state, pending = [], owner = scope) {
  const rows = cache.getRows(state, pending, owner);
  assert.deepEqual(rows, buildChatRows(state, pending));
  return rows;
}

test("1000 history items and a tool group retain row objects without history traversal during 20 chunks", () => {
  const reducer = createChatReducer("s");
  reducer.applySnapshot(snapshot({ cursor: 1002, records: [
    ...Array.from({ length: 1000 }, (_, index) => userMessage(index + 1, 0, `history ${index}`)),
    toolCall(1001, 0), toolCall(1002, 0),
  ] }), "s");
  reducer.applyAssistant(assistantStart({ startedAfterSeq: 1002 }));
  let forbidHistoryRead = false;
  const historyItems = reducer.getState().items;
  const items = new Proxy(historyItems, {
    get(target, property, receiver) {
      if (forbidHistoryRead) assert.fail(`stream-only update visited history: ${String(property)}`);
      return Reflect.get(target, property, receiver);
    },
  });
  const cache = new ChatRowsCache();
  const pending = [{ pendingId: "approval", status: "pending" }];
  let rows = project(cache, { ...reducer.getState(), items }, pending);
  const history = durableRows(rows);
  const groupItems = history[0].items;
  const pendingRow = rows.find((row) => row.kind === "pending");
  assert.equal(history.length, 1001);
  for (let index = 0; index < 20; index += 1) {
    reducer.applyAssistant(assistantChunk({ revision: index + 2, index, text: "." }));
    assert.equal(reducer.getState().items, historyItems, "streaming must preserve the cache invalidation token");
    const state = { ...reducer.getState(), items };
    forbidHistoryRead = true;
    const next = cache.getRows(state, pending, scope);
    forbidHistoryRead = false;
    assert.deepEqual(next, buildChatRows(state, pending));
    assert.notEqual(next, rows);
    assert.equal(next[0].text, ".".repeat(index + 1));
    assert.equal(next[1], pendingRow);
    durableRows(next).forEach((row, position) => assert.equal(row, history[position]));
    assert.equal(durableRows(next)[0].items, groupItems);
    rows = next;
  }
});

test("metadata updates reuse the complete list; pending replacement, removal and order remain current", () => {
  const cache = new ChatRowsCache();
  const state = stateWith([reply("reply", 1)], { streaming: { text: "answer", reasoningText: "thinking" } });
  const approval = { pendingId: "approval", kind: "approval", status: "pending" };
  const question = { pendingId: "question", kind: "question", status: "pending" };
  const rows = project(cache, state, [approval, question]);
  assert.equal(project(cache, { ...state, loadingHistory: true, cursor: 99, metrics: { turns: 3 } }, [approval, question]), rows);
  const submitting = { ...approval, status: "submitting" };
  const changed = project(cache, state, [question, submitting]);
  assert.equal(changed[0], rows[0]);
  assert.equal(changed[1], rows[2]);
  assert.notEqual(changed[2], rows[1]);
  assert.equal(changed[2].card, submitting);
  assert.equal(changed[3], rows[3]);
  const removed = project(cache, state, []);
  assert.deepEqual(removed.map((row) => row.kind), ["streaming", "item"]);
  const reasoningChanged = project(cache, { ...state, streaming: { ...state.streaming, reasoningText: "revised" } });
  assert.notEqual(reasoningChanged[0], removed[0]);
  assert.equal(reasoningChanged[1], removed[1]);
});

test("same-length historical edits refresh tool groups while unaffected rows and group arrays survive", () => {
  const reducer = createChatReducer("s");
  reducer.applySnapshot(snapshot({ cursor: 6, records: [
    toolCall(1, 0, { callId: "a" }), toolCall(2, 0, { callId: "b" }), assistantMessage(3, 0, "separator"),
    toolCall(4, 0, { callId: "c" }), toolCall(5, 0, { callId: "d" }), assistantMessage(6, 0, "tail"),
  ] }), "s");
  const cache = new ChatRowsCache();
  const before = project(cache, reducer.getState());
  const count = reducer.getState().items.length;
  reducer.applyEvent(toolResult(7, 0, { callId: "a", text: "failed", isError: true }));
  const after = project(cache, reducer.getState());
  assert.equal(reducer.getState().items.length, count);
  assert.equal(after[0], before[0]);
  assert.equal(after[1], before[1]);
  assert.equal(after[1].items, before[1].items);
  assert.equal(after[2], before[2]);
  assert.equal(after[3].key, before[3].key);
  assert.notEqual(after[3], before[3]);
  assert.equal(after[3].items[0].status, "error");
  assert.equal(before[3].items[0].status, "running", "old row snapshots must remain unchanged");
});

test("tool group growth, splitting, single tools and middle removals reproject all structural changes", () => {
  const cache = new ChatRowsCache();
  const a = tool("a", 1), b = tool("b", 2), c = tool("c", 3), end = reply("end", 5);
  const initial = project(cache, stateWith([a, b, end]));
  const grown = project(cache, stateWith([a, b, c, end]));
  assert.equal(grown[0], initial[0]);
  assert.equal(grown[1].key, initial[1].key);
  assert.notEqual(grown[1], initial[1]);
  assert.deepEqual(grown[1].items, [a, b, c]);
  const separator = reply("separator", 2.5);
  const split = project(cache, stateWith([a, b, separator, c, end]));
  assert.deepEqual(split.map((row) => row.kind), ["item", "item", "item", "tool-group"]);
  assert.equal(split[0], grown[0]);
  const removed = project(cache, stateWith([a, separator, c, end]));
  assert.ok(removed.every((row) => row.kind === "item"));
  assert.equal(removed[1], split[1]);
  assert.equal(removed[2], split[2]);
  const replaced = project(cache, stateWith([a, { ...separator, text: "edited" }, c, end]));
  assert.equal(replaced[2].key, removed[2].key);
  assert.notEqual(replaced[2], removed[2]);
  assert.equal(replaced[0], removed[0]);
});

test("history prepend, compaction replace and same-id reconnect snapshot never retain stale rows", () => {
  const reducer = createChatReducer("s");
  reducer.applySnapshot(snapshot({ cursor: 4, hasMore: true, records: [userMessage(3, 0, "question"), assistantMessage(4, 0, "answer")] }), "s");
  const cache = new ChatRowsCache();
  const before = project(cache, reducer.getState());
  reducer.prependHistory(page([toolCall(1, 0), toolCall(2, 0)]));
  const loaded = project(cache, reducer.getState());
  assert.equal(loaded[0], before[0]);
  assert.equal(loaded[1], before[1]);
  assert.equal(loaded[2].kind, "tool-group");
  reducer.applyEvent(compactionCheckpointMessage(5, 0, { startSeq: 1, endSeq: 3, sourceEventSeqs: [1, 2, 3], text: "summary" }));
  const compacted = project(cache, reducer.getState());
  assert.deepEqual(compacted.map((row) => row.item.kind), ["notice", "assistant"]);
  assert.equal(compacted[1], loaded[0]);
  reducer.applySnapshot(snapshot({ cursor: 4, records: [userMessage(3, 0, "new question"), assistantMessage(4, 0, "new answer")] }), "s");
  const reconnected = project(cache, reducer.getState());
  assert.equal(reconnected[0].key, before[0].key);
  assert.notEqual(reconnected[0], before[0]);
  assert.equal(reconnected[0].item.text, "new answer");
  assert.equal(reconnected.length, 2);
});

test("compaction notices hide matching successful commands and removal restores the command", () => {
  const cache = new ChatRowsCache();
  const command = { kind: "command", id: "compact", seq: 1, sourceSeq: 1, status: "running" };
  const tail = reply("tail", 3);
  const initial = project(cache, stateWith([command, tail]));
  const success = { ...command, status: "success" };
  const notice = { kind: "notice", id: "summary", seq: 2, time: 0, text: "summary", compaction: { sourceSeq: 1 } };
  const folded = project(cache, stateWith([success, notice, tail]));
  assert.deepEqual(folded.map((row) => row.item.id), ["tail", "summary"]);
  assert.equal(folded[0], initial[0]);
  const restored = project(cache, stateWith([success, tail]));
  assert.deepEqual(restored.map((row) => row.item.id), ["tail", "compact"]);
  assert.equal(restored[1].item.status, "success");
  assert.notEqual(restored[1], initial[1]);
});

for (const durableFirst of [true, false]) {
  test(`stream settlement removes duplicate transient text and keeps history (durable first: ${durableFirst})`, () => {
    const reducer = createChatReducer("s");
    reducer.applySnapshot(snapshot({ cursor: 1, records: [userMessage(1, 0, "question")] }), "s");
    const cache = new ChatRowsCache();
    const initial = project(cache, reducer.getState());
    reducer.applyAssistant(assistantStart({ startedAfterSeq: 1 }));
    project(cache, reducer.getState());
    reducer.applyAssistant(assistantChunk({ text: "answer" }));
    project(cache, reducer.getState());
    if (durableFirst) {
      reducer.applyEvent(assistantMessage(2, 0, "answer"));
      assert.equal(project(cache, reducer.getState())[0].kind, "streaming");
    }
    reducer.applyAssistant(assistantEnd({ index: 1, outcome: { kind: "committed", eventType: "assistant/message", seq: 2 } }));
    project(cache, reducer.getState());
    if (!durableFirst) {
      reducer.applyEvent(assistantMessage(2, 0, "answer"));
    }
    const committed = project(cache, reducer.getState());
    assert.deepEqual(committed.map((row) => row.kind), ["item", "item"]);
    assert.equal(committed[0].item.text, "answer");
    assert.equal(committed[1], initial[0]);
    reducer.applyEvent(stepEnd(3, 0, 1, 1));
    assert.equal(project(cache, reducer.getState()), committed);
    assert.equal(reducer.getState().resyncRequired, 0);
  });
}

test("abandoned streams and resync clear transient rows without clearing unchanged history", () => {
  const reducer = createChatReducer("s");
  reducer.applySnapshot(snapshot({ cursor: 1, records: [userMessage(1, 0, "question")] }), "s");
  const cache = new ChatRowsCache();
  const initial = project(cache, reducer.getState());
  reducer.applyAssistant(assistantStart({ startedAfterSeq: 1 }));
  reducer.applyAssistant(assistantChunk({ text: "partial" }));
  project(cache, reducer.getState());
  reducer.applyAssistant(assistantEnd({ index: 1 }));
  const abandoned = project(cache, reducer.getState());
  assert.deepEqual(abandoned.map((row) => row.kind), ["item"]);
  assert.equal(abandoned[0], initial[0]);
  reducer.applyAssistant(assistantStart({ revision: 4, attemptId: "second", startedAfterSeq: 1 }));
  project(cache, reducer.getState());
  reducer.markResyncRequired("test resync");
  const resynced = project(cache, reducer.getState());
  assert.deepEqual(resynced.map((row) => row.kind), ["item"]);
  assert.equal(resynced[0], initial[0]);
});

test("host, binding, session, connection generation, and cleared state reset all reused objects", () => {
  const cache = new ChatRowsCache();
  const state = stateWith([tool("a", 1), tool("b", 2), reply("tail", 3)], { streaming: { text: "live" } });
  const pending = [{ pendingId: "approval" }];
  const scopes = [
    ["h1", "b1", "s", "ready", 1, "boot1"],
    ["h2", "b1", "s", "ready", 1, "boot1"],
    ["h2", "b2", "s", "ready", 1, "boot1"],
    ["h2", "b2", "s", "offline", null, null],
    ["h2", "b2", "s", "ready", 2, "boot1"],
    ["h2", "b2", "s", "ready", 2, "boot2"],
  ].map((owner) => JSON.stringify(owner));
  let rows = project(cache, state, pending, scopes[0]);
  for (const owner of scopes.slice(1)) {
    const next = project(cache, state, pending, owner);
    next.forEach((row, index) => assert.notEqual(row, rows[index]));
    rows = next;
  }
  const otherSession = project(cache, { ...state, sessionId: "other" }, pending, scopes.at(-1));
  otherSession.forEach((row, index) => assert.notEqual(row, rows[index]));
  assert.deepEqual(project(cache, null, [], scopes.at(-1)), []);
  const returned = project(cache, state, pending, scopes.at(-1));
  returned.forEach((row, index) => assert.notEqual(row, otherSession[index]));
  assert.deepEqual(project(cache, undefined, [], scopes.at(-1)), []);
});
