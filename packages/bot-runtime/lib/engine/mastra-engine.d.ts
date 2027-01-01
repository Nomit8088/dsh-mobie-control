import { Mastra } from "@mastra/core";
import { Memory } from "@mastra/memory";
import { type BotActiveTurnSnapshot, type BotHistoryArgs, type BotHistoryPage, type BotPrivateCardArgs, type BotPrivateReviseArgs, type BotPrivateTrustArgs, type BotPrivateSource, type BotPrivateDecideArgs, type BotSchedule, type BotThreadSummary } from "@dsh-mobile/protocol";
import { type BotAdmissionController } from "../admission.ts";
import type { BotBrowserManager } from "../capabilities/browser.ts";
import { type BotBrowserToolsProvider, type BotToolMap } from "../capabilities/registry.ts";
import type { BotSandboxFs } from "../capabilities/sandbox-fs.ts";
import type { ConnectorAccessService } from "../connector-access.ts";
import type { BotAppConnections } from "../app-connections.ts";
import { type ReplyIssue } from "../reply-action-read.ts";
import type { PrivateGitlab } from "../private-gitlab.ts";
import type { LocalReviewAccess } from "../review-access.ts";
import type { BotDshDispatch, DshPreflightEvent } from "../dsh-dispatch.ts";
import type { BotPlatformSync } from "../platform-sync.ts";
import type { BotGoogleConnections } from "../google-connections.ts";
import type { BotMailConnections } from "../mail-connections.ts";
import { type BotSearchCapabilityOptions } from "../capabilities/search.ts";
import type { ComputerBridgeServer, ComputerObservePayload } from "../computer-bridge.ts";
import { type BotRuntimeConfig, type EffectiveBotDefinition } from "../config.ts";
import { type BotLedger, type PersonalBotDefinition, type SchedulePrepareDecisionEvent } from "../ledger.ts";
import { BotModelCatalogManager } from "../model-catalog.ts";
import type { BotSkillManager } from "../skills.ts";
import { type SpaceActor } from "../space-scope.ts";
import type { BotActorScope } from "../types.ts";
import { type ThreadCompactorOptions } from "./thread-compactor.ts";
import type { BotEngine, BotEngineSpaceOptions, BotRespondConfirmationInput, BotScheduleInput, BotSchedulePatch, BotSendTurnInput, BotStreamEvent, PrivateContext } from "./types.ts";
import { type BotTurnUsageObservation } from "./turn-usage.ts";
export { normalizeDetailedUsage, normalizeUsage, type BotTurnUsageDetails, type BotTurnUsageObservation } from "./turn-usage.ts";
export type BotModelResolver = (modelId: string, context: {
    readonly botId: string;
    readonly accountId?: string;
}) => unknown;
export interface MastraEngineOptions {
    readonly canStartWork?: () => boolean;
    readonly config: BotRuntimeConfig;
    readonly p2?: BotRuntimeConfig["p2"];
    readonly ledger: BotLedger;
    readonly sandbox: BotSandboxFs;
    readonly admission?: BotAdmissionController;
    readonly modelCatalog?: BotModelCatalogManager;
    readonly mastraDbPath?: string;
    readonly modelResolver?: BotModelResolver;
    readonly searchByBot?: Readonly<Record<string, BotSearchCapabilityOptions>>;
    readonly defaultSearch?: BotSearchCapabilityOptions;
    readonly browserManager?: BotBrowserManager;
    readonly browserToolsProvider?: BotBrowserToolsProvider;
    readonly computerBridge?: ComputerBridgeServer;
    readonly localReview?: LocalReviewAccess;
    readonly skillManager?: BotSkillManager;
    readonly appConnections?: BotAppConnections;
    readonly connectorAccess?: ConnectorAccessService;
    readonly privateGitlab?: PrivateGitlab;
    readonly dshDispatch?: BotDshDispatch;
    readonly executionTargets?: boolean;
    readonly listEnvironments?: BotPlatformSync["listEnvironments"];
    readonly scheduledGoogle?: BotGoogleConnections;
    readonly scheduledMail?: BotMailConnections;
    readonly configuredSkillConnectors?: ReadonlySet<string>;
    readonly summarizeThreadWithModel?: ThreadCompactorOptions["summarizeWithModel"];
    readonly extraToolsProvider?: (scope: BotActorScope) => BotToolMap;
    /**
     * P7 space routing for personal turns and schedule runs. Omit to keep the legacy L1/L2 memory and
     * unfiltered history behaviour. Group turns never use it.
     */
    readonly spaces?: BotEngineSpaceOptions;
    readonly schedulerTickIntervalMs?: number;
    readonly confirmationTtlMs?: number;
    readonly maxSteps?: number;
    readonly now?: () => number;
    readonly onSchedulePrepareDecision?: (event: SchedulePrepareDecisionEvent) => void;
    readonly onScheduleFinish?: (event: {
        scheduleId: string;
        outcome: string;
        runId?: string;
        botId?: string;
        accountId?: string;
        threadId?: string;
        at?: number;
    }) => void;
    readonly onScheduleError?: (event: {
        scheduleId: string;
        phase: string;
        message: string;
    }) => void;
    /** Internal usage observation callback including provider cache token breakdowns (never alters `/bot/v1` wire `BotTurnUsage`). */
    readonly onTurnUsage?: (event: BotTurnUsageObservation) => void;
    readonly onTurnDiagnostics?: (event: BotTurnDiagnostics) => void;
}
export interface BotTurnDiagnostics {
    readonly routing: Readonly<{
        routingMode: "static" | "dynamic" | "read-only";
        readToolTrial: "off" | "scene" | "model" | "adapter" | "no-read-grant" | "unimplemented" | "active";
        discoveries?: number;
        businessCalls?: number;
        inspections?: number;
        serviceSources?: number;
        serviceHistory?: number;
        serviceEmpty?: number;
        serviceReads?: number;
        serviceMerged?: number;
        serviceReused?: number;
        serviceFailures?: number;
        serviceTimeouts?: number;
        serviceOpened?: number;
        serviceClosed?: number;
        pairedCalls?: number;
        terminatedCalls?: number;
        coldSmalltalkZeroTools: boolean;
        stickyDomains: readonly string[];
        authorizedToolCount: number;
        mountedToolCount: number;
        dispatchContextTerminal: boolean;
        extraDshReadsOnTerminal: number;
    }>;
    readonly preflight: readonly DshPreflightEvent[];
    readonly budget?: Readonly<{
        windowSource: "modelWindows" | "suffix" | "hotWindowTokens";
        windowTokens: number;
        fixedTokens: number;
        pinnedTokens: number;
        recalledCount: number;
        keptHistoryCount: number;
        prunedHistoryCount: number;
        outputReserve: number;
        toolResultReserve: number;
        overflowReason: "none" | "model_window" | "daily_quota";
    }>;
}
declare function modelWindow(modelId: string, modelWindows: Readonly<Record<string, number>> | undefined, fallbackTokens: number): {
    readonly windowSource: "modelWindows";
    readonly windowTokens: number;
} | {
    readonly windowSource: "suffix";
    readonly windowTokens: number;
} | {
    readonly windowSource: "hotWindowTokens";
    readonly windowTokens: number;
};
export declare function resolveModelContextWindow(...args: Parameters<typeof modelWindow>): number;
/**
 * Mastra 1.86.0 implementation of `BotEngine` (Apache-2.0 non-EE subpaths only).
 *
 * Key invariants enforced:
 * - Physical DB split: Mastra `mastra.sqlite` vs authoritative `ledger.sqlite`.
 * - Every Bot maps to `agentId = "bot:${botId}"`; every `(botId, accountId)` gets
 *   deterministic `resourceId = "${botId}:${accountId}"` and `threadId = "main:${botId}:${accountId}"`.
 * - Every user turn is wrapped via `asUserTurn(...)`.
 * - Every threaded schedule ensures the target main thread exists first (preventing
 *   Mastra `AgentScheduleWorker` `selfClean` deleting the schedule on `thread-missing`).
 * - Threadless schedules are strictly prohibited.
 * - `schedules.prepare` always re-checks `ledger.sqlite` + fresh admission policy,
 *   pins `{ threadId, resourceId }`, and returns `null` + async pause compensation on denial.
 */
