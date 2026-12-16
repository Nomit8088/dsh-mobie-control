import { type InputEvidence } from "./task-input-receipts.js";
import { type BotTaskInputChunkResponseWire } from "@dsh-mobile/protocol";
/** Protocol-derived hard limits plus adapter-local staging capacity defaults. */
export declare const TASK_INPUT_STAGING_LIMITS: Readonly<{
    /** Raw bytes per task/input/chunk (same constant as the D2 request parser). */
    chunkBytes: number;
    /** Largest single reference (same constant as the D2 request parser). */
    maxBytes: number;
    /** Most attachments one accepted command may cite (D2 BotTaskInputAttachmentWire bound). */
    maxReferencesPerInput: 8;
    /** Adapter-local staging capacity: unfinished groups kept at once. */
    maxActiveGroups: 8;
    /** Adapter-local staging capacity: reserved bytes of all groups until cleanup succeeds. */
    maxStagedBytes: number;
    maxPendingReceipts: 1024;
    maxArchivedReceipts: 4096;
    /** Adapter-local lifetime from first chunk. */
    ttlMs: 120000;
}>;
/** Smallest binding the authority callback must re-read and return on every call. */
export interface TaskInputStagingBinding {
    /** Legacy, incomplete coordinates permit only same-instance reads. */
    readonly hostId?: string;
    readonly workspaceId?: string;
    readonly deviceId?: string;
    readonly threadId?: string;
    readonly accountEpoch?: number;
    readonly nodeEpoch?: number;
    readonly botGrantEpoch?: number;
    readonly deviceEpoch?: number;
    readonly grantEpoch?: number;
    readonly switchRevision?: number;
    readonly platformId: string;
    readonly accountId: string;
    readonly nodeId: string;
    readonly botId: string;
    readonly spaceId: string;
    readonly taskId: string;
    readonly sessionId: string;
    readonly bindingRevision: number;
}
/**
 * The node-issued reference as known by the original target. This is not read
 * from a real session: the caller supplies it from its own task/reference state.
 * `referenceId` itself is opaque wire text; no path is ever accepted.
 */
export interface TaskInputStagingReference {
    readonly referenceId: string;
    readonly digest: string;
    readonly bytes: number;
    readonly name: string;
    readonly mime?: string;
    readonly destinationTaskId: string;
    readonly destinationBindingRevision: number;
    readonly spaceId: string;
    /** Trusted time (ms); at or after this instant the reference is expired. */
    readonly expiresAt: number;
}
/**
 * Authority seam. `recheck()` must re-read the current connection, task binding
 * and execution/policy lease and throw (a BridgeError) when they no longer allow
 * this task input staging. `reference()` returns the node-issued record for the
 * exact reference, or null. `now()` is the trusted clock in ms.
 */
export interface TaskInputStagingAuthority {
    recheck(): TaskInputStagingBinding;
    reference(referenceId: string): TaskInputStagingReference | null;
    now(): number;
}
export interface TaskInputStagingOptions {
    /** Dedicated private directory: no shared workspace, no default. */
    readonly directory: string;
    readonly maxActiveGroups?: number;
    readonly maxStagedBytes?: number;
    readonly ttlMs?: number;
    readonly maxPendingReceipts?: number;
    readonly maxArchivedReceipts?: number;
    /** Injectable opaque `attachmentRef` generator (tests). Must be a task token. */
    readonly newAttachmentRef?: () => string;
}
export type TaskInputStagingState = "staging" | "verified" | "consumed" | "failed";
/** Path-free view returned to the host for diagnostics/tests. Never carries a path. */
export interface TaskInputStagingRecordView {
    readonly referenceId: string;
    readonly state: TaskInputStagingState;
    readonly nextOffset: number;
    readonly bytes: number;
    readonly digest: string;
    readonly name: string;
    readonly mime?: string;
    readonly attachmentRef?: string;
    readonly consumedCommandId?: string;
    readonly consumedRequestId?: string;
    readonly consumedAt?: number;
}
export interface TaskInputCommandAssociation {
    readonly taskId: string;
    readonly bindingRevision: number;
    readonly commandId: string;
    readonly requestId: string;
    /** Only verified `BotTaskInputAttachmentWire` metadata from the target message payload. */
    readonly attachments: unknown;
}
/**
 * Isolated, in-process staging store for `task/input/chunk`.
 *
 * Bytes live only in `directory` (created 0700, files 0600, hashed file names)
 * and in memory only as offsets. The store never follows a symlink, never
 * deletes a file it did not name, and never includes a path in an error/view.
 */
