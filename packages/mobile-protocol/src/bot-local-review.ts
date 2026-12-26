import type { BotReviewStage } from "./bot-auto-review.ts";
import { BOT_MAX_ACCOUNT_POLICIES, checkArray, checkBotLocalReviewSettings, isAccountId, literal, nullable, oneOf,
  positiveInt, type BotLocalReviewSettings } from "./bot-contracts.ts";
import { isBotReviewerKey } from "./bot-fields.ts";
import { platformParseData } from "./platform-data.ts";
import { platformExact, platformInteger } from "./platform.ts";

export const PLATFORM_BOT_NODE_REVIEW_STATUS_PATH = "/api/v1/bot-nodes/review-status";
export const BOT_LOCAL_REVIEW_TTL_MS = 60_000;
export const BOT_LOCAL_REVIEW_MAX_MODELS = 8;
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
  readonly stats: { readonly calls: number; readonly timeouts: number; readonly manual: number };
}
export type BotLocalReviewUpdate = Omit<BotLocalReviewSettings, "revision"> & { readonly expectedRevision: number };
export interface BotLocalReviewReceipt { readonly accepted: true; readonly receivedAt: number }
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
  readonly eligibleAccounts: readonly { readonly accountId: string; readonly username: string }[];
  readonly appliedReviewRevision: number | null;
  readonly observation: BotLocalReviewStatus | null;
  readonly receivedAt: number | null;
}

const bool = (x: unknown) => typeof x === "boolean";
export const isBotReviewLabel = (x: unknown): x is string => typeof x === "string" && x.length <= 64
  && x === x.trim() && /^[\p{L}\p{N}][\p{L}\p{N} ._()+-]*$/u.test(x);
const model = (x: unknown) => platformExact(x, { key: isBotReviewerKey, name: isBotReviewLabel, version: isBotReviewLabel, ready: bool });

export function parseBotLocalReviewStatus(value: unknown): BotLocalReviewStatus | null {
  return platformParseData(value, x => {
    if (!platformExact(x, {
      schemaVersion: literal(1), nodeEpoch: positiveInt, sampledAt: positiveInt,
      state: oneOf(["absent", "preparing", "ready", "unavailable", "invalid_config"]),
      engine: nullable(oneOf(["ollama", "llama.cpp"])), stage: s => s === false || s === "shadow" || s === "enforce",
      models: checkArray<BotLocalReviewModel>(model, m => m.key, BOT_LOCAL_REVIEW_MAX_MODELS), latencyMs: nullable(platformInteger),
      stats: s => platformExact(s, { calls: platformInteger, timeouts: platformInteger, manual: platformInteger }),
    })) return false;
    const s = x as BotLocalReviewStatus;
    return (s.state === "ready") === s.models.some(m => m.ready)
      && (!s.models.length || s.engine !== null)
      && (s.state !== "absent" || (!s.models.length && s.engine === null && s.latencyMs === null))
      && s.stats.timeouts <= s.stats.calls && s.stats.manual <= s.stats.calls;
  });
}

export function parseBotLocalReviewReceipt(value: unknown): BotLocalReviewReceipt | null {
  return platformParseData(value, x => platformExact(x, { accepted: literal(true), receivedAt: positiveInt }));
}

export function parseBotLocalReviewSettings(value: unknown): BotLocalReviewSettings | null {
  return platformParseData(value, checkBotLocalReviewSettings);
}

export function parseBotLocalReviewUpdate(value: unknown): BotLocalReviewUpdate | null {
  return platformParseData(value, x => platformExact(x, {
    expectedRevision: platformInteger, enabled: bool, reviewerKey: nullable(isBotReviewerKey),
    accountIds: checkArray<string>(isAccountId, id => id, BOT_MAX_ACCOUNT_POLICIES),
  }) && (!(x as BotLocalReviewUpdate).enabled || (x as BotLocalReviewUpdate).reviewerKey !== null));
}
