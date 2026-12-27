import { test } from "node:test";
import assert from "node:assert/strict";
import { fitPageToBudget, fitSnapshotToBudget, truncateEventLeaves } from "../src/sessions.ts";

const MIB = 1024 * 1024;

function record(seq, type, data) {
  return { type: "event", event: { type, seq, time: 1_760_000_000_000 + seq, data } };
}

function frameOf(snapshot, subId = "s1_test") {
  return JSON.stringify({ t: "res", id: "c_0_000000", ok: true, value: { subId, snapshot } });
}

function bytesOf(snapshot) {
  return Buffer.byteLength(frameOf(snapshot), "utf8");
}

function snapshotOf(records, extra = {}) {
  return {
    header: { sessionId: "s1" },
    cursor: records.length > 0 ? records[records.length - 1].event.seq : 0,
    records,
    hasMore: false,
    projections: {},
    assistantStream: { revision: 0 },
    ...extra,
  };
}

test("a snapshot already inside the budget is returned untouched", () => {
  const records = [record(1, "user/message", { text: "hi" }), record(2, "assistant/message", { text: "hello" })];
  const snapshot = snapshotOf(records);
  const fitted = fitSnapshotToBudget("s1_test", snapshot, MIB);
  assert.equal(fitted, snapshot, "no copy should be made when the frame already fits");
  assert.equal(fitted.records.length, 2);
});

test("the real failure shape: a 50-message window of many events is trimmed under 1 MiB", () => {
  // Reproduces the reported case: one assistant turn drags its whole event
  // trail (turn/step/tool/request-header) into the window, so a window DSH sized
  // in *messages* reaches several megabytes.
  const records = [];
  let seq = 1;
  for (let turn = 0; turn < 12; turn += 1) {
    records.push(record(seq++, "turn/start", { turn }));
    for (let step = 0; step < 6; step += 1) {
      records.push(record(seq++, "step/start", { step }));
      records.push(record(seq++, "tool/call", { callId: `call_${turn}_${step}`, name: "read" }));
      records.push(record(seq++, "tool/result", { callId: `call_${turn}_${step}`, output: "x".repeat(40_000) }));
      records.push(record(seq++, "request/header", { system: "s".repeat(60_000) }));
      records.push(record(seq++, "assistant/message", { text: "y".repeat(30_000) }));
      records.push(record(seq++, "step/end", { step }));
    }
    records.push(record(seq++, "turn/end", { turn }));
  }
  const snapshot = snapshotOf(records);
  const before = bytesOf(snapshot);
  assert.ok(before > MIB, `fixture must exceed the limit, got ${before} bytes`);

  const budget = Math.floor(MIB * 0.95);
  const fitted = fitSnapshotToBudget("s1_test", snapshot, budget);

  assert.ok(bytesOf(fitted) <= budget, `fitted frame must fit the budget: ${bytesOf(fitted)} > ${budget}`);
  assert.ok(fitted.records.length > 0, "a non-empty window must survive so the chat can render");
  assert.ok(fitted.records.length < records.length, "some records must have been dropped");
});

test("trimming keeps the contiguous tail: seqs stay consecutive and end at cursor", () => {
  const records = [];
  for (let seq = 1; seq <= 400; seq += 1) records.push(record(seq, "assistant/message", { text: "z".repeat(8_000) }));
  const snapshot = snapshotOf(records);
  const fitted = fitSnapshotToBudget("s1_test", snapshot, Math.floor(MIB * 0.5));

  assert.ok(fitted.records.length > 0);
  const seqs = fitted.records.map((row) => row.event.seq);
  for (let i = 1; i < seqs.length; i += 1) {
    assert.equal(seqs[i], seqs[i - 1] + 1, "the kept window must stay contiguous (protocol §6.2)");
  }
  assert.equal(fitted.cursor, snapshot.cursor, "cursor must never move: it anchors the live stream");
  assert.equal(seqs[seqs.length - 1], snapshot.cursor, "the tail must end exactly at cursor");
});

