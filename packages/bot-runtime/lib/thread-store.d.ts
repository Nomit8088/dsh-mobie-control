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
    constructor(db: DatabaseSync);
    private runTransaction;
    ensureMainThread(botId: string, accountId: string, now?: number): BotThreadSummary;
    getThread(botId: string, accountId: string, threadId: string): BotThreadSummary | null;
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
    getSummary(botId: string, accountId: string, threadId: string): ThreadSummaryRecord | null;
    upsertSummary(record: {
        readonly threadId: string;
        readonly botId: string;
        readonly accountId: string;
        readonly summaryText: string;
        readonly coveredMessageIds: readonly string[];
        readonly coveredUntilTs: number;
        readonly now?: number;
    }): ThreadSummaryRecord;
    indexHistoryMessages(botId: string, accountId: string, threadId: string, messages: ReadonlyArray<{
        readonly messageId: string;
        readonly role: string;
        readonly content: string;
        readonly createdAt: number;
    }>, now?: number): void;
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
    listAllThreadIdsForBot(botId: string, accountId: string): string[];
    purgeBotThreads(botId: string, accountId: string): void;
    purgeAccountThreads(accountId: string): void;
}
