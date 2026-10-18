#!/usr/bin/env node
/**
 * Regenerate the synthetic reducer fixtures in `samples/`.
 *
 * These fixtures are deterministic and committed; they exercise the S29
 * acceptance scenarios without a live DSH session (protocol §6.2.1 P2 cases):
 * - r1 reconnect mid-stream (snapshot + assistantStream baseline rebuild);
 * - compaction surface replace (shadowed range removed, checkpoint notice);
 * - tool/call + tool/result pairing incl. failure;
 * - unknown event placeholder + truncation markers;
 * - committed settlement retained until step/end;
 * - abandoned assistant attempt dropped immediately;
 * - history prepend dedupe across overlapping pages.
 *
 * Usage: node tools/reducer-fixtures/generate-samples.mjs
 * (Writes only under tools/reducer-fixtures/samples/.)
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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
} from "./build.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const samplesDirectory = join(here, "samples");
const SCHEMA = "dsh-mobile/reducer-fixture@1";

/** Small helper: fixture envelope. */
function fixture(name, steps, extra = {}) {
  return { schema: SCHEMA, scenario: name, ...extra, steps };
}

const fixtures = {};

// ---------------------------------------------------------------------------
// r1: reconnect mid-stream, snapshot baseline rebuild, committed settlement
// ---------------------------------------------------------------------------
{
  const sessionId = "s_r1";
  const records = [
    turnStart(1, 100, 1),
    userMessage(2, 110, "first question"),
    stepStart(3, 120, 1, 1),
    assistantMessage(4, 130, "first answer", { turn: 1, step: 1 }),
    stepEnd(5, 140, 1, 1),
    turnEnd(6, 150, 1),
    turnStart(7, 160, 2),
    userMessage(8, 170, "please stream"),
    stepStart(9, 180, 2, 1),
    event("request/header", 10, 190, { header: { config: {} }, reason: "initial" }),
  ];
  const steps = [
    { kind: "snapshot", sessionId, snapshot: snapshot({ cursor: 10, records, hasMore: true, assistantStream: assistantBaseline(0) }) },
    { kind: "assistant", frame: assistantStart({ attemptId: "a_r1", revision: 1, startedAfterSeq: 10, turn: 2, step: 1 }) },
    { kind: "assistant", frame: assistantChunk({ attemptId: "a_r1", revision: 2, index: 0, time: 200, text: "Hel" }) },
    { kind: "assistant", frame: assistantChunk({ attemptId: "a_r1", revision: 3, index: 1, time: 210, text: "lo" }) },
    // Disconnect + re-subscribe: the new snapshot carries the assistant baseline.
    {
      kind: "snapshot",
      sessionId,
      snapshot: snapshot({
        cursor: 10,
        records,
        hasMore: true,
        assistantStream: assistantBaseline(3, {
          attemptId: "a_r1",
          startedAfterSeq: 10,
          turn: 2,
          step: 1,
          nextIndex: 2,
          stream: [textRun(200, 0, ["Hel", "lo"])],
        }),
      }),
    },
    { kind: "assistant", frame: assistantChunk({ attemptId: "a_r1", revision: 4, index: 2, time: 220, text: " world" }) },
    { kind: "event", event: assistantMessage(11, 230, "Hello world", { turn: 2, step: 1 }) },
    { kind: "assistant", frame: assistantEnd({ attemptId: "a_r1", revision: 5, index: 3, outcome: { kind: "committed", eventType: "assistant/message", seq: 11 } }) },
    { kind: "event", event: stepEnd(12, 240, 2, 1) },
    { kind: "event", event: turnEnd(13, 250, 2) },
  ];
  fixtures["r1-reconnect-mid-stream.json"] = fixture("r1-reconnect-mid-stream", steps, {
    sessionId,
    source: { kind: "synthetic", notes: "snapshot+assistant baseline rebuild, no duplicate/lost final message" },
    expect: {
      assistantMessages: 2,
      assistantItems: 2,
      assistantFrames: 5,
      toolCalls: { calls: 0, results: 0, paired: 0 },
      unknownEvents: 0,
      truncatedEvents: 0,
      resyncRequired: 0,
      finalItems: [
        { kind: "user", seq: 2 },
        { kind: "assistant", seq: 4 },
        { kind: "user", seq: 8 },
        { kind: "assistant", seq: 11 },
      ],
    },
  });
}

