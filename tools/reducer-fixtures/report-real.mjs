#!/usr/bin/env node
/**
 * Real-session (or any fixture) analysis report for the chat reducer (S29).
 *
 * Goes beyond pass/fail parity: replays each fixture step-by-step and reports
 * the facts the Lead needs to trust the S29 acceptance run on real captures:
 * - assistant stream continuity (revision dense, chunk index dense,
 *   end.index == chunk count) and observed chunk-type vocabulary;
 * - streamed text vs durable assistant/message text (no loss / no duplication);
 * - durable settlement vs `end` arrival order per attempt;
 * - tool call/result pairing and long-text/truncation observations;
 * - compaction `shadowedSeqs` / replacement `sourceEventSeqs` consistency;
 * - unknown event types, turn/end reason kinds, resync count, window bounds.
 *
 * Usage:
 *   node tools/reducer-fixtures/report-real.mjs tools/reducer-fixtures/real
 *   node tools/reducer-fixtures/report-real.mjs <fixture.json>...
 */
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createChatReducer } from "../../apps/mobile/src/chat/index.ts";
import {
  TRUNCATION_MARKER,
  extractAssistantText,
  extractChunkDelta,
  extractToolCall,
  extractToolResult,
  expandAssistantStreamRecords,
} from "../../apps/mobile/src/chat/index.ts";
import {
  asArray,
  asRecord,
  extractTurnEndNotice,
  hasTruncationFlag,
  hasTruncationMarker,
  isSilentEventType,
  parseSurfaceOp,
  readSourceEventSeqs,
} from "../../apps/mobile/src/chat/parse.ts";
import { listFixtures, loadFixture } from "./replay.mjs";

const CHUNK_TYPES = new Map();
const RENDER_EVENT_TYPES = new Set([
  "user/message",
  "assistant/message",
  "tool/call",
  "tool/result",
  "turn/start",
  "turn/end",
  "step/start",
  "step/end",
  "assistant/attempt",
  "compaction/summary",
]);

function bump(map, key) {
  map.set(key, (map.get(key) ?? 0) + 1);
}

/** Count non-overlapping occurrences without regex escaping hazards. */
function countOccurrences(haystack, needle) {
  if (needle === "") return 0;
  let count = 0;
  let index = 0;
  for (;;) {
    const found = haystack.indexOf(needle, index);
    if (found < 0) break;
    count += 1;
    index = found + needle.length;
  }
  return count;
}

function collectStrings(value, sink) {
  if (typeof value === "string") {
    sink.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, sink);
    return;
  }
  const record = asRecord(value);
  if (record !== undefined) for (const item of Object.values(record)) collectStrings(item, sink);
}

/** Stream-continuity validator mirroring the official transport rules. */
class StreamValidator {
  constructor(label) {
    this.label = label;
    this.revision = 0;
    this.attempts = new Map();
    this.frames = 0;
    this.problems = [];
  }
  rebaseline(revision) {
    this.revision = revision;
    this.attempts.clear();
  }
  accept(frame) {
    this.frames += 1;
    const type = frame?.type;
    const attemptId = frame?.attemptId;
    const revision = frame?.revision;
    if (typeof revision !== "number" || revision !== this.revision + 1) {
      this.problems.push("revision expected " + (this.revision + 1) + " got " + String(revision) + " for " + String(attemptId));
      this.revision = typeof revision === "number" ? revision : this.revision;
    } else {
      this.revision = revision;
    }
    if (type === "start") {
      this.attempts.set(attemptId, { chunks: 0, text: "", reasoning: "", startedAfterSeq: frame.startedAfterSeq, turn: frame.turn, step: frame.step });
      return;
    }
    const attempt = this.attempts.get(attemptId);
    if (type === "chunk") {
      if (attempt === undefined) {
        this.problems.push("chunk before start for " + String(attemptId));
        return;
      }
      if (frame.index !== attempt.chunks) this.problems.push("chunk index expected " + attempt.chunks + " got " + frame.index + " for " + String(attemptId));
      attempt.chunks += 1;
      const delta = extractChunkDelta(frame.chunk);
      if (delta.text !== undefined) attempt.text += delta.text;
      if (delta.reasoning !== undefined) attempt.reasoning += delta.reasoning;
      const chunkType = asRecord(frame.chunk)?.type ?? typeof frame.chunk;
      bump(CHUNK_TYPES, String(chunkType));
      return;
    }
    if (type === "end") {
      if (attempt === undefined) this.problems.push("end before start for " + String(attemptId));
      else if (frame.index !== attempt.chunks) this.problems.push("end.index expected " + attempt.chunks + " got " + frame.index + " for " + String(attemptId));
      if (attempt !== undefined) this.attempts.set(attemptId, { ...attempt, end: frame.outcome });
      return;
    }
    this.problems.push("unknown assistant frame type " + String(type));
  }
}

