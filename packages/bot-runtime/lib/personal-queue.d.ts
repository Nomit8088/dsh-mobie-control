import type { DatabaseSync } from 'node:sqlite';
import { type PersonalHostReply, type PersonalHostRequest, type PersonalRequest, type PersonalView } from '@dsh-mobile/protocol';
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
    private readonly db;
    private dispatch?;
    private readonly shutdown;
    private readonly jobs;
    get hasActiveJob(): boolean;
    private timer?;
    constructor(db: DatabaseSync);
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
    tick(): Promise<void>;
    start(canRun?: () => boolean): void;
    close(): Promise<void>;
}
export {};
