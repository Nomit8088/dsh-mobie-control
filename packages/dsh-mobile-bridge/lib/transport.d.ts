import type { WebSocket } from "ws";
import { BridgeError, type ClientResFrame, type DeviceToolProgressFrame, type DeviceToolResultFrame, type DeviceControlEventFrame, type OutboundFrame, type ReqFrame, type ResFrame, type Ed25519Identity } from "@dsh-mobile/protocol";
import { type AuthenticatedDevice } from "./auth.ts";
import type { BridgeStore } from "./store.ts";
import type { TlsMaterial } from "./types.ts";
import type { PlatformHandshakeSession } from "./platform-handshake.ts";
import type { PlatformAdmissionGate, PlatformConnectionAuthorization } from "./platform-admission.ts";
import type { AccountContextV2, Principal } from "@dsh-mobile/protocol";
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
    /**
     * Bridge→mobile frame ceiling (`hello_ok.limits.maxFrameBytes`). Defaults to
     * {@link DEFAULT_LIMITS}. Callers that build payloads (session snapshots,
     * history pages) must budget against the same value, or a payload that fits
     * their assumption still aborts the connection here.
     */
    maxFrameBytes?: number;
    /** Present only when the platform business plane is configured. */
    platformTransport?: PlatformTransportOptions;
    /**
     * True when a platform origin/platform id is explicitly configured. In that
     * mode the legacy mobile/v2 handshake (no platform principal) is refused so it
     * cannot become a business-access bypass; only mobile/v3 is accepted.
     */
    platformRequired?: boolean;
    /**
     * Live availability probe for the platform business plane. When it returns
     * false, `/mobile/v3` upgrades are refused (fail closed). Defaults to
     * "platformTransport is wired" when omitted.
     */
    isPlatformAvailable?: () => boolean;
    /** Optional diagnostic reason when `isPlatformAvailable()` returns false. */
    platformUnavailableReason?: () => string;
    /** Optional best-effort recovery trigger on rejected `/mobile/v3` upgrade. */
    onPlatformUnavailableUpgrade?: () => void;
}
/** Result of deciding how to route an inbound WebSocket upgrade path. */
export type TransportUpgrade = {
    action: "v2";
} | {
    action: "v3";
} | {
    action: "reject";
    reason: string;
    status?: 404 | 503;
};
/**
 * Pure, side-effect-free upgrade routing. Kept separate from the listener so the
 * fail-closed rules are unit-testable:
 *   - `/mobile/v3` is served only when the platform transport is wired; otherwise
 *     rejected (business plane not configured/failed).
 *   - `/mobile/v2` is rejected whenever the platform plane is explicitly
 *     configured, because that legacy handshake carries no platform principal and
 *     must never grant business access in platform mode.
 *   - every other path is rejected.
 *
 * `rawTarget` is the RAW HTTP request target (`request.url`), matched EXACTLY.
 * We deliberately do NOT run it through `new URL(..., base).pathname`: that
 * normalizes `/mobile/v3?x=1`, `/mobile/v3/`, `/%2e/mobile/v3` or
 * `/foo/../mobile/v3` down to `/mobile/v3` and would smuggle an upgrade past the
 * exact-route decision. Only a byte-exact `/mobile/v3` (or `/mobile/v2`) is a
 * candidate; any query/fragment/normalized variant is rejected.
 */
export declare function decideTransportUpgrade(rawTarget: string, platformRequired: boolean, platformAvailable: boolean): TransportUpgrade;
export interface TransportCallbacks {
    onReady(connection: MobileConnection, auth: AuthenticatedDevice): void;
    onRequest(connection: MobileConnection, frame: ReqFrame): Promise<ResFrame> | ResFrame;
    onClose(connection: MobileConnection, code: number, reason: string): void;
    /** Fired after a mobile/v3 platform handshake fully verifies and admits the principal. */
    onPlatformReady?(connection: MobileConnection, principal: Principal, context: AccountContextV2): void;
    /** Optional synchronous principal/policy fence, after the local binding check. */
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
    /** True when this connection is a mobile/v3 platform business connection. */
    readonly platformMode: boolean;
    /** The verified platform principal once the business handshake is accepted. */
    platformPrincipal: Principal | undefined;
    platformContext: AccountContextV2 | undefined;
    /** The full admission authorization (principal + binding + deadlines) captured at accept. */
    platformAuthorization: PlatformConnectionAuthorization | undefined;
    private platformSession;
    private challenge;
    private helloInProgress;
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
    constructor(transport: MobileTransport, socket: TransportSocketLike, remoteIp: string, now: () => number, transportKind?: "tailnet", platform?: boolean);
    private beginChallenge;
    private handleMessage;
    private handleHello;
    private sendPlatformFrame;
    private handlePlatformMessage;
    /**
     * Promote a verified platform handshake to a ready business connection.
     * Returns false (and leaves the connection un-ready) when the local durable
     * binding is missing, revoked, or does not belong to the same device — the
     * caller must then reject, never accept.
     */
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
    registerConnection(socket: TransportSocketLike, remoteIp: string, platform?: boolean): MobileConnection | undefined;
    start(): Promise<{
        wsUrl: string;
        httpUrl: string;
        listenAddress: string;
        port: number;
    }>;
    stop(): Promise<void>;
}
