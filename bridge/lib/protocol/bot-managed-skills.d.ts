export declare const BOT_CAP_MANAGED_SKILLS: "bot/v1/managed-skills";
/**
 * Optional view of skills a Bot may later start on a computer. Only connections that negotiated it receive such rows.
 * They have no switch and never run: dispatch belongs to the task scheduler, which stays closed.
 */
export declare const BOT_CAP_MANAGED_SKILLS_DISPATCH: "bot/v1/managed-skills-dispatch";
declare const reasons: readonly ["disabled", "dependency", "connector", "resource", "model", "space", "unavailable", "conflict"];
declare const missingKinds: readonly ["connector", "dsh-host", "not-installed", "unknown"];
export type BotManagedSkillMissing = (typeof missingKinds)[number];
export interface BotManagedSkillHost {
    readonly hostId: string;
    readonly name: string;
    readonly installed: boolean;
}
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
    /** Dispatch rows only: always disabled; `available` means nothing is missing, not that it can run now. */
    readonly mode?: "dispatch";
    readonly missing?: readonly BotManagedSkillMissing[];
    readonly missingConnectors?: readonly string[];
    readonly hosts?: readonly BotManagedSkillHost[];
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
