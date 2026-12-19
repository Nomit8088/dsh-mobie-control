import type { DatabaseSync } from 'node:sqlite';
import { type BotCoordTopic, type BotThreadSummary } from '@dsh-mobile/protocol';
import type { CoordLedger, CoordScope, CoordView } from './coord-ledger.ts';
export interface TopicIntent {
    title: string;
    maxPerBot: number;
    visible?: CoordView['visible'];
}
export declare const coordOwner: (s: CoordScope) => string;
interface Candidate {
    goalId: string;
    topicThreadId: string;
    revision: number;
}
/** Projection only. Old readers, chat history and retrieval never see a writable bot_threads row. */
export declare class CoordTopics {
    private readonly db;
    private readonly ledger;
    constructor(db: DatabaseSync, ledger: CoordLedger);
    /** Called only for a newly inserted goal, under its writer lock. Capacity never blocks the source operation. */
    bind(source: CoordScope, goalId: string, { maxPerBot, visible }: TopicIntent): void;
    private items;
    get(view: CoordView, goalId: string): BotCoordTopic;
    list(view: CoordView, includeArchived?: boolean): BotThreadSummary[];
    private eligible;
    private candidates;
    preview(view: CoordView, now: number, archiveDays?: number): Candidate[];
    archive(view: CoordView, candidate: Candidate, now: number, archiveDays?: number): boolean;
    private resolve;
    update(view: CoordView, threadId: string, patch: {
        pinned?: boolean;
        archived?: boolean;
    }, now: number): BotThreadSummary;
    delete(view: CoordView, threadId: string): void;
}
export {};
