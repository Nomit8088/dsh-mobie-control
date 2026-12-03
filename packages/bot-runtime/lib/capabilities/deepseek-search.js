import { BotError } from "@dsh-mobile/protocol";
import { z } from "zod";
import { decodePublicWebEntities, normalizePublicSearchResultUrl } from "./public-url.js";
import { publicWebMimeType, readPublicWebBody, requestPublicWeb, withPublicWebDeadline, } from "./public-web-http.js";
/** Official DeepSeek Search API base. `/search` is appended, matching DSH `dsh-web-deepseek-api`. */
export const DEEPSEEK_SEARCH_API_BASE_URL = "https://api.deepseek.com/v1/tools";
const MAX_PROVIDER_RESPONSE_BYTES = 512 * 1024;
const MAX_REQUESTS_PER_SECOND = 5;
const Result = z.object({
    title: z.string(),
    url: z.string(),
    snippet: z.string(),
    summary: z.string().optional(),
    date: z.string().nullable().optional(),
});
const SearchResponse = z.object({ results: z.array(z.unknown()) });
export function createDeepSeekSearchBackend(options) {
    const apiKey = options.apiKey.trim();
    if (!/^[\x21-\x7e]{1,512}$/u.test(apiKey))
        throw new Error("Invalid DeepSeek API key");
    const endpoint = new URL(`${options.baseUrl?.replace(/\/+$/u, "") ?? DEEPSEEK_SEARCH_API_BASE_URL}/search`);
    if (endpoint.protocol !== "https:")
        throw new Error("DeepSeek Search requires HTTPS");
    const starts = [];
    return async (input) => withPublicWebDeadline(input.signal, async (signal) => {
        const query = input.query.trim();
        if (!query || query.length > 400 || !Number.isInteger(input.maxResults) || input.maxResults < 1 || input.maxResults > 10) {
            throw new BotError("protocol/args-invalid", "Provide a search query of up to 400 characters and up to 10 results");
        }
        await waitForRequestSlot(starts, signal);
        // The query is the only user text sent. Conversation content is not forwarded as ori_question.
        const body = JSON.stringify({ query, count: input.maxResults, need_content: false });
        try {
            const response = await requestPublicWeb(endpoint, 443, {
                accept: "application/json",
                authorization: `Bearer ${apiKey}`,
                "content-type": "application/json",
            }, signal, { resolve: options.resolve, request: options.request }, { method: "POST", body });
            try {
                if (response.statusCode === 429)
                    throw new BotError("search/failed", "DeepSeek Search is temporarily rate limited");
                if (response.statusCode !== 200 || publicWebMimeType(response) !== "application/json") {
                    throw new BotError("search/failed", "DeepSeek Search is unavailable");
                }
                const { body: payload, truncated } = await readPublicWebBody(response, MAX_PROVIDER_RESPONSE_BYTES);
                if (truncated)
                    throw new BotError("search/failed", "DeepSeek Search returned an oversized response");
                const parsed = SearchResponse.safeParse(JSON.parse(payload.toString("utf8")));
                if (!parsed.success)
                    throw new BotError("search/failed", "DeepSeek Search returned an invalid response");
                const results = [];
                for (const rawResult of parsed.data.results) {
                    const result = Result.safeParse(rawResult);
                    if (!result.success)
                        continue;
                    const source = normalizePublicSearchResultUrl(result.data.url);
                    const title = decodePublicWebEntities(result.data.title).trim();
                    if (!source || !title)
                        continue;
                    const excerpt = result.data.summary?.trim() || result.data.snippet;
                    results.push({ title, url: source, snippet: decodePublicWebEntities(excerpt).trim() });
                    if (results.length === input.maxResults)
                        break;
                }
                return results;
            }
            finally {
                response.destroy();
            }
        }
        catch (error) {
            if (error instanceof BotError)
                throw error;
            throw new BotError("search/failed", "DeepSeek Search is unavailable");
        }
    });
}
async function waitForRequestSlot(starts, signal) {
    for (;;) {
        signal.throwIfAborted();
        const now = performance.now();
        while (starts[0] !== undefined && starts[0] < now - 1_000)
            starts.shift();
        if (starts.length < MAX_REQUESTS_PER_SECOND) {
            starts.push(now);
            return;
        }
        await new Promise(resolve => {
            const timer = setTimeout(resolve, starts[0] + 1_001 - now);
            signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
        });
    }
}
