import { markdownLinkPairs, markdownMathEnd, parseMarkdownWithPositions, type MarkdownNode, type PositionedMarkdownBlock } from "../ui/codex/markdown.ts";
import { changedBlock, restartBlock, streamBlocks, type Checkpoint, type ReplyStream } from "./bot-reply-stream.ts";

/** scope 为调用方现有的账号、节点、Bot、空间、话题和连接代次隔离键。 */
export type ReplySource = {
  scope: string;
  text: string;
  sourceRevision: number | string;
} & ({ turnId: string; messageId?: string } | { turnId?: undefined; messageId: string });

export interface ReplyPart {
  key: string;
  kind: "text" | "table" | "code";
  start: number;
  end: number;
  nodes: MarkdownNode[];
  layout: "bubble" | "wide" | "outer";
  stable: boolean;
}

export interface ReplyPlan {
  groupKey: string;
  sourceRevision: ReplySource["sourceRevision"];
  parts: ReplyPart[];
  state: "static" | "streaming";
  stream?: ReplyStream;
}

// 顶层节点与计划同寿命。章节定位不改变共享 Markdown AST 的结构。
const nodeStarts = new WeakMap<MarkdownNode, number>();
export function replyNodeStart(node: MarkdownNode): number | undefined {
  return nodeStarts.get(node);
}

const segmenter = typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter("zh", { granularity: "grapheme" }) : undefined;

function width(text: string): number {
  let units = 0;
  // 仅估宽，缺少 Segmenter 时将常见组合字符、旗帜和 ZWJ 序列视作一个字素。
  const clusters = segmenter?.segment(text) ?? text.matchAll(/\p{Regional_Indicator}{2}|.(?:\p{M}|\p{Emoji_Modifier}|\u200d.)*/gsu);
  for (const item of clusters) {
    const cluster = "segment" in item ? item.segment : item[0];
    units += /^[\x00-\x7f\p{Script=Latin}]/u.test(cluster) ? 0.55 : 1;
    if (units > 90) break;
  }
  return units;
}