test("trimming sets hasMore so the phone can page the erased prefix", () => {
  const records = [];
  for (let seq = 1; seq <= 200; seq += 1) records.push(record(seq, "assistant/message", { text: "q".repeat(10_000) }));
  const snapshot = snapshotOf(records);
  assert.equal(snapshot.hasMore, false);
  const fitted = fitSnapshotToBudget("s1_test", snapshot, Math.floor(MIB * 0.2));
  assert.equal(fitted.hasMore, true, "a truncated window must advertise that older pages exist");
});

test("truncation marks the record frame, never the structural event fields", () => {
  const records = [record(1, "tool/result", { output: "a".repeat(400_000) })];
  const snapshot = snapshotOf(records);
  const fitted = fitSnapshotToBudget("s1_test", snapshot, Math.floor(MIB * 0.3));

  const kept = fitted.records[0];
  assert.equal(kept.type, "event");
  assert.equal(kept.event.type, "tool/result", "type must pass through unchanged");
  assert.equal(kept.event.seq, 1, "seq must pass through unchanged");
  assert.equal(typeof kept.event.time, "number", "time must pass through unchanged");
  assert.equal(kept.truncated, true, "the flag belongs on the record (the frame), per §6.2");
  assert.equal(kept.event.truncated, undefined, "the flag must not be injected inside the raw event");
});

test("a single oversized event is clipped instead of being dropped entirely", () => {
  const records = [record(1, "user/message", { text: "hi" }), record(2, "tool/result", { output: "b".repeat(2 * MIB) })];
  const snapshot = snapshotOf(records);
  const budget = Math.floor(MIB * 0.5);
  const fitted = fitSnapshotToBudget("s1_test", snapshot, budget);

  assert.ok(fitted.records.length >= 1, "the newest record must survive");
  assert.ok(bytesOf(fitted) <= budget, `oversized event must be clipped to fit: ${bytesOf(fitted)} > ${budget}`);
  const newest = fitted.records[fitted.records.length - 1];
  assert.equal(newest.event.seq, 2);
  assert.ok(newest.originalBytes > budget, "the pre-clip size must be reported");
});

test("hasMore stays true when DSH already reported older pages", () => {
  const records = [];
  for (let seq = 1; seq <= 100; seq += 1) records.push(record(seq, "assistant/message", { text: "m".repeat(9_000) }));
  const snapshot = snapshotOf(records, { hasMore: true });
  const fitted = fitSnapshotToBudget("s1_test", snapshot, Math.floor(MIB * 0.3));
  assert.equal(fitted.hasMore, true);
});

test("a sub-1KiB budget still returns something renderable rather than crashing", () => {
  const records = [record(1, "assistant/message", { text: "c".repeat(50_000) })];
  const snapshot = snapshotOf(records);
  const fitted = fitSnapshotToBudget("s1_test", snapshot, 1024);
  assert.equal(fitted.records.length, 1, "the newest record must not be silently discarded");
  assert.equal(fitted.cursor, 1);
});

test("truncateEventLeaves clips deep string leaves and reports the flag", () => {
  const { event, truncated } = truncateEventLeaves(
    { type: "tool/result", seq: 3, time: 1, data: { nested: [{ deep: "d".repeat(300_000) }] } },
    1_000,
  );
  assert.equal(truncated, true);
  const leaf = event.data.nested[0].deep;
  assert.ok(leaf.length < 2_000, "the leaf must be clipped to roughly the cap");
  assert.ok(leaf.endsWith("…[truncated]"));
});

// ---------------------------------------------------------------------------
// session/history pages: the path the phone uses to read back a trimmed window
// ---------------------------------------------------------------------------

function pageBytes(records) {
  return Buffer.byteLength(JSON.stringify({ t: "res", id: "c_1_0123456789ab", ok: true, value: { records, hasMore: true } }));
}

