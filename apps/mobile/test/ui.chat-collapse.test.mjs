import test from "node:test";
import assert from "node:assert/strict";
import { buildChatRows, createChatReducer } from "../src/chat/reducer.ts";
import { extractCompactionSummary } from "../src/chat/parse.ts";
import { compactionLabel, toolGroupSummary } from "../src/ui/codex/chat-presentation.ts";
import { compactionSummary, compactionCheckpointMessage, snapshot, toolCall, toolResult } from "../../../tools/reducer-fixtures/build.mjs";

const tool = (id, seq, status = "done") => ({ kind: "tool", id, seq, status, callId: id, toolName: id });
const reply = (id, seq) => ({ kind: "assistant", id, seq, time: 0, text: "reply" });

test("consecutive tools form one row in chronological order, bounded by conversation items", () => {
  const items = [tool("a", 1), tool("b", 2), reply("reply", 3), tool("c", 4), tool("d", 5), tool("e", 6)];
  const rows = buildChatRows({ items }, []);
  assert.deepEqual(rows.map((row) => row.kind), ["tool-group", "item", "tool-group"]);
  assert.deepEqual(rows[0].items.map((item) => item.id), ["c", "d", "e"]);
  assert.deepEqual(rows[2].items.map((item) => item.id), ["a", "b"]);
  assert.deepEqual(items.map((item) => item.id), ["a", "b", "reply", "c", "d", "e"], "projection must not mutate state");
});

test("tool group identity survives results and appended calls, preserving pending and stream rows", () => {
  const reducer = createChatReducer("s");
  reducer.applySnapshot(snapshot({ cursor: 2, records: [toolCall(1, 0, { callId: "a" }), toolCall(2, 0, { callId: "b" })] }), "s");
  const key = buildChatRows(reducer.getState(), [])[0].key;
  reducer.applyEvent(toolResult(3, 0, { callId: "a", isError: true }));
  reducer.applyEvent(toolCall(4, 0, { callId: "c" }));
  const state = reducer.getState();
  const rows = buildChatRows({ ...state, streaming: { text: "working" } }, [{ pendingId: "approval" }]);
  assert.deepEqual(rows.map((row) => row.kind), ["streaming", "pending", "tool-group"]);
  assert.equal(rows[2].key, key);
  assert.equal(rows[2].items[0].status, "error");
  const summary = toolGroupSummary(rows[2].items);
  assert.equal(summary.errors, 1);
  assert.equal(summary.running, 2);
  assert.match(summary.status, /2 项执行中.*1 项失败/);
});

test("single tools stay individual and notices/deliverables interrupt grouping", () => {
  const state = { items: [tool("a", 1), { kind: "notice", id: "n", seq: 2 }, tool("b", 3), { kind: "deliverable", id: "d", seq: 4, files: [] }, tool("c", 5)] };
  assert.ok(buildChatRows(state, []).every((row) => row.kind === "item"));
  assert.deepEqual(buildChatRows(null, []), []);
});

test("compact checkpoints retain clean summary and host counts for collapsed header", () => {
  const reducer = createChatReducer("s");
  reducer.applySnapshot(snapshot({ cursor: 11, records: [
    compactionSummary(10, 0, { text: "## Summary\n\n**Keep this detail**", shadowedSeqs: [1, 2, 3], shadowedTokenCount: 122634 }),
    compactionCheckpointMessage(11, 0, { text: "framed summary", sourceEventSeqs: [1, 2, 3, 10] }),
  ] }), "s");
  const item = reducer.getState().items[0];
  assert.equal(item.kind, "notice");
  assert.equal(item.text, "## Summary\n\n**Keep this detail**");
  assert.deepEqual(item.compaction, { recordCount: 3, tokenCount: 122634, sourceSeq: 10 });
  assert.equal(compactionLabel(item.compaction), "compact · 已压缩 3 条历史记录（约 122634 tokens）");
});

test("checkpoint without metering remains collapsible without invented counts", () => {
  const reducer = createChatReducer("s");
  reducer.applySnapshot(snapshot({ cursor: 11, records: [compactionCheckpointMessage(11, 0, { text: "## Long summary" })] }), "s");
  const item = reducer.getState().items[0];
  assert.deepEqual(item.compaction, {});
  assert.equal(item.text, "## Long summary");
  assert.equal(compactionLabel(item.compaction), "compact · 上下文已压缩");
  for (const shadowedTokenCount of [-1, "200", NaN, Infinity, 1.5]) {
    assert.equal(extractCompactionSummary({ shadowedTokenCount }).tokenCount, undefined);
  }
  assert.equal(extractCompactionSummary({}).recordCount, undefined);
  assert.equal(extractCompactionSummary({ shadowedSeqs: [1, "2"] }).recordCount, undefined);
  assert.equal(extractCompactionSummary({ shadowedSeqs: [1, 1, 2] }).recordCount, 2);
  assert.equal(compactionLabel({ recordCount: 0, tokenCount: 0 }), "compact · 已压缩 0 条历史记录（约 0 tokens）");
});
