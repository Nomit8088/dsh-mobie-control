/** Leaf validators shared by the Bot contracts and their optional extensions. */
import { isPlatformBase64url, platformExact, platformInteger } from "./platform.js";
export function exact(value, fields) {
    return platformExact(value, fields);
}
// Dispatch before validating the action-specific shape, without evaluating a getter.
export function actionOf(value) {
    if (typeof value !== "object" || value === null)
        return undefined;
    const field = Object.getOwnPropertyDescriptor(value, "action");
    return field?.enumerable ? field.value : undefined;
}
export const ID_TOKEN_RE = /^[A-Za-z0-9._:-]{1,128}$/;
export const literal = (expected) => (value) => value === expected;
export const bool = (value) => typeof value === "boolean";
export const positiveInt = (value) => typeof value === "number" && platformInteger(value) && value > 0;
export { positiveInt as revision };
export const attemptId = (value) => isPlatformBase64url(value, 16);
export const attemptState = (value) => value === "pending" || value === "connected" || value === "failed" || value === "expired" || value === "cancelled";
export const connectionState = (value) => value === "connected" || value === "reauthorize";
export const isSha256Hex = (v) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
export const isBotReviewerKey = (v) => typeof v === "string" && /^lr_[0-9a-f]{32}$/.test(v);
export const isBotReviewReference = (v) => typeof v === "string" && /^local-review\/lr_[0-9a-f]{32}$/.test(v);
// Reserve both the audit namespace and bare keys, including provider-prefixed aliases.
export const isModelId = (v) => typeof v === "string" && v.length > 0 && v.length <= 160 && !/[\p{Cc}\p{Cs}\s]/u.test(v)
    && !/(?:^|\/)(?:local-review(?:\/|$)|lr_[0-9a-f]{32}(?:$|[/:]))/i.test(v);
