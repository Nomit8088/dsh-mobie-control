/**
 * 1-RTT channel-bound `cetus/mobile/v4` handshake & in-band lease renewal
 * over iroh QUIC connections.
 *
 * Security invariants preserved identically to mobile/v3:
 *  1. Client Ed25519 signature (`clientProof`) is bound to the live QUIC
 *     TLS 1.3 RFC 5705 channel binding (`tlsBinding`), preventing replay
 *     across connections without an extra challenge RTT.
 *  2. Signed BusinessLease is verified against PlatformTrustStore + live
 *     AuthorityStore policy before any hostInfo or bootstrap data is sent.
 *  3. Host Ed25519 signature (`hostProof`) binds policyRevision + tlsBinding
 *     so the App cryptographically verifies the host before accepting state.
 *  4. In-band `v4/renew` verifies a fresh signed lease + clientProof bound to
 *     the same bindingId/subject/tlsBinding and updates authorization in-place
 *     with ZERO socket disconnect.
 */
import { type AccountContextV2, type IrohV4BootstrapRequest, type IrohV4ControlFrame, type IrohV4HostInfo, type IrohV4RejectCode, type Principal } from "@dsh-mobile/protocol";
import type { PlatformConnectionAuthorization } from "./platform-admission.ts";
import { type LocalBinding, type PlatformHandshakeDeps } from "./platform-handshake.ts";
export type IrohV4HelloOutcome = {
    readonly ok: true;
    readonly acceptedFrame: Extract<IrohV4ControlFrame, {
        t: "v4/accepted";
    }>;
    readonly principal: Principal;
    readonly context: AccountContextV2;
    readonly authorization: PlatformConnectionAuthorization;
    readonly binding: LocalBinding;
    readonly negotiatedCapabilities: readonly string[];
    readonly bootstrap?: IrohV4BootstrapRequest;
} | {
    readonly ok: false;
    readonly code: IrohV4RejectCode;
    readonly rejectedFrame: Extract<IrohV4ControlFrame, {
        t: "v4/rejected";
    }>;
};
export type IrohV4RenewOutcome = {
    readonly ok: true;
    readonly renewedFrame: Extract<IrohV4ControlFrame, {
        t: "v4/renewed";
    }>;
    readonly principal: Principal;
    readonly context: AccountContextV2;
    readonly authorization: PlatformConnectionAuthorization;
} | {
    readonly ok: false;
    readonly code: IrohV4RejectCode;
    readonly rejectedFrame: Extract<IrohV4ControlFrame, {
        t: "v4/rejected";
    }>;
};
export declare function authenticateIrohV4Hello(deps: PlatformHandshakeDeps, rawFrame: unknown, tlsBinding: string, buildHostInfo: (context: AccountContextV2) => IrohV4HostInfo): IrohV4HelloOutcome;
export declare function renewIrohV4Session(deps: PlatformHandshakeDeps, rawFrame: unknown, current: {
    readonly binding: LocalBinding;
    readonly principal: Principal;
    readonly tlsBinding: string;
}): IrohV4RenewOutcome;
