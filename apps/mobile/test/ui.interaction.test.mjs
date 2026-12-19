import assert from "node:assert/strict";
import test from "node:test";
import { captureSheetDrag, sheetAction } from "../src/ui/codex/sheet-gesture.ts";
import { measurePreviewSource, takePreviewSource } from "../src/ui/codex/preview-origin.ts";
import { extractTurnAnchors, timelineMarks } from "../src/ui/codex/turn-scrubber-model.ts";
import { botScrubTranscript, buildBotTranscriptRows } from "../src/ui/codex/bot-transcript.ts";
import { chatAvatarAction } from "../src/ui/brand/avatar-motion.ts";
import { atLiveEdge, historyAnchor } from "../src/ui/codex/chat-feedback.ts";

test("live following ends immediately after rounding tolerance and resumes only at zero", () => {
  assert.deepEqual([-3, 0, 0.5, 1, 1.1, 6, 36, 112, 2, 0].map(atLiveEdge),
    [true, true, true, true, false, false, false, false, false, true]);
});

test("inverted history uses the stable sibling of the streaming row without auto-return", () => {
  assert.equal(historyAnchor.autoscrollToTopThreshold, undefined);
  // RN offsets by the displacement of the first eligible native child.
  const before = [{ key: 'stream', top: 0 }, { key: 'prior', top: 180 }];
  const anchor = before[historyAnchor.minIndexForVisible];
  for (const after of [[{ key: 'stream', top: 0 }, { key: 'prior', top: 220 }],
    [{ key: 'new', top: 0 }, { key: 'stream', top: 40 }, { key: 'prior', top: 220 }]]) {
    const shift = after.find(row => row.key === anchor.key).top - anchor.top;
    assert.equal(6 + shift, 46);
  }
});

test("sheet leaves horizontal swipes and scrolled content alone, header expands", () => {
  assert.equal(captureSheetDrag(30, 18, true, 0), false);
  assert.equal(captureSheetDrag(1, 20, false, 32), false);
  assert.equal(captureSheetDrag(1, -30, false, 0), false);
  assert.equal(captureSheetDrag(1, 20, false, 0), true);
  assert.equal(captureSheetDrag(1, -30, true, 32), true);
  assert.equal(sheetAction(-50, 0, 400, false), "expand");
  assert.equal(sheetAction(50, 0, 400, true), "collapse");
  assert.equal(sheetAction(10, 1, 400, false), "restore");
  assert.equal(sheetAction(25, 1, 400, false), "close");
  assert.equal(sheetAction(110, 0, 400, false), "close");
});

test("preview geometry is single-use, rejects delayed measurements and expires", t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const event = { nativeEvent: { pageX: 25, pageY: 35 }, currentTarget: 7 };
  let first;
  measurePreviewSource({ ...event, currentTarget: { measureInWindow: callback => { first = callback; } } });
  measurePreviewSource({ ...event, currentTarget: { measureInWindow: callback => callback(10, 15, 80, 20) } });
  first(99, 0, 8, 9);
  assert.equal(takePreviewSource().width, 80);
  assert.equal(takePreviewSource(), undefined);
  measurePreviewSource(event);
  assert.equal(takePreviewSource().x, 25);
  measurePreviewSource(event);
  t.mock.timers.tick(1001);
  assert.equal(takePreviewSource(), undefined);
});

test("timeline projection preserves inverted indices and aggregates significant events", () => {
  const user = key => ({ key, kind: "item", item: { kind: "user", text: key } });
  const rows = [user("c"), { kind: "tool-group", items: [{ status: "error" }] }, user("b"),
    { kind: "item", item: { kind: "deliverable", files: [{}, {}] } }, user("a")];
  const anchors = extractTurnAnchors(rows, true);
  assert.deepEqual(anchors.map(a => a.rowIndex), [4, 2, 0]);
  assert.equal(anchors[0].fileCount, 2);
  assert.equal(anchors[1].hasError, true);
  assert.equal(anchors[2].pending, true);
  assert.equal(extractTurnAnchors(rows).at(-1).pending, undefined);
  assert.deepEqual(timelineMarks(anchors, 2, new Set(["b"])), [
    { files: true, error: false, pending: false, saved: false },
    { files: false, error: true, pending: true, saved: true },
  ]);
});

test("Bot file-only responses and confirmations retain their turn", () => {
  const rows = buildBotTranscriptRows({ messageIds: ["u", "a"], confirmationIds: ["ask"] });
  const projected = botScrubTranscript(rows, [{ messageId: "u", text: "go", role: "user" },
    { messageId: "a", text: "", role: "assistant", deliverables: [{}] }], "");
  const [anchor] = extractTurnAnchors(projected);
  assert.equal(anchor.fileCount, 1);
  assert.equal(anchor.pending, true);
  assert.equal(rows[anchor.rowIndex].messageId, "u");
});

test("avatar acknowledges focus once and defers to real turn state", () => {
  const idle = { idle: true };
  const writing = { ...idle, composing: true };
  assert.equal(chatAvatarAction(idle, writing), "listen");
  assert.equal(chatAvatarAction(writing, writing), undefined);
  assert.equal(chatAvatarAction(idle, { ...writing, thinking: true }), "think");
  assert.equal(chatAvatarAction(idle, { ...writing, completedTurnId: "done" }), "celebrate");
  assert.equal(chatAvatarAction(idle, { ...writing, idle: false }), undefined);
});
