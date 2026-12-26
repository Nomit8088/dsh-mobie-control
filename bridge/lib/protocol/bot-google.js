import { isPlatformBase64url, platformExact, platformInteger } from "./platform.js";
export const BOT_CAP_GOOGLE_CONNECTION = "bot/v1/google-connection";
export const BOT_GOOGLE_CALLBACK_PATH = "/oauth/google/callback";
export const BOT_GOOGLE_SERVICES = ["gmail", "calendar", "drive"];
export function isBotGoogleAuthorizationUrl(value) {
    if (typeof value !== "string" || value.length > 2048 || /[\s\p{Cc}\p{Cs}\\]/u.test(value))
        return false;
    return /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?[^#]+$/u.test(value);
}
export function isBotGoogleService(value) {
    return BOT_GOOGLE_SERVICES.some(service => service === value);
}
export const isConnectionSearchQuery = (value) => typeof value === "string" && value.trim().length > 0 && value.length <= 200 && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
const services = (value) => Array.isArray(value) && value.length <= BOT_GOOGLE_SERVICES.length && value.every(isBotGoogleService) && new Set(value).size === value.length;
const revision = (value) => typeof value === "number" && platformInteger(value) && value > 0;
function exact(value, fields) {
    return platformExact(value, fields);
}
const attemptId = (value) => isPlatformBase64url(value, 16);
const literal = (expected) => (value) => value === expected;
const connection = (value) => value === null || (exact(value, {
    email: (email) => typeof email === "string" && email.length <= 254 && /^[^\s\p{Cc}]+@[^\s\p{Cc}]+$/u.test(email),
    revision,
    state: (state) => state === "connected" || state === "reauthorize",
    services,
    grantedServices: services,
}) && value.grantedServices.every(service => value.services.includes(service)));
const attemptState = (value) => value === "pending" || value === "connected" || value === "failed" || value === "expired" || value === "cancelled";
const actionOf = (value) => typeof value === "object" && value !== null && "action" in value ? value.action : undefined;
export function parseBotGoogleConnectionRequest(value) {
    const action = actionOf(value);
    switch (action) {
        case "view": return exact(value, { action: literal(action) }) ? value : null;
        case "start": return exact(value, { action: literal(action), services }) && value.services.length ? value : null;
        case "status":
        case "cancel": return exact(value, { action: literal(action), attemptId }) ? value : null;
        case "grant": return exact(value, { action: literal(action), revision, services }) ? value : null;
        case "disconnect": return exact(value, { action: literal(action), revision }) ? value : null;
        default: return null;
    }
}
export function parseBotGoogleConnectionResponse(value) {
    const action = actionOf(value);
    switch (action) {
        case "view":
        case "grant":
        case "disconnect": return exact(value, { action: literal(action), connection }) ? value : null;
        case "start": return exact(value, { action: literal(action), attemptId, authorizationUrl: isBotGoogleAuthorizationUrl, expiresAt: revision }) ? value : null;
        case "status":
        case "cancel": return exact(value, { action: literal(action), state: attemptState }) ? value : null;
        default: return null;
    }
}
