import { DatabaseSync } from "node:sqlite";
import { type BotAuthEpoch, type BotDispatchReceiptMeta, type BotDispatchReceiptMilestone, type BotPrivateSource, type BotPrivateTopic, type DispatchActualCall, type DispatchDelivery, type DispatchHumanSource, type DispatchModelChoice, type DispatchOptionPage, type DispatchPendingPage, type DispatchPlan, type DispatchPlanAuthorization, type DispatchPlanControl, type DispatchPreview, type DispatchTarget, type DispatchTaskResult, type DispatchWireProgress, type DispatchWireTask } from "@dsh-mobile/protocol";
import type { CoordBinding } from "./coord-ledger.ts";
declare const randomSendReqId: () => string;
declare const randomId: (prefix: string) => string;
export interface DispatchOwner {
    readonly accountId: string;
    readonly nodeId: string;
    readonly botId: string;
}
export declare const dispatchOwnerKey: (o: DispatchOwner) => string;
export declare const dispatchTopicKey: (t: BotPrivateTopic) => string;
export declare const workspaceResourceKey: (hostId: string, workspaceId: string) => string;
export declare const sessionResourceKey: (hostId: string, sessionId: string) => string;
export interface StoredOrigin {
    originRef: string;
    owner: string;
    topic: BotPrivateTopic;
    kind: "message" | "pending" | "direct" | "recheck" | "work";
    /** Original authorization remains required even after this preview is claimed. */
    workSource?: {
        dispatchId: string;
        attemptId: string;
        bindingDigest: string;
    };
    source: BotPrivateSource;
    humanSource?: DispatchHumanSource;
    edited?: true;
    instruction: string;
    instructionDigest: string;
    pendingConfirmId?: string;
    pendingBindingDigest?: string;
    /** Local only. Claiming consumes the pending row, but its grant still protects the instruction. */
    pendingGrant?: CoordBinding;
    replaceItemId?: string;
    replaceQueueRevision?: number;
    recheckDispatchId?: string;
    recheckAttemptId?: string;
    recheckQueueRevision?: number;
    planGoalId?: string;
    planItemId?: string;
    previewId?: string;
    revision: number;
    expiresAt: number;
    executeBy?: number;
    state: "active" | "claimed" | "cancelled" | "expired";
    needsSecondCheck: boolean;
}
export interface StoredPreview {
    preview: DispatchPreview;
    /** Planned previews are never consumable by a legacy, individual confirm. */
    plan?: {
        title: string;
        dependsOn: string[];
        version: number;
        paused?: boolean;
        grant?: DispatchPlanAuthorization & {
            operationId: string;
            actor: string;
            executeBy: number;
        };
    };
    /** A restricted original-operation card cannot be converted to an adjustable dispatch. */
    originalWork?: true;
    /** Local integrity check for presentation fields outside the protocol binding. */
    previewDigest?: string;
    owner: string;
    topic: BotPrivateTopic;
    authEpoch?: Pick<BotAuthEpoch, "account" | "node" | "botGrant">;
    grantEpoch: number;
    policyRevision: number;
    switchRevision: number;
    state: "pending" | "planned" | "claimed" | "cancelled" | "expired";
    createdAt: number;
    updatedAt: number;
}
export interface StoredFileCoord {
    ref: string;
    name: string;
    hostId: string;
    sessionId: string;
    seq: number;
    index: number;
}
export interface StoredIntent {
    dispatchId: string;
    attemptId: string;
    sendRequestId: string;
    owner: string;
    topic: BotPrivateTopic;
    route: "ordinary" | "personal";
    source: BotPrivateSource;
    confirmId: string;
    previewId: string;
    originRef: string;
    planGoalId?: string;
    planItemId?: string;
    queueItemId?: string;
    target: DispatchTarget;
    hostName: string;
    workspaceName: string;
    sessionName?: string;
    origin: "host_default" | "session";
    title: string;
    boundSessionId?: string;
    boundConfigRevision?: string;
    requested: DispatchModelChoice;
    applied?: DispatchModelChoice;
    actual: DispatchActualCall[];
    actualTruncated: boolean;
    verification: "pending" | "matched" | "mismatch" | "unknown";
    delivery: DispatchDelivery;
    recoveredDelivery?: boolean;
    result: DispatchTaskResult;
    taskId?: string;
    runId?: string;
    evidenceRef?: string;
    /** Run whose own Timeline explicitly attested completion. A normal turn end alone is insufficient. */
    completedGoalRunId?: string;
    reasonCode?: string;
    bindingDigest: string;
    catalogRevision: string;
    configRevision: string;
    instructionDigest: string;
    executeBy: number;
    originRevision: number;
    sourceRevision: number;
    revision: number;
    freshness: "current" | "stale" | "offline";
    inspectRevision?: number;
    inspectObservedAt?: number;
    verifiedAt?: number;
    progress?: DispatchWireProgress;
    filesReported?: boolean;
    files: StoredFileCoord[];
    humanSource?: DispatchHumanSource;
    queueRevision?: number;
    receiptMessageId?: string;
    notifiedMilestones?: string[];
    createdAt: number;
    updatedAt: number;
}
export type StoredLookupRef = {
    kind: "origin";
    originRef: string;
    originRevision: number;
} | {
    kind: "preview";
    previewId: string;
} | {
    kind: "task";
    dispatchId: string;
    attemptId: string;
} | {
    kind: "dismissed";
    originRef: string;
    previewId?: string;
};
export declare function currentDispatchFiles(intent: StoredIntent): StoredFileCoord[];
export declare function dispatchDependencyMet(intent: StoredIntent | undefined): intent is StoredIntent;
export declare class DispatchConfigLedger {
    private readonly db;
    private readonly runInTx?;
    recovering: boolean;
    /** Optional internal crash-injection callback for C07 tests. */
    onPhaseWrite?: (phase: string, dispatchId: string) => void;
    /** Optional change listener invoked synchronously after commit (never performs I/O). */
    onTaskChanged?: (intent: StoredIntent) => void;
    constructor(db: DatabaseSync, runInTx?: (<T>(fn: () => T) => T) | undefined);
    private atomic;
    private assertReady;
    /**
     * Restart recovery: MUST run before opening new writes or starting the personal queue consumer.
     * Transitions in-flight creating/configuring/sending intents to unknown and rebuilds
     * persistent `dispatch_occupancy` without clearing held resources.
     */
    recoverInTx(now?: number): {
        recoveredIntents: number;
        lockedResources: number;
    };
    recover(now?: number): {
        recoveredIntents: number;
        lockedResources: number;
    };
    private writeIntentRow;
    private getOp;
    private putOp;
    lookup(owner: DispatchOwner, topic: BotPrivateTopic, namespace: string, clientKey: string): StoredLookupRef | null;
    saveOrigin(owner: DispatchOwner, operationId: string, argsDigest: string, origin: StoredOrigin, now: number): StoredOrigin;
    getOrigin(owner: DispatchOwner, originRef: string): StoredOrigin | null;
    updateOrigin(origin: StoredOrigin): void;
    saveOptionPage(owner: DispatchOwner, refKey: string, revision: number, policyRevision: number, page: DispatchOptionPage, expiresAt: number): void;
    findOptionRef(owner: DispatchOwner, refKey: string, revision: number, policyRevision: number, targetRef: string, now: number): import("@dsh-mobile/protocol").DispatchTargetOption | null;
    savePreview(owner: DispatchOwner, operationId: string | undefined, argsDigest: string | undefined, entry: StoredPreview, now: number): StoredPreview;
    getPreview(owner: DispatchOwner, previewId: string): StoredPreview | null;
    getPreviewByConfirmId(owner: DispatchOwner, confirmId: string): StoredPreview | null;
    getLatestPendingPreview(owner: DispatchOwner, topic: BotPrivateTopic, now: number, includePlans?: boolean): StoredPreview | null;
    pendingPage(owner: DispatchOwner, topic: BotPrivateTopic, cursor: string | undefined, now: number, visible: (entry: StoredPreview) => boolean): DispatchPendingPage;
    savePlan(owner: DispatchOwner, rows: readonly {
        origin: StoredOrigin;
        entry: StoredPreview;
    }[], now: number): void;
    planRows(owner: DispatchOwner, topic: BotPrivateTopic, turnId: string): {
        entry: StoredPreview & {
            plan: NonNullable<StoredPreview["plan"]>;
        };
        intent: StoredIntent | undefined;
    }[];
    waitingPlans(owner: DispatchOwner, actor: string, now: number): {
        threadId: string;
        turnId: string;
    }[];
    planView(owner: DispatchOwner, topic: BotPrivateTopic, turnId: string, now: number, visible: (entry: StoredPreview) => boolean, operationId?: string): DispatchPlan;
    /** Record the entire user selection before scheduling any work, including independent roots. */
    controlPlan(owner: DispatchOwner, args: DispatchPlanControl, actor: string, executeBy: number, now: number, visible: (entry: StoredPreview) => boolean, verify: (entry: StoredPreview, approval: DispatchPlanAuthorization) => void): boolean;
    pendingWorkPreviews(owner: DispatchOwner, threadId: string, now: number, previewId?: string): StoredPreview[];
    cancelPendingPreviewsForTopic(owner: DispatchOwner, topic: BotPrivateTopic, now: number, canReplace: (entry: StoredPreview) => boolean): number;
    revisePreview(owner: DispatchOwner, topic: BotPrivateTopic, previewId: string, operationId: string, argsDigest: string, expectedRevision: number, now: number, updater: (current: StoredPreview) => StoredPreview): StoredPreview;
    /**
     * Single atomic claim transaction shared across ordinary, plan, detached, and personal entries.
     */
    confirmAtomic(params: {
        owner: DispatchOwner;
        topic: BotPrivateTopic;
        previewId: string;
        confirmId: string;
        operationId: string;
        argsDigest: string;
        expectedRevision: number;
        bindingDigest: string;
        choice: DispatchModelChoice;
        secondCheckConfirmed?: boolean;
        planActor?: string;
        now: number;
        title: string;
        extraCheck?: (origin: StoredOrigin, preview: StoredPreview) => void;
        onClaimed?: (intent: StoredIntent, origin: StoredOrigin) => void;
    }): {
        intent: StoredIntent;
        origin: StoredOrigin;
        replayed: boolean;
    };
    dismissAtomic(params: {
        owner: DispatchOwner;
        topic: BotPrivateTopic;
        operationId: string;
        argsDigest: string;
        expectedRevision: number;
        previewId?: string;
        originRef?: string;
        now: number;
        onCancelled?: (origin: StoredOrigin, preview?: StoredPreview) => void;
    }): {
        state: "cancelled" | "already_claimed";
        dispatchId?: string;
        attemptId?: string;
    };
    bindSessionAtomic(owner: DispatchOwner, dispatchId: string, sessionId: string, boundConfigRevision: string, now: number): StoredIntent;
    updateIntentPhase(owner: DispatchOwner, dispatchId: string, patch: Partial<Pick<StoredIntent, "delivery" | "result" | "applied" | "actual" | "actualTruncated" | "verification" | "runId" | "taskId" | "evidenceRef" | "completedGoalRunId" | "reasonCode" | "freshness" | "inspectRevision" | "verifiedAt" | "progress" | "filesReported" | "files" | "queueItemId" | "queueRevision" | "boundSessionId" | "boundConfigRevision">>, now: number): StoredIntent;
    getIntentByDispatch(owner: DispatchOwner, dispatchId: string): StoredIntent | null;
    getIntentByIds(owner: DispatchOwner, dispatchId: string, attemptId: string): StoredIntent | null;
    listTasksForTopic(owner: DispatchOwner, topic: BotPrivateTopic, limit?: number): StoredIntent[];
    hasTopicIntents(owner: DispatchOwner, threadId: string): boolean;
    /** A later send on the same session invalidates the selected edition even if it already finished. */
    superseded(intent: StoredIntent, exceptDispatchId?: string): boolean;
    /** A purged topic can retain occupancy for recovery. Only a claimed original and preview make it visible. */
    workPage(owner: DispatchOwner, threadId: string, cursor?: string, dispatchId?: string): {
        nextCursor?: string | undefined;
        partial: boolean;
        entries: {
            intent: StoredIntent;
            entry: StoredPreview;
            origin: StoredOrigin;
        }[];
    };
    /** An operational guard must not page through the presentation history. */
    unsettled(owner: DispatchOwner, topic: BotPrivateTopic, target?: Pick<DispatchTarget, "hostId"> & {
        workspaceId?: string;
        sessionId?: string;
    }): StoredIntent | undefined;
    unsettledForTopic(owner: DispatchOwner, topic: BotPrivateTopic, target?: Pick<DispatchTarget, "hostId"> & {
        workspaceId?: string;
        sessionId?: string;
    }, includeRecovered?: boolean): StoredIntent[];
    isOccupiedForPlan(planItemId: string): boolean;
    isSessionOccupiedByOther(hostId: string, sessionId: string, dispatchId?: string): boolean;
    acquireExecutionOccupancy(owner: DispatchOwner, dispatchId: string, attemptId: string, hostId: string, workspaceId: string, sessionId: string, phase: string, now: number): boolean;
    releaseExecutionOccupancy(dispatchId: string, hostId: string, sessionId: string): void;
    isResourceOccupied(hostId: string, workspaceId: string, sessionId?: string): boolean;
    hasPreviewForConfirm(confirmId: string): boolean;
    purge(botId: string | null, accountId: string, nodeId?: string, threadId?: string): void;
    /** Atomically claim a follow-up receipt milestone so watch + poll + restart never duplicate messages/pushes. */
    claimReceiptMilestoneAtomic(owner: DispatchOwner, dispatchId: string, milestone: BotDispatchReceiptMilestone, messageId: string, meta: BotDispatchReceiptMeta, now: number, expectedRevision: number): {
        claimed: boolean;
        intent: StoredIntent;
    } | null;
    readDispatchReceipts(botId: string, accountId: string, threadId: string, messageIds: readonly string[]): Map<string, BotDispatchReceiptMeta>;
    bindAssistantTurn(botId: string, accountId: string, threadId: string, turnId: string, messageId: string, now: number): void;
    /**
     * Read authoritative `messageId -> turnId` bindings for assistant messages from
     * `assistant_turn_bindings`, `private_operations`, and `turn_evidence` (never guessed).
     */
    readAssistantTurnIds(botId: string, accountId: string, threadId: string, messageIds: readonly string[]): Map<string, string>;
    toWireTask(intent: StoredIntent, hostVisible: boolean, includeReceipt?: boolean): DispatchWireTask;
    private describeStatus;
}
export { randomId as newDispatchOpaqueId, randomSendReqId as newDispatchSendRequestId };
