import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { BOT_ALLOWED_ATTACHMENT_MIME_TYPES, BOT_CHAT_ATTACHMENT_MIME_TYPES } from "@dsh-mobile/protocol";
import { prepareTurnAttachmentContent } from "../lib/engine/attachment-content.js";

function attachment(mimeType, data) {
  const ref = {
    attachmentId: `test-${mimeType}`,
    fileName: "fixture",
    mimeType,
    bytes: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
  };
  return { ref, data };
}

function prepare(files, options = {}) {
  return prepareTurnAttachmentContent({
    sandbox: { readAttachment: async (_scope, attachmentId) => files.find(file => file.ref.attachmentId === attachmentId) },
    scope: { botId: "bot", accountId: "account" },
    attachments: files.map(file => file.ref),
    supportsImages: true,
    signal: new AbortController().signal,
    ...options,
  });
}

function makePdf(pageStream) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(pageStream)} >>\nstream\n${pageStream}\nendstream`,
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = ["0000000000 65535 f "];
  for (const [index, object] of objects.entries()) {
    offsets.push(`${String(Buffer.byteLength(pdf)).padStart(10, "0")} 00000 n `);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${offsets.length}\n${offsets.join("\n")}\ntrailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

const hasCode = code => error => error.code === code;

test("W0 S033–040 committed bytes, model access and complete extraction are independent", async () => {
  for (const suffix of ["spreadsheetml.sheet", "wordprocessingml.document"]) {
    const mime = `application/vnd.openxmlformats-officedocument.${suffix}`;
    assert.ok(BOT_ALLOWED_ATTACHMENT_MIME_TYPES.includes(mime));
    assert.ok(!BOT_CHAT_ATTACHMENT_MIME_TYPES.includes(mime));
    await assert.rejects(prepare([attachment(mime, Buffer.from("PK"))]), hasCode("attachment/mime-not-allowed"));
  }
  const text = "区域,销售额(万元)\n华东,128\n华南,98\n", csv = attachment("text/csv", Buffer.from(text));
  const { parts } = await prepare([csv]);
  assert.equal(JSON.parse(parts[0].text.split("\n")[1]).text, text);
  const replacement = attachment("text/csv", Buffer.from("区域,销售额(万元)\n华东,0\n"));
  await assert.rejects(prepare([csv], { sandbox: { readAttachment: async () => replacement } }), hasCode("attachment/invalid-chunk"));
  let allowed = true;
  await assert.rejects(prepare([csv], { sandbox: { readAttachment: async () => { allowed = false; return csv; } },
    assertAccess() { if (!allowed) throw Error("revoked"); } }), /revoked/);
  await assert.rejects(prepare([attachment("text/csv", Buffer.alloc(32 * 1024 + 1, 65))]), hasCode("attachment/too-large"));
});

test("reads a real PDF text layer and reports a PDF with no extractable text", async () => {
  const pdf = makePdf("BT /F1 14 Tf 15 50 Td (The vault word is JAGUAR-361.) Tj ET");
  const parsed = await prepare([attachment("application/pdf", pdf)]);
  assert.match(parsed.parts[0].text, /The vault word is JAGUAR-361\./);
  assert.doesNotMatch(parsed.labels[0], /JAGUAR/);
  // An image-only page has a real image XObject operation and no text operator.
  const scannedPdf = makePdf("q 10 0 0 10 0 0 cm BI /W 1 /H 1 /CS /RGB /BPC 8 ID abc EI Q");
  await assert.rejects(prepare([attachment("application/pdf", scannedPdf)]), error =>
    error.code === "attachment/mime-not-allowed" && /no extractable text.*OCR/.test(error.message));
  await assert.rejects(prepare([attachment("application/pdf", Buffer.from("%PDF-1.4\ncorrupt"))]), hasCode("attachment/invalid-chunk"));
});

test("accepts static JPEG and WebP as image parts and rejects a mismatched declaration", async () => {
  const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAADAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABwn/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdAAYqm//Z", "base64");
  const webp = Buffer.from("UklGRkIAAABXRUJQVlA4IDYAAAAwAgCdASoCAAMAAIAOJaACdLoB+AH4AARoAAD+++F7/774Zb3b/0Jf/ue7+7Av7nu/+5nAAAA=", "base64");
  const result = await prepare([attachment("image/jpeg", jpeg), attachment("image/webp", webp)]);
  assert.deepEqual(result.parts, [
    { type: "file", mediaType: "image/jpeg", data: jpeg },
    { type: "file", mediaType: "image/webp", data: webp },
  ]);
  await assert.rejects(prepare([attachment("image/webp", jpeg)]), hasCode("attachment/invalid-chunk"));
});

test("rejects malformed, spoofed, changed, and oversized inputs before model dispatch", async () => {
  const csv = attachment("text/csv", Buffer.from("name,value\nfoo,中国"));
  const result = await prepare([csv]);
  assert.match(result.parts[0].text, /foo,中国/);
  assert.ok(result.inputTokenBudget > csv.data.length);
  await assert.rejects(prepare([{ ...csv, data: Buffer.from(csv.data).fill(0) }]), hasCode("attachment/invalid-chunk"));
  await assert.rejects(prepare([attachment("application/json", Buffer.from('{"malformed":'))]), hasCode("attachment/invalid-chunk"));
  await assert.rejects(prepare([attachment("text/plain", Buffer.from([0xff, 0xfe]))]), hasCode("attachment/invalid-chunk"));
  await assert.rejects(prepare([attachment("text/markdown", Buffer.alloc(32 * 1024 + 1, 65))]), hasCode("attachment/too-large"));
  await assert.rejects(prepare([attachment("image/png", Buffer.from("not an image"))]), hasCode("attachment/invalid-chunk"));
  await assert.rejects(prepare([attachment("image/gif", Buffer.from("GIF89a"))]), hasCode("attachment/mime-not-allowed"));
  const picture = attachment("image/png", Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64"));
  await assert.rejects(prepare([picture], { supportsImages: false }), hasCode("capability/unavailable"));
  const hugePicture = Buffer.from(picture.data);
  hugePicture.writeUInt32BE(8_193, 16);
  await assert.rejects(prepare([attachment("image/png", hugePicture)]), hasCode("attachment/too-large"));
});
