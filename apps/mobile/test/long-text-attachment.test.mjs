import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateComposerTextChange,
  extractInsertedText,
  LONG_TEXT_LIMIT,
  makePastedTextFilename,
} from "../src/attachments/long-text.ts";

test("extractInsertedText detects inserted substrings at start, middle, and end", () => {
  assert.equal(extractInsertedText("", "hello"), "hello");
  assert.equal(extractInsertedText("abc", "abcXYZ"), "XYZ");
  assert.equal(extractInsertedText("abc", "XYZabc"), "XYZ");
  assert.equal(extractInsertedText("hello world", "hello BIG world"), "BIG ");
});

test("makePastedTextFilename formats deterministic local timestamps", () => {
  const date = new Date(2026, 10, 27, 9, 4, 5);
  assert.equal(makePastedTextFilename(date), "pasted-text-090405.txt");
});

test("evaluateComposerTextChange handles normal input, oversized pastes, and error boundaries", () => {
  const short = evaluateComposerTextChange("hi", "hi there", {
    allowAttachment: true,
    remainingAttachments: 3,
    maxAttachmentBytes: 1024 * 1024,
  });
  assert.deepEqual(short, { kind: "accept", text: "hi there" });

  const atLimit = "a".repeat(LONG_TEXT_LIMIT);
  assert.deepEqual(evaluateComposerTextChange("", atLimit, {
    allowAttachment: true,
    remainingAttachments: 3,
    maxAttachmentBytes: 1024 * 1024,
  }), { kind: "accept", text: atLimit });

  // Single-character typing past 4000 does not auto-create an attachment.
  const singleCharOver = evaluateComposerTextChange(atLimit, `${atLimit}z`, {
    allowAttachment: true,
    remainingAttachments: 3,
    maxAttachmentBytes: 1024 * 1024,
  });
  assert.equal(singleCharOver.kind, "reject");

  // Large paste into empty draft converts cleanly.
  const hugePaste = "log line\n".repeat(600);
  const emptyPaste = evaluateComposerTextChange("", hugePaste, {
    allowAttachment: true,
    remainingAttachments: 2,
    maxAttachmentBytes: 1024 * 1024,
  });
  assert.equal(emptyPaste.kind, "convert-to-attachment");
  if (emptyPaste.kind === "convert-to-attachment") {
    assert.equal(emptyPaste.keepText, "");
    assert.equal(emptyPaste.attachmentText, hugePaste);
    assert.equal(emptyPaste.byteLength, new TextEncoder().encode(hugePaste).byteLength);
  }

  // Large paste into an existing draft keeps the existing draft intact and extracts only the pasted block.
  const existing = "请帮我看下这段报错：\n";
  const pastedBlock = "Error: boom\n".repeat(450);
  const midPaste = evaluateComposerTextChange(existing, `${existing}${pastedBlock}`, {
    allowAttachment: true,
    remainingAttachments: 1,
    maxAttachmentBytes: 1024 * 1024,
  });
  assert.equal(midPaste.kind, "convert-to-attachment");
  if (midPaste.kind === "convert-to-attachment") {
    assert.equal(midPaste.keepText, existing);
    assert.equal(midPaste.attachmentText, pastedBlock);
  }

  // Host does not support attachments.
  const disallowed = evaluateComposerTextChange("", hugePaste, {
    allowAttachment: false,
    remainingAttachments: 3,
    maxAttachmentBytes: 1024 * 1024,
  });
  assert.equal(disallowed.kind, "reject");

  // Attachment slot limit exhausted.
  const fullSlots = evaluateComposerTextChange("", hugePaste, {
    allowAttachment: true,
    remainingAttachments: 0,
    maxAttachmentBytes: 1024 * 1024,
  });
  assert.equal(fullSlots.kind, "reject");

  // Exceeds max attachment byte budget.
  const tooBig = evaluateComposerTextChange("", hugePaste, {
    allowAttachment: true,
    remainingAttachments: 2,
    maxAttachmentBytes: 100,
  });
  assert.equal(tooBig.kind, "reject");
});
