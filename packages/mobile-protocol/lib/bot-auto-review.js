import { isBotReviewReference, isModelId, isSha256Hex } from "./bot-fields.js";
import { platformParseData } from "./platform-data.js";
import { isPublicPlatformOrigin, platformExact, platformInteger } from "./platform.js";
export const BOT_CAP_AUTO_REVIEW = "bot/v1/auto-review";
export const BOT_CAP_REVIEW_ROUTING = "bot/v1/review-routing";
export const BOT_LOCAL_REVIEW_STATES = ["ready", "disabled", "unauthorized", "unavailable", "unknown"];
export const MAC_BROWSER_REVIEW_VALUES = {
    state: ["opened", "closed", "all"],
    sort: ["created_date", "created_asc", "updated_desc", "updated_asc"],
    scope: ["all", "created_by_me", "assigned_to_me"],
};
export const BOT_REVIEW_REASONS = [
    "low_risk", "uncertain", "ineligible", "unauthorized", "unsupported", "timeout", "cancelled", "invalid_output",
    "unavailable", "manual", "stale", "sensitive", "out_of_scope", "insufficient_evidence", "revoked",
];
const record = (x) => !!x && typeof x === "object" && !Array.isArray(x);
const choice = (...values) => (x) => typeof x === "string" && values.includes(x);
const optional = (x, key, check) => Object.hasOwn(x, key) ? { [key]: check } : {};
const id = (x) => typeof x === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(x);
export const isMacBrowserUuid = (x) => typeof x === "string"
    && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
export const isMacBrowserRef = (x) => typeof x === "string" && /^e\d{1,12}$/.test(x);
const scope = {
    kind: choice("paginate", "filter", "query"), origin: isPublicPlatformOrigin,
    project: (x) => typeof x === "string" && x.length <= 256
        && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,62}(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,62})+$/.test(x),
    projectHash: isSha256Hex, tabId: isMacBrowserUuid, targetHash: isSha256Hex,
    expiresAt: (x) => platformInteger(x) && Number(x) > 0,
};
export function isBotAutoReviewSettings(x) {
    if (!record(x))
        return false;
    if (!Object.hasOwn(x, "route"))
        return platformExact(x, {
            mode: choice("manual", "smart"), ...optional(x, "reviewModelId", isModelId),
        });
    return platformExact(x, { mode: choice("smart"), route: choice("node", "current", "selected"),
        ...(x.route === "selected" ? { reviewModelId: isModelId } : {}) });
}
export function isMacBrowserReviewTarget(input) {
    if (!record(input))
        return false;
    const { action, kind, field, value } = input;
    if ((action !== "click" && action !== "select") || typeof value !== "string")
        return false;
    if (field === "page")
        return kind === "paginate" && action === "click" && /^[1-9]\d{0,3}$/.test(value);
    if (field !== "state" && field !== "sort" && field !== "scope")
        return false;
    return kind === (field === "scope" ? "query" : "filter") && MAC_BROWSER_REVIEW_VALUES[field].includes(value);
}
/** Callers must also verify freshness, ownership and exact pending action at execution. */
export function parseMacBrowserEvidence(value) {
    return platformParseData(value, x => record(x) && platformExact(x, {
        ...scope, action: choice("click", "select"), field: choice("page", "state", "sort", "scope"),
        value: v => typeof v === "string", ref: isMacBrowserRef, token: isMacBrowserUuid,
    }) && isMacBrowserReviewTarget(x));
}
export function isBotReviewTrust(x) {
    return platformExact(x, {
        ...scope, scopeId: id, hostId: id, active: v => typeof v === "boolean",
        target: v => typeof v === "string" && !!v.trim() && v.length <= 512 && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(v),
    });
}
export function isBotPrivateReview(x) {
    if (!record(x) || !platformExact(x, {
        source: choice("rule", "trust", "ai", "human"), mode: choice("manual", "smart", "trust"), reason: choice(...BOT_REVIEW_REASONS),
        ...optional(x, "stage", choice("shadow", "enforce")), ...optional(x, "scopeId", id), ...optional(x, "hostId", id),
        ...optional(x, "kind", scope.kind), ...optional(x, "origin", scope.origin), ...optional(x, "project", scope.project),
        ...optional(x, "projectHash", isSha256Hex), ...optional(x, "tabId", isMacBrowserUuid), ...optional(x, "targetHash", isSha256Hex),
        ...optional(x, "route", choice("node", "current", "selected")),
        ...optional(x, "reviewModelId", x.route === "node" ? isBotReviewReference : isModelId), ...optional(x, "elapsedMs", platformInteger),
        ...optional(x, "suggestion", choice("allow", "manual")),
    }))
        return false;
    if (x.route && x.mode !== "smart")
        return false;
    if (x.source === "human")
        return true;
    if (x.stage === "shadow" || x.reason !== "low_risk" || !x.kind || x.suggestion === "manual")
        return false;
    if (x.source === "trust")
        return x.mode === "trust" && !!x.scopeId;
    return x.mode === "smart" && (x.source === "rule" || !!x.reviewModelId);
}
