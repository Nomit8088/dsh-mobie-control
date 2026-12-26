import { BOT_MAX_ACCOUNT_POLICIES, checkArray, checkBotLocalReviewSettings, isAccountId, literal, nullable, oneOf, positiveInt } from "./bot-contracts.js";
import { isBotReviewerKey } from "./bot-fields.js";
import { platformParseData } from "./platform-data.js";
import { platformExact, platformInteger } from "./platform.js";
export const PLATFORM_BOT_NODE_REVIEW_STATUS_PATH = "/api/v1/bot-nodes/review-status";
export const BOT_LOCAL_REVIEW_TTL_MS = 60_000;
export const BOT_LOCAL_REVIEW_MAX_MODELS = 8;
const bool = (x) => typeof x === "boolean";
export const isBotReviewLabel = (x) => typeof x === "string" && x.length <= 64
    && x === x.trim() && /^[\p{L}\p{N}][\p{L}\p{N} ._()+-]*$/u.test(x);
const model = (x) => platformExact(x, { key: isBotReviewerKey, name: isBotReviewLabel, version: isBotReviewLabel, ready: bool });
export function parseBotLocalReviewStatus(value) {
    return platformParseData(value, x => {
        if (!platformExact(x, {
            schemaVersion: literal(1), nodeEpoch: positiveInt, sampledAt: positiveInt,
            state: oneOf(["absent", "preparing", "ready", "unavailable", "invalid_config"]),
            engine: nullable(oneOf(["ollama", "llama.cpp"])), stage: s => s === false || s === "shadow" || s === "enforce",
            models: checkArray(model, m => m.key, BOT_LOCAL_REVIEW_MAX_MODELS), latencyMs: nullable(platformInteger),
            stats: s => platformExact(s, { calls: platformInteger, timeouts: platformInteger, manual: platformInteger }),
        }))
            return false;
        const s = x;
        return (s.state === "ready") === s.models.some(m => m.ready)
            && (!s.models.length || s.engine !== null)
            && (s.state !== "absent" || (!s.models.length && s.engine === null && s.latencyMs === null))
            && s.stats.timeouts <= s.stats.calls && s.stats.manual <= s.stats.calls;
    });
}
export function parseBotLocalReviewReceipt(value) {
    return platformParseData(value, x => platformExact(x, { accepted: literal(true), receivedAt: positiveInt }));
}
export function parseBotLocalReviewSettings(value) {
    return platformParseData(value, checkBotLocalReviewSettings);
}
export function parseBotLocalReviewUpdate(value) {
    return platformParseData(value, x => platformExact(x, {
        expectedRevision: platformInteger, enabled: bool, reviewerKey: nullable(isBotReviewerKey),
        accountIds: checkArray(isAccountId, id => id, BOT_MAX_ACCOUNT_POLICIES),
    }) && (!x.enabled || x.reviewerKey !== null));
}
