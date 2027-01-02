/**
 * Bridge-side iroh QUIC transport (`cetus/mobile/v4`).
 *
 * Replaces Tailnet WSS with native QUIC P2P + domestic self-hosted iroh-relay:
 *  - 1-RTT channel-bound auth (`v4/hello` -> `v4/accepted` with embedded `hostInfo`)
 *  - Pipelined server-side concurrent `v4/bootstrap` (sessions + workspaces + pending + notify)
 *  - In-band `v4/renew` -> `v4/renewed` (zero disconnect on lease rotation)
 *  - 300s idle timeout + native 15s QUIC keepalive
 *  - Reuses existing Bridge `onRequest` / `sendFrame` / `MobileConnection`-compatible shape
 */
import { type AccountContextV2, type IrohEndpointDescriptor, type IrohV4HostInfo, type OutboundFrame, type Principal, type ReqFrame, type ResFrame } from "@dsh-mobile/protocol";
import type { PlatformAdmissionGate, PlatformConnectionAuthorization } from "./platform-admission.ts";
import type { LocalBinding, PlatformHandshakeDeps } from "./platform-handshake.ts";
export interface IrohNodeLike {
    readonly endpointId: string;
    localAddrs(): string[];
    waitOnline(timeoutMs?: number): Promise<void>;
    sendText(connId: number, text: string): void;
    closeConnection(connId: number, code?: number, reason?: string): void;
    shutdown(): Promise<void>;
}
export interface IrohBridgeConnection {
    readonly id: string;
    readonly connId: number;
    readonly remoteEndpointId: string;
    readonly tlsBinding: string;
    readonly transportKind: "iroh";
    readonly openedAt: number;
    generation: number;
    state: "awaiting-hello" | "ready" | "closing" | "closed";
    bindingId: string | undefined;
    deviceId: string | undefined;
    authEpoch: number | undefined;
    negotiatedCapabilities: readonly string[];
    platformPrincipal: Principal | undefined;
    platformContext: AccountContextV2 | undefined;
    platformAuthorization: PlatformConnectionAuthorization | undefined;
    localBinding: LocalBinding | undefined;
    sendFrame(frame: OutboundFrame): boolean;
    sendRawJson(obj: unknown): boolean;
    close(code: number, reason: string): void;
    isAlive(): boolean;
}
export interface IrohTransportDeps {
    stateDir: string;
    relayUrl?: string;
    relayQuicPort?: number;
    handshakeDeps: () => PlatformHandshakeDeps;
    admission: PlatformAdmissionGate;
    isPlatformAvailable: () => boolean;
    buildHostInfo: (context: AccountContextV2) => IrohV4HostInfo;
    onRequest: (connection: IrohBridgeConnection, frame: ReqFrame) => Promise<ResFrame> | ResFrame;
    onReady?: (connection: IrohBridgeConnection, principal: Principal, context: AccountContextV2) => void;
    onClose?: (connection: IrohBridgeConnection, code: number, reason: string) => void;
    /** Optional custom factory for isolated unit/integration tests. */
    startNode?: (config: {
        stateDir?: string;
        relayUrl?: string;
        relayQuicPort?: number;
        alpns: string[];
        keepaliveSecs: number;
        idleTimeoutSecs: number;
    }, onEvent: (ev: {
        type: string;
        connId: number;
        remoteEndpointId?: string;
        alpn?: string;
        tlsBinding?: string;
        text?: string;
        code?: number;
        reason?: string;
    }) => void) => Promise<IrohNodeLike>;
    log?: (level: "info" | "warn" | "error", msg: string) => void;
}
export declare class IrohMobileTransport {
    private readonly deps;
    private node;
    private readonly byConnId;
    private readonly byBinding;
    private relayUrl;
    constructor(deps: IrohTransportDeps);
    get endpointId(): string | undefined;
    descriptor(): IrohEndpointDescriptor | null;
    start(): Promise<IrohEndpointDescriptor>;
    stop(): Promise<void>;
    /** Re-verify all active connections after a policy update / revocation from Gateway. */
    recheckConnections(): void;
    activeConnections(): IrohBridgeConnection[];
    private handleEvent;
    private registerIncoming;
    private resetIdle;
    private cleanup;
    private handleText;
    private runBootstrap;
}
