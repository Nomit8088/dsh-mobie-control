/**
 * CET-055 Runtime orchestration service for model & reasoning-effort selection
 * prior to Bot → DSH dispatch (both ordinary and personal queue routes).
 *
 * Strictly separates:
 *   select target -> read-only catalog preview -> revise -> atomic confirm -> phased execution -> read-only inspect/calls/resolve.
 */
import { randomBytes } from "node:crypto";
import { type BotDispatchConfigMethod, type BotDispatchLookupArgs, type BotDispatchLookupResult, type BotDispatchReceiptMeta, type BotDispatchReceiptMilestone, type BotPrivateSource, type BotPrivateTopic, type DispatchModelChoice, type DispatchTarget, type DispatchWireTask } from "@dsh-mobile/protocol";
import { type BotAuthenticatedSession } from "./admission.ts";
import type { CoordBinding } from "./coord-ledger.ts";
import type { BotDshDispatch } from "./dsh-dispatch.ts";
import { type DispatchOwner, type StoredIntent, type StoredPreview } from "./dispatch-config-ledger.ts";
import { type OriginalWorkOptions } from "./work-original-dispatch.ts";
import type { BotLedger } from "./ledger.ts";
export declare const DISPATCH_CONTEXT_RULES = "For the current verified turn (result=succeeded and verification=matched, or verified failed/cancelled/interrupted), answer directly from the ledger without calling `bot_dsh_read`. Read only for running or unverified turns or explicit requests for live session details or logs. Accepted means receipt only. A completed turn and its evidence establish only this run. Never infer overall task completion, delivery or readability. Files are declarations only. An unknown file list, stale or offline record cannot establish current files or progress. NEVER call `bot_dsh_dispatch` again for an existing dispatch unless the user explicitly requests a new dispatch or confirms a retry.";
export declare function dispatchConfigEnabled(session: BotAuthenticatedSession): boolean;
export declare function dispatchReceiptsEnabled(session: BotAuthenticatedSession): boolean;
export interface PersistedUserMessage {
    readonly text: string;
    readonly hasAttachments: boolean;
    readonly isQuoteEnvelope: boolean;
    readonly sourceKind: "user" | "action" | "assistant" | "system";
    readonly revision: number;
}
export interface PendingCoordDispatchInfo {
    readonly confirmId: string;
    readonly auth: CoordBinding;
    readonly source: BotPrivateSource;
    readonly target: DispatchTarget;
    readonly hostName: string;
    readonly workspaceName: string;
    readonly sessionName?: string;
    readonly instruction: string;
    readonly expiresAt: number;
    readonly planGoalId?: string;
    readonly planItemId?: string;
}
export interface DispatchConfigServiceDeps {
    readonly ledger: BotLedger;
    readonly dsh: BotDshDispatch;
    readonly canStartWork?: () => boolean;
    readonly admission: {
        checkRuntimeAccess(session: BotAuthenticatedSession): {
            allowed: true;
            policy: {
                policyRevision: number;
                expiresAt: number;
            };
        } | {
            allowed: false;
            code: string;
        };
        getBotConfig?(botId: string): {
            ownerAccountId: string;
        } | undefined;
    };
    readonly now?: () => number;
    /** Re-read authentic persisted user message text from Mastra store (never trust model text). */
    readonly readUserMessage?: (scope: {
        botId: string;
        accountId: string;
        threadId: string;
    }, turnId: string, userMessageId: string) => PersistedUserMessage | null;
    /** Read an existing pending coord dispatch for `origin(kind:"pending")` without altering it. */
    readonly readPendingDispatch?: (session: BotAuthenticatedSession, threadId: string, confirmId: string) => PendingCoordDispatchInfo | null;
    /** Claim/invalidate a legacy coord pending dispatch inside the confirm/dismiss flow. */
    readonly settlePendingDispatch?: (confirmId: string, outcome: "claimed" | "denied" | "settled" | "unknown", now: number) => void;
    /** Optional check for whether account has CET-055 enforced even on sockets without the cap. */
    readonly accountDispatchConfigEnabled?: (accountId: string) => boolean;
    /** Push `bot/private/changed(kind:"task")` after committed intent updates. */
    readonly onTaskChanged?: (intent: StoredIntent) => void;
    /** Push `bot/private/changed(kind:"preview")` when a natural-language dispatch opens the sheet. */
    readonly onDispatchPreview?: (notice: {
        ownerKey: string;
        threadId: string;
        originRef: string;
        originRevision: number;
        previewId: string;
    }) => void;
    /** Persist a controlled zero-LLM follow-up receipt message once per `(attemptId, milestone)`. */
    readonly onReceiptMilestone?: (info: {
        readonly owner: DispatchOwner;
        readonly session: BotAuthenticatedSession;
        readonly intent: StoredIntent;
        readonly milestone: BotDispatchReceiptMilestone;
        readonly messageId: string;
        readonly text: string;
        readonly meta: BotDispatchReceiptMeta;
        readonly at: number;
    }) => Promise<boolean> | boolean | Promise<void> | void;
    /** Emit a deduplicated, zero-content push notification once per `(attemptId, milestone)`. */
    readonly onDispatchNotification?: (info: {
        readonly session: BotAuthenticatedSession;
        readonly intent: StoredIntent;
        readonly milestone: BotDispatchReceiptMilestone;
        readonly at: number;
    }) => Promise<void> | void;
}
type StoredTargetChoice = {
    target: DispatchTarget;
    hostName: string;
    workspaceName: string;
    sessionName?: string;
};
type VerifiedDispatchItem = StoredTargetChoice & {
    instruction: string;
    title?: string;
    recommendedPick?: {
        provider?: string;
        model: string;
        reasoningEffort?: string;
    };
};
export type VerifiedDispatchChoice = VerifiedDispatchItem & {
    additionalItems?: readonly (VerifiedDispatchItem & {
        dependsOn: readonly number[];
    })[];
};
export declare class DispatchConfigService {
    #private;
    private readonly deps;
    constructor(deps: DispatchConfigServiceDeps);
    get hasActiveWork(): boolean;
    close(): Promise<void>;
    private createPersonalConsumer;
    private assertAccess;
    /** Lookup helper for `bot/private/lookup` dispatch namespaces. */
    lookup(session: BotAuthenticatedSession, args: BotDispatchLookupArgs): BotDispatchLookupResult;
    private hasGrant;
    private validPending;
    private currentPending;
    private canReadPreview;
    private requirePreview;
    private visibleCard;
    private canReadIntent;
    workSource(session: BotAuthenticatedSession): import("./work-read.ts").WorkSource & {
        check(): void;
        running(label: string): StoredIntent | undefined;
        original(dispatchId?: string, label?: string, continuation?: {
            claimId?: string;
        }): import("./work-dispatch.ts").DispatchWorkEntry | undefined;
    };
    originalDispatch(session: BotAuthenticatedSession, dispatchId?: string): StoredIntent | undefined;
    originalPreviews(session: BotAuthenticatedSession): StoredPreview[];
    originalWork(session: BotAuthenticatedSession, options: OriginalWorkOptions): import("./engine/work-handoff.ts").WorkHandoff;
    historyReceipt(session: BotAuthenticatedSession, threadId: string, receipt: BotDispatchReceiptMeta): BotDispatchReceiptMeta | undefined;
    private wireTask;
    /** Tasks projection embedded in `bot/private/records` when `dispatchConfig` is negotiated. */
    tasksForRecords(session: BotAuthenticatedSession, topic: BotPrivateTopic, limit?: number): DispatchWireTask[];
    /** A whole-work preference also covers visible previews still waiting for a dependency. */
    tasksForFollow(session: BotAuthenticatedSession, threadId: string): {
        turn: string;
        previews: Set<string>;
        attempts: {
            hostId: string;
            attemptId: string;
        }[];
    } | undefined;
    rpc(session: BotAuthenticatedSession, method: BotDispatchConfigMethod, raw: unknown, signal: AbortSignal): Promise<unknown>;
    private readPlan;
    private controlPlan;
    private trackPlan;
    private advancePlan;
    /** A restart loses watch sockets. Rebind only to the same authenticated device, never replay a claimed write. */
    tick(peers: Iterable<{
        closed: boolean;
        session?: BotAuthenticatedSession | null;
    }>): void;
    /** Public helper used by `reply-action-service.ts` to issue a real `kind: "dispatch"` origin. */
    createDispatchOriginFromMessage(session: BotAuthenticatedSession, topic: BotPrivateTopic, operationId: string, turnId: string, userMessageId: string): {
        originRef: string;
        originRevision: number;
        expiresAt: number;
        previewId?: string;
    };
    /** Read-only summary of any active unconfirmed preview in this topic for multi-turn continuity. */
    pendingContextSummary(session: BotAuthenticatedSession, topic: BotPrivateTopic): string | undefined;
    /**
     * Read-only summary of recent confirmed DSH dispatches in this topic so the Bot knows
     * when a user confirmed dispatch, its target session, turn outcome and file declarations.
     */
    dispatchContextSummary(session: BotAuthenticatedSession, topic: BotPrivateTopic): string | undefined;
    /** Return the newest active non-expired pending preview for reconnect recovery, if any. */
    latestPendingPreview(session: BotAuthenticatedSession, topic: BotPrivateTopic): {
        originRef: string;
        originRevision: number;
        previewId: string;
    } | null;
    verifyDelivery(session: BotAuthenticatedSession, topic: BotPrivateTopic, dispatchId: string, attemptId: string, signal: AbortSignal): Promise<string | undefined>;
    /** Open the adjustable confirmation sheet for a target the turn already verified. Does not create a session. */
    presentVerified(session: BotAuthenticatedSession, topic: BotPrivateTopic, turnId: string, userMessageId: string, choice: VerifiedDispatchChoice, signal: AbortSignal): Promise<{
        status: "opened";
        originRef: string;
        originRevision: number;
        previewId: string;
        confirmId: string;
        ready: boolean;
        choice?: DispatchModelChoice;
        reasonCode?: string;
    } | {
        status: "existing_task";
        dispatchId: string;
        attemptId: string;
        delivery: string;
        result: string;
        hostName: string;
        workspaceName: string;
    }>;
    /** Check whether a persisted user message is eligible for a `kind: "dispatch"` reply action. */
    canDispatchMessage(session: BotAuthenticatedSession, topic: BotPrivateTopic, turnId: string, userMessageId: string): boolean;
    private handleOrigin;
    private handleOptions;
    private resolveTargetRef;
    private handlePrepare;
    private materializePreview;
    private buildPreview;
    private handlePreview;
    private handleModels;
    private handleRevise;
    private handleConfirm;
    private executeConfirmedOrdinary;
    private executeConfirmedPersonal;
    private handleDismiss;
    private readProgress;
    private handleInspect;
    private handleCalls;
    private handlePersonalInspect;
    private handleResolve;
}
export { randomBytes };
