import { EventEmitter } from "node:events";
import { type TLSSocket } from "node:tls";
import { type AuthSyncBindingItem } from "@dsh-mobile/protocol";
import type { MobileTransport, TransportSocketLike } from "./transport.ts";
export declare function peerSpkiFingerprint(tlsSocket: TLSSocket): string;
export declare class VirtualRelaySocket extends EventEmitter implements TransportSocketLike {
    readonly linkId: string;
    private readonly sendToGateway;
    private readonly onCloseLink;
    readyState: number;
    bufferedAmount: number;
    constructor(linkId: string, sendToGateway: (frame: unknown) => void, onCloseLink: (linkId: string, code?: number, reason?: string) => void);
    send(data: string | Buffer, cb?: (err?: Error) => void): void;
    receiveFrame(frame: unknown): void;
    close(code?: number, reason?: string): void;
    handleRemoteClose(code?: number, reason?: string): void;
}
export interface GatewayUplinkOptions {
    gatewayUrl: string;
    gatewayPin: string;
    workerCredential?: string;
    enrollCode?: string;
    transport: MobileTransport;
    getSyncBindings: () => AuthSyncBindingItem[];
    getRevokedBindingIds?: () => string[];
    hostAuthEpoch?: () => number;
    log?: (level: "info" | "warn" | "error", message: string) => void;
}
export declare class GatewayUplinkClient {
    private readonly options;
    private ws;
    private readonly virtualSockets;
    private readonly virtualConnections;
    private pingTimer;
    private reconnectTimer;
    private isDisposed;
    private isConnected;
    private reconnectAttempt;
    private authSynced;
    private enrollConsumed;
    private connectedAt;
    private lastCloseAt;
    private lastError;
    constructor(options: GatewayUplinkOptions);
    private log;
    start(): void;
    private connect;
    close(): void;
    /**
     * Compose the current binding snapshot for the gateway. Shared by the
     * handshake reply (a gateway-initiated `auth/sync req`) and by pushes after a
     * local change, so both paths can never drift apart.
     */
    private buildSyncFrame;
    /**
     * Send the current binding snapshot. The gateway's `auth/sync res` handler is
     * stateless — it registers/upserts whatever it is given and revokes whatever
     * is listed — so sending it outside the handshake is valid.
     */
    private sendSync;
    /**
     * Push a fresh binding snapshot after the durable binding set changed: a phone
     * claimed a pairing code, or a binding/device was revoked.
     *
     * The gateway asks for `auth/sync` exactly once per uplink handshake, so
     * without this a binding created while the uplink stays connected would remain
     * unknown to the gateway and every relay dial would fail with
     * `unknown-binding` until the uplink happened to reconnect.
     *
     * Safe to call at any time: when the uplink is down, or the handshake's
     * `auth/sync req` has not arrived yet, the next handshake sends a full
     * snapshot anyway, so there is nothing to push.
     */
    notifyBindingsChanged(): void;
    isUplinkConnected(): boolean;
    /**
     * Operator-facing uplink state for the bridge admin surface. Never includes
     * the worker credential; the gateway URL and pin are already public in the
     * pairing QR.
     */
    status(): {
        url: string;
        connected: boolean;
        authSynced: boolean;
        reconnectAttempt: number;
        lastError: string | null;
        connectedAt: number | null;
        lastCloseAt: number | null;
        activeLinks: number;
    };
}
