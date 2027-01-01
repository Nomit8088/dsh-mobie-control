import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { WebSocket } from "ws";
import { type BotTaskSignedLease, type BotTaskChallenge, type BotDshAuthEpoch, type BotDshBridgeReply, type DshDispatchChangedEvent, type PlatformErrorCode, type PlatformSigned, type ReqFrame, type ResFrame } from "@dsh-mobile/protocol";
import type { PlatformAdmissionGate } from "./platform-admission.ts";
import { type Ed25519Signer } from "./platform-http.ts";
import { type BindChannel, type BindRefusalChallenge } from "@dsh-mobile/protocol/task-journal";
type BotLease = PlatformSigned<"bot-dsh-lease"> | BotTaskSignedLease;
type BotDshRejectCode = PlatformErrorCode | "protocol/bad-frame";
export declare function botDshEndpointFor(mobileEndpoint: string, dnsHost?: string): string | null;
/** The node proves possession of the key in the current persisted grant. */
export declare class BotDshHandshake {
    private transcript?;
    observeScope?: string;
    timelineScope?: string;
    knowledgeScope?: string;
    configScope?: string;
    configLease?: PlatformSigned<"bot-dsh-config-lease">;
    configMandatory: boolean;
    private readonly admission;
    private readonly signer;
    private readonly expectedRoute?;
    readonly tasks: boolean;
    readonly taskWrites: boolean;
    /** Host side of the optional bind refusal capability. Off unless the task writer itself can decide. */
    readonly bindRefusal: boolean;
    /** Wire version this connection negotiated; 3 only with an authenticated v3 offer and host support. */
    version: 2 | 3;
    /** Present only after a complete v3 hello; never derived from a request or reply body. */
    channel: BindChannel | undefined;
    constructor(admission: PlatformAdmissionGate, signer: Ed25519Signer, tasks?: boolean, taskWrites?: boolean, bindRefusal?: boolean, expectedRoute?: "ordinary" | "personal");
    private checkOfferAdmission;
    offer(raw: unknown, allowObserve?: boolean, allowConfig?: boolean, allowKnowledge?: boolean, allowTimeline?: boolean): BotDshBridgeReply | BotTaskChallenge | BindRefusalChallenge;
    hello(raw: unknown): {
        lease: BotLease;
        configLease?: PlatformSigned<"bot-dsh-config-lease">;
        ordinaryDigest?: string;
    } | {
        code: BotDshRejectCode;
    };
    recheckOffer(): import("./platform-admission.ts").BotDshAdmissionDecision | undefined;
    private rejected;
}
export interface BotDshRequestScope {
    readonly observeScope?: string;
    readonly workObserveClient?: boolean;
    readonly workDetailClient?: boolean;
    readonly timelineScope?: string;
    readonly knowledgeScope?: string;
    readonly configScope?: string;
    readonly configLease?: PlatformSigned<"bot-dsh-config-lease">;
    readonly configMandatory?: boolean;
    readonly dispatchWatchClient?: boolean;
    readonly taskWrites: boolean;
    readonly taskLease?: BotTaskSignedLease;
    /** Negotiated on this exact connection; only task writers with a pre-create decision receive one. */
    readonly bindChannel?: BindChannel;
    readonly connectionId: string;
    readonly accountId: string;
    readonly nodeId: string;
    readonly hostId?: string;
    readonly grantEpoch?: number;
    readonly timelineLeaseId?: string;
    readonly timelineAuthEpoch?: BotDshAuthEpoch;
    readonly timelinePolicyRevision?: number;
    authorize(): void;
    /** Trusted wall clock from the admission gate's time anchor (throws fail-closed when untrusted). */
    trustedNow?(): number;
    /** Remaining ms on the lesser of lease.expiresAt and policy.expiresAt from admission recheck. */
    leaseRemainingMs?(): number;
}
export interface BotDshTransportOptions {
    readonly allowObserve?: boolean;
    readonly timelineAvailable?: () => boolean;
    readonly allowConfig?: boolean;
    readonly allowKnowledge?: boolean;
    /** Advertise and allow zero-content `dispatch/watch` event hints on config sockets. */
    readonly allowDispatchWatch?: boolean;
    /** True only when the Bot Runtime advertised `x-cetus-dispatch-watch: dispatch/watch-v1` on upgrade. */
    readonly dispatchWatchClient?: boolean;
    /** Upgrade hint only. The signed paired offer must still match the handshake's expected route. */
    readonly configRoute?: "ordinary" | "personal";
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
    get busy(): boolean;
    retire(connection: BotDshConnection): void;
    recheckConnections(): void;
    /** Send a zero-content `dispatch/changed` event strictly to a live authorized config socket. */
    sendDispatchEvent(connectionId: string, event: DshDispatchChangedEvent): boolean;
    acquireRequest(): boolean;
    releaseRequest(): void;
    stop(): void;
}
declare class BotDshConnection {
    readonly id: string;
    private readonly handshake;
    private lease?;
    private configLease?;
    private ordinaryDigest?;
    private bindChannel?;
    private closing;
    private offered;
    private handshakeTimer?;
    private fenceTimer?;
    private closeTimer?;
    private readonly inFlight;
    private readonly transport;
    private readonly socket;
    private readonly dispatchWatchClient;
    private readonly workObserveClient;
    private readonly workDetailClient;
    constructor(transport: BotDshTransport, socket: WebSocket, dispatchWatchClient?: boolean, workObserveClient?: boolean, workDetailClient?: boolean);
    get accepted(): boolean;
    sendDispatchEvent(event: DshDispatchChangedEvent): boolean;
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
