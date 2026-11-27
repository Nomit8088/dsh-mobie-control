import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import type { WebSocket } from "ws";
import { BridgeError, type ClientResFrame, type DeviceToolProgressFrame, type DeviceToolResultFrame, type DeviceControlEventFrame, type OutboundFrame, type ReqFrame, type ResFrame, type Ed25519Identity, type AccountContextV2, type Principal } from "@dsh-mobile/protocol";
import type { BridgeStore } from "./store.ts";
import type { TlsMaterial } from "./types.ts";
import type { PlatformHandshakeSession } from "./platform-handshake.ts";
import type { PlatformAdmissionGate, PlatformConnectionAuthorization } from "./platform-admission.ts";
/** Optional platform (mobile/v3) business-transport wiring. Absent ⇒ /mobile/v3 404s. */
export interface PlatformTransportOptions {
    /** Platform HTTPS origin the handshake challenges are bound to. */
    origin: string;
    /** Fresh per-connection handshake session factory. */
    createSession: () => PlatformHandshakeSession;
    /** Instance admission gate shared with the request dispatcher. */
    admission: PlatformAdmissionGate;
    /** Object-fenced optional capabilities, selected from the active host composition. */
    capabilities?: (context: AccountContextV2) => readonly string[];
}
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
    /** Bridge→mobile frame ceiling (`limits.maxFrameBytes`). Defaults to {@link DEFAULT_LIMITS}. */
    maxFrameBytes?: number;
    /** Present only when the platform business plane is configured. */
    platformTransport?: PlatformTransportOptions;
    /** True when a platform origin/platform id is configured (503 vs 404 when temporarily unavailable). */
    platformRequired?: boolean;
    /** Live availability probe for the platform business plane. */
    isPlatformAvailable?: () => boolean;
    /** Optional diagnostic reason when `isPlatformAvailable()` returns false. */
    platformUnavailableReason?: () => string;
    /** Optional best-effort recovery trigger on rejected `/mobile/v3` upgrade. */
    onPlatformUnavailableUpgrade?: () => void;
    /** Optional authenticated dev-preview HTTP reverse-proxy handler under `/mobile/v3/dev-preview/*`. */
    devPreviewHttp?: (request: IncomingMessage, response: ServerResponse) => boolean;
    /** Optional authenticated dev-preview WebSocket upgrade handler under `/mobile/v3/dev-preview/*`. */
    devPreviewUpgrade?: (request: IncomingMessage, socket: Duplex, head: Buffer) => boolean;
}
/** Result of deciding how to route an inbound WebSocket upgrade path. */
export type TransportUpgrade = {
    action: "v3";
} | {
    action: "reject";
    reason: string;
    status?: 404 | 503;
};
/**
 * Pure, side-effect-free upgrade routing. Matches `rawTarget` byte-exactly
 * (no `new URL` normalization) and accepts only `/mobile/v3` when available.
 */
export declare function decideTransportUpgrade(rawTarget: string, platformRequired: boolean, platformAvailable: boolean): TransportUpgrade;
export interface TransportCallbacks {
    onRequest(connection: MobileConnection, frame: ReqFrame): Promise<ResFrame> | ResFrame;
    onClose(connection: MobileConnection, code: number, reason: string): void;
    /** Fired after a mobile/v3 platform handshake fully verifies and admits the principal. */
    onPlatformReady?(connection: MobileConnection, principal: Principal, context: AccountContextV2): void;
    /** Optional synchronous principal/policy fence. */
    authorizePublication?(connection: MobileConnection): void;
    /** Last object check in the same turn that writes an RPC response. */
    authorizeResponse?(connection: MobileConnection, request: ReqFrame): void;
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
    readonly transportKind: "tailnet";
    generation: number;
    negotiatedCapabilities: readonly string[];
    state: "awaiting-hello" | "ready" | "closing" | "closed";
    bindingId: string | undefined;
    deviceId: string | undefined;
    authEpoch: number | undefined;
    /** Always true for mobile/v3 platform business connections. */
    readonly platformMode: true;
    /** The verified platform principal once the business handshake is accepted. */
    platformPrincipal: Principal | undefined;
    platformContext: AccountContextV2 | undefined;
    /** The full admission authorization (principal + binding + deadlines) captured at accept. */
    platformAuthorization: PlatformConnectionAuthorization | undefined;
    private platformSession;
    private challengeTimer;
    private idleTimer;
    private closedNotified;
    private pendingFrames;
    private publicationScope;
    private readonly lifetime;
    /** Aborted when this socket leaves the authenticated generation. */
    get signal(): AbortSignal;
    readonly transport: MobileTransport;
    private readonly socket;
    private readonly now;
    constructor(transport: MobileTransport, socket: TransportSocketLike, remoteIp: string, now: () => number, transportKind?: "tailnet");
    private handleMessage;
    private sendPlatformFrame;
    private handlePlatformMessage;
    /** Promote a verified platform handshake to a ready business connection. */
    private acceptPlatform;
    private handleRequest;
    /** Capture the initiating identity for asynchronous work and publication. */
    capturePublicationGuard(): () => void;
    touchIdle(): void;
    send(frame: OutboundFrame): boolean;
    private sendControl;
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
    private lastUnavailableLogAt;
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
    registerConnection(socket: TransportSocketLike, remoteIp: string): MobileConnection | undefined;
    start(): Promise<{
        wsUrl: string;
        httpUrl: string;
        listenAddress: string;
        port: number;
    }>;
    stop(): Promise<void>;
}
