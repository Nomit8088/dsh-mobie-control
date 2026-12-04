import { createHash } from "node:crypto";
import { BOT_MAX_MODELS_PER_NODE, botCanonicalJson, parseBotModelMetadata, } from "@dsh-mobile/protocol";
import { normalizeStaticModelEntries, resolveProviderCredentials, } from "./config.js";
const DEFAULT_DISCOVERY_INTERVAL_MS = 5 * 60_000;
const DISCOVERY_TIMEOUT_MS = 10_000;
const MAX_DISCOVERY_BODY_BYTES = 2 * 1024 * 1024;
function matchesPattern(value, pattern) {
    const trimmed = pattern.trim();
    if (!trimmed)
        return false;
    if (trimmed === "*")
        return true;
    const escaped = trimmed.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*");
    return new RegExp(`^${escaped}$`, "i").test(value);
}
function filterModelId(rawId, fullId, include, exclude) {
    if (include && include.length > 0) {
        const matched = include.some(rule => matchesPattern(rawId, rule) || matchesPattern(fullId, rule));
        if (!matched)
            return false;
    }
    if (exclude && exclude.length > 0) {
        const blocked = exclude.some(rule => matchesPattern(rawId, rule) || matchesPattern(fullId, rule));
        if (blocked)
            return false;
    }
    return true;
}
function extractRawModelEntries(payload) {
    let list = null;
    if (Array.isArray(payload)) {
        list = payload;
    }
    else if (payload && typeof payload === "object") {
        const rec = payload;
        if (Array.isArray(rec.data))
            list = rec.data;
        else if (Array.isArray(rec.models))
            list = rec.models;
    }
    if (!list)
        return [];
    const out = [];
    for (const item of list) {
        if (typeof item === "string" && item.trim().length > 0) {
            out.push({ id: item.trim() });
            continue;
        }
        if (!item || typeof item !== "object")
            continue;
        const rec = item;
        const rawId = typeof rec.id === "string" ? rec.id.trim() : "";
        if (!rawId)
            continue;
        const rawName = typeof rec.display_name === "string" && rec.display_name.trim()
            ? rec.display_name.trim()
            : typeof rec.displayName === "string" && rec.displayName.trim()
                ? rec.displayName.trim()
                : typeof rec.name === "string" && rec.name.trim() && rec.name.trim() !== rawId
                    ? rec.name.trim()
                    : undefined;
        out.push({ id: rawId, ...(rawName ? { displayName: rawName } : {}) });
    }
    return out;
}
function modelsEndpointForProvider(provider, baseUrl) {
    if (provider.modelsUrl)
        return provider.modelsUrl;
    if (!baseUrl)
        return null;
    const trimmed = baseUrl.replace(/\/+$/, "");
    return trimmed.endsWith("/models") ? trimmed : `${trimmed}/models`;
}
/**
 * Maintains this node's live model pool by merging manually configured `config.models`
 * with models dynamically discovered from OpenAI-compatible providers (such as Magpie's
 * `/v1/models`). Provider secrets stay strictly local and are never exposed in metadata.
 */
