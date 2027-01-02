/**
 * Cetus iroh QUIC P2P + 1-RTT channel-bound handshake (`cetus/mobile/v4`),
 * pipelined bootstrap, and in-band lease renewal contracts.
 *
 * Pure data/validators only (zero `node:*` imports) so App, Bridge, Gateway,
 * Bot Runtime, and Mac Computer Daemon share one exact contract.
 */
import { type AccountContextV2, type PlatformSigned } from "./platform.ts";
export declare const IROH_ALPN_MOBILE_V4: "cetus/mobile/v4";
export declare const IROH_ALPN_COMPUTER_V1: "cetus/computer/v1";
export declare const IROH_ALPN_BOT_DSH_V1: "cetus/bot-dsh/v1";
export declare const IROH_CHANNEL_BINDING_LABEL: "cetus/v4/channel-binding";
export declare const IROH_RELAY_PATH_PREFIX: "/iroh-relay";
export declare const IROH_QAD_DEFAULT_PORT: 7842;
/** Aligned keepalive / idle / grace / renewal budgets (replaces 75s idle disconnect). */
export declare const IROH_KEEPALIVE_INTERVAL_MS: 15000;
export declare const IROH_IDLE_TIMEOUT_MS: 300000;
export declare const IROH_BACKGROUND_GRACE_MS: 90000;
export declare const IROH_RENEW_LEAD_MS: 60000;
export declare const PLATFORM_IROH_ENDPOINTS_PATH: "/api/v1/iroh/endpoints";
export declare const PLATFORM_IROH_ALLOW_INTERNAL_PATH: "/internal/iroh/allow";
export interface IrohEndpointDescriptor {
    readonly endpointId: string;
    readonly relayUrl?: string;
    readonly directAddrs?: readonly string[];
}
export interface IrohPathInfo {
    readonly path: "direct" | "relay" | "unknown";
    readonly rttMs?: number;
    readonly remoteAddr?: string;
}
export interface IrohV4BootstrapRequest {
    readonly archivedFilter?: "hide" | "show" | "only";
    readonly includeWorkspaces?: boolean;
    readonly includeSessions?: boolean;
    readonly includePending?: boolean;
    readonly notificationCursor?: {
        readonly hostBootId: string;
        readonly seq: number;
    };
    readonly resumeSession?: {
        readonly sessionId: string;
        readonly resumeToken?: string;
    };
}
export interface IrohV4HostInfo {
    readonly hostId: string;
    readonly hostBootId: string;
    readonly bridgeVersion: string;
    readonly dshVersion?: string;
    readonly caps: readonly string[];
}
export interface IrohV4BootstrapPayload {
    readonly workspaces?: {
        readonly items: readonly unknown[];
        readonly archivedSessionIds?: readonly string[];
    } | null;
    readonly sessions?: {
        readonly items: readonly unknown[];
    } | null;
    readonly pending?: {
        readonly items: readonly unknown[];
    } | null;
    readonly notifications?: {
        readonly cursor?: unknown;
        readonly events: readonly unknown[];
        readonly reset?: boolean;
    } | null;
    readonly resume?: {
        readonly sessionId: string;
        readonly snapshot: unknown;
    } | null;
}
export type IrohV4RejectCode = "protocol/incompatible" | "auth/invalid" | "auth/expired" | "permission/denied" | "authority/unavailable";
export type IrohV4ControlFrame = {
    readonly t: "v4/hello";
    readonly authorizationSchemaVersion: 1;
    readonly bindingId: string;
    readonly capabilities: readonly string[];
    readonly lease: PlatformSigned<"business-lease">;
    readonly clientProof: string;
    readonly bootstrap?: IrohV4BootstrapRequest;
} | {
    readonly t: "v4/accepted";
    readonly context: AccountContextV2;
    readonly hostProof: string;
    readonly hostInfo: IrohV4HostInfo;
    readonly expiresAt: number;
    readonly idleTimeoutMs: number;
} | {
    readonly t: "v4/bootstrap";
    readonly payload: IrohV4BootstrapPayload;
} | {
    readonly t: "v4/renew";
    readonly lease: PlatformSigned<"business-lease">;
    readonly clientProof: string;
} | {
    readonly t: "v4/renewed";
    readonly context: AccountContextV2;
    readonly expiresAt: number;
} | {
    readonly t: "v4/rejected";
    readonly code: IrohV4RejectCode;
};
/** Standard iroh EndpointId: 32-byte Ed25519 public key encoded as 64 lowercase hex chars. */
export declare function isIrohEndpointId(value: unknown): value is string;
/** Valid custom relay URL: https:// (or loopback http:// for local tests), no creds/query/hash. */
export declare function isIrohRelayUrl(value: unknown): value is string;
export declare function isIrohDirectAddr(value: unknown): value is string;
export declare function parseIrohEndpointDescriptor(value: unknown): IrohEndpointDescriptor | null;
export declare function deriveDefaultIrohRelayUrl(platformOrigin: string): string;
export interface IrohV4ClientProofParams {
    readonly platformId: string;
    readonly origin: string;
    readonly hostId: string;
    readonly deviceId: string;
    readonly bindingId: string;
    readonly leaseId: string;
    readonly tlsBinding: string;
    readonly capabilities: readonly string[];
}
export declare function irohV4ClientProofInput(params: IrohV4ClientProofParams): string;
export interface IrohV4HostProofParams {
    readonly platformId: string;
    readonly origin: string;
    readonly hostId: string;
    readonly deviceId: string;
    readonly bindingId: string;
    readonly leaseId: string;
    readonly tlsBinding: string;
    readonly policyRevision: number;
}
export declare function irohV4HostProofInput(params: IrohV4HostProofParams): string;
export interface IrohV4RenewProofParams {
    readonly platformId: string;
    readonly origin: string;
    readonly hostId: string;
    readonly deviceId: string;
    readonly bindingId: string;
    readonly leaseId: string;
    readonly tlsBinding: string;
}
export declare function irohV4RenewProofInput(params: IrohV4RenewProofParams): string;
export declare function parseIrohV4ControlFrame(value: unknown): IrohV4ControlFrame | null;
/** Calculate recommended in-band lease renewal delay (at 75% lifetime or leadMs before expiry). */
export declare function computeLeaseRenewalDelayMs(now: number, issuedAt: number, expiresAt: number, leadMs?: 60000): number;
