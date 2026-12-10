import type { LanguageModel } from "@mastra/core/llm";
/** Inspect structured fields only. Provider messages, headers and response bodies may contain private data. */
export declare function describeGroupModelFailure(error: unknown): {
    category: string;
    retryDelayMs?: number;
};
export interface GroupModelRecovery {
    readonly takeRetry: () => boolean;
    readonly beforeRetry: (category: string) => void;
    readonly onFailure: (category: string) => void;
}
/** Wrap only stream initiation. Mastra owns and consumes each returned stream exactly as before. */
export declare function withGroupModelRecovery<T extends LanguageModel>(model: T, recovery: GroupModelRecovery): T;
