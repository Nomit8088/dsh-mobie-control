import { DatabaseSync } from "node:sqlite";
import { TaskJournal, type TaskCommand, type TaskReceipt } from "@dsh-mobile/protocol/task-journal";
import type { BotDshRequestScope } from "./bot-dsh-transport.ts";
import { type TaskAction } from "./task-host.ts";
import type { TaskResource, TaskResourceClaims, TaskResourceConflict } from "./task-resource-claims.ts";
import type { TaskEnvironments } from "./task-environment.ts";
import type { WorkspaceRegistryLike } from "./workspaces.ts";
export declare const DEFAULT_CORDIS_TASK_LEASE_WINDOW_MS = 35000;
export declare const MAX_CORDIS_TASK_LEASE_TTL_MS = 60000;
/**
 * How long a task session stays readable for `/mobile/bot-v2` read methods after its last recorded activity
 * (the newest bind/submit `expiresAt`). Revocation, tombstones and grant rotation end reads immediately.
 */
export declare const TASK_READ_WINDOW_MS: number;
export declare const ALL_TASK_ACTIONS: readonly TaskAction[];
/** Minimal Cordis `SessionEvent` shape read from / appended to DSH 0.2.2-rc.4+. */
export interface CordisSessionEventLike {
    readonly type: string;
    readonly seq: number;
    readonly time: number;
    readonly data: Record<string, unknown>;
    readonly surfaceOp?: string;
    readonly sourceEventSeqs?: readonly number[];
    readonly ignorable?: true;
}
export interface CordisUserMessageLike {
    readonly id: string;
    readonly role?: string;
    readonly source?: {
        readonly kind?: string;
        readonly rpcId?: string;
    };
    readonly content?: unknown;
}
export interface TaskSessionLike {
    readonly id: string;
    readonly seq: number;
    readonly inheritedEventCount?: number;
    snapshotEvents?(offset?: number): readonly CordisSessionEventLike[];
}
export interface TaskSessionStoreLike {
    get(sessionId: string): TaskSessionLike | undefined;
    flush?(session: TaskSessionLike): Promise<boolean | void>;
}
export interface TaskAgentInboxLike {
    readonly nextTurn: readonly CordisUserMessageLike[];
    readonly nextStep: readonly CordisUserMessageLike[];
    remove(messageId: string): boolean;
    clear?(): void;
}
export interface TaskAgentLike {
    readonly id: string;
    readonly session: TaskSessionLike;
    readonly status: "idle" | "running";
    readonly inbox: TaskAgentInboxLike;
    cancel(cause: {
        readonly kind: "user";
    }, options?: {
        readonly keepInbox?: boolean;
    }): void;
    whenIdle?(): Promise<void>;
}
export interface TaskAgentRegistryLike {
    get(sessionId: string): TaskAgentLike | undefined;
}
export interface TaskSessionHandleLike {
    readonly id: string;
    readonly header?: {
        readonly id?: string;
        readonly cwd?: string;
        readonly createdAt?: number;
    };
    readonly inheritedEventCount?: number;
    readonly access: "read" | "write";
    read(offset?: number, length?: number): Promise<{
        readonly events: readonly CordisSessionEventLike[];
    }>;
    append(events: readonly CordisSessionEventLike[]): Promise<void>;
    flush(): Promise<void>;
    close(): Promise<void>;
}
export interface TaskSessionPersistenceLike {
    open(sessionId: string, access: "read" | "write"): Promise<TaskSessionHandleLike>;
    flush?(): Promise<void>;
}
export interface TaskSessionControllerPageRecordLike {
    readonly type?: string;
    readonly event?: CordisSessionEventLike;
}
export interface TaskSessionControllerLike {
    create(request: Record<string, unknown>): Promise<{
        sessionId: string;
    }>;
    prompt(request: {
        sessionId: string;
        requestId: string;
        mode: "queue" | "steer";
        content: readonly {
            type: "text";
            text: string;
        }[];
    }, signal: AbortSignal): Promise<{
        accepted?: boolean;
    }>;
    cancel?(request: {
        sessionId: string;
    }): Promise<unknown>;
    updateQueue?(request: {
        sessionId: string;
        itemId: string;
        action: {
            kind: "remove";
        };
    }): Promise<unknown>;
    list?(request: unknown, signal: AbortSignal): Promise<{
        items: readonly Record<string, unknown>[];
    }>;
    /**
     * Real DSH 0.2.2-rc.4 `SessionController.page` (deprecated alias of `events`): one backwards, message-aligned page.
     * `throughSeq` is the inclusive cut, `beforeSeq` the exclusive upper offset of an older page; `cursor` echoes the cut.
     */
    page?(request: {
        address: {
            kind: "session";
            sessionId: string;
        };
        throughSeq?: number;
        beforeSeq?: number;
        maxMessages?: number;
    }, signal: AbortSignal): Promise<{
        records?: readonly TaskSessionControllerPageRecordLike[];
        cursor?: number;
        hasMore?: boolean;
    }>;
}
export interface TrustedClockSample {
    readonly now: number;
    readonly trusted: boolean;
}
/**
 * Applied grant state for one `(accountId, nodeId)`.
 * - `granted`: a committed, in-window policy carries this grant epoch.
 * - `revoked`: a committed, in-window policy definitely no longer grants this pair (permanent withdrawal).
 * - `unavailable`: authority is fenced, halted, unloaded, outside its window, or time is untrusted (temporary).
 *   R11: a temporary fence takes no active step. New work is refused by `authorize()` and grant checks, leases are
 *   not renewed, and live Bot work stops when its 35 s monotonic execution lease runs out. Nothing is tombstoned
 *   unless the lease expires.
 */
