import { type BotDshDispatchReceipt } from "./bot-dsh.ts";
export declare const BOT_CAP_PENDING_DISPATCH = "bot/v1/pending-dispatch";
export declare const BOT_CAP_COORD_VIEW = "bot/v1/coord-view";
export declare const BOT_CAP_COORD_TOPICS = "bot/v1/coord-topics";
/** Optional P6 plan projection and per-item cancellation. */
export declare const BOT_CAP_COORD_PLAN = "bot/v1/coord-plan";
export declare const BOT_CAP_CHAT_FOLLOW = "bot/v1/chat-follow";
export declare const BOT_CHAT_FOLLOW_CHANGED = "chat_follow";
export declare const BOT_CHAT_FOLLOW_LIMIT = 128;
export type BotFollowMode = "off" | "quiet" | "key" | "detail" | "inherit";
/** Opaque presentation keys. Neither a dispatch address nor an authorization. */
export interface BotFollowChange {
    target: string;
    mode: BotFollowMode;
    at: number;
}
export interface BotFollowSnapshot {
    threadId: string;
    revision: number;
    changes: BotFollowChange[];
}
/** With zero revision and sequence, invalidate only the cross-topic projection. */
export declare const BOT_COORD_TOPICS_RESET = "topics";
export declare const BOT_COORD_TOPICS_CHANGED = "topics_changed";
export declare const BOT_CAP_TASK_PUSH = "bot/v1/task-push";
export declare const BOT_COORD_DEFAULT_LIMIT = 20;
export declare const BOT_COORD_MAX_LIMIT = 50;
export declare const BOT_COORD_PAGE_BYTES: number;
export declare const BOT_COORD_RPC_METHODS: readonly ["bot/dispatch/pending", "bot/dispatch/decide", "bot/coord/list", "bot/coord/get", "bot/coord/events", "bot/coord/watch", "bot/coord/topic", "bot/coord/plan", "bot/coord/hold", "bot/coord/cancel", "bot/coord/follow"];
export type BotCoordMethod = typeof BOT_COORD_RPC_METHODS[number];
export declare function isBotCoordMethod(method: unknown): method is BotCoordMethod;
interface Thread {
    threadId: string;
}
interface Page extends Thread {
    cursor?: string;
    limit?: number;
}
interface Binding {
    confirmId: string;
    turnId: string;
    toolCallId: string;
    argsDigest: string;
}
export interface BotDispatchPending extends Binding {
    revision: number;
    expiresAt: number;
    preview: {
        title: string;
        summary: string;
        action: "create_and_send" | "send_to_session";
        hostId: string;
        hostName: string;
        workspaceName: string;
        sessionName?: string;
        sessionId?: string;
        instruction: string;
    };
}
export interface BotDispatchDecision extends Thread, Binding {
    approved: boolean;
    operationId: string;
    expectedRevision: number;
}
export interface BotCoordRpcArgsMap {
    "bot/dispatch/pending": Page;
    "bot/dispatch/decide": BotDispatchDecision;
    "bot/coord/list": Page & {
        filter?: "active" | "pending" | "completed" | "archived";
        across?: true;
        topicThreadId?: string;
        since?: number;
        until?: number;
    };
    "bot/coord/topic": Thread & {
        goalId: string;
    };
    "bot/coord/get": Thread & {
        goalId: string;
    };
    "bot/coord/events": Thread & {
        goalId: string;
        afterSeq: number;
        limit?: number;
    };
    "bot/coord/watch": Thread & {
        enabled: boolean;
    };
    "bot/coord/follow": Thread & ({
        action: "get";
    } | {
        action: "set";
        expectedRevision: number;
        target: string;
        mode: BotFollowMode;
    });
    "bot/coord/plan": Thread & {
        goalId: string;
    };
    "bot/coord/hold": Thread & {
        goalId: string;
        operationId: string;
        expectedRevision: number;
        held: boolean;
    };
    "bot/coord/cancel": Thread & {
        goalId: string;
        itemId: string;
        operationId: string;
        expectedRevision: number;
    };
}
export type BotDispatchState = "pending" | "claimed" | "settled" | "unknown" | "denied" | "expired" | "invalidated";
export interface BotCoordGoal {
    goalId: string;
    title: string;
    revision: number;
    originThreadId: string;
    updatedAt: number;
    completedAt?: number;
    hold: boolean;
}
export interface BotCoordItem {
    receipt?: BotDshDispatchReceipt;
    itemId: string;
    route: "ordinary" | "personal" | "managed";
    delivery: "prepared" | "queued" | "sending" | "accepted" | "denied" | "failed" | "unknown";
    execution: "unknown" | "running" | "succeeded" | "failed" | "cancelled" | "interrupted";
    pending: "none" | "approval" | "question";
    freshness: "current" | "stale" | "offline";
    revision: number;
    updatedAt: number;
}
export interface BotCoordEvent {
    eventId: string;
    itemId: string;
    seq: number;
    kind: "progress" | "milestone" | "pending" | "closed" | "failure" | "final";
    occurredAt: number;
    revision: number;
    stageId?: string;
    summary?: string;
}
export interface BotCoordChanged {
    t: "bot/coord/changed";
    goalId: string;
    revision: number;
    lastSeq: number;
}
export interface BotCoordTopic {
    goalId: string;
    originThreadId: string;
    topicThreadId?: string;
    archived?: boolean;
    revision: number;
}
export interface BotCoordPlanItem extends BotCoordItem {
    label: string;
    dependsOn: string[];
    ready: boolean;
    reason?: "dependency" | "resource-conflict" | "authorization" | "offline" | "frozen" | "completed";
    resourceKey?: string;
}
export interface BotCoordPlanSummary {
    total: number;
    ready: number;
    received: number;
    successful: number;
    failed: number;
    blocked: number;
}
export interface BotCoordResults {
    "bot/dispatch/pending": {
        items: BotDispatchPending[];
        nextCursor?: string;
    };
    "bot/dispatch/decide": {
        confirmId: string;
        revision: number;
        state: BotDispatchState;
    };
    "bot/coord/list": {
        goals: BotCoordGoal[];
        nextCursor?: string;
        syncedAt: number;
    };
    "bot/coord/topic": BotCoordTopic;
    "bot/coord/get": {
        goal: BotCoordGoal;
        items: BotCoordItem[];
        lastSeq: number;
        syncedAt: number;
    };
    "bot/coord/events": {
        goalId: string;
        events: BotCoordEvent[];
        nextSeq: number;
        hasMore: boolean;
        resetRequired: boolean;
    };
    "bot/coord/watch": {
        enabled: boolean;
    };
    "bot/coord/follow": BotFollowSnapshot;
    "bot/coord/plan": {
        goalId: string;
        revision: number;
        items: BotCoordPlanItem[];
        summary: BotCoordPlanSummary;
        syncedAt: number;
    };
    "bot/coord/hold": {
        goalId: string;
        revision: number;
        held: boolean;
    };
    "bot/coord/cancel": {
        goalId: string;
        itemId: string;
        revision: number;
        state: "cancelled" | "already-finished" | "unknown";
    };
}
export declare function parseBotCoordRpcArgs<M extends BotCoordMethod>(method: M, raw: unknown): BotCoordRpcArgsMap[M] | null;
export declare function isBotCoordChanged(x: unknown): x is BotCoordChanged;
export declare function parseBotCoordResult<M extends BotCoordMethod>(method: M, raw: unknown): BotCoordResults[M] | null;
export {};
