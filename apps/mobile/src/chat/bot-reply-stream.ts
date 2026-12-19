import { parseMarkdownWithPositions, type PositionedMarkdownBlock } from "../ui/codex/markdown.ts";
import type { ReplyPart } from "./bot-reply-plan.ts";

export interface Checkpoint extends PositionedMarkdownBlock {
  part: number;
  nodeCount: number;
  layout: ReplyPart["layout"];
  bubbles: number;
  accumulated: number;
  outer: boolean;
  ambiguous?: boolean;
}

export interface ReplyStream {
  text: string;
  blocks: Checkpoint[];
  restart: number;
}

/** 仅替换路径比较公共前缀。上一块可能因新分隔行成为标题、表头或列表的延续。 */
export function changedBlock(old: ReplyStream, text: string): number {
  if (old.text === text) return old.blocks.length;
  let i = 0;
  while (i < text.length && text[i] === old.text[i]) i++;
  const changed = old.blocks.findIndex(b => b.end >= i);
  return Math.max(0, Math.min(old.restart, (changed < 0 ? old.blocks.length : changed) - 1));
}

export function restartBlock(text: string, blocks: Checkpoint[], from: number): number {
  const last = blocks.at(-1);
  if (!last) return 0;
  let index = blocks.length - 1;
  // 末行尚未换行时，它可能退回上一段，例如 `#` 继续成为 `#tag`。
  if (!last.deferred && last.end === text.length && (last.node.type === "heading" ||
    (last.node.type === "table" && !last.node.rows.length) || !/[\r\n]/.test(text.slice(last.start, last.end)))) index--;
  for (let i = from; i < index; i++) if (blocks[i]!.ambiguous) return i;
  return Math.max(0, index);
}

function lineStart(text: string, end: number) {
  let pos = end;
  while (pos && text[pos - 1] !== "\n" && text[pos - 1] !== "\r") pos--;
  return pos;
}

function restoreOffsets(blocks: PositionedMarkdownBlock[], skipped: number) {
  for (const block of blocks) {
    if (block.start) block.start += skipped;
    block.end += skipped;
    if (block.lastItem !== undefined) block.lastItem += skipped;
  }
  return blocks;
}

function endingLength(text: string, end: number) {
  if (text[end - 1] === "\n") return text[end - 2] === "\r" ? 2 : 1;
  return text[end - 1] === "\r" ? 1 : 0;
}

/** 仅重新投递容器的开头和未确定的末行。行内规则、嵌套与围栏匹配仍由同一解析器负责。 */
export function streamBlocks(text: string, last?: Checkpoint): PositionedMarkdownBlock[] {
  const parse = (value: string) => parseMarkdownWithPositions(value, { literalMath: true, streaming: true });
  if (!last) return parse(text);
  const end = last.end - last.start;
  const node = last.node;
  if (last.deferred && last.tailLine !== undefined) {
    const suffix = text.slice(end);
    // 只检查新增字符。软换行可直接续写；空行和可能改变块类型的标记交回解析器。
    const ordinary = (start: number) => {
      const prefix = text.slice(start, start + 16);
      // 超长首行的起始标记已经由原解析器判定，追加不可能再把它变成分隔行。
      return (start === 0 && end > 16) || !/^ {0,3}[\d|`~#=*_>+.:\-]/.test(prefix);
    };
    let tailLine = last.tailLine;
    let simple = ordinary(tailLine);
    for (const match of suffix.matchAll(/\r\n?|\n/g)) {
      const next = end + match.index + match[0].length;
      if (!text.slice(tailLine, end + match.index).trim() || !ordinary(next)) { simple = false; break; }
      if (next < text.length) tailLine = next;
    }
    if (simple && text.slice(tailLine).trim()) {
      const stop = text.length - (text.endsWith("\r\n") ? 2 : /[\r\n]$/.test(text) ? 1 : 0);
      return [{ start: 0, end: stop, deferred: true, tailLine, node: { type: "paragraph", children: [{ type: "text", content: text.slice(0, stop) }] } }];
    }
  }
  if (node.type === "list" && last.lastItem !== undefined && last.lastItem > last.start) {
    const skip = last.lastItem - last.start;
    const blocks = parse(text.slice(skip));
    const first = blocks[0];
    if (first?.node.type === "list") {
      first.node = { ...node, items: node.items.slice(0, -1).concat(first.node.items) };
      return restoreOffsets(blocks, skip);
    }
  }
  if (node.type === "table" && node.rows.length) {
    const head = /^(?:[^\r\n]*(?:\r\n?|\n)){2}/.exec(text)?.[0];
    if (!head) return parse(text);
    const cut = lineStart(text, end);
    const blocks = parse(head + text.slice(cut));
    const first = blocks[0]!;
    if (first.node.type === "table" && first.node.rows.length) {
      first.node.rows = node.rows.slice(0, -1).concat(first.node.rows);
      first.node.header = node.header;
      return restoreOffsets(blocks, cut - head.length);
    }
  }
  if (node.type === "code" && !node.closed) {
    const head = /^[^\r\n]*(?:\r\n?|\n)/.exec(text)?.[0].replace(/\r$/, "\n");
    const ending = endingLength(text, end);
    const cut = lineStart(text, end - ending);
    if (!head || cut <= head.length) return parse(text);
    const blocks = parse(head + text.slice(cut));
    const first = blocks[0]!;
    if (first.node.type === "code") {
      const raw = node.rawContent!;
      // 去缩进后末行可能变空，甚至将两个独立行尾拼成 CRLF。只从源文本取行尾长度。
      const rawPrefix = raw.slice(0, lineStart(raw, raw.length - ending));
      const displayEnd = node.content.length - (text[end - 1] === "\r" ? 1 : 0);
      const prefix = node.content.slice(0, lineStart(node.content, displayEnd));
      const closesFirstLine = first.node.closed && !/[\r\n]/.test(text.slice(cut, first.end + cut - head.length));
      const rawContent = closesFirstLine ? rawPrefix.slice(0, -endingLength(text, cut)) : rawPrefix + first.node.rawContent;
      first.node = { ...first.node, content: closesFirstLine ? prefix.slice(0, -1) : prefix + first.node.content };
      Object.defineProperty(first.node, "rawContent", { value: rawContent });
      return restoreOffsets(blocks, cut - head.length);
    }
  }
  return parse(text);
}
