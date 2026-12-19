import type { BotMemoryItem, BotPersonaPreset } from "@dsh-mobile/protocol";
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
    /** Interactive single-Bot chats only, when `bot_thread_suggest_new` is mounted. */
    readonly threadSuggestGuidance?: string;
    readonly unattended?: boolean;
    readonly groupTurn?: {
        readonly hasHandoffTool: boolean;
    };
}
export declare function formatGroupPromptContext(group: GroupExecutionContext): string;
/**
 * Assembles the 7-layer System Prompt for `MastraEngine` in strict priority order:
 * 1. Node safety baseline + anti-prompt-injection & memory guardrails (highest priority)
 * 2. Persona preset & natural expression norms + current time context
 * 3. User custom instructions
 * 4. Real-time connector status summary (only authorized connectors)
 * 5. Layered memory snapshot (L1 account, L2 bot, L3 thread summary)
 * 6. Lightweight read-only Skill catalog index (slug/name/description only)
 * 7. Per-turn scenario guardrails (Web / Attachment / Computer / Schedule Unattended)
 */
export declare function buildAgentSystemPrompt(input: AgentPromptInput): string;