// ---------------------------------------------------------------------------
// compaction: surfaceOp.replace removes the shadowed range, checkpoint notice
// ---------------------------------------------------------------------------
{
  const sessionId = "s_compaction";
  const shadowedSeqs = [2, 4, 8, 10];
  const records = [
    turnStart(1, 100, 1),
    userMessage(2, 110, "old question"),
    stepStart(3, 120, 1, 1),
    assistantMessage(4, 130, "old answer", { turn: 1, step: 1 }),
    stepEnd(5, 140, 1, 1),
    turnEnd(6, 150, 1),
    turnStart(7, 160, 2),
    userMessage(8, 170, "second question"),
    stepStart(9, 180, 2, 1),
    assistantMessage(10, 190, "second answer", { turn: 2, step: 1 }),
    stepEnd(11, 200, 2, 1),
    turnEnd(12, 210, 2),
    event("compaction/start", 13, 220, { compactionId: "cmp_1", turn: null }),
    compactionSummary(14, 230, {
      compactionId: "cmp_1",
      text: "Summary of earlier conversation",
      shadowedRange: { start: 2, end: 10 },
      shadowedSeqs,
    }),
    compactionCheckpointMessage(15, 240, {
      compactionId: "cmp_1",
      startSeq: 2,
      endSeq: 10,
      shadowedSeqs,
      sourceEventSeqs: [13, 14, ...shadowedSeqs],
    }),
    event("compaction/end", 16, 250, { compactionId: "cmp_1", turn: null }),
    turnStart(17, 260, 3),
    userMessage(18, 270, "after compaction"),
    stepStart(19, 280, 3, 1),
    assistantMessage(20, 290, "reply after compaction", { turn: 3, step: 1 }),
  ];
  const steps = [
    { kind: "snapshot", sessionId, snapshot: snapshot({ cursor: 20, records, hasMore: false }) },
  ];
  fixtures["compaction-replace.json"] = fixture("compaction-replace", steps, {
    sessionId,
    source: { kind: "synthetic", notes: "surfaceOp.replace deletes shadowed surface range then inserts checkpoint node" },
    expect: {
      assistantMessages: 3,
      assistantItems: 1,
      toolCalls: { calls: 0, results: 0, paired: 0 },
      unknownEvents: 0,
      truncatedEvents: 0,
      resyncRequired: 0,
      finalItems: [
        { kind: "notice", seq: 15 },
        { kind: "user", seq: 18 },
        { kind: "assistant", seq: 20 },
      ],
    },
  });
}

