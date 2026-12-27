/**
 * Chat reducer unit tests (S29 acceptance: docs/shared/protocol.md §6.2.1/§6.4, §C2).
 *
 * Covers: snapshot rebuild, compaction replace, tool pairing, unknown events,
 * truncation, re-subscribe dedupe, assistant committed settlement + step/end
 * retirement, abandoned drop, revision/index violations -> resync, history
 * prepend dedupe.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
// Local copy of the retired chat-presentation helper: command labels are the only
// legacy presentation behaviour still pinned by the reducer contract tests.
function commandStatusLabel(command) {
  if (command.status === "running") return command.name === "compact" ? "正在压缩…" : "执行中…";
  const text = command.text?.replace(/\s+/g, " ").trim();
  if (text !== undefined && text.length > 0) return text;
  return command.status === "error" ? "指令失败" : "已完成";
}
import {
  CHAT_RESYNC_REASONS,
  buildChatRows,
  createChatReducer,
  findCompactionCommand,
  isStreamingVisible,
  streamingDisplayReasoning,
  streamingDisplayText,
  TRUNCATION_MARKER,
} from "../src/chat/index.ts";
import {
  assistantBaseline,
  assistantChunk,
  assistantEnd,
  assistantMessage,
  assistantStart,
  compactionCheckpointMessage,
  compactionSummary,
  event,
  page,
  snapshot,
  stepEnd,
  stepStart,
  textRun,
  toolCall,
  toolResult,
  turnEnd,
  turnStart,
  userMessage,
} from "../../../tools/reducer-fixtures/build.mjs";

function build(sessionId = "s_test") {
  return createChatReducer(sessionId);
}

function applyEvents(reducer, events) {
  for (const rawEvent of events) reducer.applyEvent(rawEvent);
}

function applyFrames(reducer, frames) {
  for (const frame of frames) reducer.applyAssistant(frame);
}

function itemSeqs(state) {
  return state.items.map((item) => item.seq);
}

function itemsOfKind(state, kind) {
  return state.items.filter((item) => item.kind === kind);
}

function textItems(state) {
  return state.items.map((item) => ({ kind: item.kind, seq: item.seq, text: "text" in item ? item.text : undefined }));
}

// ---------------------------------------------------------------------------
// snapshot rebuild + replace
// ---------------------------------------------------------------------------

test("applySnapshot rebuilds items ascending, replaces the window and resets flags", () => {
  const reducer = build();
  const records = [
    turnStart(1, 100, 1),
    userMessage(2, 110, "hello"),
    stepStart(3, 120, 1, 1),
    assistantMessage(4, 130, "hi there", { turn: 1, step: 1 }),
    stepEnd(5, 140, 1, 1),
    turnEnd(6, 150, 1),
  ];
  reducer.applySnapshot(snapshot({ cursor: 6, records, hasMore: true }), "s_test");
  let state = reducer.getState();
  assert.equal(state.sessionId, "s_test");
  assert.equal(state.lastSeq, 6);
  assert.equal(state.cursor, 6);
  assert.equal(state.hasMore, true);
  assert.deepEqual(itemSeqs(state), [2, 4]);
  assert.deepEqual(textItems(state), [
    { kind: "user", seq: 2, text: "hello" },
    { kind: "assistant", seq: 4, text: "hi there" },
  ]);

  // Re-subscribe to a refreshed window: whole replacement, never duplicates.
  reducer.applySnapshot(snapshot({ cursor: 8, records: [...records, event("request/header", 7, 160, {}), assistantMessage(8, 170, "second", { turn: 2, step: 1 })], hasMore: false }), "s_test");
  state = reducer.getState();
  assert.deepEqual(itemSeqs(state), [2, 4, 8]);
  assert.equal(state.hasMore, false);
  assert.equal(new Set(itemSeqs(state)).size, itemSeqs(state).length);

  // Same snapshot twice: still no duplicates (protocol §6.2.1 P2 case).
  reducer.applySnapshot(snapshot({ cursor: 8, records: [...records, assistantMessage(8, 170, "second", { turn: 2, step: 1 })], hasMore: false }), "s_test");
  assert.deepEqual(itemSeqs(reducer.getState()), [2, 4, 8]);
});

test("snapshot rebuild keeps unknown placeholders and counts truncated events from bridge markers", () => {
  const reducer = build();
  const records = [
    userMessage(1, 100, "long " + "x".repeat(20) + TRUNCATION_MARKER),
    event("future/event", 2, 110, { anything: true }),
    event("request/header", 3, 120, {}),
  ];
  reducer.applySnapshot(snapshot({ cursor: 3, records }), "s");
  const state = reducer.getState();
  const unknown = itemsOfKind(state, "unknown");
  assert.equal(unknown.length, 1);
  assert.equal(unknown[0].eventType, "future/event");
  assert.equal(state.unknownEvents, 1);
  assert.equal(itemsOfKind(state, "user")[0].truncated, true);
  assert.equal(state.truncatedEvents, 1);
});

test("team/mode is silent on history, snapshot and live delivery without suppressing future team events", () => {
  const reducer = build();
  const mode = (seq, enabled) => event("team/mode", seq, 100 + seq, { enabled });
  reducer.applySnapshot(snapshot({ cursor: 3, records: [mode(2, false), userMessage(3, 103, "hello")], hasMore: true }), "s");
  reducer.prependHistory(page([mode(1, true)]));
  applyEvents(reducer, [mode(4, true), mode(5, false), event("team/future", 6, 106, {})]);
  const state = reducer.getState();
  assert.equal(state.lastSeq, 6);
  assert.equal(state.unknownEvents, 1);
  assert.deepEqual(itemSeqs(state), [3, 6]);
  assert.equal(state.items[1].eventType, "team/future");
});

test("live surfaceOp.replace deletes the sourceEventSeqs range then inserts the new node", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({
    cursor: 3,
    records: [userMessage(1, 100, "one"), assistantMessage(2, 110, "two"), userMessage(3, 120, "three")],
  }), "s");
  // A replacement node shadowing seqs 1 and 2 (sourceEventSeqs authority).
  reducer.applyEvent(compactionCheckpointMessage(4, 130, {
    compactionId: "cmp_x",
    startSeq: 1,
    endSeq: 2,
    shadowedSeqs: [1, 2],
    sourceEventSeqs: [1, 2],
    text: "compacted one+two",
  }));
  const state = reducer.getState();
  assert.deepEqual(itemSeqs(state), [3, 4]);
  const notice = itemsOfKind(state, "notice")[0];
  assert.equal(notice.seq, 4);
  assert.match(notice.text, /compacted one\+two/);
});

test("compaction checkpoint notice keeps clean Markdown for the formatted notice card", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({
    cursor: 2,
    records: [userMessage(1, 100, "one"), assistantMessage(2, 110, "two")],
  }), "s");
  reducer.applyEvent(compactionCheckpointMessage(3, 130, {
    compactionId: "cmp_md",
    startSeq: 1,
    endSeq: 2,
    shadowedSeqs: [1, 2],
    sourceEventSeqs: [1, 2],
    text: "## 摘要\n\n- 保留 `npm test`\n- **已完成**",
  }));
  const notice = itemsOfKind(reducer.getState(), "notice")[0];
  assert.equal(notice.kind, "notice");
  assert.notEqual(notice.compaction, undefined);
  assert.match(notice.text, /^## 摘要/);
  assert.match(notice.text, /`npm test`/);
});

test("live replace without sourceEventSeqs falls back to the numeric startSeq..endSeq span", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({
    cursor: 3,
    records: [userMessage(1, 100, "one"), assistantMessage(2, 110, "two"), userMessage(3, 120, "three")],
  }), "s");
  reducer.applyEvent(event("user/message", 4, 130, {
    role: "user",
    id: "m4",
    content: [{ type: "text", text: "replacement" }],
    source: { kind: "future-producer" },
  }, { surfaceOp: { op: "replace", startSeq: 2, endSeq: 3 } }));
  assert.deepEqual(itemSeqs(reducer.getState()), [1, 4]);
});

test("replace span may be in surface order (startSeq > endSeq) and still removes the range", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({
    cursor: 3,
    records: [userMessage(1, 100, "one"), assistantMessage(2, 110, "two"), userMessage(3, 120, "three")],
  }), "s");
  reducer.applyEvent(event("user/message", 4, 130, {
    role: "user",
    id: "m4",
    content: [{ type: "text", text: "replaced two+three" }],
    source: { kind: "future-producer" },
  }, { surfaceOp: { op: "replace", startSeq: 3, endSeq: 2 } }));
  assert.deepEqual(itemSeqs(reducer.getState()), [1, 4]);
});

test("snapshot compaction keeps the summary notice and removes compacted assistant rows", () => {
  const reducer = build();
  const shadowedSeqs = [2, 4];
  const records = [
    turnStart(1, 100, 1),
    userMessage(2, 110, "old question"),
    stepStart(3, 120, 1, 1),
    assistantMessage(4, 130, "old answer", { turn: 1, step: 1 }),
    stepEnd(5, 140, 1, 1),
    turnEnd(6, 150, 1),
    event("compaction/start", 7, 160, { compactionId: "cmp_1", turn: null }),
    compactionSummary(8, 170, { compactionId: "cmp_1", text: "clean summary", shadowedRange: { start: 2, end: 4 }, shadowedSeqs }),
    compactionCheckpointMessage(9, 180, {
      compactionId: "cmp_1",
      startSeq: 2,
      endSeq: 4,
      shadowedSeqs,
      sourceEventSeqs: [7, 8, ...shadowedSeqs],
      text: "framed preamble <summary>clean summary</summary>",
    }),
    event("compaction/end", 10, 190, { compactionId: "cmp_1", turn: null }),
  ];
  reducer.applySnapshot(snapshot({ cursor: 10, records }), "s");
  const state = reducer.getState();
  assert.deepEqual(itemSeqs(state), [9]);
  assert.equal(state.items[0].kind, "notice");
  assert.equal(state.items[0].text, "clean summary");
});

// ---------------------------------------------------------------------------
// tool pairing
// ---------------------------------------------------------------------------

test("tool/call pairs with tool/result by callId: running -> done/error", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({
    cursor: 3,
    records: [
      toolCall(2, 100, { callId: "c_ok", name: "bash", arguments: '{"command":"ls"}' }),
      toolResult(3, 110, { callId: "c_ok", text: "file.txt" }),
    ],
  }), "s");
  let state = reducer.getState();
  let tools = itemsOfKind(state, "tool");
  assert.equal(tools.length, 1);
  assert.equal(tools[0].status, "done");
  assert.equal(tools[0].toolName, "bash");
  assert.equal(tools[0].resultText, "file.txt");
  assert.equal(tools[0].argsText, '{"command":"ls"}');

  // Live call shows pending until its result arrives.
  reducer.applyEvent(toolCall(4, 120, { callId: "c_err", name: "read_file" }));
  assert.equal(itemsOfKind(reducer.getState(), "tool").at(-1).status, "running");
  reducer.applyEvent(toolResult(5, 130, { callId: "c_err", text: "denied", error: { name: "EACCES", code: "EACCES", reason: "denied" } }));
  state = reducer.getState();
  tools = itemsOfKind(state, "tool");
  assert.equal(tools.find((item) => item.callId === "c_err").status, "error");
  assert.equal(tools.find((item) => item.callId === "c_err").resultText, "denied");
});

test("orphan tool/result outside the loaded window becomes a completed placeholder card", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({ cursor: 1, records: [userMessage(1, 100, "go")] }), "s");
  reducer.applyEvent(toolResult(2, 110, { callId: "c_orphan", text: "late result" }));
  const tools = itemsOfKind(reducer.getState(), "tool");
  assert.equal(tools.length, 1);
  assert.equal(tools[0].seq, 2);
  assert.equal(tools[0].callId, "c_orphan");
  assert.equal(tools[0].status, "done");
});

test("replacement tool/result (prune) updates the paired card without duplicating it", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({
    cursor: 3,
    records: [
      toolCall(2, 100, { callId: "c_prune" }),
      toolResult(3, 110, { callId: "c_prune", text: "full result" }),
    ],
  }), "s");
  reducer.applyEvent(event("compaction/prune", 4, 120, {
    shadowedRange: { start: 3, end: 3 },
    shadowedSeqs: [3],
    shadowedTokenCount: 10,
  }));
  reducer.applyEvent(event("tool/result", 5, 130, {
    turn: 1,
    step: 1,
    message: {
      role: "tool",
      id: "tr5",
      toolCallId: "c_prune",
      content: [{ type: "text", text: "pruned" }],
      source: { kind: "tool", callId: "c_prune" },
    },
  }, { surfaceOp: { op: "replace", startSeq: 3, endSeq: 3 }, sourceEventSeqs: [3] }));
  const tools = itemsOfKind(reducer.getState(), "tool");
  assert.equal(tools.length, 1);
  assert.equal(tools[0].seq, 2);
  assert.equal(tools[0].resultText, "pruned");
  assert.equal(tools[0].status, "done");
});

// ---------------------------------------------------------------------------
// unknown / truncation / seq defense
// ---------------------------------------------------------------------------

test("unknown event types become placeholders; known log-only events do not", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({ cursor: 1, records: [userMessage(1, 100, "go")] }), "s");
  reducer.applyEvent(event("request/header", 2, 110, { header: {} }));
  reducer.applyEvent(event("brand-new/event", 3, 120, { x: 1 }));
  reducer.applyEvent(event("plugin:experimental-record", 4, 130, { y: 2 }));
  const state = reducer.getState();
  assert.deepEqual(itemSeqs(state), [1, 3]);
  assert.equal(state.unknownEvents, 1);
  assert.equal(state.items[1].eventType, "brand-new/event");
});

test("truncation frame meta marks the row and counts once; bridge suffix works without meta", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({ cursor: 1, records: [userMessage(1, 100, "go")] }), "s");
  reducer.applyEvent(userMessage(2, 110, "cut " + TRUNCATION_MARKER), { truncated: true, originalBytes: 2000000 });
  reducer.applyEvent(userMessage(3, 120, "bridge-suffix " + TRUNCATION_MARKER));
  const state = reducer.getState();
  assert.equal(state.truncatedEvents, 2);
  assert.equal(state.items.find((item) => item.seq === 2).truncated, true);
  assert.equal(state.items.find((item) => item.seq === 3).truncated, true);
});

test("duplicate and backward seqs are ignored; a gap requires resync", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({ cursor: 1, records: [userMessage(1, 100, "go")] }), "s");
  reducer.applyEvent(userMessage(2, 110, "two"));
  assert.equal(reducer.getState().lastSeq, 2);
  // duplicate + backward
  reducer.applyEvent(userMessage(2, 110, "two again"));
  reducer.applyEvent(userMessage(1, 100, "old"));
  assert.deepEqual(itemSeqs(reducer.getState()), [1, 2]);
  assert.equal(reducer.getState().resyncRequired, 0);
  // gap
  reducer.applyEvent(userMessage(5, 140, "gap"));
  const state = reducer.getState();
  assert.equal(state.resyncRequired, 1);
  assert.equal(state.lastError, CHAT_RESYNC_REASONS.seqGap);
  assert.deepEqual(itemSeqs(state), [1, 2]);
});

test("live event before the first snapshot marks resync and is not folded", () => {
  const reducer = build();
  reducer.applyEvent(userMessage(1, 100, "too early"));
  const state = reducer.getState();
  assert.equal(state.resyncRequired, 1);
  assert.equal(state.lastError, CHAT_RESYNC_REASONS.eventBeforeSnapshot);
  assert.deepEqual(itemSeqs(state), []);
});

test("malformed event payloads never crash the reducer", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({ cursor: 1, records: [userMessage(1, 100, "go")] }), "s");
  reducer.applyEvent(event("user/message", 2, 110, null));
  reducer.applyEvent(event("assistant/message", 3, 120, { message: null }));
  reducer.applyEvent(event("tool/call", 4, 130, { arguments: { not: "a string" } }));
  reducer.applyEvent(event("tool/result", 5, 140, { message: { content: "plain string" } }));
  const state = reducer.getState();
  assert.equal(state.resyncRequired, 0);
  // Malformed user/assistant payloads produce no row; malformed tool payloads
  // still become placeholder cards; seq continuity is preserved either way.
  assert.deepEqual(itemSeqs(state), [1, 4, 5]);
  assert.equal(itemsOfKind(state, "tool").length, 2);
});

test("model-visible injected context user messages never render as chat rows", () => {
  const reducer = build();
  const injected = (seq, kind, text) => event("user/message", seq, 100 + seq, {
    role: "user",
    id: "ctx_" + seq,
    content: [{ type: "text", text }],
    source: { kind },
  }, { surfaceOp: "append" });
  reducer.applySnapshot(snapshot({
    cursor: 5,
    records: [
      userMessage(1, 100, "real human prompt"),
      injected(2, "agent-instructions", "<system-reminder>instructions</system-reminder>"),
      injected(3, "runtime-context", "Current runtime context…"),
      injected(4, "skill-catalog", "<available_skills>…"),
      injected(5, "time-context", "Time sampled while preparing turn 1…"),
    ],
  }), "s");
  const state = reducer.getState();
  assert.deepEqual(itemSeqs(state), [1]);
  assert.equal(state.items[0].text, "real human prompt");
  assert.equal(state.lastSeq, 5);

  // Live injected context is filtered the same way; question replies render.
  reducer.applyEvent(injected(6, "goal", "goal continuation round"));
  reducer.applyEvent(event("user/message", 7, 170, {
    role: "user",
    id: "uq_reply",
    content: [{ type: "text", text: "用快速模型" }],
    source: { kind: "user-question-reply", callId: "call_q" },
  }, { surfaceOp: "append" }));
  assert.deepEqual(itemSeqs(reducer.getState()), [1, 7]);
});

test("reasoning-only / tool-call-only assistant messages produce no empty bubble", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({
    cursor: 3,
    records: [userMessage(1, 100, "go"), stepStart(2, 110, 1, 1), toolCall(3, 120, { callId: "c_1" })],
  }), "s");
  // Step 1 settled with reasoning + tool-call blocks only (no visible text).
  reducer.applyEvent(event("assistant/message", 4, 130, {
    turn: 1,
    step: 1,
    message: {
      role: "assistant",
      id: "resp_4",
      content: [
        { type: "reasoning", text: "thinking about the tool" },
        { type: "tool-call", id: "c_1", name: "bash", arguments: '{"command":"ls"}' },
      ],
      source: { kind: "model", provider: "p", model: "m" },
    },
    stream: [],
  }, { surfaceOp: "append" }));
  const state = reducer.getState();
  assert.deepEqual(itemSeqs(state), [1, 3]);
  assert.equal(itemsOfKind(state, "assistant").length, 0);
  assert.equal(itemsOfKind(state, "tool").length, 1);
});

// ---------------------------------------------------------------------------
// history prepend
// ---------------------------------------------------------------------------

test("prependHistory only keeps seqs older than the window and updates hasMore", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({
    cursor: 10,
    records: [userMessage(8, 800, "eight"), userMessage(9, 900, "nine"), userMessage(10, 1000, "ten")],
    hasMore: true,
  }), "s");
  reducer.setLoadingHistory(true);
  assert.equal(reducer.getState().loadingHistory, true);
  reducer.prependHistory(page([userMessage(4, 400, "four"), userMessage(5, 500, "five"), userMessage(6, 600, "six")], true));
  assert.deepEqual(itemSeqs(reducer.getState()), [4, 5, 6, 8, 9, 10]);
  assert.equal(reducer.getState().hasMore, true);
  assert.equal(reducer.getState().loadingHistory, false);
  // Overlapping page: only older-than-4 seqs are accepted.
  reducer.prependHistory(page([userMessage(2, 200, "two"), userMessage(4, 400, "four dup"), userMessage(5, 500, "five dup")], false));
  assert.deepEqual(itemSeqs(reducer.getState()), [2, 4, 5, 6, 8, 9, 10]);
  assert.equal(reducer.getState().hasMore, false);
});

// ---------------------------------------------------------------------------
// assistant stream state machine
// ---------------------------------------------------------------------------

test("assistant start/chunk/end committed: staged durable message, retained until step/end", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({
    cursor: 3,
    records: [turnStart(1, 100, 1), userMessage(2, 110, "go"), stepStart(3, 120, 1, 1)],
    assistantStream: assistantBaseline(0),
  }), "s");
  reducer.applyAssistant(assistantStart({ attemptId: "a1", revision: 1, startedAfterSeq: 3, turn: 1, step: 1 }));
  reducer.applyAssistant(assistantChunk({ attemptId: "a1", revision: 2, index: 0, text: "Hel" }));
  reducer.applyAssistant(assistantChunk({ attemptId: "a1", revision: 3, index: 1, text: "lo" }));
  assert.equal(streamingDisplayText(reducer.getState()), "Hello");
  assert.equal(isStreamingVisible(reducer.getState()), true);

  // Durable settlement arrives before its `end`: staged, not published yet.
  reducer.applyEvent(assistantMessage(4, 130, "Hello", { turn: 1, step: 1 }));
  let state = reducer.getState();
  assert.deepEqual(itemSeqs(state), [2]);
  assert.equal(state.lastSeq, 4);
  assert.equal(state.streaming.retainedUntilStepEnd ?? false, false);

  // end committed releases the staged durable message and retains the row.
  reducer.applyAssistant(assistantEnd({ attemptId: "a1", revision: 4, index: 2, outcome: { kind: "committed", eventType: "assistant/message", seq: 4 } }));
  state = reducer.getState();
  assert.deepEqual(itemSeqs(state), [2, 4]);
  assert.equal(state.streaming.retainedUntilStepEnd, true);
  assert.equal(isStreamingVisible(state), false);
  assert.equal(streamingDisplayText(state), undefined);
  assert.equal(state.streaming.attemptId, "a1");
  assert.equal(reducer.hasSettlement("assistant/message", 4), true);

  // step/end retires the retained transient row.
  reducer.applyEvent(stepEnd(5, 140, 1, 1));
  state = reducer.getState();
  assert.equal(state.streaming, undefined);
  assert.deepEqual(itemSeqs(state), [2, 4]);
  assert.equal(state.resyncRequired, 0);
});

test("assistant end committed before the durable event waits via pendingSettlement", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({
    cursor: 3,
    records: [turnStart(1, 100, 1), userMessage(2, 110, "go"), stepStart(3, 120, 1, 1)],
    assistantStream: assistantBaseline(0),
  }), "s");
  reducer.applyAssistant(assistantStart({ attemptId: "a2", revision: 1, startedAfterSeq: 3, turn: 1, step: 1 }));
  reducer.applyAssistant(assistantChunk({ attemptId: "a2", revision: 2, index: 0, text: "answer" }));
  reducer.applyAssistant(assistantEnd({ attemptId: "a2", revision: 3, index: 1, outcome: { kind: "committed", eventType: "assistant/message", seq: 4 } }));
  let state = reducer.getState();
  assert.deepEqual(state.streaming.pendingSettlement, { eventType: "assistant/message", seq: 4 });
  assert.deepEqual(itemSeqs(state), [2]);

  // The durable event arrives late and matches the stored settlement.
  reducer.applyEvent(assistantMessage(4, 130, "answer", { turn: 1, step: 1 }));
  state = reducer.getState();
  assert.deepEqual(itemSeqs(state), [2, 4]);
  assert.equal(state.streaming.pendingSettlement, undefined);
  assert.equal(state.streaming.retainedUntilStepEnd, true);
  reducer.applyEvent(stepEnd(5, 140, 1, 1));
  assert.equal(reducer.getState().streaming, undefined);
});

test("interrupted assistant/message settlement retires the transient row immediately", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({
    cursor: 3,
    records: [turnStart(1, 100, 1), userMessage(2, 110, "go"), stepStart(3, 120, 1, 1)],
    assistantStream: assistantBaseline(0),
  }), "s");
  reducer.applyAssistant(assistantStart({ attemptId: "a3", revision: 1, startedAfterSeq: 3, turn: 1, step: 1 }));
  reducer.applyAssistant(assistantChunk({ attemptId: "a3", revision: 2, index: 0, text: "partial" }));
  reducer.applyAssistant(assistantEnd({ attemptId: "a3", revision: 3, index: 1, outcome: { kind: "committed", eventType: "assistant/message", seq: 4 } }));
  reducer.applyEvent(assistantMessage(4, 130, "partial", { turn: 1, step: 1, interrupted: true }));
  const state = reducer.getState();
  assert.deepEqual(itemSeqs(state), [2, 4]);
  assert.equal(state.streaming, undefined);
  assert.equal(state.resyncRequired, 0);
});

test("assistant/attempt settlement retires the transient row without a chat message", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({
    cursor: 3,
    records: [turnStart(1, 100, 1), userMessage(2, 110, "go"), stepStart(3, 120, 1, 1)],
    assistantStream: assistantBaseline(0),
  }), "s");
  reducer.applyAssistant(assistantStart({ attemptId: "a4", revision: 1, startedAfterSeq: 3, turn: 1, step: 1 }));
  reducer.applyAssistant(assistantEnd({ attemptId: "a4", revision: 2, index: 0, outcome: { kind: "committed", eventType: "assistant/attempt", seq: 4 } }));
  reducer.applyEvent(event("assistant/attempt", 4, 130, { turn: 1, step: 1, stream: [] }));
  const state = reducer.getState();
  assert.deepEqual(itemSeqs(state), [2]);
  assert.equal(state.streaming, undefined);
  assert.equal(state.resyncRequired, 0);
});

test("abandoned assistant attempt is dropped immediately, including rendered chunks", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({
    cursor: 3,
    records: [turnStart(1, 100, 1), userMessage(2, 110, "go"), stepStart(3, 120, 1, 1)],
    assistantStream: assistantBaseline(0),
  }), "s");
  reducer.applyAssistant(assistantStart({ attemptId: "a5", revision: 1, startedAfterSeq: 3, turn: 1, step: 1 }));
  reducer.applyAssistant(assistantChunk({ attemptId: "a5", revision: 2, index: 0, text: "never shown" }));
  reducer.applyAssistant(assistantEnd({ attemptId: "a5", revision: 3, index: 1, outcome: { kind: "abandoned" } }));
  const state = reducer.getState();
  assert.equal(state.streaming, undefined);
  assert.deepEqual(itemSeqs(state), [2]);
  assert.equal(state.resyncRequired, 0);
});

test("snapshot assistant baseline rebuilds the buffered stream text and next index", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({
    cursor: 10,
    records: [turnStart(1, 100, 1), userMessage(2, 110, "go"), stepStart(3, 120, 1, 1)],
    assistantStream: assistantBaseline(7, {
      attemptId: "a_base",
      startedAfterSeq: 3,
      turn: 1,
      step: 1,
      nextIndex: 2,
      stream: [textRun(130, 0, ["Hel", "lo"])],
    }),
  }), "s");
  let state = reducer.getState();
  assert.ok(state.streaming);
  assert.equal(state.streaming.attemptId, "a_base");
  assert.equal(state.streaming.nextIndex, 2);
  assert.equal(state.streaming.text, "Hello");
  assert.equal(state.streaming.revision, 7);
  // Next dense chunk continues at index 2 with revision baseline+1.
  reducer.applyAssistant(assistantChunk({ attemptId: "a_base", revision: 8, index: 2, text: " world" }));
  state = reducer.getState();
  assert.equal(state.streaming.nextIndex, 3);
  assert.equal(streamingDisplayText(state), "Hello world");
  // Committed settlement for the baseline attempt keeps working.
  reducer.applyEvent(assistantMessage(11, 140, "Hello world", { turn: 1, step: 1 }));
  reducer.applyAssistant(assistantEnd({ attemptId: "a_base", revision: 9, index: 3, outcome: { kind: "committed", eventType: "assistant/message", seq: 11 } }));
  assert.equal(reducer.getState().streaming.retainedUntilStepEnd, true);
});

test("assistant start after earlier revision 1 resets an attached lifecycle replacement", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({
    cursor: 3,
    records: [turnStart(1, 100, 1), userMessage(2, 110, "go"), stepStart(3, 120, 1, 1)],
    assistantStream: assistantBaseline(0),
  }), "s");
  reducer.applyAssistant(assistantStart({ attemptId: "old", revision: 1, startedAfterSeq: 3, turn: 1, step: 1 }));
  reducer.applyAssistant(assistantChunk({ attemptId: "old", revision: 2, index: 0, text: "stale" }));
  // Attached Agent lifecycle replacement: new start at revision 1.
  reducer.applyAssistant(assistantStart({ attemptId: "new", revision: 1, startedAfterSeq: 3, turn: 1, step: 1 }));
  const state = reducer.getState();
  assert.equal(state.resyncRequired, 0);
  assert.equal(state.streaming.attemptId, "new");
  assert.equal(state.streaming.nextIndex, 0);
  assert.equal(state.streaming.text, "");
  reducer.applyAssistant(assistantChunk({ attemptId: "new", revision: 2, index: 0, text: "fresh" }));
  assert.equal(streamingDisplayText(reducer.getState()), "fresh");
});

test("assistant protocol violations mark resyncRequired and clear transient state", () => {
  const cases = [
    {
      name: "revision jump",
      frames: [assistantStart({ attemptId: "v1", revision: 1, startedAfterSeq: 3 }), assistantChunk({ attemptId: "v1", revision: 3, index: 0, text: "x" })],
      reason: CHAT_RESYNC_REASONS.assistantRevision,
    },
    {
      name: "chunk index gap",
      frames: [assistantStart({ attemptId: "v2", revision: 1, startedAfterSeq: 3 }), assistantChunk({ attemptId: "v2", revision: 2, index: 1, text: "x" })],
      reason: CHAT_RESYNC_REASONS.assistantIndexGap,
    },
    {
      name: "end index mismatch",
      frames: [
        assistantStart({ attemptId: "v3", revision: 1, startedAfterSeq: 3 }),
        assistantChunk({ attemptId: "v3", revision: 2, index: 0, text: "x" }),
        assistantEnd({ attemptId: "v3", revision: 3, index: 0, outcome: { kind: "abandoned" } }),
      ],
      reason: CHAT_RESYNC_REASONS.assistantEndIndex,
    },
    {
      name: "chunk after end",
      frames: [
        assistantStart({ attemptId: "v4", revision: 1, startedAfterSeq: 3 }),
        assistantEnd({ attemptId: "v4", revision: 2, index: 0, outcome: { kind: "abandoned" } }),
        assistantChunk({ attemptId: "v4", revision: 3, index: 0, text: "late" }),
      ],
      reason: CHAT_RESYNC_REASONS.assistantChunkAfterEnd,
    },
    {
      name: "parallel start",
      frames: [
        assistantStart({ attemptId: "v5", revision: 1, startedAfterSeq: 3 }),
        assistantStart({ attemptId: "v6", revision: 2, startedAfterSeq: 3 }),
      ],
      reason: CHAT_RESYNC_REASONS.assistantStartConflict,
    },
  ];
  for (const scenario of cases) {
    const reducer = build();
    reducer.applySnapshot(snapshot({
      cursor: 3,
      records: [turnStart(1, 100, 1), userMessage(2, 110, "go"), stepStart(3, 120, 1, 1)],
      assistantStream: assistantBaseline(0),
    }), "s");
    applyFrames(reducer, scenario.frames);
    const state = reducer.getState();
    assert.equal(state.resyncRequired, 1, scenario.name + " should require exactly one resync");
    assert.equal(state.lastError, scenario.reason, scenario.name + " reason");
    assert.equal(state.streaming, undefined, scenario.name + " must clear transient rows");
    assert.deepEqual(itemSeqs(state), [2], scenario.name + " must not publish transient content");
  }
});

test("turn/end failure produces a warning notice; completed turns do not", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({
    cursor: 2,
    records: [turnStart(1, 100, 1), userMessage(2, 110, "go")],
  }), "s");
  reducer.applyEvent(turnEnd(3, 120, 1, { kind: "completed" }));
  reducer.applyEvent(turnStart(4, 130, 2));
  reducer.applyEvent(turnEnd(5, 140, 2, { kind: "error", error: { message: "boom", code: "UNKNOWN" } }));
  const state = reducer.getState();
  assert.equal(itemsOfKind(state, "notice").length, 1);
  const notice = itemsOfKind(state, "notice")[0];
  assert.equal(notice.seq, 5);
  assert.equal(notice.severity, "warn");
  assert.match(notice.text, /Turn failed: boom/);
});

// ---------------------------------------------------------------------------
// subscribe + helpers
// ---------------------------------------------------------------------------

test("subscribe receives immutable state snapshots and stops after unsubscribe", () => {
  const reducer = build();
  const seen = [];
  const unsubscribe = reducer.subscribe((state) => seen.push(state));
  reducer.applySnapshot(snapshot({ cursor: 1, records: [userMessage(1, 100, "one")] }), "s");
  reducer.applyEvent(userMessage(2, 110, "two"));
  assert.ok(seen.length >= 2);
  assert.equal(seen.at(-1).lastSeq, 2);
  assert.notEqual(seen[0], seen[1]);
  unsubscribe();
  const before = seen.length;
  reducer.applyEvent(userMessage(3, 120, "three"));
  assert.equal(seen.length, before);
});

test("streaming helpers expose live text and hide a retained settled row", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({
    cursor: 3,
    records: [turnStart(1, 100, 1), userMessage(2, 110, "go"), stepStart(3, 120, 1, 1)],
    assistantStream: assistantBaseline(0),
  }), "s");
  assert.equal(isStreamingVisible(reducer.getState()), false);
  reducer.applyAssistant(assistantStart({ attemptId: "a9", revision: 1, startedAfterSeq: 3, turn: 1, step: 1 }));
  assert.equal(isStreamingVisible(reducer.getState()), true);
  assert.equal(streamingDisplayText(reducer.getState()), "");
  reducer.applyAssistant(assistantChunk({ attemptId: "a9", revision: 2, index: 0, chunk: { type: "reasoning-delta", index: 0, text: "thinking" } }));
  assert.equal(streamingDisplayReasoning(reducer.getState()), "thinking");
  assert.equal(streamingDisplayText(reducer.getState()), "");
});

// --- S11: standing todo / goal progress projections -------------------------

test("S11: todos projection becomes a readable checklist", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({
    cursor: 1,
    records: [turnStart(1, 100, 1)],
    projections: {
      todos: [
        { content: "排查 Gateway 安全", status: "completed" },
        { content: "补 App relay", status: "in_progress" },
        { content: "写部署产物", status: "pending" },
      ],
    },
  }), "s");
  const todos = reducer.getState().todos;
  assert.deepEqual(todos, [
    { content: "排查 Gateway 安全", status: "completed" },
    { content: "补 App relay", status: "in_progress" },
    { content: "写部署产物", status: "pending" },
  ]);
});

test("S11: missing todos projection is null, an explicit null is an empty list", () => {
  const without = build();
  without.applySnapshot(snapshot({ cursor: 1, records: [turnStart(1, 100, 1)] }), "s");
  assert.equal(without.getState().todos, null);

  const cleared = build();
  cleared.applySnapshot(snapshot({ cursor: 1, records: [turnStart(1, 100, 1)], projections: { todos: null } }), "s");
  assert.deepEqual(cleared.getState().todos, []);
});

test("S11: an unexpected todos shape degrades to null instead of emptying the checklist", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({
    cursor: 1,
    records: [turnStart(1, 100, 1)],
    projections: { todos: { unexpected: true } },
  }), "s");
  assert.equal(reducer.getState().todos, null);
});

test("S11: goal projection surfaces objective and phase", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({
    cursor: 1,
    records: [turnStart(1, 100, 1)],
    projections: { goal: { objective: "完成 P3 剩余项", phase: "active" } },
  }), "s");
  assert.deepEqual(reducer.getState().goal, { objective: "完成 P3 剩余项", phase: "active" });
});

test("S14: an attachments-only user message still produces a visible row with metadata", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({
    cursor: 1,
    records: [event("user/message", 1, 100, {
      role: "user",
      id: "m_attach_only",
      content: [
        { type: "image", attachment: { attachmentId: "sha256:img", mediaType: "image/jpeg", bytes: 1234, width: 800, height: 600, name: "photo.jpg" } },
        { type: "file", attachment: { attachmentId: "sha256:doc", name: "notes.txt", bytes: 99 } },
      ],
      source: { kind: "user" },
    }, { surfaceOp: "append" })],
  }), "s");
  const items = itemsOfKind(reducer.getState(), "user");
  assert.equal(items.length, 1);
  assert.equal(items[0].text, "");
  assert.deepEqual(items[0].attachments, [
    { kind: "image", name: "photo.jpg", mediaType: "image/jpeg", bytes: 1234, width: 800, height: 600 },
    { kind: "file", name: "notes.txt", bytes: 99 },
  ]);
});

test("a closed checkpoint reconciles its host command after a lost response without matching ambiguous commands", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({ cursor: 1, records: [event("command/run", 1, 100, { commandId: "c_compact", name: "compact" })] }), "s");
  reducer.applyEvent(event("compaction/start", 2, 110, { compactionId: "cmp", sourceCommandId: "c_compact" }));
  reducer.applyEvent(compactionSummary(3, 120, { compactionId: "cmp", shadowedSeqs: [], shadowedTokenCount: 12 }));
  reducer.applyEvent(compactionCheckpointMessage(4, 130, { compactionId: "cmp", startSeq: 20, endSeq: 20, sourceEventSeqs: [20] }));
  assert.equal(findCompactionCommand(reducer.getState().items, 0).status, "running");
  reducer.applyEvent(event("compaction/end", 5, 140, { compactionId: "cmp", sourceCommandId: "c_compact" }));
  assert.equal(findCompactionCommand(reducer.getState().items, 0).status, "success");
  assert.equal(buildChatRows(reducer.getState(), []).some((row) => row.item?.kind === "command"), false);
  reducer.applyEvent(event("command/run", 6, 150, { commandId: "c_other", name: "compact" }));
  assert.equal(findCompactionCommand(reducer.getState().items, 0), undefined);
  assert.equal(findCompactionCommand(reducer.getState().items, 0, "c_compact").status, "success");
  reducer.applyEvent(event("command/done", 7, 160, { commandId: "c_compact", kind: "error", text: "Could not flush" }));
  assert.equal(findCompactionCommand(reducer.getState().items, 0, "c_compact").status, "error");
});

test("command lifecycle stays one transcript row and folds a finished compact into its checkpoint", () => {
  const reducer = build();
  reducer.applySnapshot(snapshot({
    cursor: 1,
    records: [event("command/run", 1, 100, { commandId: "c_compact", name: "compact", source: { kind: "user" } })],
  }), "s");
  let command = itemsOfKind(reducer.getState(), "command")[0];
  assert.equal(command.status, "running");
  assert.equal(commandStatusLabel(command), "正在压缩…");
  reducer.applyEvent(event("command/done", 2, 110, { commandId: "c_compact", kind: "success", sourceEventSeq: 3 }));
  command = itemsOfKind(reducer.getState(), "command")[0];
  assert.equal(command.seq, 1);
  assert.equal(command.status, "success");
  assert.equal(reducer.getState().items.filter((item) => item.kind === "command").length, 1);
  reducer.applyEvent(compactionSummary(3, 120, { compactionId: "cmp_1", shadowedSeqs: [], shadowedTokenCount: 12 }));
  reducer.applyEvent(compactionCheckpointMessage(4, 130, {
    compactionId: "cmp_1",
    startSeq: 20,
    endSeq: 20,
    shadowedSeqs: [],
    sourceEventSeqs: [20],
  }));
  assert.equal(itemsOfKind(reducer.getState(), "command").length, 1);
  const rows = buildChatRows(reducer.getState(), []);
  assert.equal(rows.some((row) => row.kind === "item" && row.item.kind === "command"), false);
  assert.equal(rows.some((row) => row.kind === "item" && row.item.kind === "notice"), true);

  const other = build();
  other.applySnapshot(snapshot({
    cursor: 2,
    records: [
      event("command/run", 1, 100, { commandId: "c_goal", name: "goal", source: { kind: "user" } }),
      event("command/run", 2, 101, { commandId: "c_perm", name: "permission", source: { kind: "user" } }),
    ],
  }), "s");
  other.applyEvent(event("command/done", 3, 110, { commandId: "c_goal", kind: "error", text: "rejected\nsecret" }));
  other.applyEvent(event("command/done", 4, 111, { commandId: "c_perm", kind: "success" }));
  const goals = itemsOfKind(other.getState(), "command");
  assert.equal(goals.length, 1);
  assert.equal(goals[0].name, "goal");
  assert.equal(goals[0].status, "error");
  assert.equal(commandStatusLabel(goals[0]), "rejected secret");
  assert.equal(commandStatusLabel({ name: "export", status: "running" }), "执行中…");
});