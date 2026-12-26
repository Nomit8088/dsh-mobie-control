import { isBotReviewReference, isModelId, isSha256Hex } from "./bot-fields.ts";
import { platformParseData } from "./platform-data.ts";
import { isPublicPlatformOrigin, platformExact, platformInteger } from "./platform.ts";

export const BOT_CAP_AUTO_REVIEW = "bot/v1/auto-review";
export const BOT_CAP_REVIEW_ROUTING = "bot/v1/review-routing";
export type BotReviewRoute = "node" | "current" | "selected";
export const BOT_LOCAL_REVIEW_STATES = ["ready", "disabled", "unauthorized", "unavailable", "unknown"] as const;
export type BotLocalReviewState = typeof BOT_LOCAL_REVIEW_STATES[number];
export type BotReviewStage = "shadow" | "enforce";

/** Only persistent preferences. Turn trust is granted against a live scope, never a default. */
export interface BotAutoReviewSettings {
  readonly mode: "manual" | "smart";
  /** Legacy smart settings without a route use the specified model or the current one. */
  readonly route?: BotReviewRoute;
  readonly reviewModelId?: string;
}

interface BrowserScope {
  readonly kind: "paginate" | "filter" | "query";
  readonly origin: string;
  readonly project: string;
  readonly projectHash: string;
  readonly tabId: string;
  readonly targetHash: string;
  readonly expiresAt: number;
}

export const MAC_BROWSER_REVIEW_VALUES = {
  state: ["opened", "closed", "all"],
  sort: ["created_date", "created_asc", "updated_desc", "updated_asc"],
  scope: ["all", "created_by_me", "assigned_to_me"],
} as const;

/** Daemon to runtime only. The token and ref never enter private records or model input. */
export interface MacBrowserEvidence extends BrowserScope {
  readonly action: "click" | "select";
  readonly field: "page" | keyof typeof MAC_BROWSER_REVIEW_VALUES;
  readonly value: string;
  readonly ref: string;
  readonly token: string;
}

export interface BotReviewTrust extends BrowserScope {
  readonly scopeId: string;
  readonly active: boolean;
  readonly hostId: string;
  readonly target: string;
}

export const BOT_REVIEW_REASONS = [
  "low_risk", "uncertain", "ineligible", "unauthorized", "unsupported", "timeout", "cancelled", "invalid_output",
  "unavailable", "manual", "stale", "sensitive", "out_of_scope", "insufficient_evidence", "revoked",
] as const;
export type BotReviewReason = typeof BOT_REVIEW_REASONS[number];

/** Historical attribution only. Execution is still reported by the card's execution state. */
export interface BotPrivateReview extends Partial<Omit<BotReviewTrust, "active" | "target" | "expiresAt">> {
  readonly source: "rule" | "trust" | "ai" | "human";
  readonly mode: BotAutoReviewSettings["mode"] | "trust";
  readonly stage?: BotReviewStage;
  readonly reason: BotReviewReason;
  readonly route?: BotReviewRoute;
  readonly reviewModelId?: string;
  readonly elapsedMs?: number;
  readonly suggestion?: "allow" | "manual";
}

const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const choice = (...values: string[]) => (x: unknown) => typeof x === "string" && values.includes(x);
const optional = (x: object, key: string, check: (v: unknown) => boolean) => Object.hasOwn(x, key) ? { [key]: check } : {};
const id = (x: unknown) => typeof x === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(x);
export const isMacBrowserUuid = (x: unknown) => typeof x === "string"
  && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
export const isMacBrowserRef = (x: unknown) => typeof x === "string" && /^e\d{1,12}$/.test(x);
const scope = {
  kind: choice("paginate", "filter", "query"), origin: isPublicPlatformOrigin,
  project: (x: unknown) => typeof x === "string" && x.length <= 256
    && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,62}(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,62})+$/.test(x),
  projectHash: isSha256Hex, tabId: isMacBrowserUuid, targetHash: isSha256Hex,
  expiresAt: (x: unknown) => platformInteger(x) && Number(x) > 0,
};

export function isBotAutoReviewSettings(x: unknown): x is BotAutoReviewSettings {
  if (!record(x)) return false;
  if (!Object.hasOwn(x, "route")) return platformExact(x, {
    mode: choice("manual", "smart"), ...optional(x, "reviewModelId", isModelId),
  });
  return platformExact(x, { mode: choice("smart"), route: choice("node", "current", "selected"),
    ...(x.route === "selected" ? { reviewModelId: isModelId } : {}) });
}

export function isMacBrowserReviewTarget(input: unknown): boolean {
  if (!record(input)) return false;
  const { action, kind, field, value } = input;
  if ((action !== "click" && action !== "select") || typeof value !== "string") return false;
  if (field === "page") return kind === "paginate" && action === "click" && /^[1-9]\d{0,3}$/.test(value);
  if (field !== "state" && field !== "sort" && field !== "scope") return false;
  return kind === (field === "scope" ? "query" : "filter") && (MAC_BROWSER_REVIEW_VALUES[field] as readonly string[]).includes(value);
}

/** Callers must also verify freshness, ownership and exact pending action at execution. */
export function parseMacBrowserEvidence(value: unknown): MacBrowserEvidence | null {
  return platformParseData(value, x => record(x) && platformExact(x, {
    ...scope, action: choice("click", "select"), field: choice("page", "state", "sort", "scope"),
    value: v => typeof v === "string", ref: isMacBrowserRef, token: isMacBrowserUuid,
  }) && isMacBrowserReviewTarget(x));
}

export function isBotReviewTrust(x: unknown): x is BotReviewTrust {
  return platformExact(x, {
    ...scope, scopeId: id, hostId: id, active: v => typeof v === "boolean",
    target: v => typeof v === "string" && !!v.trim() && v.length <= 512 && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(v),
  });
}

export function isBotPrivateReview(x: unknown): x is BotPrivateReview {
  if (!record(x) || !platformExact(x, {
    source: choice("rule", "trust", "ai", "human"), mode: choice("manual", "smart", "trust"), reason: choice(...BOT_REVIEW_REASONS),
    ...optional(x, "stage", choice("shadow", "enforce")), ...optional(x, "scopeId", id), ...optional(x, "hostId", id),
    ...optional(x, "kind", scope.kind), ...optional(x, "origin", scope.origin), ...optional(x, "project", scope.project),
    ...optional(x, "projectHash", isSha256Hex), ...optional(x, "tabId", isMacBrowserUuid), ...optional(x, "targetHash", isSha256Hex),
    ...optional(x, "route", choice("node", "current", "selected")),
    ...optional(x, "reviewModelId", x.route === "node" ? isBotReviewReference : isModelId), ...optional(x, "elapsedMs", platformInteger),
    ...optional(x, "suggestion", choice("allow", "manual")),
  })) return false;
  if (x.route && x.mode !== "smart") return false;
  if (x.source === "human") return true;
  if (x.stage === "shadow" || x.reason !== "low_risk" || !x.kind || x.suggestion === "manual") return false;
  if (x.source === "trust") return x.mode === "trust" && !!x.scopeId;
  return x.mode === "smart" && (x.source === "rule" || !!x.reviewModelId);
}
