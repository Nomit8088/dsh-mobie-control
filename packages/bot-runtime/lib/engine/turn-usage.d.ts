import type { BotTurnUsage } from "@dsh-mobile/protocol";
export declare function estimateTurnTokens(inputText: string, outputText: string, extraInputBudget?: number): number;
export interface BotTurnUsageDetails extends BotTurnUsage {
    readonly cachedInputTokens?: number;
    readonly cacheReadTokens?: number;
    readonly cacheWriteTokens?: number;
    readonly noCacheInputTokens?: number;
}
export interface BotTurnUsageObservation {
    readonly turnId: string;
    readonly botId: string;
    readonly accountId: string;
    readonly threadId: string;
    readonly model: string;
    readonly usage: BotTurnUsageDetails;
    readonly steps: readonly BotTurnUsageDetails[];
}
/**
 * Normalizes AI SDK v2/v3, OpenAI Chat/Responses, Anthropic, DeepSeek, and Magpie usage objects
 * into a unified internal breakdown including prompt cache read/write tokens.
 * External `/bot/v1` frames MUST continue stripping this via `normalizeUsage` to preserve strict `BotTurnUsage`.
 */
export declare function normalizeDetailedUsage(raw: unknown): BotTurnUsageDetails | undefined;
export declare function toWireUsage(usage: BotTurnUsageDetails): BotTurnUsage;
export declare function addUsage(a: BotTurnUsage, b: BotTurnUsage): BotTurnUsage;
export declare function mergeUsageDetails(prev: BotTurnUsageDetails | undefined, next: BotTurnUsageDetails): BotTurnUsageDetails;
export declare function finalizeUsageDetails(total: BotTurnUsageDetails | undefined, steps: readonly BotTurnUsageDetails[]): BotTurnUsageDetails | undefined;
export declare function normalizeUsage(raw: unknown): BotTurnUsage | undefined;
