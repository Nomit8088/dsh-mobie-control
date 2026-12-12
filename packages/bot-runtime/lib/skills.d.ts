import { type BotAccountPermissions, type BotSkillDetail, type BotSkillSource, type BotSkillSummary, type BotSkillUpsertArgs } from "@dsh-mobile/protocol";
import type { BotManagedSkills } from "./managed-skills.ts";
import type { BotSkillStore } from "./skill-store.ts";
export interface ParsedSkillDocument {
    readonly slug: string;
    readonly name: string;
    readonly description: string;
    readonly tags: readonly string[];
    readonly requiredConnectors: readonly string[];
    readonly version?: string;
    readonly body: string;
    readonly rawContent: string;
}
export interface PublicSkillRecord {
    readonly skillId: string;
    readonly slug: string;
    readonly name: string;
    readonly description: string;
    readonly tags: readonly string[];
    readonly requiredConnectors: readonly string[];
    readonly version?: string;
    readonly content: string;
    readonly updatedAt: number;
}
/**
 * Reserved Phase 2 extension point for filtering read-only Skill visibility
 * based on account permissions, node-configured connectors, and future enterprise/vault connectors.
 */
export interface BotSkillPermissionContext {
    readonly accountId: string;
    readonly botId: string;
    readonly permissions: BotAccountPermissions;
    readonly configuredConnectors?: ReadonlySet<string>;
    readonly isConnectorAuthorized?: (connectorId: string) => boolean;
    /** Shared groups can use node public skills backed only by public web tools. */
    readonly publicOnly?: boolean;
    readonly managedSkillSpaceId?: string;
    readonly managedAccess?: () => boolean;
    readonly managedConnector?: (id: string) => boolean;
    /** The connection negotiated `bot/v1/managed-skills-dispatch`: the managed list also shows read-only dispatch rows. */
    readonly managedDispatch?: boolean;
}
/**
 * Reserved Phase 2 extension point for resolving logical path placeholders
 * (e.g. `{{VAULT_ROOT}}`) to safe logical URIs. Absolute host paths are always rejected.
 */
export type BotSkillPlaceholderResolver = (context: {
    readonly accountId: string;
    readonly botId: string;
}) => Readonly<Record<string, string>>;
/**
 * Parses and strictly validates a declarative read-only Markdown Skill with optional
 * controlled YAML frontmatter. Enforces 16 KiB UTF-8 cap, whitelisted frontmatter keys,
 * and rejects active script/shebang smuggling.
 */
export declare function parseSkillMarkdown(rawContent: string, overrides?: {
    readonly slug?: string;
    readonly name?: string;
    readonly description?: string;
    readonly tags?: readonly string[];
    readonly requiredConnectors?: readonly string[];
    readonly version?: string;
    readonly fallbackSlug?: string;
}): ParsedSkillDocument;
/**
 * Resolves logical path placeholders such as `{{VAULT_ROOT}}` into safe logical URIs.
 * Never resolves to or leaks host filesystem absolute paths.
 */
export declare function resolveSkillPlaceholders(content: string, extraPlaceholders?: Readonly<Record<string, string>>): string;
/**
 * Checks whether an account/bot is authorized to see and read a Skill based on
 * `requiredConnectors`. Unauthorized accounts cannot even see restricted public skills
 * in their catalog or list responses.
 */
export declare function isSkillAuthorizedForScope(requiredConnectors: readonly string[], ctx: BotSkillPermissionContext): boolean;
/**
 * Safely scans a read-only node public Skills directory (`.md` files only, max depth 2).
 * Rejects symlinks or paths escaping `publicDir` and never exposes host paths.
 */
export declare function loadPublicSkillsFromDir(publicDir: string): PublicSkillRecord[];
export interface BotSkillManagerOptions {
    readonly store: BotSkillStore;
    readonly managed?: BotManagedSkills;
    readonly publicDir?: string;
    readonly maxPrivatePerAccount?: number;
    readonly placeholderResolver?: BotSkillPlaceholderResolver;
    readonly now?: () => number;
}
/**
 * Coordinates two-layer read-only Skills (node public directory + per-account SQLite private skills),
 * private-over-public precedence by `slug`, per-Bot `disabledSkillIds`, permission filtering,
 * and on-demand body loading with safe logical path placeholders.
 */
export declare class BotSkillManager {
    #private;
    readonly managed?: BotManagedSkills;
    constructor(options: BotSkillManagerOptions);
    get maxPrivatePerAccount(): number;
    private loadPublicSkills;
    private toSummary;
    private privateVisible;
    getContextCounts(ctx: BotSkillPermissionContext): {
        readonly publicCount: number;
        readonly privateCount: number;
    };
    /**
     * Lists effective visible skills for the App management screen.
     * When a private skill overrides a public skill with the same slug, the effective private
     * entry is returned (and if `includePublic` is true, non-overridden authorized public skills follow).
     */
    listForBot(ctx: BotSkillPermissionContext, disabledSkillIds: readonly string[], options?: {
        readonly includePublic?: boolean;
    }): {
        readonly skills: BotSkillSummary[];
        readonly maxPrivateSkills: number;
    };
    /**
     * Returns the lightweight catalog index (`slug`, `name`, `description`) injected into Layer 6
     * of the System Prompt. Excludes disabled skills and unauthorized skills; never includes body text.
     */
    getPromptCatalog(ctx: BotSkillPermissionContext, disabledSkillIds: readonly string[]): ReadonlyArray<{
        readonly slug: string;
        readonly name: string;
        readonly description: string;
    }>;
    /**
     * Fetches full detail for App viewer/editor (private takes precedence over public unless `source` specifies).
     */
    getSkill(ctx: BotSkillPermissionContext, disabledSkillIds: readonly string[], slug: string, source?: BotSkillSource): BotSkillDetail;
    /**
     * On-demand read for the model tool `bot_skill_read({ slug })`.
     * Applies authorization, private-over-public precedence, per-Bot disabled check,
     * and safe logical path placeholder resolution.
     */
    readForTool(ctx: BotSkillPermissionContext, disabledSkillIds: readonly string[], slug: string): {
        readonly slug: string;
        readonly name: string;
        readonly description: string;
        readonly source: BotSkillSource | "managed";
        readonly content: string;
    };
    upsertPrivateSkill(ctx: BotSkillPermissionContext, disabledSkillIds: readonly string[], args: BotSkillUpsertArgs): {
        readonly skill: BotSkillDetail;
        readonly created: boolean;
    };
    deletePrivateSkill(accountId: string, slug: string): boolean;
}
