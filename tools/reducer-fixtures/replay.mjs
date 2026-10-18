/**
 * Fixture replay + assertions for the chat reducer (S29).
 *
 * Fixture schema `dsh-mobile/reducer-fixture@1` (see README.md): one JSON file
 * with an ordered `steps` list. Each step is one of:
 *   {kind:'snapshot', sessionId?, snapshot}   → ChatReducer.applySnapshot
 *   {kind:'event', event, truncated?, originalBytes?} → applyEvent(event, meta)
 *   {kind:'assistant', frame}                  → applyAssistant(frame)
 *   {kind:'history', page}                     → prependHistory(page)
 *
 * Both the synthetic fixtures in `samples/` and the real session fixtures in
 * `real/` (owned by e2e-dev) use this schema. `real/` is read-only for the
 * reducer task.
 */
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { createChatReducer } from "../../apps/mobile/src/chat/index.ts";

/** Load one fixture JSON file. */
export async function loadFixture(path) {
  const text = await readFile(path, "utf8");
  const parsed = JSON.parse(text);
  validateFixture(parsed, path);
  return parsed;
}

/** List fixture files inside a directory (`*.json`, sorted). */
export async function listFixtures(directory) {
  let names;
  try {
    names = await readdir(directory);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => join(directory, name));
}

function validateFixture(fixture, source) {
  if (fixture === null || typeof fixture !== "object" || Array.isArray(fixture)) {
    throw new Error("fixture " + source + ": root must be an object");
  }
  if (fixture.schema !== "dsh-mobile/reducer-fixture@1") {
    throw new Error("fixture " + source + ": unsupported schema " + JSON.stringify(fixture.schema));
  }
  if (!Array.isArray(fixture.steps)) throw new Error("fixture " + source + ": steps must be an array");
  for (const [index, step] of fixture.steps.entries()) {
    if (step === null || typeof step !== "object") throw new Error("fixture " + source + ": step " + index + " must be an object");
    if (!["snapshot", "event", "assistant", "history"].includes(step.kind)) {
      throw new Error("fixture " + source + ": step " + index + " has unknown kind " + JSON.stringify(step.kind));
    }
  }
}

/** Event-frame metadata for one `event` step (mirrors EventFrame fields). */
export function eventMeta(step) {
  if (step === null || typeof step !== "object") return undefined;
  const meta = {};
  if (step.truncated === true) meta.truncated = true;
  if (typeof step.originalBytes === "number" && Number.isSafeInteger(step.originalBytes) && step.originalBytes >= 0) {
    meta.originalBytes = step.originalBytes;
  }
  return Object.keys(meta).length === 0 ? undefined : meta;
}

/**
 * Replay one fixture through a fresh reducer.
 * @returns {{ reducer, state, applied, rawEvents, rawAssistantMessages, toolCalls, toolResults }}
 */
