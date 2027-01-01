import { type BotAuthenticatedSession } from './admission.ts';
import { type StoredIntent, type StoredOrigin, type StoredPreview } from './dispatch-config-ledger.ts';
import type { DispatchConfigServiceDeps } from './dispatch-config-service.ts';
import { type Snapshot, type WorkHandoff } from './engine/work-handoff.ts';
import { type DispatchWorkEntry, type dispatchWorkSource } from './work-dispatch.ts';
type Session = BotAuthenticatedSession;
type Recheck = (session: Session, signal: AbortSignal) => Promise<void>;
export type OriginalWorkOptions = {
    signal: AbortSignal;
    check: () => void;
    proposals?: Snapshot['proposals'];
    dispatchId?: string;
    previewId?: string;
    files?: Pick<Snapshot, 'report' | 'displayedFiles' | 'files'> & {
        dispatchId: string;
        digest: string;
        target: {
            id: string;
            revision: number;
        };
        instruction: string;
        recheck: Recheck;
    };
};
/** Server-only evidence for the original confirmation sheet. A restart loses the guards, never the durable claim. */
export declare class OriginalDispatch {
    #private;
    private readonly deps;
    private readonly now;
    private readonly source;
    private readonly readable;
    private readonly binding;
    constructor(deps: DispatchConfigServiceDeps, now: () => number, source: (session: Session) => ReturnType<typeof dispatchWorkSource>, readable: (session: Session, entry: StoredPreview, origin: StoredOrigin) => boolean, binding: (entry: StoredPreview, session: Session) => string);
    close(): void;
    forget(id: string): void;
    private check;
    private select;
    originalDispatch(session: Session, dispatchId?: string): StoredIntent | undefined;
    previews(session: Session, id?: string): StoredPreview[];
    private pending;
    private notify;
    handoff(session: Session, options: OriginalWorkOptions): WorkHandoff;
    private available;
    private verifyHost;
    private prepare;
    checkCard(session: Session, card: StoredPreview, claimed?: StoredIntent): DispatchWorkEntry;
    revalidate(session: Session, card: StoredPreview, signal: AbortSignal, claimed?: StoredIntent): Promise<void>;
}
export {};
