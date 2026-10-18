/**
 * Real-session parity checks for the chat reducer (S29 acceptance).
 *
 * `verifyRealSession()` replays a fixture (or a plain durable record window +
 * live events) through the reducer and reports structural parity facts that a
 * real DSH session must satisfy:
 * - no duplicate seq / monotonically ascending chat rows;
 * - assistant/message row parity: every durable append-origin assistant message
 *   that was not shadowed by a `surfaceOp.replace` yields exactly one assistant
 *   item (compacted ranges are removed by the reducer, so raw counts can differ);
 * - tool/call <-> tool/result pairing rate by callId (result updates the card);
 * - windows are contiguous and the reducer watermark matches the event cursor.
 *
 * CLI:
 *   node tools/reducer-fixtures/verify.mjs tools/reducer-fixtures/real
 *   node tools/reducer-fixtures/verify.mjs --records path/to/window.json
 *   node tools/reducer-fixtures/verify.mjs tools/reducer-fixtures/samples
 *
 * Exit code 1 when any assertion fails. `real/` fixtures are produced by
 * e2e-dev (see README.md for the fixture schema).
 */
import { pathToFileURL } from "node:url";
import { listFixtures } from "./replay.mjs";
import { loadFixture, replayFixture, summarizeState } from "./replay.mjs";

/**
 * @param {object|object[]} input fixture object, `SessionRecord[]`, or
 *   `{sessionId, cursor, hasMore, records, events, assistantFrames}`
 * @param {{sessionId?: string}} [options]
 */
export function verifyRealSession(input, options = {}) {
  const normalized = normalizeInput(input, options);
  const replay = replayFixture(normalized.fixture);
  const summary = summarizeState(replay.state);
  const durable = analyzeDurableStreams(normalized, replay);
  const parity = analyzeParity(durable, summary, replay);
  const assertions = buildAssertions(normalized, replay, durable, parity, normalized.expect);
  return {
    schema: "dsh-mobile/reducer-verify@1",
    source: normalized.source,
    applied: replay.applied,
    durable,
    parity,
    state: summary,
    assertions,
    ok: assertions.every((assertion) => assertion.ok),
  };
}

function normalizeInput(input, options) {
  if (Array.isArray(input)) {
    return {
      source: "records[]",
      fixture: buildFixture({ records: input }, options),
      snapshotWindows: [{ records: input, cursor: lastSeq(input) ?? 0 }],
      expect: undefined,
    };
  }
  if (input !== null && typeof input === "object" && Array.isArray(input.steps)) {
    return {
      source: "fixture:" + (input.scenario ?? "unnamed"),
      fixture: input,
      snapshotWindows: snapshotWindowsOfFixture(input),
      expect: input.expect,
    };
  }
  if (input !== null && typeof input === "object" && Array.isArray(input.records)) {
    return {
      source: "window",
      fixture: buildFixture(input, options),
      snapshotWindows: [{ records: input.records, cursor: input.cursor ?? lastSeq(input.records) ?? 0 }],
      expect: input.expect,
    };
  }
  if (input !== null && typeof input === "object" && Array.isArray(input.events)) {
    return {
      source: "events[]",
      fixture: buildFixture({ records: [], events: input.events }, options),
      snapshotWindows: [],
      expect: input.expect,
    };
  }
  throw new Error("verifyRealSession: unsupported input (expected fixture, records[] or window object)");
}

function buildFixture(input, options) {
  const sessionId = input.sessionId ?? options.sessionId ?? "s_verify";
  const steps = [];
  const records = input.records ?? [];
  if (input.includeSnapshot !== false && (records.length > 0 || input.cursor !== undefined)) {
    steps.push({
      kind: "snapshot",
      sessionId,
      snapshot: {
        header: {},
        cursor: input.cursor ?? lastSeq(records) ?? 0,
        records: records.map((rawEvent) => ({ type: "event", event: rawEvent })),
        hasMore: input.hasMore === true,
        projections: {},
        ...(input.assistantStream === undefined ? {} : { assistantStream: input.assistantStream }),
      },
    });
  }
  for (const rawEvent of input.events ?? []) {
    steps.push({ kind: "event", event: rawEvent });
  }
  for (const frame of input.assistantFrames ?? []) {
    steps.push({ kind: "assistant", frame });
  }
  return { schema: "dsh-mobile/reducer-fixture@1", scenario: input.scenario ?? "verify", sessionId, steps };
}

