import { type BotCapabilityPack, type BotDefinitionStatus, type BotDescriptor } from "@dsh-mobile/protocol";
import type { BotActorQuotas } from "./types.ts";
export declare const DEFAULT_MAX_DAILY_SEARCHES = 50;
export declare const DEFAULT_BOT_ACTOR_QUOTAS: BotActorQuotas;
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
    readonly capabilityPacks: readonly BotCapabilityPack[];
    readonly quotas?: Partial<BotActorQuotas>;
    readonly publicMcpServers?: readonly PublicMcpServerConfig[];
}
export interface BotRuntimeConfig {
    readonly nodeId: string;
    readonly platformId: string;
    readonly platformOrigin: string;
    readonly dataDir: string;
    readonly listenHost?: string;
    readonly listenPort?: number;
    readonly defaultQuotas?: Partial<BotActorQuotas>;
    readonly providers?: Readonly<Record<string, BotModelProviderConfig>>;
    readonly bots: readonly BotDefinitionConfig[];
}
export interface ResolvedProviderCredentials {
    readonly providerId: string;
    readonly apiKey?: string;
    readonly baseUrl?: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly api?: "chat" | "responses";
}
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
export declare function projectBotCatalog(config: BotRuntimeConfig): BotDescriptor[];
