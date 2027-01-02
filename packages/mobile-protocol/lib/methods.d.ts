/** Business method args and values (docs/shared/protocol.md §5, §7). */
import type { SessionAttachmentArgs, SessionAttachmentValue } from "./session-attachment.ts";
import type { SessionResume } from "./session-resume.ts";
import type { TurnDiffArgs, TurnDiffPatch, TurnDiffPatchArgs, TurnDiffSummary } from "./turn-diff.ts";
import type { WorkspaceReviewMethodArgsMap, WorkspaceReviewMethodValueMap } from "./workspace-review.ts";
import type { WorkspaceManagementMethodArgsMap, WorkspaceManagementMethodValueMap } from "./workspace-management.ts";
import type { DevPreviewMethodArgsMap, DevPreviewMethodValueMap } from "./dev-preview.ts";
import type { ForgeMethodArgsMap, ForgeMethodValueMap } from "./forge.ts";
import type { TerminalMethodArgsMap, TerminalMethodValueMap } from "./terminal.ts";
import type { ScheduleMethodArgsMap, ScheduleMethodValueMap } from "./schedules.ts";
import type { PluginInteractionMethodArgsMap, PluginInteractionMethodValueMap } from "./plugin-interactions.ts";
import type { DeviceControlMethodArgsMap, DeviceControlMethodValueMap } from "./device-control.ts";
import type { SessionActivityValue, SessionActivityHistoryValue, SessionJobOutputValue, SessionJobKillValue } from "./activity.ts";
import type { SessionActivitySendArgs, SessionActivitySendValue, SessionTeamUpdateArgs, SessionTeamValue, SessionTimelineOverviewArgs, SessionTimelineOverviewValue, SessionTimelineUpdateArgs, SessionTimelineValue } from "./timeline.ts";
import type { SessionGoalUpdateArgs, SessionGoalValue } from "./goals.ts";
import type { HostInfo } from "./frames.ts";
import type { NotificationSubscribeArgs, NotificationSubscribeValue } from "./notifications.ts";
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
     * (docs/shared/protocol.md §5.8). Absent means the session belongs to no Workspace
     * and renders under "Ungrouped". Not an official DSH SessionSummary field.
     */
    workspaceId?: string;
    /**
     * True when the bridge knows this session is in the host's archived set
     * (docs/shared/protocol.md §5.8.2). Only ever returned by `session/list` /
     * `session/search` when the request's {@link ArchivedFilter} admits archived
     * rows; the phone must style such rows as archived instead of hiding them
     * again locally.
     */
    archived?: boolean;
    /**
     * True while the session is in the host's pin set (docs/shared/protocol.md §5.8.4).
     * The authoritative pin *order* is `workspace/list.pinnedSessionIds`; this
     * flag only marks the row.
     */
    pinned?: boolean;
}
/**
 * Archived-row visibility for `session/list` and `session/search`
 * (docs/shared/protocol.md §5.8.2). Mirrors the host's own session filter:
 * `hide` = 隐藏已归档, `show` = 全部对话（显示已归档）, `only` = 仅显示已归档.
 *
 * Absent means `hide`, so a client that never sends the field keeps the v1
 * behaviour of archived rows staying invisible.
 */
export type ArchivedFilter = "hide" | "show" | "only";
/** Scoped, snapshot-based listing; advertised by the `session/list/page` capability. */
export interface SessionListPageArgs {
    archived?: ArchivedFilter;
    /** Absent = all workspaces; `__ungrouped__` selects sessions without an owner. */
    workspaceId?: string;
    /** Literal case-insensitive search of indexed title, session id and cwd. */
    query?: string;
    /** Opaque continuation bound to the same workspace, filter and query. */
    cursor?: string;
    /** Defaults to 50; the bridge accepts integers from 1 through 100. */
    limit?: number;
}
export interface SessionListPageValue {
    items: SessionSummary[];
    hasMore: boolean;
    total: number;
    nextCursor?: string;
    /** Some missing historical titles are still being recovered in the background. */
    titlesPending?: boolean;
}
/**
 * One Workspace as projected for the phone (docs/shared/protocol.md §5.8.1).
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
    /**
     * Sessions in this Workspace whose agent is running right now (§5.8.1).
     *
     * Load-bearing for the workspace surfaces: the phone only ever loads the
     * CURRENT workspace's session page, so without this count a workspace the
     * user is not looking at could never show that something is running inside
     * it. The host derives it from the same single session scan that produces
     * {@link sessionCount}, so it costs nothing extra.
     *
     * Absent on hosts that predate the field; the phone must then show no
     * running figure rather than an invented zero.
     */
    runningCount?: number;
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
/**
 * One client-requested mutation of a still-pending queued prompt.
 *
 * Mirrors the host's `QueueAction` exactly (`@deepseek-ai/dsh-api-session-controller`
 * `types.d.ts` `QueueAction`): `edit` accepts TEXT blocks only (`session/attachment-invalid`
 * otherwise), `remove` drops the item, and `steer` promotes it into the running turn —
 * which the host only allows for a `next-turn` item while the agent is running
 * (`session/steer-unavailable`).
 *
 * `edit` is deliberately part of the wire type even though this App build only ships
 * remove/steer: the capability is one method and the host already validates it, so a
 * later edit UI is not a protocol change.
 */
