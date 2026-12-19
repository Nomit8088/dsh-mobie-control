import { platformParseData } from "./platform-data.js";
import { platformExact, platformInteger } from "./platform.js";
import { utf8 } from "./util.js";
export const BOT_CAP_ROUTE_OPTIONS = "bot/v1/route-options";
export const BOT_ROUTE_RPC_METHODS = ["bot/route/current", "bot/route/list", "bot/route/select"];
export const BOT_ROUTE_DEFAULT_LIMIT = 20;
export const BOT_ROUTE_MAX_LIMIT = 50;
export const BOT_ROUTE_PAGE_BYTES = 224 * 1024;
export const BOT_ROUTE_LABEL_MAX = 512;
export function isBotRouteRpcMethod(method) {
    return typeof method === "string" && BOT_ROUTE_RPC_METHODS.includes(method);
}
const id = (value) => typeof value === "string" && /^[\w.:@+-]{1,256}$/.test(value);
const threadId = (value) => id(value) && !value.startsWith("group:");
const positive = (value) => typeof value === "number" && platformInteger(value) && value > 0;
const limit = (value) => positive(value) && value <= BOT_ROUTE_MAX_LIMIT;
const snapshot = { revision: platformInteger, expiresAt: positive };
const label = (value) => typeof value === "string" && value.length > 0 && value.length <= BOT_ROUTE_LABEL_MAX
    && value === value.trim() && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value);
export function parseBotRouteRpcArgs(method, raw) {
    return platformParseData(raw, value => {
        if (!value || typeof value !== "object")
            return false;
        switch (method) {
            case "bot/route/current": return platformExact(value, { threadId, sourceMessageId: id });
            case "bot/route/list": return platformExact(value, {
                threadId, intentId: id,
                ...(Object.hasOwn(value, "cursor") ? { cursor: id } : {}),
                ...(Object.hasOwn(value, "limit") ? { limit } : {}),
            });
            case "bot/route/select": return platformExact(value, {
                threadId, intentId: id, optionId: id, operationId: id, expectedRevision: platformInteger,
            });
            default: return false;
        }
    });
}
export function parseBotRouteCurrentResponse(raw) {
    return platformParseData(raw, value => platformExact(value, {}) || platformExact(value, { ...snapshot, intentId: id }));
}
function option(value) {
    if (!value || typeof value !== "object" || !("mode" in value))
        return false;
    return platformExact(value, {
        optionId: id, hostLabel: label, workspaceLabel: label,
        ...(value.mode === "continue" && Object.hasOwn(value, "sessionLabel") ? { sessionLabel: label } : {}),
        mode: mode => mode === "new" || mode === "continue", available: flag => typeof flag === "boolean",
    });
}
export function parseBotRouteListResponse(raw) {
    return platformParseData(raw, value => {
        if (!value || typeof value !== "object")
            return false;
        const more = Object.hasOwn(value, "nextCursor");
        return platformExact(value, {
            ...snapshot, complete: flag => typeof flag === "boolean",
            options: items => Array.isArray(items) && items.length <= BOT_ROUTE_MAX_LIMIT && (!more || items.length > 0)
                && items.every(option) && new Set(items.map(item => item.optionId)).size === items.length,
            ...(more ? { nextCursor: id } : {}),
        }) && utf8(JSON.stringify(value)).length <= BOT_ROUTE_PAGE_BYTES;
    });
}
export function parseBotRouteSelectResponse(raw) {
    return platformParseData(raw, value => platformExact(value, { ...snapshot, intentId: id, selectionRef: id }));
}
