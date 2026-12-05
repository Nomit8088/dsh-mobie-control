import { isPlatformBase64url, platformExact, platformInteger } from "./platform.js";
export const BOT_CAP_MCP_CONNECTIONS = "bot/v1/mcp-connections";
export const BOT_MCP_OAUTH_CALLBACK_PATH = "/oauth/mcp/callback";
export const BOT_MCP_CLIENT_METADATA_PATH = "/oauth/mcp/client-metadata.json";
export const BOT_MCP_MAX_SERVERS = 16;
export const BOT_MCP_MAX_HEADERS = 16;
export const BOT_MCP_MAX_TOOL_NAMES = 64;
export const BOT_MCP_AUTH_MODES = ["none", "bearer", "headers", "oauth"];
const FORBIDDEN_HEADER_NAMES = new Set(["host", "connection", "content-length", "transfer-encoding", "upgrade", "te"]);
export function isBotMcpServerId(value) {
    return typeof value === "string" && value.startsWith("mcp_") && isPlatformBase64url(value.slice(4), 16);
}
export function isBotMcpAuthMode(value) {
    return value === "none" || value === "bearer" || value === "headers" || value === "oauth";
}
export function isBotMcpServerUrl(value) {
    if (typeof value !== "string" || value.length < 10 || value.length > 2048 || /[\s\p{Cc}\p{Cs}\\]/u.test(value))
        return false;
    try {
        const url = new URL(value);
        if (url.protocol !== "https:")
            return false;
        if (url.username !== "" || url.password !== "" || url.hash !== "")
            return false;
        const host = url.hostname.toLowerCase();
        if (!host || host === "localhost" || host.endsWith(".localhost"))
            return false;
        return true;
    }
    catch {
        return false;
    }
}
export function isBotMcpAuthorizationUrl(value) {
    if (typeof value !== "string" || value.length < 10 || value.length > 4096 || /[\s\p{Cc}\p{Cs}\\]/u.test(value))
        return false;
    try {
        const url = new URL(value);
        return url.protocol === "https:" && url.username === "" && url.password === "" && url.hash === "";
    }
    catch {
        return false;
    }
}
export function isBotMcpConnectionsContext(value) {
    return platformExact(value, {
        enabled: (item) => item === true,
        oauthEnabled: (item) => typeof item === "boolean",
        maxServers: (item) => typeof item === "number" && platformInteger(item) && item > 0 && item <= BOT_MCP_MAX_SERVERS,
    });
}
const revision = (value) => typeof value === "number" && platformInteger(value) && value > 0;
const attemptId = (value) => isPlatformBase64url(value, 16);
const literal = (expected) => (value) => value === expected;
const bool = (value) => typeof value === "boolean";
const nameOk = (value) => typeof value === "string" && value.trim().length > 0
    && value.trim() === value && [...value].length <= 64 && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
const secretOk = (value) => typeof value === "string" && value.length > 0 && value.length <= 4096
    && !/[\r\n\0]/u.test(value);
const scopeOk = (value) => typeof value === "string" && value.length <= 1024
    && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
const headerNameOk = (value) => typeof value === "string" && value.length > 0 && value.length <= 128
    && /^[A-Za-z0-9-]+$/u.test(value) && !FORBIDDEN_HEADER_NAMES.has(value.toLowerCase());
const headerValueOk = (value) => typeof value === "string" && value.length <= 4096
    && !/[\r\n\0]/u.test(value);
const toolNameOk = (value) => typeof value === "string" && value.length > 0 && value.length <= 128
    && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
const lastErrorOk = (value) => typeof value === "string" && value.length > 0 && value.length <= 300
    && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
