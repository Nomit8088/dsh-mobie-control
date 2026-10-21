import { EventEmitter } from "node:events";
import { type TLSSocket } from "node:tls";
import { type AuthSyncBindingItem } from "@dsh-mobile/protocol";
import type { MobileTransport, TransportSocketLike } from "./transport.ts";
export declare function peerSpkiFingerprint(tlsSocket: TLSSocket): string;
export declare class VirtualRelaySocket extends EventEmitter implements TransportSocketLike {
    readonly linkId: string;
    private readonly sendToGateway;
    private readonly onCloseLink;
    readyState: number;
    bufferedAmount: number;
    constructor(linkId: string, sendToGateway: (frame: unknown) => void, onCloseLink: (linkId: string, code?: number, reason?: string) => void);
    send(data: string | Buffer, cb?: (err?: Error) => void): void;
    receiveFrame(frame: unknown): void;
    close(code?: number, reason?: string): void;
    handleRemoteClose(code?: number, reason?: string): void;
}
export interface GatewayUplinkOptions {
    gatewayUrl: string;
    gatewayPin: string;
    workerCredential?: string;
    enrollCode?: string;
    transport: MobileTransport;
    getSyncBindings: () => AuthSyncBindingItem[];
    getRevokedBindingIds?: () => string[];
    hostAuthEpoch?: () => number;
    log?: (level: "info" | "warn" | "error", message: string) => void;
}
export declare class GatewayUplinkClient {
    private readonly options;
    private ws;
    private readonly virtualSockets;
    private readonly virtualConnections;
    private pingTimer;
    private reconnectTimer;
    private isDisposed;
    private isConnected;
    private reconnectAttempt;
    private authSynced;
    private enrollConsumed;
    constructor(options: GatewayUplinkOptions);
    private log;
    start(): void;
    private connect;
    close(): void;
    isUplinkConnected(): boolean;
}
