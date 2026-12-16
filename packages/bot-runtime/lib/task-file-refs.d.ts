import type { DatabaseSync } from "node:sqlite";
import { type BotTaskFileAttachPreviewResponse, type BotTaskFileAttachResponse, type BotTaskFileReferenceView, type BotTaskInputAttachmentWire, type BotTaskInputChunkRequestWire } from "@dsh-mobile/protocol";
import { type TaskCommand } from "@dsh-mobile/protocol/task-journal";
import { type TaskScope } from "./task-context.ts";
import type { TaskFileAuthorityCheck, TaskFileCallContext, TaskFileStore } from "./task-files.ts";
import type { TaskService } from "./task-service.ts";
/**
 * N3 (P5) fixed-version task file references: node side of `bot/task/file/attach/preview`,
 * `bot/task/file/attach` and the explicit `bot/task/send.fileReferenceIds` pre-send check.
 *
 * Independent adapter: it shares the ledger SQLite with {@link TaskFileStore} and {@link TaskService},
 * reads their rows, and writes only `task_file_references`. It is not wired into transport and
 * publishes no capability; the transport keeps rejecting `fileReferenceIds` until a host input proof exists.
 *
 * Lifecycle: preview (read-only, stateless HMAC confirmation) → attach (`issued`, no bytes, no quota,
 * no snapshot/task/event change; same confirmation replays to the same reference) → checkSend (read-only)
 * → associate with the original `(taskId, commandId, requestId)` (`staging`, idempotent) → stage chunks
 * (`verified`, target staging only) → consume with a host acceptance proof (`consumed`).
 */
/** Short confirmation window between preview and attach. */
export declare const TASK_FILE_REFERENCE_CONFIRM_TTL_MS: number;
/** Default lifetime of an issued reference (also capped by snapshot retention and task expiry). */
export declare const DEFAULT_TASK_FILE_REFERENCE_TTL_MS: number;
/** Live (issued/staging/verified) references per destination task. */
export declare const TASK_FILE_REFERENCE_MAX_LIVE_PER_TASK = 32;
/** Total bytes of all references in one task input. */
export declare const TASK_FILE_REFERENCE_MAX_INPUT_BYTES: number;
/** Exact destination coordinates a reference is bound to. Never exposed on the App wire except taskId/revision. */
export interface TaskFileReferenceTarget {
    readonly taskId: string;
    readonly hostId: string;
    readonly sessionId: string;
    readonly bindingRevision: number;
    readonly grantEpoch: number;
    readonly switchRevision: number;
}
/** The original target message command a reference set belongs to. Lookups use exactly these three IDs. */
export interface TaskFileReferenceCommand {
    readonly taskId: string;
    readonly commandId: string;
    readonly requestId: string;
}
/**
 * Positive host evidence that the exact target session admits prompt file parts built from Bridge-staged
 * attachments. Without it every send carrying references is refused before any write or host call.
 */
export interface TaskFileInputProof {
    readonly kind: "prompt-file-part";
    readonly hostId: string;
    readonly sessionId: string;
    readonly bindingRevision: number;
}
/** Host acceptance of one target message command that actually admitted the listed attachments. */
export interface TaskFileConsumeProof {
    readonly taskId: string;
    readonly commandId: string;
    readonly requestId: string;
    readonly sessionId: string;
    readonly bindingRevision: number;
    readonly attachmentRefs: readonly string[];
}
/** Minimal interface the Bridge/host side must supply. Implementations validate their own wire. */
export interface TaskFileInputHost {
    /** Proof for this exact target, or null when the host cannot prove prompt file input. */
    inputProof(target: TaskFileReferenceTarget): TaskFileInputProof | null;
    /** Bridge `task/input/chunk` for the target; returns the raw wire receipt. */
    chunk(target: TaskFileReferenceTarget, request: BotTaskInputChunkRequestWire, signal: AbortSignal): Promise<unknown>;
}
export interface TaskFileReferenceStoreOptions {
    readonly db: DatabaseSync;
    readonly tasks: TaskService;
    readonly files: TaskFileStore;
    readonly now?: () => number;
    /** HMAC key for stateless preview confirmations (≥ 32 bytes). Defaults to a per-process random key. */
    readonly confirmationKey?: Uint8Array;
    readonly referenceTtlMs?: number;
}
/** Per-call authority (same shape the transport already builds for `bot/task/file/*`). */
export type TaskFileReferenceCallContext = Pick<TaskFileCallContext, "scope" | "assertAccess" | "resolveHost" | "signal">;
/** Read-only result of {@link TaskFileReferenceStore.checkSend}. */
export interface TaskFileReferenceSendPlan {
    readonly owner: string;
    readonly target: TaskFileReferenceTarget;
    readonly references: readonly {
        readonly referenceId: string;
        readonly revision: number;
    }[];
    readonly bytes: number;
}
/**
 * The original three IDs of a target message command, computed exactly like the task journal
 * (`requestId = task_<hash(identity)>`) so references can be associated before the first write.
 */
