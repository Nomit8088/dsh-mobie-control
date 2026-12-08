export declare const BOT_CAP_MEMORY: "bot/v1/memory";
export declare const BOT_MEMORY_SCOPES: readonly ["account", "bot"];
export type BotMemoryScope = (typeof BOT_MEMORY_SCOPES)[number];
export declare const BOT_MEMORY_CATEGORIES: readonly ["profile", "preference", "fact", "project", "workflow", "rule", "other"];
export type BotMemoryCategory = (typeof BOT_MEMORY_CATEGORIES)[number];
export declare const BOT_MEMORY_SOURCES: readonly ["explicit", "tool", "auto"];
export type BotMemorySource = (typeof BOT_MEMORY_SOURCES)[number];
export declare const BOT_MEMORY_EVENT_ACTIONS: readonly ["created", "updated", "deleted"];
export type BotMemoryEventAction = (typeof BOT_MEMORY_EVENT_ACTIONS)[number];
export declare const BOT_MEMORY_MAX_CONTENT = 500;
export declare const BOT_MEMORY_MAX_KEY = 120;
export declare const BOT_MEMORY_MAX_TAGS = 8;
export declare const BOT_MEMORY_MAX_TAG_LEN = 32;
export declare const BOT_MEMORY_DEFAULT_LIMIT = 500;
export declare const BOT_MEMORY_MAX_LIST_LIMIT = 200;
export declare const BOT_MEMORY_MAX_SEARCH_LIMIT = 50;
export declare const BOT_MEMORY_MAX_QUERY = 256;
export declare const BOT_MEMORY_MAX_EVENTS_PER_TURN = 16;
export interface BotMemoryContext {
    readonly enabled: true;
    readonly maxPerScope: number;
}
export interface BotMemoryItem {
    readonly memoryId: string;
    readonly scope: BotMemoryScope;
    readonly botId?: string;
    readonly category: BotMemoryCategory;
    readonly key?: string;
    readonly content: string;
    readonly tags: readonly string[];
    readonly pinned: boolean;
    readonly locked: boolean;
    readonly source: BotMemorySource;
    readonly confidence: number;
    readonly createdAt: number;
    readonly updatedAt: number;
}
export interface BotMemoryChangeEvent {
    readonly eventId: string;
    readonly action: BotMemoryEventAction;
    readonly scope: BotMemoryScope;
    readonly memoryId: string;
    readonly summary: string;
    readonly previousContent?: string;
    readonly previousCategory?: BotMemoryCategory;
    readonly previousPinned?: boolean;
    readonly previousLocked?: boolean;
    readonly at: number;
}
export interface BotMemoryListArgs {
    readonly scope: BotMemoryScope;
    readonly category?: BotMemoryCategory;
    readonly pinnedOnly?: boolean;
    readonly limit?: number;
    readonly offset?: number;
}
export interface BotMemoryListResponse {
    readonly scope: BotMemoryScope;
    readonly items: readonly BotMemoryItem[];
    readonly total: number;
    readonly limit: number;
}
export interface BotMemorySearchArgs {
    readonly scope?: BotMemoryScope | "all";
    readonly query: string;
    readonly category?: BotMemoryCategory;
    readonly limit?: number;
}
export interface BotMemorySearchResponse {
    readonly items: readonly BotMemoryItem[];
}
export interface BotMemoryUpsertArgs {
    readonly scope: BotMemoryScope;
    readonly memoryId?: string;
    readonly category?: BotMemoryCategory;
    readonly key?: string | null;
    readonly content: string;
    readonly tags?: readonly string[];
    readonly pinned?: boolean;
    readonly locked?: boolean;
}
export interface BotMemoryUpsertResponse {
    readonly item: BotMemoryItem;
    readonly created: boolean;
}
export interface BotMemoryDeleteArgs {
    readonly scope: BotMemoryScope;
    readonly memoryId: string;
}
export interface BotMemoryDeleteResponse {
    readonly scope: BotMemoryScope;
    readonly memoryId: string;
    readonly deleted: boolean;
}
export interface BotMemoryClearArgs {
    readonly scope: BotMemoryScope;
    readonly includeLocked?: boolean;
}
export interface BotMemoryClearResponse {
    readonly scope: BotMemoryScope;
    readonly deletedCount: number;
}
export declare function isBotMemoryScope(value: unknown): value is BotMemoryScope;
export declare function isBotMemoryCategory(value: unknown): value is BotMemoryCategory;
export declare function isBotMemorySource(value: unknown): value is BotMemorySource;
export declare function isBotMemoryId(value: unknown): value is string;
export declare function isBotMemoryKey(value: unknown): value is string;
export declare function isBotMemoryContent(value: unknown): value is string;
export declare function isBotMemoryTags(value: unknown): value is readonly string[];
export declare function isBotMemoryContext(value: unknown): value is BotMemoryContext;
export declare function isBotMemoryItem(value: unknown): value is BotMemoryItem;
export declare function isBotMemoryChangeEvent(value: unknown): value is BotMemoryChangeEvent;
export declare function isBotMemoryChangeEvents(value: unknown): value is readonly BotMemoryChangeEvent[];
export declare function parseBotMemoryListArgs(value: unknown): BotMemoryListArgs | null;
export declare function parseBotMemorySearchArgs(value: unknown): BotMemorySearchArgs | null;
export declare function parseBotMemoryUpsertArgs(value: unknown): BotMemoryUpsertArgs | null;
export declare function parseBotMemoryDeleteArgs(value: unknown): BotMemoryDeleteArgs | null;
export declare function parseBotMemoryClearArgs(value: unknown): BotMemoryClearArgs | null;
export declare function parseBotMemoryListResponse(value: unknown): BotMemoryListResponse | null;
export declare function parseBotMemorySearchResponse(value: unknown): BotMemorySearchResponse | null;
export declare function parseBotMemoryUpsertResponse(value: unknown): BotMemoryUpsertResponse | null;
export declare function parseBotMemoryDeleteResponse(value: unknown): BotMemoryDeleteResponse | null;
export declare function parseBotMemoryClearResponse(value: unknown): BotMemoryClearResponse | null;
