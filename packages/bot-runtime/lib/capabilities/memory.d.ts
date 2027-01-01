import { type BotMemoryChangeEvent } from "@dsh-mobile/protocol";
import type { BotMemoryStore } from "../memory-store.ts";
import { type ContextAccess } from "../engine/context-access.ts";
import { type BotSpaceMemory } from "../space-memory.ts";
import type { SpaceRoute } from "../space-scope.ts";
import type { BotSkillManager, BotSkillPermissionContext } from "../skills.ts";
import type { BotThreadStore } from "../thread-store.ts";
import type { BotActorScope } from "../types.ts";
import type { BotToolMap } from "./registry.ts";
export interface TurnMemoryEventCollector {
    readonly record: (event: Omit<BotMemoryChangeEvent, "eventId">) => void;
    readonly snapshot: () => readonly BotMemoryChangeEvent[];
    readonly hasWrites: () => boolean;
}
export declare function createTurnMemoryEventCollector(): TurnMemoryEventCollector;
export interface CreateMemoryAndSkillToolsOptions {
    readonly scope: BotActorScope;
    readonly threadId: string;
    readonly allowTool?: (name: string) => boolean;
    readonly memoryStore?: BotMemoryStore;
    readonly threadStore?: BotThreadStore;
    readonly contextAccess?: ContextAccess;
    readonly skillManager?: BotSkillManager;
    readonly skillPermissionContext?: BotSkillPermissionContext;
    readonly disabledSkillIds?: readonly string[];
    readonly memoryEnabled: boolean;
    readonly inheritAccountMemory: boolean;
    readonly maxAccountMemories: number;
    readonly maxBotMemories: number;
    readonly unattended: boolean;
    readonly eventCollector: TurnMemoryEventCollector;
    readonly now: () => number;
    /**
     * P7 routed turn. When set, memory and history tools read and write only the routed space (or,
     * without a space, evidenced global preferences and the current topic's legacy rows), and the
     * legacy L1/L2 `memoryStore` is never used.
     */
    readonly space?: PersonalAgentSpaceContext;
}
export interface PersonalAgentSpaceContext {
    readonly route: SpaceRoute;
    readonly memory: BotSpaceMemory;
    /** Persisted text of this turn's user message, supplied by the engine, never by tool arguments. */
    readonly userText?: string;
    /** ID of that persisted user message; evidence source for an explicit global preference. */
    readonly userMessageId?: string;
}
/**
 * Creates strictly scoped, read/write guarded Personal Agent tools:
 * - `bot_memory_search` (read-only)
 * - `bot_memory_save` / `bot_memory_update` / `bot_memory_delete` (interactive + memoryEnabled only)
 * - `bot_history_search` (read-only verbatim L3 history search)
 * - `bot_skill_read` (read-only declarative Markdown skill body reader)
 */
export declare function createPersonalAgentTools(options: CreateMemoryAndSkillToolsOptions): BotToolMap;
