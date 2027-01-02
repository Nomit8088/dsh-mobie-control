import { type IrohEndpointDescriptor } from "@dsh-mobile/protocol";
import type { DshSocket } from "./dsh-transport.ts";
interface IrohNodeLike {
    readonly endpointId: string;
    connect(remoteEndpointId: string, alpn: string, options?: {
        relayUrl?: string;
        directAddrs?: string[];
    }): Promise<{
        connId: number;
        remoteEndpointId: string;
    }>;
    sendText(connId: number, text: string): void;
    closeConnection(connId: number, code?: number, reason?: string): void;
    shutdown(): Promise<void>;
}
export interface IrohDshDialerOptions {
    readonly stateDir?: string;
    readonly relayUrl?: string;
    readonly startNode?: (cfg: {
        stateDir?: string;
        relayUrl?: string;
        alpns: string[];
        keepaliveSecs: number;
        idleTimeoutSecs: number;
    }, onEvent: (ev: {
        type: string;
        connId: number;
        text?: string;
        reason?: string;
    }) => void) => Promise<IrohNodeLike>;
}
export declare class IrohDshDialerPool {
    private readonly opts;
    private node;
    private readonly listeners;
    constructor(opts?: IrohDshDialerOptions);
    ensureStarted(): Promise<IrohNodeLike>;
    dial(target: IrohEndpointDescriptor, signal: AbortSignal): Promise<DshSocket>;
    shutdown(): Promise<void>;
}
export {};
