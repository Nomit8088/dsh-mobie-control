import { readFileSync } from "node:fs";
import {
  BOT_ALLOWED_ATTACHMENT_MIME_TYPES,
  BOT_CAPABILITY_PACKS,
  BOT_DEFAULT_LIMITS,
  BOT_MODEL_INPUT_MODALITIES,
  BOT_REASONING_EFFORTS,
  BotError,
  isBotId,
  isBotNodeId,
  isPlatformBase64url,
  isPublicPlatformOrigin,
  parseBotSocketUrl,
  type BotCapabilityPack,
  type BotDefinitionStatus,
  type BotDescriptor,
  type BotModelInputModality,
  type BotReasoningEffort,
  type BotTransportKind,
} from "@dsh-mobile/protocol";
import {
  DEFAULT_MAX_ACTIVE_SCHEDULES,
  DEFAULT_MIN_SCHEDULE_INTERVAL_SEC,
  type BotLedger,
  type PersonalBotDefinition,
} from "./ledger.ts";
import type { BotActorQuotas } from "./types.ts";

export const DEFAULT_MAX_DAILY_SEARCHES = 50;
export const DEFAULT_MAX_DAILY_BROWSER_PAGES = 100;

export const DEFAULT_BOT_ACTOR_QUOTAS: BotActorQuotas = {
  maxActiveSchedules: DEFAULT_MAX_ACTIVE_SCHEDULES,
  minScheduleIntervalSec: DEFAULT_MIN_SCHEDULE_INTERVAL_SEC,
  maxBrowserMinutesPerTurn: 5,
  maxDailyTurns: 100,
  maxDailyTokens: 200_000,
  maxDailySearches: DEFAULT_MAX_DAILY_SEARCHES,
  maxDailyBrowserPages: DEFAULT_MAX_DAILY_BROWSER_PAGES,
};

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

export const DEFAULT_BOT_BROWSER_CONFIG: BotBrowserConfig = {
  enabled: false,
  maxConcurrentContexts: 2,
  idleTimeoutMs: 5 * 60_000,
  navigationTimeoutMs: 20_000,
  maxDomainRequestsPerMinute: 30,
  maxDailyBrowserPages: DEFAULT_MAX_DAILY_BROWSER_PAGES,
  maxDownloadBytes: 10 * 1024 * 1024,
  maxExtractBytes: 32 * 1024,
  maxScreenshotBytes: 5 * 1024 * 1024,
  maxPagesPerContext: 2,
  allowedPorts: [80, 443],
  allowedDownloadMimeTypes: BOT_ALLOWED_ATTACHMENT_MIME_TYPES,
  allowNoSandbox: false,
};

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

export function botModelSupportsImages(bot: BotDefinitionConfig, model: string): boolean {
  return bot.modelInputModalities?.[model]?.includes("image") === true;
}

export function resolveBotDefaultModel(bot: EffectiveBotDefinition, allowedModels: readonly string[]): string | null {
  if (allowedModels.includes(bot.defaultModel)) return bot.defaultModel;
  return bot.personalOwnerAccountId ? allowedModels[0] ?? null : null;
}

export function getPersonalBotTemplate(config: BotRuntimeConfig): BotDefinitionConfig | undefined {
  if (!config.personalBotTemplateId) return undefined;
  const template = config.bots.find(bot => bot.botId === config.personalBotTemplateId);
  return template && (template.status ?? "enabled") === "enabled" &&
    template.capabilityPacks.includes("core") &&
    template.capabilityPacks.every(pack => pack === "core" || pack === "search")
    ? template
    : undefined;
}

