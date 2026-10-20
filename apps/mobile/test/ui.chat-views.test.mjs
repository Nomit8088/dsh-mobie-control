/**
 * Unit tests for mobile chat views logic and row building.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { buildChatRows } from "../src/chat/reducer.ts";
import { parseMarkdownBlocks, summarizeToolArgs } from "../src/ui/codex/markdown.ts";
import { clampText } from "../src/store/logic.ts";

test("buildChatRows generates inverted rows from state and pending cards", () => {
  const state = {
    sessionId: "sess_1",
    items: [
      { kind: "user", id: "u1", seq: 1, time: 1000, text: "hello" },
      { kind: "tool", id: "t1", seq: 2, callId: "c1", toolName: "pwsh", status: "done", argsText: '{"command":"ls"}' },
      { kind: "assistant", id: "a1", seq: 3, time: 2000, text: "done" },
    ],
    lastSeq: 3,
    cursor: 3,
    hasMore: false,
    loadingHistory: false,
    resyncRequired: 0,
    truncatedEvents: 0,
    unknownEvents: 0,
    streaming: {
      attemptId: "att_1",
      startedAfterSeq: 3,
      turn: 1,
      step: 1,
      revision: 1,
      nextIndex: 1,
      text: "typing...",
      reasoningText: "thinking...",
    },
  };

  const pendingCards = [
    { pendingId: "p_1", sessionId: "sess_1", kind: "approval", status: "pending", createdAt: 3000 },
  ];

  const rows = buildChatRows(state, pendingCards);

  // Inverted order: streaming first, then pending, then items in reverse order (a1 -> t1 -> u1)
  assert.equal(rows.length, 5);
  assert.equal(rows[0]?.kind, "streaming");
  assert.equal(rows[0]?.key, "streaming");
  if (rows[0]?.kind === "streaming") {
    assert.equal(rows[0]?.text, "typing...");
    assert.equal(rows[0]?.reasoningText, "thinking...");
  }

  assert.equal(rows[1]?.kind, "pending");
  assert.equal(rows[1]?.key, "pending:p_1");

  assert.equal(rows[2]?.kind, "item");
  assert.equal(rows[2]?.key, "item:assistant:a1");

  assert.equal(rows[3]?.kind, "item");
  assert.equal(rows[3]?.key, "item:tool:t1");

  assert.equal(rows[4]?.kind, "item");
  assert.equal(rows[4]?.key, "item:user:u1");
});

test("clampText truncates strings exceeding max limit", () => {
  const short = "hello world";
  assert.equal(clampText(short, 20), "hello world");

  const long = "12345678901234567890";
  const clamped = clampText(long, 10);
  assert.equal(clamped.length, 10);
  assert.ok(clamped.endsWith("…"));
});

test("markdown code block extraction supports multiline code and lang", () => {
  const raw = `
Some introduction.
\`\`\`typescript
const x: number = 42;
console.log(x);
\`\`\`
Conclusion text.
`;
  const blocks = parseMarkdownBlocks(raw.trim());
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0]?.type, "text");
  assert.equal(blocks[1]?.type, "code");
  if (blocks[1]?.type === "code") {
    assert.equal(blocks[1]?.language, "typescript");
    assert.ok(blocks[1]?.content.includes("const x: number = 42;"));
  }
  assert.equal(blocks[2]?.type, "text");
});

test("summarizeToolArgs gives concise one-liner for mobile card pill", () => {
  const jsonCmd = JSON.stringify({ command: "pwsh -Command Get-Process" });
  assert.equal(summarizeToolArgs(jsonCmd), "command: pwsh -Command Get-Process");

  const jsonFile = JSON.stringify({ file_path: "src/screens/ChatScreen.tsx" });
  assert.equal(summarizeToolArgs(jsonFile), "file_path: src/screens/ChatScreen.tsx");

  const empty = "";
  assert.equal(summarizeToolArgs(empty), "");
});
