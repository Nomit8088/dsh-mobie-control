import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { normalizeResourcePath, parseViewerMessage, viewerNeedsResourceDiscovery, validateViewerInput, inlineJson, VIEWER_LIMITS } from "../src/preview/viewer/model.ts";
import { buildViewerDocument, parseViewerResourceMessage } from "../src/preview/viewer/document.ts";
import { viewerJavaScript, pdfWorkerJavaScript, spreadsheetWorkerJavaScript, pdfAssetBase64 } from "../src/preview/viewer/viewer.generated.ts";

const nonce = "b8db49ed-243e-4f6c-8024-d90653c77bda";
const input = (overrides = {}) => ({ mode: "html", name: "index.html", nonce, content: "<h1>示例</h1>", ...overrides });

test("relative dependency paths are decoded once and refuse filesystem escapes", () => {
  assert.equal(normalizeResourcePath("./assets/a%20b.js?rev=1#main"), "assets/a b.js");
  assert.equal(normalizeResourcePath("a//b.css"), "a/b.css");
  for (const path of ["../a.js", "a/../b.js", "%2e%2e/a.js", "/a.js", "//host/a.js", "https://host/a.js", "file:///x", "C:/x.js", "a\\b.js", "a%00.js", "%E0%A4%A", " javascript:a", "data:x"]) assert.equal(normalizeResourcePath(path), null, path);
  // Percent/query/fragment characters after decoding are deliberately unsupported, matching the Host.
  for (const path of ["a%252ejs", "a%23b.js", "a%3fb.js", "a%2fb.js", "a%5cb.js"]) assert.equal(normalizeResourcePath(path), null);
});

test("only the discovery root's nonce authorizes a bounded resource list", () => {
  const raw = JSON.stringify({ type: "resource-list", nonce, paths: ["a.js", "a.js", "styles/a.css"] });
  assert.deepEqual(parseViewerMessage(raw, nonce), { type: "resource-list", nonce, paths: ["a.js", "styles/a.css"] });
  assert.deepEqual(parseViewerResourceMessage(raw, nonce), parseViewerMessage(raw, nonce));
  assert.equal(parseViewerMessage(raw, "another-document"), null);
  assert.equal(parseViewerMessage(JSON.stringify({ type: "resource-list", nonce, paths: ["%2e%2e/a.js"] }), nonce), null);
  assert.equal(parseViewerMessage(JSON.stringify({ type: "resource-list", nonce, paths: Array(65).fill("a.js") }), nonce), null);
  assert.equal(parseViewerMessage(JSON.stringify({ type: "native-command", nonce, paths: [] }), nonce), null);
  assert.deepEqual(parseViewerMessage(JSON.stringify({ type: "error", nonce, message: "无法读取" }), nonce), { type: "error", nonce, message: "无法读取" });
});

test("resource discovery is a separate mount and static HTML never asks for files", () => {
  assert.equal(viewerNeedsResourceDiscovery(input()), false);
  assert.equal(viewerNeedsResourceDiscovery(input({ interactive: true })), true);
  assert.equal(viewerNeedsResourceDiscovery(input({ interactive: true, resources: {} })), false);
  assert.equal(viewerNeedsResourceDiscovery(input({ mode: "markdown" })), true);
  assert.equal(viewerNeedsResourceDiscovery(input({ mode: "markdown", resources: {} })), false);
  assert.equal(viewerNeedsResourceDiscovery(input({ mode: "pdf" })), false);
});

test("renderer budgets refuse malformed or oversized resources before allocation", () => {
  assert.doesNotThrow(() => validateViewerInput(input({ resources: { "a.js": { base64: "eA==", mime: "text/javascript" } } })));
  assert.throws(() => validateViewerInput(input({ resources: { "a.js": { base64: "!!!", mime: "text/javascript" } } })), /编码/);
  assert.throws(() => validateViewerInput(input({ resources: { "../a.js": { base64: "", mime: "text/javascript" } } })), /路径/);
  assert.throws(() => validateViewerInput(input({ resources: { "a.js": { base64: "", mime: "text/javascript;evil" } } })), /类型/);
  const large = Buffer.alloc(VIEWER_LIMITS.resourceBytes + 1).toString("base64");
  assert.throws(() => validateViewerInput(input({ resources: { "a.js": { base64: large, mime: "text/javascript" } } })), /4 MiB/);
});

test("inline payload cannot escape scripts even through malicious source or names", () => {
  const payload = { content: '</script><script>alert("x")</script>\u2028\u2029', name: "<img src=x onerror=alert(1)>" };
  const serialized = inlineJson(payload);
  assert.equal(serialized.includes("<"), false);
  assert.equal(serialized.includes("\u2028"), false);
  assert.deepEqual(JSON.parse(serialized), payload);
  const document = buildViewerDocument(input(payload));
  assert.equal(document.includes(payload.name), false);
  assert.equal(document.includes(payload.content), false);
  assert.match(document, /connect-src 'none'/);
  assert.match(document, /object-src 'none'/);
  assert.equal((document.match(/<script>/g) ?? []).length, 2);
});

test("all browser bundles are standalone syntax-valid programs with offline PDF data", () => {
  assert.doesNotThrow(() => new vm.Script(viewerJavaScript));
  assert.doesNotThrow(() => new vm.Script(spreadsheetWorkerJavaScript));
  assert.ok(pdfWorkerJavaScript.length > 100_000);
  assert.ok(Object.keys(pdfAssetBase64).some((key) => key.endsWith(".bcmap")));
  assert.ok(Object.keys(pdfAssetBase64).some((key) => key.endsWith(".wasm")));
  assert.ok(Object.keys(pdfAssetBase64).some((key) => key.startsWith("standard_fonts/")));
});
