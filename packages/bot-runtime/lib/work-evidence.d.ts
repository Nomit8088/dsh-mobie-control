import type { BotWorkItem, BotWorkPendingEntry } from "@dsh-mobile/protocol";
/** Coordinates stay with the authenticated adapter. A source sequence is not a requirement revision. */
export interface WorkBinding {
    nodeId: string;
    accountId: string;
    botId: string;
    spaceId: string | null;
    threadId: string;
    authority: string;
    originalId: string;
    requirement?: number;
    hostId: string;
    grantEpoch: number;
    sessionId?: string;
    requestId: string;
    dispatchId?: string;
    attemptId?: string;
    runId?: string;
}
type FileVersion = {
    seq: number;
    index: number;
    version: string;
};
type Run = NonNullable<BotWorkItem["run"]>;
export type WorkEvent = {
    binding: WorkBinding;
    id: string;
    at: number;
    observedAt: number;
} & ({
    kind: "run";
    state: Run;
} | {
    kind: 'operation';
    finishedAt?: number;
} | {
    kind: "step";
    text: string;
} | {
    kind: "manifest";
    names: string[];
} | {
    kind: "receipt";
    state: 'queued' | 'sending' | 'unknown' | 'interrupted' | 'removed' | 'running' | 'ended';
} | {
    kind: 'approval' | 'question';
    entry?: BotWorkPendingEntry;
    cardId?: string;
    owner: string;
    revision: number;
    expiresAt: number;
    open: boolean;
    label: string;
} | {
    kind: "checklist";
    passed: number;
    total: number;
    truncated: boolean;
    required?: boolean;
} | {
    kind: "result";
    success: boolean;
} | {
    kind: "final";
    resultId: string;
    checks: string[];
    deliveries: string[];
} | {
    kind: "check";
    passed: boolean;
} | {
    kind: "declared";
    file: FileVersion;
} | {
    kind: "opened";
    declarationId: string;
    file: FileVersion;
} | {
    kind: "content";
    declarationId: string;
    file: FileVersion;
    complete: boolean;
    text: string;
});
export interface WorkRecord {
    binding: WorkBinding;
    title: string;
    assignedAt: number;
    activity: number[];
    observedAt: number;
    sequence: number;
    events: WorkEvent[];
    audience?: "answer" | "device";
    pending?: boolean;
    pendingKind?: 'question' | 'approval';
    freshness: "current" | "stale" | "offline";
    /** Only a recorded association may support “on the other computer”. */
    relation?: string;
    /** False if the adapter cannot establish a canonical original across sources. */
    canonical: boolean;
    /** A verified action settles only that action, never its parent conversation. */
    completionScope?: 'operation';
    observation?: 'status' | 'checklist';
    goalId?: string;
    attemptOrder?: number;
    attemptAt?: number;
    searchText?: string;
    required?: {
        checks: string[];
        deliveries: string[];
        checklist?: boolean;
    };
}
export declare const natural: (n: unknown) => n is number;
/** Evaluate a single execution. Live file reads must come from this inspection, never a prior snapshot. */
export declare function evaluateWork(row: WorkRecord, live: WorkEvent[], now: number, content: boolean, missed?: boolean, issuedAt?: number, timeZone?: string): {
    item: BotWorkItem;
    conflict: boolean;
    stale: boolean;
    file: ({
        binding: WorkBinding;
        id: string;
        at: number;
        observedAt: number;
    } & {
        kind: "declared";
        file: FileVersion;
    }) | undefined;
    settled: boolean;
    firstRunAt: number | undefined;
    finishedAt: number | undefined;
    pending: {
        binding: WorkBinding;
        id: string;
        at: number;
        observedAt: number;
    } & {
        kind: "approval" | "question";
        entry?: BotWorkPendingEntry;
        cardId?: string;
        owner: string;
        revision: number;
        expiresAt: number;
        open: boolean;
        label: string;
    };
    actionable: ({
        binding: WorkBinding;
        id: string;
        at: number;
        observedAt: number;
    } & {
        kind: "approval" | "question";
        entry?: BotWorkPendingEntry;
        cardId?: string;
        owner: string;
        revision: number;
        expiresAt: number;
        open: boolean;
        label: string;
    })[];
    runId: string | undefined;
    sessionId: string | undefined;
};
export {};
