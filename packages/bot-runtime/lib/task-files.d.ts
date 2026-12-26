import type { DatabaseSync } from "node:sqlite";
import { type BotTaskExportChunkResponseWire, type BotTaskExportListResponseWire, type BotTaskExportSource, type BotTaskFileAction, type BotTaskFileChangeResponse, type BotTaskFileExportsResponse, type BotTaskFileListResponse, type BotTaskFileReadResponse, type BotTaskFileSnapshotResponse, type BotTaskFileView } from "@dsh-mobile/protocol";
import type { BotAdmissionController } from "./admission.ts";
import type { BotLedger } from "./ledger.ts";
import { type TaskScope } from "./task-context.ts";
import type { TaskService, TaskViewHostInfo } from "./task-service.ts";
/** Default per (account, bot, space) snapshot quota. */
export declare const DEFAULT_TASK_FILE_QUOTA_BYTES: number;
/** Default retention for unpinned ready snapshots (design 07: 90 days). */
export declare const DEFAULT_TASK_FILE_RETENTION_MS: number;
/** Upper bound for one snapshot copy (128 chunk round trips at most). */
export declare const TASK_FILE_COPY_TIMEOUT_MS: number;
/** `snapshot` replies within this window; longer copies continue and are observed through list/get. */
export declare const DEFAULT_TASK_FILE_RESPONSE_WAIT_MS = 20000;
/** Concurrent copies per (account, Bot, space) and per node. Excess requests get retryable `transport/rate-limited`. */
export declare const TASK_FILE_MAX_COPIES_PER_SCOPE = 2;
export declare const TASK_FILE_MAX_COPIES_PER_NODE = 4;
/** One bound task session the node may read declared deliverables from. */
export interface TaskExportTarget {
    readonly taskId: string;
    readonly hostId: string;
    readonly sessionId: string;
    readonly bindingRevision: number;
}
/** Read-only Bridge v2 export reader (`task/export/list`, `task/export/chunk`). Implementations validate wire shapes. */
export interface TaskExportReader {
    list(target: TaskExportTarget): Promise<BotTaskExportListResponseWire>;
    chunk(target: TaskExportTarget, request: {
        readonly source: BotTaskExportSource;
        readonly sourceVersion: string;
        readonly offset: number;
        readonly length: number;
    }): Promise<BotTaskExportChunkResponseWire>;
    /** Release any channel kept open across chunks. */
    close?(): void;
}
type TrackOperation = <T>(authorize: () => void, parent: AbortSignal, run: (signal: AbortSignal) => Promise<T>) => Promise<T>;
/** Per-call authority supplied by the authenticated transport. */
export interface TaskFileCallContext {
    readonly scope: TaskScope;
    /** Full per-RPC fence (connection, runtime access, DSH switch revision). */
    readonly assertAccess: () => void;
    /** Grant-only fence used during a copy (no connection liveness). Defaults to {@link assertAccess}. */
    readonly checkGrant?: () => void;
    /** Current host grant, switch revision and cached reachability; null when no longer authorized. */
    readonly resolveHost: (hostId: string) => TaskViewHostInfo | null;
    readonly signal?: AbortSignal;
    /** Bridge reader bound to the caller; absent when the node cannot reach hosts. */
    readonly createReader?: (authorize: () => void, signal: AbortSignal) => TaskExportReader;
    /** Registers the copy with `BotDshDispatch.enforcePolicy()` so a revocation aborts it immediately. */
    readonly trackOperation?: TrackOperation;
}
/** Positive revocation evidence for a stored scope: `ok`, `revoked`, or `unknown` (no fresh policy; never revoke). */
export type TaskFileAuthorityCheck = (scope: {
    readonly accountId: string;
    readonly botId: string;
    readonly spaceId: string;
    readonly threadId: string;
    /** Owner identity: a different device or any bumped epoch can never reach these rows again. */
    readonly deviceId: string;
    readonly deviceEpoch: number;
    readonly accountEpoch: number;
    readonly nodeEpoch: number;
    readonly botGrantEpoch: number;
    readonly hostId: string;
    readonly grantEpoch: number;
    readonly switchRevision: number;
}) => "ok" | "revoked" | "unknown";
export interface TaskFileStoreOptions {
    readonly db: DatabaseSync;
    readonly tasks: TaskService;
    /** Node data directory; blobs live under `<dataDir>/task-files/{blobs,staging}` with node-generated names only. */
    readonly dataDir: string;
    readonly now?: () => number;
    readonly quotaBytes?: number;
    readonly retentionMs?: number;
    readonly copyTimeoutMs?: number;
    /** How long `snapshot` waits for the copy before replying `copying` (App RPC timeout is 30 s). */
    readonly responseWaitMs?: number;
    /** Stored-scope authority check used by {@link TaskFileStore.enforce} (policy apply, DSH toggle, revocation). */
    readonly authority?: TaskFileAuthorityCheck;
}
/**
 * P4-D node-held immutable deliverable snapshots (design 07).
 *
 * Metadata lives in the ledger SQLite (`task_file_snapshots`, `task_file_exports`); content lives in
 * `<dataDir>/task-files/blobs/<snapshotId>.bin`. Every path segment is node-generated, every directory is
 * checked with `lstat` + `realpath` containment, and blobs are opened with `O_NOFOLLOW`. Partial bytes are only
 * ever written to `staging/` and are published with one atomic rename after the full length and SHA-256 match.
 */
