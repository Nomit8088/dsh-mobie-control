import type { AuditLogger } from "./audit.ts";
import type { ControlStateMachine } from "./control-state.ts";
import type { HelperRpcClient } from "./helper-client.ts";
import { type BinaryVideoFrame, type TlsMaterial } from "./types.ts";
export declare const STREAM_PATH = "/computer/v1/stream";
export declare const VIDEO_FRAME_TYPE = 1;
export declare const VIDEO_FRAME_HEADER_BYTES = 17;
export declare function encodeStreamVideoFrame(frame: BinaryVideoFrame): Buffer;
export declare function decodeStreamVideoFrame(packet: Buffer): BinaryVideoFrame;
export interface StreamServerOptions {
    readonly bindHost: string;
    readonly port: number;
    readonly tls: TlsMaterial;
    readonly controlState: ControlStateMachine;
    readonly helper: HelperRpcClient;
    readonly displayWidth: number;
    readonly displayHeight: number;
    readonly watchFps?: number;
    readonly watchQuality?: number;
    readonly takeoverFps?: number;
    readonly takeoverQuality?: number;
    readonly maxFrameBytes?: number;
    readonly maxBufferedBytes?: number;
    readonly authTimeoutMs?: number;
    readonly audit?: AuditLogger;
    /** Test-only flag permitting 127.0.0.1 bind (still rejects 0.0.0.0, ::, LAN IPs). */
    readonly allowTestLoopback?: boolean;
}
export declare class StreamServer {
    private readonly bindHost;
    private readonly requestedPort;
    private readonly tls;
    private readonly controlState;
    private readonly helper;
    private readonly displayWidth;
    private readonly displayHeight;
    private readonly watchFps;
    private readonly watchQuality;
    private readonly takeoverFps;
    private readonly takeoverQuality;
    private readonly maxFrameBytes;
    private readonly maxBufferedBytes;
    private readonly authTimeoutMs;
    private readonly audit?;
    private httpsServer;
    private wss;
    private boundPort;
    private readonly clients;
    private readonly pendingSockets;
    private helperStreaming;
    private unsubFrame;
    private unsubState;
    private unsubRevoke;
    droppedInputsCount: number;
    droppedFramesCount: number;
    broadcastFramesCount: number;
    constructor(options: StreamServerOptions);
    get host(): string;
    get port(): number;
    get tailnetUrl(): string;
    get activeClientCount(): number;
    start(): Promise<{
        host: string;
        port: number;
        tailnetUrl: string;
    }>;
    stop(): Promise<void>;
    private targetStreamProfile;
    private ensureHelperStreamRunning;
    private stopHelperStreamIfIdle;
    private handleConnection;
    private handleClientMessage;
    /** Broadcast a binary video frame to all authenticated viewers with size and backpressure guards. */
    broadcastFrame(frame: BinaryVideoFrame): boolean;
    private handleModeChange;
    private revokeSessions;
    private broadcastJson;
    private sendJson;
}
