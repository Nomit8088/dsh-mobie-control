/** Core version and V1 scope types for @dsh-mobile/bot-runtime. */
import { botAgentId, botMainThreadId, botResourceId, type BotCapabilityPack, type BotReasoningEffort } from "@dsh-mobile/protocol";
export declare const BOT_RUNTIME_VERSION: "0.0.0";
export { botAgentId, botMainThreadId, botResourceId, type BotCapabilityPack };
export interface BotActorQuotas {
    readonly maxActiveSchedules: number;
    readonly minScheduleIntervalSec: number;
    readonly maxBrowserMinutesPerTurn: number;
    readonly maxDailyTurns: number;
    readonly maxDailyTokens: number;
    readonly maxDailySearches?: number;
    readonly maxDailyBrowserPages?: number;
}
export interface BotActorScope {
    readonly nodeId: string;
    readonly botId: string;
    readonly accountId: string;
    /** Deterministic single main thread key in V1: `main:${botId}:${accountId}`. */
    readonly threadId: string;
    readonly botGrantEpoch: number;
    readonly personalDefinitionRevision?: number;
    readonly allowedModels: readonly string[];
    /** Per-model reasoning efforts from the definition; absent when none are configured. */
    readonly modelReasoningEfforts?: Readonly<Record<string, readonly BotReasoningEffort[]>>;
    readonly capabilityPacks: readonly BotCapabilityPack[];
    readonly quotas: BotActorQuotas;
}
