import { isBotNodeId, type BotDshAuthEpoch, type BotDshConfigLease, type PlatformSigned } from "./platform.ts";
import { type BotPrivateSource, type BotPrivateTopic } from "./bot-private.ts";
export declare const BOT_CAP_DISPATCH_CONFIG: "bot/v1/dispatch-config";
export declare const BOT_CAP_DISPATCH_PLAN: "bot/v1/dispatch-plan";
export declare const BOT_DISPATCH_PLAN_MAX_ITEMS = 16;
/** Optional capability gating `DispatchWireTask.receiptMessageId` and `BotHistoryItem.{turnId,dispatchReceipt}`. */
export declare const BOT_CAP_DISPATCH_RECEIPTS: "bot/v1/dispatch-receipts";
export declare const BOT_DSH_CONFIG: "dispatch/config-v1";
export declare const BOT_DSH_CONFIG_HEADER: "x-cetus-dispatch-config";
/** Discovery hint only. The signed lease and Bridge independently enforce the route. */
export declare const BOT_DSH_CONFIG_ROUTE_HEADER: "x-cetus-dispatch-route";
/** Optional zero-content push channel on `/mobile/bot-v1` (authorized by existing `dispatch/inspect` lease). */
export declare const BOT_DSH_DISPATCH_WATCH: "dispatch/watch-v1";
export declare const BOT_DSH_DISPATCH_WATCH_HEADER: "x-cetus-dispatch-watch";
export declare const BOT_DSH_DISPATCH_WATCH_METHODS: readonly ["dispatch/watch", "dispatch/unwatch"];
export type BotDshDispatchWatchMethod = (typeof BOT_DSH_DISPATCH_WATCH_METHODS)[number];
export declare const DSH_DISPATCH_WATCH_EVENT_KINDS: readonly ["step_start", "assistant_message", "turn_end", "needs_user", "pending_resolved"];
export type DshDispatchWatchEventKind = (typeof DSH_DISPATCH_WATCH_EVENT_KINDS)[number];
export declare const PLATFORM_BOT_NODE_DSH_CONFIG_LEASES_PATH: "/api/v1/bot-nodes/dsh-config-leases";
export declare const BOT_DSH_CONFIG_ORDINARY_METHODS: readonly ["dispatch/catalog", "dispatch/open", "dispatch/send", "dispatch/inspect"];
export declare const BOT_DSH_CONFIG_PERSONAL_METHODS: readonly ["dispatch/catalog", "dispatch/open", "dispatch/send", "dispatch/inspect"];
export declare const BOT_DSH_CONFIG_METHODS: readonly ["dispatch/catalog", "dispatch/open", "dispatch/send", "dispatch/inspect"];
export type BotDshConfigMethod = (typeof BOT_DSH_CONFIG_METHODS)[number];
export type BotDispatchRoute = "ordinary" | "personal";
declare const BOT_DISPATCH_PLAN_RPC_METHODS: readonly ["bot/dispatch/plans", "bot/dispatch/plan", "bot/dispatch/control"];
export declare function isBotDispatchPlanMethod(method: unknown): method is (typeof BOT_DISPATCH_PLAN_RPC_METHODS)[number];
export declare const BOT_DISPATCH_CONFIG_RPC_METHODS: readonly ["bot/dispatch/plans", "bot/dispatch/plan", "bot/dispatch/control", "bot/dispatch/origin", "bot/dispatch/options", "bot/dispatch/prepare", "bot/dispatch/preview", "bot/dispatch/models", "bot/dispatch/revise", "bot/dispatch/confirm", "bot/dispatch/dismiss", "bot/dispatch/inspect", "bot/dispatch/calls", "bot/dispatch/personal/inspect", "bot/private/resolve"];
export type BotDispatchConfigMethod = (typeof BOT_DISPATCH_CONFIG_RPC_METHODS)[number];
export declare const BOT_DISPATCH_ACTUAL_MAX_INLINE = 32;
export declare const BOT_DISPATCH_CATALOG_MAX_PAGE = 50;
export declare const BOT_DISPATCH_INSTRUCTION_MAX = 16000;
export declare const BOT_DISPATCH_FILES_MAX = 32;
export declare const BOT_DISPATCH_DISCLOSURE: "\u8BE5\u7535\u8111\u4F1A\u8BDD\u540E\u7EED\u4E5F\u6CBF\u7528\u6B64\u914D\u7F6E\uFF0C\u4E0D\u6539\u53D8\u7535\u8111\u9ED8\u8BA4\u503C\u548C\u5C0F\u9CB8\u7684\u5BF9\u8BDD\u6A21\u578B";
export declare function isBotDispatchConfigMethod(method: unknown): method is BotDispatchConfigMethod;
export declare function isBotDshConfigMethod(method: unknown): method is BotDshConfigMethod;
export declare function isBotDshDispatchWatchMethod(method: unknown): method is BotDshDispatchWatchMethod;
export declare function isBotDshConfigAllowedForRoute(route: BotDispatchRoute, method: string): boolean;
export type DispatchModelChoice = {
    readonly provider: string;
    readonly model: string;
} & ({
    readonly effortMode: "explicit";
    readonly reasoningEffort: string;
} | {
    readonly effortMode: "default";
    readonly effectiveDefault: string;
} | {
    readonly effortMode: "unsupported";
});
export interface DispatchActualCall {
    readonly step: number;
    readonly attempt: number;
    readonly headerSeq: number;
    readonly eventSeq: number;
    readonly eventKind: "assistant/attempt" | "assistant/message";
    readonly choice: DispatchModelChoice;
}
export interface DispatchModelOption {
    readonly provider: string;
    readonly model: string;
    readonly name: string;
    readonly efforts: readonly string[];
    readonly defaultEffort?: string;
    readonly effortSupport: "selectable" | "unsupported" | "unknown";
}
export interface DispatchModelPick {
    readonly provider: string;
    readonly model: string;
    readonly choice?: DispatchModelChoice;
}
export type DispatchTarget = {
    readonly hostId: string;
    readonly workspaceId: string;
    readonly route: BotDispatchRoute;
} & ({
    readonly mode: "create";
    readonly sessionId?: never;
} | {
    readonly mode: "continue";
    readonly sessionId: string;
});
export interface DispatchHumanSource extends BotPrivateTopic {
    readonly turnId: string;
    readonly userMessageId: string;
    readonly textDigest: string;
    readonly origin: "user_message" | "direct_entry";
    readonly revision: number;
}
export type DispatchOriginInput = BotPrivateTopic & {
    readonly schemaVersion: 1;
    readonly operationId: string;
} & ({
    readonly kind: "message";
    readonly turnId: string;
    readonly userMessageId: string;
} | {
    readonly kind: "pending";
    readonly confirmId: string;
} | {
    readonly kind: "direct";
    readonly text: string;
    readonly replace?: {
        readonly itemId: string;
        readonly queueRevision: number;
    };
} | {
    readonly kind: "recheck";
    readonly dispatchId: string;
    readonly attemptId: string;
    readonly queueRevision?: number;
});
export type DispatchTargetOption = {
    readonly label: string;
    readonly revision: number;
    readonly expiresAt: number;
} & ({
    readonly kind: "host" | "workspace";
    readonly optionId: string;
} | {
    readonly kind: "target";
    readonly targetRef: string;
    readonly mode: "create" | "continue";
    readonly route: BotDispatchRoute;
    readonly sessionId?: string;
});
export interface DispatchOptionPage {
    readonly items: readonly DispatchTargetOption[];
    readonly revision: number;
    readonly nextCursor?: string;
}
export interface DispatchCatalog {
    readonly catalogRevision: string;
    readonly configRevision: string;
    readonly models: readonly DispatchModelOption[];
    readonly selected?: DispatchModelChoice;
    readonly origin: "host_default" | "session";
    readonly partial: boolean;
    readonly busy: boolean;
    readonly expiresAt: number;
    readonly nextCursor?: string;
}
export interface DispatchPreview {
    readonly previewId: string;
    readonly originRef: string;
    readonly source: BotPrivateSource;
    readonly confirmId: string;
    readonly target: DispatchTarget;
    readonly hostName: string;
    readonly workspaceName: string;
    readonly sessionName?: string;
    readonly instruction: string;
    readonly instructionDigest: string;
    readonly catalog: DispatchCatalog;
    readonly pick?: {
        readonly provider: string;
        readonly model: string;
    };
    readonly choice?: DispatchModelChoice;
    readonly scope: "session";
    readonly revision: number;
    readonly bindingDigest: string;
    readonly expiresAt: number;
    readonly ready: boolean;
    readonly humanSource?: DispatchHumanSource;
    readonly executeBy?: number;
    readonly reasonCode?: string;
    readonly needsSecondCheck?: boolean;
}
export type DispatchDelivery = "prepared" | "creating" | "created" | "queued" | "configuring" | "configured" | "sending" | "accepted" | "denied" | "unknown";
export type DispatchTaskResult = "pending" | "running" | "needs_user" | "turn_end" | "succeeded" | "paused" | "not_sent" | "failed" | "interrupted" | "cancelled" | "unknown";
export interface DispatchWireProgress {
    readonly treeId: string;
    readonly sourceRevision: number;
    readonly observedAt: number;
    readonly weightedProgress?: number;
    readonly leaves?: {
        readonly done: number;
        readonly total: number;
    };
    readonly stage?: string;
}
export interface DispatchWireTask {
    readonly dispatchId: string;
    /** Do not relabel one surviving receipt as the entire plan. */
    readonly planMember?: true;
    /** A verified checklist belongs to this attempt, including a standalone dispatch. */
    readonly goalVerified?: true;
    readonly attemptId: string;
    readonly sendRequestId: string;
    readonly source: BotPrivateSource;
    readonly target: DispatchTarget;
    readonly boundSessionId?: string;
    readonly taskId?: string;
    readonly runId?: string;
    readonly revision: number;
    readonly title: string;
    readonly hostName: string;
    readonly workspaceName: string;
    readonly sessionName?: string;
    readonly origin: "host_default" | "session";
    readonly queue?: {
        readonly itemId: string;
        readonly revision: number;
        readonly executeBy: number;
    };
    readonly statusText: string;
    readonly workbenchRef?: string;
    readonly actualTruncated: boolean;
    readonly requested: DispatchModelChoice;
    readonly applied?: DispatchModelChoice;
    readonly actual?: readonly DispatchActualCall[];
    readonly verification: "pending" | "matched" | "mismatch" | "unknown";
    readonly delivery: DispatchDelivery;
    readonly result: DispatchTaskResult;
    readonly freshness: "current" | "stale" | "offline";
    readonly updatedAt: number;
    readonly verifiedAt?: number;
    readonly progress?: DispatchWireProgress;
    readonly evidenceRef?: string;
    readonly files: readonly {
        readonly ref: string;
        readonly name: string;
    }[];
    readonly canOpenWorkbench: boolean;
    readonly reasonCode?: string;
    /** Controlled follow-up receipt message id emitted for the latest milestone (if any). */
    readonly receiptMessageId?: string;
}
export interface DispatchPersonalInspectItem {
    readonly itemId: string;
    readonly dispatchId?: string;
    readonly attemptId?: string;
    readonly state: "waiting" | "configuring" | "sending" | "accepted" | "unknown" | "paused";
    readonly textDigest: string;
    readonly text: string;
    readonly revision: number;
    readonly executeBy?: number;
    readonly boundChoice?: DispatchModelChoice;
    readonly legacyUnbound?: true;
    readonly reasonCode?: string;
}
export interface DispatchPersonalInspectResult {
    readonly schemaVersion: 1;
    readonly hostId: string;
    readonly sessionId: string;
    readonly queueRevision: number;
    readonly paused: boolean;
    readonly reason: string;
    readonly items: readonly DispatchPersonalInspectItem[];
}
export interface DispatchPendingPage {
    readonly schemaVersion: 1;
    readonly entries: readonly {
        readonly previewId: string;
        readonly originRevision: number;
        readonly turnId: string;
        readonly state: "pending" | "waiting";
    }[];
    readonly nextCursor?: string;
}
export interface DispatchPlanItem {
    readonly previewId: string;
    readonly title: string;
    /** Earlier preview ids in the same immutable graph, never client-supplied indices. */
    readonly dependsOn: readonly string[];
    readonly state: "pending" | "waiting" | "submitted" | "cancelled" | "expired";
    readonly dispatchId?: string;
    readonly attemptId?: string;
}
export interface DispatchPlan {
    readonly schemaVersion: 1;
    readonly turnId: string;
    readonly revision: number;
    readonly paused: boolean;
    readonly items: readonly DispatchPlanItem[];
    readonly operationRecorded?: boolean;
}
export interface DispatchPlanAuthorization {
    readonly previewId: string;
    readonly confirmId: string;
    readonly expectedRevision: number;
    readonly bindingDigest: string;
    readonly choice: DispatchModelChoice;
}
export type DispatchPlanControl = BotPrivateTopic & {
    readonly schemaVersion: 1;
    readonly turnId: string;
    readonly operationId: string;
    readonly expectedRevision: number;
} & ({
    readonly action: "authorize";
    readonly items: readonly DispatchPlanAuthorization[];
} | {
    readonly action: "withdraw" | "cancel";
    readonly previewIds: readonly string[];
} | {
    readonly action: "pause" | "resume";
});
export interface BotDispatchConfigRpcArgsMap {
    "bot/dispatch/plans": BotPrivateTopic & {
        readonly schemaVersion: 1;
        readonly cursor?: string;
    };
    "bot/dispatch/plan": BotPrivateTopic & {
        readonly schemaVersion: 1;
        readonly operationId?: string;
    } & ({
        readonly previewId: string;
    } | {
        readonly turnId: string;
    });
    "bot/dispatch/control": DispatchPlanControl;
    "bot/dispatch/origin": DispatchOriginInput;
    "bot/dispatch/options": BotPrivateTopic & {
        readonly schemaVersion: 1;
        readonly originRef?: string;
        readonly previewId?: string;
        readonly parentOptionId?: string;
        readonly expectedRevision?: number;
        readonly cursor?: string;
        readonly limit?: number;
    };
    "bot/dispatch/prepare": BotPrivateTopic & {
        readonly schemaVersion: 1;
        readonly operationId: string;
        readonly originRef: string;
        readonly originRevision: number;
        readonly targetRef?: string;
        readonly optionsRevision?: number;
    };
    "bot/dispatch/preview": BotPrivateTopic & {
        readonly schemaVersion: 1;
        readonly previewId: string;
    };
    "bot/dispatch/models": BotPrivateTopic & {
        readonly schemaVersion: 1;
        readonly previewId: string;
        readonly expectedRevision: number;
        readonly catalogRevision: string;
        readonly cursor?: string;
        readonly limit?: number;
    };
    "bot/dispatch/revise": BotPrivateTopic & {
        readonly schemaVersion: 1;
        readonly previewId: string;
        readonly operationId: string;
        readonly expectedRevision: number;
    } & ({
        readonly targetRef: string;
        readonly optionsRevision: number;
    } | {
        readonly pick: DispatchModelPick;
    } | {
        readonly instruction: string;
    });
    "bot/dispatch/confirm": BotPrivateTopic & {
        readonly schemaVersion: 1;
        readonly previewId: string;
        readonly confirmId: string;
        readonly operationId: string;
        readonly expectedRevision: number;
        readonly bindingDigest: string;
        readonly choice: DispatchModelChoice;
        readonly scope: "session";
        readonly secondCheckConfirmed?: true;
    };
    "bot/dispatch/dismiss": BotPrivateTopic & {
        readonly schemaVersion: 1;
        readonly operationId: string;
        readonly expectedRevision: number;
    } & ({
        readonly previewId: string;
        readonly originRef?: never;
    } | {
        readonly originRef: string;
        readonly previewId?: never;
    });
    "bot/dispatch/inspect": BotPrivateTopic & {
        readonly schemaVersion: 1;
        readonly dispatchId: string;
        readonly attemptId: string;
    };
    "bot/dispatch/calls": BotPrivateTopic & {
        readonly schemaVersion: 1;
        readonly dispatchId: string;
        readonly attemptId: string;
        readonly expectedRevision: number;
        readonly cursor?: string;
        readonly limit?: number;
    };
    "bot/dispatch/personal/inspect": BotPrivateTopic & {
        readonly schemaVersion: 1;
        readonly hostId: string;
        readonly sessionId: string;
    };
    "bot/private/resolve": BotPrivateTopic & {
        readonly schemaVersion: 1;
        readonly ref: string;
        readonly kind: "navigate" | "file" | "workbench";
        readonly dispatchId?: string;
        readonly attemptId?: string;
    };
}
export type DispatchPrepareResult = {
    readonly schemaVersion: 1;
    readonly kind: "preview";
    readonly preview: DispatchPreview;
} | {
    readonly schemaVersion: 1;
    readonly kind: "select";
    readonly originRef: string;
    readonly originRevision: number;
    readonly page: DispatchOptionPage;
};
export type DispatchResolveResult = {
    readonly schemaVersion: 1;
} & ({
    readonly kind: "navigate";
    readonly target: "message" | "approval" | "task";
    readonly id: string;
} | {
    readonly kind: "file";
    readonly hostId: string;
    readonly sessionId: string;
    readonly seq: number;
    readonly index: number;
    readonly name: string;
} | {
    readonly kind: "workbench";
    readonly hostId: string;
    readonly hostName: string;
    readonly sessionId: string;
    readonly workspaceName: string;
});
export interface BotDispatchConfigResults {
    "bot/dispatch/plans": DispatchPendingPage;
    "bot/dispatch/plan": DispatchPlan;
    "bot/dispatch/control": DispatchPlan;
    "bot/dispatch/origin": {
        readonly schemaVersion: 1;
        readonly originRef: string;
        readonly originRevision: number;
        readonly expiresAt: number;
        readonly previewId?: string;
    };
    "bot/dispatch/options": {
        readonly schemaVersion: 1;
    } & DispatchOptionPage;
    "bot/dispatch/prepare": DispatchPrepareResult;
    "bot/dispatch/preview": {
        readonly schemaVersion: 1;
        readonly preview: DispatchPreview;
        readonly expired?: true;
    };
    "bot/dispatch/models": {
        readonly schemaVersion: 1;
        readonly catalog: DispatchCatalog;
    };
    "bot/dispatch/revise": {
        readonly schemaVersion: 1;
        readonly preview: DispatchPreview;
    };
    "bot/dispatch/confirm": {
        readonly schemaVersion: 1;
        readonly operationId: string;
        readonly dispatchId: string;
        readonly attemptId: string;
        readonly task: DispatchWireTask;
    };
    "bot/dispatch/dismiss": {
        readonly schemaVersion: 1;
        readonly state: "cancelled" | "already_claimed";
        readonly dispatchId?: string;
        readonly attemptId?: string;
    };
    "bot/dispatch/inspect": {
        readonly schemaVersion: 1;
        readonly task: DispatchWireTask;
    };
    "bot/dispatch/calls": {
        readonly schemaVersion: 1;
        readonly items: readonly DispatchActualCall[];
        readonly nextCursor?: string;
    };
    "bot/dispatch/personal/inspect": DispatchPersonalInspectResult;
    "bot/private/resolve": DispatchResolveResult;
}
export declare const BOT_DISPATCH_LOOKUP_NAMESPACES: readonly ["origin", "prepare", "revise", "confirm", "dismiss"];
export type BotDispatchLookupNamespace = (typeof BOT_DISPATCH_LOOKUP_NAMESPACES)[number];
export type BotDispatchLookupArgs = BotPrivateTopic & {
    readonly schemaVersion: 1;
    readonly namespace: BotDispatchLookupNamespace;
    readonly operationId: string;
};
export type BotDispatchLookupResult = {
    readonly schemaVersion: 1;
} & ({
    readonly state: "pending" | "unknown";
} | {
    readonly state: "recorded";
    readonly ref: {
        readonly kind: "origin";
        readonly originRef: string;
        readonly originRevision: number;
    } | {
        readonly kind: "preview";
        readonly previewId: string;
    } | {
        readonly kind: "task";
        readonly dispatchId: string;
        readonly attemptId: string;
    } | {
        readonly kind: "dismissed";
        readonly originRef: string;
        readonly previewId?: string;
    };
});
export interface BotDispatchTaskChanged {
    readonly schemaVersion: 1;
    readonly t: "bot/private/changed";
    readonly threadId: string;
    readonly kind: "task";
    readonly id: string;
    readonly revision: number;
}
export interface BotDispatchPreviewChanged {
    readonly schemaVersion: 1;
    readonly t: "bot/private/changed";
    readonly threadId: string;
    readonly kind: "preview";
    readonly id: string;
    readonly revision: number;
    readonly originRef: string;
}
export interface BotDshConfigLeaseRequest {
    readonly schemaVersion: 1;
    readonly accountId: string;
    readonly botId: string;
    readonly hostId: string;
    readonly grantEpoch: number;
    readonly route: BotDispatchRoute;
    readonly requestedCaps: readonly BotDshConfigMethod[];
}
export interface BotDshConfigLeasePair {
    readonly schemaVersion: 1;
    readonly lease: PlatformSigned<"bot-dsh-lease">;
    readonly configLease: PlatformSigned<"bot-dsh-config-lease">;
}
export interface DshConfigBound {
    readonly dispatchId: string;
    readonly attemptId: string;
    readonly sendRequestId: string;
    readonly target: DispatchTarget;
    readonly choice: DispatchModelChoice;
    readonly catalogRevision: string;
    readonly configRevision: string;
    readonly instructionDigest: string;
    readonly bindingDigest: string;
    readonly executeBy: number;
    readonly originRevision: number;
    readonly sourceRevision: number;
}
export interface DshConfigCatalogArgs {
    readonly schemaVersion: 1;
    readonly target: DispatchTarget;
    readonly cursor?: string;
    readonly limit?: number;
}
export interface DshConfigOpenArgs {
    readonly schemaVersion: 1;
    readonly bound: DshConfigBound;
}
export interface DshConfigOpenReply {
    readonly dispatchId: string;
    readonly sessionId: string;
    readonly workspaceId: string;
    readonly revision: number;
    readonly boundConfigRevision: string;
    readonly defaultDrifted?: true;
    readonly nonBlank?: true;
}
export interface DshConfigSendArgs {
    readonly schemaVersion: 1;
    readonly bound: DshConfigBound;
    readonly sessionId: string;
    readonly text: string;
    readonly cursor?: string;
    readonly boundConfigRevision?: string;
}
export interface DshConfigSendReply {
    readonly dispatchId: string;
    readonly sessionId: string;
    readonly sendRequestId: string;
    readonly applied: DispatchModelChoice;
    readonly accepted: true;
    readonly revision: number;
}
export interface DshConfigInspectArgs {
    readonly schemaVersion: 1;
    readonly dispatchId: string;
    readonly attemptId: string;
    readonly sendRequestId: string;
    readonly sessionId?: string;
    readonly cursor?: string;
    readonly limit?: number;
}
export interface DshConfigInspectFile {
    readonly seq: number;
    readonly index: number;
    readonly name: string;
}
export interface DshConfigInspectReply {
    readonly delivery: DispatchDelivery;
    readonly sessionId?: string;
    readonly revision: number;
    readonly applied?: DispatchModelChoice;
    readonly actual?: readonly DispatchActualCall[];
    readonly actualTruncated?: boolean;
    readonly nextCursor?: string;
    readonly verification: "pending" | "matched" | "mismatch" | "unknown";
    readonly runId?: string;
    readonly observedAt: number;
    readonly boundConfigRevision?: string;
    readonly executionEnded?: boolean;
    readonly turnOutcome?: "completed" | "failed" | "cancelled" | "interrupted" | "unknown";
    readonly sessionBusy?: boolean;
    readonly pendingInteraction?: boolean;
    readonly files?: readonly DshConfigInspectFile[];
    readonly reasonCode?: string;
}
export interface DshDispatchWatchArgs {
    readonly schemaVersion: 1;
    readonly dispatchId: string;
    readonly attemptId: string;
    readonly sendRequestId: string;
    readonly sessionId: string;
}
export interface DshDispatchWatchReply {
    readonly watching: true;
    readonly dispatchId: string;
    readonly attemptId: string;
    readonly sessionId: string;
}
export interface DshDispatchUnwatchArgs {
    readonly schemaVersion: 1;
    readonly dispatchId: string;
    readonly attemptId: string;
}
export interface DshDispatchUnwatchReply {
    readonly unwatched: true;
}
/** Zero-content hint frame pushed by Bridge when a watched session advances. */
export interface DshDispatchChangedEvent {
    readonly t: "event";
    readonly event: "dispatch/changed";
    readonly schemaVersion: 1;
    readonly dispatchId: string;
    readonly attemptId: string;
    readonly sessionId: string;
    readonly eventKind: DshDispatchWatchEventKind;
    readonly seq: number;
    readonly at: number;
}
export declare function checkDispatchModelChoice(x: unknown): x is DispatchModelChoice;
export declare function sameDispatchModelChoice(a: DispatchModelChoice | undefined, b: DispatchModelChoice | undefined): boolean;
/** Canonical wire comparison ignoring adapter-default materialization difference? No: exact match. */
export declare function choiceToHostSelection(choice: DispatchModelChoice): {
    provider: string;
    model: string;
    reasoningEffort?: string;
};
export declare function checkDispatchTarget(x: unknown): x is DispatchTarget;
export declare function isBotDispatchLookupArgs(raw: unknown): boolean;
export declare function parseBotDispatchLookupArgs(raw: unknown): BotDispatchLookupArgs | null;
export declare function parseBotDispatchLookupResult(raw: unknown): BotDispatchLookupResult | null;
export declare function isBotDispatchTaskChanged(value: unknown): value is BotDispatchTaskChanged;
export declare function isBotDispatchPreviewChanged(value: unknown): value is BotDispatchPreviewChanged;
export declare function parseBotDispatchConfigRpcArgs<M extends BotDispatchConfigMethod>(method: M, raw: unknown): BotDispatchConfigRpcArgsMap[M] | null;
export declare function parseBotDispatchConfigResult<M extends BotDispatchConfigMethod>(method: M, raw: unknown): BotDispatchConfigResults[M] | null;
/** Validate `bot/private/records` when `dispatchConfig` is negotiated (permits non-empty `tasks`). */
export declare function parseDispatchRecordsTasks(tasks: unknown): DispatchWireTask[] | null;
export declare function isValidDispatchActionMessageId(value: unknown): boolean;
export declare function parseBotDshConfigLeaseRequest(raw: unknown): BotDshConfigLeaseRequest | null;
export declare function parseBotDshConfigSignedLease(v: unknown): PlatformSigned<"bot-dsh-config-lease"> | null;
export declare function parseBotDshConfigLeasePair(raw: unknown): BotDshConfigLeasePair | null;
export declare function checkConfigLeaseMatchesOrdinary(ordinary: PlatformSigned<"bot-dsh-lease">, config: PlatformSigned<"bot-dsh-config-lease">, ordinaryDigestHex?: string): boolean;
export declare function botDshConfigScopeDigest(input: {
    readonly leaseId: string;
    readonly pairedLeaseDigest: string;
    readonly accountId: string;
    readonly nodeId: string;
    readonly botId: string;
    readonly hostId: string;
    readonly route: BotDispatchRoute;
    readonly grantEpoch: number;
    readonly policyRevision: number;
    readonly authEpoch: Readonly<BotDshAuthEpoch>;
    readonly allowedMethods: readonly BotDshConfigMethod[];
    readonly enforcementMode: "mandatory" | "optional";
}, sha256Hex: (value: string) => string): string;
export declare function botDshConfigConnectionScopeDigest(authEpoch: unknown, offerScopeDigest: string, sha256Hex: (value: string) => string): string;
export declare function parseDshConfigCatalogArgs(raw: unknown): DshConfigCatalogArgs | null;
export declare function parseDshConfigOpenArgs(raw: unknown): DshConfigOpenArgs | null;
export declare function parseDshConfigOpenReply(raw: unknown): DshConfigOpenReply | null;
export declare function parseDshConfigSendArgs(raw: unknown): DshConfigSendArgs | null;
export declare function parseDshConfigSendReply(raw: unknown): DshConfigSendReply | null;
export declare function parseDshConfigInspectArgs(raw: unknown): DshConfigInspectArgs | null;
export declare function parseDshConfigInspectReply(raw: unknown): DshConfigInspectReply | null;
export declare function parseDshDispatchWatchArgs(raw: unknown): DshDispatchWatchArgs | null;
export declare function parseDshDispatchWatchReply(raw: unknown): DshDispatchWatchReply | null;
export declare function parseDshDispatchUnwatchArgs(raw: unknown): DshDispatchUnwatchArgs | null;
export declare function parseDshDispatchUnwatchReply(raw: unknown): DshDispatchUnwatchReply | null;
export declare function parseDshDispatchChangedEvent(raw: unknown): DshDispatchChangedEvent | null;
/** Canonical digest binding every security-relevant property of a preview / confirmed dispatch. */
export declare function computeDispatchBindingDigest(input: {
    readonly previewId: string;
    readonly originRef: string;
    readonly confirmId: string;
    readonly accountId: string;
    readonly nodeId: string;
    readonly botId: string;
    readonly threadId: string;
    readonly target: DispatchTarget;
    readonly instructionDigest: string;
    readonly catalogRevision: string;
    readonly configRevision: string;
    readonly choice: DispatchModelChoice;
    readonly scope: "session";
    readonly executeBy?: number;
    readonly humanSourceDigest?: string;
    readonly policyRevision?: number;
    readonly grantEpoch?: number;
    readonly switchRevision?: number;
}, sha256Hex: (value: string) => string): string;
export type { BotDshConfigLease, BotDshAuthEpoch };
export { isBotNodeId };