export declare class TaskFileStore {
    #private;
    constructor(options: TaskFileStoreOptions);
    get quotaBytes(): number;
    get retentionMs(): number;
    /** `bot/task/file/list`: this owner's snapshots, newest first, optionally for one task. Never dials a host. */
    list(ctx: TaskFileCallContext, args: {
        taskId?: string;
        cursor?: string;
        limit?: number;
    }): BotTaskFileListResponse;
    /** Bounded snapshot views for one task (`bot/task/get.files`). Caller has already authorized the task. */
    filesForTask(scope: TaskScope, taskId: string, resolveHost: TaskFileCallContext["resolveHost"]): BotTaskFileView[];
    /** `bot/task/file/exports`: ask the host for declared deliverables of the bound task session. */
    exports(ctx: TaskFileCallContext, taskIdArg: string): Promise<BotTaskFileExportsResponse>;
    /** `bot/task/file/snapshot`: copy one declared version into an immutable node snapshot. */
    snapshot(ctx: TaskFileCallContext, taskIdArg: string, exportId: string): Promise<BotTaskFileSnapshotResponse>;
    /** Await one in-flight copy (tests and shutdown). Resolves immediately when none is running. */
    waitForCopy(snapshotId: string): Promise<void>;
    get hasActiveWork(): boolean;
    /** Abort every in-flight copy (shutdown). Their rows end `failed`/`revoked`; staging files are removed. */
    close(): Promise<void>;
    private runCopy;
    /** `bot/task/file/read`: one window of a ready snapshot. Works while the source host is offline. */
    read(ctx: TaskFileCallContext, args: {
        snapshotId: string;
        digest: string;
        offset: number;
        length: number;
    }): Promise<BotTaskFileReadResponse>;
    /** `bot/task/file/change`: pin, unpin or delete one snapshot. Delete removes the blob and the record. */
    change(ctx: TaskFileCallContext, args: {
        snapshotId: string;
        action: BotTaskFileAction;
    }): Promise<BotTaskFileChangeResponse>;
    private maybePrune;
    private isExpired;
    /** Expire unpinned ready snapshots past retention and drop stale export tokens. Pinned files are never pruned. */
    prune(now?: number): number;
    /** Apply the configured authority check (no-op without one). Called on policy apply, DSH toggle and login revocation. */
    enforce(): number;
    /**
     * Mark every snapshot whose stored scope lost authority as `revoked` and delete its blob.
     * Only positive evidence (`revoked`) acts: `unknown` (no fresh signed policy) never deletes anything,
     * and reads stay blocked by the live runtime fence in the meantime. Aborts in-flight copies of revoked scopes.
     */
    revokeUnauthorized(check: TaskFileAuthorityCheck): number;
    /** Remove every snapshot (records, blobs) of one `(botId, accountId)` when the Bot or the account is deleted. */
    purge(botId: string, accountId?: string): Promise<number>;
    /** Remove every snapshot of an account (account deprovisioning). */
    purgeAccount(accountId: string): Promise<number>;
    /** Bytes currently reserved or stored for one `(accountId, botId, spaceId)`. */
    usage(accountId: string, botId: string, spaceId: string): number;
    /** Remove blobs of non-ready rows and stray staging files. Failures are retried on the next call. */
    cleanupBlobs(): Promise<void>;
    /** Coalesce blob sweeps; a request that arrives mid-sweep triggers one more pass so new revocations are never skipped. */
    private scheduleBlobCleanup;
    /** Await any in-flight blob cleanup (tests and shutdown). */
    settle(): Promise<void>;
    private copy;
    /**
     * `revoked` only when the node's own authority check fails now. A Bridge-reported `permission/denied` or
     * `dsh/target-changed` (binding mismatch) is not local evidence: it ends this copy as `failed(copy_failed)`
     * and never touches other snapshots.
     */
    private classify;
    private authorizer;
    private hostAuthorized;
    private exportTarget;
    private exportId;
    /** Idempotency key: owner, task, host, bound session, declared source and exact version. */
    private findBySource;
    /** A new attempt for the same version replaces earlier failed/conflict attempts (they hold no blob or quota). */
    private clearRetries;
    private row;
    private owner;
    private view;
    private snapshotResponse;
    private checked;
    private atomic;
    private dirs;
    private readBlob;
    private removeBlob;
    private unlinkQuiet;
}
/** Validate an App-supplied task id before it reaches SQL (task RPC frames are pre-validated; this is defence in depth). */
export declare function isTaskFileTaskId(value: unknown): value is string;
/**
 * Build the stored-scope authority check from the verified signed policy and the local DSH switch.
 * `revoked` requires a fresh verified policy (positive evidence). Without one the answer is `unknown`.
 */
export declare function createTaskFileAuthorityCheck(deps: {
    readonly admission: Pick<BotAdmissionController, "loadFreshPolicy" | "checkAccountBotAccess" | "managedSkillSpace">;
    readonly ledger: Pick<BotLedger, "getDshDispatchSettings" | "threads">;
}): TaskFileAuthorityCheck;
export {};
