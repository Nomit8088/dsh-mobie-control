import { type PersonalErrorCode } from "@dsh-mobile/protocol";
import type { BotModelProviderConfig } from "./config.ts";
export interface PersonalBotInput extends Pick<BotModelProviderConfig, "providerId" | "apiKeyEnv"> {
    readonly name: string;
    readonly baseUrl: string;
    readonly allowedModels: readonly string[];
    readonly defaultModel: string;
    readonly maxDailyTurns?: number;
    readonly maxDailyTokens?: number;
}
type Policy = PersonalBotInput & {
    readonly maxDailyTurns: number;
    readonly maxDailyTokens: number;
};
export interface PersonalBotConfig extends Policy {
    readonly definitionRev: number;
    readonly policyRev: number;
}
export declare function failPersonal(code: PersonalErrorCode): never;
/** No ambient provider defaults, raw keys, additional headers or wildcard model policies. */
export declare function parsePersonalModel(input: unknown): Policy;
/** Inspect the selected endpoint only. Never start a background discovery worker or spend a turn. */
export declare function inspectPersonalModels(input: Policy, request?: typeof fetch, env?: NodeJS.ProcessEnv): Promise<{
    models: string[];
    apiKey: string;
}>;
export {};
