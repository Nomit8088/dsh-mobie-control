import { type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { type EgressDnsResolver, type EgressDomainPolicy } from "./egress-proxy.ts";
export interface PublicWebNetworkOptions extends EgressDomainPolicy {
    readonly resolve?: EgressDnsResolver;
    readonly request?: typeof httpsRequest;
}
export declare const PUBLIC_WEB_TIMEOUT_MS = 10000;
export declare function withPublicWebDeadline<T>(signal: AbortSignal, run: (signal: AbortSignal) => Promise<T>): Promise<T>;
export declare function requestPublicWeb(url: URL, port: number, headers: Readonly<Record<string, string>>, signal: AbortSignal, options: PublicWebNetworkOptions, init?: {
    readonly method?: "GET" | "POST";
    readonly body?: string;
}): Promise<IncomingMessage>;
export declare function publicWebMimeType(response: IncomingMessage): string | undefined;
export declare function readPublicWebBody(response: IncomingMessage, limit: number): Promise<{
    body: Buffer<ArrayBuffer>;
    truncated: boolean;
}>;
