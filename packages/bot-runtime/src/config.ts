import { readFileSync } from "node:fs";
import {
  BOT_CAPABILITY_PACKS,
  BotError,
  isBotId,
  isBotNodeId,
  isPublicPlatformOrigin,
  type BotCapabilityPack,
  type BotDefinitionStatus,
  type BotDescriptor,
} from "@dsh-mobile/protocol";
import { DEFAULT_MAX_ACTIVE_SCHEDULES, DEFAULT_MIN_SCHEDULE_INTERVAL_SEC } from "./ledger.ts";
import type { BotActorQuotas } from "./types.ts";

export const DEFAULT_MAX_DAILY_SEARCHES = 50;

export const DEFAULT_BOT_ACTOR_QUOTAS: BotActorQuotas = {
  maxActiveSchedules: DEFAULT_MAX_ACTIVE_SCHEDULES,
  minScheduleIntervalSec: DEFAULT_MIN_SCHEDULE_INTERVAL_SEC,
  maxBrowserMinutesPerTurn: 5,
  maxDailyTurns: 100,
  maxDailyTokens: 200_000,
  maxDailySearches: DEFAULT_MAX_DAILY_SEARCHES,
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

function isPositiveFiniteInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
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
      !isPositiveFiniteInt(quotas.maxDailySearches ?? DEFAULT_MAX_DAILY_SEARCHES)
    ) {
      throw new BotError("protocol/args-invalid", `bot ${bot.botId} has invalid positive quotas`);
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
export function projectBotCatalog(config: BotRuntimeConfig): BotDescriptor[] {
  return config.bots.map(bot => ({
    botId: bot.botId,
    displayName: bot.displayName,
    description: bot.description,
    avatar: bot.avatar ?? null,
    status: bot.status ?? "enabled",
    definitionRevision: bot.definitionRevision,
    allowedModels: [...bot.allowedModels],
    capabilityPacks: [...bot.capabilityPacks],
  }));
}
