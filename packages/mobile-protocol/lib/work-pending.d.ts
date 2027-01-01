/** Only a correlation key crosses the Bot connection. The workbench owns the reply handle. */
export interface DshWorkPending {
    kind: 'approval' | 'question';
    interactionKey: string;
    revision: number;
    createdAt: number;
    expiresAt: number;
}
export type BotWorkPendingEntry = {
    kind: 'dispatch';
    threadId: string;
    confirmId: string;
    revision: number;
} | {
    kind: 'preview';
    threadId: string;
    previewId: string;
    revision: number;
    originRef: string;
    originRevision: number;
} | {
    kind: 'workbench';
    hostId: string;
    sessionId: string;
    interactionKey: string;
};
export declare function isBotWorkPendingEntry(value: unknown): value is BotWorkPendingEntry;
export declare function isDshWorkPendingList(value: unknown): value is DshWorkPending[];
