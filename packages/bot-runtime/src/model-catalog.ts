import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  BOT_MAX_MODELS_PER_NODE,
  BOT_MODEL_INPUT_MODALITIES,
  BOT_REASONING_EFFORTS,
  botCanonicalJson,
  parseBotModelMetadata,
  type BotModelMetadata,
  type BotReasoningEffort,
} from "@dsh-mobile/protocol";
import {
  normalizeStaticModelEntries,
  resolveProviderCredentials,
  type BotModelConfigEntry,
  type BotModelProviderConfig,
  type BotRuntimeConfig,
} from "./config.ts";

const DEFAULT_DISCOVERY_INTERVAL_MS = 5 * 60_000;
const DISCOVERY_FAILURES_BEFORE_EXPIRY = 2;
const DISCOVERY_TIMEOUT_MS = 10_000;
const MAX_DISCOVERY_BODY_BYTES = 2 * 1024 * 1024;

export interface BotModelCatalogOptions {
  readonly config: BotRuntimeConfig;
  readonly env?: NodeJS.ProcessEnv;
  readonly fetch?: typeof fetch;
  readonly onChanged?: (models: readonly BotModelMetadata[]) => void;
  readonly onError?: (providerId: string, error: unknown) => void;
}

function matchesPattern(value: string, pattern: string): boolean {
  const trimmed = pattern.trim();
  if (!trimmed) return false;
  if (trimmed === "*") return true;
  const escaped = trimmed.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
  return new RegExp(`^${escaped}$`, "i").test(value);
}

function filterModelId(
  rawId: string,
  fullId: string,
  include?: readonly string[],
  exclude?: readonly string[],
): boolean {
  if (include && include.length > 0) {
    const matched = include.some(rule => matchesPattern(rawId, rule) || matchesPattern(fullId, rule));
    if (!matched) return false;
  }
  if (exclude && exclude.length > 0) {
    const blocked = exclude.some(rule => matchesPattern(rawId, rule) || matchesPattern(fullId, rule));
    if (blocked) return false;
  }
  return true;
}

type DiscoveredModelEntry = Pick<BotModelMetadata, "id" | "displayName" | "reasoningEfforts"> &
  Partial<Pick<BotModelMetadata, "inputModalities">>;

function discoverCapabilities(entry: Record<string, unknown>): Partial<DiscoveredModelEntry> {
  const input = (entry.modalities as { input?: unknown } | undefined)?.input;
  const inputModalities = BOT_MODEL_INPUT_MODALITIES.filter(modality =>
    modality === "text" || (Array.isArray(input) && input.includes(modality)));
  const reasoningEfforts = new Set<BotReasoningEffort>();
  if (entry.reasoning !== false) {
    if (Array.isArray(entry.reasoning_levels)) {
      for (const value of entry.reasoning_levels) {
        const effort = BOT_REASONING_EFFORTS.find(candidate => candidate === value);
        if (effort !== undefined) reasoningEfforts.add(effort);
      }
    }
    if (reasoningEfforts.size === 0 && Array.isArray(entry.supported_reasoning_levels)) {
      for (const value of entry.supported_reasoning_levels) {
        const level: unknown = value?.effort;
        const effort = BOT_REASONING_EFFORTS.find(candidate => candidate === level);
        if (effort !== undefined) reasoningEfforts.add(effort);
      }
    }
  }
  return { inputModalities, ...(reasoningEfforts.size ? { reasoningEfforts: [...reasoningEfforts] } : {}) };
}

