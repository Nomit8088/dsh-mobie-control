import { type BotActiveTurnSnapshot } from "@dsh-mobile/protocol";
import { type BotAdmissionController } from "./admission.ts";
import type { BotSandboxFs } from "./capabilities/sandbox-fs.ts";
import type { BotEngine } from "./engine/types.ts";
import type { BotLedger } from "./ledger.ts";
export interface BotWssServerOptions {
    readonly admission: BotAdmissionController;
    readonly engine: BotEngine;
    readonly ledger: BotLedger;
    readonly sandbox: BotSandboxFs;
    readonly host?: string;
    readonly port?: number;
    readonly maxFrameBytes?: number;
    readonly handshakeTimeoutMs?: number;
    readonly idleTimeoutMs?: number;
    readonly accessCheckIntervalMs?: number;
    readonly maxBufferedEventsPerTurn?: number;
    readonly maxRetainedTurnsPerUser?: number;
    readonly now?: () => number;
}
/**
 * `/bot/v1` WebSocket transport server (designed to sit behind a TLS reverse proxy
 * on loopback or bind ephemeral loopback ports for testing).
 */
export declare class BotWssServer {
    #private;
    constructor(options: BotWssServerOptions);
    get host(): string;
    get port(): number;
    get url(): string;
    get activeConnectionCount(): number;
    getActiveTurnSnapshot(botId: string, accountId: string): BotActiveTurnSnapshot | null;
    listen(): Promise<{
        host: string;
        port: number;
        url: string;
    }>;
    close(): Promise<void>;
    private userKey;
    private reqKey;
    private handleHttpRequest;
    private handleUpgrade;
    private sendFrame;
    private closeConnection;
    private attachConnection;
    /**
     * Immediately evaluates all connected clients against current admission policy.
     * Any revoked/expired connection receives `bot/access/revoked`, has in-flight streams
     * aborted, and is closed immediately.
     */
    enforcePolicyNow(): Promise<number>;
    private revokeConnection;
    private sweepConnections;
    private onClientMessage;
    private handleRpc;
    private rpcTurnSend;
    private registerTurnBuffer;
    private emitTurnEvent;
    private pumpTurnStream;
    private rpcTurnCancel;
    private rpcTurnSubscribe;
}
