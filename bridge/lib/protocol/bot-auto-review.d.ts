export declare const BOT_CAP_AUTO_REVIEW = "bot/v1/auto-review";
export declare const BOT_CAP_REVIEW_ROUTING = "bot/v1/review-routing";
export type BotReviewRoute = "node" | "current" | "selected";
export declare const BOT_LOCAL_REVIEW_STATES: readonly ["ready", "disabled", "unauthorized", "unavailable", "unknown"];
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
export declare const MAC_BROWSER_REVIEW_VALUES: {
    readonly state: readonly ["opened", "closed", "all"];
    readonly sort: readonly ["created_date", "created_asc", "updated_desc", "updated_asc"];
    readonly scope: readonly ["all", "created_by_me", "assigned_to_me"];
};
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
export declare const BOT_REVIEW_REASONS: readonly ["low_risk", "uncertain", "ineligible", "unauthorized", "unsupported", "timeout", "cancelled", "invalid_output", "unavailable", "manual", "stale", "sensitive", "out_of_scope", "insufficient_evidence", "revoked"];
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
export declare const isMacBrowserUuid: (x: unknown) => boolean;
export declare const isMacBrowserRef: (x: unknown) => boolean;
export declare function isBotAutoReviewSettings(x: unknown): x is BotAutoReviewSettings;
export declare function isMacBrowserReviewTarget(input: unknown): boolean;
/** Callers must also verify freshness, ownership and exact pending action at execution. */
export declare function parseMacBrowserEvidence(value: unknown): MacBrowserEvidence | null;
export declare function isBotReviewTrust(x: unknown): x is BotReviewTrust;
export declare function isBotPrivateReview(x: unknown): x is BotPrivateReview;
export {};
