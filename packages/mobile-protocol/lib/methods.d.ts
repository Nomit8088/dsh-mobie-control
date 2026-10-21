/** mobile/v1 method args and values (docs/protocol.md §5, §7). */
import type { SessionActivityValue, SessionActivityHistoryValue, SessionJobOutputValue, SessionJobKillValue } from "./activity.ts";
import type { HostInfo } from "./frames.ts";
import type { Limits } from "./constants.ts";
import type { ControlCatalog, SessionControlSettings, SessionSettingsPatch } from "./controls.ts";
export interface SessionSummary {
    sessionId: string;
    title?: string;
    running?: boolean;
    blank?: boolean;
    updatedAt?: number;
    parentSessionId?: string;
    origin?: unknown;
    cwd?: string;
    agentAvailable?: boolean;
    projections?: Record<string, unknown>;
    /**
     * Owning Workspace, derived by the bridge from the workspace registry
     * (docs/protocol.md §5.8). Absent means the session belongs to no Workspace
     * and renders under "Ungrouped". Not an official DSH SessionSummary field.
     */
    workspaceId?: string;
}
/**
 * One Workspace as projected for the phone (docs/protocol.md §5.8.1).
 * Mirrors the official WorkspaceView, minus `sessionIds` (the phone groups via
 * the derived `SessionSummary.workspaceId` instead of shipping two lists).
 */
export interface WorkspaceSummary {
    workspaceId: string;
    title: string;
    /** Canonical host directory path; display-only (subtitle), never path math. */
    path: string;
    /** Sessions visible to the phone in this Workspace (same filter as session/list). */
    sessionCount: number;
    createdAt: string;
    updatedAt: string;
}
export interface SessionRecord {
    type: "event";
    event: {
        type: string;
        seq: number;
        time: number;
        data: unknown;
        surfaceOp?: unknown;
        sourceEventSeqs?: number[];
        [key: string]: unknown;
    };
    /**
     * Long leaves of `event` were clipped to keep the enclosing frame under the
     * bridge's byte budget (protocol §6.2). The flag rides on the record — the
     * frame — not inside `event`, mirroring `EventFrame.truncated`.
     */
    truncated?: boolean;
    /** Pre-clip size of `event`, when the bridge measured it. */
    originalBytes?: number;
}
export interface SessionPage {
    records: SessionRecord[];
    hasMore: boolean;
}
export interface AssistantStreamBaseline {
    revision: number;
    activeAttempt?: {
        attemptId: string;
        startedAfterSeq: number;
        turn: number;
        step: number;
        nextIndex: number;
        stream: unknown[];
    };
}
export interface SessionSnapshot {
    header?: unknown;
    cursor: number;
    records: SessionRecord[];
    hasMore: boolean;
    projections: Record<string, unknown>;
    assistantStream?: AssistantStreamBaseline;
}
export type ImageMediaType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";
export type AttachmentKind = "image" | "file";
/**
 * The phone uploads bytes once; a prompt content part may then cite the opaque
 * bridge attachment id instead of re-sending base64 (protocol §5.10).
 */