export type CordisGrantState = {
    readonly state: "granted";
    readonly epoch: number;
} | {
    readonly state: "revoked";
} | {
    readonly state: "unavailable";
};
/** Result of {@link CordisTaskHost.taskSessionReadState}. */
export type TaskSessionReadState = "readable" | "denied" | "gone" | "unavailable";
type ClaimAcquireResult = ReturnType<TaskResourceClaims["acquire"]>;
type ClaimBlocked = Exclude<ClaimAcquireResult, {
    state: "acquired";
}>;
/**
 * Trusted host configuration (never RPC data) that makes `submit` take an exclusive host-wide resource claim before
 * any op row, lease or prompt. Omitted by default: without it the host behaves exactly as before.
 */
export interface CordisTaskResourceClaims {
    /** Durable host-wide ledger shared by every process on this host. The caller owns and closes it. */
    readonly ledger: Pick<TaskResourceClaims, "acquire" | "release" | "active">;
    /**
     * Every directory, file, port, service and dependency the exact command may touch, from host-side configuration.
     * `null` (or a throw) means the inventory is unknown, so the submit is refused.
     */
    resourcesFor(command: TaskCommand, target: {
        readonly hostId: string;
        readonly workspaceId: string;
        readonly sessionId: string;
    }): readonly TaskResource[] | null;
    /**
     * Optional read-only overlap view of the workspace against every active claim (A4). Discovery never shows an
     * overlapping workspace as idle, and bind creates no session while it reports anything but `clear`. It is not a
     * mutex: only `ledger.acquire` in submit excludes a concurrent claim. Omitted: the earlier behaviour.
     */
    conflicts?(target: {
        readonly hostId: string;
        readonly workspaceId: string;
    }): TaskResourceConflict;
}
/** @deprecated Only for callers of the older adapter. A thrown error never proves non-execution. */
export declare class TaskResourcesBlockedError extends Error {
    readonly state: ClaimBlocked["state"];
    readonly reason: ClaimBlocked["reason"];
    readonly kind?: TaskResource["kind"];
    constructor(blocked: ClaimBlocked);
}
/** Diagnostic projection of one persisted claim row (no paths). */
export interface CordisResourceClaimRecord {
    commandId: string;
    requestId: string;
    sessionId: string;
    state: "acquiring" | "held" | "refused" | "released";
    releasable: boolean;
    claimId?: string;
    reason?: string;
}
/**
 * T4 diagnostic: a managed root whose stop was needed but not delivered, because the host has no atomic stop of the
 * original turn. Nothing was sent to DSH; the claim stays held. Cleared once the original Bot turn is proven ended.
 */
