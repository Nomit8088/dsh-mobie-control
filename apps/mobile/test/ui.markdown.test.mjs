import test from "node:test";
import assert from "node:assert/strict";

import { parseMarkdownBlocks, summarizeToolArgs, parseMarkdown, parseMarkdownInline, safeMarkdownUrl } from "../src/ui/codex/markdown.ts";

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

const plain = (nodes) => nodes.map((node) => "content" in node ? node.content : plain(node.children)).join("");

test("display parser handles headings, paragraphs, rules and CRLF", () => {
  const blocks = parseMarkdown("# Title **bold**\r\n\r\nfirst\r\nsecond\r\n\r\nSubtitle\r\n===\r\n\r\n---");
  assert.deepEqual(blocks.map((node) => node.type), ["heading", "paragraph", "heading", "rule"]);
  assert.equal(blocks[0].level, 1);
  assert.equal(plain(blocks[0].children), "Title bold");
  assert.equal(plain(blocks[1].children), "first\nsecond");
  assert.equal(blocks[2].level, 1);
  assert.deepEqual(parseMarkdown(""), []);
});

test("inline formatting nests, preserves escapes, identifiers, code and unfinished text", () => {
  const nodes = parseMarkdownInline("**bold** *italic* ~~gone~~ ***both*** `**raw**` ``a ` b`` \\*literal\\* snake_case **stream");
  assert.deepEqual(nodes.filter((node) => node.type !== "text").map((node) => node.type), ["strong", "emphasis", "delete", "emphasis", "code", "code"]);
  assert.equal(nodes.find((node) => node.type === "emphasis" && node.children[0].type === "strong").children[0].type, "strong");
  assert.equal(plain(nodes), "bold italic gone both **raw** a ` b *literal* snake_case **stream");
  assert.deepEqual(parseMarkdownInline("`streaming"), [{ type: "text", content: "`streaming" }]);
  assert.equal(plain(parseMarkdownInline("<script>alert(1)</script>")), "<script>alert(1)</script>");
  const boldOutside = parseMarkdownInline("**bold *inside***")[0];
  assert.equal(boldOutside.type, "strong");
  assert.equal(boldOutside.children[1].type, "emphasis");
  assert.equal(plain(boldOutside.children), "bold inside");
  const italicOutside = parseMarkdownInline("*italic **inside***")[0];
  assert.equal(italicOutside.type, "emphasis");
  assert.equal(italicOutside.children[1].type, "strong");
  assert.equal(plain(italicOutside.children), "italic inside");
});

test("nested lists keep ordered start, task items, continuation and quotes", () => {
  const blocks = parseMarkdown("3. first\n   continued\n   - child **bold**\n   - [x] done\n4. second\n\n> quote\n>\n> > nested\n\nafter");
  assert.deepEqual(blocks.map((node) => node.type), ["list", "quote", "paragraph"]);
  const list = blocks[0];
  assert.equal(list.start, 3);
  assert.equal(list.items.length, 2);
  assert.equal(plain(list.items[0].children[0].children), "first\ncontinued");
  const nested = list.items[0].children[1];
  assert.equal(nested.ordered, false);
  assert.equal(nested.items[1].checked, true);
  assert.equal(blocks[1].children[1].type, "quote");
});

test("GFM tables retain alignment, escaped pipes, code pipes and rectangular rows", () => {
  const [table] = parseMarkdown("| Left | Center | Right |\n| :--- | :---: | ---: |\n| a \\| b | `x|y` | **yes** |\n| short |\n| a | b | c | ignored |");
  assert.equal(table.type, "table");
  assert.deepEqual(table.alignments, ["left", "center", "right"]);
  assert.deepEqual(table.rows.map((row) => row.map(plain)), [["a | b", "x|y", "yes"], ["short", "", ""], ["a", "b", "c"]]);
  assert.equal(parseMarkdown("a | b\n--- | nope")[0].type, "paragraph");
});

