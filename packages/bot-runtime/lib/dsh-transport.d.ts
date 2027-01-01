import { type ConnectionOptions, type TLSSocket } from "node:tls";
import { type BotDispatchRoute } from "@dsh-mobile/protocol";
export interface DshSocket {
    readonly observeAdvertised?: boolean;
    readonly workObserveAdvertised?: boolean;
    readonly workDetailAdvertised?: boolean;
    readonly timelineAdvertised?: boolean;
    readonly configAdvertised?: boolean;
    readonly knowledgeAdvertised?: boolean;
    readonly dispatchWatchAdvertised?: boolean;
    readonly configRoute?: BotDispatchRoute;
    send(text: string): void;
    /** Read the next text message. Only one read may be pending. An aborted read closes the socket. */
    next(signal: AbortSignal): Promise<string>;
    close(): void;
}
type DshTarget = {
    readonly taskVersion?: 2;
    readonly tailnetEndpoint: string;
    readonly tlsSpkiSha256B64: string;
};
/** The signal owns the resulting connection as well as the dial. */
export type DshDialer = (target: DshTarget, signal: AbortSignal) => Promise<DshSocket>;
export declare const DSH_TAILNET_RELAY_PATH = "/internal/dsh-relay/v1";
export declare const DSH_TAILNET_RELAY_SLOTS = 8;
export declare const DSH_TAILNET_RELAY_READY = "ready";
type ResolvedAddress = {
    readonly address: string;
    readonly family: number;
};
export interface DirectDshDependencies {
    readonly lookup?: (hostname: string) => Promise<readonly ResolvedAddress[]>;
    readonly connectTls?: (options: ConnectionOptions) => TLSSocket;
    readonly connectTimeoutMs?: number;
}
export declare function parseDshRelayRequest(text: string): DshTarget;
export declare function openDirectDshSocket(target: DshTarget, signal: AbortSignal, dependencies?: DirectDshDependencies): Promise<DshSocket>;
export interface DshTailnetRelayServerOptions {
    readonly host: string;
    readonly port: number;
    readonly authToken: string;
    readonly allowContainerBind?: boolean;
}
/** Container-side listener. Each reverse WebSocket serves one DSH connection. */
export declare class DshTailnetRelayServer {
    #private;
    constructor(options: DshTailnetRelayServerOptions, dependencies?: {
        readonly connectTimeoutMs?: number;
    });
    readonly dial: DshDialer;
    listen(): Promise<{
        host: string;
        port: number;
        url: string;
    }>;
    close(): Promise<void>;
}
/** Validate local host-agent settings before starting its connection loop. */
export declare function validateDshRelayClient(options: {
    host?: string;
    port: number;
    authToken: string;
}): string;
export declare function openDshRelaySlot(options: {
    host?: string;
    port: number;
    authToken: string;
}, signal: AbortSignal): Promise<DshSocket & {
    readonly closed: AbortSignal;
}>;
export {};
