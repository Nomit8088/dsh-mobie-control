import { BotSpaceMemory } from "./space-memory.ts";
import { BotSpaceMigration, type BotSpaceMigrationDeps } from "./space-migration.ts";
import { BotSpaceStore } from "./space-scope.ts";
import { BotSpaceLabels } from "./space-service.ts";
import { BotSpaceTransferStore } from "./space-transfer.ts";
import { TaskService, type TaskScope } from "./task-service.ts";
import { PersonalQueue } from "./personal-queue.ts";
import { DispatchConfigLedger } from "./dispatch-config-ledger.ts";
import { CoordLedger } from "./coord-ledger.ts";
import { PrivateLedger } from "./private-ledger.ts";
import { ReplyActionLedger } from "./reply-action-ledger.ts";
import { PersonalOpen } from "./personal-open.ts";
import { TaskFileStore, type TaskFileStoreOptions } from "./task-files.ts";
import { TaskCommands } from "./task-command.ts";
import { type BotAccountUsageItem, type BotComputerSettingsSetArgs, type BotComputerSettings, type BotHistoryItem, type BotGrantStatus, type BotLoginRevocation, type BotPendingConfirmation, type BotPersonaPreset, type BotPersonalCommand, type BotPersonalNodeAck, type BotPersonalSettings, type BotPersonalSettingsSetArgs, type BotReasoningEffort, type BotSigned, type BotTurnTerminalStatus, type BotTurnUsage, type DshTimelineBinding, type TrustKeyset, type TrustState } from "@dsh-mobile/protocol";
import { BotGoogleStore } from "./google-store.ts";
import { ConnectorAccessStore } from "./connector-access-store.ts";
import { BotCliStore } from "./cli-store.ts";
import { BotMcpStore } from "./mcp-store.ts";
import { BotMailStore } from "./mail-store.ts";
import { BotAppConnectionStore } from "./app-connection-store.ts";
import { BotGroupStore } from "./group-store.ts";
import { BotMemoryStore } from "./memory-store.ts";
import { BotSkillStore } from "./skill-store.ts";
import { BotThreadStore } from "./thread-store.ts";
import { TimelineObserver, type TimelineSummaryReader } from "./timeline-observer.ts";
export interface BotDshDispatchAttemptRecord {
    readonly taskId: string;
    readonly attemptId: string;
    readonly requestId: string;
    readonly accountId: string;
    readonly nodeId: string;
    readonly botId: string;
    readonly spaceId: string;
    readonly threadId: string;
    readonly hostId: string;
    readonly workspaceId: string;
    readonly sessionId: string;
    readonly grantEpoch: number;
    readonly switchRevision: number;
    readonly bindingRevision: number;
    readonly createdAt: number;
}
export declare const TURN_NOT_DISPATCHED_ERROR_CODE = "turn/not-dispatched";
export type BotTurnIntentStatus = "intent" | "dispatched" | BotTurnTerminalStatus;
export type BotScheduleLedgerStatus = "pending" | "active" | "paused" | "revoked" | "deleted" | "completed";
export type BotConfirmationLedgerStatus = "pending" | "approved" | "declined" | "expired" | "cancelled" | "revoked";
export interface BotTurnIntentRecord {
    readonly botId: string;
    readonly accountId: string;
    readonly requestId: string;
    readonly turnId: string;
    readonly threadId: string;
    readonly argsDigest: string;
    readonly status: BotTurnIntentStatus;
    readonly model: string | null;
    readonly usage: BotTurnUsage | null;
    readonly errorCode: string | null;
    readonly errorMessage: string | null;
    readonly createdAt: number;
    readonly updatedAt: number;
}
export type BeginTurnIntentResult = {
    readonly kind: "created";
    readonly record: BotTurnIntentRecord;
    readonly tokenReservation?: number;
    readonly remainingDailyTokens?: number;
} | {
    readonly kind: "in_flight";
    readonly record: BotTurnIntentRecord;
} | {
    readonly kind: "settled";
    readonly record: BotTurnIntentRecord;
} | {
    readonly kind: "unknown";
    readonly record: BotTurnIntentRecord;
} | {
    readonly kind: "conflict";
    readonly record: BotTurnIntentRecord;
} | {
    readonly kind: "busy";
    readonly activeTurnId: string;
};
export interface BotScheduleOwnerRow {
    readonly scheduleId: string;
    readonly botId: string;
    readonly accountId: string;
    readonly agentId: string;
    readonly threadId: string;
    readonly resourceId: string;
    readonly name: string | null;
    readonly cron: string | null;
    readonly runAt: number | null;
    readonly status: BotScheduleLedgerStatus;
    readonly createdAt: number;
    readonly updatedAt: number;
}
export type ScheduleTriggerGateResult = {
    readonly allowed: true;
    readonly owner: BotScheduleOwnerRow;
} | {
    readonly allowed: false;
    readonly reason: string;
    readonly owner?: BotScheduleOwnerRow;
};
export interface AccountDailyUsageRow {
    readonly dayKey: string;
    readonly accountId: string;
    readonly turnsCount: number;
    readonly tokensUsed: number;
    readonly searchCalls: number;
    readonly browserPages: number;
    readonly updatedAt: number;
}
export interface BotDailyUsageRow extends AccountDailyUsageRow {
    readonly botId: string;
}
export interface PersonalBotDefinition {
    readonly botId: string;
    readonly platformId: string;
    readonly nodeId: string;
    readonly ownerAccountId: string;
    readonly operationId: string;
    readonly revision: number;
    readonly displayName: string;
    readonly avatar: string | null;
    readonly deleted: boolean;
    readonly ready: boolean;
}
export interface PersonalBotSettingsProfile {
    readonly revision: number;
    readonly instructions: string;
    readonly personaPreset: BotPersonaPreset;
    readonly memoryEnabled: boolean;
    readonly inheritAccountMemory: boolean;
    readonly disabledSkillIds: readonly string[];
}
export interface PersonalDailyUsage {
    readonly turnsCount: number;
    readonly tokensUsed: number;
    readonly searchCalls: number;
    readonly browserPages: number;
}
export interface BotBrowserEgressAuditEntry {
    readonly id?: number;
    readonly at: number;
    readonly nodeId: string;
    readonly botId: string | null;
    readonly accountId: string | null;
    readonly targetHost: string;
    readonly targetPort: number;
    readonly outcome: "allowed" | "blocked";
    readonly reason: string;
}
export interface BotConfirmationRow extends BotPendingConfirmation {
    readonly nodeId: string;
    readonly botId: string;
    readonly accountId: string;
    readonly status: BotConfirmationLedgerStatus;
    readonly settledAt: number | null;
}
export interface BotAuditEntry {
    readonly id?: number;
    readonly at: number;
    readonly event: string;
    readonly nodeId: string;
    readonly botId: string | null;
    readonly accountId: string | null;
    readonly subject: string | null;
    readonly outcome: string;
}
export declare const DEFAULT_MAX_ACTIVE_SCHEDULES: number;
export declare const DEFAULT_MIN_SCHEDULE_INTERVAL_SEC: number;
/**
 * Computes the minimum recurrence interval in seconds for a 5-field (standard cron)
 * or 6-field (croner with seconds) cron expression. Returns `null` if invalid.
 */
