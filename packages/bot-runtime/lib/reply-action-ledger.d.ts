import type { DatabaseSync } from "node:sqlite";
import { type BotActionInvokeArgs, type BotActionKind, type BotActionListArgs, type BotActionListResult, type BotActionResult, type BotActionSource, type BotPrivateOperation, type BotPrivateTopic, type BotTurnSpaceRoute } from "@dsh-mobile/protocol";
import type { ReplyIssue } from "./reply-action-read.ts";
import type { BotActorScope } from "./types.ts";
export interface ReplyMaterial {
    source: BotActionSource;
    operation?: BotPrivateOperation;
    originRef: string;
    text: string;
    kind?: "query" | "result" | "brief" | "plan";
    issue?: ReplyIssue;
}
export interface ReplyCandidate {
    kind: BotActionKind;
    revision: string;
    expiresAt?: number;
}
type ReceiptScope = BotActorScope & {
    receiptOwner?: string;
};
type ReadRefusal = "turn/quota-exceeded" | "turn/busy" | "turn/request-id-conflict";
/** Offers are connection-bound. Only the immutable result reference survives a claimed group. */
export declare class ReplyActionLedger {
    #private;
    constructor(db: DatabaseSync, atomic: <T>(fn: () => T) => T);
    track(scope: BotActorScope, operation: BotPrivateOperation): void;
    bind(scope: BotActorScope, turnId: string, messageId: string, space?: BotTurnSpaceRoute): void;
    record(turnId: string, issue: ReplyIssue, kind: NonNullable<ReplyMaterial["kind"]>): void;
    latest(scope: BotActorScope, topic: BotPrivateTopic): ReplyMaterial | undefined;
    /** Retire before any asynchronous candidate checks. A late response cannot replace a newer display. */
    retire(connection: string, generation: number): boolean;
    list(scope: BotActorScope, args: BotActionListArgs, connection: string, material: ReplyMaterial | undefined, candidates: readonly ReplyCandidate[], now: number): BotActionListResult;
    private offer;
    peek(scope: BotActorScope, args: BotActionInvokeArgs, connection: string, now: number): "dispatch" | "plan" | "save" | "query" | "retryRead" | "brief" | "locateApproval" | "locateTask" | "refreshTask" | "viewFile" | "openWorkbench";
    /** A list started before another peer observed a change must not publish its old snapshot. */
    checkingSave(connection: string, turnId: string): (snapshot?: string) => number;
    /** Only the snapshot prefix is shared. The rest of the revision remains login and policy bound. */
    reconcileSave(material: ReplyMaterial, snapshot?: string, listOrder?: number): Map<string, number>;
    consume(scope: ReceiptScope, args: BotActionInvokeArgs, connection: string, material: ReplyMaterial | undefined, candidates: readonly ReplyCandidate[], now: number, prepare: (kind: BotActionKind) => BotActionResult): BotActionResult;
    /** Retain the original digest and refusal across restarts. Never replace a real turn's receipt. */
    refuseRead(scope: ReceiptScope, result: Extract<BotActionResult, {
        kind: "read";
    }>, refusal: ReadRefusal): void;
    private receipt;
    resultSource(scope: ReceiptScope, requestId: string): BotActionSource | undefined;
    lookup(scope: ReceiptScope, args: BotPrivateTopic & {
        requestId: string;
    }): BotActionResult | undefined;
    replay(scope: ReceiptScope, args: BotActionInvokeArgs): BotActionResult | undefined;
    currentDisplay(connection: string, generation: number): boolean;
    withdraw(connection: string, revision: number): void;
    disconnect(connection: string): void;
    sweep(now: number): void;
    recover(): void;
    purge(botId: string, accountId: string, threadId?: string): void;
}
export {};
