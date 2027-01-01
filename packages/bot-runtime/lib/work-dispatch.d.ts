import { type BotAuthenticatedSession } from './admission.ts';
import { type StoredIntent, type StoredOrigin, type StoredPreview } from './dispatch-config-ledger.ts';
import type { DispatchConfigServiceDeps } from './dispatch-config-service.ts';
import type { WorkSource } from './work-read.ts';
export type DispatchWorkEntry = {
    intent: StoredIntent;
    entry: StoredPreview;
    origin: StoredOrigin;
    runningPeers?: StoredIntent[];
};
export declare const dispatchEvidenceRef: (attempt: string, run: string, header: number) => string;
export declare const dispatchWorkLabel: (instruction: string) => string;
/** Only read the original ledger and dispatch/inspect. The private RPC also settles, subscribes and notifies. */
export declare function dispatchWorkSource(session: BotAuthenticatedSession, deps: DispatchConfigServiceDeps, now: () => number, closed: AbortSignal, access: () => {
    policyRevision: number;
    expiresAt: number;
}, allowed: (entry: StoredPreview, origin: StoredOrigin) => boolean): WorkSource & {
    check(): void;
    running(label: string): StoredIntent | undefined;
    original(dispatchId?: string, label?: string, continuation?: {
        claimId?: string;
    }): DispatchWorkEntry | undefined;
};