const stateOk = (value) => value === "ready" || value === "needs_auth" || value === "reauthorize" || value === "error";
const attemptState = (value) => value === "pending" || value === "connected" || value === "failed" || value === "expired" || value === "cancelled";
function isHeaderEntry(value) {
    return platformExact(value, { name: headerNameOk, value: headerValueOk });
}
function isHeadersList(value) {
    if (!Array.isArray(value) || value.length > BOT_MCP_MAX_HEADERS)
        return false;
    const seen = new Set();
    for (const item of value) {
        if (!isHeaderEntry(item))
            return false;
        const lower = item.name.toLowerCase();
        if (seen.has(lower))
            return false;
        seen.add(lower);
    }
    return true;
}
function isServer(value) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        return false;
    const record = value;
    const { toolNames, lastError, hasOAuthClientConfig, headerNames, ...rest } = record;
    if (!platformExact(rest, {
        serverId: isBotMcpServerId,
        name: nameOk,
        url: isBotMcpServerUrl,
        authMode: isBotMcpAuthMode,
        revision,
        state: stateOk,
        enabledForBot: bool,
        toolCount: (item) => item === null || (typeof item === "number" && platformInteger(item) && item >= 0 && item <= 1024),
    }))
        return false;
    if (Object.hasOwn(record, "toolNames") && (!Array.isArray(toolNames) || toolNames.length > BOT_MCP_MAX_TOOL_NAMES || !toolNames.every(toolNameOk))) {
        return false;
    }
    if (Object.hasOwn(record, "lastError") && !lastErrorOk(lastError))
        return false;
    if (Object.hasOwn(record, "hasOAuthClientConfig") && typeof hasOAuthClientConfig !== "boolean")
        return false;
    if (Object.hasOwn(record, "headerNames") && (!Array.isArray(headerNames) || headerNames.length > BOT_MCP_MAX_HEADERS || !headerNames.every(headerNameOk))) {
        return false;
    }
    return true;
}
function checkMutationOptionals(record, allowedKeys) {
    for (const key of Object.keys(record)) {
        if (!allowedKeys.has(key))
            return false;
    }
    if (record.bearerToken !== undefined && !secretOk(record.bearerToken))
        return false;
    if (record.headers !== undefined && !isHeadersList(record.headers))
        return false;
    if (record.oauthClientId !== undefined && !secretOk(record.oauthClientId))
        return false;
    if (record.oauthClientSecret !== undefined && !secretOk(record.oauthClientSecret))
        return false;
    if (record.oauthScope !== undefined && !scopeOk(record.oauthScope))
        return false;
    return true;
}
const CREATE_KEYS = new Set(["action", "name", "url", "authMode", "bearerToken", "headers", "oauthClientId", "oauthClientSecret", "oauthScope"]);
const UPDATE_KEYS = new Set(["action", "serverId", "revision", "name", "url", "authMode", "bearerToken", "headers", "oauthClientId", "oauthClientSecret", "oauthScope"]);
function actionOf(value) {
    return typeof value === "object" && value !== null && "action" in value ? value.action : undefined;
}
export function parseBotMcpConnectionRequest(value) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        return null;
    const record = value;
    const action = actionOf(value);
    switch (action) {
        case "list":
            return platformExact(value, { action: literal(action) }) ? value : null;
        case "create":
            if (!checkMutationOptionals(record, CREATE_KEYS))
                return null;
            if (!nameOk(record.name) || !isBotMcpServerUrl(record.url) || !isBotMcpAuthMode(record.authMode))
                return null;
            if (record.authMode === "bearer" && record.bearerToken === undefined)
                return null;
            if (record.authMode === "headers" && (!Array.isArray(record.headers) || record.headers.length === 0))
                return null;
            return value;
        case "update":
            if (!checkMutationOptionals(record, UPDATE_KEYS))
                return null;
            if (!isBotMcpServerId(record.serverId) || !revision(record.revision))
                return null;
            if (record.name !== undefined && !nameOk(record.name))
                return null;
            if (record.url !== undefined && !isBotMcpServerUrl(record.url))
                return null;
            if (record.authMode !== undefined && !isBotMcpAuthMode(record.authMode))
                return null;
            return value;
        case "oauth_start":
            return platformExact(value, { action: literal(action), serverId: isBotMcpServerId, revision }) ? value : null;
        case "oauth_status":
        case "oauth_cancel":
            return platformExact(value, { action: literal(action), attemptId }) ? value : null;
        case "test":
            return platformExact(value, { action: literal(action), serverId: isBotMcpServerId }) ? value : null;
        case "toggle":
            return platformExact(value, { action: literal(action), serverId: isBotMcpServerId, revision, enabled: bool })
                ? value
                : null;
        case "delete":
            return platformExact(value, { action: literal(action), serverId: isBotMcpServerId, revision }) ? value : null;
        default:
            return null;
    }
}
export function parseBotMcpConnectionResponse(value) {
    const action = actionOf(value);
    switch (action) {
        case "list":
            return platformExact(value, {
                action: literal(action),
                servers: (items) => Array.isArray(items) && items.length <= BOT_MCP_MAX_SERVERS && items.every(isServer)
                    && new Set(items.map(item => item.serverId)).size === items.length,
            }) ? value : null;
        case "create":
        case "update":
        case "test":
        case "toggle":
            return platformExact(value, { action: literal(action), server: isServer }) ? value : null;
        case "delete":
            return platformExact(value, { action: literal(action), serverId: isBotMcpServerId }) ? value : null;
        case "oauth_start":
            return platformExact(value, {
                action: literal(action),
                serverId: isBotMcpServerId,
                attemptId,
                authorizationUrl: isBotMcpAuthorizationUrl,
                expiresAt: revision,
            }) ? value : null;
        case "oauth_status":
        case "oauth_cancel":
            return platformExact(value, { action: literal(action), state: attemptState }) ? value : null;
        default:
            return null;
    }
}
