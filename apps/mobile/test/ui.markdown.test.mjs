import test from "node:test";
import assert from "node:assert/strict";

import { parseMarkdownBlocks, summarizeToolArgs } from "../src/ui/codex/markdown.ts";

test("parseMarkdownBlocks returns empty array for empty input", () => {
  assert.deepEqual(parseMarkdownBlocks(""), []);
});

test("parseMarkdownBlocks returns single text block when no code block exists", () => {
  const result = parseMarkdownBlocks("Hello world, this is a plain message.");
  assert.equal(result.length, 1);
  assert.equal(result[0]?.type, "text");
  assert.equal(result[0]?.content, "Hello world, this is a plain message.");
});

test("parseMarkdownBlocks splits text and fenced code blocks", () => {
  const md = `Here is the command:
\`\`\`bash
npm run test
\`\`\`
And here is more text.`;

  const blocks = parseMarkdownBlocks(md);
  assert.equal(blocks.length, 3);
  assert.equal(blocks[0]?.type, "text");
  assert.match(blocks[0]?.content ?? "", /Here is the command:/);

  assert.equal(blocks[1]?.type, "code");
  assert.equal(blocks[1]?.language, "bash");
  assert.equal(blocks[1]?.content, "npm run test");

  assert.equal(blocks[2]?.type, "text");
  assert.match(blocks[2]?.content ?? "", /And here is more text\./);
});

test("parseMarkdownBlocks handles code block at the start and unlabelled code", () => {
  const md = `\`\`\`
console.log("hello");
\`\`\`
Done.`;

  const blocks = parseMarkdownBlocks(md);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0]?.type, "code");
  assert.equal(blocks[0]?.language, undefined);
  assert.equal(blocks[0]?.content, 'console.log("hello");');
  assert.equal(blocks[1]?.type, "text");
});

test("summarizeToolArgs extracts common keys from JSON arguments", () => {
  assert.equal(summarizeToolArgs('{"command":"git status"}'), "command: git status");
  assert.equal(summarizeToolArgs('{"file_path":"apps/mobile/src/App.tsx"}'), "file_path: apps/mobile/src/App.tsx");
  assert.equal(summarizeToolArgs("just plain text argument"), "just plain text argument");
  assert.equal(summarizeToolArgs(""), "");
});
