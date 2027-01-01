import type { DatabaseSync } from "node:sqlite";
import { type BotPrivateCard, type BotPrivateDecideArgs, type BotPrivateDecision, type BotPrivateExecution, type BotPrivateReviseArgs, type BotPrivateLookupArgs, type BotPrivateLookupResult, type BotPrivateOperation, type BotPrivateRecordsArgs, type BotPrivateRecordsResult, type BotPrivateRetryReadArgs, type BotPrivateSource, type BotPrivateStep, type BotAuthEpoch, type BotDeliverableSummary, type BotPrivateTopic, type BotTurnSpaceRoute, type BotTurnTerminalStatus, type BotTurnUsage } from "@dsh-mobile/protocol";
import type { Retirement } from "./engine/approval-retirement.ts";
import type { BotActorScope } from "./types.ts";
import { type ReplyRead } from "./reply-action-read.ts";
export interface PrivateVisibility {
    accountId: string;
    botId: string;
    nodeId: string;
    threadId: string;
    grantEpoch: number;
    space?: BotTurnSpaceRoute;
    toolName?: string;
    encrypted?: string;
    instanceId?: string;
    connectorRevision?: number;
    connectorBinding?: string;
}
export interface PrivateNotice {
    id: string;
    kind: "request" | "closed" | "card" | "operation";
    accountId: string;
    botId: string;
    threadId: string;
    turnId: string;
    confirmId?: string;
    operationId?: string;
    revision: number;
    at: number;
    expiresAt?: number;
}
export interface ApprovalTransfer {
    retirement: Retirement;
    textDigest: string;
    settlement: {
        usage?: BotTurnUsage;
        estimatedTokens: number;
    };
}
type Visible = (turnId: string, confirmId?: string) => boolean;
type StepState = BotPrivateStep["state"];
type Stored = {
    card: BotPrivateCard;
    toolName: string;
    instanceId?: string;
    connectorRevision?: number;
    succeededAt?: number;
    textDigest?: string;
    sealed?: string;
    receipt?: string;
    connectorBinding?: string;
    reconcileData?: string;
};
export declare const sameTopic: (a: BotPrivateTopic, b: BotPrivateTopic) => boolean;
/** The same SQLite connection and write lock as turn_intents, confirmations and quota settlement. */
export declare class PrivateLedger {
    #private;
    constructor(db: DatabaseSync, atomic: <T>(fn: () => T) => T);
    private notice;
    outbox(skip?: readonly string[]): PrivateNotice[];
    hasNotice(eventId: string): boolean;
    ack(eventId: string): void;
    visibility(turnId: string, confirmId?: string): PrivateVisibility | undefined;
    matchesAssistant(source: BotPrivateSource): boolean;
    private operation;
    private save;
    trustChanged(turnId: string, at: number): void;
    begin(scope: BotActorScope, turnId: string, requestId: string, at: number, space?: BotTurnSpaceRoute, originRef?: string, action?: ReplyRead): BotPrivateOperation | undefined;
    operationMeta(turnId: string): {
        originRef?: string;
        sourceKind: string;
        label: string;
        revision: number;
    } | undefined;
    bindAssistant(turnId: string, messageId: string, now: number): void;
    step(turnId: string, call: string, tool: string, state: StepState, now: number, read?: {
        query: string;
        maxResults?: number;
    }): void;
    retry(scope: BotActorScope, args: BotPrivateRetryReadArgs, now: number, consume: boolean): {
        query: string;
        maxResults?: number;
    };
    private stored;
    card(scope: BotActorScope, confirmId: string): BotPrivateCard | undefined;
    private erasing;
    workReceipts(scope: BotActorScope, offset: number): {
        card: BotPrivateCard;
        toolName: string;
        operation: BotPrivateOperation;
        createdAt: number;
        succeededAt: number | undefined;
    }[];
    recordDelivery(scope: BotActorScope, epoch: BotAuthEpoch, turnId: string, call: string, tool: string, file: BotDeliverableSummary, at: number): void;
    hasDeliveryGaps(scope: BotActorScope, epoch: BotAuthEpoch): boolean;
    workDeliveries(scope: BotActorScope, epoch: BotAuthEpoch, offset: number, id?: string): {
        file: BotDeliverableSummary;
        tool: string;
        requestId: string;
        turnId: string;
        call: string;
        seq: number;
        assigned: number;
        observed: number;
        at: number;
    }[];
    material(scope: BotActorScope, confirmId: string): Stored;
    detached(turnId: string): boolean;
    pendingDetached(): {
        turnId: string;
        confirmId: string;
    }[];
    private publish;
    register(record: Stored, transfer?: ApprovalTransfer): void;
    retiring(): {
        phase: number;
        record: Stored;
        transfer: ApprovalTransfer;
    }[];
    checkpoint(confirmId: string, phase: number): void;
    activate(confirmId: string, now: number, settle: (transfer: ApprovalTransfer) => void): void;
    liveDecision(confirmId: string, decision: Exclude<BotPrivateDecision, "pending">, now: number, grantScope?: "once" | "turn"): void;
    editable(scope: BotActorScope, args: BotPrivateReviseArgs, now: number): Stored;
    revise(scope: BotActorScope, args: BotPrivateReviseArgs, now: number, update: {
        argsDigest: string;
        sealed?: string;
        live?: {
            title: string;
            summary: string;
            argsPreview: Record<string, unknown>;
            target: string;
            impact: string;
            risk: string;
            connectorBinding?: string;
        };
    }): BotPrivateCard;
    decide(scope: BotActorScope, args: BotPrivateDecideArgs, now: number, live: () => void): {
        execute: boolean;
        card: BotPrivateCard;
    };
    execution(confirmId: string, next: Exclude<BotPrivateExecution, "not_started" | "waiting">, now: number, reasonCode?: string): BotPrivateCard;
    receipt(confirmId: string, receipt: string): void;
    liveExecution(turnId: string, call: string, state: "running" | "succeeded" | "failed" | "unknown" | "not_executed", now: number, reasonCode?: string): boolean;
    /** Atomic outbound send-right claim right before a single external connector write. */
    claimLiveOutbound(turnId: string, call: string, now: number, reconcileData?: Record<string, unknown>): string;
    countPendingConnectorCards(input: {
        readonly accountId: string;
        readonly nodeId?: string;
        readonly target: {
            readonly app: string;
            readonly instance: string;
        };
        readonly service?: string;
        readonly botId?: string;
        readonly now?: number;
    }): number;
    revokePendingByConnector(accountId: string, target: {
        app: string;
        instance: string;
    }, options?: {
        service?: string;
        botId?: string;
    }, now?: number): number;
    private retire;
    revoke(confirmId: string, now: number): void;
    sweep(now: number): void;
    finish(turnId: string, status: BotTurnTerminalStatus, now: number): void;
    recover(now: number): void;
    purge(botId: string | null, accountId: string, threadId?: string, now?: number): void;
    lookup(scope: BotActorScope, args: Extract<BotPrivateLookupArgs, {
        namespace: "decide";
    }>, visible: Visible): BotPrivateLookupResult;
    records(scope: BotActorScope, args: BotPrivateRecordsArgs, visible: Visible, nonce: string, now?: number, withCards?: boolean): BotPrivateRecordsResult;
}
export {};
