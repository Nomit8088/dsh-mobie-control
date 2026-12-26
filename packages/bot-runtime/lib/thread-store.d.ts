import type { DatabaseSync } from "node:sqlite";
import { type BotThreadSummary } from "@dsh-mobile/protocol";
export declare const DEFAULT_MAIN_THREAD_TITLE = "\u9ED8\u8BA4\u5BF9\u8BDD";
export declare const DEFAULT_NEW_THREAD_TITLE = "\u65B0\u8BDD\u9898";
export interface ThreadSummaryRecord {
    readonly threadId: string;
    readonly botId: string;
    readonly accountId: string;
    readonly summaryText: string;
    readonly coveredMessageIds: readonly string[];
    readonly coveredUntilTs: number;
    readonly coveredCount: number;
    readonly estimatedTokens: number;
    readonly updatedAt: number;
}
/**
 * P7 space filter for history and summaries. `spaceId: null` limits a search to legacy, unclassified
 * rows of one topic. Space rows always carry both IDs; legacy rows have neither.
 */
export interface ThreadSpaceFilter {
    readonly spaceId: string | null;
    /** Restrict to one context (a topic or a temporary context). Required when `spaceId` is null. */
    readonly contextId?: string;
}
export interface ThreadHistorySearchHit {
    readonly messageId: string;
    readonly threadId: string;
    readonly role: string;
    readonly content: string;
    readonly createdAt: number;
}
/**
 * SQLite store for multi-thread conversation metadata (`bot_threads`),
 * L3 rolling summaries (`thread_summaries`), and verbatim history FTS5 index
 * (`thread_history_index` / `thread_history_fts`), strictly isolated by `(botId, accountId)`.
 */
export declare class BotThreadStore {
    #private;
    private readonly onClear?;
    private readonly erasing?;
    constructor(db: DatabaseSync, onClear?: ((botId: string, accountId: string, threadId: string) => void) | undefined, erasing?: ((botId: string, accountId: string) => string[]) | undefined);
    /**
     * Additive, idempotent columns on `bot_threads`:
     * - `title_auto`: 1 while the title is the runtime default or derived by auto-titling, 0 once a user set it.
     *   Existing custom threads still titled with the default are backfilled to 1 in the same transaction.
     * - `suggested_at_count`: thread message count when the last topic-switch suggestion was shown.
     */
    private migrate;
    private runTransaction;
    ensureMainThread(botId: string, accountId: string, now?: number): BotThreadSummary;
    getThread(botId: string, accountId: string, threadId: string): BotThreadSummary | null;
    private visibleThread;
    /**
     * Validates that `requestedThreadId` strictly belongs to `(botId, accountId)`.
     * When omitted or equal to main thread ID, ensures main thread exists and returns it.
     * Throws `thread/forbidden` on cross-bot/cross-account tampering and `thread/not-found`
     * when a custom thread ID does not exist.
     */
    resolveOwnedThread(botId: string, accountId: string, requestedThreadId?: string, now?: number): BotThreadSummary;
    listThreads(botId: string, accountId: string, options?: {
        readonly includeArchived?: boolean;
        readonly limit?: number;
        readonly now?: number;
    }): BotThreadSummary[];
    countThreads(botId: string, accountId: string): number;
    createThread(botId: string, accountId: string, title?: string, maxPerBot?: number, now?: number): BotThreadSummary;
    updateThread(botId: string, accountId: string, threadId: string, patch: {
        readonly title?: string;
        readonly pinned?: boolean;
        readonly archived?: boolean;
    }, now?: number): BotThreadSummary;
    /**
     * Titles a custom thread from its earliest usable user message after a completed turn. Applies only while
     * the title is still the default and was never set by the user; returns the updated thread or `null`.
     */
    applyAutoTitle(botId: string, accountId: string, threadId: string, now?: number): BotThreadSummary | null;
    /** Thread message count at the last topic-switch suggestion, or `null` when none since creation or clear. */
    getSuggestionMark(botId: string, accountId: string, threadId: string): number | null;
    markSuggestion(botId: string, accountId: string, threadId: string, messageCount: number): void;
    /**
     * Returns the topic's L3 summary. With `space`, only a summary written for exactly that space
     * (or, for `spaceId: null`, an unclassified legacy summary) is returned; without it, only a legacy one.
     */
    getSummary(botId: string, accountId: string, threadId: string, space?: ThreadSpaceFilter): ThreadSummaryRecord | null;
    upsertSummary(record: {
        readonly threadId: string;
        readonly botId: string;
        readonly accountId: string;
        readonly summaryText: string;
        readonly coveredMessageIds: readonly string[];
        readonly coveredUntilTs: number;
        readonly now?: number;
        /** P7 owning space. Omit for legacy topics. */
        readonly spaceId?: string;
    }): ThreadSummaryRecord;
    indexHistoryMessages(botId: string, accountId: string, threadId: string, messages: ReadonlyArray<{
        readonly messageId: string;
        readonly role: string;
        readonly content: string;
        readonly createdAt: number;
    }>, now?: number, space?: {
        readonly spaceId: string;
        readonly contextId: string;
    }): void;
    /**
     * Read-only full-text search over earlier verbatim messages stored in `thread_history_index`,
     * strictly isolated by `(botId, accountId)` and optionally narrowed to a single `threadId`.
     */
    searchHistory(params: {
        readonly botId: string;
        readonly accountId: string;
        readonly query: string;
        readonly threadId?: string;
        readonly limit?: number;
        /**
         * P7 space filter. Without it only legacy rows are searched, so a node that does not route
         * spaces never reads space-owned history.
         */
        readonly space?: ThreadSpaceFilter;
    }): ThreadHistorySearchHit[];
    /**
     * Clears L3 summary and verbatim search index for a single thread while keeping
     * the thread record itself and ALL L1/L2 memories intact.
     */
    clearThreadData(botId: string, accountId: string, threadId: string, now?: number): {
        readonly thread: BotThreadSummary;
        readonly clearedIndexCount: number;
    };
    deleteThreadRecord(botId: string, accountId: string, threadId: string, now?: number): void;
    /** Exact owner lookup of one indexed message, e.g. to verify the source space of a transfer. */
    getIndexedMessage(botId: string, accountId: string, messageId: string): {
        readonly messageId: string;
        readonly threadId: string;
        readonly role: string;
        readonly content: string;
        readonly createdAt: number;
        readonly spaceId: string | null;
        readonly contextId: string | null;
    } | null;
    /**
     * Removes the verbatim index of one P7 temporary context. Temporary contexts index their messages
     * under `thread_id = context_id`, so they never count toward or title the display topic.
     */
    clearContextHistory(botId: string, accountId: string, contextId: string): number;
    listAllThreadIdsForBot(botId: string, accountId: string): string[];
    purgeBotThreads(botId: string, accountId: string): void;
    purgeAccountThreads(accountId: string): void;
}