function analyzeFixture(fixture, file) {
  const sessionId = typeof fixture.sessionId === "string" ? fixture.sessionId : "s_real";
  const reducer = createChatReducer(sessionId);
  const report = {
    file,
    scenario: fixture.scenario ?? null,
    steps: fixture.steps.length,
    stepKinds: { snapshot: 0, event: 0, assistant: 0, history: 0 },
    snapshots: [],
    validators: [],
    framesByType: new Map(),
    endOutcomes: new Map(),
    settlementOrder: [],
    durableAssistant: [],
    streamedAttempts: [],
    toolCalls: [],
    toolResults: [],
    eventTypes: new Map(),
    unknownEvents: [],
    turnEndReasons: new Map(),
    notices: [],
    truncation: { frameFlags: 0, markerEvents: 0, markerOccurrences: 0, truncatedItems: 0 },
    compaction: { summaries: 0, checkpoints: 0, replaces: 0, consistency: [] },
    assistantItemsAfterReplay: 0,
    streamedTexts: [],
    items: [],
    state: null,
  };

  // Track durable settlement seqs by position for arrival-order checks.
  const durablePositions = new Map(); // seq -> step index
  fixture.steps.forEach((step, index) => {
    if (step.kind === "event" && typeof step.event?.seq === "number") durablePositions.set(step.event.seq, index);
  });

  let validator = new StreamValidator("before-first-snapshot");
  let snapshotCount = 0;
  const pendingSettlements = []; // per attempt end waiting for durable position

  fixture.steps.forEach((step, index) => {
    report.stepKinds[step.kind] = (report.stepKinds[step.kind] ?? 0) + 1;
    if (step.kind === "snapshot") {
      snapshotCount += 1;
      const snapshot = step.snapshot ?? {};
      const baseline = asRecord(snapshot.assistantStream);
      const revision = typeof baseline?.revision === "number" ? baseline.revision : 0;
      const opening = baseline === undefined ? undefined : asRecord(baseline.activeAttempt);
      const active = opening === undefined ? null : {
        attemptId: opening.attemptId,
        startedAfterSeq: opening.startedAfterSeq,
        turn: opening.turn,
        step: opening.step,
        nextIndex: opening.nextIndex,
        streamRecords: Array.isArray(opening.stream) ? opening.stream.length : 0,
      };
      report.snapshots.push({
        index,
        cursor: snapshot.cursor,
        records: Array.isArray(snapshot.records) ? snapshot.records.length : 0,
        hasMore: snapshot.hasMore === true,
        baselineRevision: revision,
        activeAttempt: active,
      });
      reducer.applySnapshot(snapshot, typeof step.sessionId === "string" ? step.sessionId : sessionId);
      // Fresh subscription generation: validate from the new baseline. A live
      // attempt in the snapshot has no `start` frame on the new subscription,
      // so seed its dense chunk count from `nextIndex` before validating frames.
      validator = new StreamValidator("snapshot#" + snapshotCount);
      validator.rebaseline(revision);
      report.validators.push(validator);
      if (active !== null) {
        const baselineChunks = expandAssistantStreamRecords(opening.stream).slice(0, active.nextIndex);
        let baselineText = "";
        let baselineReasoning = "";
        for (const chunk of baselineChunks) {
          const delta = extractChunkDelta(chunk);
          if (delta.text !== undefined) baselineText += delta.text;
          if (delta.reasoning !== undefined) baselineReasoning += delta.reasoning;
        }
        validator.attempts.set(active.attemptId, {
          chunks: active.nextIndex,
          text: baselineText,
          reasoning: baselineReasoning,
          startedAfterSeq: active.startedAfterSeq,
          turn: active.turn,
          step: active.step,
        });
        report.streamedAttempts.push({
          attemptId: active.attemptId,
          source: "baseline",
          nextIndex: active.nextIndex,
          expandedChunks: baselineChunks.length,
          text: baselineText,
          textChars: baselineText.length,
          reasoningChars: baselineReasoning.length,
        });
      }
      return;
    }
    if (step.kind === "assistant") {
      const frame = step.frame;
      const type = String(frame?.type);
      bump(report.framesByType, type);
      const attemptBefore = validator.attempts.get(frame?.attemptId);
      if (type === "end") {
        const outcome = asRecord(frame?.outcome);
        const kind = String(outcome?.kind);
        bump(report.endOutcomes, kind);
        const eventSeq = typeof outcome?.seq === "number" ? outcome.seq : undefined;
        const durablePosition = eventSeq === undefined ? undefined : durablePositions.get(eventSeq);
        report.settlementOrder.push({
          attemptId: frame.attemptId,
          kind,
          eventType: outcome?.eventType,
          seq: eventSeq,
          endStepIndex: index,
          durableStepIndex: durablePosition ?? null,
          order: durablePosition === undefined ? "durable-missing" : durablePosition < index ? "durable-before-end" : "end-before-durable",
        });
        if (attemptBefore !== undefined) {
          report.streamedAttempts.push({
            attemptId: frame.attemptId,
            source: "live",
            turn: frame.turn ?? attemptBefore.turn,
            step: frame.step ?? attemptBefore.step,
            chunks: attemptBefore.chunks,
            text: attemptBefore.text,
            textChars: attemptBefore.text.length,
            reasoningChars: attemptBefore.reasoning.length,
            endKind: kind,
            settlementSeq: eventSeq,
          });
        }
      }
      validator.accept(frame);
      reducer.applyAssistant(frame);
      return;
    }
    if (step.kind === "history") {
      reducer.prependHistory(step.page);
      return;
    }
    // event step
    const rawEvent = step.event;
    const eventType = String(rawEvent?.type);
    bump(report.eventTypes, eventType);
    if (step.truncated === true) report.truncation.frameFlags += 1;
    const strings = [];
    collectStrings(rawEvent, strings);
    let stepMarkerHits = 0;
    for (const text of strings) if (text.includes(TRUNCATION_MARKER)) stepMarkerHits += 1;
    if (stepMarkerHits > 0) {
      report.truncation.markerEvents += 1;
      report.truncation.markerOccurrences += stepMarkerHits;
    }
    // Same classification the reducer uses: silent DSH metadata vs unknown.
    if (!isSilentEventType(eventType) && !RENDER_EVENT_TYPES.has(eventType)) {
      report.unknownEvents.push({ type: eventType, seq: rawEvent?.seq, step: index });
    }
    if (eventType === "assistant/message") {
      const data = rawEvent.data;
      const text = extractAssistantText(data);
      const interrupted = asRecord(data)?.interrupted === true;
      report.durableAssistant.push({
        seq: rawEvent.seq,
        step: index,
        textChars: text.length,
        text,
        interrupted,
        surfaceOp: rawEvent.surfaceOp,
        turn: asRecord(data)?.turn,
        stepNo: asRecord(data)?.step,
      });
    }
    if (eventType === "tool/call") {
      const info = extractToolCall(rawEvent.data);
      report.toolCalls.push({ seq: rawEvent.seq, callId: info.callId, name: info.toolName, argsChars: info.argsText?.length ?? 0, argsHasMarker: hasTruncationMarker(info.argsText), step: index });
    }
    if (eventType === "tool/result") {
      const info = extractToolResult(rawEvent.data);
      report.toolResults.push({ seq: rawEvent.seq, callId: info.callId, isError: info.isError, resultChars: info.resultText.length, resultHasMarker: hasTruncationMarker(info.resultText), step: index });
    }
    if (eventType === "turn/end") {
      const reason = asRecord(asRecord(rawEvent.data)?.reason);
      bump(report.turnEndReasons, String(reason?.kind));
      const notice = extractTurnEndNotice(rawEvent.data);
      if (notice !== undefined) report.notices.push({ seq: rawEvent.seq, ...notice });
    }
    // Compaction bookkeeping (protocol §6.2.1 replace semantics).
    if (eventType === "compaction/summary") {
      report.compaction.summaries += 1;
      const data = asRecord(rawEvent.data) ?? {};
      const shadowed = asArray(data.shadowedSeqs) ?? [];
      report.compaction.consistency.push({
        seq: rawEvent.seq,
        shadowedSeqs: shadowed.length,
        shadowedRange: data.shadowedRange ?? null,
      });
    }
    const surface = parseSurfaceOp(rawEvent.surfaceOp);
    if (surface.kind === "replace") {
      report.compaction.replaces += 1;
      const replacement = asRecord(rawEvent.data);
      const message = asRecord(replacement?.message);
      const source = message === undefined ? asRecord(replacement?.source) : asRecord(message.source);
      report.compaction.checkpoints += source?.kind === "compact-checkpoint" ? 1 : 0;
      const sourceSeqs = new Set(readSourceEventSeqs(rawEvent));
      const min = Math.min(surface.startSeq, surface.endSeq);
      const max = Math.max(surface.startSeq, surface.endSeq);
      const inRange = fixture.steps
        .filter((candidate) => candidate.kind === "event")
        .map((candidate) => candidate.event.seq)
        .filter((seq) => typeof seq === "number" && seq >= min && seq <= max);
      report.compaction.consistency.push({
        seq: rawEvent.seq,
        replacementType: eventType,
        startSeq: surface.startSeq,
        endSeq: surface.endSeq,
        sourceEventSeqs: sourceSeqs.size,
        rangeEventsObserved: inRange.length,
        rangeCoveredBySourceSeqs: inRange.every((seq) => sourceSeqs.has(seq)),
      });
    }
    if (hasTruncationFlag(rawEvent, step.truncated === true)) {
      if (step.truncated !== true) report.truncation.frameFlags += 1;
    }
    reducer.applyEvent(rawEvent, step.truncated === true || step.originalBytes !== undefined
      ? { truncated: step.truncated === true, ...(step.originalBytes === undefined ? {} : { originalBytes: step.originalBytes }) }
      : undefined);
  });

  const state = reducer.getState();
  report.items = state.items.map((item) => ({
    kind: item.kind,
    seq: item.seq,
    ...(item.kind === "tool" ? { callId: item.callId, status: item.status, resultChars: item.resultText?.length ?? 0 } : {}),
    ...("text" in item ? { textChars: item.text.length, text: item.text.length <= 400 ? item.text : item.text.slice(0, 400) + "…" } : {}),
    ...(item.truncated === true ? { truncated: true } : {}),
  }));
  report.assistantItemsAfterReplay = state.items.filter((item) => item.kind === "assistant").length;
  report.truncation.truncatedItems = state.items.filter((item) => item.truncated === true).length;
  report.state = {
    lastSeq: state.lastSeq,
    cursor: state.cursor,
    hasMore: state.hasMore,
    resyncRequired: state.resyncRequired,
    truncatedEvents: state.truncatedEvents,
    unknownEvents: state.unknownEvents,
    streaming: state.streaming === undefined ? null : { attemptId: state.streaming.attemptId, nextIndex: state.streaming.nextIndex, textChars: state.streaming.text.length, retainedUntilStepEnd: state.streaming.retainedUntilStepEnd === true, pendingSettlement: state.streaming.pendingSettlement ?? null },
    items: { user: 0, assistant: 0, tool: 0, notice: 0, unknown: 0 },
  };
  for (const item of state.items) report.state.items[item.kind] += 1;

  // Text parity: streamed attempt text vs its durable settlement message.
  report.textParity = [];
  const attemptsById = new Map();
  for (const attempt of report.streamedAttempts) if (attempt.attemptId !== undefined) attemptsById.set(attempt.attemptId, attempt);
  for (const settlement of report.settlementOrder) {
    if (settlement.kind !== "committed" || settlement.eventType !== "assistant/message") continue;
    const attempt = attemptsById.get(settlement.attemptId);
    const durable = report.durableAssistant.find((entry) => entry.seq === settlement.seq);
    if (attempt === undefined || durable === undefined) {
      report.textParity.push({ attemptId: settlement.attemptId, seq: settlement.seq, status: "missing-input" });
      continue;
    }
    const streamed = attempt.text ?? "";
    const expected = durable.text;
    const occurrences = countOccurrences(streamed, expected);
    report.textParity.push({
      attemptId: settlement.attemptId,
      seq: settlement.seq,
      streamedChars: streamed.length,
      durableChars: expected.length,
      occurrences: expected === "" ? 0 : occurrences,
      noLoss: expected === "" || occurrences >= 1,
      noDuplication: expected === "" || occurrences === 1,
      streamedIsDurable: streamed === expected,
      compatible: expected === "" || (occurrences === 1 && streamed.startsWith(expected)),
    });
  }

  // Serialize maps and validators, then return.
  report.framesByType = Object.fromEntries(report.framesByType);
  report.endOutcomes = Object.fromEntries(report.endOutcomes);
  report.eventTypes = Object.fromEntries(report.eventTypes);
  report.turnEndReasons = Object.fromEntries(report.turnEndReasons);
  report.validators = report.validators.map((entry) => ({ label: entry.label, frames: entry.frames, problems: entry.problems }));
  report.streamedTexts = report.streamedAttempts.map((attempt) => ({
    attemptId: attempt.attemptId,
    source: attempt.source,
    textChars: attempt.textChars ?? attempt.baselineTextChars ?? 0,
    text: (attempt.text ?? attempt.baselineText ?? "").slice(0, 400),
  }));
  return report;
}