export declare function taskFileReferenceCommand(command: Pick<TaskCommand, "platformId" | "accountId" | "nodeId" | "botId" | "spaceId" | "hostId" | "taskId" | "commandId" | "kind">): TaskFileReferenceCommand;
export declare class TaskFileReferenceStore {
    #private;
    constructor(options: TaskFileReferenceStoreOptions);
    /** `bot/task/file/attach/preview`: read-only. No row, no quota, no event; the confirmation is a stateless MAC. */
    preview(ctx: TaskFileReferenceCallContext, args: {
        snapshotId: string;
        digest: string;
        destinationTaskId: string;
        destinationBindingRevision: number;
    }): BotTaskFileAttachPreviewResponse;
    /**
     * `bot/task/file/attach`: verify the confirmation against the current facts and record one `issued`
     * reference. Replaying the same confirmation returns the same reference; it never creates a second one.
     */
    attach(ctx: TaskFileReferenceCallContext, args: {
        snapshotId: string;
        digest: string;
        destinationTaskId: string;
        destinationBindingRevision: number;
        confirmationId: string;
    }): BotTaskFileAttachResponse;
    /** `bot/task/get.fileReferences`: bounded views of one destination task (caller authorized the task). */
    referencesForTask(scope: TaskScope, taskId: string, resolveHost: TaskFileCallContext["resolveHost"]): BotTaskFileReferenceView[];
    /**
     * Read-only pre-send check for `bot/task/send.fileReferenceIds`. Throws before any write, host call or
     * command creation. Missing host input proof is `capability/unavailable`: references are never dropped
     * so the text alone could be sent.
     */
    checkSend(ctx: TaskFileReferenceCallContext, taskIdArg: string, ids: readonly string[], host: TaskFileInputHost | undefined): TaskFileReferenceSendPlan;
    /**
     * Persist the association of a checked plan with the original target message command. Idempotent: the same
     * plan and the same three IDs return the stored association; any other command, a changed reference or a
     * command already journaled without these references is `file/conflict` and writes nothing.
     */
    associate(ctx: TaskFileReferenceCallContext, plan: TaskFileReferenceSendPlan, command: TaskFileReferenceCommand): BotTaskFileReferenceView[];
    /**
     * Transfer every `staging` reference of one command to the target staging area through `task/input/chunk`.
     * Already `verified` references are returned without resending. Returns the attachment metadata for the
     * target message payload. Any failure marks the command's unfinished references `failed`/`revoked`; the
     * caller must then not dispatch the command (no automatic retry).
     */
    stage(ctx: TaskFileReferenceCallContext, command: TaskFileReferenceCommand, host: TaskFileInputHost | undefined): Promise<readonly BotTaskInputAttachmentWire[]>;
    /**
     * Record that the target message command admitted the attachments. Requires a host acceptance proof whose
     * three IDs, session, revision and attachment set match exactly. Idempotent for the same command.
     */
    consume(ctx: TaskFileReferenceCallContext, command: TaskFileReferenceCommand, proof: TaskFileConsumeProof): BotTaskFileReferenceView[];
    /** Lost-response lookup: only the original `(taskId, commandId, requestId)`; never a task-wide or newest search. */
    byCommand(scope: TaskScope, command: TaskFileReferenceCommand, resolveHost: TaskFileCallContext["resolveHost"]): BotTaskFileReferenceView[];
    /** Mark live references of positively revoked stored scopes `revoked`. `unknown` never changes anything. */
    revokeUnauthorized(check: TaskFileAuthorityCheck): number;
    /** Persist lazy expiry of live references (views already show it). */
    prune(now?: number): number;
    /** Remove references of one Bot (optionally one account) on Bot/account deletion. */
    purge(botId: string, accountId?: string): number;
    /** Remove every reference of an account (account deprovisioning). */
    purgeAccount(accountId: string): number;
    private transfer;
    /** Per-chunk fence: caller access, host grant, live row still staged for this exact command and target. */
    private fence;
    private classify;
    /** Snapshot and destination checks shared by preview and attach. */
    private resolve;
    /** Current confirmed, bound, unexpired destination; never dials a host and never writes. */
    private currentTarget;
    private requireUsable;
    private replayed;
    private mac;
    private macEquals;
    private proofMatches;
    private commandJournaled;
    private commandRows;
    private taskRecord;
    private snapshot;
    private snapshotExpired;
    private byConfirmation;
    private row;
    private rowTarget;
    private hostAuthorized;
    private owner;
    private view;
    private atomic;
}
