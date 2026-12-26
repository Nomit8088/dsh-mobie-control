import type { BotReviewStage } from "./bot-auto-review.ts";
import { type BotLocalReviewSettings } from "./bot-contracts.ts";
export declare const PLATFORM_BOT_NODE_REVIEW_STATUS_PATH = "/api/v1/bot-nodes/review-status";
export declare const BOT_LOCAL_REVIEW_TTL_MS = 60000;
export declare const BOT_LOCAL_REVIEW_MAX_MODELS = 8;
export interface BotLocalReviewModel {
    readonly key: string;
    readonly name: string;
    readonly version: string;
    readonly ready: boolean;
}
export interface BotLocalReviewStatus {
    readonly schemaVersion: 1;
    readonly nodeEpoch: number;
    readonly sampledAt: number;
    readonly state: "absent" | "preparing" | "ready" | "unavailable" | "invalid_config";
    readonly engine: "ollama" | "llama.cpp" | null;
    readonly stage: false | BotReviewStage;
    readonly models: readonly BotLocalReviewModel[];
    readonly latencyMs: number | null;
    readonly stats: {
        readonly calls: number;
        readonly timeouts: number;
        readonly manual: number;
    };
}
export type BotLocalReviewUpdate = Omit<BotLocalReviewSettings, "revision"> & {
    readonly expectedRevision: number;
};
export interface BotLocalReviewReceipt {
    readonly accepted: true;
    readonly receivedAt: number;
}
export interface BotLocalReviewSaveResult {
    readonly settings: BotLocalReviewSettings;
    readonly desiredRevision: number;
    readonly appliedRevision: number;
}
export interface BotLocalReviewDetails extends BotLocalReviewSaveResult {
    readonly supported: boolean;
    readonly contact: "online" | "offline" | "unknown";
    readonly nodeEnabled: boolean;
    readonly policyCurrent: boolean;
    readonly fresh: boolean;
    readonly remainingMs: number;
    readonly eligibleAccounts: readonly {
        readonly accountId: string;
        readonly username: string;
    }[];
    readonly appliedReviewRevision: number | null;
    readonly observation: BotLocalReviewStatus | null;
    readonly receivedAt: number | null;
}
export declare const isBotReviewLabel: (x: unknown) => x is string;
export declare function parseBotLocalReviewStatus(value: unknown): BotLocalReviewStatus | null;
export declare function parseBotLocalReviewReceipt(value: unknown): BotLocalReviewReceipt | null;
export declare function parseBotLocalReviewSettings(value: unknown): BotLocalReviewSettings | null;
export declare function parseBotLocalReviewUpdate(value: unknown): BotLocalReviewUpdate | null;
