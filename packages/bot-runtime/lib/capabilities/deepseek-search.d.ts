import { type PublicWebNetworkOptions } from "./public-web-http.ts";
import type { SearchBackend } from "./search.ts";
/** Official DeepSeek Search API base. `/search` is appended, matching DSH `dsh-web-deepseek-api`. */
export declare const DEEPSEEK_SEARCH_API_BASE_URL = "https://api.deepseek.com/v1/tools";
export interface DeepSeekSearchBackendOptions extends Pick<PublicWebNetworkOptions, "resolve" | "request"> {
    readonly apiKey: string;
    /** API base including `/v1/tools`; `/search` is appended. */
    readonly baseUrl?: string;
}
export declare function createDeepSeekSearchBackend(options: DeepSeekSearchBackendOptions): SearchBackend;
