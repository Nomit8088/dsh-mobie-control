export declare const BOT_CAP_MANAGED_SKILLS: "bot/v1/managed-skills";
declare const reasons: readonly ["disabled", "dependency", "connector", "resource", "model", "space", "unavailable", "conflict"];
export interface BotManagedSkillSummary {
    readonly skillId: string;
    readonly spaceId: string;
    readonly slug: string;
    readonly name: string;
    readonly description: string;
    readonly version: string;
    readonly requiresSkills: readonly string[];
    readonly requiredConnectors: readonly string[];
    readonly resources: readonly string[];
    readonly enabled: boolean;
    readonly revision: number;
    readonly available: boolean;
    readonly unavailableReason?: (typeof reasons)[number];
}
export type BotManagedSkillListArgs = Record<string, never>;
export interface BotManagedSkillListResponse {
    readonly skills: readonly BotManagedSkillSummary[];
}
export interface BotManagedSkillSetArgs {
    readonly skillId: string;
    readonly spaceId: string;
    readonly enabled: boolean;
    readonly expectedRevision: number;
}
export interface BotManagedSkillSetResponse {
    readonly skill: BotManagedSkillSummary;
}
export declare function parseBotManagedSkillListArgs(value: unknown): BotManagedSkillListArgs | null;
export declare function parseBotManagedSkillSetArgs(value: unknown): BotManagedSkillSetArgs | null;
export declare function parseBotManagedSkillListResponse(value: unknown): BotManagedSkillListResponse | null;
export declare function parseBotManagedSkillSetResponse(value: unknown): BotManagedSkillSetResponse | null;
export {};
