import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns";
import { request } from "node:http";
import { isDeepStrictEqual } from "node:util";
import { BOT_LOCAL_REVIEW_MAX_MODELS, MAC_BROWSER_REVIEW_VALUES, isMacBrowserReviewTarget, } from "@dsh-mobile/protocol";
import { z } from "zod";
import { MAX_REVIEW_OUTPUT_TOKENS, instructions, schema } from "../auto-review/index.js";
import { identity, parseJson } from "./config.js";
const intent = z.strictObject({
    resource: z.literal("gitlab_issues"), scope: z.enum(MAC_BROWSER_REVIEW_VALUES.scope).optional(),
    state: z.enum(MAC_BROWSER_REVIEW_VALUES.state).optional(), sort: z.enum(MAC_BROWSER_REVIEW_VALUES.sort).optional(),
});
const candidate = z.strictObject({
    intent, operation: z.enum(["click", "select"]), kind: z.enum(["paginate", "filter", "query"]),
    field: z.enum(["page", "scope", "sort", "state"]), value: z.string().optional(),
}).refine(p => p.field === "page" ? p.kind === "paginate" && p.operation === "click" && p.value === undefined
    : isMacBrowserReviewTarget({ ...p, action: p.operation }) && p.value === p.intent[p.field]);
export function reviewBody(model, input) {
    const prompt = candidate.safeParse(input.prompt);
    if (!prompt.success || input.instructions !== instructions || !isDeepStrictEqual(input.schema, schema))
        throw new Error("invalid review input");
    return JSON.stringify({
        model: model.model, reviewerKey: model.key, stream: false, max_tokens: MAX_REVIEW_OUTPUT_TOKENS,
        messages: [{ role: "system", content: instructions }, { role: "user", content: JSON.stringify(prompt.data) }],
        response_format: { type: "json_schema", json_schema: { name: "review", strict: true, schema } },
    });
}
// A private host gateway or numeric loopback only. The socket uses this lookup's
// checked IPv4 address directly, without following redirects or proxy settings.
function exchange(config, signal, body = "") {
    signal.throwIfAborted();
    const { nodeId, port, token, target } = config;
    const method = body ? "POST" : "GET";
    const path = body ? "/v1/chat/completions" : "/health";
    const time = String(Date.now());
    const nonce = randomBytes(16).toString("hex");
    const auth = createHmac("sha256", token).update([method, path, nodeId, time, nonce, body].join("\n")).digest("hex");
    return new Promise((resolve, reject) => {
        const req = request({
            method, path, port, hostname: target === "host" ? "host.docker.internal" : "127.0.0.1", family: 4, agent: false, signal,
            lookup(host, _, done) {
                lookup(host, { family: 4 }, (error, address, family) => {
                    if (!error && !/^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(address))
                        error = new Error("invalid gateway");
                    done(error, address, family);
                });
            },
            headers: {
                "x-cetus-node": nodeId, "x-cetus-time": time, "x-cetus-nonce": nonce, "x-cetus-auth": auth,
                ...(body ? { "content-type": "application/json", "content-length": Buffer.byteLength(body) } : {}),
            },
        }, res => {
            res.on("error", reject);
            const proof = res.headers["x-cetus-auth"];
            if (res.statusCode !== 200 || typeof proof !== "string" || !/^[0-9a-f]{64}$/.test(proof)
                || res.headers["content-type"]?.split(";")[0] !== "application/json") {
                res.destroy(new Error("invalid response"));
                return;
            }
            const chunks = [];
            let bytes = 0;
            res.on("data", (chunk) => {
                bytes += chunk.length;
                if (bytes > 16 * 1024)
                    res.destroy(new Error("response too large"));
                else
                    chunks.push(chunk);
            });
            res.on("end", () => {
                try {
                    const raw = Buffer.concat(chunks);
                    const expected = createHmac("sha256", token).update(`200\n${nonce}\n`).update(raw).digest();
                    if (!res.complete || !timingSafeEqual(Buffer.from(proof, "hex"), expected))
                        throw new Error("invalid proof");
                    resolve(parseJson(new TextDecoder("utf-8", { fatal: true }).decode(raw)));
                }
                catch (error) {
                    reject(error);
                }
            });
        });
        req.on("error", reject);
        req.end(body);
    });
}
const health = z.strictObject({
    nodeId: z.string(), engine: z.string(),
    models: z.array(identity.extend({ ready: z.boolean() })).max(BOT_LOCAL_REVIEW_MAX_MODELS),
});
export async function probe(config, signal) {
    const result = health.parse(await exchange(config, signal));
    if (result.nodeId !== config.nodeId || result.engine !== config.engine
        || new Set(result.models.map(m => m.key)).size !== result.models.length)
        throw new Error("invalid health");
    return new Set(config.models.filter(m => result.models.some(item => item.ready && item.key === m.key
        && item.model === m.model && item.version === m.version && item.sha256 === m.sha256)).map(m => m.key));
}
const usage = z.strictObject({ prompt_tokens: z.int().nonnegative(), completion_tokens: z.int().nonnegative(), total_tokens: z.int().nonnegative() })
    .refine(u => u.total_tokens === u.prompt_tokens + u.completion_tokens)
    .transform((u) => ({ inputTokens: u.prompt_tokens, outputTokens: u.completion_tokens, totalTokens: u.total_tokens }));
const envelope = z.object({ reviewerKey: z.string(), model: z.string(), usage: usage.optional() });
const completion = envelope.strict().extend({
    choices: z.tuple([z.strictObject({ index: z.literal(0), finish_reason: z.literal("stop"),
            message: z.strictObject({ role: z.literal("assistant"), content: z.string().max(128) }) })]),
});
export async function generate(config, model, signal, body) {
    const raw = await exchange(config, signal, body);
    const result = envelope.parse(raw);
    if (result.reviewerKey !== model.key || result.model !== model.model)
        throw new Error("invalid model");
    // Retain authenticated metering even for truncated, tool or malformed completions.
    const reply = completion.safeParse(raw);
    const output = reply.success && (result.usage?.outputTokens ?? 0) <= MAX_REVIEW_OUTPUT_TOKENS
        ? { finishReason: "stop", content: [{ type: "text", text: reply.data.choices[0].message.content }], warnings: [] } : null;
    return { output, ...(result.usage?.totalTokens ? { usage: result.usage } : {}) };
}