function snapshotWindowsOfFixture(fixture) {
  const windows = [];
  for (const step of fixture.steps) {
    if (step.kind !== "snapshot") continue;
    const records = (step.snapshot?.records ?? []).map((entry) => entry?.event ?? entry);
    windows.push({ records, cursor: step.snapshot?.cursor ?? lastSeq(records) ?? 0 });
  }
  return windows;
}

function lastSeq(records) {
  let max = undefined;
  for (const record of records ?? []) {
    const rawEvent = record?.event ?? record;
    const seq = rawEvent?.seq;
    if (typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 0) max = max === undefined ? seq : Math.max(max, seq);
  }
  return max;
}

function analyzeDurableStreams(normalized, replay) {
  const windows = [];
  for (const window of normalized.snapshotWindows) {
    const seqs = (window.records ?? [])
      .map((entry) => (entry?.event ?? entry)?.seq)
      .filter((seq) => typeof seq === "number" && Number.isSafeInteger(seq));
    windows.push({
      cursor: window.cursor,
      count: seqs.length,
      duplicateSeqs: duplicates(seqs),
      ascending: seqs.every((seq, index) => index === 0 || seq > seqs[index - 1]),
      withinCursor: seqs.every((seq) => seq <= window.cursor),
      firstSeq: seqs.length > 0 ? seqs[0] : null,
      lastSeq: seqs.length > 0 ? seqs[seqs.length - 1] : null,
    });
  }
  // Live events (fixture `event` steps + `verifyRealSession({events})`) must be
  // contiguous from the current cursor.
  const live = [];
  let expected = null;
  for (const step of normalized.fixture.steps) {
    if (step.kind === "snapshot") {
      expected = (step.snapshot?.cursor ?? 0) + 1;
      continue;
    }
    if (step.kind !== "event") continue;
    const seq = step.event?.seq;
    if (typeof seq !== "number") continue;
    live.push({ seq, expected, ok: expected === null || seq === expected });
    if (expected !== null) expected = seq + 1;
  }
  const liveSeqs = live.map((entry) => entry.seq);
  return {
    snapshotWindows: windows,
    liveEvents: liveSeqs.length,
    liveDuplicateSeqs: duplicates(liveSeqs),
    liveContiguous: live.every((entry) => entry.ok),
    assistantFrames: replay.applied.assistant,
    eventCount: replay.rawEvents.length,
  };
}

function analyzeParity(durable, summary, replay) {
  const shadowed = shadowedEventSeqs(replay.rawEvents);
  // Snapshot/history steps can replay the same durable seq (reconnect or
  // overlapping page); parity counts each durable event once by seq.
  const assistantRaw = uniqueBySeq(replay.rawAssistantMessages);
  const assistantShadowed = assistantRaw.filter((rawEvent) => shadowed.has(rawEvent.seq));
  // Visible assistant rows: reasoning-only / tool-call-only assistant steps
  // carry no displayable text under the P2 chat contract and produce no bubble
  // (the tool card comes from `tool/call`), so raw counts may exceed items.
  const assistantVisible = assistantRaw.filter(
    (rawEvent) => !shadowed.has(rawEvent.seq) && visibleAssistantText(rawEvent) !== "",
  );
  const assistantExpected = assistantVisible.length;
  const toolCalls = uniqueBySeq(replay.toolCalls);
  const toolResults = uniqueBySeq(replay.toolResults);
  const toolCallIds = new Set(toolCalls.map((rawEvent) => rawEvent?.data?.callId).filter((id) => typeof id === "string" && id !== ""));
  const toolResultIds = new Set(
    toolResults
      .map((rawEvent) => rawEvent?.data?.message?.toolCallId ?? rawEvent?.data?.message?.source?.callId)
      .filter((id) => typeof id === "string" && id !== ""),
  );
  let paired = 0;
  for (const callId of toolCallIds) if (toolResultIds.has(callId)) paired += 1;
  const toolItems = summary.items.filter((item) => item.kind === "tool");
  return {
    assistantMessagesRaw: assistantRaw.length,
    assistantMessagesShadowed: assistantShadowed.length,
    assistantMessagesVisible: assistantVisible.length,
    assistantItems: summary.counts.assistant,
    assistantParity: summary.counts.assistant === assistantExpected,
    toolCalls: toolCallIds.size,
    toolResults: toolResultIds.size,
    toolPairedByCallId: paired,
    toolPairingRate: toolCallIds.size === 0 ? 1 : paired / toolCallIds.size,
    toolItems: toolItems.length,
    settledToolItems: toolItems.filter((item) => item.status === "done" || item.status === "error").length,
    unknownEvents: summary.unknownEvents,
    truncatedEvents: summary.truncatedEvents,
    resyncRequired: summary.resyncRequired,
    shadowedEventSeqs: shadowed.size,
  };
}

