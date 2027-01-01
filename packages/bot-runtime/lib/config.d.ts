import { type BotCTeamOpenApi } from "./cteam-api.ts";
import { type BotAccountQuotas, type BotDescriptor, type BotModelInputModality, type BotModelMetadata, type BotReasoningEffort, type BotReviewStage, type BotTransportKind } from "@dsh-mobile/protocol";
import type { BotLedger, PersonalBotDefinition } from "./ledger.ts";
import type { BotActorQuotas, BotCapabilityPack } from "./types.ts";
export declare const DEFAULT_MAX_DAILY_SEARCHES: number;
export declare const DEFAULT_MAX_DAILY_BROWSER_PAGES: number;
export declare const DEFAULT_BOT_ACTOR_QUOTAS: BotActorQuotas;
export declare const DEFAULT_BOT_SYSTEM_PROMPT: string;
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
    /** Default daily browser page limit fallback when no account quota overrides it. */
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
    /** Keep this provider's discovered and static models out of the Gateway catalog. Defaults to true. */
    readonly exposeToGateway?: boolean;
    /** Automatically discover models via OpenAI-compatible GET `<baseUrl>/models` (e.g. Magpie). */
    readonly discoverModels?: boolean;
    /** Trust this discovery endpoint's model input modalities and reasoning levels. */
    readonly discoverModelCapabilities?: boolean;
    /** Optional explicit models endpoint URL (defaults to `<baseUrl>/models`). */
    readonly modelsUrl?: string;
    /** Periodic discovery refresh interval in ms (default 300_000 = 5 min). */
    readonly discoveryIntervalMs?: number;
    /** Optional allowlist filter on discovered model IDs (exact or `*` wildcard). */
    readonly includeModels?: readonly string[];
    /** Optional blocklist filter on discovered model IDs (exact or `*` wildcard). */
    readonly excludeModels?: readonly string[];
}
export interface BotModelConfigEntry {
    readonly id: string;
    readonly displayName?: string;
    readonly providerId?: string;
    readonly inputModalities?: readonly BotModelInputModality[];
    readonly reasoningEfforts?: readonly BotReasoningEffort[];
    /** Node-local tool support override for managed read turns. Never projected to the Gateway. */
    readonly supportsTools?: boolean;
}
export declare const DEFAULT_COMPUTER_INTERNAL_LISTEN_HOST: "127.0.0.1";
export declare const DEFAULT_COMPUTER_INTERNAL_LISTEN_PORT: 8789;
export declare const DEFAULT_COMPUTER_MAX_STEPS: 30;
export declare const DEFAULT_COMPUTER_MAX_IMAGE_HISTORY_STEPS: 3;
export declare const DEFAULT_BOT_MAX_STEPS: 30;
export declare const MAX_BOT_MAX_STEPS: 50;
export interface BotMemoryConfig {
    /** Max L1 account-level long-term memories per account (default 500). */
    readonly maxAccountMemories: number;
    /** Max L2 Bot-level working memories per `(botId, accountId)` (default 500). */
    readonly maxBotMemories: number;
    /** Target token threshold for L3 verbatim hot context before rolling compression (default 40_000). */
    readonly hotWindowTokens: number;
    /** Safety floor on maximum raw messages kept in L3 hot context (default 200). */
    readonly hotMaxMessages: number;
    /** Token budget for pinned/core L1+L2 memories always injected in System Prompt (default 1_800). */
    readonly pinnedBudgetTokens: number;
    /** Top-K long-tail memories recalled via FTS5 per user turn (default 8). */
    readonly recallTopK: number;
    /** Enable lightweight non-blocking post-turn memory extraction (default true). */
    readonly autoExtract: boolean;
}
export declare const DEFAULT_BOT_MEMORY_CONFIG: BotMemoryConfig;
export interface BotManagedSpace {
    readonly accountId: string;
    readonly botId: string;
    readonly spaceId: string;
    readonly resources: readonly string[];
}
export interface BotSkillsConfig {
    readonly managedSpaces?: readonly BotManagedSpace[];
    /** Optional node-level read-only directory containing public declarative Markdown Skills. */
    readonly publicDir?: string;
    /** Max private skills per account in `ledger.sqlite` (default 64). */
    readonly maxPrivatePerAccount: number;
}
export declare const DEFAULT_BOT_SKILLS_CONFIG: BotSkillsConfig;
export interface BotThreadsConfig {
    /** Max threads per `(botId, accountId)` (default 100). */
    readonly maxPerBot: number;
}
export declare const DEFAULT_BOT_THREADS_CONFIG: BotThreadsConfig;
export interface BotComputerConfig {
    readonly enabled: boolean;
    readonly ownerAccountId: string;
    readonly internalListenHost?: string;
    readonly internalListenPort?: number;
    /**
     * Explicit opt-in for Docker/Colima container bridge port forwarding (`127.0.0.1:8789:8789`).
     * Default `false`. Only when `true` is `internalListenHost: "0.0.0.0"` permitted;
     * arbitrary non-loopback public/LAN IPs are always rejected.
     */
    readonly allowContainerBind?: boolean;
    readonly authTokenFile?: string;
    readonly authTokenEnv?: string;
    readonly authToken?: string;
    readonly maxSteps?: number;
    readonly maxImageHistorySteps?: number;
    readonly execEnabled?: boolean;
}
export interface ResolvedBotComputerConfig {
    readonly enabled: true;
    readonly ownerAccountId: string;
    readonly internalListenHost: string;
    readonly internalListenPort: number;
    readonly allowContainerBind?: boolean;
    readonly authTokenFile?: string;
    readonly authToken: string;
    readonly maxSteps: number;
    readonly maxImageHistorySteps: number;
    readonly execEnabled: boolean;
}
export interface BotDshRelayConfig {
    readonly internalListenHost?: string;
    readonly internalListenPort: number;
    readonly allowContainerBind?: boolean;
    readonly authTokenFile: string;
}
import { type TaskAction } from "./task-context.ts";
export interface BotDshDispatchConfig {
    /** Defaults on for platform-synced nodes. Account, Bot and host grants remain required. */
    readonly enabled?: boolean;
    /** Opt in to a single read-only lookup. Both paths revalidate the target before dispatch. */
    readonly executionTargets?: boolean;
    /** Defaults on with DSH dispatch. Requires the Bot owner and a personalBot Bridge. */
    readonly personalQueue?: boolean;
    readonly pendingDispatch?: boolean;
    readonly coordView?: boolean;
    readonly coordTopics?: boolean;
    /** P6 dependency graph, resource claims and explicit item cancellation. Default off. */
    readonly coordPlan?: boolean;
    /** Maximum concurrently claimed P6 items per account/Bot/space. Default 2. */
    readonly coordMaxConcurrent?: number;
    readonly autoCreateTopics?: boolean;
    readonly autoArchiveTopics?: boolean;
    readonly topicArchiveDays?: number;
    readonly taskPush?: boolean;
    readonly mode?: "direct" | "relay";
    /** Opt-in managed task execution switch (defaults to off). Gates `bot/v1/tasks-execute`, `bot/task/send`, `bot/task/status`, and host write actions. */
    readonly taskWrites?: boolean;
    /** Optional explicit task action allowlist. When omitted and `taskWrites` is enabled, defaults to all 5 native DSH actions per single-user decision D8. */
    readonly taskActions?: readonly TaskAction[];
    /**
     * P4-D opt-in: node-held read-only snapshots of declared task deliverables (`bot/v1/task-files`). Default off.
     * Independent of `taskWrites`; requires `enabled`.
     */
    readonly taskFiles?: boolean;
    /**
     * P5 opt-in: explicit node offline queue (`bot/v1/task-queue`, `bot/task/queue/*`). Default off.
     * Requires `enabled`; `bot/task/queue/submit` additionally needs `taskWrites`.
     */
    readonly taskQueue?: boolean;
    /** Per (account, Bot, space) snapshot quota in bytes. Default 256 MiB. */
    readonly taskFileQuotaBytes?: number;
    /** Retention for unpinned snapshots in days. Default 90. Pinned snapshots are never pruned. */
    readonly taskFileRetentionDays?: number;
}
export declare const ALL_DSH_TASK_ACTIONS: readonly TaskAction[];
/** Task writes stay off unless dispatch is enabled and the node configuration sets exactly true. */
export declare function dshTaskWritesEnabled(config: Pick<BotRuntimeConfig, "dshDispatch">): boolean;
/** Task file snapshots stay off unless dispatch is enabled and the node configuration sets `taskFiles` exactly true. */
export declare function dshTaskFilesEnabled(config: Pick<BotRuntimeConfig, "dshDispatch">): boolean;
/** The node queue stays off unless dispatch is enabled and the node configuration sets `taskQueue` exactly true. */
export declare function dshTaskQueueEnabled(config: Pick<BotRuntimeConfig, "dshDispatch">): boolean;
/** Resolved snapshot quota and retention (ms). */
export declare function dshTaskFileLimits(config: Pick<BotRuntimeConfig, "dshDispatch">): {
    quotaBytes: number;
    retentionMs: number;
};
/** Resolve configured task actions for `BotDshDispatch` (returns explicit list or all 5 actions under D8 when `taskWrites` is enabled). */
export declare function dshTaskActions(config: Pick<BotRuntimeConfig, "dshDispatch">): readonly TaskAction[];
export declare function resolveDshRelayConfig(config: BotRuntimeConfig): {
    host: string;
    port: number;
    authToken: string;
    allowContainerBind: boolean | undefined;
} | null;
export interface PublicMcpServerConfig {
    readonly name: string;
    readonly url: string;
    readonly allowedTools?: readonly string[];
    readonly timeoutMs?: number;
}
export interface IntranetHostRule {
    readonly host: string;
    readonly ports?: readonly number[];
    readonly allowHttp?: boolean;
    readonly allowedConnectors: readonly ("gitlab" | "cteam")[];
}
export declare const DEFAULT_OBSIDIAN_MAX_VAULT_BYTES: number;
export declare const DEFAULT_OBSIDIAN_MAX_FILE_BYTES: number;
export declare const DEFAULT_OBSIDIAN_SYNC_INTERVAL_SEC = 60;
export interface BotSpacesConfig {
    readonly enabled?: boolean;
    /** Raw P6 knowledge configuration; validated by the knowledge module, never interpreted here. */
    readonly knowledge?: unknown;
}
/** True only when node config explicitly opts into P7 space routing. */
export declare function spacesEnabled(config: Pick<BotRuntimeConfig, "spaces">): boolean;
export interface McpToolBinding {
    readonly serverId: string;
    readonly url: string;
    readonly name: string;
    readonly arguments: readonly string[];
}
/** Operator-reviewed single-purpose tools. Remote annotations cannot add entries. */
export interface McpActionPolicy {
    readonly readOnlyTools?: readonly McpToolBinding[];
    readonly writeTools?: readonly (McpToolBinding & {
        readonly command: string;
    })[];
}
export interface BotRuntimeConfig {
    /** Omitted accountIds includes all authorized accounts. An explicit empty list includes none. */
    readonly privateChat?: {
        readonly accountIds?: readonly string[];
        readonly records?: boolean;
        /** Set false to disable connection-local, on-demand diagnostics. */
        readonly toolTrace?: boolean;
        readonly replyActions?: boolean;
        readonly approval?: boolean;
        /** Suggest only by default. Enforcement additionally requires an explicit user opt-in. */
        readonly autoReview?: false | BotReviewStage;
        readonly detachedGitlab?: boolean;
        /** Defaults on when approval and DSH dispatch are enabled. */
        readonly dispatchConfig?: boolean;
    };
    /** Local rollouts only. No setting disables the authorization fence. */
    readonly p2?: {
        readonly dynamic?: boolean;
        readonly botIds?: readonly string[];
        readonly adapters?: readonly ("chat" | "responses")[];
        readonly persona?: boolean;
        readonly stablePrefix?: boolean;
        readonly budget?: boolean;
        readonly modelWindows?: Readonly<Record<string, number>>;
        readonly mcp?: McpActionPolicy;
    };
    /** Managed private reads and follow-up default on, subject to live authorization and negotiation. */
    readonly readToolTrial?: {
        readonly enabled?: boolean;
        /** Consume verified events on existing private subscriptions only. */
        readonly workFollow?: boolean;
        /** @deprecated Accepted for older configurations, ignored for eligibility. */
        readonly botIds?: readonly string[];
        /** Optional capability limits. An explicit empty list supports none. */
        readonly adapters?: readonly ("chat" | "responses")[];
        readonly toolModels?: readonly string[];
    };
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
    /** Local-only base safety system prompt applied to all user-created Bots on this node. */
    readonly systemPrompt?: string;
    /** Default max tool-loop steps for ordinary interactive turns (default 30, hard ceiling 50). */
    readonly defaultMaxSteps?: number;
    /** Three-tier memory and L3 token rolling compression limits. */
    readonly memory?: Partial<BotMemoryConfig>;
    /** Lightweight read-only declarative Markdown Skill configuration. */
    readonly skills?: Partial<BotSkillsConfig>;
    /** Multi-thread limits per Bot. */
    readonly threads?: Partial<BotThreadsConfig>;
    /** Optional node-level safety ceilings capping Gateway-assigned account quotas. */
    readonly maxQuotas?: Partial<BotAccountQuotas>;
    readonly browser?: Partial<BotBrowserConfig>;
    /** Admin-only Mac mini host computer control reverse bridge configuration (loopback-only). */
    readonly computer?: BotComputerConfig;
    readonly dshDispatch?: BotDshDispatchConfig;
    /**
     * P7 space routing (off by default). Only with `enabled: true` does the node report `spaces`,
     * accept the signed `spaces` policy section and negotiate `bot/v1/spaces`. `knowledge` is the P6
     * knowledge node configuration, validated by the knowledge module.
     */
    readonly spaces?: BotSpacesConfig;
    readonly dshRelay?: BotDshRelayConfig;
    readonly intranetHostAllowlist?: readonly IntranetHostRule[];
    readonly gitlab?: {
        readonly enabled: boolean;
        readonly maxInstancesPerAccount?: number;
    };
    readonly cteam?: {
        readonly enabled: boolean;
        readonly baseUrl: string;
        readonly openApi?: BotCTeamOpenApi;
    };
    readonly obsidian?: {
        readonly enabled: boolean;
        readonly gitBinaryPath?: string;
        readonly maxVaultBytes?: number;
        readonly maxFileBytes?: number;
        readonly syncIntervalSec?: number;
    };
    readonly providers?: Readonly<Record<string, BotModelProviderConfig>>;
    /** Manually declared model pool entries (also enrich discovered provider models with modalities/efforts). */
    readonly models?: readonly BotModelConfigEntry[];
    readonly publicMcpServers?: readonly PublicMcpServerConfig[];
}
/**
 * Runtime definition materialized for a user-created Bot persisted in `ledger.sqlite`.
 * Capabilities, allowed models, and quotas come dynamically from the owner's Gateway
 * account policy intersected with this node's live model catalog and infrastructure.
 */
