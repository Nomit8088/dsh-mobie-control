import { type BotMemoryChangeEvent } from "@dsh-mobile/protocol";
import type { BotMemoryStore } from "../memory-store.ts";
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
    readonly memoryStore?: BotMemoryStore;
    readonly threadStore?: BotThreadStore;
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
}
/**
 * Creates strictly scoped, read/write guarded Personal Agent tools:
 * - `bot_memory_search` (read-only)
 * - `bot_memory_save` / `bot_memory_update` / `bot_memory_delete` (interactive + memoryEnabled only)
 * - `bot_history_search` (read-only verbatim L3 history search)
 * - `bot_skill_read` (read-only declarative Markdown skill body reader)
 */
export declare function createPersonalAgentTools(options: CreateMemoryAndSkillToolsOptions): BotToolMap;
