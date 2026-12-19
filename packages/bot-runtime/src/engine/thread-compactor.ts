import { estimateTextTokens } from "../memory-guard.ts";
import type { BotThreadStore, ThreadSummaryRecord } from "../thread-store.ts";

export interface ThreadMessageSnapshot {
  readonly id: string;
  readonly role: string;
  readonly text: string;
  readonly createdAt: number;
}

export interface ThreadCompactorOptions {
  readonly hotWindowTokens: number;
  readonly hotMaxMessages: number;
  /** Optional model-backed summarizer; falls back cleanly to deterministic structured extractor. */
  readonly summarizeWithModel?: (input: {
    readonly previousSummary?: string;
    readonly messages: readonly ThreadMessageSnapshot[];
  }) => Promise<string | null>;
}

export interface ThreadCompactionResult {
  readonly summary: ThreadSummaryRecord | null;
  readonly coveredMessageIds: ReadonlySet<string>;
  readonly compacted: boolean;
  readonly hotMessageCount: number;
  readonly hotEstimatedTokens: number;
}

const MAX_SUMMARY_CHARS = 3_200;
const MIN_HOT_MESSAGES_RETAINED = 4;

const DECISION_RE = /(?:决定|确认|确定|采用|选择|改成|定为|同意|agreed|decided|confirmed|chosen|will use)/i;
const TODO_RE = /(?:待办|需要|下一步|后续|稍后|记得|todo|next step|follow[- ]?up|pending|action item)/i;
const REF_TOKEN_RE =
  /(?:[A-Za-z0-9._-]+\/[A-Za-z0-9._/-]{2,}|#[0-9]{1,8}|[A-Z]{2,10}-[0-9]{1,6}|v[0-9]+\.[0-9]+(?:\.[0-9]+)?|\b(?:turn|mem|skill|sched|req)_[A-Za-z0-9_-]{4,}\b)/g;

function compactSnippet(text: string, maxChars = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= maxChars) return flat;
  return `${flat.slice(0, maxChars - 1)}…`;
}

/**
 * Deterministic, zero-hallucination structured stage summary builder.
 * Preserves key conclusions, confirmed decisions, identifier/path references, and TODOs.
 */
export function buildDeterministicStageSummary(
  previousSummary: string | undefined,
  messages: readonly ThreadMessageSnapshot[],
): string {
  const decisions: string[] = [];
  const todos: string[] = [];
  const conclusions: string[] = [];
  const refs = new Set<string>();

  for (const msg of messages) {
    const clean = msg.text.trim();
    if (!clean) continue;
    const foundRefs = clean.match(REF_TOKEN_RE);
    if (foundRefs) {
      for (const r of foundRefs) {
        if (refs.size < 20) refs.add(r);
      }
    }
    const sentences = clean.split(/[\n。！？!?]+/).map(s => s.trim()).filter(Boolean);
    for (const sentence of sentences) {
      if (DECISION_RE.test(sentence) && decisions.length < 6) {
        decisions.push(compactSnippet(sentence, 140));
      } else if (TODO_RE.test(sentence) && todos.length < 6) {
        todos.push(compactSnippet(sentence, 140));
      }
    }
    if (msg.role === "assistant" && conclusions.length < 6) {
      conclusions.push(compactSnippet(clean, 150));
    } else if (msg.role === "user" && conclusions.length < 4) {
      conclusions.push(`用户需求：${compactSnippet(clean, 120)}`);
    }
  }

  const parts: string[] = [];
  if (previousSummary && previousSummary.trim().length > 0) {
    const prevTrimmed = previousSummary.trim();
    parts.push(
      prevTrimmed.length > 1_200
        ? `[更早阶段摘要]\n${prevTrimmed.slice(-1_200)}`
        : `[更早阶段摘要]\n${prevTrimmed}`,
    );
  }
  if (conclusions.length > 0) {
    parts.push(`[关键结论]\n${conclusions.map(c => `- ${c}`).join("\n")}`);
  }
  if (decisions.length > 0) {
    parts.push(`[已确认决策]\n${decisions.map(d => `- ${d}`).join("\n")}`);
  }
  if (refs.size > 0) {
    parts.push(`[编号与路径引用]\n- ${[...refs].join(", ")}`);
  }
  if (todos.length > 0) {
    parts.push(`[待办与未决事项]\n${todos.map(t => `- ${t}`).join("\n")}`);
  }

  const combined = parts.join("\n\n").trim();
  if (!combined) {
    return `[阶段摘要] 已压缩 ${messages.length} 条较早对话原话。`;
  }
  return combined.length > MAX_SUMMARY_CHARS
    ? combined.slice(combined.length - MAX_SUMMARY_CHARS)
    : combined;
}

/**
 * Evaluates a thread's chronological verbatim history and performs dynamic token-based
 * rolling compaction whenever the uncovered hot window exceeds `hotWindowTokens` or
 * `hotMaxMessages`.
 *
 * Raw messages in `mastra.sqlite` are NEVER deleted; compacted messages remain fully
 * searchable via `thread_history_fts` (`bot_history_search`).
 */
