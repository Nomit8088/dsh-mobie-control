import { type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { IntranetHostRule } from "./config.ts";
export type HttpConnector = "gitlab" | "cteam";
export type ConnectorDestinationKind = HttpConnector | "obsidian";
export type ConnectorDnsLookup = (host: string) => Promise<readonly {
    address: string;
    family: number;
}[]>;
export type ConnectorHttpDial = (url: URL, options: Parameters<typeof httpsRequest>[1], onResponse: (response: IncomingMessage) => void) => ReturnType<typeof httpsRequest>;
export interface ConnectorNetworkOptions {
    readonly allowlist: readonly IntranetHostRule[];
    readonly excludedHosts?: readonly string[];
    readonly resolve?: ConnectorDnsLookup;
    readonly dial?: ConnectorHttpDial;
}
export interface ConnectorDestination {
    readonly url: URL;
    readonly port: number;
    readonly pinnedIp: string;
    readonly family: 4 | 6;
    readonly intranet: boolean;
}
export interface ConnectorHttpInput {
    readonly onPage?: (headers: Readonly<Record<string, string | string[] | undefined>>) => void;
    readonly method?: "GET" | "POST" | "PUT";
    readonly segments: readonly string[];
    readonly query?: Readonly<Record<string, string | number | boolean>>;
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: unknown;
}
export declare function normalizeConnectorHost(value: unknown): string | null;
export declare function parseConnectorBaseUrl(raw: string, kind: ConnectorDestinationKind): URL;
export declare function usesIntranetConnectorRoute(raw: string, kind: ConnectorDestinationKind, options: ConnectorNetworkOptions): boolean;
export declare function resolveConnectorDestination(raw: string, kind: ConnectorDestinationKind, intranetAllowed: boolean, options: ConnectorNetworkOptions, signal: AbortSignal): Promise<ConnectorDestination>;
export declare function requestConnectorJson(options: {
    readonly baseUrl: string;
    readonly kind: HttpConnector;
    readonly access: () => {
        readonly intranetAllowed: boolean;
    };
    readonly network: ConnectorNetworkOptions;
    readonly input: ConnectorHttpInput;
    readonly signal: AbortSignal;
    /** Consume a durable, single-use write permit only after DNS and the final access check. */
    readonly beforeDial?: () => void;
}): Promise<unknown>;
