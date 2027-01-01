import type { DatabaseSync } from "node:sqlite";
import { type BotFollowSnapshot, type BotCoordEvent, type BotCoordGoal, type BotCoordItem, type BotCoordPlanItem, type BotCoordRpcArgsMap, type BotDispatchDecision, type BotDispatchPending, type BotTaskPushKind } from "@dsh-mobile/protocol";
import type { PendingAction } from "./pending-action.ts";
import type { WorkNoticePreference } from "./work-notice.ts";
import { CoordTopics, type TopicIntent } from "./coord-topics.ts";
export interface CoordScope {
    nodeId: string;
    botId: string;
    accountId: string;
    spaceId: string;
    threadId: string;
}
export interface CoordBinding {
    hostId: string;
    grantEpoch: number;
    switchRevision: number;
    accountEpoch: number;
    nodeEpoch: number;
    botGrantEpoch: number;
    workspaceId?: string;
    personalEpoch?: string;
    sessionId?: string;
    loginSessionId?: string;
    loginExpiresAt?: number;
}
export interface CoordSource extends CoordScope {
    route: BotCoordItem["route"];
    requestId: string;
    sourceMessageId: string;
    auth: CoordBinding;
    sourceRef?: string;
    settlement?: import('./work-settlement.ts').OrdinaryRequirement;
    workFollow?: WorkNoticePreference | 'quiet';
    workSince?: number;
    followRevision?: number;
}
export interface CoordRow extends CoordSource, BotCoordItem {
    goalId: string;
    sourceRevision: number;
    runId?: string;
    ended?: boolean;
    configAttempt?: string;
    recovered?: boolean;
    observation?: {
        sourceId: string;
        revision: number;
        kind: string;
        verifiedAt: number;
    };
}
export type CoordProbe = Pick<CoordRow, keyof CoordScope | 'itemId' | 'requestId' | 'auth' | 'route' | 'delivery' | 'revision' | 'sourceRevision' | 'runId' | 'observation' | 'ended' | 'configAttempt' | 'recovered'>;
export type CoordView = CoordScope & {
    visible: (row: CoordProbe) => boolean;
};
export interface CoordFact {
    observation?: CoordRow['observation'];
    settlement?: CoordRow['settlement'];
    receipt?: BotCoordItem["receipt"];
    revision: number;
    kind: BotCoordEvent["kind"];
    summary: string;
    at: number;
    delivery?: BotCoordItem["delivery"];
    execution?: BotCoordItem["execution"];
    pending?: BotCoordItem["pending"];
    runId?: string;
    stageId?: string;
    evidenceRef?: string;
    ended?: boolean;
    sessionId?: string;
    historical?: boolean;
    nativeApproval?: boolean;
    snapshot?: boolean;
    expiresAt?: number;
}
export interface CoordPlanEntry {
    source: CoordSource;
    fact: CoordFact;
    label?: string;
    dependsOn?: readonly (number | string)[];
    resourceKey?: string;
}
interface PlanMeta {
    label: string;
    dependsOn: string[];
    resourceKey?: string;
}
export interface Report {
    eventId: string;
    itemId: string;
    kind: BotTaskPushKind;
    occurredAt: number;
    expiresAt: number;
    attempts: number;
    status: string;
}
/** Shares the turn journal connection. Nested source writes participate in the caller's commit. */
export declare class CoordLedger {
    private readonly db;
    readonly topics: CoordTopics;
    private batch?;
    onChange?: (row: CoordRow, lastSeq: number) => void;
    constructor(db: DatabaseSync);
    atomic<T>(write: () => T): T;
    beginErase(bot: string, account: string, thread: string, intent?: {
        mode: 'clear' | 'delete';
        store: string;
        beforeHash: string;
    }): void;
    pendingErasures(): Array<{
        botId: string;
        accountId: string;
        threadId: string;
        mode: "clear" | "delete" | null;
        store: string | null;
        beforeHash: string | null;
    }>;
    cancelErase(bot: string, account: string, thread: string): void;
    erasing(bot: string, account: string, thread: string): boolean;
    purge(bot: string | null, account: string, thread?: string): void;
    row(itemId: string): CoordRow | undefined;
    /** One CAS revision per Bot, shared by its devices. Preferences never mutate execution or push authority. */
    chatFollow(view: CoordScope, request: BotCoordRpcArgsMap["bot/coord/follow"], now: number, overrides?: readonly string[]): BotFollowSnapshot;
    contact(itemId: string, revision: number, freshness: BotCoordItem['freshness'], observation?: CoordRow['observation']): void;
    claimed(confirmId: string, requestId: string): boolean;
    detached(turnId: string): boolean;
    isPendingReport(eventId: string): boolean;
    claimWorkReport(report: Omit<Report, 'attempts' | 'status'>, silent?: boolean): boolean;
    workReportCurrent(eventId: string): boolean;
    settleWorkReport(eventId: string, status: 'work-sent' | 'suppressed' | 'revoke'): void;
    stopFollowing(botId: string, now: number): void;
    followedBots(): string[];
    setFollowPreference(row: CoordRow, preference: NonNullable<CoordRow['workFollow']>, now: number): boolean;
    private readonly cursors;
    following(s: Pick<CoordScope, 'accountId' | 'botId'>): CoordProbe[];
    find(source: CoordSource): CoordRow | undefined;
    trackInline(scope: CoordScope, auth: CoordBinding, requestId: string, phase: "sending" | "created" | "accepted" | "unknown", sessionId?: string): void;
    unsettled(scope: Omit<CoordScope, "spaceId">, target?: {
        hostId: string;
        workspaceId?: string;
        sessionId?: string;
    }): CoordProbe | undefined;
    /** Two matches are sufficient to require the user to disambiguate. */
    unsettledForTopic(scope: Omit<CoordScope, "spaceId">, target?: {
        hostId: string;
        workspaceId?: string;
        sessionId?: string;
    }, includeRecovered?: boolean): CoordProbe[];
    bindConfigAttempt(confirmId: string, attemptId: string, requestId: string): void;
    /** Only a pre-write intent may establish provenance. Never infer a new association from a later receipt. */
    start(source: CoordSource, fact: CoordFact, longTerm?: TopicIntent): string;
    /** Create one goal with several independent source requests. A cycle or duplicate dependency is rejected atomically. */
    createPlan(entries: readonly CoordPlanEntry[], longTerm?: TopicIntent): {
        goalId: string;
        itemIds: string[];
    };
    private startPlanItem;
    planMeta(itemId: string): PlanMeta | undefined;
    private activeClaim;
    /** Read-only plan projection. It never claims a target or starts a source request. */
    plan(view: CoordView, goalId: string, now: number): {
        goalId: string;
        revision: number;
        items: BotCoordPlanItem[];
        summary: {
            total: number;
            ready: number;
            received: number;
            successful: number;
            failed: number;
            blocked: number;
        };
        syncedAt: number;
    };
    /** Claim a ready item and its resource. The claim is the only concurrency gate. */
    claimPlanItem(view: CoordView, goalId: string, itemId: string, expectedRevision: number, now: number, maxConcurrent?: number): {
        ready: boolean;
        goalId: string;
        sourceRevision: number;
        runId?: string;
        ended?: boolean;
        configAttempt?: string;
        recovered?: boolean;
        observation?: {
            sourceId: string;
            revision: number;
            kind: string;
            verifiedAt: number;
        };
        route: BotCoordItem["route"];
        requestId: string;
        sourceMessageId: string;
        auth: CoordBinding;
        sourceRef?: string;
        settlement?: import("./work-settlement.ts").OrdinaryRequirement;
        workFollow?: WorkNoticePreference | "quiet";
        workSince?: number;
        followRevision?: number;
        nodeId: string;
        botId: string;
        accountId: string;
        spaceId: string;
        threadId: string;
        receipt?: import("@dsh-mobile/protocol").BotDshDispatchReceipt;
        itemId: string;
        delivery: "prepared" | "queued" | "sending" | "accepted" | "denied" | "failed" | "unknown";
        execution: "unknown" | "running" | "succeeded" | "failed" | "cancelled" | "interrupted";
        pending: "none" | "approval" | "question";
        freshness: "current" | "stale" | "offline";
        revision: number;
        updatedAt: number;
    };
    /** Optional CET-055 persistent dispatch occupancy check wired by BotLedger. */
    hasDispatchOccupancy?: (planItemId: string) => boolean;
    /** Cancel only work that has not been accepted. Accepted work remains auditable and is checked on the original host. */
    cancelPlanItem(view: CoordView, goalId: string, itemId: string, operationId: string, expectedRevision: number, now: number): any;
    holdPlan(view: CoordView, goalId: string, operationId: string, expectedRevision: number, held: boolean, now: number): any;
    freezePlan(view: CoordView, goalId: string, now: number): {
        goalId: string;
        revision: number;
        items: BotCoordPlanItem[];
        summary: {
            total: number;
            ready: number;
            received: number;
            successful: number;
            failed: number;
            blocked: number;
        };
        syncedAt: number;
    };
    private settleProbe;
    append(itemId: string, fact: CoordFact): boolean;
    private schedule;
    due(now: number): Report[];
    report(r: Report, status: string, nextAt: number): boolean;
    revalidate(now: number, allowed: (row: CoordRow) => boolean): void;
    detach(scope: CoordScope, auth: CoordBinding, action: PendingAction, settle: () => void, longTerm?: TopicIntent, workFollow?: CoordSource['workFollow']): void;
    private pending;
    /** Read only the original, unclaimed dispatch. Never sweep, claim or project the stored instructions. */
    workPending(row: CoordRow, now: number, verify: (action: PendingAction) => boolean): {
        confirmId: string;
        revision: number;
        expiresAt: number;
    } | undefined;
    private change;
    sweep(now: number, restart?: boolean): void;
    invalidate(itemId: string, now: number): void;
    invalidateOwner(botId: string, accountId: string, now: number): void;
    decide(view: CoordView, args: BotDispatchDecision, now: number, verify: (a: PendingAction, r: CoordRow) => boolean): {
        value: any;
    } | {
        action?: PendingAction | undefined;
        row?: CoordRow | undefined;
        value: {
            confirmId: string;
            revision: number;
            state: "claimed" | "denied";
        };
    };
    finish(confirmId: string, state: "unknown" | "settled" | "invalidated", now: number, itemId?: string, settlement?: CoordRow['settlement'], plan?: readonly [string, string]): void;
    private registerIndependentItem;
    /**
     * Read an active pending coord dispatch (ordinary or plan item) for CET-055 preview creation.
     * Strictly checks scope ownership, checksum integrity, pending state, and expiry.
     */
    getPendingDispatchForConfig(scope: {
        nodeId: string;
        botId: string;
        accountId: string;
        threadId: string;
    }, confirmId: string, now: number): {
        confirmId: string;
        auth: CoordBinding;
        source: {
            threadId: string;
            requestId: string;
            turnId: string;
            sourceMessageId: string;
            sourceKind: "user";
            sourceRevision: number;
        };
        target: {
            hostId: string;
            workspaceId: string;
            route: "ordinary";
            mode: "create";
        } | {
            hostId: string;
            workspaceId: string;
            route: "ordinary";
            mode: "continue";
            sessionId: string;
        };
        hostName: string;
        workspaceName: string;
        sessionName?: string;
        instruction: string;
        expiresAt: number;
        planGoalId?: string;
        planItemId?: string;
    } | null;
    /** Settle a pending coord dispatch claimed/denied/completed via the shared CET-055 atomic flow. */
    settlePendingDispatchForConfig(confirmId: string, outcome: "claimed" | "denied" | "settled" | "unknown", now: number): void;
    items(view: CoordView, goalId: string): CoordRow[];
    private goal;
    get(view: CoordView, goalId: string, now: number): {
        goal: BotCoordGoal;
        items: {
            freshness: "offline" | "stale" | "current";
            revision: number;
            updatedAt: number;
            receipt?: import("@dsh-mobile/protocol").BotDshDispatchReceipt | undefined;
            itemId: string;
            route: "personal" | "ordinary" | "managed";
            delivery: "accepted" | "unknown" | "sending" | "failed" | "queued" | "denied" | "prepared";
            execution: "unknown" | "running" | "interrupted" | "failed" | "cancelled" | "succeeded";
            pending: "none" | "question" | "approval";
        }[];
        lastSeq: number;
        syncedAt: number;
    };
    events(view: CoordView, args: BotCoordRpcArgsMap["bot/coord/events"], now: number): {
        goalId: string;
        events: BotCoordEvent[];
        nextSeq: number;
        hasMore: boolean;
        resetRequired: boolean;
    };
    list(view: CoordView, args: BotCoordRpcArgsMap["bot/coord/list"], now: number, dispatch?: boolean): {
        nextCursor: string;
        items: BotDispatchPending[];
    } | {
        nextCursor?: undefined;
        items: BotDispatchPending[];
    } | {
        nextCursor: string;
        goals: BotCoordGoal[];
        syncedAt: number;
    } | {
        nextCursor?: undefined;
        goals: BotCoordGoal[];
        syncedAt: number;
    };
}
export {};
