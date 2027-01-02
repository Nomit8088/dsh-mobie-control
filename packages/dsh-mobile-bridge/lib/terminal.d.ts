import { type TerminalAttachArgs, type TerminalAttachValue, type TerminalCloseArgs, type TerminalCreateArgs, type TerminalCreateValue, type TerminalDetachArgs, type TerminalEnvironmentArgs, type TerminalEnvironmentValue, type TerminalEventFrame, type TerminalHandBackArgs, type TerminalHandBackValue, type TerminalInputArgs, type TerminalInputValue, type TerminalListArgs, type TerminalListValue, type TerminalRenameArgs, type TerminalResizeArgs, type TerminalResizeValue, type TerminalShellsArgs, type TerminalShellsValue } from "@dsh-mobile/protocol";
export interface HostPeerLike {
    dispose(): void | Promise<void>;
}
export interface HostConnectionLike {
    createPeer(options: {
        principal: {
            kind: "owner";
        };
        interactions: "none";
    }): HostPeerLike;
}
export interface HostTypertGatewayLike {
    invoke<T = unknown>(request: {
        namespace: string;
        method: string;
        args: Record<string, unknown>;
        peer: HostPeerLike;
        signal?: AbortSignal;
    }): Promise<T>;
    stream<T = unknown>(request: {
        namespace: string;
        method: string;
        args: Record<string, unknown>;
        uplink?: AsyncIterable<unknown>;
        peer: HostPeerLike;
        signal?: AbortSignal;
    }): Promise<AsyncIterable<T>> | AsyncIterable<T>;
}
export type HostTerminalDownlinkFrame = {
    readonly type: "snapshot";
    readonly sequence: number;
    readonly screen: string;
    readonly info: unknown;
    readonly writable: boolean;
} | {
    readonly type: "output";
    readonly sequence: number;
    readonly data: string;
} | {
    readonly type: "state";
    readonly info: unknown;
    readonly writable: boolean;
} | {
    readonly type: "ack";
    readonly sequence: number;
    readonly refusal?: "read-only" | "not-running";
};
export type HostTerminalUplinkFrame = {
    readonly type: "write";
    readonly sequence: number;
    readonly data: string;
    readonly typed?: boolean;
} | {
    readonly type: "resize";
    readonly sequence: number;
    readonly cols: number;
    readonly rows: number;
};
export interface TerminalBridgeOptions {
    getService: <T>(name: string) => T | undefined;
    getConnection?: () => unknown;
    maxFrameBytes?: number;
    coalesceMs?: number;
    log?: (level: "info" | "warn" | "error", message: string) => void;
}
export declare class TerminalBridgeService {
    private readonly getService;
    private readonly getConnection?;
    private readonly maxOutputBytes;
    private readonly maxSnapshotChunkChars;
    private readonly coalesceMs;
    private readonly log?;
    private readonly connections;
    private readonly attachmentsById;
    private stopped;
    constructor(options: TerminalBridgeOptions);
    private resolveHost;
    get available(): boolean;
    private requireHost;
    private getOrCreateConnection;
    private withTimeout;
    list(connectionId: string, args: TerminalListArgs, authorize: () => void, signal?: AbortSignal): Promise<TerminalListValue>;
    environment(connectionId: string, args: TerminalEnvironmentArgs, authorize: () => void, signal?: AbortSignal): Promise<TerminalEnvironmentValue>;
    shells(connectionId: string, args: TerminalShellsArgs, authorize: () => void, signal?: AbortSignal): Promise<TerminalShellsValue>;
    create(connectionId: string, args: TerminalCreateArgs, authorize: () => void, signal?: AbortSignal): Promise<TerminalCreateValue>;
    rename(connectionId: string, args: TerminalRenameArgs, authorize: () => void, signal?: AbortSignal): Promise<Record<string, never>>;
    close(connectionId: string, args: TerminalCloseArgs, authorize: () => void, signal?: AbortSignal): Promise<Record<string, never>>;
    handBack(connectionId: string, args: TerminalHandBackArgs, authorize: () => void, signal?: AbortSignal): Promise<TerminalHandBackValue>;
    attach(connectionId: string, args: TerminalAttachArgs, authorize: () => void, send: (frame: TerminalEventFrame) => boolean, signal?: AbortSignal): Promise<TerminalAttachValue>;
    private holdRetainStream;
    private pumpStream;
    private enqueueOutput;
    private flushOutput;
    private emitFrame;
    private teardownAttachment;
    private requireAttachment;
    detach(connectionId: string, args: TerminalDetachArgs, authorize: () => void): Record<string, never>;
    input(connectionId: string, args: TerminalInputArgs, authorize: () => void): TerminalInputValue;
    resize(connectionId: string, args: TerminalResizeArgs, authorize: () => void): TerminalResizeValue;
    recheckAll(): void;
    revokeConnection(connectionId: string): void;
    stop(): void;
    get activeAttachmentCount(): number;
}
