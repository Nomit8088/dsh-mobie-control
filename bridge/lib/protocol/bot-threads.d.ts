export declare const BOT_CAP_THREADS: "bot/v1/threads";
/**
 * Optional Bot topic-switch suggestion. Requires {@link BOT_CAP_THREADS}. Only when negotiated may the node
 * attach `threadSuggestion` to `bot/turn/terminal` and `bot/history` items; strict older Apps reject the key.
 */
export declare const BOT_CAP_THREAD_SUGGEST: "bot/v1/thread-suggest";
export declare const BOT_THREAD_MAX_TITLE = 120;
export declare const BOT_THREAD_MAX_SUMMARY = 500;
export declare const BOT_THREAD_MAX_PER_BOT = 100;
export interface BotThreadsContext {
    readonly activeThreadId: string;
    readonly totalCount: number;
}
export interface BotThreadSummary {
    readonly threadId: string;
    readonly title: string;
    readonly summary?: string;
    readonly isMain: boolean;
    readonly pinned: boolean;
    readonly archived: boolean;
    readonly messageCount: number;
    readonly lastMessageAt: number | null;
    readonly createdAt: number;
    readonly updatedAt: number;
}
/** A Bot suggestion to continue the triggering request in a new thread with this title. */
export interface BotThreadSuggestion {
    readonly title: string;
}
export interface BotThreadListArgs {
    readonly includeArchived?: boolean;
    readonly limit?: number;
}
export interface BotThreadListResponse {
    readonly threads: readonly BotThreadSummary[];
}
export interface BotThreadCreateArgs {
    readonly title?: string;
}
export interface BotThreadCreateResponse {
    readonly thread: BotThreadSummary;
}
export interface BotThreadUpdateArgs {
    readonly threadId: string;
    readonly title?: string;
    readonly pinned?: boolean;
    readonly archived?: boolean;
}
export interface BotThreadUpdateResponse {
    readonly thread: BotThreadSummary;
}
export interface BotThreadClearArgs {
    readonly threadId: string;
}
export interface BotThreadClearResponse {
    readonly thread: BotThreadSummary;
    readonly clearedMessages: number;
}
export interface BotThreadDeleteArgs {
    readonly threadId: string;
}
export interface BotThreadDeleteResponse {
    readonly threadId: string;
    readonly deleted: true;
}
export declare function botCustomThreadId(botId: string, accountId: string, token: string): string;
/** Reserved projection IDs route to the read-only task view, never to a chat turn. */
export declare function isBotCoordTopicId(value: unknown): boolean;
/**
 * Checks whether a threadId strictly belongs to `(botId, accountId)`:
 * either the deterministic main thread `main:${botId}:${accountId}`
 * or a custom thread `t:${botId}:${accountId}:${token}`.
 */
export declare function isOwnedBotThreadId(threadId: unknown, botId: string, accountId: string): threadId is string;
export declare function isBotThreadId(value: unknown): value is string;
export declare function isBotThreadTitle(value: unknown): value is string;
export declare function isBotThreadsContext(value: unknown): value is BotThreadsContext;
export declare function isBotThreadSuggestion(value: unknown): value is BotThreadSuggestion;
export declare function isBotThreadSummary(value: unknown): value is BotThreadSummary;
export declare function parseBotThreadListArgs(value: unknown): BotThreadListArgs | null;
export declare function parseBotThreadCreateArgs(value: unknown): BotThreadCreateArgs | null;
export declare function parseBotThreadUpdateArgs(value: unknown): BotThreadUpdateArgs | null;
export declare function parseBotThreadClearArgs(value: unknown): BotThreadClearArgs | null;
export declare function parseBotThreadDeleteArgs(value: unknown): BotThreadDeleteArgs | null;
export declare function parseBotThreadListResponse(value: unknown): BotThreadListResponse | null;
export declare function parseBotThreadCreateResponse(value: unknown): BotThreadCreateResponse | null;
export declare function parseBotThreadUpdateResponse(value: unknown): BotThreadUpdateResponse | null;
export declare function parseBotThreadClearResponse(value: unknown): BotThreadClearResponse | null;
export declare function parseBotThreadDeleteResponse(value: unknown): BotThreadDeleteResponse | null;
