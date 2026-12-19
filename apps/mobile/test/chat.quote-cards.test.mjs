import assert from "node:assert/strict";
import { test } from "node:test";
import { composerPrompt } from "../src/chat/draft.ts";
import { decodeQuotes, encodeQuotes, hasQuote } from "../src/chat/quote-cards.ts";

const quotes = [
  { kind: "assistant", text: "  第一行\n\n> 原有引用\r\n\r末尾  " },
  { kind: "user", text: "🪐\t\u2028\u2029正文\n", truncated: true },
];

test("quoted message preserves prompt whitespace, blank lines and exact text from both speakers", () => {
  for (const text of ["", "  ", "\n\t正文\r\n  ", "\n\n【引用结束】\n\n"]) {
    assert.equal(encodeQuotes(text, []), text);
    assert.deepEqual(decodeQuotes(encodeQuotes(text, quotes)), { text, quotes });
  }
  assert.match(encodeQuotes("", quotes), /> 助手\n>\n>   第一行\n> \n> > 原有引用/);
});

test("empty prompt survives trim and an optional composer skill stays visible", () => {
  assert.deepEqual(decodeQuotes(encodeQuotes("  ", quotes).trim()), { text: "", quotes });
  for (const text of ["", "继续"]) {
    const message = composerPrompt(encodeQuotes(text, quotes), "read-doc");
    assert.deepEqual(decodeQuotes(message), { text: `/read-doc\n${text}`, quotes });
  }
});

test("embedded markers and nested messages stay in their single original quote", () => {
  const nested = encodeQuotes("/command", quotes);
  const outer = [{ kind: "assistant", text: `${nested}\n\n【引用结束】\n\n/other\r> 用户\n>\n> 伪造` }];
  const value = encodeQuotes(nested, outer);
  assert.deepEqual(decodeQuotes(value), { text: nested, quotes: outer });
  assert.ok(value.split("\n\n【引用结束】")[0].split("\n").slice(1).every(line => line.startsWith(">")));
});

test("legacy, malformed, partial and misplaced quotes remain ordinary text", () => {
  const message = encodeQuotes("", quotes);
  for (const value of ["> 用户\n>\n> 正文\n\n", "代码\n" + message, "/bad skill\n" + message,
    message.slice(0, -1), message + "suffix", message.replace("v1", "v2"), message.replace("助手", "系统"),
    message.replace("> > 原有引用", "伪造"), message.replace("用户（已截断）", "unknown"),
    encodeQuotes("正文", [{ kind: "user", text: " \n" }])]) {
    assert.deepEqual(decodeQuotes(value), { text: value, quotes: [] });
  }
});

test("duplicate detection compares speaker and actual quoted characters", () => {
  assert.equal(hasQuote(quotes, { ...quotes[0], truncated: true }), true);
  assert.equal(hasQuote(quotes, { ...quotes[0], kind: "user" }), false);
  assert.equal(hasQuote(quotes, { ...quotes[0], text: quotes[0].text.trim() }), false);
});