// ---------------------------------------------------------------------------
// tools + unknown + truncation
// ---------------------------------------------------------------------------
{
  const sessionId = "s_tools";
  const records = [
    turnStart(1, 100, 1),
    userMessage(2, 110, "run the tests"),
    stepStart(3, 120, 1, 1),
    toolCall(4, 130, { callId: "call_1", name: "bash", arguments: '{"command":"pnpm test"}' }),
    toolResult(5, 140, { callId: "call_1", text: "tests passed" }),
    toolCall(6, 150, { callId: "call_2", name: "read_file", arguments: '{"path":"/etc/shadow"}' }),
    toolResult(7, 160, {
      callId: "call_2",
      text: "",
      isError: true,
      content: [{ type: "text", text: "permission denied" }],
      error: { name: "EACCES", code: "EACCES", reason: "permission denied" },
    }),
    assistantMessage(8, 170, "done", { turn: 1, step: 1 }),
    stepEnd(9, 180, 1, 1),
  ];
  const steps = [
    { kind: "snapshot", sessionId, snapshot: snapshot({ cursor: 9, records, hasMore: false }) },
    // Unknown event type from a newer harness: placeholder row, never dropped.
    { kind: "event", event: event("future/telemetry", 10, 190, { payload: { any: "shape" } }) },
    // Long leaves are truncated by the bridge; the event frame carries the flag.
    {
      kind: "event",
      event: userMessage(11, 200, "very long prompt " + "x".repeat(40) + "…[truncated]"),
      truncated: true,
      originalBytes: 1048577,
    },
    { kind: "event", event: turnEnd(12, 210, 1) },
  ];
  fixtures["tools-unknown-truncated.json"] = fixture("tools-unknown-truncated", steps, {
    sessionId,
    source: { kind: "synthetic", notes: "tool pairing by callId, unknown placeholder, truncation flag" },
    expect: {
      assistantMessages: 1,
      assistantItems: 1,
      toolCalls: { calls: 2, results: 2, paired: 2 },
      unknownEvents: 1,
      truncatedEvents: 1,
      resyncRequired: 0,
      finalItems: [
        { kind: "user", seq: 2 },
        { kind: "tool", seq: 4 },
        { kind: "tool", seq: 6 },
        { kind: "assistant", seq: 8 },
        { kind: "unknown", seq: 10 },
        { kind: "user", seq: 11 },
      ],
    },
  });
}

// ---------------------------------------------------------------------------
// committed settlement: durable message before end, retained until step/end
// ---------------------------------------------------------------------------
{
  const sessionId = "s_committed";
  const records = [
    turnStart(1, 100, 1),
    userMessage(2, 110, "go"),
    stepStart(3, 120, 1, 1),
  ];
  const steps = [
    { kind: "snapshot", sessionId, snapshot: snapshot({ cursor: 3, records, hasMore: false, assistantStream: assistantBaseline(0) }) },
    { kind: "assistant", frame: assistantStart({ attemptId: "a_commit", revision: 1, startedAfterSeq: 3, turn: 1, step: 1 }) },
    { kind: "assistant", frame: assistantChunk({ attemptId: "a_commit", revision: 2, index: 0, time: 130, text: "final " }) },
    { kind: "assistant", frame: assistantChunk({ attemptId: "a_commit", revision: 3, index: 1, time: 140, text: "answer" }) },
    // Durable settlement arrives before `end` (staged, then released by end).
    { kind: "event", event: assistantMessage(4, 150, "final answer", { turn: 1, step: 1 }) },
    { kind: "assistant", frame: assistantEnd({ attemptId: "a_commit", revision: 4, index: 2, outcome: { kind: "committed", eventType: "assistant/message", seq: 4 } }) },
    { kind: "event", event: stepEnd(5, 160, 1, 1) },
    { kind: "event", event: turnEnd(6, 170, 1) },
  ];
  fixtures["assistant-committed-retained.json"] = fixture("assistant-committed-retained", steps, {
    sessionId,
    source: { kind: "synthetic", notes: "durable-before-end staging; successful row retired only by step/end" },
    expect: {
      assistantMessages: 1,
      assistantItems: 1,
      assistantFrames: 4,
      toolCalls: { calls: 0, results: 0, paired: 0 },
      unknownEvents: 0,
      truncatedEvents: 0,
      resyncRequired: 0,
      finalItems: [
        { kind: "user", seq: 2 },
        { kind: "assistant", seq: 4 },
      ],
    },
  });
}

