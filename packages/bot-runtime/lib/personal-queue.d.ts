import type { DatabaseSync } from 'node:sqlite';
import { type PersonalHostReply, type PersonalHostRequest, type PersonalRequest, type PersonalView } from '@dsh-mobile/protocol';
import type { BotSessionActor } from './admission.ts';
interface PersonalDispatch {
    personalEpoch(session: BotSessionActor, hostId: string): string;
    personal(session: BotSessionActor, hostId: string, request: PersonalHostRequest, signal: AbortSignal, expected: string): Promise<PersonalHostReply>;
}
export declare function isPersonalQueueActor(actor: BotSessionActor, hostId?: string, request?: PersonalHostRequest, epoch?: string): boolean;
/** A queue is local to the authenticated owner and a single bot-v1 host session. */
export declare class PersonalQueue {
    private readonly db;
    private dispatch?;
    private readonly shutdown;
    private readonly jobs;
    private timer?;
    constructor(db: DatabaseSync);
    attach(dispatch: PersonalDispatch): void;
    purge(bot: string | null, account: string): void;
    private epoch;
    private read;
    private transaction;
    private save;
    private receipt;
    private apply;
    request(actor: BotSessionActor, args: PersonalRequest, signal?: AbortSignal): Promise<PersonalView>;
    private background;
    private call;
    private reconcile;
    private consume;
    private poll;
    tick(): Promise<void>;
    start(): void;
    close(): Promise<void>;
}
export {};
