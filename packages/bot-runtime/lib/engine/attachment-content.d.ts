import type { ProcessLLMRequestArgs } from "@mastra/core/processors";
import { type BotAttachmentRef } from "@dsh-mobile/protocol";
import type { BotSandboxFs, BotSandboxScope } from "../capabilities/sandbox-fs.ts";
type Prompt = ProcessLLMRequestArgs["prompt"];
type UserPart = Extract<Prompt[number], {
    role: "user";
}>["content"][number];
export interface TurnAttachmentContent {
    readonly labels: readonly string[];
    readonly fileNames: readonly string[];
    readonly parts: readonly UserPart[];
    readonly inputTokenBudget: number;
}
export declare function prepareTurnAttachmentContent(options: {
    readonly sandbox: BotSandboxFs;
    readonly scope: BotSandboxScope;
    readonly attachments: readonly BotAttachmentRef[];
    readonly supportsImages: boolean;
    readonly signal: AbortSignal;
    readonly assertAccess?: () => void;
}): Promise<TurnAttachmentContent>;
export declare function injectTurnAttachmentContent(prompt: Prompt, userText: string, parts: readonly UserPart[]): Prompt;
export {};