export interface EffectiveBotDefinition {
    readonly botId: string;
    readonly displayName: string;
    readonly avatar: string | null;
    readonly definitionRevision: number;
    readonly systemPrompt: string;
    readonly ownerAccountId: string;
    readonly publicMcpServers?: readonly PublicMcpServerConfig[];
}
export declare function resolveBotBaseSystemPrompt(config: BotRuntimeConfig): string;
export declare function resolveUserBotDefinition(config: BotRuntimeConfig, definition: PersonalBotDefinition): EffectiveBotDefinition | undefined;
export declare function getEffectiveBotDefinition(config: BotRuntimeConfig, ledger: BotLedger, botId: string): EffectiveBotDefinition | undefined;
export declare function projectUserBotDescriptor(definition: PersonalBotDefinition, allowedModels?: readonly string[], capabilityPacks?: readonly BotCapabilityPack[]): BotDescriptor;
export interface ResolvedProviderCredentials {
    readonly providerId: string;
    readonly apiKey?: string;
    readonly baseUrl?: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly api?: "chat" | "responses";
}
export declare function isLoopbackListenHost(host: unknown): host is string;
/**
 * Validates the listen host for the internal computer reverse bridge.
 * Defaults to strict loopback (`127.0.0.1` / `::1` / `localhost`).
 * Only when `allowContainerBind === true` is `"0.0.0.0"` additionally permitted
 * (for container bridge forwarding mapped strictly to host `127.0.0.1:<port>`).
 * Arbitrary public/LAN/Tailnet IPs and IPv6 wildcards remain unconditionally rejected.
 */