export interface CordisStopUndeliveredRecord {
    sessionId: string;
    /** Open Bot commands of this root whose run may still be live. */
    commandIds: string[];
    /** Why a stop was needed: tombstone or root stop reason. */
    cause: string;
    attempts: number;
    firstAt: number;
    lastAt: number;
}
export interface CordisTaskHostOptions {
    tools?: {
        guard?(fn: (exec: {
            name: string;
            agent?: {
                session: TaskSessionLike;
            };
        }) => string | undefined): () => void;
    };
    /** Absolute path to the durable SQLite database (`<dataDir>/task-host.sqlite`). */
    dbPath: string;
    hostId: string;
    sessionController: TaskSessionControllerLike;
    sessions?: () => TaskSessionStoreLike | undefined;
    agents?: () => TaskAgentRegistryLike | undefined;
    sessionPersistence?: () => TaskSessionPersistenceLike | undefined;
    taskEnvironments?: TaskEnvironments;
    workspaceRegistry?: () => WorkspaceRegistryLike | undefined;
    /** Currently applied Bot host grant epoch for `(accountId, nodeId)`, or undefined when revoked/unavailable/untrusted. */
    grant: (accountId: string, nodeId: string) => number | undefined;
    /**
     * Optional three-state grant classifier (R2 N-1). When provided it decides between a definite revocation
     * (tombstone) and a temporary authority fence (no renewal; the execution lease bounds live work). Without it, an undefined `grant()` under
     * ready authority and trusted time is treated as a definite revocation.
     */
    grantState?: (accountId: string, nodeId: string) => CordisGrantState;
    /** Monotonic age in ms since the last completed Gateway control-plane poll, or null when stale/stopped. */
    controlPollAgeMs: () => number | null;
    /** Effective policy expiry epoch ms (used for `discover` candidate expiry), or null when unavailable/untrusted. */
    policyExpiresAt?: () => number | null;
    /** Observed catalog revision for `discover` projection (defaults to 0). */
    catalogRevision?: () => number;
    /**
     * Trusted platform clock provider. When provided, every authorization, lease calculation,
     * and crash recovery fails closed whenever `trusted !== true` (never falls back to local `Date.now`).
     */
    time?: () => TrustedClockSample;
    /**
     * Indicates whether the platform authority store is loaded and non-halted so `recover()` can safely evaluate grants.
     * When false at boot, `recover()` defers without mass-tombstoning healthy roots and keeps `/mobile/bot-v2` fail-closed until ready.
     */
    authorityReady?: () => boolean;
    /** Simple wall clock for standalone unit tests when `time` is not supplied (defaults to `Date.now`). */
    now?: () => number;
    /** Monotonic clock in ms (defaults to `performance.now`). */
    monoNow?: () => number;
    /** Allowed actions advertised and accepted (D8 default: all 5 native task actions). */
    actions?: readonly TaskAction[];
    /** Host execution lease window anchored to last control poll (U2 default: 35 s). */
    leaseWindowMs?: number;
    /** Optional fallback workspace ids when no `workspaceRegistry` is composed (primarily tests). */
    allowedWorkspaceIds?: () => ReadonlySet<string>;
    /** Optional logger / error observer for background renewal & withdrawal retries. */
    onError?: (phase: string, sessionId: string | null, error: unknown) => void;
    /** Optional recovery hook for deterministic crash-point testing (`recover.intent`, `recover.physical`). */
    onRecoverStep?: (stage: "recover.intent" | "recover.physical", sessionId: string) => Promise<void> | void;
    /** Optional exclusive host resource claims for `submit` (P5). Off by default. */
    resourceClaims?: CordisTaskResourceClaims;
}
export interface CordisRecoveryEntry {
    sessionId: string;
    commandId?: string;
    closed: boolean;
    phase?: "failed" | "cancelled";
    turnId?: string;
    sourceSeq?: number;
    reason?: string;
    error?: string;
}
export interface CordisEventTrace {
    status: "missing" | "corrupted" | "queued" | "running" | "completed" | "failed" | "cancelled";
    messageId?: string;
    insertSeq?: number;
    sourceSeq?: number;
    turnId?: string;
    inboxTarget?: "next-turn" | "next-step";
    inboxIndex?: number;
    openTurn?: number | null;
}
/**
 * Pure TypeScript equivalent of `@deepseek-ai/dsh-session/repair`'s `interruptedTurnClosers`.
 * Emits DSH 0.2.2-rc.4+ wire-valid synthetic `tool/result`, `step/end`, and `turn/end` events.
 */
