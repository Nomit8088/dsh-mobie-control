export declare const BOT_CAP_PRIVATE_RECORDS = "bot/v1/private-records";
export declare const BOT_CAP_PRIVATE_APPROVAL = "bot/v1/private-approval";
export declare const BOT_CAP_PRIVATE_LEGACY_LIVE = "bot/v1/private-legacy-live";
export declare const BOT_PRIVATE_DEFAULT_LIMIT = 20;
export declare const BOT_PRIVATE_MAX_LIMIT = 50;
export declare const BOT_PRIVATE_PAGE_BYTES: number;
export declare const BOT_PRIVATE_MAX_STEPS = 32;
export declare const BOT_PRIVATE_RPC_METHODS: readonly ["bot/private/records", "bot/private/card", "bot/private/decide", "bot/private/lookup", "bot/private/retryRead"];
export type BotPrivateMethod = typeof BOT_PRIVATE_RPC_METHODS[number];
export declare function isBotPrivateMethod(method: unknown): method is BotPrivateMethod;
interface Version {
    schemaVersion: 1;
}
export interface BotPrivateTopic {
    threadId: string;
    spaceId?: string;
    contextId?: string;
}
export interface BotPrivateSource extends BotPrivateTopic {
    requestId: string;
    turnId: string;
    sourceMessageId: string;
    sourceKind: "assistant" | "operation" | "user";
    sourceRevision: number;
}
export interface BotPrivateStep {
    toolCallId: string;
    order: number;
    label: string;
    revision: number;
    state: "preparing" | "waiting" | "running" | "succeeded" | "failed" | "stopped" | "unknown";
    /** Only a failed or stopped read with a live, server-held retry binding. */
    retryable?: true;
}
export interface BotPrivateOperation {
    source: BotPrivateSource;
    operationId: string;
    revision: number;
    at: number;
    label: string;
    steps: BotPrivateStep[];
    total: number;
    truncated: boolean;
    confirmId?: string;
    attemptId?: string;
    originRef?: string;
}
export type BotPrivateDecision = "pending" | "approved" | "declined" | "expired" | "cancelled" | "revoked";
export type BotPrivateExecution = "not_started" | "waiting" | "running" | "succeeded" | "failed" | "not_executed" | "unknown";
interface CardKey {
    confirmId: string;
    turnId: string;
    toolCallId: string;
    argsDigest: string;
}
export interface BotPrivateCard extends CardKey {
    source: BotPrivateSource;
    mode: "live" | "detached" | "dispatch";
    revision: number;
    title: string;
    target: string;
    impact: string;
    risk: string;
    needsSecondCheck: boolean;
    allowTurnGrant: boolean;
    expiresAt: number;
    updatedAt: number;
    decision: BotPrivateDecision;
    grantScope?: "once" | "turn";
    execution: BotPrivateExecution;
    evidenceRef?: string;
    previewId?: string;
    reasonCode?: string;
}
export interface BotPrivateRecordsArgs extends Version, BotPrivateTopic {
    filter: "all" | "pending";
    cursor?: string;
    limit?: number;
}
export interface BotPrivateRecordsResult extends Version {
    operations: BotPrivateOperation[];
    cards: BotPrivateCard[];
    tasks: [];
    snapshotRevision: number;
    serverTime: number;
    nextCursor?: string;
}
export interface BotPrivateCardArgs extends Version, BotPrivateTopic {
    confirmId: string;
}
export interface BotPrivateCardResult extends Version {
    card: BotPrivateCard;
    details: {
        label: string;
        value: string;
    }[];
    complete: boolean;
}
export interface BotPrivateDecideArgs extends Version, BotPrivateTopic, CardKey {
    operationId: string;
    expectedRevision: number;
    decision: {
        approved: true;
        grantScope: "once" | "turn";
    } | {
        approved: false;
        reason?: string;
    };
}
export interface BotPrivateDecideResult extends Version {
    operationId: string;
    card: BotPrivateCard;
}
export interface BotPrivateLookupArgs extends Version, BotPrivateTopic {
    namespace: "decide";
    operationId: string;
}
export type BotPrivateLookupResult = Version & ({
    state: "pending" | "unknown";
} | {
    state: "recorded";
    ref: {
        kind: "card";
        confirmId: string;
    };
});
export interface BotPrivateRetryReadArgs extends Version, BotPrivateTopic {
    operationId: string;
    toolCallId: string;
    expectedRevision: number;
    requestId: string;
}
export interface BotPrivateRetryReadResult extends Version {
    requestId: string;
    turnId: string;
}
export interface BotPrivateChanged extends Version {
    t: "bot/private/changed";
    threadId: string;
    kind: "operation" | "card";
    id: string;
    revision: number;
    pushEventId?: string;
    expiresAt?: number;
}
export interface BotPrivateRpcArgsMap {
    "bot/private/records": BotPrivateRecordsArgs;
    "bot/private/card": BotPrivateCardArgs;
    "bot/private/decide": BotPrivateDecideArgs;
    "bot/private/lookup": BotPrivateLookupArgs;
    "bot/private/retryRead": BotPrivateRetryReadArgs;
}
export interface BotPrivateResults {
    "bot/private/records": BotPrivateRecordsResult;
    "bot/private/card": BotPrivateCardResult;
    "bot/private/decide": BotPrivateDecideResult;
    "bot/private/lookup": BotPrivateLookupResult;
    "bot/private/retryRead": BotPrivateRetryReadResult;
}
export declare function isBotPrivateOperationId(x: unknown): x is string;
export declare function parseBotPrivateRpcArgs<M extends BotPrivateMethod>(method: M, raw: unknown): BotPrivateRpcArgsMap[M] | null;
export declare function parseBotPrivateResult<M extends BotPrivateMethod>(method: M, raw: unknown): BotPrivateResults[M] | null;
export declare function isBotPrivateChanged(value: unknown): value is BotPrivateChanged;
/** Old and new confirmation paths must show the same identifiable target and change. */
export declare function isCompleteBrowserPreview({ action, host, label, ref, option, fileName, key }: Record<string, unknown>): boolean;
export {};
