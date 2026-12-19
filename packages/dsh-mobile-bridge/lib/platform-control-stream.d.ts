import { type PlatformHttpTransport, type PlatformIdentityFields, type PlatformProofKey } from './platform-http.ts';
import type { WireControlPoll } from './platform-control.ts';
/** Owned by a single control client. No speculative parallel polls or replay of ACKs. */
export declare class ControlStream {
    private ws?;
    private seq;
    private negotiated;
    private retryAt;
    private readonly stop;
    private fallbacks;
    private lastFailure?;
    private lastReplyAt?;
    get diagnostics(): {
        negotiated: boolean;
        connected: boolean;
        fallbacks: number;
        lastFailure: "timeout" | "upgrade" | "read" | undefined;
        lastReplyAgeMs: number | null;
        cooldownMs: number;
    };
    private disconnect;
    close(): void;
    private open;
    private read;
    poll(transport: PlatformHttpTransport, signer: PlatformProofKey, identity: PlatformIdentityFields, afterCursor: number, reconcileOperationIds: string[], waitMs: number): Promise<WireControlPoll>;
}
