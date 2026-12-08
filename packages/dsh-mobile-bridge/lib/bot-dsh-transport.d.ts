import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { WebSocket } from "ws";
import { type BotDshBridgeReply, type PlatformErrorCode, type PlatformSigned, type ReqFrame, type ResFrame } from "@dsh-mobile/protocol";
import type { PlatformAdmissionGate } from "./platform-admission.ts";
import { type Ed25519Signer } from "./platform-http.ts";
type BotDshRejectCode = PlatformErrorCode | "protocol/bad-frame";
export declare function botDshEndpointFor(mobileEndpoint: string, dnsHost?: string): string | null;
/** The node proves possession of the key in the current persisted grant. */
export declare class BotDshHandshake {
    private transcript?;
    private readonly admission;
    private readonly signer;
    constructor(admission: PlatformAdmissionGate, signer: Ed25519Signer);
    offer(raw: unknown): BotDshBridgeReply;
    hello(raw: unknown): {
        lease: PlatformSigned<"bot-dsh-lease">;
    } | {
        code: BotDshRejectCode;
    };
    recheckOffer(): import("./platform-admission.ts").BotDshAdmissionDecision | undefined;
    private rejected;
}
export interface BotDshRequestScope {
    readonly connectionId: string;
    readonly accountId: string;
    readonly nodeId: string;
    authorize(): void;
}
export interface BotDshTransportOptions {
    available(): boolean;
    createHandshake(): BotDshHandshake;
    admission: PlatformAdmissionGate;
    maxFrameBytes: number;
    onRequest(scope: BotDshRequestScope, frame: ReqFrame): Promise<ResFrame>;
    onClose(connectionId: string): void;
}
/** An independent WebSocket server on the Bridge TLS listener. */
export declare class BotDshTransport {
    private readonly wss;
    private readonly connections;
    private activeRequests;
    private stopped;
    readonly options: BotDshTransportOptions;
    constructor(options: BotDshTransportOptions);
    handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void;
    hasReadyCapacity(): boolean;
    retire(connection: BotDshConnection): void;
    recheckConnections(): void;
    acquireRequest(): boolean;
    releaseRequest(): void;
    stop(): void;
}
declare class BotDshConnection {
    readonly id: string;
    private readonly handshake;
    private lease?;
    private closing;
    private offered;
    private handshakeTimer?;
    private fenceTimer?;
    private closeTimer?;
    private readonly inFlight;
    private readonly transport;
    private readonly socket;
    constructor(transport: BotDshTransport, socket: WebSocket);
    get accepted(): boolean;
    private clearTimers;
    private close;
    shutdown(): void;
    private send;
    private reject;
    recheck(): boolean;
    private handleMessage;
    private handleHandshake;
    private dispatch;
}
export {};