/**
 * Visible text of one durable `assistant/message` event: text blocks of
 * `message.content`, with the compact durable `stream` as fallback. Mirrors
 * the reducer's own extraction (see `apps/mobile/src/chat/parse.ts`).
 */
function visibleAssistantText(rawEvent) {
  const data = rawEvent?.data;
  if (data === null || typeof data !== "object") return "";
  const message = data.message !== null && typeof data.message === "object" ? data.message : data;
  const content = Array.isArray(message.content) ? message.content : [];
  const parts = [];
  for (const block of content) {
    if (typeof block === "string") parts.push(block);
    else if (block !== null && typeof block === "object" && block.type === "text" && typeof block.text === "string") parts.push(block.text);
  }
  if (parts.length > 0) return parts.join("");
  // Fallback: first text run in the compact durable stream.
  const stream = Array.isArray(data.stream) ? data.stream : [];
  let text = "";
  for (const record of stream) {
    if (record === null || typeof record !== "object") continue;
    if (record.type === "text-chunks" && Array.isArray(record.texts)) {
      for (const value of record.texts) if (typeof value === "string") text += value;
    }
  }
  return text;
}

/** Deduplicate raw events by seq (first occurrence wins), preserving order. */
function uniqueBySeq(rawEvents) {
  const seen = new Set();
  const unique = [];
  for (const rawEvent of rawEvents) {
    const seq = rawEvent?.seq;
    if (typeof seq === "number") {
      if (seen.has(seq)) continue;
      seen.add(seq);
    }
    unique.push(rawEvent);
  }
  return unique;
}

/** Seq set removed by `surfaceOp.replace` (protocol §6.2.1). */
function shadowedEventSeqs(rawEvents) {
  const observedSeqs = new Set(
    rawEvents.map((rawEvent) => rawEvent?.seq).filter((seq) => typeof seq === "number" && Number.isSafeInteger(seq)),
  );
  const shadowed = new Set();
  for (const rawEvent of rawEvents) {
    const surfaceOp = rawEvent?.surfaceOp;
    if (surfaceOp === null || typeof surfaceOp !== "object" || surfaceOp.op !== "replace") continue;
    const start = Math.min(surfaceOp.startSeq, surfaceOp.endSeq);
    const end = Math.max(surfaceOp.startSeq, surfaceOp.endSeq);
    if (Array.isArray(rawEvent.sourceEventSeqs)) {
      for (const seq of rawEvent.sourceEventSeqs) if (observedSeqs.has(seq)) shadowed.add(seq);
    }
    for (const seq of observedSeqs) if (seq >= start && seq <= end) shadowed.add(seq);
  }
  return shadowed;
}

function buildAssertions(normalized, replay, durable, parity, expect) {
  const summary = summarizeState(replay.state);
  const assertions = [];
  const add = (name, ok, detail) => assertions.push({ name, ok, detail });

  add("items-order", summary.orderOk, "chat item seqs must be strictly ascending");
  add("items-unique-seq", summary.duplicateSeqs.length === 0, "duplicate item seqs: " + JSON.stringify(summary.duplicateSeqs));
  add("snapshot-windows-ascending", durable.snapshotWindows.every((window) => window.ascending && window.duplicateSeqs.length === 0),
    "snapshot records must be unique and ascending");
  add("live-events-contiguous", durable.liveContiguous && durable.liveDuplicateSeqs.length === 0,
    "live events must be gap-free from the snapshot cursor");
  add("assistant-parity", parity.assistantParity,
    "assistant items=" + parity.assistantItems + " expected-visible=" + parity.assistantMessagesVisible
    + " (raw=" + parity.assistantMessagesRaw + " shadowed=" + parity.assistantMessagesShadowed + ")");
  add("tool-pairing", parity.toolPairingRate === 1,
    "paired " + parity.toolPairedByCallId + "/" + parity.toolCalls + " tool calls by callId");
  add("watermark", summary.lastSeq !== null,
    "reducer watermark=" + String(summary.lastSeq) + " cursor=" + summary.cursor);

  if (normalized.source.startsWith("fixture:")) {
    add("resync-free", summary.resyncRequired === 0, "fixture replay required resync " + summary.resyncRequired + " times");
  }

  applyExpectations(add, expect, summary, parity, durable);
  return assertions;
}

