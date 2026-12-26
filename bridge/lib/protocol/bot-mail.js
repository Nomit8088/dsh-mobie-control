import { platformExact, platformInteger } from "./platform.js";
export const BOT_CAP_MAIL_CONNECTION = "bot/v1/mail-connection";
export const BOT_MAIL_PROVIDERS = ["qq"];
export function isBotMailProvider(value) {
    return value === "qq";
}
export function isBotMailAddress(value) {
    if (typeof value !== "string" || value.length < 3 || value.length > 254)
        return false;
    if (value.trim() !== value || /[\s\p{Cc}\p{Cf}\p{Cs}]/u.test(value))
        return false;
    const at = value.indexOf("@");
    if (at <= 0 || at !== value.lastIndexOf("@") || at === value.length - 1)
        return false;
    const domain = value.slice(at + 1);
    return domain.includes(".") && !domain.startsWith(".") && !domain.endsWith(".");
}
export function isBotMailAuthCode(value) {
    return typeof value === "string" && value.length >= 4 && value.length <= 256 && /^[\x21-\x7e]+$/u.test(value);
}
export function isBotMailConnectionContext(value) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        return false;
    return platformExact(value, {
        providers: (items) => Array.isArray(items)
            && items.length > 0
            && items.length <= BOT_MAIL_PROVIDERS.length
            && items.every(isBotMailProvider)
            && new Set(items).size === items.length,
    });
}
const revision = (value) => typeof value === "number" && platformInteger(value) && value > 0;
const literal = (expected) => (value) => value === expected;
const stateOk = (value) => value === "connected" || value === "reauthorize";
function exact(value, fields) {
    return platformExact(value, fields);
}
function isConnection(value) {
    return exact(value, {
        provider: isBotMailProvider,
        email: isBotMailAddress,
        revision,
        state: stateOk,
    });
}
function isNullableConnection(value) {
    return value === null || isConnection(value);
}
function actionOf(value) {
    return typeof value === "object" && value !== null && "action" in value ? value.action : undefined;
}
export function parseBotMailConnectionRequest(value) {
    const action = actionOf(value);
    switch (action) {
        case "list":
            return exact(value, { action: literal(action) }) ? value : null;
        case "view":
        case "test":
            return exact(value, { action: literal(action), provider: isBotMailProvider }) ? value : null;
        case "connect":
            return exact(value, {
                action: literal(action),
                provider: isBotMailProvider,
                email: isBotMailAddress,
                authCode: isBotMailAuthCode,
            }) ? value : null;
        case "disconnect":
            return exact(value, {
                action: literal(action),
                provider: isBotMailProvider,
                revision,
            }) ? value : null;
        default:
            return null;
    }
}
export function parseBotMailConnectionResponse(value) {
    const action = actionOf(value);
    switch (action) {
        case "list": {
            if (!exact(value, {
                action: literal(action),
                connections: (items) => Array.isArray(items) && items.length <= BOT_MAIL_PROVIDERS.length && items.every(isConnection),
            }))
                return null;
            const seen = new Set();
            for (const item of value.connections) {
                if (seen.has(item.provider))
                    return null;
                seen.add(item.provider);
            }
            return value;
        }
        case "view":
        case "connect":
        case "test":
        case "disconnect":
            return exact(value, { action: literal(action), connection: isNullableConnection }) ? value : null;
        default:
            return null;
    }
}
