import { type WorkBinding, type WorkRecord } from "./work-evidence.ts";
export type WorkNoticePreference = "important" | "milestones" | "finish";
export interface WorkNoticeHint {
    binding: WorkBinding;
    sequence: number;
    eventId: string;
    /** Only the source can designate a check as a stage. */
    stageId?: string;
    nativeApproval?: boolean;
    historical?: boolean;
}
export interface WorkNotice {
    kind: "pending" | "failure" | "milestone" | "final";
    eventId: string;
    at: number;
    stageId?: string;
    expiresAt?: number;
}
/** Caller supplies the latest authorized original. The hint identifies evidence, never a result. */
export declare function decideWorkNotice(row: WorkRecord, hint: WorkNoticeHint, preference: WorkNoticePreference, now: number): WorkNotice | undefined;
