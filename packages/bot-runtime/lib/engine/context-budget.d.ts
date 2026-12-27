import type { BotMemoryItem } from "@dsh-mobile/protocol";
import type { ThreadMessageSnapshot } from "./thread-compactor.ts";
declare const limits: {
    chat: {
        memory: number;
        recent: number;
        summary: number;
    };
    work: {
        memory: number;
        recent: number;
        summary: number;
    };
    complex: {
        memory: number;
        recent: number;
        summary: number;
    };
};
export type ContextScene = keyof typeof limits;
type Message = ThreadMessageSnapshot & {
    readonly content?: unknown;
    readonly external?: boolean;
};
/** Call once on the union of currently authorized memory tiers. Preserve the original objects. */
export declare function selectContextMemories(items: readonly BotMemoryItem[], query: string, scene?: ContextScene): BotMemoryItem[];
export interface ToolReply {
    readonly userId: string;
    readonly content: {
        format: 2;
        parts: [{
            type: "text";
            text: string;
        }];
    };
}
/** Project a completed tool turn as a question and answer. Never pass the stored tool payload to Mastra. */
export declare function projectToolHistory(messages: readonly Message[], availableIds: ReadonlySet<string>, scopeKey: string, completed: (userId: string, assistantId: string) => boolean): {
    history: Message[];
    replies: Map<string, ToolReply>;
};
/** Legacy rolling window. A tool answer and its question always enter or leave together. */
export declare function selectHotHistory(history: readonly Message[], replies: ReadonlyMap<string, ToolReply>, availableIds: ReadonlySet<string>, covered: ReadonlySet<string>, budget: number): Set<string>;
interface HistoryInput {
    /** Chronological, already authorized for this request. Never reuse a previous selection or stored summary. */
    readonly messages: readonly Message[];
    readonly query: string;
    readonly scene?: ContextScene;
    readonly windowTokens: number;
    readonly fixedTokens: number;
    readonly outputTokens: number;
    readonly toolResultTokens: number;
    readonly remainingTokens?: number;
    readonly maxMessages?: number;
    /** Original Mastra recall window, before authorization removed any rows. */
    readonly availableIds?: ReadonlySet<string>;
    readonly requiredIds?: ReadonlySet<string>;
}
export declare function selectContextHistory(input: HistoryInput): {
    keptIds: Set<string>;
    summary: string;
    estimatedTokens: number;
    overflow: boolean;
};
/** Tools are stable descriptors including action/schema revisions. No prompt or result is cached here. */
export declare function contextCacheKey(scope: {
    accountId: string;
    nodeId: string;
    botId: string;
    spaceId: string | null;
    threadId: string;
    permissionVersion: string | number;
    model: string;
    tools: readonly string[];
}): string;
export {};
