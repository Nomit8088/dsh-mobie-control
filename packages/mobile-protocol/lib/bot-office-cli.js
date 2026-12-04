import { isPlatformBase64url, platformExact, platformInteger } from "./platform.js";
export const BOT_CAP_OFFICE_CLI = "bot/v1/office-cli";
export const FEISHU_READ_SERVICES = ["calendar", "docs"];
export const WECOM_READ_SERVICES = ["doc"];
const FEISHU_HOSTS = new Set(["accounts.feishu.cn", "accounts.larksuite.com", "open.feishu.cn", "open.larksuite.com", "passport.feishu.cn", "passport.larksuite.com"]);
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
export function isOfficeCliQrPng(value) {
    return typeof value === "string" && value.length >= 32 && value.length <= 90_000
        && value.startsWith("iVBORw0KGgo") && /^[A-Za-z0-9+/]+={0,2}$/u.test(value);
}
export function isBotOfficeCliContext(value) {
    if (typeof value !== "object" || value === null || Array.isArray(value))
        return false;
    const record = value;
    const keys = Object.keys(record);
    return keys.length > 0 && keys.length <= 2 && keys.every(key => (key === "feishu" || key === "wecom") && record[key] === true);
}
export function officeCliServices(connector) {
    return connector === "feishu" ? FEISHU_READ_SERVICES : WECOM_READ_SERVICES;
}
function isConnector(value) {
    return value === "feishu" || value === "wecom";
}
function isServiceFor(connector, value) {
    return officeCliServices(connector).some(service => service === value);
}
function servicesFor(connector, value, allowEmpty) {
    return Array.isArray(value) && (allowEmpty || value.length > 0) && value.length <= officeCliServices(connector).length
        && value.every(item => isServiceFor(connector, item)) && new Set(value).size === value.length;
}
const revision = (value) => typeof value === "number" && platformInteger(value) && value > 0;
const attemptId = (value) => isPlatformBase64url(value, 16);
const literal = (expected) => (value) => value === expected;
const labelOk = (value) => typeof value === "string" && value.length > 0 && value.length <= 80
    && value.trim() === value && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
function exact(value, fields) {
    return platformExact(value, fields);
}
function connection(value) {
    if (value === null)
        return true;
    if (!exact(value, {
        connector: isConnector,
        label: labelOk,
        revision,
        state: (state) => state === "connected" || state === "reauthorize",
        services: (services) => Array.isArray(services),
        grantedServices: (services) => Array.isArray(services),
    }))
        return false;
    const services = value.services;
    const granted = value.grantedServices;
    if (!servicesFor(value.connector, services, true) || !servicesFor(value.connector, granted, true))
        return false;
    return granted.every(service => services.includes(service));
}
function challengeFor(connector, value) {
    if (typeof value !== "object" || value === null)
        return false;
    const kind = "kind" in value ? value.kind : undefined;
    if (connector === "wecom") {
        return exact(value, { kind: literal("qr"), qrPngBase64: isOfficeCliQrPng });
    }
    if (kind !== "url")
        return false;
    const fields = { kind: literal("url"), url: isFeishuVerificationUrl };
    if (exact(value, fields))
        return true;
    return exact(value, { ...fields, qrPngBase64: isOfficeCliQrPng });
}
const attemptState = (value) => value === "pending" || value === "connected" || value === "failed" || value === "expired" || value === "cancelled";
function actionOf(value) {
    return typeof value === "object" && value !== null && "action" in value ? value.action : undefined;
}
export function parseBotOfficeCliConnectionRequest(value) {
    const action = actionOf(value);
    switch (action) {
        case "view": return exact(value, { action: literal(action), connector: isConnector }) ? value : null;
        case "start": {
            if (!exact(value, {
                action: literal(action), connector: isConnector, services: (services) => Array.isArray(services),
            }) || !servicesFor(value.connector, value.services, false))
                return null;
            return value;
        }
        case "status":
        case "cancel": return exact(value, { action: literal(action), attemptId }) ? value : null;
        case "grant": {
            if (!exact(value, {
                action: literal(action), connector: isConnector, revision, services: (services) => Array.isArray(services),
            }) || !servicesFor(value.connector, value.services, true))
                return null;
            return value;
        }
        case "disconnect": return exact(value, { action: literal(action), connector: isConnector, revision }) ? value : null;
        default: return null;
    }
}
export function parseBotOfficeCliConnectionResponse(value) {
    const action = actionOf(value);
    switch (action) {
        case "view":
        case "grant":
        case "disconnect": return exact(value, { action: literal(action), connection }) ? value : null;
        case "start": {
            if (!exact(value, {
                action: literal(action), connector: isConnector, attemptId, expiresAt: revision, challenge: (item) => item !== null,
            }) || !challengeFor(value.connector, value.challenge))
                return null;
            return value;
        }
        case "status":
        case "cancel": return exact(value, { action: literal(action), state: attemptState }) ? value : null;
        default: return null;
    }
}
