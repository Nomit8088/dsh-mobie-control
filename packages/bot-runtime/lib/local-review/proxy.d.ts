import { type BotTurnUsage } from "@dsh-mobile/protocol";
import { type ReviewConfig, type ReviewModel } from "./config.ts";
export interface ReviewInput {
    readonly prompt: unknown;
    readonly instructions: string;
    readonly schema: unknown;
    readonly signal: AbortSignal;
}
export declare function reviewBody(model: ReviewModel, input: ReviewInput): string;
export declare function probe(config: ReviewConfig, signal: AbortSignal): Promise<Set<string>>;
export declare function generate(config: ReviewConfig, model: ReviewModel, signal: AbortSignal, body: string): Promise<{
    usage?: BotTurnUsage | undefined;
    output: {
        finishReason: string;
        content: {
            type: string;
            text: string;
        }[];
        warnings: never[];
    } | null;
}>;
