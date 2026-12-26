import type { DatabaseSync } from 'node:sqlite';
import { type DispatchHumanSource, type DispatchModelChoice, type DispatchPersonalInspectResult, type PersonalHostReply, type PersonalHostRequest, type PersonalRequest, type PersonalView } from '@dsh-mobile/protocol';
export interface PersonalDispatchBinding {
    dispatchId: string;
    attemptId: string;
    sendRequestId: string;
    humanSource: DispatchHumanSource;
    requestedChoice: DispatchModelChoice;
    catalogRevision: string;
    configRevision: string;
    boundConfigRevision?: string;
    bindingDigest: string;
    executeBy: number;
    originRevision: number;
    sourceRevision: number;
    legacyUnbound?: true;
    pausedReason?: string;
}
export interface PersonalConfigConsumerHooks {
    active(actor: BotSessionActor): boolean;
    inspectHost?(actor: BotSessionActor, binding: PersonalDispatchBinding): string | undefined;
    verifyAndSend(params: {
        actor: BotSessionActor;
        hostId: string;
        sessionId: string;
        itemId: string;
        text: string;
        cursor: string;
        binding: PersonalDispatchBinding;
        now: number;
    }): Promise<{
        outcome: 'accepted' | 'paused' | 'unknown';
        reasonCode?: string;
    }>;
    onPhase?(binding: PersonalDispatchBinding, phase: 'sending' | 'accepted' | 'unknown' | 'paused', reasonCode?: string, actor?: BotSessionActor): void;
    onRemoved?(binding: PersonalDispatchBinding, actor?: BotSessionActor): void;
    onEnded?(actor: BotSessionActor, binding: PersonalDispatchBinding, outcome: 'completed' | 'ended'): Promise<'settled' | 'retry' | void>;
    isSessionOccupied?(hostId: string, sessionId: string, nextDispatchId?: string): boolean;
}
/**
 * Verifies verbatim human plain text for personal queue binding without stripping or rewriting
 * any leading/trailing spaces or newlines.
 */
export declare function verifyPersonalHumanSource(text: unknown): {
    ok: true;
    textDigest: string;
} | {
    ok: false;
    reason: string;
};
import type { BotSessionActor } from './admission.ts';
interface PersonalDispatch {
    personalEpoch(session: BotSessionActor, hostId: string): string;
    personal(session: BotSessionActor, hostId: string, request: PersonalHostRequest, signal: AbortSignal, expected: string): Promise<PersonalHostReply>;
}
export interface PersonalQueueObservation {
    nodeId: string;
    botId: string;
    accountId: string;
    threadId: string;
    sourceTurnId: string;
    sourceMessageId: string;
    authEpoch: BotSessionActor['authEpoch'];
    botGrantEpoch: number;
    hostId: string;
    sessionId: string;
    itemId: string;
    requestId: string;
    epoch: string;
    revision: number;
    phase: 'waiting' | 'sending' | 'accepted' | 'unknown' | 'running' | 'turn_end' | 'interrupted' | 'removed';
}
export declare function isPersonalQueueActor(actor: BotSessionActor, hostId?: string, request?: PersonalHostRequest, epoch?: string): boolean;
/** A queue is local to the authenticated owner and a single bot-v1 host session. */
export declare class PersonalQueue {
    /** Synchronous ledger projection in the queue transaction. Never send notifications here. */
    onObservation?: (event: PersonalQueueObservation) => void;
    /** Optional CET-055 consumer hooks for dispatch-config-bound personal queue items. */
    configConsumer?: PersonalConfigConsumerHooks;
    private readonly db;
    private readonly now;
    private dispatch?;
    private readonly shutdown;
    private readonly jobs;
    private readonly inspectJobs;
    get hasActiveJob(): boolean;
    private timer?;
    private canRun?;
    constructor(db: DatabaseSync, now?: () => number);
    private getBinding;
    private putBinding;
    private deleteBinding;
    /**
     * Pure read-only inspection for CET-055. Never calls poll(), observe(view/ack), creates rows,
     * consumes desktop commands, or sends to DSH.
     */
    inspect(actor: BotSessionActor, hostId: string, sessionId: string): DispatchPersonalInspectResult;
    hasQueuedOrActive(actor: BotSessionActor, hostId: string, sessionId: string): boolean;
    /** Pause any legacy unbound waiting items under mandatory/enabled dispatch-config without auto-granting permit. */
    pauseLegacyUnbound(actor: BotSessionActor, hostId: string, sessionId: string): number;
    /** Atomically enqueue a confirmed CET-055 bound personal queue item (no duplicate enqueue on same id). */
    enqueueBound(actor: BotSessionActor, hostId: string, sessionId: string, itemId: string, text: string, binding: PersonalDispatchBinding, now?: number): {
        itemId: string;
        queueRevision: number;
        replayed: boolean;
    };
    /** Rebind an existing paused/waiting personal item after recheck without duplicating queue items or creating a session. */
    rebindItem(actor: BotSessionActor, hostId: string, sessionId: string, itemId: string, expectedQueueRevision: number | undefined, binding: PersonalDispatchBinding, now?: number): {
        itemId: string;
        queueRevision: number;
    };
    /** Direct edit CAS on an existing waiting personal item at the same session after fresh confirmation. */
    replaceBoundItem(actor: BotSessionActor, hostId: string, sessionId: string, itemId: string, expectedQueueRevision: number, text: string, binding: PersonalDispatchBinding, now?: number): {
        itemId: string;
        queueRevision: number;
    };
    /** Atomic removal competing with claim; refuses if already sending/accepted/unknown. Preserves created session. */
    removeWaitingItem(actor: BotSessionActor, hostId: string, sessionId: string, itemId: string, expectedQueueRevision: number): {
        removed: true;
        queueRevision: number;
        binding?: PersonalDispatchBinding;
    };
    attach(dispatch: PersonalDispatch): void;
    purge(bot: string | null, account: string): void;
    private epoch;
    private read;
    private transaction;
    private save;
    private receipt;
    private observe;
    private apply;
    request(actor: BotSessionActor, args: PersonalRequest, signal?: AbortSignal, sourceTurnId?: string): Promise<PersonalView>;
    private background;
    private call;
    private reconcile;
    private consume;
    private poll;
    private flushInspectOutbox;
    tick(): Promise<void>;
    start(canRun?: () => boolean): void;
    close(): Promise<void>;
}
export {};
