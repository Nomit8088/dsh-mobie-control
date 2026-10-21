/** Session-scoped, non-consuming observations of subagents and background jobs. */
import type { SessionRecord } from "./methods.ts";
export interface SessionSubagent {
    id: string;
    parentSessionId: string;
    depth: number;
    mode: "one-shot" | "continuable" | "external" | "unknown";
    label?: string;
    /** Resident activity is not a durable success/failure outcome. */
    activity: "running" | "inactive" | "unknown";
    hasChildren: boolean;
    historyAvailable: boolean;
    diagnostic?: "corrupt" | "unsupported" | "unavailable";
}
export interface SessionJob {
    id: string;
    /** Exact owner; global unowned jobs are excluded from this surface. */
    owner: string;
    kind: string;
    label: string;
    status: "running" | "stopping" | "completed" | "killed" | "failed";
    startedAt: number;
    finishedAt?: number;
    progress?: string;
    detail?: string;
    output: {
        total: number;
        earliest: number;
    };
}
export interface SessionActivityValue {
    sessionId: string;
    support: {
        subagents: boolean;
        jobs: boolean;
        jobOutput: boolean;
        jobKill: boolean;
    };
    subagents: SessionSubagent[];
    jobs: SessionJob[];
    /** The bounded roster omitted entries; never interpreted as a complete census. */
    truncated: boolean;
}
export interface SessionActivityHistoryValue {
    sessionId: string;
    childSessionId: string;
    /** Inclusive opening cut; pass unchanged when paging older messages. */
    cursor: number;
    records: SessionRecord[];
    hasMore: boolean;
    truncated: boolean;
}
export interface SessionJobChunk {
    at: number;
    text: string;
    channel?: "stdout" | "stderr" | "log";
    gapBefore?: true;
}
export interface SessionJobOutputValue {
    sessionId: string;
    job: SessionJob;
    chunks: SessionJobChunk[];
    /** Absolute UTF-8 byte offset; independent of the model's consuming cursor. */
    next: number;
    lossy: boolean;
    /** More retained output remains after this bounded response. */
    truncated: boolean;
}
export interface SessionJobKillValue {
    sessionId: string;
    jobId: string;
    /** Cancellation admission only; requested does not prove completion. */
    status: "requested" | "already-finished";
}