export function resolvePersonalBotDefinition(
  config: BotRuntimeConfig,
  definition: PersonalBotDefinition,
): EffectiveBotDefinition | undefined {
  const template = getPersonalBotTemplate(config);
  if (!template || definition.deleted || definition.templateId !== template.botId ||
      definition.nodeId !== config.nodeId || definition.platformId !== config.platformId ||
      config.bots.some(bot => bot.botId === definition.botId)) return undefined;
  return {
    botId: definition.botId,
    displayName: definition.displayName,
    description: "",
    avatar: definition.avatar,
    status: "enabled",
    definitionRevision: definition.revision,
    systemPrompt: template.systemPrompt,
    defaultModel: template.defaultModel,
    allowedModels: template.allowedModels,
    ...(template.modelReasoningEfforts !== undefined ? { modelReasoningEfforts: template.modelReasoningEfforts } : {}),
    ...(template.modelInputModalities !== undefined ? { modelInputModalities: template.modelInputModalities } : {}),
    capabilityPacks: template.capabilityPacks,
    quotas: template.quotas,
    personalOwnerAccountId: definition.ownerAccountId,
  };
}

export function getEffectiveBotDefinition(
  config: BotRuntimeConfig,
  staticBots: ReadonlyMap<string, BotDefinitionConfig>,
  ledger: BotLedger,
  botId: string,
): EffectiveBotDefinition | undefined {
  const personal = ledger.getPersonalBotDefinition(botId);
  if (personal) return personal.ready ? resolvePersonalBotDefinition(config, personal) : undefined;
  return staticBots.get(botId);
}

export interface ResolvedProviderCredentials {
  readonly providerId: string;
  readonly apiKey?: string;
  readonly baseUrl?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly api?: "chat" | "responses";
}

const DEFAULT_PROVIDER_ENV_KEYS: Readonly<Record<string, string>> = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  google: "GOOGLE_GENERATIVE_AI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  groq: "GROQ_API_KEY",
  xai: "XAI_API_KEY",
  ollama: "OLLAMA_API_KEY",
};

const DEFAULT_PROVIDER_BASE_URLS: Readonly<Record<string, string>> = {
  ollama: "http://127.0.0.1:11434/v1",
};

const DOMAIN_RULE_RE =
  /^(?:\*\.)?\.?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

function isPositiveFiniteInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function validateDomainRuleList(list: unknown, label: string): readonly string[] | undefined {
  if (list === undefined) return undefined;
  if (!Array.isArray(list)) {
    throw new BotError("protocol/args-invalid", `${label} must be an array of domain rules`);
  }
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== "string") {
      throw new BotError("protocol/args-invalid", `${label} contains non-string domain rule`);
    }
    const normalized = item.trim().toLowerCase();
    if (!normalized || normalized.length > 253 || !DOMAIN_RULE_RE.test(normalized)) {
      throw new BotError("protocol/args-invalid", `invalid domain rule in ${label}: "${item}"`);
    }
    out.push(normalized);
  }
  return out;
}

/**
 * Resolves the effective node-level browser configuration.
 * - If `config.browser.enabled` is omitted, defaults to `true` when any bot declares
 *   the `"browser"` capability pack, otherwise `false`.
 * - Sensitive local-only fields (`executablePath`, `allowedDomains`, `blockedDomains`)
 *   stay strictly inside the runtime and are never projected by `projectBotCatalog`.
 */
