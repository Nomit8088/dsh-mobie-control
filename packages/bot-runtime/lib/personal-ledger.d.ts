import { type BotHistoryItem, type BotThreadListArgs, type BotTurnTerminalStatus } from '@dsh-mobile/protocol';
import type { PersonalNode } from './personal-node.ts';
type Grant = {
    bindingId: string;
    grantRev: number;
};
interface Intent extends Grant {
    operationId: string;
    hostRequestId: string;
    threadId: string;
    model: string;
    policyRev: number;
    definitionRev: number;
    inputTokens: number;
}
export interface PersonalTurn extends Intent {
    turnId: string;
    maxOutputTokens: number;
    day: string;
}
type Evidence = Grant & {
    operationId: string;
    turnId: string;
    threadId: string;
    definitionRev: number;
    policyRev: number;
    status: 'reserved' | 'running' | 'not_dispatched' | BotTurnTerminalStatus;
};
export type MessageRef = {
    turnId: string;
    messageId: string;
    role: 'user' | 'assistant';
    digest: string;
    createdAt: number;
};
export declare const digest: (text: string) => string;
/** The node's exclusive recovery lock and owner marker cover both personal databases. Only a
 * committed pair of references makes Mastra messages readable. A crash cannot publish half a reply. */
export declare class PersonalLedger {
    private readonly db;
    private readonly topics;
    private readonly node;
    constructor(node: PersonalNode);
    private transaction;
    close(): void;
    thread(id?: string): import("@dsh-mobile/protocol").BotThreadSummary;
    threads(args: BotThreadListArgs): import("@dsh-mobile/protocol").BotThreadSummary[];
    checkCreate(): void;
    createThread(title?: string): import("@dsh-mobile/protocol").BotThreadSummary;
    model(): string;
    select(model: string): void;
    available(now?: number): number;
    reserve(intent: Intent, now?: number): PersonalTurn;
    dispatch(turn: PersonalTurn, now?: number): void;
    checkReservation(turn: PersonalTurn, dispatched: boolean): void;
    settle(turn: PersonalTurn, status: BotTurnTerminalStatus | 'not_dispatched', charged: number, estimated: boolean, messages?: [BotHistoryItem, BotHistoryItem]): void;
    private verify;
    lookup(peer: Grant, operationId: string, threadId: string): Evidence | undefined;
    byTurn(peer: Grant, turnId: string, threadId: string): Evidence | undefined;
    committed(turnId: string, threadId: string): MessageRef[];
    page(threadId: string, recent: boolean, limit: number, cursor?: string): MessageRef[];
}
export {};
