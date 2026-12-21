import type { DatabaseSync } from "node:sqlite";
import { type DshEvidenceRecord, type DshHumanInteraction, type DshTaskFinalization, type DshTimelineBinding, type DshTimelineObservation, type DshTimelineSummary } from "@dsh-mobile/protocol";
export interface TimelineSummaryReader {
    read(request: {
        taskId: string;
        attemptId: string;
        sourceRef: string;
        binding: DshTimelineBinding;
    }, signal: AbortSignal): Promise<DshTimelineObservation>;
}
export interface TimelineObservationRow {
    taskId: string;
    attemptId: string;
    sourceRef: string;
    binding: DshTimelineBinding;
    observation: DshTimelineObservation | null;
    freshness: "fresh" | "stale" | "unknown" | "revoked";
    observedAt: number;
    error?: string;
}
export interface TimelineWatchOptions {
    readonly intervalMs?: number;
    readonly signal?: AbortSignal;
    readonly onChange?: (next: TimelineObservationRow, previous: TimelineObservationRow) => void;
}
export interface TimelineProjectionAuthority {
    /** Returns true only for a coordinate registered by the Runtime ledger. */
    isRegistered(input: {
        taskId: string;
        attemptId: string;
        sourceRef: string;
        binding: DshTimelineBinding;
    }): boolean;
}
/** Durable read-only Timeline observer. It never creates a DSH write request or retries one. */
export declare class TimelineObserver {
    private readonly now;
    private readonly db;
    private readonly reader;
    private readonly authority?;
    private readonly watches;
    constructor(db: DatabaseSync, reader: TimelineSummaryReader, now?: () => number, authority?: TimelineProjectionAuthority);
    register(input: {
        taskId: string;
        attemptId: string;
        sourceRef: string;
        binding: DshTimelineBinding;
    }): TimelineObservationRow;
    private row;
    observe(taskId: string, attemptId: string, signal: AbortSignal): Promise<TimelineObservationRow>;
    recover(taskId: string, attemptId: string): TimelineObservationRow;
    /** Observe an existing coordinate in the background. Only changed digest or freshness emits a callback. */
    watch(taskId: string, attemptId: string, options?: TimelineWatchOptions): () => void;
    close(): void;
}
export interface FinalizationInput {
    taskId: string;
    attemptId: string;
    evidence: readonly DshEvidenceRecord[];
    timeline?: DshTimelineSummary;
    interactions?: readonly DshHumanInteraction[];
    deliveryVerified: boolean;
    executionVerified: boolean;
    artifactsVerified: boolean;
}
/** Conservative evidence gate. Timeline done alone can never produce completed. */
export declare function finalizeTask(input: FinalizationInput, finalizedAt?: number): DshTaskFinalization;