export function resolveBotBrowserConfig(config: BotRuntimeConfig): BotBrowserConfig {
  const anyBotUsesBrowser = Array.isArray(config.bots)
    ? config.bots.some(b => Array.isArray(b.capabilityPacks) && b.capabilityPacks.includes("browser"))
    : false;
  const raw = config.browser ?? {};
  const enabled = raw.enabled ?? anyBotUsesBrowser;
  return {
    enabled,
    maxConcurrentContexts: raw.maxConcurrentContexts ?? DEFAULT_BOT_BROWSER_CONFIG.maxConcurrentContexts,
    idleTimeoutMs: raw.idleTimeoutMs ?? DEFAULT_BOT_BROWSER_CONFIG.idleTimeoutMs,
    navigationTimeoutMs: raw.navigationTimeoutMs ?? DEFAULT_BOT_BROWSER_CONFIG.navigationTimeoutMs,
    maxDomainRequestsPerMinute:
      raw.maxDomainRequestsPerMinute ?? DEFAULT_BOT_BROWSER_CONFIG.maxDomainRequestsPerMinute,
    maxDailyBrowserPages: raw.maxDailyBrowserPages ?? DEFAULT_BOT_BROWSER_CONFIG.maxDailyBrowserPages,
    maxDownloadBytes: raw.maxDownloadBytes ?? DEFAULT_BOT_BROWSER_CONFIG.maxDownloadBytes,
    maxExtractBytes: raw.maxExtractBytes ?? DEFAULT_BOT_BROWSER_CONFIG.maxExtractBytes,
    maxScreenshotBytes: raw.maxScreenshotBytes ?? DEFAULT_BOT_BROWSER_CONFIG.maxScreenshotBytes,
    maxPagesPerContext: raw.maxPagesPerContext ?? DEFAULT_BOT_BROWSER_CONFIG.maxPagesPerContext,
    ...(raw.allowedDomains !== undefined ? { allowedDomains: [...raw.allowedDomains] } : {}),
    ...(raw.blockedDomains !== undefined ? { blockedDomains: [...raw.blockedDomains] } : {}),
    allowedPorts: raw.allowedPorts ? [...raw.allowedPorts] : DEFAULT_BOT_BROWSER_CONFIG.allowedPorts,
    allowedDownloadMimeTypes: raw.allowedDownloadMimeTypes
      ? [...raw.allowedDownloadMimeTypes]
      : DEFAULT_BOT_BROWSER_CONFIG.allowedDownloadMimeTypes,
    ...(raw.executablePath !== undefined ? { executablePath: raw.executablePath } : {}),
    allowNoSandbox: raw.allowNoSandbox ?? false,
  };
}

export function resolveBotQuotas(
  config: BotRuntimeConfig,
  bot: BotDefinitionConfig,
): BotActorQuotas {
  return {
    maxActiveSchedules:
      bot.quotas?.maxActiveSchedules ??
      config.defaultQuotas?.maxActiveSchedules ??
      DEFAULT_BOT_ACTOR_QUOTAS.maxActiveSchedules,
    minScheduleIntervalSec:
      bot.quotas?.minScheduleIntervalSec ??
      config.defaultQuotas?.minScheduleIntervalSec ??
      DEFAULT_BOT_ACTOR_QUOTAS.minScheduleIntervalSec,
    maxBrowserMinutesPerTurn:
      bot.quotas?.maxBrowserMinutesPerTurn ??
      config.defaultQuotas?.maxBrowserMinutesPerTurn ??
      DEFAULT_BOT_ACTOR_QUOTAS.maxBrowserMinutesPerTurn,
    maxDailyTurns:
      bot.quotas?.maxDailyTurns ??
      config.defaultQuotas?.maxDailyTurns ??
      DEFAULT_BOT_ACTOR_QUOTAS.maxDailyTurns,
    maxDailyTokens:
      bot.quotas?.maxDailyTokens ??
      config.defaultQuotas?.maxDailyTokens ??
      DEFAULT_BOT_ACTOR_QUOTAS.maxDailyTokens,
    maxDailySearches:
      bot.quotas?.maxDailySearches ??
      config.defaultQuotas?.maxDailySearches ??
      DEFAULT_BOT_ACTOR_QUOTAS.maxDailySearches,
    maxDailyBrowserPages:
      bot.quotas?.maxDailyBrowserPages ??
      config.defaultQuotas?.maxDailyBrowserPages ??
      config.browser?.maxDailyBrowserPages ??
      DEFAULT_BOT_ACTOR_QUOTAS.maxDailyBrowserPages,
  };
}