test("fences preserve literal code, support tilde/long fences and matching closers", () => {
  const blocks = parseMarkdown("before\n\n````tsx title\nconst raw = '```';\n```\n````\n\n~~~bash\necho **raw**\n~~~\nafter");
  assert.deepEqual(blocks.map((node) => node.type), ["paragraph", "code", "code", "paragraph"]);
  assert.equal(blocks[1].content, "const raw = '```';\n```");
  assert.equal(blocks[1].language, "tsx");
  assert.equal(blocks[1].closed, true);
  assert.equal(blocks[2].content, "echo **raw**");
  assert.equal(parseMarkdown("  ```js\n  let x = 1\n  ```")[0].content, "let x = 1");
});

test("streaming fences remain code until a valid closing fence arrives", () => {
  const source = "intro\n\n```ts\nconst answer = 42;\n# literal\n";
  const blocks = parseMarkdown(source);
  assert.equal(blocks[1].type, "code");
  assert.equal(blocks[1].closed, false);
  assert.equal(blocks[1].content, "const answer = 42;\n# literal");
  const completed = parseMarkdown(source + "```\n\nfinished");
  assert.equal(completed[1].closed, true);
  assert.equal(completed[1].content, blocks[1].content);
  assert.equal(completed[2].type, "paragraph");
  assert.equal(parseMarkdown("```ts")[0].type, "code");
  assert.equal(parseMarkdown("~~~\n````\n")[0].closed, false);
});

test("large unfinished streaming inline runs retain their complete visible text", () => {
  for (const content of ["[".repeat(50_000), "[x](".repeat(12_500), "*unfinished ".repeat(5_000)]) {
    assert.equal(plain(parseMarkdownInline(content)), content);
  }
});

test("links balance URL parentheses and retain local labels as text candidates", () => {
  const nodes = parseMarkdownInline('[**docs**](https://example.com/a_(b) "Title") [file](C:\\notes.txt) <https://example.com> ![alt](https://example.com/image.png)');
  const links = nodes.filter((node) => node.type === "link");
  assert.equal(links.length, 3);
  assert.equal(links[0].destination, "https://example.com/a_(b)");
  assert.equal(links[0].children[0].type, "strong");
  assert.equal(links[1].destination, "C:\\notes.txt");
  assert.equal(plain(nodes), "docs file https://example.com alt");
  const math = parseMarkdownInline("(a < b) [docs](https://example.com)");
  assert.equal(math[1].type, "link");
  assert.equal(math[1].destination, "https://example.com");
  assert.equal(parseMarkdownInline("[docs](<https://example.com/a(b>)")[0].destination, "https://example.com/a(b");
});

test("URL allowlist rejects executable, platform, relative and obfuscated targets", () => {
  for (const destination of ["https://example.com/a?x=1#p", "HTTP://example.com", "mailto:team@example.com", "tel:+123-456"]) {
    assert.equal(safeMarkdownUrl(destination), destination);
  }
  for (const destination of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,<script>", "file:///etc/passwd", "content://files/1", "intent://app", "exp://app", "//example.com", "/tmp/report.md", "C:\\notes.txt", "java\nscript:alert(1)", "https://example.com\u0000", "https:\\evil.test", "https://user:pass@example.com", "mailto:", "tel:abc", "https://"]) {
    assert.equal(safeMarkdownUrl(destination), undefined, destination);
  }
});

test("legacy fence API retains whitespace, output shape and repeated-call behavior", () => {
  const source = " \n```js\nvalue\n```\n ";
  const expected = [{ type: "text", content: " \n" }, { type: "code", language: "js", content: "value" }, { type: "text", content: "\n " }];
  assert.deepEqual(parseMarkdownBlocks(source), expected);
  assert.deepEqual(parseMarkdownBlocks(source), expected);
  assert.deepEqual(parseMarkdownBlocks("```js\nstream"), [{ type: "text", content: "```js\nstream" }]);
});
