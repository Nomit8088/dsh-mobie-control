import { type BotAutoReviewSettings, type BotReviewReason, type BotTurnUsage, type MacBrowserAction, type MacBrowserEvidence } from "@dsh-mobile/protocol";
import type { BotModelCatalogManager } from "../model-catalog.ts";
export { reviewCandidate } from "./eligibility.ts";
export interface BrowserReviewOptions {
    readonly preference?: BotAutoReviewSettings;
    readonly shadow: boolean;
    readonly forceManual: boolean;
    readonly action: MacBrowserAction;
    readonly evidence?: MacBrowserEvidence;
    readonly userIntent: string;
    readonly effectiveModel: string;
    readonly allowedModels: readonly string[];
    readonly modelCatalog: Pick<BotModelCatalogManager, "hasModel">;
    readonly assertAccess: (modelId: string) => void;
    readonly resolveModel: (modelId: string) => unknown;
    readonly normalizeUsage: (usage: unknown) => BotTurnUsage | undefined;
    readonly signal: AbortSignal;
}
export interface BrowserReviewResult {
    readonly decision: "manual" | "allow";
    readonly suggestion: "manual" | "allow";
    readonly reason: BotReviewReason;
    readonly elapsedMs: number;
    readonly reviewModelId?: string;
    readonly usage?: BotTurnUsage;
}
/** A recommendation only. The runtime and daemon still recheck live authority and consume the bound evidence. */
export declare function reviewBrowserAction(options: BrowserReviewOptions): Promise<BrowserReviewResult>;