// 仅保护原语法无法完整表示的字面内容，不解释公式或解析远程资源。
function* protectedBlocks(text: string, blocks: PositionedMarkdownBlock[]): Generator<PositionedMarkdownBlock & { ambiguous?: boolean }> {
  let pairs: ReturnType<typeof markdownLinkPairs> | undefined;
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i]!;
    if (block.deferred || (block.node.type !== "paragraph" && block.node.type !== "heading")) {
      yield block;
      continue;
    }
    const start = block.start;
    let end = block.end;
    let literal = false;
    let ambiguous = false;
    let closer = "";
    for (let j = start; j < end || closer; j += 1) {
      if (j >= end) {
        literal = true;
        if (i + 1 === blocks.length) break;
        end = blocks[++i]!.end;
      }
      const char = text[j]!;
      if (closer.startsWith("`")) {
        if (char !== "`") continue;
        const run = /^`+/.exec(text.slice(j))![0];
        if (run === closer) closer = "";
        j += run.length - 1;
      } else if (closer && text.startsWith(closer, j)) {
        j += closer.length - 1;
        closer = "";
      } else if (!closer && (char === "$" || char === "\\")) {
        const mathEnd = markdownMathEnd(text, j, end);
        if (mathEnd !== undefined) {
          j = mathEnd - 1;
        } else if (text.startsWith("$$", j) || text.startsWith("\\[", j)) {
          // 只有显式块公式可跨段占用后续结构，普通金额不能打开容器。
          closer = char === "$" ? "$$" : "\\]";
          literal = true;
          j += 1;
        } else if (char === "\\") j += 1;
      } else if (char === "\\") {
        j += 1;
      } else if (!closer && char === "`") {
        closer = /^`+/.exec(text.slice(j))![0];
        j += closer.length - 1;
      } else if (!closer && (char === "[" || (char === "!" && text[j + 1] === "["))) {
        pairs ??= markdownLinkPairs(text);
        const label = pairs.brackets.get(char === "!" ? j + 1 : j);
        if (label === undefined) {
          ambiguous = true;
          if (char === "!") {
            literal = true;
            i = blocks.length - 1;
            end = blocks[i]!.end;
            break;
          }
          continue;
        }
        const marker = text[label + 1];
        const target = marker === "(" ? pairs.parens.get(label + 1) : marker === "[" ? pairs.brackets.get(label + 1) : label;
        if (char === "!" || marker === "[" || marker === ":" || target === undefined || target >= end) literal = true;
        j = target ?? text.length;
        while (j >= end && i + 1 < blocks.length) end = blocks[++i]!.end;
        const next = blocks[i + 1];
        if (marker === "[" && next?.node.type === "paragraph" && /^\s*\[[^\]]+\]:/.test(text.slice(next.start, next.end))) {
          end = next.end;
          i += 1;
        }
      }
    }
    if (literal) yield { start, end, ambiguous, node: { type: "paragraph", children: [{ type: "text", content: text.slice(start, end) }] } };
    else yield ambiguous ? { ...block, ambiguous } : block;
  }
}

function independent(before: string, after: string): boolean {
  if (!/[。！？!?….][”’」』）)]*$/u.test(before) || /[：:]$/u.test(after)) return false;
  if (/^(这|那|它|其|因此|所以|因为|由于|于是|如果|而|但|不过|并且|也就是说|例如|比如|接着|然后|从而|因而|换句话说|基于此)/u.test(after)) return false;
  return /[？?][”’」』）)]*$/u.test(after) || /^(另外|此外|还有|补充|提醒|注意|再看|结论|总之|最后提醒|顺便)/u.test(after);
}

/** text 始终是完整公开正文。append 只用于同轮纯追加，替换与清空走 final。 */
export function planReply(source: ReplySource, previous?: ReplyPlan, delta?: "append" | "final"): ReplyPlan {
  const { scope, messageId, turnId, text, sourceRevision } = source;
  const groupKey = JSON.stringify(turnId === undefined ? [scope, "message", messageId] : [scope, "turn", turnId]);
  const streaming = delta === "append";
  const candidate = delta && previous?.groupKey === groupKey ? previous.stream : undefined;
  const old = streaming && candidate && text.length < candidate.text.length ? undefined : candidate;
  let from = old ? streaming ? old.restart : changedBlock(old, text) : 0;
  const prior = old?.blocks.at(-1);
  if (!streaming && prior && (prior.deferred || prior.node.type === "list" || prior.node.type === "quote" ||
    (prior.node.type === "table" && prior.node.partialRow))) from = Math.min(from, old!.blocks.length - 1);
  const before = old?.blocks[from - 1];
  const parts = before ? previous!.parts.slice(0, before.part + 1) : [];
  if (before) {
    const part = parts[before.part]!;
    parts[before.part] = { ...part, stable: true, layout: before.layout, end: before.end, nodes: part.nodes.slice(0, before.nodeCount) };
  }
  let outer = before?.outer ?? false;
  let bubbles = before?.bubbles ?? 0;
  let previousType = before?.node.type;
  let previousText = before?.node.type === "paragraph" ? text.slice(before.start, before.end).trim() : "";
  let accumulated = before?.accumulated ?? 0;
  const checkpoints = old?.blocks.slice(0, from) ?? [];
  const resume = streaming ? old?.blocks[from] : undefined;
  const base = resume?.start ?? before?.end ?? 0;
  const tail = text.slice(base);
  const blocks = streaming ? streamBlocks(tail, resume) : parseMarkdownWithPositions(tail, { literalMath: true });
  for (const block of protectedBlocks(tail, blocks)) {
    const { node } = block;
    const start = base + block.start, end = base + block.end;
    nodeStarts.set(node, start);
    const kind = node.type === "table" || node.type === "code" ? node.type : "text";
    const last = parts.at(-1);
    const raw = kind === "text" ? text.slice(start, end).trim() : "";
    const units = width(raw);
    if (last && previousType === "heading" && kind !== "text") last.layout = "wide";
    const merge = kind === "text" && last?.kind === "text" && (node.type !== "heading" || previousType === "heading") &&
      (previousType !== "paragraph" || node.type !== "paragraph" || !independent(previousText, raw));
    if (merge) {
      last.end = end;
      last.nodes.push(node);
      accumulated += units;
      if (previousType === "heading" || units > 72 || accumulated >= 90) last.layout = "wide";
    } else {
      accumulated = units;
      const wide = kind !== "text" || units > 72 || bubbles >= 3;
      // 顶层块非空且不重叠，静态计划的同起点序号恒为 0。
      parts.push({ key: `${groupKey}:${start}:0`, kind, start, end, nodes: [node], stable: true,
        layout: wide ? "wide" : outer ? "outer" : "bubble" });
    }
    if (parts.at(-1)!.layout === "wide") {
      outer = true;
      bubbles = 0;
    } else if (!merge) bubbles += 1;
    previousType = node.type;
    previousText = raw;
    if (streaming) checkpoints.push({ ...block, start, end, lastItem: block.lastItem === undefined ? undefined : base + block.lastItem,
      part: parts.length - 1, nodeCount: parts.at(-1)!.nodes.length, layout: parts.at(-1)!.layout, accumulated, bubbles, outer });
  }
  if (!streaming) {
    // 流中临时扩宽的泡在权威终帧恢复与静态相同的布局。
    for (const b of checkpoints) {
      const part = parts[b.part]!;
      const next = parts[b.part + 1];
      const layout = b.node.type === "heading" && next && next.kind !== "text" ? "wide" : b.layout;
      if (part.end === b.end && (!part.stable || part.layout !== layout)) parts[b.part] = { ...part, stable: true, layout };
    }
    return { groupKey, sourceRevision, parts, state: "static" };
  }
  const restart = restartBlock(text, checkpoints, from);
  const pending = checkpoints[restart];
  const separated = pending && !pending.ambiguous && /^(?:\r\n|\r(?!\n)|\n)[ \t]*[\r\n]/.test(text.slice(pending.end));
  const open = Math.max(0, (pending?.part ?? 0) - (separated ? 0 : 1));
  for (let i = open; i < parts.length; i++) {
    const part = parts[i]!;
    const prev = old && previous!.parts[i];
    const widened = prev && prev.key === part.key && prev.layout === "wide";
    parts[i] = prev?.stable && prev.end === part.end ? prev : { ...part, stable: false, layout: widened ? "wide" : part.layout };
  }
  for (let i = open - 1; i >= 0; i--) {
    if (old && previous!.parts[i]?.stable) { parts[i] = previous!.parts[i]!; break; }
    if (!parts[i]!.stable) parts[i] = { ...parts[i]!, stable: true };
  }
  return { groupKey, sourceRevision, parts, state: "streaming", stream: { text, blocks: checkpoints, restart } };
}
