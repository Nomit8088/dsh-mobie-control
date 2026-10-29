import test from "node:test";
import assert from "node:assert/strict";
import { previewMode, canShowSource, encodeBase64, renderByteLimit, shouldStartPreviewNavigation } from "../src/preview/model.ts";
import { readPreviewBytes } from "../src/preview/derived-reader.ts";

test("DSH-style suffix viewers are case insensitive and override binary sniff", () => {
  for (const [name, mode] of [["report.MD", "markdown"], ["page.HTML", "html"], ["icon.svg", "image"], ["doc.pdf", "pdf"], ["book.XLSX", "spreadsheet"], ["a.csv", "spreadsheet"], ["deck.pptx", "office"]]) assert.equal(previewMode(name, "binary"), mode);
  assert.equal(previewMode("C:\\x\\a.ts", "text"), "code");
  assert.equal(previewMode("Dockerfile", "text"), "code");
  assert.equal(previewMode("a.unknown", "text"), "text");
  assert.equal(previewMode("a.unknown", "binary"), "download");
  assert.equal(previewMode("a.zip", "text"), "download");
  assert.equal(canShowSource("a.svg", "text"), true);
  assert.equal(canShowSource("a.png", "binary"), false);
  assert.equal(renderByteLimit("spreadsheet"), 16 * 1024 * 1024);
});

test("WebView navigation never hands external destinations to the system", () => {
  for (const url of ["https://example.com/", "http://example.com/", "intent://open", "file:///data/local/secret", "content://secret", "javascript:alert(1)", "data:text/html,hello"]) {
    assert.equal(shouldStartPreviewNavigation({ url, isTopFrame: true }), false);
    assert.equal(shouldStartPreviewNavigation({ url, isTopFrame: false }), false);
  }
  assert.equal(shouldStartPreviewNavigation({ url: "https://preview.invalid/", isTopFrame: true }), true);
  assert.equal(shouldStartPreviewNavigation({ url: "about:srcdoc", isTopFrame: false }), true);
  assert.equal(shouldStartPreviewNavigation({ url: "blob:https://preview.invalid/id", isTopFrame: false }), true);
  assert.equal(shouldStartPreviewNavigation({ url: "blob:https://preview.invalid/id", isTopFrame: true }), false);
});

test("base64 handles padding, byte ranges and chunk boundaries", () => {
  for (const size of [0, 1, 2, 3, 127, 12287, 12288, 12289, 24578]) {
    const input = Uint8Array.from({ length: size }, (_, i) => i % 256);
    assert.equal(encodeBase64(input), Buffer.from(input).toString("base64"));
  }
});

function window(offset, data, overrides = {}) {
  return { offset, data: Buffer.from(data).toString("base64"), length: data.length, bytes: 4, eof: offset + data.length === 4, version: "pdf1", sourceVersion: "source1", ...overrides };
}
const options = () => ({ bytes: 4, maxBytes: 8, version: "pdf1", sourceVersion: "source1", chunkBytes: 2, signal: new AbortController().signal });

test("derived reader assembles bounded windows and pins both identities", async () => {
  const output = await readPreviewBytes(async (offset) => window(offset, offset === 0 ? [1, 2] : [3, 4]), options());
  assert.deepEqual([...output], [1, 2, 3, 4]);
  for (const broken of [{ version: "other" }, { sourceVersion: "other" }, { offset: 1 }, { bytes: 5 }, { length: 9 }, { eof: true }]) {
    await assert.rejects(readPreviewBytes(async () => window(0, [1, 2], broken), options()));
  }
  await assert.rejects(readPreviewBytes(async () => window(0, []), options()));
});

test("derived reader rejects oversize before reading and cancellation after an await", async () => {
  let called = false;
  await assert.rejects(readPreviewBytes(async () => { called = true; return window(0, []); }, { ...options(), maxBytes: 2 }));
  assert.equal(called, false);
  const abort = new AbortController();
  await assert.rejects(readPreviewBytes(async () => { abort.abort(); return window(0, [1, 2]); }, { ...options(), signal: abort.signal }), { name: "AbortError" });
});