export type QueueItemAction = {
    kind: "edit";
    content: {
        type: "text";
        text: string;
    }[];
} | {
    kind: "remove";
} | {
    kind: "steer";
};
/**
 * `session/queue/update` value (protocol §5.13). `accepted` is the host's own
 * receipt — it means the mutation committed durably, not that the phone's optimistic
 * guess was right; the authoritative replacement is the next `inbox` projection.
 */
export interface SessionQueueUpdateValue {
    accepted: true;
}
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
    /** Host-minted non-reusable correlation key shared with read-only task pending hints (never replaces pendingId). */
    interactionKey?: string;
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
    /** Host-minted non-reusable correlation key shared with read-only task pending hints (never replaces pendingId). */
    interactionKey?: string;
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
/** One host slash command the phone may invoke by name. No handler, no raw line. */
export interface HostCommandSummary {
    name: string;
    description: string;
    /** Present when the command accepts free-form input. */
    hint?: string;
    /** The phone cannot supply attachments yet; these rows stay disabled. */
    attachments?: boolean;
}
/** User-invocable skill metadata. Paths and instruction bodies stay on the host. */
export interface HostSkillSummary {
    name: string;
    description: string;
    modelInvocable: boolean;
    /** A host command owns this name; the command wins and the skill row is not invocable. */
    commandConflict?: boolean;
}
export interface SessionReferenceCandidate {
    kind: "file" | "directory" | "session";
    label: string;
    /** Complete replacement for the active @ token, including the trigger. */
    mention: string;
}
export type SessionReferenceCandidatesResult = {
    available: true;
    candidates: SessionReferenceCandidate[];
} | {
    available: false;
};
export interface CommandExecuteValue {
    commandId?: string;
    kind: "success" | "error";
    text?: string;
    duplicate?: boolean;
}
export interface MethodArgsMap extends DeviceControlMethodArgsMap, ScheduleMethodArgsMap, PluginInteractionMethodArgsMap, WorkspaceReviewMethodArgsMap, WorkspaceManagementMethodArgsMap, DevPreviewMethodArgsMap, ForgeMethodArgsMap, TerminalMethodArgsMap {
    "account/context": Record<string, never>;
    "session/attachment": SessionAttachmentArgs;
    "session/turn-diff/summary": TurnDiffArgs;
    "session/turn-diff/patch": TurnDiffPatchArgs;
    "session/activity": {
        sessionId: string;
    };
    "session/activity/send": SessionActivitySendArgs;
    "session/timeline/get": {
        sessionId: string;
    };
    "session/timeline/overview/get": SessionTimelineOverviewArgs;
    "session/timeline/update": SessionTimelineUpdateArgs;
    "session/team/get": {
        sessionId: string;
    };
    "session/team/update": SessionTeamUpdateArgs;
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
    "notification/subscribe": NotificationSubscribeArgs;
    "notification/unsubscribe": Record<string, never>;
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
    "command/list": {
        sessionId: string;
    };
    /** Shared mobile/v3 requires an operationId for durable command settlement. */
    "command/execute": {
        sessionId: string;
        requestId: string;
        name: string;
        args?: string;
        operationId?: string;
    };
    /**
     * Existing sessions pass `sessionId`. A new draft passes `draft: true` and,
     * when selected, its `workspaceId` and/or Agent `preset`. The two forms are
     * mutually exclusive; a draft has no agent, so command-name conflicts are not known yet.
     */
    "skill/list": {
        sessionId: string;
    } | {
        draft: true;
        workspaceId?: string;
        preset?: string;
    };
    "session/references/list": {
        sessionId: string;
        query: string;
        quoted: boolean;
    };
    "session/settings/get": {
        sessionId: string;
    };
    /** Shared mobile/v3 requires an operationId for durable settings settlement. */
    "session/settings/update": SessionSettingsPatch & {
        operationId?: string;
    };
    "session/list": {
        archived?: ArchivedFilter;
    };
    "session/list/page": SessionListPageArgs;
    "session/search": {
        query: string;
        archived?: ArchivedFilter;
        cursor?: string;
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
    /**
     * Session organization (protocol §5.8.2/§5.8.4). The archived set and the pin
     * set live in the host's Workspace registry, so every one of these methods
     * needs `workspace/list`-capable host and is advertised only when the bridge
     * can actually serve it.
     *
     * `stopActivity` mirrors the host verb: a running session refuses archival
     * (`session/active`) unless its turn, subagents, jobs and schedules are
     * stopped as part of the same call.
     */
    "session/archive": {
        sessionId: string;
        stopActivity?: boolean;
    };
    "session/unarchive": {
        sessionId: string;
    };
    "session/pin": {
        sessionId: string;
    };
    "session/unpin": {
        sessionId: string;
    };
    /**
     * Move one session within its Workspace's saved order (DOM-insertBefore-like).
     * `beforeSessionId` absent means "move to the end of that Workspace". The
     * bridge derives `workspaceId` from registry ownership; an explicit value is
     * only cross-checked and must never disagree.
     */
    "session/reorder": {
        sessionId: string;
        beforeSessionId?: string;
        workspaceId?: string;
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
    /**
     * Mutate one still-pending queued prompt (protocol §5.13). Advertised as the
     * `session/queue` capability, which is gated on the host actually exposing
     * `updateQueue`; the phone must hide remove/steer when it is absent. `itemId` is
     * the DSH `MessageId` of the queued `UserMessage` (the `inbox` projection id).
     */
    "session/queue/update": {
        sessionId: string;
        itemId: string;
        action: QueueItemAction;
    };
    "session/stop": {
        sessionId: string;
    };
    "session/subscribe": {
        sessionId: string;
        assistantStream?: boolean;
        maxMessages?: number;
        turnWindow?: number;
        resume?: SessionResume;
    };
    "session/unsubscribe": {
        subId: string;
    };
    "session/projections": {
        sessionId: string;
    };
    "session/goal/get": {
        sessionId: string;
    };
    "session/goal/update": SessionGoalUpdateArgs;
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
    /**
     * Deliverable file reads (protocol §5.11). The phone addresses files ONLY by
     * `{sessionId, seq, index}` coordinates into `deliverables/presented`
     * declarations; the host resolves paths from its own durable log, so the
     * phone can never inject a path. All four are read-only and idempotent.
     */
    "file/list": {
        sessionId: string;
        turnWindow?: number;
        maxItems?: number;
    };
    "file/stat": {
        sessionId: string;
        target: DeliverableTarget;
        expectedVersion?: string;
    };
    "file/read": {
        sessionId: string;
        target: DeliverableTarget;
        /** 0-based byte offset; defaults to 0. */
        offset?: number;
        /** Max raw bytes; defaults to and never exceeds `limits.fileReadChunkBytes`. */
        length?: number;
        /** `preview` refuses binary content; `download` (default) never does. */
        purpose?: "preview" | "download";
        /** Version from a prior `file/stat`; mismatch ⇒ `file/conflict`. */
        expectedVersion?: string;
    };
    "file/read/abort": {
        sessionId: string;
        target: DeliverableTarget;
    };
    /** Optional PDF conversion; still addressed by an authorized presented file. */
    "file/preview/stat": FilePreviewArgs;
    "file/preview/read": FilePreviewArgs & FileWindowArgs;
    "file/preview/abort": {
        sessionId: string;
        target: DeliverableTarget;
        format: "pdf";
    };
    /** Optional resources relative to an HTML/Markdown declaration, confined to its directory. */
    "file/resource/stat": FileResourceArgs;
    "file/resource/read": FileResourceArgs & FileWindowArgs;
    "file/resource/abort": {
        sessionId: string;
        target: DeliverableTarget;
    };
    /**
     * Device tool channel (protocol §5.12). `device/capabilities` MUST be sent
     * after `hello` and before any tool call can be dispatched to this phone;
     * the report is per connection generation — a reconnect invalidates it.
     */
    "device/capabilities": {
        deviceName?: string;
        androidSdk?: number;
        appVersionCode?: number;
        tools: DeviceCapabilityReport[];
        foreground?: boolean;
        doze?: string;
    };
    "device/tools/list": Record<string, never>;
    /** Phone-initiated grant administration (the only grant entry point, §5.12.4). */
    "device/grant": {
        toolId: string;
        scope: string;
        expiresAt?: number;
    };
    "device/revoke": {
        toolId?: string;
        scope?: string;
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
export type MethodValueMap = DeviceControlMethodValueMap & ScheduleMethodValueMap & PluginInteractionMethodValueMap & WorkspaceReviewMethodValueMap & WorkspaceManagementMethodValueMap & DevPreviewMethodValueMap & ForgeMethodValueMap & TerminalMethodValueMap & {
    "session/attachment": SessionAttachmentValue;
    "session/turn-diff/summary": TurnDiffSummary | null;
    "session/turn-diff/patch": TurnDiffPatch | null;
    "notification/subscribe": NotificationSubscribeValue;
    "notification/unsubscribe": Record<string, never>;
    "session/activity": SessionActivityValue;
    "session/activity/send": SessionActivitySendValue;
    "session/timeline/get": SessionTimelineValue;
    "session/timeline/overview/get": SessionTimelineOverviewValue;
    "session/timeline/update": SessionTimelineValue;
    "session/team/get": SessionTeamValue;
    "session/team/update": SessionTeamValue;
    "session/activity/history": SessionActivityHistoryValue;
    "session/job/output": SessionJobOutputValue;
    "session/job/kill": SessionJobKillValue;
    "host/info": {
        host: HostInfo;
        caps: string[];
        limits: Limits;
        authEpoch: number;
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
    "command/list": {
        commands: HostCommandSummary[];
        truncated?: boolean;
    };
    "command/execute": CommandExecuteValue;
    "skill/list": {
        skills: HostSkillSummary[];
        truncated?: boolean;
    };
    "session/references/list": SessionReferenceCandidatesResult;
    "session/settings/get": SessionControlSettings;
    "session/settings/update": SessionControlSettings;
    "session/list": {
        items: SessionSummary[];
    };
    "session/list/page": SessionListPageValue;
    "session/search": {
        items: SessionSummary[];
        hasMore: boolean;
        nextCursor?: string;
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
    /** Complete archived set after the mutation, as the host reported it. */
    "session/archive": {
        archivedSessionIds: string[];
    };
    "session/unarchive": {
        archivedSessionIds: string[];
    };
    /** Complete pin set after the mutation, most recently pinned first. */
    "session/pin": {
        pinnedSessionIds: string[];
    };
    "session/unpin": {
        pinnedSessionIds: string[];
    };
    /** Workspace order after the move: the full membership list, in order. */
    "session/reorder": {
        workspaceId: string;
        sessionIds: string[];
    };
    "session/history": SessionPage;
    "session/send": {
        accepted: true;
        duplicate?: boolean;
    };
    "session/queue/update": SessionQueueUpdateValue;
    "session/stop": {
        accepted: true;
    };
    /** With resumedDigest, prepend the offered records and verify the complete window before applying it. */
    "session/subscribe": {
        subId: string;
        snapshot: SessionSnapshot;
        resumedDigest?: string;
    };
    "session/unsubscribe": Record<string, never>;
    "session/projections": ProjectionValue;
    "session/goal/get": SessionGoalValue;
    "session/goal/update": SessionGoalValue;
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
    "file/list": FileListValue;
    "file/stat": FileStatValue;
    "file/read": FileReadValue;
    "file/read/abort": Record<string, never>;
    "file/preview/stat": FilePreviewStatValue;
    "file/preview/read": FilePreviewReadValue;
    "file/preview/abort": Record<string, never>;
    "file/resource/stat": FileResourceStatValue;
    "file/resource/read": FilePreviewReadValue;
    "file/resource/abort": Record<string, never>;
    "device/capabilities": {
        accepted: true;
        effectiveTools: DeviceEffectiveTool[];
    };
    "device/tools/list": {
        grants: DeviceGrantInfo[];
    };
    "device/grant": Record<string, never>;
    "device/revoke": Record<string, never>;
    "pending/list": {
        revision: number;
        items: PendingItem[];
    };
    "approval/respond": RespondValue;
    "question/respond": RespondValue;
};
export type MobileMethod = keyof MethodArgsMap;
/**
 * Deliverable address form (protocol §5.11): the seq of one
 * `deliverables/presented` durable event plus the index of one file in its
 * `files` array. `seq`/`index` are only meaningful inside the request's
 * `sessionId`. The phone never sends a path.
 */
export interface DeliverableTarget {
    seq: number;
    index: number;
}
/** Content classification from the host's own sampling, never from extensions. */
export type DeliverableKind = "text" | "binary" | "unknown";
export interface FileListItem {
    seq: number;
    turn: number;
    callId: string;
    index: number;
    /** Host-resolved absolute path. Display context only; never sent back. */
    path: string;
    name: string;
    description?: string;
    previewable: boolean;
    bytes?: number;
    kind: DeliverableKind;
    /** `ctx.fs.contains(workspaceRoot, target)` — the phone uses this for the out-of-workspace warning. */
    inWorkspace: boolean;
    /** Present when the declaration survives but the file no longer stats. */
    absent?: boolean;
}
export interface FileListValue {
    sessionId: string;
    /** Session working directory when resolvable; absent otherwise. */
    workspaceRoot?: string;
    items: FileListItem[];
    truncated: boolean;
}
export interface FileStatValue {
    path: string;
    name: string;
    bytes?: number;
    /** Opaque `FsInfo.version`; equality only, never interpret (upstream contract). */
    version?: string;
    /** Relative to `expectedVersion` when both are present. */
    modified?: boolean;
    previewable: boolean;
    kind: DeliverableKind;
    /** False for declarations outside the session workspace — the phone must confirm before download. */
    inWorkspace?: boolean;
    eof?: boolean;
}
export interface FileReadValue {
    path: string;
    offset: number;
    /** Standard base64 (with padding) of the returned window. */
    data: string;
    /** Decoded byte count of `data`. */
    length: number;
    version?: string;
    /** Total file size when the backend reports one. */
    bytes?: number;
    eof: boolean;
    kind: DeliverableKind;
}
export interface FileWindowArgs {
    offset?: number;
    length?: number;
}
export interface FilePreviewArgs {
    sessionId: string;
    target: DeliverableTarget;
    format: "pdf";
    expectedSourceVersion?: string;
    /** PDF identity from file/preview/stat. */
    expectedVersion?: string;
}
export interface FileResourceArgs {
    sessionId: string;
    target: DeliverableTarget;
    /** URL-encoded relative path, decoded once on the host; no query or fragment. */
    relativePath: string;
    expectedSourceVersion?: string;
    expectedVersion?: string;
}
export interface FileResourceStatValue {
    name: string;
    bytes: number;
    version: string;
    sourceVersion: string;
}
export interface FilePreviewStatValue extends FileResourceStatValue {
    missingFonts: string[];
}
export interface FilePreviewReadValue {
    data: string;
    length: number;
    offset: number;
    bytes: number;
    eof: boolean;
    version: string;
    sourceVersion: string;
}
/** One tool's runtime state as the phone reports it (self-report, advisory). */
export interface DeviceCapabilityReport {
    /** Tool id, e.g. `fs.read`, `calendar.read`, `notify`. */
    id: string;
    /** Per-tool schema revision, for independent evolution. */
    v: number;
    /** Self-reported scopes; the bridge cross-checks against its own grant store. */
    granted?: string[];
    state: "granted" | "partial" | "denied" | "unavailable" | "unsupported";
}
/** Bridge-side verdict after intersecting phone report and stored grants. */
export interface DeviceEffectiveTool {
    id: string;
    v: number;
    scopes: string[];
    state: DeviceCapabilityReport["state"];
}
/** One stored device grant (bridge is the authorization authority, §5.12.4). */
export interface DeviceGrantInfo {
    bindingId: string;
    deviceId: string;
    toolId: string;
    scope: string;
    grantedAt: number;
    expiresAt?: number;
    grantedBy: "phone" | "desktop";
    authEpoch: number;
}
/**
 * `workspace/list` value (protocol §5.8.1). Read-only, re-read on every call —
 * the bridge reads the workspace registry's synchronous in-memory projection,
 * so this is NOT a stream and carries no baseline/incremental state.
 */
export interface WorkspaceListValue {
    /** Registry order (`workspaceIds`); the phone must not re-sort. */
    items: WorkspaceSummary[];
    /**
     * Sessions in the host's archived set (§5.8.2). The phone uses this set to
     * mark archived rows and to offer the three-way filter; it is authoritative
     * for `SessionSummary.archived`.
     */
    archivedSessionIds: string[];
    /**
     * Registry-global pin set, most recently pinned first (§5.8.4). Pinned
     * sessions are projected first by `session/list`, so this array is also the
     * display order of the pinned block.
     *
     * Absent when the host exposes no pin set at all (older bridge): the phone
     * must then hide every pin affordance instead of assuming an empty set.
     */
    pinnedSessionIds?: string[];
    /**
     * Bridge-configured default Workspace for new sessions (protocol §5.9.2).
     * Absent when the host configures none or cannot resolve it. This is NOT
     * DSH's first-use default Workspace, which has no public read accessor.
     */
    defaultWorkspaceId?: string;
}