export function replayFixture(fixture) {
  if (!Array.isArray(fixture?.steps)) throw new Error("fixture.steps must be an array");
  const sessionId = typeof fixture.sessionId === "string" ? fixture.sessionId : "s_fixture";
  const reducer = createChatReducer(sessionId);
  const applied = { snapshots: 0, events: 0, assistant: 0, history: 0 };
  const rawEvents = [];
  const rawAssistantMessages = [];
  const toolCalls = [];
  const toolResults = [];

  const verifyEventSeqs = [];
  for (const step of fixture.steps) {
    switch (step.kind) {
      case "snapshot": {
        const snapshotSessionId = typeof step.sessionId === "string" ? step.sessionId : sessionId;
        reducer.applySnapshot(step.snapshot, snapshotSessionId);
        applied.snapshots += 1;
        for (const record of step.snapshot?.records ?? []) {
          const rawEvent = record?.event ?? record;
          if (rawEvent !== undefined && typeof rawEvent === "object") {
            rawEvents.push(rawEvent);
            verifyEventSeqs.push(rawEvent.seq);
          }
        }
        break;
      }
      case "event": {
        reducer.applyEvent(step.event, eventMeta(step));
        applied.events += 1;
        rawEvents.push(step.event);
        verifyEventSeqs.push(step.event?.seq);
        break;
      }
      case "assistant": {
        reducer.applyAssistant(step.frame);
        applied.assistant += 1;
        break;
      }
      case "history": {
        reducer.prependHistory(step.page);
        applied.history += 1;
        for (const record of step.page?.records ?? []) {
          const rawEvent = record?.event ?? record;
          if (rawEvent !== undefined && typeof rawEvent === "object") {
            rawEvents.push(rawEvent);
            verifyEventSeqs.push(rawEvent.seq);
          }
        }
        break;
      }
      default:
        throw new Error("unknown fixture step kind " + JSON.stringify(step.kind));
    }
  }

  for (const rawEvent of rawEvents) {
    if (rawEvent.type === "assistant/message") rawAssistantMessages.push(rawEvent);
    if (rawEvent.type === "tool/call") toolCalls.push(rawEvent);
    if (rawEvent.type === "tool/result") toolResults.push(rawEvent);
  }

  return {
    reducer,
    state: reducer.getState(),
    applied,
    rawEvents,
    verifyEventSeqs,
    rawAssistantMessages,
    toolCalls,
    toolResults,
  };
}

/** Compact, JSON-safe observation of a reducer state for assertions/reports. */
export function summarizeState(state) {
  const items = state.items.map((item) => ({
    kind: item.kind,
    seq: item.seq,
    id: item.id,
    ...(item.kind === "tool"
      ? { callId: item.callId, toolName: item.toolName, status: item.status }
      : {}),
    ...("text" in item ? { text: item.text } : {}),
    ...("resultText" in item && item.resultText !== undefined ? { resultText: item.resultText } : {}),
    ...("eventType" in item ? { eventType: item.eventType } : {}),
    ...(item.truncated === true ? { truncated: true } : {}),
  }));
  const seqs = items.map((item) => item.seq);
  const counts = { user: 0, assistant: 0, tool: 0, notice: 0, unknown: 0 };
  for (const item of items) counts[item.kind] += 1;
  return {
    itemCount: items.length,
    counts,
    items,
    seqs,
    duplicateSeqs: findDuplicates(seqs),
    orderOk: seqs.every((seq, index) => index === 0 || seq > seqs[index - 1]),
    lastSeq: state.lastSeq,
    cursor: state.cursor,
    hasMore: state.hasMore,
    loadingHistory: state.loadingHistory,
    resyncRequired: state.resyncRequired,
    truncatedEvents: state.truncatedEvents,
    unknownEvents: state.unknownEvents,
    lastError: state.lastError ?? null,
    streaming: state.streaming === undefined
      ? null
      : {
          attemptId: state.streaming.attemptId,
          nextIndex: state.streaming.nextIndex,
          text: state.streaming.text,
          ...(state.streaming.reasoningText === undefined ? {} : { reasoningText: state.streaming.reasoningText }),
          retainedUntilStepEnd: state.streaming.retainedUntilStepEnd === true,
          pendingSettlement: state.streaming.pendingSettlement ?? null,
        },
    toolCards: items
      .filter((item) => item.kind === "tool")
      .map((item) => ({ callId: item.callId, status: item.status })),
  };
}

function findDuplicates(values) {
  const seen = new Set();
  const duplicates = [];
  for (const value of values) {
    if (seen.has(value)) duplicates.push(value);
    else seen.add(value);
  }
  return duplicates;
}

/**
 * Replay + summarize in one call (unit tests and the verify CLI use this).
 * @returns {{ fixture, result, summary }}
 */
export async function replayFixtureFile(path) {
  const fixture = await loadFixture(path);
  const result = replayFixture(fixture);
  return { fixture, result, summary: summarizeState(result.state) };
}