function extractRawModelEntries(payload: unknown, includeCapabilities: boolean): DiscoveredModelEntry[] {
  let list: unknown[] | null = null;
  if (Array.isArray(payload)) {
    list = payload;
  } else if (payload && typeof payload === "object") {
    const rec = payload as Record<string, unknown>;
    if (Array.isArray(rec.data)) list = rec.data;
    else if (Array.isArray(rec.models)) list = rec.models;
  }
  if (!list) return [];

  const out: DiscoveredModelEntry[] = [];
  for (const item of list) {
    if (typeof item === "string" && item.trim().length > 0) {
      out.push({ id: item.trim() });
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const rawId = typeof rec.id === "string" ? rec.id.trim() : "";
    if (!rawId) continue;
    const rawName =
      typeof rec.display_name === "string" && rec.display_name.trim()
        ? rec.display_name.trim()
        : typeof rec.displayName === "string" && rec.displayName.trim()
          ? rec.displayName.trim()
          : typeof rec.name === "string" && rec.name.trim() && rec.name.trim() !== rawId
            ? rec.name.trim()
            : undefined;
    out.push({
      ...(includeCapabilities ? discoverCapabilities(rec) : {}),
      id: rawId,
      ...(rawName ? { displayName: rawName } : {}),
    });
  }
  return out;
}

function modelsEndpointForProvider(
  provider: BotModelProviderConfig,
  baseUrl: string | undefined,
): string | null {
  if (provider.modelsUrl) return provider.modelsUrl;
  if (!baseUrl) return null;
  const trimmed = baseUrl.replace(/\/+$/, "");
  return trimmed.endsWith("/models") ? trimmed : `${trimmed}/models`;
}

interface StaticModelEntry {
  readonly model: BotModelMetadata;
  readonly supportsTools?: boolean;
  readonly overridesInputModalities: boolean;
  readonly overridesProviderId: boolean;
}

function staticModelsById(models: readonly BotModelConfigEntry[] | undefined): Map<string, StaticModelEntry> {
  return new Map(normalizeStaticModelEntries(models).map((model, index) => [model.id, {
    model,
    supportsTools: models?.[index]?.supportsTools,
    overridesInputModalities: models?.[index]?.inputModalities !== undefined,
    overridesProviderId: models?.[index]?.providerId !== undefined,
  }]));
}

/**
 * Maintains this node's live model pool by merging manually configured `config.models`
 * with models dynamically discovered from OpenAI-compatible providers (such as Magpie's
 * `/v1/models`). Provider secrets stay strictly local and are never exposed in metadata.
 */
export class BotModelCatalogManager {
  readonly #config: BotRuntimeConfig;
  readonly #env: NodeJS.ProcessEnv;
  readonly #fetch: typeof fetch;
  readonly #onChanged?: (models: readonly BotModelMetadata[]) => void;
  readonly #onError?: (providerId: string, error: unknown) => void;
  #staticById: ReadonlyMap<string, StaticModelEntry>;
  readonly #discoveredByProvider = new Map<string, readonly BotModelMetadata[]>();
  readonly #discoveryFailuresByProvider = new Map<string, number>();
  readonly #discoveringByProvider = new Map<string, Promise<boolean>>();
  #discoveryAbort = new AbortController();
  #merged: readonly BotModelMetadata[] = [];
  #byId = new Map<string, BotModelMetadata>();
  #digest = "";
  #timers: NodeJS.Timeout[] = [];

  constructor(options: BotModelCatalogOptions) {
    this.#config = options.config;
    this.#env = options.env ?? process.env;
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#onChanged = options.onChanged;
    this.#onError = options.onError;
    this.#staticById = staticModelsById(options.config.models);
    this.rebuild(false);
  }

  listModels(): readonly BotModelMetadata[] {
    return this.#merged;
  }

  /** Include hidden entries and cached discovery results when checking reviewer independence. */
  chatModelIds(): readonly string[] {
    return [...this.#staticById.keys(), ...[...this.#discoveredByProvider.values()].flatMap(models => models.map(m => m.id))];
  }

  getModel(modelId: string): BotModelMetadata | undefined {
    return this.#byId.get(modelId);
  }

  hasModel(modelId: string): boolean {
    return this.#byId.has(modelId);
  }

  supportsImages(modelId: string): boolean {
    return this.#byId.get(modelId)?.inputModalities.includes("image") === true;
  }

  /** Undefined preserves the existing tool path for a configured chat or responses adapter. */
  supportsTools(modelId: string): boolean | undefined {
    return this.#staticById.get(modelId)?.supportsTools;
  }

  getReasoningEfforts(modelId: string): readonly BotReasoningEffort[] | undefined {
    return this.#byId.get(modelId)?.reasoningEfforts;
  }

  getDigest(): string {
    return this.#digest;
  }

  /** Replace the complete local models list. On validation failure the current catalog stays active. */
  replaceStaticModels(models: readonly BotModelConfigEntry[] | undefined): boolean {
    this.#staticById = staticModelsById(models);
    return this.rebuild(true);
  }

  private discoveryProviders(): Array<[string, BotModelProviderConfig]> {
    if (!this.#config.providers) return [];
    return Object.entries(this.#config.providers).filter(([, p]) => p.discoverModels === true && p.exposeToGateway !== false);
  }

  private providerExposed(providerId: string): boolean {
    return !Object.values(this.#config.providers ?? {}).some(
      provider => provider.providerId === providerId && provider.exposeToGateway === false,
    );
  }

  private rebuild(notify: boolean): boolean {
    const mergedMap = new Map<string, BotModelMetadata>();

    // 1. Add discovered models first, enriched with any static overrides (modalities, efforts, displayName).
    for (const models of this.#discoveredByProvider.values()) {
      for (const discovered of models) {
        if (mergedMap.size >= BOT_MAX_MODELS_PER_NODE) break;
        const override = this.#staticById.get(discovered.id);
        if (!override) {
          mergedMap.set(discovered.id, discovered);
          continue;
        }
        // Each overridden field and each discovered field has already passed protocol validation.
        mergedMap.set(discovered.id, {
          ...discovered,
          ...(override.model.displayName !== undefined ? { displayName: override.model.displayName } : {}),
          ...(override.overridesProviderId ? { providerId: override.model.providerId } : {}),
          ...(override.overridesInputModalities ? { inputModalities: override.model.inputModalities } : {}),
          ...(override.model.reasoningEfforts !== undefined ? { reasoningEfforts: override.model.reasoningEfforts } : {}),
        });
      }
    }

    // 2. Add any statically configured models not returned by discovery.
    for (const { model: staticEntry } of this.#staticById.values()) {
      if (staticEntry.providerId !== undefined && !this.providerExposed(staticEntry.providerId)) continue;
      if (mergedMap.has(staticEntry.id)) continue;
      if (mergedMap.size >= BOT_MAX_MODELS_PER_NODE) break;
      mergedMap.set(staticEntry.id, staticEntry);
    }

    const next = [...mergedMap.values()].sort((a, b) => a.id.localeCompare(b.id));
    const nextDigest = createHash("sha256").update(botCanonicalJson(next)).digest("hex");
    const changed = nextDigest !== this.#digest;
    this.#merged = next;
    this.#byId = mergedMap;
    this.#digest = nextDigest;
    if (changed && notify) {
      this.#onChanged?.(this.#merged);
    }
    return changed;
  }

  discoverProvider(key: string, provider: BotModelProviderConfig, signal?: AbortSignal): Promise<boolean> {
    const pending = this.#discoveringByProvider.get(key);
    if (pending) return pending;
    const refresh = this.fetchDiscoveredModels(key, provider, signal).finally(() => {
      if (this.#discoveringByProvider.get(key) === refresh) this.#discoveringByProvider.delete(key);
    });
    this.#discoveringByProvider.set(key, refresh);
    return refresh;
  }

  private async fetchDiscoveredModels(
    key: string,
    provider: BotModelProviderConfig,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const providerId = provider.providerId || key;
    const creds = resolveProviderCredentials(this.#config, key, this.#env);
    const endpoint = modelsEndpointForProvider(provider, creds.baseUrl);
    if (!endpoint) return false;

    const headers: Record<string, string> = {
      Accept: "application/json",
      ...(creds.headers ?? {}),
    };
    if (creds.apiKey && !Object.keys(headers).some(k => k.toLowerCase() === "authorization")) {
      headers.Authorization = `Bearer ${creds.apiKey}`;
    }

    const timeout = AbortSignal.timeout(DISCOVERY_TIMEOUT_MS);
    const lifecycle = this.#discoveryAbort.signal;
    const combinedSignal = AbortSignal.any(signal ? [lifecycle, signal, timeout] : [lifecycle, timeout]);
    combinedSignal.throwIfAborted();
    const response = await this.#fetch(endpoint, {
      method: "GET",
      headers,
      redirect: "error",
      signal: combinedSignal,
    });
    if (!response.ok) {
      throw new Error(`model discovery HTTP ${response.status} from ${providerId}`);
    }
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > MAX_DISCOVERY_BODY_BYTES) {
      throw new Error(`model discovery response too large from ${providerId}`);
    }
    const parsedJson = JSON.parse(text) as unknown;
    const rawEntries = extractRawModelEntries(parsedJson, provider.discoverModelCapabilities === true);
    const discovered: BotModelMetadata[] = [];
    const seen = new Set<string>();
    const prefix = `${providerId}/`;

    for (const entry of rawEntries) {
      const fullId = entry.id.startsWith(prefix) ? entry.id : `${prefix}${entry.id}`;
      if (seen.has(fullId)) continue;
      if (!filterModelId(entry.id, fullId, provider.includeModels, provider.excludeModels)) continue;
      const valid = parseBotModelMetadata({
        id: fullId,
        ...(entry.displayName && entry.displayName.length <= 80 ? { displayName: entry.displayName } : {}),
        providerId,
        inputModalities: entry.inputModalities ?? ["text"],
        ...(entry.reasoningEfforts === undefined ? {} : { reasoningEfforts: entry.reasoningEfforts }),
        source: "discovered",
      });
      if (!valid) continue;
      seen.add(valid.id);
      discovered.push(valid);
      if (discovered.length >= BOT_MAX_MODELS_PER_NODE) break;
    }

    combinedSignal.throwIfAborted();
    this.#discoveredByProvider.set(key, discovered);
    this.#discoveryFailuresByProvider.delete(key);
    return this.rebuild(true);
  }

  private handleDiscoveryFailure(key: string, providerId: string, error: unknown): void {
    this.#onError?.(providerId, error);
    const failures = (this.#discoveryFailuresByProvider.get(key) ?? 0) + 1;
    this.#discoveryFailuresByProvider.set(key, failures);
    if (failures < DISCOVERY_FAILURES_BEFORE_EXPIRY) return;
    this.#discoveryFailuresByProvider.delete(key);
    if (this.#discoveredByProvider.delete(key)) this.rebuild(true);
  }

  async refreshNow(signal?: AbortSignal): Promise<readonly BotModelMetadata[]> {
    const providers = this.discoveryProviders();
    await Promise.all(
      providers.map(async ([key, provider]) => {
        try {
          await this.discoverProvider(key, provider, signal);
        } catch (error) {
          if (!signal?.aborted) this.handleDiscoveryFailure(key, provider.providerId || key, error);
        }
      }),
    );
    return this.#merged;
  }

  async start(): Promise<void> {
    if (this.#discoveryAbort.signal.aborted) this.#discoveryAbort = new AbortController();
    const lifecycle = this.#discoveryAbort.signal;
    const providers = this.discoveryProviders();
    if (providers.length === 0) return;

    await this.refreshNow(lifecycle);
    if (lifecycle.aborted) return;

    for (const [key, provider] of providers) {
      const intervalMs = provider.discoveryIntervalMs ?? DEFAULT_DISCOVERY_INTERVAL_MS;
      const timer = setInterval(() => {
        if (this.#discoveringByProvider.has(key)) return;
        void this.discoverProvider(key, provider).catch(error => {
          if (!lifecycle.aborted) this.handleDiscoveryFailure(key, provider.providerId || key, error);
        });
      }, intervalMs);
      timer.unref?.();
      this.#timers.push(timer);
    }
  }

  stop(): void {
    this.#discoveryAbort.abort();
    this.#discoveringByProvider.clear();
    this.#discoveryFailuresByProvider.clear();
    for (const timer of this.#timers) clearInterval(timer);
    this.#timers = [];
  }
}

interface BotModelConfigPollingOptions {
  readonly nodeId: string;
  readonly platformId: string;
  readonly intervalMs?: number;
  readonly onError?: (stage: "read" | "validate") => void;
}

/** Polls the configured file by path so updates work across bind mounts and atomic renames. */
export function startBotModelConfigPolling(
  filePath: string,
  catalog: BotModelCatalogManager,
  options: BotModelConfigPollingOptions,
): () => void {
  let active = true;
  let polling = false;
  let readFailed = false;
  let lastReadDigest: string | undefined;
  const poll = async () => {
    if (!active || polling) return;
    polling = true;
    try {
      const source = await readFile(filePath, "utf8").catch(() => undefined);
      if (!active) return;
      if (source === undefined) {
        if (!readFailed) options.onError?.("read");
        readFailed = true;
        return;
      }
      readFailed = false;
      const digest = createHash("sha256").update(source).digest("hex");
      if (digest === lastReadDigest) return;
      lastReadDigest = digest;
      try {
        const config = JSON.parse(source) as Pick<BotRuntimeConfig, "nodeId" | "platformId" | "models"> | null;
        if (config?.nodeId !== options.nodeId || config.platformId !== options.platformId) {
          throw new TypeError("Bot config does not match the running node");
        }
        catalog.replaceStaticModels(config.models);
      } catch {
        // The file can contain provider secrets, which JSON parse errors may include.
        options.onError?.("validate");
      }
    } finally {
      polling = false;
    }
  };
  const timer = setInterval(() => void poll(), options.intervalMs ?? 5_000);
  timer.unref();
  void poll();
  return () => {
    active = false;
    clearInterval(timer);
  };
}
