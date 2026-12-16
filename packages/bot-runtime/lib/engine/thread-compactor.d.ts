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
/**
 * Deterministic, zero-hallucination structured stage summary builder.
 * Preserves key conclusions, confirmed decisions, identifier/path references, and TODOs.
 */
export declare function buildDeterministicStageSummary(previousSummary: string | undefined, messages: readonly ThreadMessageSnapshot[]): string;
/**
 * Evaluates a thread's chronological verbatim history and performs dynamic token-based
 * rolling compaction whenever the uncovered hot window exceeds `hotWindowTokens` or
 * `hotMaxMessages`.
 *
 * Raw messages in `mastra.sqlite` are NEVER deleted; compacted messages remain fully
 * searchable via `thread_history_fts` (`bot_history_search`).
 */
export declare function prepareThreadHotContext(params: {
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
    readonly space?: {
        readonly spaceId: string | null;
    };
}): Promise<ThreadCompactionResult>;
