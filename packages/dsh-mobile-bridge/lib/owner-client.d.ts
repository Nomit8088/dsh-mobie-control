export interface WaterfallFrame {
    type: "waterfall";
    event: string;
    eventId: string;
    agentId: string;
    request: Record<string, unknown>;
}
export type EmitFrame = {
    type: "emit";
    event: string;
    args: unknown;
};
export type CancelFrame = {
    type: "cancel";
    eventId: string;
};
export type RemoteEventOutcome = {
    kind: "result";
    value?: unknown;
} | {
    kind: "next";
} | {
    kind: "rejected";
    error: {
        name: string;
        message: string;
        code?: string;
        details?: unknown;
    };
};
export interface OwnerClientCallbacks {
    beforeStreamOpen?(): void;
    onReady(info: {
        clientId: string;
        host?: unknown;
        generation: number;
    }): void;
    onWaterfall(frame: WaterfallFrame): void;
    onCancel(eventId: string): void;
    onEmit?(frame: EmitFrame): void;
    onDisconnect?(reason: string): void;
}
export interface OwnerClientDeps {
    getOrigin(): string;
    authenticatedUrl(baseUrl: string): string;
    log(level: "info" | "warn" | "error", message: string): void;
}
export declare class OwnerEventClient {
    private readonly deps;
    private readonly callbacks;
    private socket;
    private cookie;
    private clientId;
    private streamId;
    private generation;
    private rpcSequence;
    private stopped;
    private reconnectTimer;
    private reconnectDelay;
    private connecting;
    private lastDisconnect;
    private reconnectCount;
    private lifetime;
    constructor(deps: OwnerClientDeps, callbacks: OwnerClientCallbacks);
    diagnostics(): Record<string, unknown>;
    get ready(): boolean;
    get currentClientId(): string | undefined;
    /** Connect once; failures reject. Reconnects after a previously successful start are automatic. */
    start(): Promise<void>;
    stop(): Promise<void>;
    private connect;
    private exchangeCookie;
    private openSocket;
    private handleMessage;
    private handleClose;
    private scheduleReconnect;
    /** Answer one forwarded event. HTTP ok only means the Host received the frame. */
    respond(eventId: string, outcome: RemoteEventOutcome): Promise<{
        ok: boolean;
        error?: unknown;
    }>;
}
