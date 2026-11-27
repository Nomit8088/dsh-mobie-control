import assert from "node:assert/strict";
import test from "node:test";
import { appendDiffQuote, formatDiffQuote, resolveDiffLineRange } from "../src/chat/diff-quote.ts";
import { diffLanguageForPath, MAX_HIGHLIGHT_LINE_LENGTH, SYNTAX_COLORS, tokenizeCodeLine } from "../src/ui/codex/diff-highlight.ts";

test("diffLanguageForPath maps supported source extensions and ignores unknown paths", () => {
  assert.equal(diffLanguageForPath("src/app.ts"), "typescript");
  assert.equal(diffLanguageForPath("src/View.tsx"), "tsx");
  assert.equal(diffLanguageForPath("scripts/run.py"), "python");
  assert.equal(diffLanguageForPath("config/data.json"), "json");
  assert.equal(diffLanguageForPath("scripts/check.sh"), "bash");
  assert.equal(diffLanguageForPath("README.md"), "markdown");
  assert.equal(diffLanguageForPath("Makefile"), null);
  assert.equal(diffLanguageForPath(".env"), null);
  assert.equal(diffLanguageForPath("notes.unknown"), null);
});

test("tokenizeCodeLine highlights code tokens and merges adjacent segments", () => {
  const tsSegments = tokenizeCodeLine("const count = 42; // items", "typescript");
  assert.ok(tsSegments.length >= 4);
  assert.equal(tsSegments.map((s) => s.text).join(""), "const count = 42; // items");
  assert.ok(tsSegments.some((s) => s.kind === "keyword" && s.text.includes("const")));
  assert.ok(tsSegments.some((s) => s.kind === "number" && s.text === "42"));
  assert.ok(tsSegments.some((s) => s.kind === "comment" && s.text.includes("// items")));

  for (let i = 1; i < tsSegments.length; i += 1) {
    assert.notEqual(tsSegments[i - 1].kind, tsSegments[i].kind);
  }

  const pySegments = tokenizeCodeLine("def greet(name): return 'hi'", "python");
  assert.ok(pySegments.some((s) => s.kind === "keyword" && s.text === "def"));
  assert.ok(pySegments.some((s) => s.kind === "string" && s.text === "'hi'"));

  const jsonSegments = tokenizeCodeLine('{"enabled": true}', "json");
  assert.ok(jsonSegments.some((s) => s.kind === "property" && s.text.includes("enabled")));

  const bashSegments = tokenizeCodeLine("pnpm test:app", "bash");
  assert.equal(bashSegments.map((s) => s.text).join(""), "pnpm test:app");

  assert.deepEqual(tokenizeCodeLine("", "typescript"), []);
  assert.deepEqual(tokenizeCodeLine("plain line", null), [{ text: "plain line", kind: "plain" }]);

  const oversized = "x".repeat(MAX_HIGHLIGHT_LINE_LENGTH + 1);
  assert.deepEqual(tokenizeCodeLine(oversized, "typescript"), [{ text: oversized, kind: "plain" }]);
  assert.ok(SYNTAX_COLORS.dark.keyword !== SYNTAX_COLORS.light.keyword);
});

test("resolveDiffLineRange prefers newLine numbers and falls back to deleted oldLine", () => {
  assert.deepEqual(
    resolveDiffLineRange([
      { prefix: "-", oldLine: 10, content: "old" },
      { prefix: "+", newLine: 12, content: "new1" },
      { prefix: "+", newLine: 13, content: "new2" },
    ]),
    { start: 12, end: 13, oldOnly: false },
  );

  assert.deepEqual(
    resolveDiffLineRange([
      { prefix: "-", oldLine: 20, content: "del1" },
      { prefix: "-", oldLine: 21, content: "del2" },
    ]),
    { start: 20, end: 21, oldOnly: true },
  );

  assert.equal(resolveDiffLineRange([{ prefix: " ", content: "no numbers" }]), null);
});

test("formatDiffQuote and appendDiffQuote produce clean markdown diff snippets", () => {
  const single = formatDiffQuote({
    path: "src/app.ts",
    lines: [{ prefix: "+", newLine: 7, content: "return true;" }],
  });
  assert.equal(single, "关于 `src/app.ts`（L7）：\n```diff\n+return true;\n```\n\n");

  const deleted = formatDiffQuote({
    path: "src/app.ts",
    lines: [
      { prefix: "-", oldLine: 4, content: "a()" },
      { prefix: "-", oldLine: 5, content: "b()" },
    ],
  });
  assert.match(deleted, /^关于 `src\/app\.ts`（旧 L4-L5）：/);

  const appended = appendDiffQuote("请调整这里", {
    path: "src/app.ts",
    lines: [{ prefix: "+", newLine: 7, content: "return true;" }],
  });
  assert.equal(appended, "请调整这里\n\n关于 `src/app.ts`（L7）：\n```diff\n+return true;\n```\n\n");

  const clamped = formatDiffQuote({
    path: "big.ts",
    lines: Array.from({ length: 40 }, (_, i) => ({
      prefix: "+",
      newLine: i + 1,
      content: "const veryLongVariableName = 'abcdefghijklmnopqrstuvwxyz';",
    })),
  }, 240);
  assert.ok(clamped.length <= 240);
  assert.ok(clamped.includes("\n…\n```"));
});