// ---------------------------------------------------------------------------
// abandoned assistant attempt
// ---------------------------------------------------------------------------
{
  const sessionId = "s_abandoned";
  const records = [
    turnStart(1, 100, 1),
    userMessage(2, 110, "hello"),
    stepStart(3, 120, 1, 1),
  ];
  const steps = [
    { kind: "snapshot", sessionId, snapshot: snapshot({ cursor: 3, records, hasMore: false, assistantStream: assistantBaseline(0) }) },
    { kind: "assistant", frame: assistantStart({ attemptId: "a_abandon", revision: 1, startedAfterSeq: 3, turn: 1, step: 1 }) },
    { kind: "assistant", frame: assistantChunk({ attemptId: "a_abandon", revision: 2, index: 0, time: 130, text: "partial that must not become a message" }) },
    { kind: "assistant", frame: assistantEnd({ attemptId: "a_abandon", revision: 3, index: 1, outcome: { kind: "abandoned" } }) },
  ];
  fixtures["assistant-abandoned.json"] = fixture("assistant-abandoned", steps, {
    sessionId,
    source: { kind: "synthetic", notes: "abandoned attempt is dropped immediately; no durable row" },
    expect: {
      assistantMessages: 0,
      assistantItems: 0,
      assistantFrames: 3,
      toolCalls: { calls: 0, results: 0, paired: 0 },
      unknownEvents: 0,
      truncatedEvents: 0,
      resyncRequired: 0,
      finalItems: [{ kind: "user", seq: 2 }],
    },
  });
}

// ---------------------------------------------------------------------------
// history prepend with overlapping pages (dedupe by seq)
// ---------------------------------------------------------------------------
{
  const sessionId = "s_history";
  const mid = [
    userMessage(45, 450, "mid 45"),
    assistantMessage(46, 460, "mid 46", { turn: 9, step: 1 }),
    userMessage(47, 470, "mid 47"),
    assistantMessage(48, 480, "mid 48", { turn: 10, step: 1 }),
    userMessage(49, 490, "mid 49"),
    assistantMessage(50, 500, "mid 50", { turn: 11, step: 1 }),
  ];
  const olderPage = [
    userMessage(40, 400, "old 40"),
    assistantMessage(41, 410, "old 41", { turn: 7, step: 1 }),
    userMessage(42, 420, "old 42"),
    assistantMessage(43, 430, "old 43", { turn: 8, step: 1 }),
    userMessage(44, 440, "old 44"),
  ];
  // Overlaps the loaded window (45..46) and the first page (41..44).
  const overlappingPage = [
    userMessage(38, 380, "older 38"),
    assistantMessage(39, 390, "older 39", { turn: 6, step: 1 }),
  ];
  const duplicatedTail = [
    assistantMessage(43, 430, "old 43", { turn: 8, step: 1 }),
    userMessage(44, 440, "old 44"),
    userMessage(45, 450, "mid 45"),
  ];
  const steps = [
    { kind: "snapshot", sessionId, snapshot: snapshot({ cursor: 50, records: mid, hasMore: true }) },
    { kind: "history", page: page(olderPage, true) },
    { kind: "history", page: page([...overlappingPage, ...duplicatedTail], false) },
  ];
  const expectedItems = [
    { kind: "user", seq: 38 },
    { kind: "assistant", seq: 39 },
    { kind: "user", seq: 40 },
    { kind: "assistant", seq: 41 },
    { kind: "user", seq: 42 },
    { kind: "assistant", seq: 43 },
    { kind: "user", seq: 44 },
    { kind: "user", seq: 45 },
    { kind: "assistant", seq: 46 },
    { kind: "user", seq: 47 },
    { kind: "assistant", seq: 48 },
    { kind: "user", seq: 49 },
    { kind: "assistant", seq: 50 },
  ];
  fixtures["history-prepend-dedupe.json"] = fixture("history-prepend-dedupe", steps, {
    sessionId,
    source: { kind: "synthetic", notes: "whole-page prepend; overlapping seqs are deduped, hasMore follows the last page" },
    expect: {
      assistantMessages: 6,
      assistantItems: 6,
      toolCalls: { calls: 0, results: 0, paired: 0 },
      unknownEvents: 0,
      truncatedEvents: 0,
      resyncRequired: 0,
      finalItems: expectedItems,
    },
  });
}

await mkdir(samplesDirectory, { recursive: true });
for (const [name, content] of Object.entries(fixtures)) {
  await writeFile(join(samplesDirectory, name), JSON.stringify(content, null, 2) + "\n", "utf8");
  console.log("wrote samples/" + name);
}
