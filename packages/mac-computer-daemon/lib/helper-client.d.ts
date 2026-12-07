import { type BinaryVideoFrame, type BlockedAppRule, type HelperCaptureResult, type HelperStatusSnapshot, type KeyboardActionParams, type MouseActionParams } from "./types.ts";
export interface SensitiveAppMatch {
    readonly blocked: boolean;
    readonly app?: string;
    readonly bundleId?: string;
    readonly reason?: string;
}
export declare class SensitiveAppPolicy {
    private readonly rules;
    constructor(rules?: readonly BlockedAppRule[]);
    matchApp(target: {
        bundleId?: string | null;
        appName?: string | null;
        title?: string | null;
    }): SensitiveAppMatch;
    /**
     * Check whether a sensitive app is currently frontmost OR visible on the Bot display.
     * Per docs/bot/mac-computer.md §4.2: blocks Bot automated observe and mouse/keyboard injection.
     */
    checkStatus(status: HelperStatusSnapshot): SensitiveAppMatch;
    assertAllowedTarget(target: {
        bundleId?: string | null;
        appName?: string | null;
        title?: string | null;
    }): void;
    assertStatusAllowed(status: HelperStatusSnapshot): void;
}
export interface HelperRpcClient {
    readonly isConnected: boolean;
    start(): Promise<void>;
    stop(): Promise<void>;
    onFrame(listener: (frame: BinaryVideoFrame) => void): () => void;
    getStatus(): Promise<HelperStatusSnapshot>;
    captureFrame(quality?: number): Promise<HelperCaptureResult>;
    startStream(fps: number, quality: number): Promise<{
        ok: boolean;
        fps: number;
        width: number;
        height: number;
    }>;
    updateStream(fps: number, quality: number): Promise<{
        ok: boolean;
        fps: number;
        width: number;
        height: number;
    }>;
    requestKeyframe(): Promise<{
        ok: boolean;
        byteLength: number;
    }>;
    stopStream(): Promise<{
        ok: boolean;
    }>;
    mouse(params: MouseActionParams): Promise<Record<string, unknown>>;
    keyboard(params: KeyboardActionParams): Promise<Record<string, unknown>>;
    releaseModifiers(): Promise<{
        ok: boolean;
        releasedModifiers: number;
    }>;
    openApp(params: {
        appName?: string;
        bundleId?: string;
        url?: string;
        moveToBotDisplay?: boolean;
    }): Promise<Record<string, unknown>>;
}
export interface HelperClientOptions {
    readonly helperAppPath: string;
    readonly socketPath: string;
    readonly primaryWidth?: number;
    readonly primaryHeight?: number;
    readonly botWidth?: number;
    readonly botHeight?: number;
    readonly rpcTimeoutMs?: number;
    readonly connectTimeoutMs?: number;
    readonly autoLaunch?: boolean;
    readonly autoRestart?: boolean;
    readonly createVirtualDisplays?: boolean;
    readonly onConnectionChange?: (connected: boolean) => void;
}
/**
 * Pure parser for the mixed NDJSON + raw binary frame Unix socket stream.
 * Exported for unit testing across arbitrary chunk boundaries.
 */
export declare class HelperStreamParser {
    private buffer;
    private readonly onJson;
    private readonly onFrame;
    constructor(callbacks: {
        onJson: (obj: Record<string, unknown>) => void;
        onFrame: (frame: BinaryVideoFrame) => void;
    });
    reset(): void;
    push(chunk: Buffer): void;
}
export declare class HelperClient implements HelperRpcClient {
    private readonly options;
    private readonly onConnectionChange?;
    private socket;
    private running;
    private connected;
    private helperPid;
    private nextRpcId;
    private readonly pending;
    private readonly frameListeners;
    private reconnectTimer;
    private reconnectAttempt;
    private readonly parser;
    constructor(options: HelperClientOptions);
    get isConnected(): boolean;
    onFrame(listener: (frame: BinaryVideoFrame) => void): () => void;
    start(): Promise<void>;
    stop(): Promise<void>;
    private launchHelperApp;
    private waitForSocketConnect;
    private tryConnectOnce;
    private attachSocket;
    private closeSocket;
    private scheduleReconnect;
    private refreshPid;
    private handleJsonMessage;
    call<T>(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
    getStatus(): Promise<HelperStatusSnapshot>;
    captureFrame(quality?: number): Promise<HelperCaptureResult>;
    startStream(fps: number, quality: number): Promise<{
        ok: boolean;
        fps: number;
        width: number;
        height: number;
    }>;
    updateStream(fps: number, quality: number): Promise<{
        ok: boolean;
        fps: number;
        width: number;
        height: number;
    }>;
    requestKeyframe(): Promise<{
        ok: boolean;
        byteLength: number;
    }>;
    stopStream(): Promise<{
        ok: boolean;
    }>;
    mouse(params: MouseActionParams): Promise<Record<string, unknown>>;
    keyboard(params: KeyboardActionParams): Promise<Record<string, unknown>>;
    releaseModifiers(): Promise<{
        ok: boolean;
        releasedModifiers: number;
    }>;
    openApp(params: {
        appName?: string;
        bundleId?: string;
        url?: string;
        moveToBotDisplay?: boolean;
    }): Promise<Record<string, unknown>>;
}