export function validateBotRuntimeConfig(config: BotRuntimeConfig): BotRuntimeConfig {
  if (!config || typeof config !== "object") {
    throw new BotError("protocol/args-invalid", "BotRuntimeConfig must be an object");
  }
  if (!isBotNodeId(config.nodeId)) {
    throw new BotError("protocol/args-invalid", `invalid nodeId: ${String(config.nodeId)}`);
  }
  if (typeof config.platformId !== "string" || config.platformId.trim().length === 0) {
    throw new BotError("protocol/args-invalid", "platformId is required");
  }
  if (!isPublicPlatformOrigin(config.platformOrigin)) {
    throw new BotError("protocol/args-invalid", `invalid platformOrigin: ${String(config.platformOrigin)}`);
  }
  if (typeof config.dataDir !== "string" || config.dataDir.trim().length === 0) {
    throw new BotError("protocol/args-invalid", "dataDir is required");
  }
  if (config.nodeDisplayName !== undefined && (typeof config.nodeDisplayName !== "string" || config.nodeDisplayName.trim().length === 0)) {
    throw new BotError("protocol/args-invalid", "nodeDisplayName must be a non-empty string");
  }
  const transport: BotTransportKind = config.transport ?? "public-wss";
  if (transport !== "public-wss" && transport !== "tailnet-wss") {
    throw new BotError("protocol/args-invalid", `invalid transport: ${String(config.transport)}`);
  }
  if (config.publicEndpoint !== undefined && !parseBotSocketUrl(config.publicEndpoint, transport)) {
    throw new BotError("protocol/args-invalid", `invalid publicEndpoint for ${transport}: ${String(config.publicEndpoint)}`);
  }
  if (
    config.tlsSpkiSha256B64 !== undefined &&
    config.tlsSpkiSha256B64 !== null &&
    !isPlatformBase64url(config.tlsSpkiSha256B64, 32)
  ) {
    throw new BotError("protocol/args-invalid", "tlsSpkiSha256B64 must be a 32-byte base64url digest or null");
  }
  if (!Array.isArray(config.bots) || config.bots.length === 0) {
    throw new BotError("protocol/args-invalid", "at least one bot definition is required");
  }

  const seenBotIds = new Set<string>();
  for (const bot of config.bots) {
    if (!isBotId(bot.botId)) {
      throw new BotError("protocol/args-invalid", `invalid botId: ${String(bot.botId)}`);
    }
    if (seenBotIds.has(bot.botId)) {
      throw new BotError("protocol/args-invalid", `duplicate botId: ${bot.botId}`);
    }
    seenBotIds.add(bot.botId);

    if (typeof bot.displayName !== "string" || bot.displayName.trim().length === 0) {
      throw new BotError("protocol/args-invalid", `bot ${bot.botId} requires displayName`);
    }
    if (typeof bot.description !== "string") {
      throw new BotError("protocol/args-invalid", `bot ${bot.botId} requires description`);
    }
    if (typeof bot.systemPrompt !== "string" || bot.systemPrompt.trim().length === 0) {
      throw new BotError("protocol/args-invalid", `bot ${bot.botId} requires non-empty local systemPrompt`);
    }
    if (!isPositiveFiniteInt(bot.definitionRevision)) {
      throw new BotError("protocol/args-invalid", `bot ${bot.botId} requires positive definitionRevision`);
    }
    if (!Array.isArray(bot.allowedModels) || bot.allowedModels.length === 0) {
      throw new BotError("protocol/args-invalid", `bot ${bot.botId} requires non-empty allowedModels`);
    }
    if (!bot.allowedModels.includes(bot.defaultModel)) {
      throw new BotError(
        "turn/model-not-allowed",
        `bot ${bot.botId} defaultModel "${bot.defaultModel}" must be included in allowedModels`,
      );
    }
    if (bot.modelReasoningEfforts !== undefined) {
      const map = bot.modelReasoningEfforts as unknown;
      if (!map || typeof map !== "object" || Array.isArray(map)) {
        throw new BotError("protocol/args-invalid", `bot ${bot.botId} modelReasoningEfforts must be an object`);
      }
      for (const [model, efforts] of Object.entries(map as Record<string, unknown>)) {
        if (!bot.allowedModels.includes(model)) {
          throw new BotError(
            "turn/model-not-allowed",
            `bot ${bot.botId} modelReasoningEfforts model "${model}" must be included in allowedModels`,
          );
        }
        if (
          !Array.isArray(efforts) || efforts.length === 0 ||
          !efforts.every(effort => (BOT_REASONING_EFFORTS as readonly unknown[]).includes(effort)) ||
          new Set(efforts).size !== efforts.length
        ) {
          throw new BotError(
            "protocol/args-invalid",
            `bot ${bot.botId} modelReasoningEfforts["${model}"] must be a non-empty list of unique valid efforts`,
          );
        }
      }
    }
    if (bot.modelInputModalities !== undefined) {
      const map = bot.modelInputModalities;
      if (!map || typeof map !== "object" || Array.isArray(map)) {
        throw new BotError("protocol/args-invalid", `bot ${bot.botId} modelInputModalities must be an object`);
      }
      for (const [model, modalities] of Object.entries(map)) {
        if (!bot.allowedModels.includes(model)) {
          throw new BotError("turn/model-not-allowed", `bot ${bot.botId} modelInputModalities model "${model}" must be in allowedModels`);
        }
        if (!Array.isArray(modalities) || !modalities.includes("text") ||
            !modalities.every(modality => (BOT_MODEL_INPUT_MODALITIES as readonly unknown[]).includes(modality)) ||
            new Set(modalities).size !== modalities.length) {
          throw new BotError("protocol/args-invalid", `bot ${bot.botId} modelInputModalities["${model}"] must include text and may include image`);
        }
      }
    }
    if (!Array.isArray(bot.capabilityPacks) || !bot.capabilityPacks.includes("core")) {
      throw new BotError("protocol/args-invalid", `bot ${bot.botId} capabilityPacks must include "core"`);
    }
    for (const pack of bot.capabilityPacks) {
      if ((pack as string) === "host-script") {
        throw new BotError("capability/forbidden", "host-script capability pack is permanently forbidden");
      }
      if (!(BOT_CAPABILITY_PACKS as readonly string[]).includes(pack)) {
        throw new BotError("capability/unavailable", `unknown capability pack: ${String(pack)}`);
      }
    }

    const quotas = resolveBotQuotas(config, bot);
    if (
      !isPositiveFiniteInt(quotas.maxActiveSchedules) ||
      !isPositiveFiniteInt(quotas.minScheduleIntervalSec) ||
      !isPositiveFiniteInt(quotas.maxBrowserMinutesPerTurn) ||
      !isPositiveFiniteInt(quotas.maxDailyTurns) ||
      !isPositiveFiniteInt(quotas.maxDailyTokens) ||
      !isPositiveFiniteInt(quotas.maxDailySearches ?? DEFAULT_MAX_DAILY_SEARCHES) ||
      !isPositiveFiniteInt(quotas.maxDailyBrowserPages ?? DEFAULT_MAX_DAILY_BROWSER_PAGES)
    ) {
      throw new BotError("protocol/args-invalid", `bot ${bot.botId} has invalid positive quotas`);
    }
  }

  if (config.personalBotTemplateId !== undefined &&
      (!isBotId(config.personalBotTemplateId) || !getPersonalBotTemplate(config))) {
    throw new BotError("protocol/args-invalid", "personalBotTemplateId must reference an enabled core/search Bot");
  }

  if (config.browser !== undefined) {
    if (!config.browser || typeof config.browser !== "object") {
      throw new BotError("protocol/args-invalid", "browser config must be an object");
    }
    const browserCfg = resolveBotBrowserConfig(config);
    if (typeof browserCfg.enabled !== "boolean") {
      throw new BotError("protocol/args-invalid", "browser.enabled must be a boolean");
    }
    if (
      !isPositiveFiniteInt(browserCfg.maxConcurrentContexts) ||
      browserCfg.maxConcurrentContexts < 1 ||
      browserCfg.maxConcurrentContexts > 4
    ) {
      throw new BotError("protocol/args-invalid", "browser.maxConcurrentContexts must be an integer between 1 and 4");
    }
    if (
      !isPositiveFiniteInt(browserCfg.idleTimeoutMs) ||
      !isPositiveFiniteInt(browserCfg.navigationTimeoutMs) ||
      !isPositiveFiniteInt(browserCfg.maxDomainRequestsPerMinute) ||
      !isPositiveFiniteInt(browserCfg.maxDailyBrowserPages) ||
      !isPositiveFiniteInt(browserCfg.maxDownloadBytes) ||
      browserCfg.maxDownloadBytes > BOT_DEFAULT_LIMITS.maxAttachmentBytes ||
      !isPositiveFiniteInt(browserCfg.maxExtractBytes) ||
      !isPositiveFiniteInt(browserCfg.maxScreenshotBytes) ||
      !isPositiveFiniteInt(browserCfg.maxPagesPerContext) ||
      browserCfg.maxPagesPerContext > 2
    ) {
      throw new BotError("protocol/args-invalid", "browser config contains invalid numeric limits");
    }
    validateDomainRuleList(config.browser.allowedDomains, "browser.allowedDomains");
    validateDomainRuleList(config.browser.blockedDomains, "browser.blockedDomains");
    if (config.browser.allowedPorts !== undefined) {
      if (
        !Array.isArray(config.browser.allowedPorts) ||
        config.browser.allowedPorts.length === 0 ||
        !config.browser.allowedPorts.every(p => isPositiveFiniteInt(p) && p <= 65535)
      ) {
        throw new BotError("protocol/args-invalid", "browser.allowedPorts must be non-empty valid TCP port numbers");
      }
    }
    if (
      config.browser.executablePath !== undefined &&
      (typeof config.browser.executablePath !== "string" || config.browser.executablePath.trim().length === 0)
    ) {
      throw new BotError("protocol/args-invalid", "browser.executablePath must be a non-empty string");
    }
    if (config.browser.allowNoSandbox !== undefined && typeof config.browser.allowNoSandbox !== "boolean") {
      throw new BotError("protocol/args-invalid", "browser.allowNoSandbox must be a boolean");
    }
  }

  return config;
}

