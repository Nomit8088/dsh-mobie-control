/**
 * iroh QUIC desktop stream server for Mac Computer Daemon (`cetus/computer/v1`).
 *
 * Uses the exact same ticket authentication, binary JPEG frame encoding, and
 * human-takeover input guards as `StreamServer`, but runs directly over iroh
 * QUIC P2P + domestic self-hosted Relay (no Tailscale `utun` required).
 */
import { type IrohEndpointDescriptor } from "@dsh-mobile/protocol";
import type { AuditLogger } from "./audit.ts";
import type { ControlStateMachine } from "./control-state.ts";
import type { HelperRpcClient } from "./helper-client.ts";
interface IrohNodeLike {
    readonly endpointId: string;
    localAddrs(): string[];
    sendText(connId: number, text: string): void;
    sendBinary(connId: number, data: Uint8Array): void;
    closeConnection(connId: number, code?: number, reason?: string): void;
    shutdown(): Promise<void>;
}
export interface IrohStreamServerOptions {
    readonly stateDir: string;
    readonly relayUrl?: string;
    readonly controlState: ControlStateMachine;
    readonly helper: HelperRpcClient;
    readonly displayWidth: number;
    readonly displayHeight: number;
    readonly watchFps?: number;
    readonly watchQuality?: number;
    readonly takeoverFps?: number;
    readonly takeoverQuality?: number;
    readonly authTimeoutMs?: number;
    readonly audit?: AuditLogger;
    readonly startNode?: (cfg: {
        stateDir?: string;
        relayUrl?: string;
        alpns: string[];
        keepaliveSecs: number;
        idleTimeoutSecs: number;
    }, onEvent: (ev: {
        type: string;
        connId: number;
        alpn?: string;
        text?: string;
    }) => void) => Promise<IrohNodeLike>;
}
export declare class IrohStreamServer {
    private readonly opts;
    private node;
    private readonly pending;
    private readonly clients;
    private readonly connToSession;
    private unsubFrame;
    private unsubState;
    private unsubRevoke;
    private streaming;
    constructor(opts: IrohStreamServerOptions);
    descriptor(): IrohEndpointDescriptor | null;
    start(): Promise<IrohEndpointDescriptor>;
    stop(): Promise<void>;
    private handleEvent;
    private detachConn;
    private reconcileHelperStream;
}
export {};