export declare class TaskInputStagingStore {
    readonly directory: string;
    private readonly receipts;
    private owner?;
    private recoveryBlocked;
    private revocationFailed;
    private readonly maxActiveGroups;
    private readonly maxStagedBytes;
    private readonly ttlMs;
    private readonly newAttachmentRef;
    private readonly records;
    /** Last binding this exact authority object proved. A later recheck failure may only clear that subject. */
    private readonly lastBound;
    constructor(options: TaskInputStagingOptions);
    private assertOpen;
    private openDirectory;
    /**
     * Startup crash cleanup: every staging part left by a previous process is
     * dropped. Staging is not durable authority, so reopening never resumes it.
     * Returns counts only (no names or paths).
     */
    recover(): {
        removed: number;
        bytes: number;
    };
    private filePath;
    private releaseBytes;
    private dropRecord;
    /** Drop every group past its deadline. Returned count is diagnostic only. */
    expire(now: number): number;
    /** Drop only the records of one proven binding (this authority's own failure, never another subject). */
    private dropBinding;
    /** Clear all staging for one account (called by the host's revocation path). */
    revokeAccount(accountId: string): number;
    /** Clear every staging group (host stop / policy change). */
    revokeAll(): number;
    private markRevoked;
    private clearParts;
    /**
     * Process one `task/input/chunk` request.
     *
     * The request must already be the D2 wire payload (no scope in it). The
     * caller passes the current authority snapshot separately. Every exit path
     * either returns a parser-valid {@link BotTaskInputChunkResponseWire} or
     * throws a BridgeError after dropping this reference's staging.
     */
    chunk(authority: TaskInputStagingAuthority, raw: unknown): BotTaskInputChunkResponseWire;
    /**
     * Record that the host accepted the original target message command carrying
     * these exact `BotTaskInputAttachmentWire` entries. This is the only path
     * that produces `consumed` fields; `verified` alone never does.
     */
    associateCommand(authority: TaskInputStagingAuthority, input: TaskInputCommandAssociation): readonly TaskInputStagingRecordView[];
    /** Before crossing the host boundary. Only the first durable reservation permits one dispatch. */
    prepareCommand(authority: TaskInputStagingAuthority, input: TaskInputCommandAssociation): void;
    private recordCommand;
    private validateQuery;
    /** Missing or pending evidence means unknown, never permission to retry. */
    receiptEvidence(authority: TaskInputStagingAuthority, query: Omit<TaskInputCommandAssociation, "attachments">): readonly InputEvidence[];
    commandReceipts(authority: TaskInputStagingAuthority, query: Omit<TaskInputCommandAssociation, "attachments">): readonly TaskInputStagingRecordView[];
    /** Path-free diagnostic read of one staging record (null when it does not exist). */
    inspect(authority: TaskInputStagingAuthority, referenceId: string): TaskInputStagingRecordView | null;
    /** Dispose of the in-process state and its staging files (idempotent). */
    dispose(): void;
    private assertRequestBinding;
    private assertReference;
    private checkQuota;
    private createPart;
    private writePart;
    private readWindow;
    private fullDigest;
    private openPart;
    private readPart;
    private receipt;
    private recheckUnchanged;
    private matchesAttachment;
    private view;
}
/**
 * Host-side admission status. Reading the local public DSH interface proves a
 * route exists from `fileUploads.uploadStream` to a `file` prompt part, but it
 * does NOT prove the managed task host actually can call it, that a real
 * prompt accepts it, or that any model reads the bytes. Until those are shown
 * with a controlled host proof this stays `unavailable`; `verified` must never
 * be reported as consumed from this status.
 */
export declare const TASK_INPUT_HOST_ADMISSION: Readonly<{
    status: "unavailable";
    reason: "host-attachment-path-unproven";
    evidence: Readonly<{
        transportValidation: "proven-by-adapter";
        acceptance: "interface-read-only-not-run";
        inputInclusion: "interface-read-only-not-run";
        actualReading: "unproven";
    }>;
}>;
