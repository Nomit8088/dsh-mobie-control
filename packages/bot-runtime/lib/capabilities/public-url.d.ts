import { type PublicWebNetworkOptions } from "./public-web-http.ts";
export interface PublicUrlResult {
    readonly title: string;
    readonly url: string;
    readonly text: string;
    readonly truncated: boolean;
}
export type PublicUrlReader = (input: {
    readonly url: string;
    readonly signal: AbortSignal;
}) => Promise<PublicUrlResult>;
export interface PublicUrlReaderOptions extends PublicWebNetworkOptions {
    /** Runtime and platform endpoints to exclude, regardless of their scheme or port. */
    readonly excludedOrigins?: readonly string[];
}
export declare const PUBLIC_URL_MAX_LENGTH = 2048;
export declare function normalizePublicSearchResultUrl(raw: string): string | undefined;
export declare function decodePublicWebEntities(text: string): string;
export declare function createPublicUrlReader(options?: PublicUrlReaderOptions): PublicUrlReader;
