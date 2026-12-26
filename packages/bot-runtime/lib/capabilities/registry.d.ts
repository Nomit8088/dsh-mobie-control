import { type Tool } from "@mastra/core/tools";
import { type BotCapabilityPack, type BotSchedule, type BotScheduleCreateArgs, type BotScheduleUpdateArgs } from "@dsh-mobile/protocol";
import type { BotLedger } from "../ledger.ts";
import type { BotActorScope } from "../types.ts";
import { type BotSearchCapabilityOptions } from "./search.ts";
export interface BotScheduleToolOperations {
    consumeCreateApproval?(callId: string | undefined, args: unknown): number | undefined;
    listSchedules(scope: BotActorScope): Promise<readonly BotSchedule[]>;
    createSchedule(scope: BotActorScope, spec: BotScheduleCreateArgs): Promise<BotSchedule>;
    updateSchedule(scope: BotActorScope, scheduleId: string, patch: Omit<BotScheduleUpdateArgs, "scheduleId">): Promise<BotSchedule>;
    pauseSchedule(scope: BotActorScope, scheduleId: string): Promise<void>;
    deleteSchedule(scope: BotActorScope, scheduleId: string): Promise<void>;
}
export type BotToolMap = Record<string, Tool<any, any, any, any, any, any>>;
export type CapabilityPackSupportStatus = {
    readonly supported: true;
} | {
    readonly supported: false;
    readonly code: "capability/unavailable" | "capability/forbidden";
    readonly reason: string;
};
/**
 * Evaluates whether a capability pack is allowed and implemented in the current runtime.
 * - `core`, `search`: supported in M1
 * - `browser`: reserved for M2 (explicitly unavailable unless M2 factory attached)
 * - `media-openfilm`: reserved for M5
 * - `host-script` / shell: permanently forbidden
 */
export declare function checkCapabilityPackSupport(pack: string, options?: {
    hasBrowserProvider?: boolean;
}): CapabilityPackSupportStatus;
/**
 * Hard security invariant: bot-runtime MUST NEVER register any Shell, script,
 * or arbitrary command execution tool regardless of configuration or plugins.
 */
export declare function assertNoForbiddenTools(tools: BotToolMap): void;
/**
 * Self-developed whitelisted schedule management tools for the `core` capability pack.
 * All mutating tools enforce `requireApproval: true` so every conversational schedule
 * creation/update/pause/deletion goes through a strongly bound user confirmation card.
 */
export declare function createCoreScheduleTools(scope: BotActorScope, scheduleOps: BotScheduleToolOperations): BotToolMap;
export type BotBrowserToolsProvider = (scope: BotActorScope, context?: {
    readonly signal?: AbortSignal;
}) => BotToolMap;
export interface AssembleBotToolsOptions {
    readonly scope: BotActorScope;
    readonly ledger: BotLedger;
    readonly scheduleOps?: BotScheduleToolOperations;
    readonly search?: BotSearchCapabilityOptions;
    /** M2 browser toolset factory (mounted only when `scope.capabilityPacks` includes `"browser"`). */
    readonly browserToolsProvider?: BotBrowserToolsProvider;
    /** Optional read-only extra tools (e.g. pre-loaded public MCP tools or test tools). Still checked by `assertNoForbiddenTools`. */
    readonly extraTools?: BotToolMap;
    /** When true, throws `capability/unavailable` if `browser` or `media-openfilm` is requested without a provider. */
    readonly strictUnsupportedPacks?: boolean;
    readonly signal?: AbortSignal;
}
/**
 * Assembles the whitelisted Mastra tool map for a given `BotActorScope.capabilityPacks`.
 */
export declare function assembleBotTools(options: AssembleBotToolsOptions): BotToolMap;
export type { BotCapabilityPack };