test("a history page inside the budget is returned unchanged", () => {
  const records = [record(1, "user/message", { text: "a" }), record(2, "assistant/message", { text: "b" })];
  const fitted = fitPageToBudget(records, MIB);
  assert.equal(fitted.length, 2);
  assert.deepEqual(
    fitted.map((row) => row.event.seq),
    [1, 2],
  );
});

test("an oversized history page keeps the newest records adjacent to beforeSeq", () => {
  // The next page starts before the minimum returned seq. Keeping the oldest
  // prefix here would skip the discarded newer records permanently.
  const records = [];
  for (let seq = 100; seq < 400; seq += 1) records.push(record(seq, "assistant/message", { text: "h".repeat(9_000) }));
  const before = pageBytes(records);
  assert.ok(before > MIB, `fixture must be oversized, got ${before}`);

  const budget = Math.floor(MIB * 0.5);
  const fitted = fitPageToBudget(records, budget);

  assert.ok(pageBytes(fitted) <= budget, `history page must fit the budget: ${pageBytes(fitted)} > ${budget}`);
  assert.equal(fitted.at(-1).event.seq, 399, "the newest record must remain adjacent to the current reading window");
  for (let i = 1; i < fitted.length; i += 1) {
    assert.equal(fitted[i].event.seq, fitted[i - 1].event.seq + 1, "kept page must stay contiguous");
  }
  assert.ok(fitted.length < records.length, "the older prefix is available on the next page");
});

test("an oversized history page reports hasMore through SessionService.page", async () => {
  const { SessionService } = await import("../src/sessions.ts");
  const big = [];
  for (let seq = 0; seq <= 300; seq += 1) big.push({ type: "event", event: { type: "assistant/message", seq, time: 1, data: { text: "p".repeat(9_000) } } });
  const controller = {
    events: async () => ({ cursor: 300, records: big, hasMore: false }),
    list: async () => ({ items: [] }),
    create: async () => ({ sessionId: "s1" }),
    rename: async () => ({ title: "t", seq: 1 }),
    fork: async () => ({ sessionId: "s2" }),
    prompt: async () => ({ accepted: true }),
    cancel: () => ({ accepted: true }),
    follow: () => (async function* () {})(),
    projections: async () => null,
    resolveAgent: async () => ({ agent: {} }),
  };
  const service = new SessionService(controller, { maxFrameBytes: MIB });
  const page = await service.page({ sessionId: "s1", throughSeq: 300 });
  assert.ok(page.records.length > 0);
  assert.ok(pageBytes(page.records) <= MIB, "the bridge must not emit an unsendable history page");
  assert.ok(page.records.length < big.length, "some records were trimmed");
  assert.equal(page.hasMore, true, "trimming a page must advertise that more exists, or back-scroll stalls");
});

test("repeated budgeted history pages recover every record without gaps", async (t) => {
  const { SessionService } = await import("../src/sessions.ts");
  const records = Array.from({ length: 101 }, (_, index) => record(index, "assistant/message", { text: "x".repeat(9000) }));
  const service = new SessionService({
    events: async ({ beforeSeq, throughSeq }) => {
      assert.equal(throughSeq, 100);
      return { cursor: 100, records: records.filter((row) => row.event.seq < beforeSeq), hasMore: false };
    },
  }, { maxFrameBytes: 64 * 1024 });
  t.after(() => service.dispose());
  const recovered = [];
  let beforeSeq = 101;
  for (let attempts = 0; attempts < records.length; attempts += 1) {
    const page = await service.page({ sessionId: "s1", throughSeq: 100, beforeSeq });
    assert.ok(page.records.length > 0);
    assert.equal(page.records.at(-1).event.seq, beforeSeq - 1);
    recovered.unshift(...page.records.map((row) => row.event.seq));
    beforeSeq = page.records[0].event.seq;
    if (!page.hasMore) break;
  }
  assert.deepEqual(recovered, records.map((row) => row.event.seq));
});

