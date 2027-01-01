import { type BotPrivateReview, type BotReviewTrust } from "./bot-auto-review.ts";
export declare const BOT_CAP_PRIVATE_RECORDS = "bot/v1/private-records";
export declare const BOT_CAP_REPLY_ACTIONS = "bot/v1/reply-actions";
export declare const BOT_REPLY_ACTION_MAX_ITEMS = 3;
export declare const BOT_REPLY_ACTION_TTL_MS = 300000;
export declare const BOT_ACTION_KINDS: readonly ["query", "brief", "plan", "save", "dispatch", "locateApproval", "locateTask", "refreshTask", "retryRead", "viewFile", "openWorkbench"];
export declare const BOT_CAP_PRIVATE_APPROVAL = "bot/v1/private-approval";
export declare const BOT_CAP_PRIVATE_REVISE = "bot/v1/private-revise";
export declare const BOT_CAP_PRIVATE_LEGACY_LIVE = "bot/v1/private-legacy-live";
export declare const BOT_PRIVATE_DEFAULT_LIMIT = 20;
export declare const BOT_PRIVATE_MAX_LIMIT = 50;
export declare const BOT_PRIVATE_PAGE_BYTES: number;
export declare const BOT_PRIVATE_MAX_STEPS = 32;
export declare const BOT_PRIVATE_RPC_METHODS: readonly ["bot/private/records", "bot/private/card", "bot/private/decide", "bot/private/lookup", "bot/private/retryRead", "bot/private/trust", "bot/private/revise", "bot/action/list", "bot/action/invoke"];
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
/** Shared, argument-free names for live steps and their ledger projections. */
export declare function botComputerStepLabel(name: string): "查看电脑信息" | "查看电脑画面" | "操作电脑鼠标" | "操作电脑键盘" | "操作电脑应用" | "执行电脑命令" | "核对浏览器操作" | "操作电脑";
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
    review?: BotPrivateReview;
}
export type BotPrivateTrustArgs = Version & BotPrivateTopic & {
    turnId: string;
} & ({
    action: "get";
} | {
    action: "grant" | "revoke";
    scopeId: string;
});
export interface BotPrivateTrustResult extends Version {
    turnId: string;
    trust?: BotReviewTrust;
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
export declare const BOT_PRIVATE_EDIT_FIELDS: readonly ["to", "cc", "bcc", "subject", "body", "summary", "start", "end", "attendees", "description", "location", "name", "content", "title"];
export interface BotPrivateEdit {
    key: typeof BOT_PRIVATE_EDIT_FIELDS[number];
    value: string;
}
export type BotPrivateRevision = {
    changes: BotPrivateEdit[];
} | {
    prompt: string;
};
export type BotPrivateReviseArgs = Version & BotPrivateTopic & CardKey & {
    expectedRevision: number;
} & BotPrivateRevision;
export interface BotPrivateCardResult extends Version {
    card: BotPrivateCard;
    details: {
        label: string;
        value: string;
    }[];
    complete: boolean;
    editable?: BotPrivateEdit[];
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
export type BotActionKind = typeof BOT_ACTION_KINDS[number];
export type BotActionSource = BotPrivateSource & {
    sourceKind: "assistant" | "operation";
};
export interface BotWireAction {
    actionId: string;
    kind: BotActionKind;
    source: BotActionSource;
    setRevision: number;
    labelKey: BotActionKind;
    iconKey: BotActionKind;
    expiresAt: number;
}
export interface BotActionListArgs extends Version, BotPrivateTopic {
    sourceMessageId?: string;
    displayGeneration: number;
}
export interface BotActionListResult extends Version {
    setRevision: number;
    serverTime: number;
    items: BotWireAction[];
}
export interface BotActionInvokeArgs extends Version, BotPrivateTopic {
    requestId: string;
    actionId: string;
    sourceMessageId: string;
    setRevision: number;
}
export type BotActionResult = Version & {
    requestId: string;
    operationId: string;
} & ({
    kind: "read";
    turnId: string;
} | {
    kind: "approval";
    confirmId: string;
} | {
    kind: "dispatch";
    originRef: string;
    originRevision: number;
    previewId?: string;
} | {
    kind: "navigate";
    target: "message" | "approval" | "task" | "file" | "workbench";
    ref: string;
});
export type BotPrivateLookupArgs = Version & BotPrivateTopic & ({
    namespace: "decide";
    operationId: string;
} | {
    namespace: "action";
    requestId: string;
});
export type BotPrivateLookupResult = Version & ({
    state: "pending" | "unknown";
} | {
    state: "recorded";
    ref: {
        kind: "card";
        confirmId: string;
    } | {
        kind: "action";
        value: BotActionResult;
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
    kind: "operation" | "card" | "action";
    id: string;
    revision: number;
    pushEventId?: string;
    expiresAt?: number;
}
export interface BotPrivateRpcArgsMap {
    "bot/action/list": BotActionListArgs;
    "bot/action/invoke": BotActionInvokeArgs;
    "bot/private/records": BotPrivateRecordsArgs;
    "bot/private/card": BotPrivateCardArgs;
    "bot/private/revise": BotPrivateReviseArgs;
    "bot/private/decide": BotPrivateDecideArgs;
    "bot/private/lookup": BotPrivateLookupArgs;
    "bot/private/retryRead": BotPrivateRetryReadArgs;
    "bot/private/trust": BotPrivateTrustArgs;
}
export interface BotPrivateResults {
    "bot/action/list": BotActionListResult;
    "bot/action/invoke": BotActionResult;
    "bot/private/records": BotPrivateRecordsResult;
    "bot/private/card": BotPrivateCardResult;
    "bot/private/revise": BotPrivateCardResult;
    "bot/private/decide": BotPrivateDecideResult;
    "bot/private/lookup": BotPrivateLookupResult;
    "bot/private/retryRead": BotPrivateRetryReadResult;
    "bot/private/trust": BotPrivateTrustResult;
}
export declare function isBotPrivateOperationId(x: unknown): x is string;
export declare function parseBotPrivateRpcArgs<M extends BotPrivateMethod>(method: M, raw: unknown): BotPrivateRpcArgsMap[M] | null;
export declare function parseBotPrivateResult<M extends BotPrivateMethod>(method: M, raw: unknown): BotPrivateResults[M] | null;
export declare function isBotPrivateChanged(value: unknown): value is BotPrivateChanged;
/** Both command representations must be complete before a host action can be approved. */
export declare function isCompleteComputerExecPreview(input: unknown): boolean;
/** Old and new confirmation paths must show the same identifiable target and change. */
export declare function isCompleteBrowserPreview({ action, host, label, ref, option, fileName, key }: Record<string, unknown>): boolean;
export {};