export declare function computeCronMinIntervalSec(cron: string): number | null;
export declare function utcDayKey(timestampMs?: number): string;
/**
 * Authoritative security & control ledger (`ledger.sqlite`) backed by Node
 * built-in `node:sqlite`. Physically separated from Mastra's `mastra.sqlite`
 * per ADR-3.
 */
export declare class BotLedger {
    #private;
    readonly personal: PersonalQueue;
    readonly dispatchConfig: DispatchConfigLedger;
    readonly coord: CoordLedger;
    readonly personalOpen: PersonalOpen;
    readonly google: BotGoogleStore;
    readonly connectorAccess: ConnectorAccessStore;
    readonly cli: BotCliStore;
    readonly mcp: BotMcpStore;
    readonly mail: BotMailStore;
    readonly appConnections: BotAppConnectionStore;
    readonly groups: BotGroupStore;
    readonly memories: BotMemoryStore;
    readonly threads: BotThreadStore;
    get tasks(): TaskService;
    get commands(): TaskCommands;
    checkUpgradeSchema(): void;
    /** Read persisted work after a restart, without initializing optional task tables. */
    upgradeActivity(): {
        task: boolean;
        plan: boolean;
        uncertain: boolean;
    };
    /** P4-D snapshot store, present only after {@link enableTaskFiles}. */
    get taskFiles(): TaskFileStore | undefined;
    /** Create the P4-D snapshot store on this ledger database (idempotent). Purges follow Bot/account deletion. */
    enableTaskFiles(options: Omit<TaskFileStoreOptions, "db" | "tasks">): TaskFileStore;
    private taskSourceKey;
    rememberTaskInput(scope: TaskScope, messageId: string, text: string): void;
    taskInput(scope: TaskScope, messageId: string, text: string | null): {
        messageId: string;
        threadId: string;
        spaceId: string;
        source: "human";
        sourceRevision: number;
        text: string;
    } | null;
    registerTimelineProjection(input: {
        taskId: string;
        attemptId: string;
        sourceRef: string;
        binding: DshTimelineBinding;
    }): void;
    isTimelineProjectionRegistered(input: {
        taskId: string;
        attemptId: string;
        sourceRef: string;
        binding: DshTimelineBinding;
    }): boolean;
    recordDshDispatchAttemptInTx(input: Omit<BotDshDispatchAttemptRecord, "taskId" | "attemptId" | "bindingRevision" | "createdAt"> & {
        attemptId?: string;
        taskId?: string;
        createdAt?: number;
    }): BotDshDispatchAttemptRecord;
    recordDshDispatchAttempt(input: Omit<BotDshDispatchAttemptRecord, "taskId" | "attemptId" | "bindingRevision" | "createdAt"> & {
        createdAt?: number;
    }): BotDshDispatchAttemptRecord;
    /** An earlier request in the same session must not inherit the latest attempt or tree. */
    getDshAttemptByRequest(scope: {
        accountId: string;
        nodeId: string;
        botId: string;
        spaceId: string;
        threadId: string;
        hostId: string;
        sessionId: string;
        workspaceId: string;
        grantEpoch: number;
        switchRevision: number;
        requestId: string;
    }): {
        taskId: string;
        attemptId: string;
        bindingRevision: number;
    } | undefined;
    getLatestDshDispatchAttempt(scope: {
        accountId: string;
        nodeId: string;
        botId: string;
        spaceId: string;
        threadId: string;
        hostId: string;
        sessionId: string;
    }): BotDshDispatchAttemptRecord | null;
    findTimelineProjectionForAttempt(input: {
        taskId: string;
        attemptId: string;
        accountId: string;
        nodeId: string;
        botId: string;
        spaceId: string;
        threadId: string;
        hostId: string;
        sessionId: string;
    }): {
        taskId: string;
        attemptId: string;
        sourceRef: string;
        binding: DshTimelineBinding;
    } | null;
    createTimelineObserver(reader: TimelineSummaryReader, now?: () => number): TimelineObserver;
    readonly skills: BotSkillStore;
    readonly privateRecords: PrivateLedger;
    readonly replyActions: ReplyActionLedger;
    /** P7 cross-space transfer previews and single-use approvals (tables created on first use). */
    get spaceTransfers(): BotSpaceTransferStore;
    /** P7 owner aliases for policy spaces; labels never widen policy (tables created on first use). */
    get spaceLabels(): BotSpaceLabels;
    /**
     * Drops a topic's P7 temporary contexts with their history and its pending transfers. With
     * `keepBinding: false` (topic deletion) the primary space binding is removed too.
     */
    forgetSpaceThread(botId: string, accountId: string, threadId: string, options: {
        readonly keepBinding: boolean;
    }): void;
    /** P7 topic space bindings and temporary contexts (tables created on first use). */
    get spaces(): BotSpaceStore;
    /** Read-only projections must not bootstrap the space schema. */
    get spaceScopeReady(): boolean;
    /** P7 space and global memories, physically separate from legacy L1/L2 (tables created on first use). */
    get spaceMemory(): BotSpaceMemory;
    /** P7 owner-initiated classification of legacy memories, on this ledger's connection. */
    createSpaceMigration(deps: Omit<BotSpaceMigrationDeps, "now"> & {
        readonly now?: () => number;
    }): BotSpaceMigration;
    /** Consistent online copy of the ledger, e.g. before a memory classification batch. */
    backupTo(path: string): void;
    setOnUsageChanged(handler: (() => void) | undefined): void;
    private notifyUsageChanged;
    constructor(dbPath: string, options?: {
        readonly now?: () => number;
    });
    private runTransaction;
    getPersonalBotDefinition(botId: string): PersonalBotDefinition | null;
    listPersonalBotDefinitions(): PersonalBotDefinition[];
    beginPersonalOperation(command: BotPersonalCommand, commandDigest: string): PersonalBotDefinition | null;
    private savePersonalOperationResult;
    finishPersonalOperation(ack: BotPersonalNodeAck): void;
    listPersonalAcknowledgements(platformId: string, nodeId: string, limit: number): BotPersonalNodeAck[];
    acknowledgePersonalOperations(acks: readonly BotPersonalNodeAck[]): void;
    getSharedSpeakerPersona(botId: string, ownerAccountId: string): PersonalBotSettingsProfile["personaPreset"];
    getPersonalSettings(botId: string, accountId: string): BotPersonalSettings;
    getPersonalSettingsProfile(botId: string, accountId: string): PersonalBotSettingsProfile;
    setPersonalSettings(botId: string, accountId: string, expectedRevision: number, instructions: string): BotPersonalSettings;
    setPersonalSettingsProfile(botId: string, accountId: string, args: BotPersonalSettingsSetArgs): PersonalBotSettingsProfile;
    getTrustedClockHighWater(): number;
    advanceTrustedClock(serverTimeMs: number, updatedAt?: number): number;
    /**
     * Unified platform trust (root-signed bundle state, DSH + Bot leaf keys). Rows written by the
     * pre-v15 single-key BotTrustState do not parse and are re-bootstrapped from the platform.
     */
    saveTrustState(state: TrustState, now?: number): void;
    getTrustState(): TrustState | null;
    /** Effective keyset (document + permanently revoked kids) for verifying Bot objects and signed time. */
    getKeyset(): TrustKeyset | null;
    getControlCursor(): number;
    setControlCursor(cursor: number, now?: number): void;
    getLastReportRevision(): number;
    setLastReportRevision(revision: number, now?: number): void;
    recordLoginRevocation(revocation: BotLoginRevocation, now?: number, controlCursor?: number): void;
    isLoginSessionRevoked(loginSessionId: string, now: number): boolean;
    pruneExpiredLoginRevocations(now: number): number;
    saveSignedPolicy(signedPolicy: BotSigned<"bot-policy">, now?: number, options?: {
        allowRevisionReset?: boolean;
        controlCursor?: number;
        onSaved?: () => void;
    }): void;
    clearSignedPolicy(now?: number): void;
    getSignedPolicy(): BotSigned<"bot-policy"> | null;
    hasConsumedChallenge(challengeId: string): boolean;
    consumeChallenge(challengeId: string, expiresAt: number, now?: number): boolean;
    pruneExpiredChallenges(now?: number): number;
    private mapTurnRow;
    beginTurnIntent(input: {
        botId: string;
        accountId: string;
        requestId: string;
        turnId: string;
        threadId: string;
        argsDigest: string;
        model?: string | null;
        accountQuotas?: {
            maxDailyTurns: number;
            maxDailyTokens: number;
        };
        quotaAccountId?: string;
        now?: number;
    }): BeginTurnIntentResult;
    markTurnDispatched(turnId: string, now?: number): void;
    settleTurn(turnId: string, status: BotTurnTerminalStatus, details?: {
        usage?: BotTurnUsage;
        estimatedTokens?: number;
        errorCode?: string;
        errorMessage?: string;
    }, now?: number): void;
    /** Only a completed, still indexed answer is usable. Erasing its topic removes the receipt. */
    projectReadReceipts(filter: string, now: number): {
        at: number;
        count: number;
    }[];
    followsProjectRead(turnId: string, filter: string): boolean;
    recordProjectRead(turnId: string, filter: string, at: number, count: number): void;
    private writeTurnSettlement;
    /**
     * Startup crash reconciliation:
     * - Any previously `dispatched` turn becomes `unknown` (NEVER silently replayed).
     * - Any never-dispatched `intent` turn becomes `incomplete` with proof it never dispatched.
     */
    reconcileCrashedTurns(now?: number): {
        unknownTurnIds: string[];
        incompleteTurnIds: string[];
    };
    recordTurnEvidence(turnId: string, messageId: string, evidence: Pick<BotHistoryItem, "sources" | "connectorHints" | "memoryEvents" | "dshDispatches" | "threadSuggestion">): void;
    readTurnEvidence(botId: string, accountId: string, threadId: string, messageIds: readonly string[]): Map<string, Pick<BotHistoryItem, "dshDispatches" | "sources" | "connectorHints" | "memoryEvents" | "threadSuggestion">>;
    recordFailedTurnMessage(input: {
        readonly turnId: string;
        readonly messageId: string;
        readonly text: string;
        readonly errorCode: string;
        readonly errorMessage: string;
        readonly createdAt: number;
    }): void;
    readFailedTurnMessages(botId: string, accountId: string, threadId: string, limit?: number): BotHistoryItem[];
    clearFailedTurnMessages(botId: string, accountId: string, threadId: string): void;
    /** Use insertion order even when adjacent turns have the same millisecond timestamp. */
    previousCompletedTurn(turnId: string): string | undefined;
    getTurnById(turnId: string): BotTurnIntentRecord | null;
    getTurnByRequestId(botId: string, accountId: string, requestId: string): BotTurnIntentRecord | null;
    getActiveTurn(botId: string, accountId: string): BotTurnIntentRecord | null;
    setUserModel(botId: string, accountId: string, model: string, allowedModels: readonly string[], now?: number, reasoningEffort?: BotReasoningEffort): string;
    /** Stored model and reasoning effort; `null` when nothing is stored or the model is no longer allowed. */
    getUserModelSelection(botId: string, accountId: string, allowedModels?: readonly string[]): {
        model: string;
        reasoningEffort: BotReasoningEffort | null;
    } | null;
    getUserModel(botId: string, accountId: string, allowedModels?: readonly string[]): string | null;
    getAccountDailyUsage(accountId: string, now?: number): AccountDailyUsageRow;
    getPersonalDailyUsage(accountId: string, now?: number): PersonalDailyUsage;
    listAccountDailyUsageForDay(dayKey?: string, now?: number): BotAccountUsageItem[];
    private reserveAccountTurn;
    /** Account-level quota check & turn reservation for unattended schedule runs. */
    reserveUnattendedTurnQuota(accountId: string, quotas: {
        maxDailyTurns: number;
        maxDailyTokens: number;
    }, now?: number): AccountDailyUsageRow;
    private emitUsageAfter;
    getDailyUsage(botId: string, accountId: string, now?: number): BotDailyUsageRow;
    checkAndReserveTurnQuota(botId: string, accountId: string, quotas: {
        maxDailyTurns: number;
        maxDailyTokens: number;
    }, now?: number): BotDailyUsageRow;
    recordAccountTokenUsage(accountId: string, totalTokens: number, now?: number): AccountDailyUsageRow;
    recordTokenUsage(botId: string, accountId: string, totalTokens: number, now?: number): BotDailyUsageRow;
    checkAndConsumeSearchQuota(botId: string, accountId: string, maxDailySearches: number, now?: number): BotDailyUsageRow;
    checkAndConsumeBrowserPageQuota(botId: string, accountId: string, maxDailyBrowserPages: number, now?: number): BotDailyUsageRow;
    setGrantStatus(botId: string, accountId: string, status: BotGrantStatus, grantEpoch?: number, now?: number): void;
    private writeGrantStatus;
    private removeUserGroupMemberships;
    getGrantStatus(botId: string, accountId: string): {
        status: BotGrantStatus;
        grantEpoch: number;
    } | null;
    private mapScheduleRow;
    validateCronCadence(cron: string, minScheduleIntervalSec?: number): number;
    /** Called inside the same transaction as the reservation. Pending creates and resumes share the account limit. */
    private checkScheduleCapacity;
    /**
     * Reserves an authoritative schedule slot in `ledger.sqlite` BEFORE creating
     * the row in Mastra (`mastra.sqlite`), enforcing active count and cadence quotas.
     */
    reserveScheduleSlot(input: {
        scheduleId: string;
        botId: string;
        accountId: string;
        agentId: string;
        threadId: string;
        resourceId: string;
        name?: string | null;
        cron?: string | null;
        runAt?: number | null;
        targetStatus?: "active" | "paused";
        maxActiveSchedules?: number;
        minScheduleIntervalSec?: number;
        now?: number;
    }): BotScheduleOwnerRow;
    registerSchedule(input: {
        scheduleId: string;
        botId: string;
        accountId: string;
        agentId: string;
        threadId: string;
        resourceId: string;
        name?: string | null;
        cron?: string | null;
        runAt?: number | null;
        status?: BotScheduleLedgerStatus;
        now?: number;
    }): void;
    activateSchedule(scheduleId: string, targetStatus?: "active" | "paused" | "completed", now?: number, recovered?: {
        name?: string;
        cron?: string;
        runAt?: number;
    }): boolean;
    updateScheduleOwnership(scheduleId: string, botId: string, accountId: string, patch: {
        name?: string;
        cron?: string;
        runAt?: number;
        status?: "active" | "paused" | "pending" | "completed";
    }, quotas?: {
        maxActiveSchedules?: number;
        minScheduleIntervalSec?: number;
        now?: number;
        expectedStatus?: BotScheduleLedgerStatus;
    }): BotScheduleOwnerRow;
    getScheduleOwner(scheduleId: string): BotScheduleOwnerRow | null;
    listSchedulesForUser(botId: string, accountId: string): BotScheduleOwnerRow[];
    listPendingSchedules(): BotScheduleOwnerRow[];
    markScheduleStatus(scheduleId: string, status: BotScheduleLedgerStatus, now?: number, expected?: BotScheduleLedgerStatus): boolean;
    suspendUserSchedules(botId: string, accountId: string, status?: "paused" | "revoked", now?: number): string[];
    suspendAccountSchedules(accountId: string, status?: "paused" | "revoked", now?: number): string[];
    revokeUserGrant(botId: string, accountId: string, nextGrantEpoch: number, now?: number): void;
    checkScheduleTriggerAllowed(scheduleId: string, agentId?: string): ScheduleTriggerGateResult;
    private clearBrowserReview;
    getBotComputerSettings(botId: string, accountId: string): BotComputerSettings;
    setBotComputerSettings(botId: string, accountId: string, patch: BotComputerSettingsSetArgs, now?: number): BotComputerSettings;
    getDshDispatchSettings(botId: string, accountId: string): {
        enabled: boolean;
        revision: number;
    };
    setDshDispatchEnabled(botId: string, accountId: string, enabled: boolean): void;
    private mapConfirmationRow;
    createConfirmation(input: {
        confirmId: string;
        nodeId: string;
        botId: string;
        accountId: string;
        turnId: string;
        toolCallId: string;
        toolName: string;
        title: string;
        summary: string;
        argsDigest: string;
        argsPreview: Record<string, unknown>;
        allowTurnGrant?: boolean;
        ttlMs?: number;
        now?: number;
    }): BotConfirmationRow;
    getConfirmation(confirmId: string): BotConfirmationRow | null;
    /**
     * Atomically validates strong binding `(nodeId, botId, accountId, turnId, toolCallId, argsDigest)`,
     * enforces TTL and single-use consumption, and settles the confirmation lease.
     */
    consumeConfirmation(input: {
        confirmId: string;
        nodeId: string;
        botId: string;
        accountId: string;
        turnId: string;
        toolCallId: string;
        argsDigest: string;
        approved: boolean;
        grantScope?: "once" | "turn";
        now?: number;
    }): BotConfirmationRow;
    retireConfirmationsForTurn(turnId: string, reason: "cancelled" | "revoked" | "expired", now?: number): BotConfirmationRow[];
    retireConfirmationsForUser(botId: string, accountId: string, reason: "cancelled" | "revoked" | "expired", now?: number): BotConfirmationRow[];
    expireStaleConfirmations(now?: number): BotConfirmationRow[];
    listPendingConfirmations(botId: string, accountId: string, now?: number): BotPendingConfirmation[];
    appendAudit(entry: {
        at?: number;
        event: string;
        nodeId: string;
        botId?: string | null;
        accountId?: string | null;
        subject?: string | null;
        outcome: string;
    }): void;
    listAudit(limit?: number): BotAuditEntry[];
    /**
     * Records a strictly sanitized browser egress decision in `browser_egress_audit`
     * AND mirrors metadata to `audit_log`. NEVER stores URL paths, query parameters,
     * page bodies, form data, or cookies.
     */
    recordBrowserEgressAudit(entry: {
        at?: number;
        nodeId: string;
        botId?: string | null;
        accountId?: string | null;
        targetHost: string;
        targetPort: number;
        outcome: "allowed" | "blocked";
        reason: string;
    }): void;
    listBrowserEgressAudit(limit?: number): BotBrowserEgressAuditEntry[];
    countActiveSchedulesForThread(botId: string, accountId: string, threadId: string): number;
    purgeUserRecords(botId: string, accountId: string, now?: number): void;
    /**
     * Physically purges ALL account-scoped Personal Agent data (L1/L2 memories, threads/summaries/history,
     * private skills) for `accountId` when an account is deprovisioned or wiped.
     */
    purgeAccountRecords(accountId: string, now?: number): void;
    close(): void;
}
export interface SchedulePrepareHookContext {
    readonly agentId: string;
    readonly schedule: {
        readonly id: string;
        readonly agentId: string;
        readonly threadId?: unknown;
        readonly resourceId?: unknown;
    };
    readonly trigger: {
        readonly kind: "cron" | "once" | "manual";
        readonly firedAt: Date;
    };
}
export interface SchedulePrepareDecisionEvent {
    readonly scheduleId: string;
    readonly agentId: string;
    readonly allowed: boolean;
    readonly reason: string;
    readonly accountId?: string;
    readonly botId?: string;
    readonly triggerKind: "cron" | "once" | "manual";
}
export declare function createLedgerSchedulePrepareHook(ledger: BotLedger, options?: {
    nodeId?: string;
    onDecision?: (event: SchedulePrepareDecisionEvent) => void;
    isPolicyFresh?: () => boolean;
    checkScheduleAccess?: (botId: string, accountId: string) => {
        allowed: boolean;
        reason?: string;
    };
    onUnauthorizedSchedule?: (scheduleId: string, owner?: BotScheduleOwnerRow) => void | Promise<void>;
}): (ctx: SchedulePrepareHookContext) => Promise<{
    threadId: string;
    resourceId: string;
} | null>;
