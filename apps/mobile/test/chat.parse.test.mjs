/**
 * Defensive parser tests for the chat reducer (feature S29).
 *
 * The reducer receives raw DSH payloads (docs/shared/implementation-facts.md §C1/§C2)
 * and must never throw on unknown/newer shapes: every case below feeds a shape
 * variant and asserts a usable value or an empty fallback.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TRUNCATION_MARKER,
  assistantStreamText,
  extractAssistantText,
  extractChunkDelta,
  extractToolCall,
  extractToolResult,
  extractUserText,
  extractUserAttachments,
  expandAssistantStreamRecords,
  isCompactCheckpointMessage,
} from "../src/chat/index.ts";
import {
  applyChunkToBuffers,
  asNonNegativeInt,
  asRecord,
  baselineTextBuffers,
  createTextBuffers,
  extractCompactionSummary,
  extractTurnEndNotice,
  hasTruncationFlag,
  hasTruncationMarker,
  isHumanUserMessage,
  isSilentEventType,
  parseSurfaceOp,
  readSourceEventSeqs,
  safeJson,
  textOfContent,
} from "../src/chat/parse.ts";
import {
  assistantMessage,
  compactionSummary,
  event,
  textRun,
  toolCall,
  toolResult,
  turnEnd,
  userMessage,
} from "../../../tools/reducer-fixtures/build.mjs";

// ---------------------------------------------------------------------------
// message text extraction
// ---------------------------------------------------------------------------

test("textOfContent handles strings, text blocks, reasoning and unknown blocks", () => {
  assert.equal(textOfContent("plain"), "plain");
  assert.equal(textOfContent([{ type: "text", text: "a" }, { type: "text", text: "b" }]), "ab");
  assert.equal(textOfContent([
    { type: "reasoning", text: "hidden" },
    { type: "tool-call", id: "c1", name: "bash", arguments: "{}" },
    { type: "text", text: "visible" },
  ]), "visible");
  assert.equal(textOfContent(null), "");
  assert.equal(textOfContent(42), "");
  assert.equal(textOfContent([null, 3, { type: "text" }, { type: "text", text: 7 }]), "");
});

test("extractUserText tolerates wrapper shapes and plain content", () => {
  assert.equal(extractUserText({ role: "user", content: [{ type: "text", text: "hi" }] }), "hi");
  assert.equal(extractUserText({ message: { content: [{ type: "text", text: "wrapped" }] } }), "wrapped");
  assert.equal(extractUserText({ content: "string content" }), "string content");
  assert.equal(extractUserText(undefined), "");
  assert.equal(extractUserText(null), "");
});

test("extractAssistantText falls back to the compact durable stream", () => {
  assert.equal(extractAssistantText({ message: { content: [{ type: "text", text: "direct" }] } }), "direct");
  assert.equal(extractAssistantText({ message: { content: [] }, stream: [textRun(0, 0, ["from ", "stream"])] }), "from stream");
  assert.equal(extractAssistantText({}), "");
});

test("assistant stream expansion covers text/reasoning/tool-call runs and raw chunks", () => {
  const chunks = expandAssistantStreamRecords([
    { type: "text-chunks", time0: 10, index: 0, dt: [1, 1], texts: ["a", "b"] },
    { type: "reasoning-chunks", time0: 12, index: 1, dt: [1], texts: ["think"] },
    { type: "tool-call-chunks", time0: 13, index: 2, dt: [1], id: "c1", name: "bash", args: ["{", "}"] },
    { type: "chunk", time: 14, chunk: { type: "usage", usage: { input: 1, output: 1 } } },
    "not-a-record",
  ]);
  assert.equal(chunks.length, 6);
  assert.deepEqual(chunks[0], { type: "text-delta", index: 0, text: "a" });
  assert.deepEqual(chunks[2], { type: "reasoning-delta", index: 1, text: "think" });
  assert.equal(chunks[4].type, "tool-call-delta");
  assert.equal(chunks[4].argumentsDelta, "}");
  assert.deepEqual(chunks[5], { type: "usage", usage: { input: 1, output: 1 } });
  assert.equal(assistantStreamText([textRun(0, 0, ["he", "llo"])]), "hello");
});

test("baselineTextBuffers honours nextIndex and de-duplicates block-end text", () => {
  const stream = [
    textRun(0, 0, ["one", "two", "three"]),
    { type: "chunk", time: 9, chunk: { type: "block-end", index: 0, block: { type: "text", text: "three" } } },
  ];
  assert.equal(baselineTextBuffers(stream, 2).text, "onetwo");
  // block-end whose text was already streamed is not appended twice.
  const buffers = createTextBuffers();
  for (const chunk of expandAssistantStreamRecords(stream)) applyChunkToBuffers(buffers, chunk);
  assert.equal(buffers.text, "onetwothree");
});

test("extractChunkDelta parses known deltas and ignores unknown chunks", () => {
  assert.deepEqual(extractChunkDelta({ type: "text-delta", index: 0, text: "x" }), { text: "x" });
  assert.deepEqual(extractChunkDelta({ type: "reasoning-delta", text: "r" }), { reasoning: "r" });
  assert.deepEqual(extractChunkDelta({ type: "text-delta", index: 0, text: "" }), {});
  assert.deepEqual(extractChunkDelta({ type: "block-start", index: 0, blockType: "text" }), {});
  assert.deepEqual(extractChunkDelta({ type: "block-end", index: 2, block: { type: "text", text: "done" } }), { blockEndText: "done", blockEndIndex: 2 });
  assert.deepEqual(extractChunkDelta({ type: "tool-call-delta", id: "c", argumentsDelta: "{}" }), {});
  assert.deepEqual(extractChunkDelta({ type: "future-chunk", payload: {} }), {});
  assert.deepEqual(extractChunkDelta(undefined), {});
  assert.deepEqual(extractChunkDelta("raw text"), { text: "raw text" });
  assert.deepEqual(extractChunkDelta({ type: "text", text: "loose" }), { text: "loose" });
});

// ---------------------------------------------------------------------------
// tool payloads
// ---------------------------------------------------------------------------

test("extractToolCall reads callId/name/arguments defensively", () => {
  assert.deepEqual(extractToolCall({ callId: "c1", name: "bash", arguments: '{"a":1}' }), {
    callId: "c1",
    toolName: "bash",
    argsText: '{"a":1}',
  });
  assert.deepEqual(extractToolCall({ callId: "c2", name: "x", input: { a: 1 } }), {
    callId: "c2",
    toolName: "x",
    argsText: '{"a":1}',
  });
  assert.deepEqual(extractToolCall({ toolName: "y" }), { callId: "", toolName: "y" });
  assert.deepEqual(extractToolCall(null), { callId: "", toolName: "" });
});

test("extractToolResult reads callId/isError/text and error fallbacks", () => {
  assert.deepEqual(extractToolResult({
    turn: 1,
    step: 1,
    message: { role: "tool", toolCallId: "c1", content: [{ type: "text", text: "ok" }] },
  }), { callId: "c1", resultText: "ok", isError: false });
  assert.deepEqual(extractToolResult({
    message: { role: "tool", toolCallId: "c2", isError: true, content: [] },
    error: { name: "EACCES", code: "EACCES", reason: "denied" },
  }), { callId: "c2", resultText: "denied", isError: true });
  assert.deepEqual(extractToolResult({ message: { source: { kind: "tool", callId: "c3" }, content: "text" } }), {
    callId: "c3",
    resultText: "text",
    isError: false,
  });
});

// ---------------------------------------------------------------------------
// surface / compaction / turn metadata
// ---------------------------------------------------------------------------

test("parseSurfaceOp accepts append/replace and rejects malformed values", () => {
  assert.deepEqual(parseSurfaceOp("append"), { kind: "append" });
  assert.deepEqual(parseSurfaceOp({ op: "replace", startSeq: 2, endSeq: 10 }), { kind: "replace", startSeq: 2, endSeq: 10 });
  assert.deepEqual(parseSurfaceOp({ op: "replace", startSeq: 2 }), { kind: "unknown" });
  assert.deepEqual(parseSurfaceOp(undefined), { kind: "unknown" });
  assert.deepEqual(parseSurfaceOp("replace"), { kind: "unknown" });
});

test("readSourceEventSeqs keeps only numeric seqs", () => {
  assert.deepEqual(readSourceEventSeqs({ type: "x", seq: 1, data: {}, sourceEventSeqs: [1, "2", 3, -1] }), [1, 3]);
  assert.deepEqual(readSourceEventSeqs({ type: "x", seq: 1, data: {} }), []);
});

test("isCompactCheckpointMessage and compaction summary parsing", () => {
  assert.equal(isCompactCheckpointMessage({ message: { source: { kind: "compact-checkpoint", compactionId: "cmp" } } }), true);
  assert.equal(isCompactCheckpointMessage({ source: { kind: "user" } }), false);
  assert.equal(isCompactCheckpointMessage(null), false);
  const info = extractCompactionSummary(compactionSummary(5, 0, {
    text: "the summary",
    shadowedSeqs: [1, 2, "3"],
  }).data);
  assert.equal(info.text, "the summary");
  assert.deepEqual(info.shadowedSeqs, [1, 2]);
});

test("isHumanUserMessage only accepts human utterances, not injected model context", () => {
  const data = (kind) => ({ role: "user", content: [{ type: "text", text: "x" }], source: kind === undefined ? undefined : { kind } });
  assert.equal(isHumanUserMessage(data("user")), true);
  assert.equal(isHumanUserMessage(data("user-question-reply")), true);
  for (const kind of ["agent-instructions", "runtime-context", "skill-catalog", "time-context", "session-reference", "cron", "goal", "compact-checkpoint"]) {
    assert.equal(isHumanUserMessage(data(kind)), false, kind + " must not render as a chat row");
  }
  assert.equal(isHumanUserMessage({ message: { source: { kind: "user" } } }), true);
  assert.equal(isHumanUserMessage({ content: [{ type: "text", text: "no source" }] }), false);
  assert.equal(isHumanUserMessage(null), false);
});

test("extractTurnEndNotice renders useful failures only", () => {
  assert.equal(extractTurnEndNotice({ turn: 1, reason: { kind: "completed" } }), undefined);
  assert.equal(extractTurnEndNotice({ turn: 1, reason: { kind: "forked" } }), undefined);
  assert.deepEqual(extractTurnEndNotice({ turn: 1, reason: { kind: "aborted", reason: { kind: "user" } } }), {
    text: "Turn stopped by user",
    severity: "info",
  });
  const failure = extractTurnEndNotice(turnEnd(9, 0, 2, { kind: "error", error: { message: "boom", code: "UNKNOWN" } }).data);
  assert.equal(failure.severity, "warn");
  assert.match(failure.text, /boom/);
});

// ---------------------------------------------------------------------------
// truncation / misc
// ---------------------------------------------------------------------------

test("truncation flags and bridge marker detection", () => {
  assert.equal(hasTruncationFlag(userMessage(1, 0, "x")), false);
  assert.equal(hasTruncationFlag(event("x", 1, 0, {}, { truncated: true })), true);
  assert.equal(hasTruncationFlag(event("x", 1, 0, {}, { __truncated: true })), true);
  assert.equal(hasTruncationFlag(event("x", 1, 0, {}, { originalBytes: 100 })), true);
  assert.equal(hasTruncationFlag(userMessage(1, 0, "x"), true), true);
  assert.equal(hasTruncationMarker("abc" + TRUNCATION_MARKER), true);
  assert.equal(hasTruncationMarker("abc"), false);
});

test("isSilentEventType covers DSH log-only metadata and plugin records", () => {
  assert.equal(isSilentEventType("request/header"), true);
  assert.equal(isSilentEventType("compaction/summary"), true);
  assert.equal(isSilentEventType("turn/start"), true);
  assert.equal(isSilentEventType("plugin:any-experiment"), true);
  assert.equal(isSilentEventType("user/message"), false);
  assert.equal(isSilentEventType("future/new-event"), false);
});

test("helpers never throw on hostile values", () => {
  const cyclic = { a: 1 };
  cyclic.self = cyclic;
  assert.equal(safeJson(cyclic), "");
  assert.equal(safeJson(10n), "");
  assert.equal(asRecord(null), undefined);
  assert.equal(asRecord([]), undefined);
  assert.equal(asNonNegativeInt(Number.NaN), undefined);
  assert.equal(asNonNegativeInt(-1), undefined);
  for (const value of [undefined, null, 0, "x", [], [{}], { type: "text", text: null }]) {
    assert.doesNotThrow(() => textOfContent(value));
    assert.doesNotThrow(() => extractUserText(value));
    assert.doesNotThrow(() => extractAssistantText(value));
    assert.doesNotThrow(() => extractToolResult(value));
    assert.doesNotThrow(() => expandAssistantStreamRecords(value));
  }
  // Truncated event payload as produced by the bridge (already truncated fields).
  const truncatedUser = userMessage(2, 0, "tail" + TRUNCATION_MARKER);
  assert.match(extractUserText(truncatedUser.data), /truncated/);
});

test("extractUserAttachments reads admitted image/file refs and tolerates junk", () => {
  const data = {
    message: {
      content: [
        { type: "text", text: "look" },
        {
          type: "image",
          attachment: { attachmentId: "sha256:abc", mediaType: "image/png", bytes: 70, width: 1, height: 1, name: "shot.png" },
        },
        { type: "file", attachment: { attachmentId: "sha256:def", name: "notes.txt", bytes: 2048 } },
        { type: "image" },
        { type: "file", attachment: { name: 7, bytes: -1 } },
        { type: "reasoning", text: "hidden" },
      ],
    },
  };
  const attachments = extractUserAttachments(data);
  assert.equal(attachments.length, 3, JSON.stringify(attachments));
  assert.deepEqual(attachments[0], { kind: "image", name: "shot.png", mediaType: "image/png", bytes: 70, width: 1, height: 1 });
  assert.deepEqual(attachments[1], { kind: "file", name: "notes.txt", bytes: 2048 });
  assert.deepEqual(attachments[2], { kind: "file", name: "文件" });
  for (const value of [undefined, null, {}, [], { content: "plain" }, { message: { content: [null, 3] } }]) {
    assert.doesNotThrow(() => extractUserAttachments(value));
    assert.deepEqual(extractUserAttachments(value), []);
  }
});
