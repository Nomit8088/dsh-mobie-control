import type { DatabaseSync } from "node:sqlite";
import { type BotMemoryCategory, type BotMemoryItem } from "@dsh-mobile/protocol";
import { BotMemoryStore, type MemoryPromptSelection, type MemoryUpsertResult } from "./memory-store.ts";
/**
 * P7 space memories live in their own physical tables. The legacy L1/L2 tables (`account_memories`,
 * `bot_memories`) are left untouched and are never read while a turn is routed through spaces, so
 * existing records stay unclassified until the owner moves them explicitly.
 *
 * - `space_global_memories`: global preferences, one partition per account. Each row needs evidence.
 * - `space_memories`: space memories, partitioned by `(accountId, botId, spaceId)`.
 */
export declare const SPACE_MEMORY_TABLES: {
    readonly account: "space_global_memories";
    readonly bot: "space_memories";
};
export type SpaceMemoryLevel = "global" | "space";
export type GlobalEvidenceKind = "user_message" | "owner_classify";
export interface SpaceMemoryView {
    readonly accountId: string;
    readonly botId: string;
    /** `null` for unassigned and legacy topics: only global preferences are visible. */
    readonly spaceId: string | null;
    /** The Bot's memory inheritance switch. Global preferences require it. */
    readonly includeGlobal: boolean;
}
/** Categories a global item may use; anything else stays a space memory. */
export declare const GLOBAL_MEMORY_CATEGORIES: readonly BotMemoryCategory[];
/**
 * True only when the user's own message explicitly asks for a preference that applies everywhere,
 * e.g. 「以后所有对话都用中文」. 「以后 Kingeye 优先用 Mac mini」 stays a space preference.
 * The text must come from the persisted human message, never from tool arguments.
 */
export declare function isExplicitGlobalRequest(userText: string): boolean;
/**
 * The user's own clause that asks for the global preference. A global item created from a chat turn
 * stores exactly this wording; the model only proposes the promotion. The message is split at
 * sentence and clause punctuation and connectives (「另外」「还有」「and」…), and only the clause
 * matching the global request is kept. When that clause still carries facts or is too long to be a
 * plain preference, the result is `null` and no global item is stored.
 */
export declare function explicitGlobalClause(userText: string): string | null;
export declare class BotSpaceMemory {
    #private;
    readonly store: BotMemoryStore;
    constructor(db: DatabaseSync);
    static partition(botId: string, spaceId: string): string;
    search(view: SpaceMemoryView, query: string, options?: {
        readonly category?: BotMemoryCategory;
        readonly limit?: number;
        readonly scope?: "account" | "bot" | "all";
    }): BotMemoryItem[];
    selectForPrompt(view: SpaceMemoryView, queryText: string, budgets?: {
        readonly pinnedBudgetTokens?: number;
        readonly recallTopK?: number;
    }): MemoryPromptSelection;
    /** Visible item by ID for update or delete: the current space's item, or an evidenced global item. */
    getVisible(view: SpaceMemoryView, level: SpaceMemoryLevel, memoryId: string): BotMemoryItem | null;
    saveSpace(view: SpaceMemoryView, input: {
        readonly memoryId?: string;
        readonly category?: BotMemoryCategory;
        readonly key?: string;
        readonly content: string;
        readonly tags?: readonly string[];
        readonly pinned?: boolean;
        readonly source?: "tool" | "auto" | "explicit";
        readonly actor: "user" | "ai";
        readonly maxPerScope?: number;
        readonly now?: number;
    }): MemoryUpsertResult;
    /**
     * Creates or updates a global preference. Allowed only with evidence: the persisted user message
     * of this turn explicitly asking for a global preference, or an owner-initiated classification.
     */
    saveGlobal(accountId: string, input: {
        readonly memoryId?: string;
        readonly category?: BotMemoryCategory;
        readonly key?: string;
        readonly content: string;
        readonly tags?: readonly string[];
        readonly pinned?: boolean;
        readonly actor: "user" | "ai";
        readonly maxPerScope?: number;
        readonly now?: number;
    }, evidence: {
        readonly kind: "user_message";
        readonly sourceId: string;
        readonly userText: string;
    } | {
        readonly kind: "owner_classify";
        readonly sourceId: string;
    }): MemoryUpsertResult;
    evidence(accountId: string, memoryId: string): {
        kind: GlobalEvidenceKind;
        sourceId: string;
        createdAt: number;
    } | null;
    hasEvidence(accountId: string, memoryId: string): boolean;
    deleteVisible(view: SpaceMemoryView, level: SpaceMemoryLevel, memoryId: string, actor: "user" | "ai"): import("./memory-store.ts").MemoryDeleteResult;
    /** Deletes the space memories of one Bot for an account, across all spaces. Global items are kept. */
    purgeBot(botId: string, accountId: string): number;
    purgeAccount(accountId: string): number;
}
