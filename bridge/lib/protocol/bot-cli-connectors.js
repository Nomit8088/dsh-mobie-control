import { isPlatformBase64url, platformExact, platformInteger } from "./platform.js";
export const BOT_CAP_CLI_CONNECTORS = "bot/v1/cli-connectors";
export const BOT_CLI_CONNECTORS = ["github", "feishu", "wecom"];
const FEISHU_HOSTS = new Set([
    "accounts.feishu.cn",
    "accounts.larksuite.com",
    "open.feishu.cn",
    "open.larksuite.com",
    "passport.feishu.cn",
    "passport.larksuite.com",
]);
export function isBotCliConnector(value) {
    return value === "github" || value === "feishu" || value === "wecom";
}
export function isGitHubDeviceVerificationUrl(value) {
    if (typeof value !== "string" || value.length > 512 || /[\s\p{Cc}\p{Cs}\\]/u.test(value))
        return false;
    try {
        const url = new URL(value);
        return url.origin === "https://github.com" && url.pathname === "/login/device"
            && !url.username && !url.password && !url.hash && url.href === value;
    }
    catch {
        return false;
    }
}
export function isGitHubDeviceUserCode(value) {
    return typeof value === "string" && /^[A-Za-z0-9]{3,8}-[A-Za-z0-9]{3,8}$/u.test(value);
}
export function isFeishuVerificationUrl(value) {
    if (typeof value !== "string" || value.length > 2048 || /[\s\p{Cc}\p{Cs}\\]/u.test(value))
        return false;
    try {
        const url = new URL(value);
        return url.protocol === "https:" && !url.username && !url.password && !url.hash && FEISHU_HOSTS.has(url.hostname);
    }
    catch {
        return false;
    }
}
export function isCliQrPng(value) {
    return typeof value === "string" && value.length >= 32 && value.length <= 90_000
        && value.startsWith("iVBORw0KGgo") && /^[A-Za-z0-9+/]+={0,2}$/u.test(value);
}
export function isBotCliConnectorsContext(value) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        return false;
    const record = value;
    const keys = Object.keys(record);
    return keys.length > 0 && keys.length <= BOT_CLI_CONNECTORS.length
        && keys.every(key => isBotCliConnector(key) && record[key] === true);
}
const revision = (value) => typeof value === "number" && platformInteger(value) && value > 0;
const attemptId = (value) => isPlatformBase64url(value, 16);
const literal = (expected) => (value) => value === expected;
const bool = (value) => typeof value === "boolean";
const labelOk = (value) => typeof value === "string" && value.length > 0 && value.length <= 80
    && value.trim() === value && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
const tokenOk = (value) => typeof value === "string" && value.length >= 10 && value.length <= 512
    && /^[\x21-\x7e]+$/u.test(value);
function exact(value, fields) {
    return platformExact(value, fields);
}
function connection(value) {
    return exact(value, {
        connector: isBotCliConnector,
        label: labelOk,
        revision,
        state: (state) => state === "connected" || state === "reauthorize",
        enabledForBot: bool,
    });
}
function nullableConnection(value) {
    return value === null || connection(value);
}
function challengeFor(connector, value) {
    if (typeof value !== "object" || value === null)
        return false;
    if (connector === "github") {
        return exact(value, {
            kind: literal("device_code"),
            userCode: isGitHubDeviceUserCode,
            verificationUrl: isGitHubDeviceVerificationUrl,
        });
    }
    if (connector === "wecom") {
        return exact(value, { kind: literal("qr"), qrPngBase64: isCliQrPng });
    }
    const fields = { kind: literal("url"), url: isFeishuVerificationUrl };
    if (exact(value, fields))
        return true;
    return exact(value, { ...fields, qrPngBase64: isCliQrPng });
}
const attemptState = (value) => value === "pending" || value === "connected" || value === "failed" || value === "expired" || value === "cancelled";
function actionOf(value) {
    return typeof value === "object" && value !== null && "action" in value ? value.action : undefined;
}
export function parseBotCliConnectionRequest(value) {
    const action = actionOf(value);
    switch (action) {
        case "list": return exact(value, { action: literal(action) }) ? value : null;
        case "view":
        case "start": return exact(value, { action: literal(action), connector: isBotCliConnector }) ? value : null;
        case "token": return exact(value, { action: literal(action), connector: literal("github"), token: tokenOk }) ? value : null;
        case "status":
        case "cancel": return exact(value, { action: literal(action), attemptId }) ? value : null;
        case "toggle": return exact(value, { action: literal(action), connector: isBotCliConnector, revision, enabled: bool }) ? value : null;
        case "disconnect": return exact(value, { action: literal(action), connector: isBotCliConnector, revision }) ? value : null;
        default: return null;
    }
}
export function parseBotCliConnectionResponse(value) {
    const action = actionOf(value);
    switch (action) {
        case "list":
            return exact(value, {
                action: literal(action),
                connections: (items) => Array.isArray(items) && items.length <= BOT_CLI_CONNECTORS.length && items.every(connection)
                    && new Set(items.map(item => item.connector)).size === items.length,
            }) ? value : null;
        case "view":
        case "token":
        case "toggle":
        case "disconnect":
            return exact(value, { action: literal(action), connection: nullableConnection }) ? value : null;
        case "start":
            if (!exact(value, {
                action: literal(action),
                connector: isBotCliConnector,
                attemptId,
                expiresAt: revision,
                challenge: (item) => item !== null,
            }) || !challengeFor(value.connector, value.challenge))
                return null;
            return value;
        case "status":
        case "cancel":
            return exact(value, { action: literal(action), state: attemptState }) ? value : null;
        default:
            return null;
    }
}
