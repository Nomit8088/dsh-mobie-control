import { type BotWorkPendingEntry, type BotWorkAccess, type BotWorkContext, type BotWorkItem, type BotWorkReadArgs, type BotWorkReadResult, type BotWorkViewFrame } from "@dsh-mobile/protocol";
import { type WorkBinding, type WorkEvent, type WorkRecord } from "./work-evidence.ts";
import { ReadQueue } from './engine/read-queue.ts';
type Host = {
    hostId: string;
    grantEpoch: number;
    label: string;
    aliases?: readonly string[];
    actions: readonly BotWorkReadArgs["need"][];
};
export interface Grants {
    access: BotWorkAccess;
    hosts: readonly Host[];
    /** Only the authority for this collection may attest to the complete source inventory. */
    completeSources?: readonly string[];
}
type PageContext = {
    access: BotWorkAccess;
    across: boolean;
    now: number;
    need: BotWorkReadArgs['need'];
    period?: BotWorkReadArgs['period'];
    allows(host: string, epoch: number): boolean;
};
/** Trusted, scoped local projections only. Remote observations are requested separately by original coordinates. */
export interface WorkSource {
    id: string;
    nodeId: string;
    botId: string;
    accountId: string;
    projection: "current" | "coord";
    hostId?: string;
    /** Explicitly independent inspections, with this external source's maximum concurrency. */
    concurrency?: 1 | 2;
    resource?: string;
    page(context: PageContext, cursor?: string): {
        rows: WorkRecord[];
        nextCursor?: string;
        partial?: boolean;
        completeAssignments?: boolean;
    };
    needsInspection?(row: WorkRecord, need: BotWorkReadArgs['need']): boolean;
    inspect?(binding: WorkBinding, need: BotWorkReadArgs["need"], signal: AbortSignal, row: WorkRecord): Promise<WorkEvent[]>;
}
/** Supplied by the caller from the user's explicit selection, never spread from tool arguments. */
export interface WorkSelection {
    exclude?: readonly string[];
    latest?: 'assigned';
    requireOrdinal?: boolean;
    showChoices?: boolean;
    approvalsOnly?: boolean;
    questionsOnly?: boolean;
    dispatchOnly?: boolean;
    hostId?: string;
    original?: Pick<WorkBinding, "threadId" | "authority" | "originalId">;
    requirement?: number;
    attemptId?: string;
    otherHost?: boolean;
    collection?: boolean;
    entryRef?: string;
    focus?: WorkRevision;
    earlier?: boolean;
    first?: boolean;
    dated?: boolean;
    unfinished?: boolean;
    multiHost?: boolean;
    redo?: boolean;
    fileOrdinal?: number;
    singleRun?: boolean;
    broadRecap?: boolean;
    pluralStatus?: boolean;
    latestRun?: boolean;
    latestFinish?: boolean;
    evening?: boolean;
}
type Grant = {
    sourceId: string;
    hostId: string;
    need: BotWorkReadArgs['need'];
};
export type WorkRevision = Grant & {
    key: string;
    sequence: number;
    observedAt: number;
};
type Snapshot = {
    snapshot: string;
    keys: Map<string, string>;
};
export type WorkScans = Map<string, Snapshot>;
export type WorkValidity = (scans?: WorkScans) => boolean;
/** One authenticated connection. Retain only opaque display positions between turns. */
export declare class WorkReader {
    private readonly live;
    private readonly sources;
    private readonly now;
    private readonly send?;
    private readonly start;
    private readonly views;
    private readonly entries;
    entry(viewRef: string, entryRef: string, signal: AbortSignal): Promise<BotWorkPendingEntry>;
    private readonly displayed;
    private readonly inspecting;
    private readonly retired;
    private pending?;
    private active?;
    private closed;
    private visibleGeneration;
    constructor(live: () => Grants | null, sources: readonly WorkSource[], now: () => number, send?: ((connectionId: string, deviceId: string, frame: BotWorkViewFrame, valid?: WorkValidity) => boolean | void) | undefined);
    close(): void;
    clear(viewRef: string, keepSelection?: boolean): void;
    refresh(scans: WorkScans): void;
    get hosts(): readonly Host[];
    private allows;
    private invalidate;
    private revoke;
    revalidate(): boolean;
    begin(requestId: string, context: BotWorkContext, selected?: WorkSelection): {
        queue: ReadQueue;
        time: number;
        configure(size: number, check: () => void): void;
        needsContext: () => boolean;
        active: () => boolean;
        retained: () => WorkValidity | undefined;
        current: () => boolean;
        read: (query: BotWorkReadArgs, signal: AbortSignal, previous?: WorkRevision) => Promise<BotWorkReadResult>;
        revision: (item: BotWorkItem) => WorkRevision | undefined;
        display: (query: BotWorkReadArgs, signal: AbortSignal) => Promise<BotWorkReadResult>;
        readWork: (request: string, host: string, query: BotWorkReadArgs, signal: AbortSignal) => Promise<BotWorkReadResult>;
        verifies: (item: BotWorkItem) => boolean;
        end: () => void;
    };
}
export {};