export async function prepareThreadHotContext(params: {
  readonly botId: string;
  readonly accountId: string;
  readonly threadId: string;
  readonly allMessages: readonly ThreadMessageSnapshot[];
  readonly threadStore: BotThreadStore;
  readonly options: ThreadCompactorOptions;
  readonly now?: number;
  /**
   * P7 owning space of this topic. Messages are indexed with `{spaceId, contextId: threadId}` and only
   * a summary of the same space is read or written. `spaceId: null` keeps a legacy topic unclassified
   * and ignores space summaries. Omit on nodes that do not route spaces.
   */
  readonly space?: { readonly spaceId: string | null };
}): Promise<ThreadCompactionResult> {
  const { botId, accountId, threadId, allMessages, threadStore, options, space } = params;
  const now = params.now ?? Date.now();
  const spaceId = space?.spaceId ?? null;

  // Keep verbatim FTS5 search index in sync with persisted messages
  if (allMessages.length > 0) {
    threadStore.indexHistoryMessages(
      botId,
      accountId,
      threadId,
      allMessages.map(m => ({
        messageId: m.id,
        role: m.role,
        content: m.text,
        createdAt: m.createdAt,
      })),
      now,
      spaceId ? { spaceId, contextId: threadId } : undefined,
    );
  }

  const stored = space ? threadStore.getSummary(botId, accountId, threadId, { spaceId }) : threadStore.getSummary(botId, accountId, threadId);
  const authorized = new Set(allMessages.map(m => m.id));
  const existing = stored?.coveredMessageIds.every(id => authorized.has(id)) ? stored : null;
  const coveredSet = new Set<string>(existing?.coveredMessageIds ?? []);
  const hotMessages = allMessages.filter(m => !coveredSet.has(m.id));
  const hotTokens = hotMessages.reduce((sum, m) => sum + estimateTextTokens(m.text) + 8, 0);

  const shouldCompact =
    hotMessages.length >= MIN_HOT_MESSAGES_RETAINED + 2 &&
    (hotTokens > options.hotWindowTokens || hotMessages.length > options.hotMaxMessages);

  if (!shouldCompact) {
    return {
      summary: existing,
      coveredMessageIds: coveredSet,
      compacted: false,
      hotMessageCount: hotMessages.length,
      hotEstimatedTokens: hotTokens,
    };
  }

  // Condense the earlier half of the hot window while always keeping the recent hot half verbatim
  const maxCompactable = Math.max(2, hotMessages.length - MIN_HOT_MESSAGES_RETAINED);
  let splitCount = Math.min(maxCompactable, Math.max(2, Math.floor(hotMessages.length / 2)));

  // If still above hotWindowTokens after halving (e.g. very huge earlier turns), advance split up to retaining MIN_HOT_MESSAGES_RETAINED
  let remainingTokens = hotMessages
    .slice(splitCount)
    .reduce((sum, m) => sum + estimateTextTokens(m.text) + 8, 0);
  while (remainingTokens > options.hotWindowTokens && splitCount < maxCompactable) {
    remainingTokens -= estimateTextTokens(hotMessages[splitCount]!.text) + 8;
    splitCount++;
  }

  const toCondense = hotMessages.slice(0, splitCount);
  let nextSummaryText: string | null = null;
  if (options.summarizeWithModel) {
    nextSummaryText = await options
      .summarizeWithModel({ previousSummary: existing?.summaryText, messages: toCondense })
      .catch(() => null);
  }
  if (!nextSummaryText || nextSummaryText.trim().length === 0) {
    nextSummaryText = buildDeterministicStageSummary(existing?.summaryText, toCondense);
  }

  for (const m of toCondense) {
    coveredSet.add(m.id);
  }
  const latestCoveredTs = Math.max(
    existing?.coveredUntilTs ?? 0,
    ...toCondense.map(m => m.createdAt),
  );

  const upserted = threadStore.upsertSummary({
    threadId,
    botId,
    accountId,
    summaryText: nextSummaryText.trim().slice(0, MAX_SUMMARY_CHARS),
    coveredMessageIds: [...coveredSet],
    coveredUntilTs: latestCoveredTs,
    now,
    ...(spaceId ? { spaceId } : {}),
  });
  // Read back through the same space filter, so a routed topic gets its own summary for this turn.
  const saved = space ? threadStore.getSummary(botId, accountId, threadId, { spaceId }) : upserted;

  const remainingHot = hotMessages.slice(splitCount);
  const finalHotTokens = remainingHot.reduce((sum, m) => sum + estimateTextTokens(m.text) + 8, 0);
  return {
    summary: saved,
    coveredMessageIds: coveredSet,
    compacted: true,
    hotMessageCount: remainingHot.length,
    hotEstimatedTokens: finalHotTokens,
  };
}