export declare function buildInterruptedTurnClosers(events: readonly CordisSessionEventLike[]): CordisSessionEventLike[];
/**
 * Inspect a DSH 0.2.2-rc.4+ session event log for one exact `(requestId, textDigest)`.
 * Replays inbox splices and turn boundaries without relying on private DSH internals.
 */
export declare function inspectCordisTaskEvents(events: readonly CordisSessionEventLike[], requestId: string, textDigest: string, inheritedEventCount?: number): CordisEventTrace;
/**
 * Build the native DSH `agent/inbox/spliced` cancel closer for a pre-turn queued command (U1).
 */
export declare function buildCanceledInboxClosers(events: readonly CordisSessionEventLike[], requestId: string, textDigest: string, inheritedEventCount?: number): CordisSessionEventLike[] | null;
/**
 * Bridge-native Plan 1 host adapter backed directly by DSH's public Cordis APIs.
 * Implements `BridgeTaskCommands` (`run`) and `task/discover` inventory projection.
 */
export declare class CordisTaskHost {
    readonly db: DatabaseSync;
    readonly journal: TaskJournal;
    readonly instance: string;
    readonly retryErrors: Array<{
        at: number;
        sessionId: string | null;
        error: string;
    }>;
    readonly renewErrors: Array<{
        at: number;
        sessionId: string | null;
        error: string;
    }>;
    private readonly options;
    private readonly disposeQuestionGuard?;
    private readonly monoNow;
    private readonly actions;
    private readonly leaseWindowMs;
    private readonly leases;
    private readonly inFlightSubmits;
    private readonly pendingWithdrawals;
    /** T4: managed roots whose needed stop was not delivered (in memory; every stop path recomputes it). */
    private readonly stopUndelivered;
    /** Roots that recovery could not process yet (`no-persistence`, `already-owned`) and retries with backoff (R2 N-9 / R3 N3-2). */
    private readonly unrecoveredRoots;
    private unrecoveredRetryAt;
    private unrecoveredBackoffMs;
    private lastSkipped;
    private lastSkippedKey;
    private readonly sessionLocks;
    private renewTimer?;
    private retryTimer?;
    private renewing;
    private retrying;
    private recovering;
    private recovered;
    private closed;
    constructor(options: CordisTaskHostOptions);
    /** True once startup crash recovery has completed under valid authority and trusted time. */
    get isRecovered(): boolean;
    private isDbOpen;
    private trustedTime;
    private requireTrustedNow;
    private diagnosticNow;
    private isAuthorityReady;
    private safeGrant;
    /** Classify the applied grant; temporary fences never read as revocations (R2 N-1). */
    private grantState;
    /** `same` while the expected epoch is applied, `changed` on a definite revocation or rotation, else `unavailable`. */
    private grantMatch;
    private withSessionLock;
    private isWorkspaceKnown;
    private isSessionArchived;
    private isSessionInWorkspace;
    private getBindingByCommand;
    private getBindingBySession;
    private getRoot;
    private getOpByCommand;
    private getTombstone;
    private rootStoppedReason;
    private effectiveDeadline;
    /** Compute fail-closed relative execution lease TTL anchored to last successful Gateway control poll and trusted clock (U2 + P0-1). */
    leaseTtlMs(expiresAt: number): number | null;
    private ownerKey;
    private readSessionEvents;
    /**
     * R3 N3-5 / R4 N4-5: the `page()` fallback is used only for sessions DSH lists as visible, not a subagent child
     * (`origin`) and not a legacy fork reporting `parentSessionId`. Ordinary DSH 0.2.2-rc.4 forks carry no
     * `parentSessionId`, so their inherited prefix is derived from the `session/end-seed { inherited: true }` marker in
     * `readSessionEvents` rather than from the summary. An unknown or missing summary fails closed.
     */
    private pageSafeForOwnership;
    private hasPersistedSession;
    private flushDurability;
    private clearLease;
    private armLease;
    /** Persist completion/closure of a settled op and clear its active execution lease (P0-2). */
    private markOpClosedIfOpen;
    /** Verified ledger handle of one persisted claim row, or undefined when the row is damaged. */
    private claimHandle;
    private claimIntent;
    private decideClaim;
    private refusal;
    private acquireClaim;
    private reconcileAcquiringClaims;
    /** Record that the original run of one command (or every Bot run of a stopped session) is proven finished. */
    private markClaimsReleasable;
    /**
     * Try to release releasable claims. The ledger still requires the trusted probe to report the exact run `stopped`
     * (and every other gate idle); otherwise the claim stays held and the blocked reason is recorded for a later retry.
     */
    private releaseClaims;
    /** A terminal trace was observed for this exact command. */
    private claimSettled;
    /** A stop of this tombstoned or stopped session completed. */
    private claimStopConfirmed;
    /**
     * Periodic claim retry: resolve crash leftovers, run the stop path once more for held claims of stopped sessions,
     * then retry every releasable claim. Never releases on its own; the probe decides.
     */
    private settleClaims;
    /**
     * Check whether a tracked session is currently idle (all recorded ops are terminal and no live agent work).
     * P1-4 & P0-2 invariant: idle completed multi-turn sessions must never be expired by background renewal or restart.
     */
    private isSessionIdle;
    /**
     * Synchronously abort any in-flight `prompt()` and persist the durable tombstone/withdrawn mark
     * WITHOUT waiting for `withSessionLock` (P1-2: eliminates 20 s abort lag & head-of-line blocking).
     */
    private markTerminatedImmediate;
    private leaseEntryExpired;
    private onLeaseExpired;
    /** The grant epoch this session was authorized under (root first, then binding). */
    private expectedEpoch;
    /**
     * Tombstone a root in SQLite and cancel any live DSH Agent / pending inbox items.
     * Safe to invoke both before delivery (pre-delivery tombstone) and during an active turn.
     */
    private terminateSessionUnlocked;
    /**
     * N5-3: true unless every open Bot op is terminal or still queued in the session log. Missing or corrupted traces and
     * an unreadable log count as running, so a Bot turn is never left running (fail-closed toward stopping Bot work).
     */
    private latestBotTurnRunning;
    /** T4: remember that a managed root needed a stop that was not sent. Reported once per change of the open set. */
    private recordStopUndelivered;
    private stopLiveSession;
    /**
     * R11: while recovery is deferred by a fence, a Bot turn that survived a Bridge restart in the same DSH process would
     * otherwise run without any execution lease. Arm a lease for every live, unstopped root that still has an open Bot op
     * and no lease: what is left of the persisted lease when time is trusted, else one full monotonic window. It never
     * extends an existing lease; on expiry the normal idle check decides. A Bridge that stops and never restarts leaves
     * such a turn unbounded, as in R9.
     */
    private armDeferredLeases;
    /**
     * Startup crash recovery (U1 + P0-05 + V-2 per-root isolation + V-8 revoked/expired never write logs).
     * Must succeed under valid authority and trusted time before accepting `/mobile/bot-v2` requests (P0-1).
     */
    recover(): Promise<CordisRecoveryEntry[]>;
    /**
     * Reconcile all tracked roots and bindings against current applied grants.
     * Immediately writes tombstones and aborts in-flight submits before concurrently canceling live DSH Agents (P1-2).
     */
    reconcileGrants(): Promise<{
        confirmed: string[];
        failed: Array<{
            sessionId: string;
            error: string;
        }>;
    }>;
    /**
     * Renew monotonic execution leases for active sessions while control-plane poll freshness,
     * trusted clock, and exact grant hold. Skips idle completed multi-turn sessions (P1-4 & P0-2).
     */
    renewLeases(): Promise<{
        renewed: Array<{
            sessionId: string;
            leaseTtlMs: number;
        }>;
        skipped: Array<{
            sessionId: string;
            reason: string;
        }>;
        expired: string[];
    }>;
    startLoops(options?: {
        renewIntervalMs?: number;
        retryIntervalMs?: number;
    }): void;
    private authorize;
    private environmentCurrent;
    private running;
    /**
     * A4: read-only ledger view of one workspace. `absent` without the optional view (earlier behaviour). A throw is
     * `unknown`. Discovery shows idle only for `clear`; bind refuses only a proven `conflict`, because an unknown
     * inventory still reaches submit, where the ledger records a durable `unverified` refusal before any prompt.
     */
    private resourceConflict;
    private workspaceRunning;
    private verifyEnvironment;
    private adapter;
    /** `BridgeTaskCommands.run` entry point for `/mobile/bot-v2`. */
    run(command: TaskCommand, payload: unknown, statusOnly: boolean, recheck: () => void, actor?: Readonly<Record<string, unknown>>): Promise<TaskReceipt | null>;
    /**
     * Real `task/discover` inventory projection over `ctx.workspaceRegistry` + `ctx.agents` + `cordis_task_bindings`.
     * Exposes only sanitized titles (never absolute host paths) and isolates bound sessions per actor.
     */
    discover(scope: BotDshRequestScope, args: Record<string, unknown>): Promise<{
        items: Record<string, unknown>[];
        nextCursor?: string;
    }>;
    /**
     * Read-only verification for `/mobile/bot-v2` `task/pending`: returns true only when
     * `(actor, taskId, sessionId)` matches an active, non-withdrawn, non-tombstoned,
     * non-archived binding or root for the currently applied grant.
     */
    isTaskSessionBound(actor: Readonly<Record<string, unknown>>, taskId: string, sessionId: string): boolean;
    /**
     * Read-only verification for the `/mobile/bot-v2` read methods (`task/pending`, `task/export/*`).
     *
     * Unlike {@link isTaskSessionBound} this ignores the execution / route `expires_at` (at most five minutes
     * after the last bind or submit), because deliverables and settled prompts usually appear after it. Instead
     * the binding stays readable for {@link TASK_READ_WINDOW_MS} after its last recorded activity.
     * - `readable`: the binding or resumed root exists for this exact actor, task and session under the applied grant.
     * - `denied`: a real authority failure (grant revoked or rotated, actor/task/account/node mismatch, tombstoned or
     *   stopped root). Callers report `permission/denied`.
     * - `gone`: the target simply no longer exists (no binding, archived, moved out of its workspace, or the read
     *   window ended). Callers report a non-destructive `dsh/target-changed`.
     * - `unavailable`: a temporary authority fence (not recovered, authority not ready, untrusted time, fenced grant).
     */
    taskSessionReadState(actor: Readonly<Record<string, unknown>>, taskId: string, sessionId: string): TaskSessionReadState;
    /** Sessions bound for this exact actor (diagnostics & tests). */
    sessionsForActor(actor: Readonly<Record<string, unknown>>): string[];
    /** Pending unconfirmed withdrawal session IDs (diagnostics & tests). */
    pendingWithdrawalSessions(): string[];
    /** T4: managed roots whose needed stop was not delivered, oldest first (diagnostics & tests). */
    stopUndeliveredRecords(): CordisStopUndeliveredRecord[];
    /** Roots recovery skipped (`no-persistence`, `already-owned`) and keeps retrying (diagnostics & tests). */
    unrecoveredRootSessions(): string[];
    /** Persisted P5 claim rows, oldest first (diagnostics & tests). Empty when claims are not configured. */
    resourceClaimRecords(): CordisResourceClaimRecord[];
    /** Active monotonic execution lease count (diagnostics & tests). */
    get activeLeaseCount(): number;
    close(): void;
}
export {};
