import { createHash } from "node:crypto";
import type { BotMemoryItem } from "@dsh-mobile/protocol";
import { estimateTextTokens } from "../memory-guard.ts";
import type { ThreadMessageSnapshot } from "./thread-compactor.ts";

const limits = {
  chat: { memory: 300, recent: 1500, summary: 300 },
  work: { memory: 600, recent: 4000, summary: 800 },
  complex: { memory: 1200, recent: 12000, summary: 2000 },
};
export type ContextScene = keyof typeof limits;
type Message = ThreadMessageSnapshot & { readonly content?: unknown; readonly external?: boolean };

const prohibition = /禁止|不得|不许|不准|不能|不要|不允许|请?勿|严禁|避免|未经|切忌|不可|别(?:再|把|将|向|发|公|提|泄|透|说|写|上|下|用|给|在|告|改|动|分享|展示|暴露)|保密|不(?:要|可)?(?:透露|公开|泄露|外传|分享|披露)|\b(?:never|avoid|without|do not|don['’]t|refrain from|keep .{0,60}private|confidential)\b/i;
const restriction = /必须|只(?:能|许|允许|用|读)|务必|限制|不超过|最多|至少|确认后|先问|过敏|忌口|不吃|\b(?:must|only|allerg\w*)\b/i;
const durable = /以后|今后|往后|从(?:现在|今天|此|今)|此后|一直|一律|始终|永远|任何|每(?:次|条|一)|所有|无论|后续|接下来都|默认|改用|改为|\b(?:always|from now on|henceforth|every (?:response|answer|reply)|all (?:responses|answers|replies))\b/i;
const response = /答复|回答|回复|回应|作答|书写|输出|格式|措辞|语气|称呼|叫我|使用|采用|用|以.{1,20}语|\b(?:answer|reply|respond|responses?|answers?|replies|use|write|call me)\b/i;
const temporary = /仅这|只这|本次|本轮|这一次|这次|这条|仅限|\b(?:this time|one[- ]off|this reply|just once)\b/i;
const language = /(?:用|以|为|说|讲|换成|切换到)(?:[\p{Script=Han}]{1,7}(?:语|文(?!本)|话)|[A-Za-z]{2,20}\b)|\b(?:answer|reply|respond|write) in (?!plain\b)[a-z]+\b/iu;
const format = /格式|纯文本|项目符号|表格|列表|分点|分条|\b(?:markdown|json|plain text|bullet points?)\b/i;

function isRule(text: string) {
  return prohibition.test(text) || restriction.test(text) || (durable.test(text) && response.test(text));
}
const decision = /决定|确认采用|定为|选定|约定|敲定|达成一致|\b(?:decided|agreed|chose|decision)\b/i;
const quote = /原话|引用|原文|逐字|早先|之前的决定|当时|具体数字|\b(?:quote|verbatim|earlier|previous decision)\b/i;
const pending = /待办|未决|尚未|待确认|下一步|\b(?:pending|todo|follow[- ]?up)\b/i;
const dining = /早餐|午餐|晚餐|早饭|午饭|晚饭|吃什么|吃点|菜谱|美食|\b(?:breakfast|lunch|dinner|meal|food)\b/i;
const diet = /吃|喝|素食|口味|忌口|过敏|饮食|辣|花生|海鲜|食物|\b(?:eat|vegan|vegetarian|allerg\w*|diet|spicy)\b/i;
const resetTopic = /换个?话题|聊点别的|另一个问题|说点别的|\b(?:new topic|change the subject|unrelated question)\b/i;
const filler = /^(?:什么|怎么|今天|一个|这个|那个|我们|之前|早先|可以|一下|the|is|and|it|what|to|of|in|my|for)$/i;

// Only the owner's unquoted instruction can establish or supersede a standing preference.
// Mask examples for classification but copy the original sentence, including literal format values.
function userSentences(text: string) {
  const masked = text.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`|(?:^|(?<=\n))[ \t]*>[^\n]*|“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"|‘[^’]*’/gu,
    value => " ".repeat(value.length));
  const result = [];
  let start = 0;
  for (const piece of masked.split(/(?<=[。！？!?；;\n])|(?<=\.)(?=\s)/u)) {
    const sentence = text.slice(start, start + piece.length).trim();
    start += piece.length;
    if (!piece.trim() || /^(?:请|帮我|请帮我)?(?:翻译|润色|改写|分析这句|引用|示例|例句|原文|摘录|转述|translate\b|quote\b|example\b)/i.test(piece.trim())) continue;
    const rule = isRule(piece) && (!temporary.test(piece) || prohibition.test(piece) || /过敏|忌口/.test(piece));
    const lang = language.test(piece), style = format.test(piece);
    // Never discard a prohibition, conditional or compound rule on a mere preference change.
    const replaceable = rule && durable.test(piece) && !prohibition.test(piece) && !/如果|当我|除非|过敏|忌口|先问|至少|最多|不超过|\b(?:if|unless)\b/i.test(piece);
    const slot = replaceable && lang !== style ? (lang ? "language" : "format") : undefined;
    result.push({ sentence, rule, slot });
  }
  return result;
}

function relevance(query: string) {
  const terms = new Set<string>();
  for (const match of query.toLowerCase().matchAll(/[a-z0-9][a-z0-9_.-]+|(?=(\p{Script=Han}{2}))/gu)) {
    const term = match[1] ?? match[0];
    if (!filler.test(term)) terms.add(term);
    if (terms.size >= 32) break;
  }
  const meal = dining.test(query);
  return (text: string) => {
    if (meal) return dining.test(text) || diet.test(text);
    const lower = text.toLowerCase();
    for (const term of terms) if (lower.includes(term)) return true;
    return false;
  };
}

/** Call once on the union of currently authorized memory tiers. Preserve the original objects. */
export function selectContextMemories(items: readonly BotMemoryItem[], query: string, scene: ContextScene = "chat"): BotMemoryItem[] {
  const matches = relevance(query);
  const ranked = items.map(item => ({
    item,
    required: item.category === "rule" || isRule(item.content),
    related: matches([item.key, item.content, ...(item.tags ?? [])].join(" ")),
  }))
    .filter(({ item, required, related }) => required || related || item.category === "preference" || item.category === "profile")
    .sort((a, b) => Number(b.required) - Number(a.required) || Number(b.related) - Number(a.related)
      || Number(b.item.pinned) - Number(a.item.pinned) || a.item.memoryId.localeCompare(b.item.memoryId));
  const seen = new Set<string>();
  const selected: BotMemoryItem[] = [];
  let remaining = limits[scene].memory;
  for (const { item, required } of ranked) {
    const cost = estimateTextTokens(item.content + item.memoryId + (item.key ?? "")) + 12;
    if (seen.has(item.content) || (!required && cost > remaining)) continue;
    seen.add(item.content);
    remaining -= cost;
    selected.push(item);
  }
  return selected.sort((a, b) => a.memoryId.localeCompare(b.memoryId));
}

function toolPart(part: { type?: unknown } | null) {
  return typeof part?.type === "string" && part.type.startsWith("tool-");
}

function hasTools(message: Message) {
  const content = message.content as { parts?: unknown; toolInvocations?: unknown } | undefined;
  const parts = Array.isArray(content) ? content : content?.parts;
  return message.role === "tool" || !!content?.toolInvocations || (Array.isArray(parts) && parts.some(toolPart));
}

// Mastra stores completed inline invocations. Split adapter messages must also balance within one turn.
function completeExchange(messages: readonly Message[]): boolean {
  const calls = new Set<string>();
  const open = new Set<string>();
  for (const message of messages) {
    const content = message.content as { parts?: unknown; toolInvocations?: unknown[] } | undefined;
    const parts = Array.isArray(content) ? content : content?.parts;
    let result = false;
    for (const part of Array.isArray(parts) ? parts : []) {
      if (part?.type === "tool-invocation") {
        const invocation = part.toolInvocation;
        if (!invocation?.toolCallId || calls.has(invocation.toolCallId) || part.preliminary
            || !["result", "output-error", "output-denied"].includes(invocation.state)) return false;
        calls.add(invocation.toolCallId);
      } else if (part?.type === "tool-call") {
        if (!part.toolCallId || calls.has(part.toolCallId)) return false;
        calls.add(part.toolCallId);
        open.add(part.toolCallId);
      } else if (part?.type === "tool-result") {
        if (!open.delete(part.toolCallId)) return false;
        result = true;
      } else if (toolPart(part)) return false;
    }
    if (message.role === "tool" && !result) return false;
    if (content?.toolInvocations && (!Array.isArray(content.toolInvocations) || content.toolInvocations.some(invocation => {
      const legacy = invocation as { toolCallId?: string; state?: string } | null;
      return !legacy?.toolCallId || !calls.has(legacy.toolCallId) || legacy.state !== "result";
    }))) return false;
  }
  return open.size === 0;
}

function turnsOf(messages: readonly Message[]) {
  const turns: Message[][] = [];
  for (const message of messages) {
    if (!turns.length || message.role === "user") turns.push([]);
    turns.at(-1)!.push(message);
  }
  return turns;
}

export interface ToolReply {
  readonly userId: string;
  readonly content: { format: 2; parts: [{ type: "text"; text: string }] };
}

/** Project a completed tool turn as a question and answer. Never pass the stored tool payload to Mastra. */
export function projectToolHistory(messages: readonly Message[], availableIds: ReadonlySet<string>, scopeKey: string,
  completed: (userId: string, assistantId: string) => boolean) {
  const history: Message[] = [];
  const replies = new Map<string, ToolReply>();
  for (const turn of turnsOf(messages)) {
    const owner = turn[0]!;
    const metadata = (owner.content as { metadata?: Record<string, unknown> } | undefined)?.metadata;
    if (!turn.some(hasTools) && (!metadata?.botToolContext || turn.some(m => m.external))) {
      for (const message of turn) {
        if (message.external) break;
        history.push(message);
      }
      continue;
    }
    if (owner.role !== "user" || hasTools(owner)) continue;
    history.push(owner);
    const reply = turn.at(-1)!;
    if (metadata?.botHistoryScope !== scopeKey || reply.role !== "assistant" || !turn.every(m => availableIds.has(m.id))
      || !completeExchange(turn) || !completed(owner.id, reply.id)) continue;
    const parts = (reply.content as { parts?: unknown } | undefined)?.parts;
    if (!Array.isArray(parts)) continue;
    // Approval resume can place the final step in a separate assistant row.
    const lastTool = parts.findLastIndex(toolPart);
    const text = parts.slice(lastTool + 1).filter(p => p?.type === "text" && typeof p.text === "string").map(p => p.text).join("");
    if (!text.trim()) continue;
    const content: ToolReply["content"] = { format: 2, parts: [{ type: "text", text }] };
    replies.set(reply.id, { userId: owner.id, content });
    history.push({ ...reply, text, content });
  }
  return { history, replies };
}

/** Legacy rolling window. A tool answer and its question always enter or leave together. */
export function selectHotHistory(history: readonly Message[], replies: ReadonlyMap<string, ToolReply>,
  availableIds: ReadonlySet<string>, covered: ReadonlySet<string>, budget: number) {
  const kept = new Set<string>();
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i]!;
    if (!availableIds.has(m.id) || covered.has(m.id)) continue;
    let cost = estimateTextTokens(m.text) + 8;
    const reply = replies.get(m.id);
    if (reply) {
      const owner = history[--i]!;
      if (covered.has(owner.id)) continue;
      cost += estimateTextTokens(owner.text) + 8;
    }
    if ((kept.size > 0 || reply) && cost > budget) break;
    budget -= cost;
    kept.add(m.id);
    if (reply) kept.add(reply.userId);
  }
  return kept;
}

interface HistoryInput {
  /** Chronological, already authorized for this request. Never reuse a previous selection or stored summary. */
  readonly messages: readonly Message[];
  readonly query: string;
  readonly scene?: ContextScene;
  readonly windowTokens: number;
  readonly fixedTokens: number;
  readonly outputTokens: number;
  readonly toolResultTokens: number;
  readonly remainingTokens?: number;
  readonly maxMessages?: number;
  /** Original Mastra recall window, before authorization removed any rows. */
  readonly availableIds?: ReadonlySet<string>;
  readonly requiredIds?: ReadonlySet<string>;
}

// Only authorized text and source IDs. Never include tool arguments, outputs or reasoning in summaries.
function excerpt(messages: readonly Message[], exact: boolean) {
  const line = JSON.stringify(messages.map(m => ({
    id: m.id,
    role: m.role,
    text: m.role === "tool" ? undefined : exact || m.text.length <= 96 ? m.text : `${m.text.slice(0, 95)}…`,
  })));
  return { line, tokens: estimateTextTokens(line) + 1 };
}

export function selectContextHistory(input: HistoryInput) {
  const { messages, query, scene = "chat", windowTokens, fixedTokens, outputTokens, toolResultTokens,
    remainingTokens = windowTokens, maxMessages = messages.length, availableIds, requiredIds } = input;
  const overflow = { keptIds: new Set<string>(), summary: "", estimatedTokens: 0, overflow: true };
  const capacity = Math.min(windowTokens, remainingTokens) - fixedTokens - outputTokens - toolResultTokens;
  if (capacity < 0 || ![windowTokens, remainingTokens, fixedTokens, outputTokens, toolResultTokens, maxMessages]
    .every(n => Number.isSafeInteger(n) && n >= 0)) return overflow;

  const turns = turnsOf(messages);
  const recalled = availableIds ?? new Set(messages.slice(Math.max(0, messages.length - maxMessages)).map(m => m.id));
  const matches = relevance(query);
  const lookup = quote.test(query);
  const topicChange = (dining.test(query) || resetTopic.test(query)) && !lookup;
  const keptIds = new Set<string>();
  const summaries = new Map<number, string>();
  let recentTokens = 0;
  let summaryTokens = 0;
  const newer = new Set<string>();
  const candidates = turns.reverse().map((turn, offset) => {
    const index = turns.length - 1 - offset;
    const complete = completeExchange(turn);
    const required = turn.some(m => requiredIds?.has(m.id));
    const owner = turn.find(m => m.role === "user");
    const sentences = owner ? userSentences(owner.text) : [];
    const active = sentences.reverse().filter(({ slot }) => {
      if (!slot) return true;
      if (newer.has(slot)) return false;
      newer.add(slot);
      return true;
    }).reverse();
    const relevant = topicChange ? active.some(s => matches(s.sentence)) : turn.some(m => m.role !== "tool" && matches(m.text));
    const projected: Message[] = [];
    let shortened = false;
    for (const m of turn) {
      if (m.role === "tool") continue;
      if (complete && lookup && (decision.test(m.text) || matches(m.text))) {
        projected.push(m);
      } else if (m === owner) {
        if (active.some(s => s.rule || (complete && relevant && pending.test(s.sentence)))) {
          const text = active.filter(s => s.rule || (complete && relevant && (pending.test(s.sentence) || (topicChange && matches(s.sentence)))))
            .map(s => s.sentence).join("\n");
          projected.push({ ...m, text });
          shortened = !required && text !== m.text;
        }
      } else if (complete && relevant && !topicChange && pending.test(m.text)) projected.push(m);
    }
    const exact = !required && projected.length ? excerpt(projected, true) : undefined;
    return { turn, index, complete, relevant, required, exact, shortened };
  });
  // Hard requirements precede recency. A tool evidence ID requires the complete raw exchange.
  candidates.sort((a, b) => Number(b.required) - Number(a.required) || Number(!!b.exact) - Number(!!a.exact));
  let reserved = candidates.reduce((total, c) => total + (c.exact?.tokens ?? 0), 0);
  for (const { turn, index, complete, relevant, required, exact, shortened } of candidates) {
    const mandatory = required || !!exact;
    if (!mandatory && (!complete || (topicChange && !relevant))) continue;
    const remaining = capacity - recentTokens - summaryTokens;
    const inWindow = turn.every(m => recalled.has(m.id));
    const cost = inWindow ? turn.reduce((n, m) => n + 8 + Math.max(estimateTextTokens(m.text),
      m.content ? estimateTextTokens(JSON.stringify(m.content)) : 0), 0) : Infinity;
    reserved -= exact?.tokens ?? 0;
    const fits = cost + reserved <= remaining || (exact && cost <= exact.tokens);
    if (!shortened && complete && inWindow && keptIds.size + turn.length <= maxMessages && cost <= remaining
        && (required || (fits && recentTokens + cost <= limits[scene].recent && (!topicChange || relevant)))) {
      for (const m of turn) keptIds.add(m.id);
      recentTokens += cost;
      continue;
    }
    if (required) return overflow;
    const { line, tokens } = exact ?? excerpt(turn, false);
    if (tokens > remaining || (!mandatory && summaryTokens + tokens > limits[scene].summary)) {
      if (mandatory) return overflow;
      continue;
    }
    summaries.set(index, line);
    summaryTokens += tokens;
  }
  for (const id of requiredIds ?? []) if (!keptIds.has(id)) return overflow;
  const summary = [...summaries].sort(([a], [b]) => a - b).map(([, line]) => line).join("\n");
  return { keptIds, summary, estimatedTokens: recentTokens + summaryTokens, overflow: false };
}

/** Tools are stable descriptors including action/schema revisions. No prompt or result is cached here. */
export function contextCacheKey(scope: {
  accountId: string; nodeId: string; botId: string; spaceId: string | null; threadId: string;
  permissionVersion: string | number; model: string; tools: readonly string[];
}): string {
  return createHash("sha256").update(JSON.stringify([scope.accountId, scope.nodeId, scope.botId, scope.spaceId,
    scope.threadId, scope.permissionVersion, scope.model, [...new Set(scope.tools)].sort()])).digest("hex");
}
