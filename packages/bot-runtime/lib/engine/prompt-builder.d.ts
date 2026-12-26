import { type BotMemoryItem, type BotPersonaPreset } from "@dsh-mobile/protocol";
import type { ProcessLLMRequestArgs } from "@mastra/core/processors";
import type { BotConnectorStatusItem } from "../connector-status.ts";
import type { GroupExecutionContext } from "./types.ts";
export interface PromptSkillCatalogEntry {
    readonly slug: string;
    readonly name: string;
    readonly description: string;
}
export interface AgentPromptInput {
    /** Layer 1: Node-level safety baseline (highest priority, cannot be overridden). */
    readonly baseSystemPrompt: string;
    /** Layer 2: Persona preset & natural communication guidelines + current timestamp. */
    readonly personaPreset: BotPersonaPreset;
    readonly answerStyleEnabled?: boolean;
    readonly stablePrefix?: boolean;
    readonly botDisplayName?: string;
    readonly nowMs: number;
    /** Layer 3: User custom instructions (up to 8,000 chars). */
    readonly userInstructions?: string;
    /** Layer 4: Real-time connector status (authorized & configured only). */
    readonly connectorStatuses?: readonly BotConnectorStatusItem[];
    /** Layer 5: Three-tier memory snapshot (L1/L2 pinned+recalled + L3 rolling stage summary). */
    readonly memoryEnabled?: boolean;
    readonly inheritAccountMemory?: boolean;
    readonly accountPinnedMemories?: readonly BotMemoryItem[];
    readonly accountRecalledMemories?: readonly BotMemoryItem[];
    readonly botPinnedMemories?: readonly BotMemoryItem[];
    readonly botRecalledMemories?: readonly BotMemoryItem[];
    readonly threadSummary?: string;
    readonly hasMemoryTools?: boolean;
    readonly hasHistorySearchTool?: boolean;
    /** Layer 6: Lightweight read-only Skill catalog index (slug / name / description ONLY). */
    readonly skillCatalog?: readonly PromptSkillCatalogEntry[];
    /** Layer 7: Per-turn scenario guardrails. */
    readonly webGuidance?: string;
    readonly attachmentGuidance?: string;
    readonly computerGuidance?: string;
    readonly dshGuidance?: string;
    /** Dynamic per-turn DSH dispatch context (active unconfirmed preview / recent confirmed tasks). */
    readonly pendingDispatchContext?: string;
    readonly dispatchContextSummary?: string;
    /** Interactive single-Bot chats only, when `bot_thread_suggest_new` is mounted. */
    readonly threadSuggestGuidance?: string;
    readonly unattended?: boolean;
    readonly groupTurn?: {
        readonly hasHandoffTool: boolean;
    };
}
export declare function formatGroupPromptContext(group: GroupExecutionContext): string;
/**
 * Assembles the System Prompt for `MastraEngine`.
 *
 * Default (`stablePrefix !== true`) preserves the classic 7-layer order:
 * 1. Node safety baseline + anti-prompt-injection & memory guardrails
 * 2. Persona preset & natural expression norms + date-level UTC context
 * 3. User custom instructions
 * 4. Real-time connector status summary (only authorized connectors)
 * 5. Layered memory snapshot (L1 account, L2 bot, L3 thread summary) + tool hints
 * 6. Lightweight read-only Skill catalog index (slug/name/description only)
 * 7. Per-turn scenario guardrails (Web / Attachment / Computer / DSH / Group / Unattended)
 *
 * With `stablePrefix: true`, sections are partitioned strictly into:
 * - Stable prefix (for KV/prompt cache reuse across steps and turns):
 *   L1 -> L2 (no clock) -> L3 -> L6 (sorted by slug) -> L5 pinned memories (sorted by memoryId) + memory/history tool hints -> L7 static scenario guardrails
 * - Dynamic tail (appended after the stable prefix):
 *   recalled memories (sorted by memoryId) -> L3 thread summary -> dynamic DSH dispatch context -> date-level UTC clock
 */
export declare function buildAgentSystemPrompt(input: AgentPromptInput): string;
/** Interactive requests keep the UTC day in system and attach changing facts only at model dispatch. */
export declare function buildAgentPromptParts(input: AgentPromptInput): {
    systemPrompt: string;
    turnContext: string;
};
type Prompt = ProcessLLMRequestArgs["prompt"];
export declare function injectTurnContext(prompt: Prompt, turnContext: string): Prompt;
export {};