// ---------------------------------------------------------------------------
// Opening-snapshot budget (`snapshotMaxBytes`)
//
// The reported symptom was "tapping a session hangs for a second or two" on a
// public connection. The bridge log showed why: every open produced a ~1 MiB
// snapshot frame ("trimmed to 247/264 records (994836B, budget 996147B)") that
// had to be built, serialized, relayed and parsed before the chat could render.
// These tests lock in the separate, much smaller interactive budget.
// ---------------------------------------------------------------------------

function bigSessionRecords(count = 300, size = 9_000) {
  const out = [];
  for (let seq = 0; seq < count; seq += 1) {
    out.push({ type: "event", event: { type: "assistant/message", seq, time: 1, data: { text: "p".repeat(size) } } });
  }
  return out;
}

function stubController(records) {
  return {
    events: async () => ({ cursor: records.length - 1, records, hasMore: false }),
    list: async () => ({ items: [] }),
    create: async () => ({ sessionId: "s1" }),
    rename: async () => ({ title: "t", seq: 1 }),
    fork: async () => ({ sessionId: "s2" }),
    prompt: async () => ({ accepted: true }),
    cancel: () => ({ accepted: true }),
    follow: () => (async function* () {
      yield {
        type: "snapshot",
        header: { sessionId: "s1" },
        cursor: records.length - 1,
        records,
        hasMore: false,
        projections: {},
      };
    })(),
    projections: async () => null,
    resolveAgent: async () => ({ agent: {} }),
  };
}

function sink() {
  return { id: "test-sink", send: () => true };
}

test("snapshotMaxBytes caps the opening frame well under the transport ceiling", async () => {
  const { SessionService } = await import("../src/sessions.ts");
  const records = bigSessionRecords();
  const service = new SessionService(stubController(records), {
    maxFrameBytes: MIB,
    snapshotMaxBytes: 192 * 1024,
  });
  const opened = await service.subscribe(sink(), { sessionId: "s1" });
  const bytes = bytesOf(opened.snapshot);
  assert.ok(bytes <= 192 * 1024, `opening snapshot must respect the interactive budget, got ${bytes}B`);
  assert.ok(bytes < MIB / 4, "and must be far smaller than the 1 MiB transport ceiling");
  assert.ok(opened.snapshot.records.length > 0, "a pageable window is still served");
  assert.ok(opened.snapshot.records.length < records.length, "the older prefix is deferred to session/history");
  // The tail must stay contiguous from the cursor, or the phone cannot render.
  assert.equal(opened.snapshot.cursor, records.length - 1);
  assert.equal(opened.snapshot.hasMore, true, "trimming must advertise that older records exist");
});

test("without snapshotMaxBytes the frame ceiling still applies (backwards compatible)", async () => {
  const { SessionService } = await import("../src/sessions.ts");
  const records = bigSessionRecords();
  const service = new SessionService(stubController(records), { maxFrameBytes: MIB });
  const opened = await service.subscribe(sink(), { sessionId: "s1" });
  const bytes = bytesOf(opened.snapshot);
  assert.ok(bytes <= MIB, "the transport ceiling is still honoured");
  // Default behaviour is unchanged: the deeper frame ceiling governs, so this
  // window keeps more records than the 192 KiB budget would.
  assert.ok(opened.snapshot.records.length > 0);
});

test("history paging keeps the FRAME budget, not the smaller opening budget", async () => {
  const { SessionService } = await import("../src/sessions.ts");
  const records = bigSessionRecords();
  const service = new SessionService(stubController(records), {
    maxFrameBytes: MIB,
    snapshotMaxBytes: 64 * 1024,
  });
  const page = await service.page({ sessionId: "s1", throughSeq: records.length - 1 });
  const bytes = pageBytes(page.records);
  // Paging is an explicit "load more": it must not be squeezed to the opening
  // budget, or the same scroll-back would need many more round trips.
  assert.ok(bytes > 64 * 1024, `history page should exceed the opening budget, got ${bytes}B`);
  assert.ok(bytes <= MIB, "but it must still fit one frame");
});
