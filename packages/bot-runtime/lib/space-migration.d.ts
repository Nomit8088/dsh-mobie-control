import type { DatabaseSync } from "node:sqlite";
import { type BotMemoryCategory } from "@dsh-mobile/protocol";
import { type BotSpaceRouter, type SpaceActor, type SpacePolicySource } from "./space-scope.ts";
/**
 * P7 owner-initiated classification of legacy L1/L2 memories (`account_memories`, `bot_memories`).
 *
 * Nothing is classified automatically. A batch moves the selected legacy rows into the space tables
 * of {@link BotSpaceMemory} in one transaction, so they are never visible twice, and keeps the exact
 * legacy rows in a journal (`space_memory_batches`, `space_memory_batch_items`) for undo.
 *
 * - All-or-nothing: any missing, foreign, slot-conflicting or over-limit item aborts the whole batch.
 * - Idempotent by `batchId` within one account + Bot: the same canonical arguments return the stored
 *   result without re-applying; different arguments are rejected.
 * - `global` needs the owner's explicit action (`explicitSourceId`), stored as `owner_classify` evidence,
 *   and accepts only preference and rule items.
 * - Bot and account purges must call {@link purgeSpaceMigrationJournal}: the journal holds legacy text.
 * - Undo restores the legacy rows byte-for-byte and is refused once a moved copy changed.
 */
export declare const LEGACY_MEMORY_TABLES: {
    readonly account: "account_memories";
    readonly bot: "bot_memories";
};
/** Upper bound of memory IDs in one classification batch. */
export declare const SPACE_MIGRATION_MAX_BATCH = 100;
export type SpaceClassifyLevel = "global" | "space";
export interface SpaceClassifyInput {
    readonly batchId: string;
    readonly memoryIds: readonly string[];
    readonly targetLevel: SpaceClassifyLevel;
    /** Required for `space`, rejected for `global`. */
    readonly spaceId?: string;
    /** The owner's explicit action. Required for `global`; optional provenance for `space`. */
    readonly explicitSourceId?: string;
}
export interface SpaceClassifyResult {
    readonly revision: number;
    readonly changed: number;
}
/** Legacy item listed for the owner's classification screen. Never passed to a model. */
export interface LegacyMemoryPreviewItem {
    readonly memoryId: string;
    /** Legacy layer: `account` = L1, `bot` = L2 of this Bot. */
    readonly level: "account" | "bot";
    readonly category: BotMemoryCategory;
    readonly key?: string;
    readonly content: string;
    readonly tags: readonly string[];
    readonly pinned: boolean;
    readonly locked: boolean;
    readonly createdAt: number;
    readonly updatedAt: number;
}
export interface BotSpaceMigrationDeps {
    readonly router: BotSpaceRouter;
    /** Same trusted policy source as the router; used for the owner check. */
    readonly policy: SpacePolicySource;
    readonly maxPerScope?: number;
    readonly now?: () => number;
}
/**
 * Deletes the classification journal of one Bot (`botId`) or of every Bot (`null`) for an account,
 * including the legacy text kept for undo. Creates nothing when the journal was never used.
 * Returns the number of deleted batches.
 */
export declare function purgeSpaceMigrationJournal(db: DatabaseSync, botId: string | null, accountId: string): number;
export declare class BotSpaceMigration {
    #private;
    constructor(db: DatabaseSync, deps: BotSpaceMigrationDeps);
    /**
     * Unclassified legacy items of the owner for the App's classification screen. Display only:
     * the result must never be added to a prompt or tool output.
     */
    preview(current: SpaceActor, options?: {
        readonly limit?: number;
        readonly offset?: number;
    }): {
        readonly items: LegacyMemoryPreviewItem[];
        readonly total: number;
    };
    /** Moves legacy items to one space or to the global preferences, all or nothing. */
    classify(current: SpaceActor, input: SpaceClassifyInput): SpaceClassifyResult;
    /** Restores the exact legacy rows of an applied batch and removes the moved copies. */
    undo(current: SpaceActor, input: {
        readonly batchId: string;
    }): SpaceClassifyResult;
}