function applyExpectations(add, expect, summary, parity, durable) {
  if (expect === null || typeof expect !== "object") return;
  const compare = (name, actual, wanted) => {
    if (wanted === undefined) return;
    add("expect/" + name, JSON.stringify(actual) === JSON.stringify(wanted), "actual=" + JSON.stringify(actual) + " expected=" + JSON.stringify(wanted));
  };
  compare("assistantMessages", parity.assistantMessagesRaw, expect.assistantMessages);
  compare("assistantItems", parity.assistantItems, expect.assistantItems);
  compare("toolCalls", parity.toolCalls, expect.toolCalls?.calls);
  compare("toolResults", parity.toolResults, expect.toolCalls?.results);
  compare("toolPaired", parity.toolPairedByCallId, expect.toolCalls?.paired);
  compare("unknownEvents", summary.unknownEvents, expect.unknownEvents);
  compare("truncatedEvents", summary.truncatedEvents, expect.truncatedEvents);
  compare("resyncRequired", summary.resyncRequired, expect.resyncRequired);
  compare("duplicateSeqs", summary.duplicateSeqs, expect.duplicateSeqs);
  if (Array.isArray(expect.finalItems)) {
    const actual = summary.items.map((item) => ({ kind: item.kind, seq: item.seq }));
    const wanted = expect.finalItems.map((item) => ({ kind: item.kind, seq: item.seq }));
    add("expect/finalItems", JSON.stringify(actual) === JSON.stringify(wanted), "actual=" + JSON.stringify(actual) + " expected=" + JSON.stringify(wanted));
  }
  if (typeof expect.assistantFrames === "number") {
    add("expect/assistantFrames", durable.assistantFrames === expect.assistantFrames, "actual=" + durable.assistantFrames + " expected=" + expect.assistantFrames);
  }
}

function duplicates(values) {
  const seen = new Set();
  const found = [];
  for (const value of values) {
    if (seen.has(value)) found.push(value);
    else seen.add(value);
  }
  return found;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

async function main(argv) {
  const args = argv.slice(2);
  let mode = "fixtures";
  const targets = [];
  for (const arg of args) {
    if (arg === "--records") mode = "records";
    else if (!arg.startsWith("--")) targets.push(arg);
  }
  if (targets.length === 0) {
    console.error("usage: node tools/reducer-fixtures/verify.mjs [--records] <fixture.json|directory>...");
    process.exitCode = 2;
    return;
  }
  const files = [];
  for (const target of targets) {
    if (target.endsWith(".json")) files.push(target);
    else files.push(...await listFixtures(target));
  }
  if (files.length === 0) {
    console.error("no fixtures found at " + targets.join(", "));
    process.exitCode = 2;
    return;
  }
  let failed = 0;
  for (const file of files) {
    const input = await loadFixture(file);
    const report = verifyRealSession(mode === "records" ? input.records ?? input : input);
    const failedAssertions = report.assertions.filter((assertion) => !assertion.ok);
    if (failedAssertions.length > 0) failed += 1;
    console.log(JSON.stringify({
      file: file.replaceAll("\\", "/"),
      ok: report.ok,
      applied: report.applied,
      assistant: {
        raw: report.parity.assistantMessagesRaw,
        visible: report.parity.assistantMessagesVisible,
        shadowed: report.parity.assistantMessagesShadowed,
        items: report.parity.assistantItems,
      },
      tools: { calls: report.parity.toolCalls, results: report.parity.toolResults, paired: report.parity.toolPairedByCallId },
      items: report.state.counts,
      resyncRequired: report.state.resyncRequired,
      failed: failedAssertions,
    }, null, 2));
  }
  process.exitCode = failed === 0 ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main(process.argv);
}