export type SendContentPart = {
    type: "text";
    text: string;
} | {
    type: "image";
    attachmentId: string;
} | {
    type: "file";
    attachmentId: string;
};
/** One finalized bridge-staged attachment (protocol §5.10.3). */
export interface UploadedAttachment {
    attachmentId: string;
    kind: AttachmentKind;
    name: string;
    mediaType?: ImageMediaType;
    byteLength: number;
    expiresAt: number;
}
export type ProjectionValue = {
    kind: "sequenced";
    asOfSeq: number;
    values: Record<string, unknown>;
} | {
    kind: "migration-required";
    values: Record<string, unknown>;
} | null;
export type AnswerValue = "allowed-once" | "rejected";
export interface QuestionAnswerItem {
    id: string;
    selected: string[];
    custom?: string;
}
export interface RespondValue {
    submitted: true;
    settleState: "submitted" | "queued" | "settled";
    duplicate?: boolean;
    outcome?: unknown;
}
export interface PendingItemApproval {
    kind: "approval";
    pendingId: string;
    sessionId: string;
    agentId: string;
    toolName: string;
    callId?: string;
    reason?: string;
    displayReason?: string;
    commandText?: string;
    diffText?: string;
    createdAt: number;
    expiresAt?: number;
    answerable: boolean;
    /** Owning Workspace, derived by the bridge (protocol §5.8/§7.6). Optional. */
    workspaceId?: string;
}
export interface PendingItemQuestion {
    kind: "question";
    pendingId: string;
    sessionId: string;
    agentId: string;
    callId: string;
    phase: "open" | "continued";
    answerPath: "waterfall" | "answer";
    questions: unknown[];
    createdAt: number;
    expiresAt?: number;
    answerable: boolean;
    /** Owning Workspace, derived by the bridge (protocol §5.8/§7.6). Optional. */
    workspaceId?: string;
}
export type PendingItem = PendingItemApproval | PendingItemQuestion;
export interface MethodArgsMap {
    "session/activity": {
        sessionId: string;
    };
    "session/activity/history": {
        sessionId: string;
        childSessionId: string;
        throughSeq?: number;
        beforeSeq?: number;
        maxMessages?: number;
    };
    "session/job/output": {
        sessionId: string;
        jobId: string;
        from?: number;
        maxBytes?: number;
    };
    "session/job/kill": {
        sessionId: string;
        jobId: string;
        reason?: string;
    };
    "host/info": Record<string, never>;
    "workspace/list": Record<string, never>;
    "workspace/create": {
        path: string;
    };
    "workspace/rename": {
        workspaceId: string;
        title: string;
    };
    "workspace/remove": {
        workspaceId: string;
    };
    "control/catalog": Record<string, never>;
    "session/settings/get": {
        sessionId: string;
    };
    "session/settings/update": SessionSettingsPatch;
    "session/list": Record<string, never>;
    "session/search": {
        query: string;
    };
    /**
     * `workspaceId` and `cwd` are mutually exclusive (protocol §5.9.1); the
     * bridge rejects both together as `protocol/args-invalid`. `allowUngrouped`
     * opts out of the configured default Workspace for this one call.
     */
    "session/create": {
        workspaceId?: string;
        cwd?: string;
        agentPreset?: string;
        allowUngrouped?: boolean;
    };
    "session/rename": {
        sessionId: string;
        title: string;
    };
    "session/fork": {
        sessionId: string;
        atSeq?: number;
        allowMigration?: boolean;
    };
    "session/history": {
        sessionId: string;
        throughSeq: number;
        beforeSeq?: number;
        maxMessages?: number;
        turnWindow?: number;
    };
    "session/send": {
        sessionId: string;
        requestId: string;
        mode: "queue" | "steer";
        content: SendContentPart[];
        clientTimeZone?: string;
    };
    "session/stop": {
        sessionId: string;
    };
    "session/subscribe": {
        sessionId: string;
        assistantStream?: boolean;
        maxMessages?: number;
        turnWindow?: number;
    };
    "session/unsubscribe": {
        subId: string;
    };
    "session/projections": {
        sessionId: string;
    };
    /**
     * Attachment upload (protocol §5.10). `uploadId` is client-minted and stable
     * across retries; `begin` is idempotent so a dropped connection resumes from
     * `nextIndex` instead of re-sending the whole file.
     */
    "attachment/begin": {
        uploadId: string;
        sessionId: string;
        kind: AttachmentKind;
        name?: string;
        mediaType?: ImageMediaType;
        byteLength: number;
    };
    "attachment/chunk": {
        uploadId: string;
        index: number;
        data: string;
    };
    "attachment/commit": {
        uploadId: string;
    };
    "attachment/abort": {
        uploadId: string;
    };
    "pending/list": Record<string, never>;
    "approval/respond": {
        pendingId: string;
        value: AnswerValue;
    };
    "question/respond": {
        pendingId: string;
        answers: QuestionAnswerItem[];
    };
}
export type MethodValueMap = {
    "session/activity": SessionActivityValue;
    "session/activity/history": SessionActivityHistoryValue;
    "session/job/output": SessionJobOutputValue;
    "session/job/kill": SessionJobKillValue;
    "host/info": {
        host: HostInfo;
        caps: string[];
        limits: Limits;
        authEpoch: number;
        /** Present when this host is enrolled on a self-hosted Gateway. */
        gateway?: {
            url: string;
            pin: string;
        };
    };
    "workspace/list": WorkspaceListValue;
    "workspace/create": {
        workspaceId: string;
    };
    "workspace/rename": {
        workspaceId: string;
    };
    "workspace/remove": {
        workspaceId: string;
    };
    "control/catalog": ControlCatalog;
    "session/settings/get": SessionControlSettings;
    "session/settings/update": SessionControlSettings;
    "session/list": {
        items: SessionSummary[];
    };
    "session/search": {
        items: SessionSummary[];
        hasMore: boolean;
    };
    "session/create": {
        sessionId: string;
        agentPreset?: string;
        workspaceId?: string;
    };
    "session/rename": {
        title: string;
        seq: number;
    };
    "session/fork": {
        sessionId: string;
    };
    "session/history": SessionPage;
    "session/send": {
        accepted: true;
        duplicate?: boolean;
    };
    "session/stop": {
        accepted: true;
    };
    "session/subscribe": {
        subId: string;
        snapshot: SessionSnapshot;
    };
    "session/unsubscribe": Record<string, never>;
    "session/projections": ProjectionValue;
    "attachment/begin": {
        uploadId: string;
        /** Bytes already staged for this uploadId (0 for a fresh upload). */
        received: number;
        /** Index the next `attachment/chunk` must carry. */
        nextIndex: number;
        /** Accepted raw bytes per chunk; never exceed this. */
        chunkBytes: number;
        expiresAt: number;
    };
    "attachment/chunk": {
        received: number;
        nextIndex: number;
    };
    "attachment/commit": UploadedAttachment;
    "attachment/abort": Record<string, never>;
    "pending/list": {
        revision: number;
        items: PendingItem[];
    };
    "approval/respond": RespondValue;
    "question/respond": RespondValue;
};
export type MobileMethod = keyof MethodArgsMap;
/**
 * `workspace/list` value (protocol §5.8.1). Read-only, re-read on every call —
 * the bridge reads the workspace registry's synchronous in-memory projection,
 * so this is NOT a stream and carries no baseline/incremental state.
 */
export interface WorkspaceListValue {
    /** Registry order (`workspaceIds`); the phone must not re-sort. */
    items: WorkspaceSummary[];
    /**
     * Sessions hidden from the phone list because they are archived.
     * Read-side only in v1: no archive/unarchive verbs are exposed.
     */
    archivedSessionIds: string[];
    /**
     * Bridge-configured default Workspace for new sessions (protocol §5.9.2).
     * Absent when the host configures none or cannot resolve it. This is NOT
     * DSH's first-use default Workspace, which has no public read accessor.
     */
    defaultWorkspaceId?: string;
}
