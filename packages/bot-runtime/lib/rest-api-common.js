import { BotError } from "@dsh-mobile/protocol";
const ERROR_MESSAGES = {
    "invalid-input": "Invalid connector input.",
    "invalid-response": "The connector returned an invalid response.",
    "approval-required": "This action requires approval.",
    unavailable: "The connector is unavailable.",
    cancelled: "The connector request was cancelled.",
    upstream: "The connector request failed.",
};
export class BotConnectorApiError extends Error {
    code;
    constructor(code) {
        super(ERROR_MESSAGES[code]);
        this.code = code;
        this.name = "BotConnectorApiError";
    }
}
const SAFE_REQUEST_ERRORS = new Set([
    "connector/auth-failed", "connector/target-blocked", "connector/connect-failed",
    "connector/not-connected", "connector/conflict", "permission/denied", "turn/cancelled",
]);
export async function requestConnectorJson(request, input, signal) {
    if (signal.aborted)
        throw new BotConnectorApiError("cancelled");
    let result;
    try {
        result = await request(input, signal);
    }
    catch (error) {
        if (signal.aborted)
            throw new BotConnectorApiError("cancelled");
        if (error instanceof BotError && SAFE_REQUEST_ERRORS.has(error.code))
            throw new BotError(error.code);
        throw new BotConnectorApiError("upstream");
    }
    if (signal.aborted)
        throw new BotConnectorApiError("cancelled");
    return result;
}
export function connectorApiToken(token) {
    return typeof token === "string" && /^[\x21-\x7e]{1,2048}$/.test(token);
}
export function jsonObject(value) {
    if (value && typeof value === "object" && !Array.isArray(value))
        return value;
    throw new BotConnectorApiError("invalid-response");
}
const REDACTED = "[REDACTED]";
const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g;
const TOKEN_PREFIX = /\b(?:glpat|gldt|glrt|glcbt|glptt|glft|glimt|glagent|gloas|glsoat|glffct|glwt|glut)-[\w-]{8,}|\b(?:gh[opurs]_|github_pat_)[\w-]{8,}|\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const CREDENTIAL_FIELD = /(\b(?:x-devops-access-token|private[-_]token|(?:access|refresh|auth)[-_]?token|client[-_]?secret|api[-_]?key|password|passwd|authorization|token)["']?\s*[:=]\s*)(?:(?:Bearer|Basic)[ \t]+)?(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|[^\s&;<>"'`,]+)/gi;
const URL_USERINFO = /(https?:\/\/)[^\s/]+@/gi;
export function connectorRedactor(token) {
    const encoded = encodeURIComponent(token);
    const serialized = JSON.stringify(token).slice(1, -1);
    const variants = [...new Set([token, encoded, serialized])].sort((a, b) => b.length - a.length);
    return value => {
        for (const variant of variants)
            value = value.replaceAll(variant, REDACTED);
        return value.replace(PRIVATE_KEY, REDACTED)
            .replace(TOKEN_PREFIX, REDACTED)
            .replace(CREDENTIAL_FIELD, `$1${REDACTED}`)
            .replace(URL_USERINFO, `$1${REDACTED}@`);
    };
}
export function connectorText(value, max, redact, preserveWhitespace = false) {
    if (typeof value !== "string")
        return;
    const cleaned = redact(value)
        .replace(/\r\n?/g, "\n")
        .replace(/[^\S\n\t\p{Zs}]|[\p{Cc}\p{Cf}\p{Cs}]/gu, character => character === "\n" || character === "\t" ? character : " ");
    return (preserveWhitespace ? cleaned : cleaned.trim()).slice(0, max).replace(/\p{Cs}$/u, "");
}
