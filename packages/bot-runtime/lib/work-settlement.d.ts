import { type DshWorkObserveRecord } from '@dsh-mobile/protocol';
import type { CoordRow } from './coord-ledger.ts';
import type { BotEngine } from './engine/types.ts';
import type { PendingAction } from './pending-action.ts';
import type { WorkBinding, WorkEvent, WorkRecord } from './work-evidence.ts';
type Origin = ReturnType<NonNullable<BotEngine['readDispatchOriginMessage']>>;
export interface OrdinaryRequirement {
    revision: number;
    instructionDigest: string;
    bindingDigest: string;
}
/** Capture the original contract at approval. Persist only on successful delivery, never during a lookup. */
export declare function ordinaryRequirement(action: PendingAction, row: CoordRow, origin?: Origin): OrdinaryRequirement | undefined;
/** A detached ordinary card has one unique item and send number. Reject plans and other attempts. */
export declare function ordinaryChecks(row: CoordRow, b: WorkBinding, text: string | undefined, plan: boolean): Pick<WorkRecord, 'required'>;
/** Translate only a fresh re-read of the already bound native fulfillment, never the turn end alone. */
export declare function ordinarySettlement(record: WorkRecord, row: CoordRow, fact: DshWorkObserveRecord, observedAt: number): WorkEvent[];
export {};
