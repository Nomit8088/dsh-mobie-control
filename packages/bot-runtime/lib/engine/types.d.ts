import type { BotAttachmentRef, BotCliConnector, BotConnectorHint, BotConfirmClosedReason, BotConfirmDecision, BotDeliverableSummary, BotDshDispatchReceipt, BotGoogleService, BotGroupMemoryItem, BotGroupMessage, BotGroupQuotaMode, BotGroupVisibilityMode, BotMailProvider, BotMemoryChangeEvent, BotHistoryArgs, BotHistoryPage, BotPendingConfirmation, BotPrivateCard, BotPrivateSource, BotPrivateCardArgs, BotPrivateCardResult, BotPrivateDecideArgs, BotPrivateDecideResult, BotPrivateTrustArgs, BotPrivateTrustResult, BotPrivateRetryReadArgs, BotPersonaPreset, BotSchedule, BotScheduleCreateArgs, BotScheduleUpdateArgs, BotThreadSuggestion, BotThreadSummary, BotToolTraceAvailable, BotTurnSource, BotTurnTerminalStatus, BotTurnSpaceRoute, BotTurnUsage, BotWireError } from "@dsh-mobile/protocol";
import type { AppConnectorAccess } from "../app-connector-access.ts";
import type { ReplyIssue, ReplyRead } from "../reply-action-read.ts";
import type { BotSessionActor } from "../admission.ts";
import type { PendingAction } from "../pending-action.ts";
import type { DshPreparedTarget } from "../dsh-dispatch.ts";
import type { GroupExecutionPrivacy } from "./group-orchestrator.ts";
import type { CliExecResult } from "../cli-connections.ts";
import type { BotConnectorStatusItem } from "../connector-status.ts";
import type { BotGoogleToolRequest } from "../google-connections.ts";
import type { BotMailToolRequest, BotMailToolResult } from "../mail-connections.ts";
import type { LoadedUserMcpTools } from "../mcp-connections.ts";
import type { ComputerObservePayload } from "../computer-bridge.ts";
import type { BotSkillPermissionContext } from "../skills.ts";
import type { BotToolMap } from "../capabilities/registry.ts";
import type { BotSpaceRouter, SpaceActor, SpaceExplicitTarget, SpaceRoute } from "../space-scope.ts";
import type { BotActorScope } from "../types.ts";
export type BotScheduleInput = BotScheduleCreateArgs;
export type BotSchedulePatch = Omit<BotScheduleUpdateArgs, "scheduleId">;
export type BotStreamEvent = {
    readonly type: "started";
    readonly turnId: string;
    readonly requestId: string;
    readonly threadId: string;
    readonly model: string;
    readonly startedAt: number;
    /** P7: routed space of the turn (primary or temporary); absent for unrouted turns. */
    readonly space?: BotTurnSpaceRoute;
} | {
    readonly type: "delta";
    readonly turnId: string;
    readonly threadId: string;
    readonly kind: "text" | "reasoning";
    readonly delta: string;
    readonly at: number;
} | {
    readonly type: "tool_progress";
    readonly turnId: string;
    readonly threadId: string;
    readonly toolCallId: string;
    readonly toolName: string;
    readonly phase: "started" | "progress" | "completed" | "failed" | "awaiting_confirmation";
    readonly summary?: string;
    readonly deliverableIds?: readonly string[];
    readonly at: number;
} | {
    readonly type: "confirm_request";
    readonly turnId: string;
    readonly threadId: string;
    readonly confirmation: BotPendingConfirmation;
} | {
    readonly type: "confirm_closed";
    readonly confirmId: string;
    readonly turnId: string;
    readonly threadId: string;
    readonly reason: BotConfirmClosedReason;
    readonly at: number;
} | {
    readonly type: "terminal";
    readonly turnId: string;
    readonly requestId: string;
    readonly threadId: string;
    readonly status: BotTurnTerminalStatus;
    readonly text?: string;
    readonly assistantMessageId?: string;
    readonly sources?: readonly BotTurnSource[];
    readonly connectorHints?: readonly BotConnectorHint[];
    readonly memoryEvents?: readonly BotMemoryChangeEvent[];
    readonly dshDispatches?: readonly BotDshDispatchReceipt[];
    readonly threadSuggestion?: BotThreadSuggestion;
    readonly usage?: BotTurnUsage;
    readonly deliverables?: readonly BotDeliverableSummary[];
    readonly error?: BotWireError;
    readonly finishedAt: number;
};
export type BotAccessRequirement = boolean | "search" | "browser" | "schedules" | "connectors" | "computer" | "dshDispatch";
export interface GroupExecutionContext {
    readonly groupId: string;
    readonly triggerAccountId: string;
    readonly ownerAccountId: string;
    readonly quotaMode: BotGroupQuotaMode;
    readonly visibilityMode: BotGroupVisibilityMode;
    readonly title: string;
    readonly speakerBotId: string;
    readonly speakerName: string;
    readonly sharedPersona?: BotPersonaPreset;
    readonly members: readonly {
        readonly botId: string;
        readonly name: string;
        readonly specialty?: string;
    }[];
    readonly messages: readonly BotGroupMessage[];
    readonly memories: readonly BotGroupMemoryItem[];
    readonly summary?: string;
    readonly attachmentScope?: Pick<BotActorScope, "botId" | "accountId">;
    readonly handoff?: {
        readonly allowedBotIds: readonly string[];
        readonly request: (botId: string) => boolean;
    };
    readonly privacy: GroupExecutionPrivacy;
}
export interface RouteChoice {
    readonly targetRef: string;
    readonly selectionRef: string;
    readonly changed?: AbortSignal;
    assertCurrent(): void;
    claim(): void;
    newest?(): RouteChoice | undefined;
}
export interface BotSendTurnInput {
    /** Trusted per-turn injection only. Never populated from a frame. */
    readonly readTrial?: import("./read-directory.ts").ReadTrial | (() => import("./read-directory.ts").ReadTrial);
    /** Authenticated connector reads are independent of the optional computer session. */
    readonly readSession?: BotSessionActor;
    readonly work?: import('../work-query.ts').WorkConnection;
    /** Optional original business owner, never supplied by the model or the wire. */
    readonly workHandoff?: import('./work-handoff.ts').WorkHandoff;
    readonly workContext?: import('@dsh-mobile/protocol').BotWorkContext;
    readonly workModel?: string;
    readonly replyActions?: boolean;
    readonly replyAction?: ReplyRead;
    readonly privateRecords?: boolean;
    /** Only the negotiating private connection can retain this completed, redacted snapshot. */
    readonly onToolTrace?: (turnId: string, trace: BotToolTraceAvailable) => void;
    readonly privateApproval?: boolean;
    /** Only the originating live socket can enable automatic decisions for a turn. */
    readonly autoReview?: {
        stage: "shadow" | "enforce";
        disconnected: AbortSignal;
        routing?: boolean;
    };
    readonly retryRead?: BotPrivateRetryReadArgs;
    readonly scope: BotActorScope;
    readonly turnId: string;
    readonly requestId: string;
    /** Optional owned threadId (defaults to main thread when omitted). */
    readonly threadId?: string;
    readonly groupContext?: GroupExecutionContext;
    readonly text: string;
    readonly attachments?: readonly BotAttachmentRef[];
    readonly modelOverride?: string;
    readonly signal: AbortSignal;
    /** Interactive single-Bot chat negotiated `bot/v1/thread-suggest`; mounts `bot_thread_suggest_new` when eligible. */
    readonly threadSuggest?: boolean;
    /**
     * P7 explicit space target of this user message, computed by the trusted caller from the user's own
     * request (never from model output). Used only when the engine routes spaces; a target other than
     * the topic's primary space runs the turn in an independent temporary context.
     */
    readonly spaceTarget?: SpaceExplicitTarget;
    /**
     * P7 live actor of the authenticated session on this turn's topic, built by the transport only for
     * sessions that negotiated `bot/v1/spaces`. Absent: the turn is not space-routed (legacy client).
     */
    readonly spaceActor?: SpaceActor;
    /** Live sanitized connector statuses for Layer 4 System Prompt injection. */
    readonly connectorStatuses?: readonly BotConnectorStatusItem[];
    /** Permission & connector visibility context for read-only Skills (Layer 6 + `bot_skill_read`). */
    readonly skillPermissionContext?: BotSkillPermissionContext;
    /** Optional synchronous runtime fence. Tools may require a specific account permission. */
    readonly assertAccess?: (require?: BotAccessRequirement) => void;
    readonly appConnectorActor?: AppConnectorAccess;
    readonly dshSession?: BotSessionActor;
    /** Read an authorized, sanitized task snapshot for this exact topic. */
    readonly coordStatus?: () => Promise<string | undefined>;
    /** Explicit follow-up on the unique original in this conversation, never a scheduling tool. */
    readonly workFollow?: () => string;
    readonly verifyDelivery?: (row: import("../coord-ledger.ts").CoordProbe) => Promise<string | void>;
    readonly verifyConfigDelivery?: (dispatchId: string, attemptId: string) => Promise<string | void>;
    /** Synchronously persist the private action and settle the chat turn in one transaction. */
    readonly detachDispatch?: (action: PendingAction) => void;
    readonly trackDispatch?: (phase: "sending" | "created" | "accepted" | "unknown", requestId: string, target: DshPreparedTarget, receipt?: BotDshDispatchReceipt) => void;
    /** Interactive target selection, scoped to this turn. Selection is never a write approval. */
    readonly routeChoice?: (targets: import("../execution-target.ts").ExecutionTargets, signal: AbortSignal, checkTurn: () => void) => Promise<RouteChoice | undefined>;
    /** CET-055: open the prefilled confirmation sheet instead of creating a session from the model tool. */
    readonly presentDispatchSheet?: (choice: {
        target: import("@dsh-mobile/protocol").DispatchTarget;
        hostName: string;
        workspaceName: string;
        sessionName?: string;
        instruction: string;
        title?: string;
        recommendedPick?: {
            provider?: string;
            model: string;
            reasoningEffort?: string;
        };
    }) => Promise<{
        readonly status: "opened";
        readonly originRef: string;
        readonly originRevision: number;
        readonly previewId: string;
        readonly confirmId: string;
        readonly ready: boolean;
        readonly choice?: import("@dsh-mobile/protocol").DispatchModelChoice;
        readonly reasonCode?: string;
    } | {
        readonly status: "existing_task";
        readonly dispatchId: string;
        readonly attemptId: string;
        readonly delivery: string;
        readonly result: string;
        readonly hostName: string;
        readonly workspaceName: string;
    }>;
    /** Read-only summary of any active unconfirmed dispatch preview in this topic for multi-turn continuity. */
    readonly pendingDispatchContext?: string;
    /** Read-only summary of recent confirmed DSH dispatches in this topic for status continuity. */
    readonly dispatchContextSummary?: string;
    /** Google Workspace access bound to the originating account's authenticated Bot session. */
    readonly google?: {
        readonly services: readonly BotGoogleService[];
        readonly isAvailable?: (service: BotGoogleService) => boolean;
        readonly execute: (request: BotGoogleToolRequest, signal: AbortSignal) => Promise<readonly {
            readonly id?: string;
            readonly title: string;
            readonly url?: string;
            readonly excerpt: string;
        }[]>;
        readonly calendarWrite?: import("../capabilities/google-writes.ts").GoogleCalendarWriteAdapter;
        readonly gmailWrite?: import("../capabilities/google-writes.ts").GoogleGmailWriteAdapter;
        readonly driveWrite?: import("../capabilities/google-writes.ts").GoogleDriveWriteAdapter;
    };
    /** Unified CLI connectors (GitHub `gh`, Feishu `lark-cli`, WeCom `wecom-cli`) bound to the account. */
    readonly cli?: {
        readonly connectors: readonly BotCliConnector[];
        readonly isAvailable?: (connector: BotCliConnector) => boolean;
        readonly execute: (connector: BotCliConnector, args: readonly string[], signal: AbortSignal) => Promise<CliExecResult>;
        readonly githubWrite?: import("../capabilities/cli.ts").GitHubWriteAdapter;
        readonly feishuWrite?: import("../capabilities/cli.ts").FeishuWriteAdapter;
    };
    /** Custom remote MCP servers configured by the account on this Bot node. */
    readonly listUserMcpServers?: () => readonly import("../mcp-connections.ts").UserMcpServerSummary[];
    readonly loadUserMcpTools?: (signal: AbortSignal, serverIds?: readonly string[]) => Promise<LoadedUserMcpTools>;
    readonly connectorVersion?: () => string;
    /** IMAP/SMTP mail connectors (e.g. QQ Mail) bound to the account. */
    readonly mail?: {
        readonly providers: readonly BotMailProvider[];
        readonly isAvailable?: (provider: BotMailProvider) => boolean;
        readonly execute: (request: BotMailToolRequest, signal: AbortSignal) => Promise<BotMailToolResult>;
        readonly mailWrite?: import("../capabilities/mail.ts").MailWriteAdapter;
    };
}
/**
 * Optional P7 space routing for personal (non-group) turns. Without it the engine keeps the legacy
 * L1/L2 memory and unfiltered history behaviour unchanged.
 */
