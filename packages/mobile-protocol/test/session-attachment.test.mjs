import test from "node:test";
import assert from "node:assert/strict";
import { CAP_SESSION_ATTACHMENT, SESSION_ATTACHMENT_LIMITS as LIMITS, parseSessionAttachmentArgs, parseSessionAttachmentValue } from "../src/session-attachment.ts";
const attachmentId = "sha256:" + "a".repeat(64);
const args = { sessionId: "s1", attachmentId };
const value = { attachmentId, mediaType: "image/png", bytes: 3, width: 1, height: 1, offset: 0, length: 3, data: "YWJj", eof: true };
const rejected = (code) => (error) => error.code === code;

test("durable image capability, limits and optional window DTO remain independent of uploads", () => {
  assert.equal(CAP_SESSION_ATTACHMENT, "session/attachment");
  assert.equal(LIMITS.maxBytes, 8 * 1024 * 1024); assert.equal(LIMITS.maxPixels, 16 * 1024 * 1024);
  assert.equal(LIMITS.chunkBytes, 48 * 1024); assert.equal(LIMITS.maxDimension, 16384);
  assert.deepEqual(parseSessionAttachmentArgs(args), args);
  assert.deepEqual(parseSessionAttachmentArgs({ ...args, offset: 1, length: 2 }), { ...args, offset: 1, length: 2 });
  assert.deepEqual(parseSessionAttachmentValue(value), value);
});

test("requests reject paths, upload handles, unexpected fields and unsafe numeric windows", () => {
  for (const patch of [{ attachmentId: "att_abc" }, { attachmentId: "C:/secret" }, { attachmentId: "sha256:" + "A".repeat(64) }, { sessionId: "" }, { sessionId: "x\0" }, { path: "/etc/passwd" }, { offset: -1 }, { offset: 0.5 }, { offset: LIMITS.maxBytes + 1 }, { length: 0 }, { length: LIMITS.chunkBytes + 1 }, { length: Infinity }]) {
    assert.throws(() => parseSessionAttachmentArgs({ ...args, ...patch }), rejected("protocol/args-invalid"));
  }
});

test("response validation bounds metadata, decoded window bytes and EOF rather than trusting base64 length alone", () => {
  for (const patch of [{ mediaType: "image/svg+xml" }, { bytes: LIMITS.maxBytes + 1 }, { width: 0 }, { width: LIMITS.maxDimension + 1 }, { width: 5000, height: 5000 }, { offset: 4 }, { length: 4 }, { length: -1 }, { length: 0, data: "", eof: false }, { eof: false }, { data: "YWJ=" }, { data: "@@@@" }, { attachmentId: "att_abc" }]) {
    assert.throws(() => parseSessionAttachmentValue({ ...value, ...patch }), rejected("protocol/bad-frame"));
  }
  assert.equal(parseSessionAttachmentValue({ ...value, offset: 3, length: 0, data: "" }).eof, true);
  assert.equal(parseSessionAttachmentValue({ ...value, length: 1, data: "YQ==", eof: false }).length, 1);
  assert.equal(parseSessionAttachmentValue({ ...value, length: 2, data: "YWI=", eof: false }).length, 2);
});