async function main(argv) {
  const targets = argv.slice(2).filter((arg) => !arg.startsWith("--"));
  const files = [];
  for (const target of targets) {
    if (target.endsWith(".json")) files.push(target);
    else files.push(...await listFixtures(target));
  }
  if (files.length === 0) {
    console.error("usage: node tools/reducer-fixtures/report-real.mjs <fixture.json|directory>...");
    process.exitCode = 2;
    return;
  }
  const reports = [];
  for (const file of files) {
    const fixture = await loadFixture(file);
    const report = analyzeFixture(fixture, file.replaceAll("\\", "/"));
    reports.push(report);
    printHuman(report);
  }
  console.log("\n=== JSON report ===");
  console.log(JSON.stringify(reports, null, 2));
}

function printHuman(report) {
  console.log("\n# " + report.file + " (" + report.scenario + ")");
  console.log("steps:", JSON.stringify(report.stepKinds));
  console.log("snapshots:", JSON.stringify(report.snapshots));
  console.log("assistant frames:", JSON.stringify(report.framesByType), "end outcomes:", JSON.stringify(report.endOutcomes));
  for (const validator of report.validators) {
    console.log("stream continuity [" + validator.label + "]: frames=" + validator.frames + " problems=" + JSON.stringify(validator.problems));
  }
  console.log("chunk types:", JSON.stringify(Object.fromEntries(CHUNK_TYPES)));
  console.log("settlement order:", JSON.stringify(report.settlementOrder));
  console.log("text parity:", JSON.stringify(report.textParity));
  console.log("streamed attempts:", JSON.stringify(report.streamedAttempts));
  console.log("tool calls:", JSON.stringify(report.toolCalls));
  console.log("tool results:", JSON.stringify(report.toolResults));
  console.log("truncation:", JSON.stringify(report.truncation));
  console.log("compaction:", JSON.stringify(report.compaction));
  console.log("event types:", JSON.stringify(report.eventTypes));
  console.log("turn/end reasons:", JSON.stringify(report.turnEndReasons), "notices:", JSON.stringify(report.notices));
  console.log("unknown events:", JSON.stringify(report.unknownEvents));
  console.log("state:", JSON.stringify(report.state));
  console.log("items:", JSON.stringify(report.items));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main(process.argv);
}
