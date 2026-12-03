import { type BotCapabilityPack, type BotDefinitionStatus, type BotDescriptor, type BotModelInputModality, type BotReasoningEffort, type BotTransportKind } from "@dsh-mobile/protocol";
import { type BotLedger, type PersonalBotDefinition } from "./ledger.ts";
import type { BotActorQuotas } from "./types.ts";
export declare const DEFAULT_MAX_DAILY_SEARCHES = 50;
export declare const DEFAULT_MAX_DAILY_BROWSER_PAGES = 100;
export declare const DEFAULT_BOT_ACTOR_QUOTAS: BotActorQuotas;
export interface BotBrowserConfig {
    readonly enabled: boolean;
    /** Maximum concurrent isolated Chromium contexts across the node (1–4, default 2). */
    readonly maxConcurrentContexts: number;
    /** Idle inactivity threshold before closing a user's browser context (default 5 min). */
    readonly idleTimeoutMs: number;
    /** Single-step navigation timeout (default 20s). */
    readonly navigationTimeoutMs: number;
    /** Per-(botId, accountId, targetHost) sliding-window egress rate limit per minute. */
    readonly maxDomainRequestsPerMinute: number;
    /** Per-(botId, accountId) daily page open quota persisted in ledger.sqlite. */
    readonly maxDailyBrowserPages: number;
    /** Maximum single downloaded file size in bytes (bounded by sandbox attachment limit). */
    readonly maxDownloadBytes: number;
    /** Maximum UTF-8 bytes returned by DOM text/structure extraction (default 32 KiB). */
    readonly maxExtractBytes: number;
    /** Maximum screenshot byte size (default 5 MiB). */
    readonly maxScreenshotBytes: number;
    /** Maximum tabs/pages allowed per isolated context (1–2, default 2). */
    readonly maxPagesPerContext: number;
    /** Optional node-level domain allowlist (local-only; never projected in catalog). */
    readonly allowedDomains?: readonly string[];
    /** Optional node-level domain blocklist (local-only; never projected in catalog). */
    readonly blockedDomains?: readonly string[];
    /** Allowed destination TCP ports (default [80, 443]). */
    readonly allowedPorts?: readonly number[];
    /** Allowed MIME types for `bot_browser_download` (defaults to BOT_ALLOWED_ATTACHMENT_MIME_TYPES). */
    readonly allowedDownloadMimeTypes?: readonly string[];
    /** Optional local Chromium executable path (local-only; NEVER exposed in catalog). */
    readonly executablePath?: string;
    /**
     * Explicit opt-in for restricted containers where Chromium sandboxing is unavailable.
     * Default `false` (never silently enabled); audited whenever enabled.
     */
    readonly allowNoSandbox?: boolean;
}
export declare const DEFAULT_BOT_BROWSER_CONFIG: BotBrowserConfig;
export interface BotModelProviderConfig {
    readonly providerId: string;
    /** Local-only secret; NEVER exported in projected catalog or audit logs. */
    readonly apiKey?: string;
    readonly apiKeyEnv?: string;
    readonly baseUrl?: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly api?: "chat" | "responses";
}
export interface PublicMcpServerConfig {
    readonly name: string;
    readonly url: string;
    readonly allowedTools?: readonly string[];
    readonly timeoutMs?: number;
}
export interface BotDefinitionConfig {
    readonly botId: string;
    readonly displayName: string;
    readonly description: string;
    readonly avatar?: string | null;
    readonly status?: BotDefinitionStatus;
    readonly definitionRevision: number;
    /** Local-only system prompt; NEVER uploaded to Gateway or sent in BotDescriptor. */
    readonly systemPrompt: string;
    readonly defaultModel: string;
    readonly allowedModels: readonly string[];
    /** Optional per-model reasoning efforts the user may pick (keys must be in `allowedModels`). */
    readonly modelReasoningEfforts?: Readonly<Record<string, readonly BotReasoningEffort[]>>;
    /** Input modes verified against each exact model route. Unlisted models accept text only. */
    readonly modelInputModalities?: Readonly<Record<string, readonly BotModelInputModality[]>>;
    readonly capabilityPacks: readonly BotCapabilityPack[];
    readonly quotas?: Partial<BotActorQuotas>;
    readonly publicMcpServers?: readonly PublicMcpServerConfig[];
}
export interface BotRuntimeConfig {
    readonly nodeId: string;
    readonly nodeDisplayName?: string;
    readonly platformId: string;
    readonly platformOrigin: string;
    readonly dataDir: string;
    readonly listenHost?: string;
    readonly listenPort?: number;
    readonly transport?: BotTransportKind;
    readonly publicEndpoint?: string;
    readonly tlsSpkiSha256B64?: string | null;
    readonly defaultQuotas?: Partial<BotActorQuotas>;
    readonly browser?: Partial<BotBrowserConfig>;
    readonly providers?: Readonly<Record<string, BotModelProviderConfig>>;
    readonly personalBotTemplateId?: string;
    readonly bots: readonly BotDefinitionConfig[];
}
export interface EffectiveBotDefinition extends BotDefinitionConfig {
    readonly personalOwnerAccountId?: string;
}
export declare function botModelSupportsImages(bot: BotDefinitionConfig, model: string): boolean;
export declare function resolveBotDefaultModel(bot: EffectiveBotDefinition, allowedModels: readonly string[]): string | null;
export declare function getPersonalBotTemplate(config: BotRuntimeConfig): BotDefinitionConfig | undefined;
export declare function resolvePersonalBotDefinition(config: BotRuntimeConfig, definition: PersonalBotDefinition): EffectiveBotDefinition | undefined;
export declare function getEffectiveBotDefinition(config: BotRuntimeConfig, staticBots: ReadonlyMap<string, BotDefinitionConfig>, ledger: BotLedger, botId: string): EffectiveBotDefinition | undefined;
export interface ResolvedProviderCredentials {
    readonly providerId: string;
    readonly apiKey?: string;
    readonly baseUrl?: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly api?: "chat" | "responses";
}
/**
 * Resolves the effective node-level browser configuration.
 * - If `config.browser.enabled` is omitted, defaults to `true` when any bot declares
 *   the `"browser"` capability pack, otherwise `false`.
 * - Sensitive local-only fields (`executablePath`, `allowedDomains`, `blockedDomains`)
 *   stay strictly inside the runtime and are never projected by `projectBotCatalog`.
 */
export declare function resolveBotBrowserConfig(config: BotRuntimeConfig): BotBrowserConfig;
export declare function resolveBotQuotas(config: BotRuntimeConfig, bot: BotDefinitionConfig): BotActorQuotas;
export declare function validateBotRuntimeConfig(config: BotRuntimeConfig): BotRuntimeConfig;
export declare function loadBotRuntimeConfig(filePath: string): BotRuntimeConfig;
/**
 * Resolves model provider credentials locally from node config or environment.
 * Secrets never leave the local runtime process.
 */
export declare function resolveProviderCredentials(config: BotRuntimeConfig, providerId: string, env?: NodeJS.ProcessEnv): ResolvedProviderCredentials;
/**
 * Projects sanitized Bot descriptors safe to report to Gateway or return to clients.
 * Strips local-only fields (`systemPrompt`, provider secrets, `dataDir`, internal paths).
 */
export declare function projectBotDescriptor(bot: BotDefinitionConfig): BotDescriptor;
export declare function projectBotCatalog(config: BotRuntimeConfig): BotDescriptor[];
