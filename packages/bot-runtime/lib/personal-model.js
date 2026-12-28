import { BOT_MAX_MODELS_PER_NODE, BOT_QUOTA_BOUNDS, DEFAULT_BOT_ACCOUNT_QUOTAS, isBotChatModelId, isPersonalName, isPublicPlatformOrigin, parseBotModelMetadata, platformCanonicalJson, platformExact, } from "@dsh-mobile/protocol";
export function failPersonal(code) {
    throw Object.assign(new Error(code), { code });
}
function endpoint(raw, hasKey) {
    if (raw.length > 2048 || !/^https?:\/\/[^/?#@\\\s%]+(?:\/[A-Za-z0-9._~-]+)*$/.test(raw))
        return false;
    const url = new URL(raw);
    if (url.port === "0" || raw !== url.origin + (url.pathname === "/" ? "" : url.pathname))
        return false;
    return url.hostname === "127.0.0.1" || url.hostname === "[::1]"
        || (hasKey && url.protocol === "https:" && isPublicPlatformOrigin(`https://${url.hostname}`));
}
const string = (value) => typeof value === "string";
const quota = ({ min, max }) => (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
/** No ambient provider defaults, raw keys, additional headers or wildcard model policies. */
export function parsePersonalModel(input) {
    try {
        const value = JSON.parse(platformCanonicalJson(input));
        if (platformExact(value, {
            name: isPersonalName, providerId: string, baseUrl: string, defaultModel: string, allowedModels: Array.isArray,
            ...(Object.hasOwn(value, "apiKeyEnv") ? { apiKeyEnv: (v) => typeof v === "string" && /^[A-Z_][A-Z0-9_]{0,126}$/.test(v) } : {}),
            ...(Object.hasOwn(value, "maxDailyTurns") ? { maxDailyTurns: quota(BOT_QUOTA_BOUNDS.maxDailyTurns) } : {}),
            ...(Object.hasOwn(value, "maxDailyTokens") ? { maxDailyTokens: quota(BOT_QUOTA_BOUNDS.maxDailyTokens) } : {}),
        }) && /^[a-z][a-z0-9_-]{0,63}$/.test(value.providerId) && endpoint(value.baseUrl, !!value.apiKeyEnv)
            && value.allowedModels.length <= BOT_MAX_MODELS_PER_NODE && value.allowedModels.includes(value.defaultModel)
            && new Set(value.allowedModels).size === value.allowedModels.length
            && value.allowedModels.every(id => isBotChatModelId(id) && id.startsWith(`${value.providerId}/`)
                && !id.includes("*") && !id.endsWith("/") && parseBotModelMetadata({
                id, providerId: value.providerId, inputModalities: ["text"], source: "config",
            }))) {
            return Object.freeze({ ...value, allowedModels: Object.freeze(value.allowedModels),
                maxDailyTokens: value.maxDailyTokens ?? DEFAULT_BOT_ACCOUNT_QUOTAS.maxDailyTokens,
                maxDailyTurns: value.maxDailyTurns ?? DEFAULT_BOT_ACCOUNT_QUOTAS.maxDailyTurns });
        }
    }
    catch { /* Never include values or a provider response in a public error. */ }
    failPersonal("protocol/args-invalid");
}
async function catalog(response) {
    const max = 2 * 1024 * 1024;
    if (!response.ok || response.redirected || !response.body || Number(response.headers.get("content-length")) > max) {
        await response.body?.cancel();
        failPersonal("authority/unavailable");
    }
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
        for (;;) {
            const { value, done } = await reader.read();
            if (done)
                break;
            size += value.byteLength;
            if (size > max)
                failPersonal("authority/unavailable");
            chunks.push(value);
        }
    }
    finally {
        await reader.cancel();
    }
    const json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
    if (!Array.isArray(json?.data))
        failPersonal("authority/unavailable");
    return json.data;
}
/** Inspect the selected endpoint only. Never start a background discovery worker or spend a turn. */
export async function inspectPersonalModels(input, request = fetch, env = process.env) {
    const { providerId, baseUrl, allowedModels, defaultModel, apiKeyEnv } = input;
    const key = apiKeyEnv ? env[apiKeyEnv]?.trim() : undefined;
    if (apiKeyEnv && (!key || !/^[\x21-\x7e]{1,4096}$/.test(key)))
        failPersonal("authority/unavailable");
    const available = new Set();
    try {
        const response = await request(`${baseUrl}/models`, {
            method: "GET", redirect: "error", signal: AbortSignal.timeout(10_000),
            headers: { Accept: "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
        });
        for (const entry of await catalog(response)) {
            if (!entry || typeof entry !== "object" || !("id" in entry) || typeof entry.id !== "string")
                continue;
            // The OpenAI list response may omit capabilities, but a known non-text endpoint is never eligible.
            if ("modalities" in entry) {
                const modes = entry.modalities;
                const sides = Array.isArray(modes) ? [modes] : [modes?.input, modes?.output];
                if (sides.some(side => side !== undefined && (!Array.isArray(side) || !side.includes("text"))))
                    continue;
            }
            const id = entry.id.startsWith(`${providerId}/`) ? entry.id : `${providerId}/${entry.id}`;
            available.add(id);
        }
    }
    catch {
        failPersonal("authority/unavailable");
    }
    if (!available.has(defaultModel))
        failPersonal("turn/model-not-allowed");
    return { models: allowedModels.filter(id => available.has(id)), apiKey: key ?? "local" };
}
