/** Core version and M0/V1 scope types for @dsh-mobile/bot-runtime. */
export declare const BOT_RUNTIME_VERSION: "0.0.0";
export type BotCapabilityPack = "core" | "search" | "browser" | "media-openfilm";
export interface BotActorQuotas {
    readonly maxActiveSchedules: number;
    readonly minScheduleIntervalSec: number;
    readonly maxBrowserMinutesPerTurn: number;
    readonly maxDailyTurns: number;
    readonly maxDailyTokens: number;
}
export interface BotActorScope {
    readonly nodeId: string;
    readonly botId: string;
    readonly accountId: string;
    /** Deterministic single main thread key in V1: `main:${botId}:${accountId}`. */
    readonly threadId: string;
    readonly botGrantEpoch: number;
    readonly allowedModels: readonly string[];
    readonly capabilityPacks: readonly BotCapabilityPack[];
    readonly quotas: BotActorQuotas;
}
export declare function botResourceId(botId: string, accountId: string): string;
export declare function botMainThreadId(botId: string, accountId: string): string;
