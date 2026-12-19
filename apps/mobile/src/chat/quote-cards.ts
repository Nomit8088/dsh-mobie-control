import { isDraftSkillName } from "./draft.ts";

export type ChatQuote = { kind: "user" | "assistant"; text: string; truncated?: boolean };

const start = "【Cetus 引用 v1】\n";
const end = "\n\n【引用结束】";

export function hasQuote(quotes: readonly ChatQuote[], quote: ChatQuote): boolean {
  return quotes.some(item => item.kind === quote.kind && item.text === quote.text);
}

export function quotePreview(value: string): string {
  const { text, quotes } = decodeQuotes(value);
  return quotes.length ? `[引用 ${quotes.length} 段] ${text.trim() || quotes[0]!.text}` : value;
}

/** Plain Markdown for other clients. Prefix every line, including blank lines and embedded markers. */
export function encodeQuotes(text: string, quotes: readonly ChatQuote[]): string {
  if (!quotes.length) return text;
  const blocks = quotes.map(quote => {
    const label = quote.kind === "user" ? "用户" : "助手";
    const lines = quote.text.replace(/\r\n|[\n\r\u0085\u2028\u2029]/g, "$&> ");
    return `> ${label}${quote.truncated ? "（已截断）" : ""}\n>\n> ${lines}`;
  });
  return start + blocks.join("\n\n") + end + (text ? `\n\n${text}` : "");
}

/** Decode a single canonical envelope on user rows only. Never interpret quoted text as markup or commands. */
export function decodeQuotes(value: string): { text: string; quotes: ChatQuote[] } {
  const plain = { text: value, quotes: [] };
  let prefix = "";
  if (value.startsWith("/")) {
    const newline = value.indexOf("\n");
    if (newline < 0 || !isDraftSkillName(value.slice(1, newline))) return plain;
    prefix = value.slice(0, newline + 1);
  }
  if (!value.startsWith(start, prefix.length)) return plain;
  const boundary = value.indexOf(end, prefix.length + start.length);
  if (boundary < 0) return plain;
  const tail = value.slice(boundary + end.length);
  if (tail && !tail.startsWith("\n\n")) return plain;
  const quotes: ChatQuote[] = [];
  const blocks = value.slice(prefix.length + start.length, boundary);
  for (const block of blocks.split("\n\n")) {
    const header = /^> (用户|助手)(（已截断）)?\n>\n> /.exec(block);
    if (!header) return plain;
    const text = block.slice(header[0].length).replace(/(\r\n|[\n\r\u0085\u2028\u2029])> /g, "$1");
    if (!text.trim()) return plain;
    quotes.push({ kind: header[1] === "用户" ? "user" : "assistant", text, ...(header[2] && { truncated: true }) });
  }
  const body = tail.slice(2);
  if (prefix + encodeQuotes(body, quotes) !== value) return plain;
  return { text: prefix + body, quotes };
}
