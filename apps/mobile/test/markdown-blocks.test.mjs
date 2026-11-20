import assert from "node:assert/strict";
import test from "node:test";

import { parseMarkdown } from "../src/ui/codex/markdown.ts";

test("parseMarkdown splits fences, headings, and paragraphs", () => {
  const blocks = parseMarkdown("# Title\n\nhello\nworld\n\n```ts\nconst n = 1;\n```\n");
  assert.deepEqual(blocks, [
    { type: "heading", level: 1, text: "Title" },
    { type: "paragraph", text: "hello\nworld" },
    { type: "code", language: "ts", text: "const n = 1;" },
  ]);
});
