import type { DatabaseSync } from "node:sqlite";
import { type BotMemoryCategory, type BotMemoryItem, type BotMemoryScope, type BotMemorySource } from "@dsh-mobile/protocol";
export interface MemoryUpsertInput {
    readonly scope: BotMemoryScope;
    readonly accountId: string;
    readonly botId?: string;
    readonly memoryId?: string;
    readonly category?: BotMemoryCategory;
    readonly key?: string | null;
    readonly content: string;
    readonly tags?: readonly string[];
    readonly pinned?: boolean;
    readonly locked?: boolean;
    readonly source?: BotMemorySource;
    readonly confidence?: number;
    readonly actor: "user" | "ai";
    readonly maxPerScope?: number;
    readonly now?: number;
}
export interface MemoryUpsertResult {
    readonly item: BotMemoryItem;
    readonly created: boolean;
    readonly previous?: BotMemoryItem;
}
export interface MemoryDeleteResult {
    readonly deleted: boolean;
    readonly previous?: BotMemoryItem;
}
export interface MemoryPromptSelection {
    readonly accountPinned: readonly BotMemoryItem[];
    readonly accountRecalled: readonly BotMemoryItem[];
    readonly botPinned: readonly BotMemoryItem[];
    readonly botRecalled: readonly BotMemoryItem[];
}
/**
 * SQLite + FTS5 (`trigram`) store for L1 account memories (`account_memories`)
 * and L2 bot working memories (`bot_memories`), strictly isolated by `accountId`
 * and `(botId, accountId)`.
 */
export interface BotMemoryStoreTables {
    /** Account-wide table (L1). Default `account_memories`. */
    readonly account: string;
    /** Per-Bot table (L2). Default `bot_memories`. */
    readonly bot: string;
}
/** Separates the Bot ID from a space ID in partitioned (P7 space) memory tables. */
export declare const SPACE_MEMORY_PARTITION_SEPARATOR = "\u001F";
/** Partition key used as `botId` for space-scoped memory tables. */
export declare function spaceMemoryPartition(botId: string, spaceId: string): string;
export declare class BotMemoryStore {
    #private;
    constructor(db: DatabaseSync, options?: {
        readonly tables?: BotMemoryStoreTables;
    });
    private runTransaction;
    private syncAccountFts;
    private syncBotFts;
    countScope(scope: BotMemoryScope, accountId: string, botId?: string): number;
    getById(scope: BotMemoryScope, accountId: string, memoryId: string, botId?: string): BotMemoryItem | null;
    list(params: {
        readonly scope: BotMemoryScope;
        readonly accountId: string;
        readonly botId?: string;
        readonly category?: BotMemoryCategory;
        readonly pinnedOnly?: boolean;
        readonly limit?: number;
        readonly offset?: number;
    }): {
        readonly items: BotMemoryItem[];
        readonly total: number;
        readonly limit: number;
    };
    upsert(input: MemoryUpsertInput): MemoryUpsertResult;
    delete(params: {
        readonly scope: BotMemoryScope;
        readonly accountId: string;
        readonly botId?: string;
        readonly memoryId: string;
        readonly actor: "user" | "ai";
    }): MemoryDeleteResult;
    clear(params: {
        readonly scope: BotMemoryScope;
        readonly accountId: string;
        readonly botId?: string;
        readonly includeLocked?: boolean;
    }): number;
    private searchSingleScope;
    search(params: {
        readonly scope?: BotMemoryScope | "all";
        readonly accountId: string;
        readonly botId?: string;
        readonly query: string;
        readonly category?: BotMemoryCategory;
        readonly limit?: number;
        readonly includeAccountScope?: boolean;
    }): BotMemoryItem[];
    /**
     * Selects bounded core/pinned memories + FTS5-recalled long-tail memories
     * for injection into the System Prompt.
     */
    selectForPrompt(params: {
        readonly botId: string;
        readonly accountId: string;
        readonly queryText: string;
        readonly inheritAccountMemory: boolean;
        readonly pinnedBudgetTokens?: number;
        readonly recallTopK?: number;
        readonly recallBudgetTokens?: number;
    }): MemoryPromptSelection;
    /** Physically deletes all L2 memories owned by a specific `(botId, accountId)`. Preserves L1 account memories. */
    purgeBotMemories(botId: string, accountId: string): number;
    /** Physically deletes both L1 account memories and all L2 bot memories for `accountId`. */
    purgeAccountMemories(accountId: string): number;
}
