import { type BotModelMetadata, type BotReasoningEffort } from "@dsh-mobile/protocol";
import { type BotModelConfigEntry, type BotModelProviderConfig, type BotRuntimeConfig } from "./config.ts";
export interface BotModelCatalogOptions {
    readonly config: BotRuntimeConfig;
    readonly env?: NodeJS.ProcessEnv;
    readonly fetch?: typeof fetch;
    readonly onChanged?: (models: readonly BotModelMetadata[]) => void;
    readonly onError?: (providerId: string, error: unknown) => void;
}
/**
 * Maintains this node's live model pool by merging manually configured `config.models`
 * with models dynamically discovered from OpenAI-compatible providers (such as Magpie's
 * `/v1/models`). Provider secrets stay strictly local and are never exposed in metadata.
 */
export declare class BotModelCatalogManager {
    #private;
    constructor(options: BotModelCatalogOptions);
    listModels(): readonly BotModelMetadata[];
    /** Include hidden entries and cached discovery results when checking reviewer independence. */
    chatModelIds(): readonly string[];
    getModel(modelId: string): BotModelMetadata | undefined;
    hasModel(modelId: string): boolean;
    supportsImages(modelId: string): boolean;
    /** Undefined preserves the existing tool path for a configured chat or responses adapter. */
    supportsTools(modelId: string): boolean | undefined;
    getReasoningEfforts(modelId: string): readonly BotReasoningEffort[] | undefined;
    getDigest(): string;
    /** Replace the complete local models list. On validation failure the current catalog stays active. */
    replaceStaticModels(models: readonly BotModelConfigEntry[] | undefined): boolean;
    private discoveryProviders;
    private providerExposed;
    private rebuild;
    discoverProvider(key: string, provider: BotModelProviderConfig, signal?: AbortSignal): Promise<boolean>;
    private fetchDiscoveredModels;
    private handleDiscoveryFailure;
    refreshNow(signal?: AbortSignal): Promise<readonly BotModelMetadata[]>;
    start(): Promise<void>;
    stop(): void;
}
interface BotModelConfigPollingOptions {
    readonly nodeId: string;
    readonly platformId: string;
    readonly intervalMs?: number;
    readonly onError?: (stage: "read" | "validate") => void;
}
/** Polls the configured file by path so updates work across bind mounts and atomic renames. */
export declare function startBotModelConfigPolling(filePath: string, catalog: BotModelCatalogManager, options: BotModelConfigPollingOptions): () => void;
export {};