export declare function isAllowedComputerListenHost(host: unknown, allowContainerBind?: boolean): host is string;
export declare function validateComputerSharedSecret(raw: unknown, label?: string): string;
/**
 * Resolves and strictly validates the optional admin computer control configuration.
 * Returns `null` when `config.computer` is absent or `enabled !== true`.
 */
export declare function resolveBotComputerConfig(config: BotRuntimeConfig, env?: NodeJS.ProcessEnv): ResolvedBotComputerConfig | null;
export declare function resolveBotDefaultMaxSteps(config: BotRuntimeConfig, override?: number): number;
export declare function resolveBotMemoryConfig(config: BotRuntimeConfig): BotMemoryConfig;
export declare function resolveBotSkillsConfig(config: BotRuntimeConfig): BotSkillsConfig;
export declare function resolveBotThreadsConfig(config: BotRuntimeConfig): BotThreadsConfig;
export declare function resolveBotBrowserConfig(config: BotRuntimeConfig): BotBrowserConfig;
/**
 * Resolves effective account quotas from the Gateway-assigned account policy,
 * optionally capped by node-local safety ceilings (`config.maxQuotas`).
 */
export declare function resolveEffectiveQuotas(config: BotRuntimeConfig, accountQuotas?: Partial<BotAccountQuotas>): BotAccountQuotas;
export declare function normalizeStaticModelEntries(models: readonly BotModelConfigEntry[] | undefined): BotModelMetadata[];
/** Shared by admission and each turn. The caller still checks the actor, scene and source grants. */
export declare function readToolExclusion(config: BotRuntimeConfig, model: string, catalog: {
    hasModel(id: string): boolean;
    supportsTools?(id: string): boolean | undefined;
}): "off" | "adapter" | "model" | undefined;
export declare function workFollowEnabled(config: BotRuntimeConfig): boolean;
export declare function privateChatAccountEnabled(chat: BotRuntimeConfig["privateChat"], accountId: string): boolean;
export declare function autoReviewRollout(chat: BotRuntimeConfig["privateChat"], accountId: string): false | BotReviewStage;
export declare function validateBotRuntimeConfig(config: BotRuntimeConfig): BotRuntimeConfig;
export declare function loadBotRuntimeConfig(filePath: string): BotRuntimeConfig;
/**
 * Resolves model provider credentials locally from node config or environment.
 * Secrets never leave the local runtime process.
 */
export declare function resolveProviderCredentials(config: BotRuntimeConfig, providerId: string, env?: NodeJS.ProcessEnv): ResolvedProviderCredentials;
