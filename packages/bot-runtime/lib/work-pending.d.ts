import { type DshWorkObserveRecord } from '@dsh-mobile/protocol';
import type { BotAuthenticatedSession } from './admission.ts';
import type { CoordRow } from './coord-ledger.ts';
import { type BotDshDispatch } from './dsh-dispatch.ts';
import type { BotEngine } from './engine/types.ts';
import type { BotLedger } from './ledger.ts';
import { type PendingAction } from './pending-action.ts';
import type { WorkBinding, WorkEvent } from './work-evidence.ts';
type Origin = ReturnType<NonNullable<BotEngine['readDispatchOriginMessage']>>;
/** Check the stored coordinates without scanning a host catalog, claiming a card or loading another chat. */
export declare function pendingDispatch(ledger: BotLedger, dsh: BotDshDispatch, s: BotAuthenticatedSession, row: CoordRow, now: number, across: boolean, original?: Origin): {
    confirmId: string;
    revision: number;
    expiresAt: number;
} | undefined;
export declare function hostPending(binding: WorkBinding, fact: DshWorkObserveRecord, observedAt: number): WorkEvent[];
/** An explicitly named second item is only a plan. The first card never grants it a send. */
export declare function independentPlan(action: PendingAction, original?: Origin): readonly [string, string] | undefined;
export {};
