import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import * as XLSX from "xlsx";
import { normalizeResourcePath, parseViewerMessage, viewerNeedsResourceDiscovery, validateViewerInput, inlineJson, VIEWER_LIMITS } from "../src/preview/viewer/model.ts";
import { parseDelimited, parseWorkbook } from "../src/preview/viewer/spreadsheet.ts";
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

test("CSV and TSV preserve literal values, empty fields, escapes and quoted newlines", () => {
  assert.deepEqual(parseDelimited('001,"=SUM(A1:A2)","a,b"\r\n"two\nlines","a""b",\r\n', ","), [["001", "=SUM(A1:A2)", "a,b"], ["two\nlines", 'a"b', ""]]);
  assert.deepEqual(parseDelimited("a\tb\n\t", "\t"), [["a", "b"], ["", ""]]);
  for (const value of ['"unclosed', 'x"y', '"x"junk']) assert.throws(() => parseDelimited(value, ","), /引号/);
  const result = parseWorkbook(new TextEncoder().encode('001,=1+1,true,2026-01-01'), "values.csv");
  assert.equal(result.sheets[0].cells.A1.value, "001");
  assert.equal(result.sheets[0].cells.B1.value, "=1+1");
  assert.equal(result.sheets[0].cells.B1.formula, undefined);
  assert.equal(result.formulaCount, 0);
});

test("XLSX and XLS show saved source values and formulas without evaluating them", () => {
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([[7, "001"], [3, "text"]]);
  sheet.C1 = { t: "n", v: 10, f: "SUM(A1:A2)" };
  sheet.C2 = { t: "n", f: "A1*999" };
  sheet["!ref"] = "A1:C2";
  XLSX.utils.book_append_sheet(workbook, sheet, "工作表一");
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["<script>x</script>"]]), "第二张");
  for (const bookType of ["xlsx", "xls"]) {
    const encoded = XLSX.write(workbook, { type: "buffer", bookType });
    const result = parseWorkbook(new Uint8Array(encoded), "workbook." + bookType);
    assert.equal(result.sheets.length, 2);
    assert.equal(result.sheets[0].cells.B1.value, "001");
    assert.equal(result.sheets[0].cells.C1.value, "10");
    // XLS writers may discard formula text; the viewer must still never calculate source cells.
    assert.equal(result.sheets[0].cells.A1.value, "7");
    assert.equal(result.sheets[1].cells.A1.text, "<script>x</script>");
    if (bookType === "xlsx") assert.equal(result.sheets[0].cells.C1.formula, "SUM(A1:A2)");
  }
});

test("spreadsheet rectangle budget counts empty cells and invalid encoding fails", () => {
  assert.throws(() => parseWorkbook(Uint8Array.from([0xff, 0xfe, 0x00]), "bad.csv"));
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([["small"]]);
  sheet["!ref"] = "A1:A250001";
  XLSX.utils.book_append_sheet(workbook, sheet, "huge");
  const encoded = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
  assert.throws(() => parseWorkbook(new Uint8Array(encoded), "huge.xlsx"), /250000/);
});