export interface BotEngineSpaceOptions {
    readonly router: BotSpaceRouter;
    /**
     * Live actor of one interactive turn. It must stay bound to that turn's own thread and session
     * (not to whichever topic the App shows later) and return `undefined` after logout, account
     * switch or revoke; background write-backs re-check it and write nothing once it changes.
     * `input` is the turn request, or `undefined` for a history restore of a bound topic.
     * Returning `undefined` means the caller does not route spaces (e.g. a client that did not negotiate
     * them): the turn keeps the legacy behaviour and a bound topic is refused.
     */
    readonly actor: (scope: BotActorScope, threadId: string, input: BotSendTurnInput | undefined) => SpaceActor | undefined;
    /**
     * Live actor of an unattended schedule run. Defaults to a node-built private actor for the
     * schedule owner with session `schedule:<scheduleId>`, checked against the live policy.
     */
    readonly scheduleActor?: (owner: {
        readonly scheduleId: string;
        readonly botId: string;
        readonly accountId: string;
        readonly threadId: string;
    }) => SpaceActor;
    /**
     * P6 knowledge tools of a turn routed to a space (`route.spaceId` non-null), e.g. the node
     * knowledge service's read-only tools. Schedule runs pass `unattended: true`.
     */
    readonly knowledgeTools?: (route: SpaceRoute, options: {
        readonly unattended: boolean;
    }) => BotToolMap;
    /** P6: deletes the knowledge state of one Bot user (`purgeUserData`) or of a whole account (`null`). */
    readonly purge?: (botId: string | null, accountId: string) => Promise<void>;
}
export interface BotRespondConfirmationInput {
    readonly scope: BotActorScope;
    readonly confirmId: string;
    readonly turnId: string;
    readonly toolCallId: string;
    readonly argsDigest: string;
    readonly decision: BotConfirmDecision;
}
export interface PrivateContext {
    readonly scope: BotActorScope;
    readonly actor?: AppConnectorAccess;
    readonly assertAccess: (require?: BotAccessRequirement) => void;
    /** For receiving a dispatched write's response after its card was erased. */
    readonly assertSubjectAccess?: (require?: BotAccessRequirement) => void;
    readonly signal: AbortSignal;
}
export interface BotEngine {
    readReplyText?(scope: BotActorScope, messageId: string): string | null;
    prepareSave?(ctx: PrivateContext, source: BotPrivateSource, target: ReplyIssue): Promise<{
        register: () => BotPrivateCard;
        targetRevision: string;
    }>;
    enforceSpaceGrants?(): void;
    readTaskText?(scope: BotActorScope, messageId: string): string | null;
    /** Verify authentic persisted user message & turn metadata for CET-055 dispatch origin & dequeue recheck. */
    readDispatchOriginMessage?(scope: Pick<BotActorScope, "botId" | "accountId" | "threadId">, turnId: string, userMessageId: string): {
        readonly text: string;
        readonly hasAttachments: boolean;
        readonly isQuoteEnvelope: boolean;
        readonly sourceKind: "user" | "action" | "assistant" | "system";
        readonly revision: number;
    } | null;
    start(): Promise<void>;
    stop(): Promise<void>;
    sendTurnStream(input: BotSendTurnInput): AsyncIterable<BotStreamEvent>;
    cancelTurn(scope: BotActorScope, turnId: string, reason?: string): Promise<void>;
    privateDetails?(ctx: PrivateContext, args: BotPrivateCardArgs): Promise<BotPrivateCardResult>;
    decidePrivate?(ctx: PrivateContext, args: BotPrivateDecideArgs): Promise<BotPrivateDecideResult>;
    browserTrust?(scope: BotActorScope, args: BotPrivateTrustArgs): BotPrivateTrustResult;
    respondConfirmation(input: BotRespondConfirmationInput): Promise<void>;
    /** `options.spaceActor` (P7): live actor of a spaces-negotiated session; required to restore a bound topic. */
    listHistory(scope: BotActorScope, cursor?: string, limit?: number, order?: BotHistoryArgs["order"], options?: {
        readonly spaceActor?: SpaceActor;
    }): Promise<BotHistoryPage>;
    listThreads?(scope: BotActorScope, options?: {
        readonly includeArchived?: boolean;
        readonly limit?: number;
    }): Promise<readonly BotThreadSummary[]>;
    createThread?(scope: BotActorScope, title?: string): Promise<BotThreadSummary>;
    updateThread?(scope: BotActorScope, threadId: string, patch: {
        readonly title?: string;
        readonly pinned?: boolean;
        readonly archived?: boolean;
    }): Promise<BotThreadSummary>;
    clearThread?(scope: BotActorScope, threadId: string): Promise<{
        readonly thread: BotThreadSummary;
        readonly clearedMessages: number;
    }>;
    deleteThread?(scope: BotActorScope, threadId: string): Promise<void>;
    listSchedules(scope: BotActorScope, threadId?: string): Promise<readonly BotSchedule[]>;
    createSchedule(scope: BotActorScope, spec: BotScheduleInput): Promise<BotSchedule>;
    updateSchedule(scope: BotActorScope, scheduleId: string, patch: BotSchedulePatch): Promise<BotSchedule>;
    pauseSchedule(scope: BotActorScope, scheduleId: string): Promise<void>;
    deleteSchedule(scope: BotActorScope, scheduleId: string): Promise<void>;
    suspendAllForUser(botId: string, accountId: string): Promise<void>;
    purgeUserData(botId: string, accountId: string): Promise<void>;
    listActiveBrowserUsers?(): ReadonlyArray<{
        readonly botId: string;
        readonly accountId: string;
    }>;
    onComputerTakeover?(accountId?: string): void;
    onComputerRelease?(observe?: ComputerObservePayload | null, accountId?: string): void;
    onComputerEstop?(accountId?: string, reason?: string): void;
    onComputerBotDisabled?(botId: string, accountId: string): void;
    onComputerSettingsChanged?(botId: string, accountId: string): void;
}
