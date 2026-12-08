import { type BotMemoryCategory, type BotMemoryScope } from "@dsh-mobile/protocol";
import type { BotMemoryStore } from "../memory-store.ts";
export interface ExtractedMemoryCandidate {
    readonly scope: BotMemoryScope;
    readonly category: BotMemoryCategory;
    readonly key?: string;
    readonly content: string;
    readonly tags?: readonly string[];
    readonly pinned?: boolean;
}
/**
 * Lightweight, deterministic post-turn extractor inspecting ONLY the user's direct turn message
 * (never webpage/email/connector/attachment outputs) to extract explicit durable preferences
 * or user profile facts without blocking the primary reply stream.
 */
export declare function extractDurableMemoryCandidates(userText: string, inheritAccountMemory: boolean): ExtractedMemoryCandidate[];
export interface RunPostTurnExtractionParams {
    readonly botId: string;
    readonly accountId: string;
    readonly userText: string;
    readonly memoryEnabled: boolean;
    readonly inheritAccountMemory: boolean;
    readonly alreadySavedThisTurn: boolean;
    readonly store: BotMemoryStore;
    readonly maxAccountMemories: number;
    readonly maxBotMemories: number;
    readonly now?: number;
}
/**
 * Executes lightweight post-turn extraction safely (respecting locked entries, secret filter,
 * dedup/slot overwrite, and scope limits). Swallows non-fatal per-item rejections (e.g. locked).
 */
export declare function runPostTurnMemoryExtraction(params: RunPostTurnExtractionParams): number;