export declare class MastraEngine implements BotEngine {
    #private;
    get started(): boolean;
    checkUpgradeSchema(): void;
    get hasActiveTurn(): boolean;
    get hasActiveSchedule(): boolean;
    constructor(options: MastraEngineOptions);
    get mastra(): Mastra;
    get memory(): Memory;
    get browserManager(): BotBrowserManager | null;
    listActiveBrowserUsers(): ReadonlyArray<{
        readonly botId: string;
        readonly accountId: string;
    }>;
    getActiveTurnSnapshot(botId: string, accountId: string): BotActiveTurnSnapshot | null;
    private createAgent;
    loadPersonalBot(definition: PersonalBotDefinition): EffectiveBotDefinition;
    private getBotConfigOrThrow;
    private getAgentOrThrow;
    private resolveModelConfig;
    /**
     * Idempotently ensures the deterministic user main thread exists in Mastra Memory and ledger.
     * Required before creating any threaded schedule to prevent Mastra 1.86.0
     * `AgentScheduleWorker` `selfClean` from deleting the schedule on `thread-missing`.
     */
    ensureMainThread(botId: string, accountId: string): Promise<{
        threadId: string;
        resourceId: string;
    }>;
    ensureThread(botId: string, accountId: string, threadId: string, title?: string): Promise<{
        threadId: string;
        resourceId: string;
    }>;
    private scheduleBackgroundTask;
    /** Mastra 1.86 parks both workflow layers under one run ID and mirrors the approval on the assistant message. */
    private retireDispatchRun;
    private loadChronologicalThreadMessages;
    start(deferWorkers?: boolean): Promise<void>;
    startWorkers(): Promise<void>;
    stop(strict?: boolean): Promise<void>;
    /**
     * P7: re-checks every in-flight space-guarded turn (route grant, or "topic still unbound" for an
     * unrouted turn) and aborts those that fail as revoked. Call after a signed policy is applied, a
     * login is revoked or a space changes.
     */
    enforceSpaceGrants(): void;
    /**
     * Deletes every Mastra message of `threadId` that was not there before the turn. Waits briefly for
     * the aborted stream to settle first, so a late save by Mastra memory is caught; then sweeps again.
     */
    private discardTurnMessages;
    /** Skill scope of a space-routed turn; private Skills are looked up for the disabled list only. */
    private spaceSkills;
    private makeScheduleOps;
    /**
     * Builds the request context Mastra applies to a schedule wake.
     * The worker only forwards `ifIdle.streamOptions.requestContext`, so tools,
     * the selected model, and the actor scope have to travel in that plain object.
     * Approval-gated tools are omitted: nobody is present to answer a confirmation card.
     */
    private bindScheduleRun;
    /** Node-built live actor of an unattended run: the private owner session of this schedule, no knowledge or connectors. */
    private scheduleSpaceActor;
    private scheduleActorScope;
    private releaseScheduleRun;
    invalidateScheduledConnectorRuns(accountIds: ReadonlySet<string>): void;
    private releaseAllScheduleRuns;
    private pushComputerFrame;
    private waitForComputerTakeoverRelease;
    onComputerTakeover(accountId?: string): void;
    onComputerRelease(observe?: ComputerObservePayload | null, accountId?: string): void;
    onComputerEstop(accountId?: string, reason?: string): void;
    onComputerBotDisabled(botId: string, accountId: string): void;
    onComputerSettingsChanged(botId: string, accountId: string): void;
    browserTrust(scope: BotActorScope, args: BotPrivateTrustArgs): import("@dsh-mobile/protocol").BotPrivateTrustResult;
    private assembleTurnTools;
    /**
     * The stored reasoning effort applies only to a turn on the stored model selection. It is re-checked against
     * the current model catalog, so a changed config or allowlist falls back to the model default (`null`).
     */
    private resolveTurnReasoningEffort;
    private resolveTurnModel;
    sendTurnStream(input: BotSendTurnInput): AsyncIterable<BotStreamEvent>;
    private waitForConfirmation;
    cancelTurn(scope: BotActorScope, turnId: string, reason?: string): Promise<void>;
    respondConfirmation(input: BotRespondConfirmationInput): Promise<void>;
    privateDetails(ctx: PrivateContext, args: BotPrivateCardArgs): Promise<import("@dsh-mobile/protocol").BotPrivateCardResult>;
    revisePrivate(ctx: PrivateContext, args: BotPrivateReviseArgs): Promise<import("@dsh-mobile/protocol").BotPrivateCardResult>;
    private rewritePreview;
    prepareSave(ctx: PrivateContext, source: BotPrivateSource, target: ReplyIssue): Promise<{
        register: () => import("@dsh-mobile/protocol").BotPrivateCard;
        targetRevision: string;
    }>;
    decidePrivate(ctx: PrivateContext, args: BotPrivateDecideArgs): Promise<import("@dsh-mobile/protocol").BotPrivateDecideResult>;
    private consumeLive;
    private wakeLive;
    listHistory(scope: BotActorScope, cursor?: string, limit?: number, order?: BotHistoryArgs["order"], options?: {
        readonly spaceActor?: SpaceActor;
    }): Promise<BotHistoryPage>;
    /**
     * P7: whether the topic's Mastra thread already stores messages. Pass it as the space router's
     * `topicHasMessages` so a topic with unindexed rows (e.g. from a scheduled run) cannot be bound.
     */
    hasThreadMessages(botId: string, accountId: string, threadId: string): boolean;
    /**
     * P7: a topic bound to a space is readable only through a live route to that space. A node that
     * does not route spaces refuses bound topics instead of exposing them as ordinary history.
     */
    private assertTopicReadable;
    readTaskText(scope: Pick<BotActorScope, "botId" | "accountId" | "threadId">, messageId: string): string | null;
    /**
     * Authoritatively verify a persisted user message bound to `turnId` for CET-055 dispatch
     * origin creation and personal queue dequeue re-verification.
     * Rejects turn/message mismatches, erased threads, non-user roles, reply-action synthetic turns,
     * attachments, and quote envelopes while preserving verbatim leading/trailing whitespace and newlines.
     */
    readDispatchOriginMessage(scope: Pick<BotActorScope, "botId" | "accountId" | "threadId">, turnId: string, userMessageId: string): {
        readonly text: string;
        readonly hasAttachments: boolean;
        readonly isQuoteEnvelope: boolean;
        readonly sourceKind: "user" | "action" | "assistant" | "system";
        readonly revision: number;
    } | null;
    readReplyText(scope: Pick<BotActorScope, "botId" | "accountId" | "threadId">, messageId: string): string | null;
    private originalText;
    /**
     * Append a controlled, zero-LLM follow-up receipt message for an authoritative DSH dispatch milestone.
     * Strictly idempotent per `(messageId)` and never alters thread auto-titles or invokes model quota.
     */
    appendDispatchReceiptMessage(scope: Pick<BotActorScope, "botId" | "accountId" | "threadId">, input: {
        readonly messageId: string;
        readonly text: string;
        readonly createdAt: number;
        readonly spaceId?: string;
        readonly contextId?: string;
    }): Promise<boolean>;
    private annotateHistory;
    private listRecentHistory;
    listThreads(scope: BotActorScope, options?: {
        readonly includeArchived?: boolean;
        readonly limit?: number;
    }): Promise<readonly BotThreadSummary[]>;
    createThread(scope: BotActorScope, title?: string): Promise<BotThreadSummary>;
    updateThread(scope: BotActorScope, threadId: string, patch: {
        readonly title?: string;
        readonly pinned?: boolean;
        readonly archived?: boolean;
    }): Promise<BotThreadSummary>;
    private eraseEvidence;
    private finishErase;
    private eraseThreadMessages;
    clearThread(scope: BotActorScope, threadId: string): Promise<{
        readonly thread: BotThreadSummary;
        readonly clearedMessages: number;
    }>;
    deleteThread(scope: BotActorScope, threadId: string): Promise<void>;
    listSchedules(scope: BotActorScope, threadId?: string): Promise<readonly BotSchedule[]>;
    createSchedule(scope: BotActorScope, spec: BotScheduleInput): Promise<BotSchedule>;
    updateSchedule(scope: BotActorScope, scheduleId: string, patch: BotSchedulePatch): Promise<BotSchedule>;
    pauseSchedule(scope: BotActorScope, scheduleId: string): Promise<void>;
    deleteSchedule(scope: BotActorScope, scheduleId: string): Promise<void>;
    suspendSchedulesForAccount(accountId: string): Promise<void>;
    suspendAllForAccount(accountId: string): Promise<void>;
    suspendAllForUser(botId: string, accountId: string): Promise<void>;
    deletePersonalBot(definition: PersonalBotDefinition): Promise<void>;
    purgeUserData(botId: string, accountId: string, strict?: boolean): Promise<void>;
}
