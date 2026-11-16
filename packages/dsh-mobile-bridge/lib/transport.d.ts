import type { WebSocket } from "ws";
import { BridgeError, type ClientResFrame, type DeviceToolProgressFrame, type DeviceToolResultFrame, type DeviceControlEventFrame, type OutboundFrame, type ReqFrame, type ResFrame, type Ed25519Identity } from "@dsh-mobile/protocol";
import { type AuthenticatedDevice } from "./auth.ts";
import type { BridgeStore } from "./store.ts";
import type { TlsMaterial } from "./types.ts";
export interface TransportDeps {
    store: BridgeStore;
    hostIdentity: Ed25519Identity;
    hostId: string;
    hostName: string;
    platform: string;
    dshVersion: string;
    bridgeVersion: string;
    tls: TlsMaterial;
    caps: readonly string[];
    hostBootId: string;
    bindHost: string;
    port: number;
    adminHost: string;
    adminPort: number;
    /**
     * Bridge→mobile frame ceiling (`hello_ok.limits.maxFrameBytes`). Defaults to
     * {@link DEFAULT_LIMITS}. Callers that build payloads (session snapshots,
     * history pages) must budget against the same value, or a payload that fits
     * their assumption still aborts the connection here.
     */
    maxFrameBytes?: number;
    pairingHandler: (body: unknown, remoteIp: string, reqHost?: string) => Promise<unknown>;
}
export interface TransportCallbacks {
    onReady(connection: MobileConnection, auth: AuthenticatedDevice): void;
    onRequest(connection: MobileConnection, frame: ReqFrame): Promise<ResFrame> | ResFrame;
    onClose(connection: MobileConnection, code: number, reason: string): void;
    /** Phone reply to a bridge→phone device req (§5.12); unused ids are ignored. */
    onDeviceRes?(connection: MobileConnection, frame: ClientResFrame): void;
    /** Final outcome of one dispatched device call (§5.12). */
    onDeviceResult?(connection: MobileConnection, frame: DeviceToolResultFrame): void;
    /** Optional progress frames; dropped silently when no handler is set. */
    onDeviceProgress?(connection: MobileConnection, frame: DeviceToolProgressFrame): void;
    onDeviceControlEvent?(connection: MobileConnection, frame: DeviceControlEventFrame): void;
}
export interface TransportSocketLike {
    on(event: "message", cb: (data: WebSocket.RawData, isBinary: boolean) => void): this;
    on(event: "close", cb: (code: number, reason: Buffer | string) => void): this;
    on(event: "error", cb: (err: Error) => void): this;
    send(data: string | Buffer, cb?: (err?: Error) => void): void;
    close(code?: number, reason?: string): void;
    readonly readyState: number;
    readonly bufferedAmount?: number;
}
export declare class MobileConnection {
    readonly id: string;
    readonly remoteIp: string;
    readonly openedAt: number;
    readonly transportKind: "lan" | "relay";
    generation: number;
    negotiatedCapabilities: readonly string[];
    state: "awaiting-hello" | "ready" | "closing" | "closed";
    bindingId: string | undefined;
    deviceId: string | undefined;
    authEpoch: number | undefined;
    authLeaseExpiresAt: number | undefined;
    private challenge;
    private helloInProgress;
    private challengeTimer;
    private e2ee;
    private e2eeRequired;
    private e2eeInProgress;
    private e2eeTimer;
    private e2eeAuth;
    private e2eeContext;
    private e2eeDevicePublicKey;
    private idleTimer;
    private closedNotified;
    private pendingFrames;
    readonly transport: MobileTransport;
    private readonly socket;
    private readonly now;
    constructor(transport: MobileTransport, socket: TransportSocketLike, remoteIp: string, now: () => number, transportKind?: "lan" | "relay");
    private beginChallenge;
    private handleMessage;
    private handleHello;
    private acceptE2ee;
    private handleRequest;
    extendAuthLease(ttlMs?: number): void;
    touchIdle(): void;
    send(frame: OutboundFrame, allowPlain?: boolean): boolean;
    private sendText;
    closeWithError(error: BridgeError): void;
    close(code: number, reason: string, notify?: boolean): void;
    private handleSocketClose;
    private cleanupTimers;
    subscribeIdle(): void;
}
export declare class MobileTransport {
    readonly deps: TransportDeps;
    readonly callbacks: TransportCallbacks;
    private httpServer;
    private wss;
    private readonly connections;
    private generationCounter;
    private readonly now;
    readonly log: (level: string, message: string) => void;
    constructor(deps: TransportDeps, callbacks: TransportCallbacks, log: (level: string, message: string) => void, now?: () => number);
    get storeData(): import("./store.ts").StoreData;
    get hostIdentity(): Ed25519Identity;
    get hostId(): string;
    get hostName(): string;
    get hostBootId(): string;
    get hostDescriptor(): {
        hostId: string;
        name: string;
        platform: string;
        dshVersion: string;
        bridgeVersion: string;
    };
    get caps(): readonly string[];
    /** Effective bridge→mobile frame ceiling (config override or protocol default). */
    get maxFrameBytes(): number;
    nextGeneration(): number;
    supersede(bindingId: string, current: MobileConnection): void;
    readyConnections(): MobileConnection[];
    activeConnectionsForDevice(deviceId: string): MobileConnection[];
    activeConnectionsForBinding(bindingId: string): MobileConnection[];
    retireConnection(connection: MobileConnection): void;
    /** Reserve authenticated capacity only after proving which binding is reconnecting. */
    checkReadyCapacity(bindingId: string): void;
    registerVirtualConnection(socket: TransportSocketLike, remoteIp?: string, transportKind?: "lan" | "relay"): MobileConnection | undefined;
    private registerConnection;
    start(): Promise<{
        wsUrl: string;
        httpUrl: string;
        listenAddress: string;
        port: number;
    }>;
    private handleHttp;
    stop(): Promise<void>;
}
