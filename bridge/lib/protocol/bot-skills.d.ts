export declare const BOT_CAP_SKILLS: "bot/v1/skills";
export declare const BOT_SKILL_SOURCES: readonly ["public", "manual", "obsidian"];
export type BotSkillSource = (typeof BOT_SKILL_SOURCES)[number];
export declare const BOT_SKILL_PRIVATE_SOURCES: readonly ["manual", "obsidian"];
export type BotPrivateSkillSource = (typeof BOT_SKILL_PRIVATE_SOURCES)[number];
export declare const BOT_SKILL_MAX_SLUG = 64;
export declare const BOT_SKILL_MAX_NAME = 120;
export declare const BOT_SKILL_MAX_DESCRIPTION = 320;
export declare const BOT_SKILL_MAX_CONTENT_BYTES: number;
export declare const BOT_SKILL_MAX_TAGS = 12;
export declare const BOT_SKILL_MAX_TAG_LEN = 32;
export declare const BOT_SKILL_MAX_CONNECTORS = 12;
export declare const BOT_SKILL_DEFAULT_MAX_PER_ACCOUNT = 64;
export declare const BOT_SKILL_MAX_LIST_ITEMS = 256;
export declare const BOT_SKILL_SLUG_RE: RegExp;
export interface BotSkillsContext {
    readonly enabled: true;
    readonly maxPrivateSkills: number;
    readonly publicCount: number;
    readonly privateCount: number;
}
export interface BotSkillSummary {
    readonly skillId: string;
    readonly slug: string;
    readonly source: BotSkillSource;
    readonly name: string;
    readonly description: string;
    readonly tags: readonly string[];
    readonly requiredConnectors: readonly string[];
    readonly version?: string;
    readonly editable: boolean;
    readonly overriddenByPrivate?: boolean;
    readonly disabledForBot: boolean;
    readonly revision: number;
    readonly updatedAt: number;
}
export interface BotSkillDetail extends BotSkillSummary {
    readonly content: string;
}
export interface BotSkillListArgs {
    readonly includePublic?: boolean;
}
export interface BotSkillListResponse {
    readonly skills: readonly BotSkillSummary[];
    readonly maxPrivateSkills: number;
}
export interface BotSkillGetArgs {
    readonly slug: string;
    readonly source?: BotSkillSource;
}
export interface BotSkillGetResponse {
    readonly skill: BotSkillDetail;
}
export interface BotSkillUpsertArgs {
    readonly slug?: string;
    readonly name?: string;
    readonly description?: string;
    readonly tags?: readonly string[];
    readonly requiredConnectors?: readonly string[];
    readonly version?: string;
    readonly content: string;
    readonly expectedRevision?: number;
}
export interface BotSkillUpsertResponse {
    readonly skill: BotSkillDetail;
    readonly created: boolean;
}
export interface BotSkillDeleteArgs {
    readonly slug: string;
}
export interface BotSkillDeleteResponse {
    readonly slug: string;
    readonly deleted: boolean;
}
export declare function isBotSkillSource(value: unknown): value is BotSkillSource;
export declare function isBotSkillSlug(value: unknown): value is string;
export declare function isBotSkillName(value: unknown): value is string;
export declare function isBotSkillDescription(value: unknown): value is string;
/** First 320 characters of a longer skill description, for Bot frames and the prompt catalog. */
export declare function botSkillDescriptionPreview(value: string): string;
export declare function isBotSkillContent(value: unknown): value is string;
export declare function isBotSkillTags(value: unknown): value is readonly string[];
export declare function isBotSkillRequiredConnectors(value: unknown): value is readonly string[];
export declare function isBotSkillsContext(value: unknown): value is BotSkillsContext;
export declare function isBotSkillSummary(value: unknown): value is BotSkillSummary;
export declare function isBotSkillDetail(value: unknown): value is BotSkillDetail;
export declare function parseBotSkillListArgs(value: unknown): BotSkillListArgs | null;
export declare function parseBotSkillGetArgs(value: unknown): BotSkillGetArgs | null;
export declare function parseBotSkillUpsertArgs(value: unknown): BotSkillUpsertArgs | null;
export declare function parseBotSkillDeleteArgs(value: unknown): BotSkillDeleteArgs | null;
export declare function parseBotSkillListResponse(value: unknown): BotSkillListResponse | null;
export declare function parseBotSkillGetResponse(value: unknown): BotSkillGetResponse | null;
export declare function parseBotSkillUpsertResponse(value: unknown): BotSkillUpsertResponse | null;
export declare function parseBotSkillDeleteResponse(value: unknown): BotSkillDeleteResponse | null;