export function loadBotRuntimeConfig(filePath: string): BotRuntimeConfig {
  const raw = readFileSync(filePath, "utf8");
  const parsed = JSON.parse(raw) as BotRuntimeConfig;
  return validateBotRuntimeConfig(parsed);
}

/**
 * Resolves model provider credentials locally from node config or environment.
 * Secrets never leave the local runtime process.
 */
export function resolveProviderCredentials(
  config: BotRuntimeConfig,
  providerId: string,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedProviderCredentials {
  const entry = config.providers?.[providerId];
  const envName = entry?.apiKeyEnv ?? DEFAULT_PROVIDER_ENV_KEYS[providerId];
  const envVal = envName ? env[envName] : undefined;
  const apiKey = entry?.apiKey ?? (envVal && envVal.trim().length > 0 ? envVal.trim() : undefined);
  const baseUrl = entry?.baseUrl ?? DEFAULT_PROVIDER_BASE_URLS[providerId];
  return {
    providerId,
    ...(apiKey !== undefined ? { apiKey } : {}),
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(entry?.headers !== undefined ? { headers: { ...entry.headers } } : {}),
    ...(entry?.api !== undefined ? { api: entry.api } : {}),
  };
}

/**
 * Projects sanitized Bot descriptors safe to report to Gateway or return to clients.
 * Strips local-only fields (`systemPrompt`, provider secrets, `dataDir`, internal paths).
 */
export function projectBotDescriptor(bot: BotDefinitionConfig): BotDescriptor {
  return {
    botId: bot.botId,
    displayName: bot.displayName,
    description: bot.description,
    avatar: bot.avatar ?? null,
    status: bot.status ?? "enabled",
    definitionRevision: bot.definitionRevision,
    allowedModels: [...bot.allowedModels],
    capabilityPacks: [...bot.capabilityPacks],
  };
}

export function projectBotCatalog(config: BotRuntimeConfig): BotDescriptor[] {
  return config.bots.map(projectBotDescriptor);
}