export class BotModelCatalogManager {
    #config;
    #env;
    #fetch;
    #onChanged;
    #onError;
    #staticEntries;
    #staticById;
    #discoveredByProvider = new Map();
    #merged = [];
    #byId = new Map();
    #digest = "";
    #timers = [];
    #stopped = false;
    constructor(options) {
        this.#config = options.config;
        this.#env = options.env ?? process.env;
        this.#fetch = options.fetch ?? globalThis.fetch;
        this.#onChanged = options.onChanged;
        this.#onError = options.onError;
        this.#staticEntries = normalizeStaticModelEntries(options.config.models);
        this.#staticById = new Map(this.#staticEntries.map(m => [m.id, m]));
        this.rebuild(false);
    }
    listModels() {
        return this.#merged;
    }
    getModel(modelId) {
        return this.#byId.get(modelId);
    }
    hasModel(modelId) {
        return this.#byId.has(modelId);
    }
    supportsImages(modelId) {
        return this.#byId.get(modelId)?.inputModalities.includes("image") === true;
    }
    getReasoningEfforts(modelId) {
        return this.#byId.get(modelId)?.reasoningEfforts;
    }
    getDigest() {
        return this.#digest;
    }
    discoveryProviders() {
        if (!this.#config.providers)
            return [];
        return Object.entries(this.#config.providers).filter(([, p]) => p.discoverModels === true);
    }
    rebuild(notify) {
        const mergedMap = new Map();
        // 1. Add discovered models first, enriched with any static overrides (modalities, efforts, displayName).
        for (const models of this.#discoveredByProvider.values()) {
            for (const discovered of models) {
                if (mergedMap.size >= BOT_MAX_MODELS_PER_NODE)
                    break;
                const override = this.#staticById.get(discovered.id);
                if (override) {
                    const combined = {
                        id: discovered.id,
                        ...(override.displayName ?? discovered.displayName
                            ? { displayName: override.displayName ?? discovered.displayName }
                            : {}),
                        ...(override.providerId ?? discovered.providerId
                            ? { providerId: override.providerId ?? discovered.providerId }
                            : {}),
                        inputModalities: override.inputModalities,
                        ...(override.reasoningEfforts ? { reasoningEfforts: override.reasoningEfforts } : {}),
                        source: "discovered",
                    };
                    const parsed = parseBotModelMetadata(combined);
                    if (parsed)
                        mergedMap.set(parsed.id, parsed);
                }
                else {
                    mergedMap.set(discovered.id, discovered);
                }
            }
        }
        // 2. Add any statically configured models not returned by discovery.
        for (const staticEntry of this.#staticEntries) {
            if (mergedMap.has(staticEntry.id))
                continue;
            if (mergedMap.size >= BOT_MAX_MODELS_PER_NODE)
                break;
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
    async discoverProvider(key, provider, signal) {
        const providerId = provider.providerId || key;
        const creds = resolveProviderCredentials(this.#config, key, this.#env);
        const endpoint = modelsEndpointForProvider(provider, creds.baseUrl);
        if (!endpoint)
            return false;
        const headers = {
            Accept: "application/json",
            ...(creds.headers ?? {}),
        };
        if (creds.apiKey && !Object.keys(headers).some(k => k.toLowerCase() === "authorization")) {
            headers.Authorization = `Bearer ${creds.apiKey}`;
        }
        const timeout = AbortSignal.timeout(DISCOVERY_TIMEOUT_MS);
        const combinedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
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
        const parsedJson = JSON.parse(text);
        const rawEntries = extractRawModelEntries(parsedJson);
        const discovered = [];
        const seen = new Set();
        const prefix = `${providerId}/`;
        for (const entry of rawEntries) {
            const fullId = entry.id.startsWith(prefix) ? entry.id : `${prefix}${entry.id}`;
            if (seen.has(fullId))
                continue;
            if (!filterModelId(entry.id, fullId, provider.includeModels, provider.excludeModels))
                continue;
            const modalities = ["text"];
            const valid = parseBotModelMetadata({
                id: fullId,
                ...(entry.displayName && entry.displayName.length <= 80 ? { displayName: entry.displayName } : {}),
                providerId,
                inputModalities: modalities,
                source: "discovered",
            });
            if (!valid)
                continue;
            seen.add(valid.id);
            discovered.push(valid);
            if (discovered.length >= BOT_MAX_MODELS_PER_NODE)
                break;
        }
        this.#discoveredByProvider.set(key, discovered);
        return this.rebuild(true);
    }
    async refreshNow(signal) {
        const providers = this.discoveryProviders();
        await Promise.all(providers.map(async ([key, provider]) => {
            try {
                await this.discoverProvider(key, provider, signal);
            }
            catch (error) {
                this.#onError?.(provider.providerId || key, error);
            }
        }));
        return this.#merged;
    }
    async start() {
        this.#stopped = false;
        const providers = this.discoveryProviders();
        if (providers.length === 0)
            return;
        await this.refreshNow();
        if (this.#stopped)
            return;
        for (const [key, provider] of providers) {
            const intervalMs = provider.discoveryIntervalMs ?? DEFAULT_DISCOVERY_INTERVAL_MS;
            const timer = setInterval(() => {
                if (this.#stopped)
                    return;
                void this.discoverProvider(key, provider).catch(error => {
                    this.#onError?.(provider.providerId || key, error);
                });
            }, intervalMs);
            timer.unref?.();
            this.#timers.push(timer);
        }
    }
    stop() {
        this.#stopped = true;
        for (const timer of this.#timers)
            clearInterval(timer);
        this.#timers = [];
    }
}
