import { type AnswerValue, type BotTaskPendingResponseWire, type InteractionClosedFrame, type OutboundFrame, type PendingItem, type QuestionAnswerItem, type QuestionItem, type QuestionPhase, type RawSessionEvent, type RespondValue } from "@dsh-mobile/protocol";
import type { MobileSink, SessionService } from "./sessions.ts";
import type { OwnerEventClient, WaterfallFrame } from "./owner-client.ts";
export type PendingSettleState = "pending" | "submitted" | "queued" | "settled" | "closed-unconfirmed" | "failed";
type AnswerPayload = {
    value?: AnswerValue;
    answers?: QuestionAnswerItem[];
};
export interface PendingRecord {
    pendingId: string;
    interactionKey: string;
    kind: "approval" | "question";
    eventId?: string;
    requestFingerprint?: string;
    sessionId: string;
    agentId: string;
    callId?: string;
    toolName?: string;
    reason?: string;
    displayReason?: string;
    commandText?: string;
    diffText?: string;
    phase?: QuestionPhase;
    answerPath?: "waterfall" | "answer";
    questions?: QuestionItem[];
    waitTimed?: boolean;
    createdAt: number;
    expiresAt?: number;
    answerable: boolean;
    settleState: PendingSettleState;
    /** A host call may have executed without returning an acknowledgement. */
    answerUnknown?: boolean;
    guardedAnswer?: boolean;
    callIdVerified?: boolean;
    questionSeq?: number;
    answer?: {
        value: unknown;
        deviceId: string;
        bindingId?: string;
        at: number;
        acknowledged: boolean;
    };
    attempt?: {
        operationId: string;
        payload: AnswerPayload;
    };
    outcomeExact?: boolean;
    outcome?: unknown;
    outcomeSource?: "durable" | "bridge";
    closedReason?: InteractionClosedFrame["reason"];
    closedAt?: number;
    external?: boolean;
    lastGeneration?: number;
    cancelSeen?: boolean;
    cancelTimer?: NodeJS.Timeout;
    settleTimer?: NodeJS.Timeout;
    settledAt?: number;
}
export interface PendingManagerDeps {
    owner: OwnerEventClient;
    userQuestions: {
        answer(agent: unknown, callId: string, answer: unknown): boolean;
    };
    activeAgent(sessionId: string): {
        readonly id: string;
        readonly session: {
            readonly id: string;
        };
    } | undefined;
    sessions: SessionService;
    broadcast(frame: OutboundFrame, sessionId: string): void;
    /** Enable strict correlation when approval cards are exposed through platform authorization. */
    strictApprovalEvidence?: boolean;
    /** Only the direct personal listener captures an originating Agent and live waterfall claim. */
    personal?: boolean;
    sendTo(connection: MobileSink, frame: OutboundFrame): void;
    log(level: "info" | "warn" | "error", message: string): void;
    /**
     * Session → Workspace id, so a pending card can be grouped/filtered by
     * Workspace like the session list (protocol §5.8). Optional: hosts without a
     * workspace controller simply omit the field.
     */
    workspaceIdForSession?: (sessionId: string) => string | undefined;
    /**
     * Ensure the bridge is forwarding durable events for this session, so an
     * answer given elsewhere (desktop web) can still be resolved to a real
     * outcome through `approval/decided` / `tool/result` (protocol §7.5).
     */
    watchSession?: (sessionId: string) => void;
    claimFreshRequest?: (frame: WaterfallFrame) => (() => boolean) | undefined;
    onReminder?: (record: PendingRecord, state: "opened" | "closed", expiresAt: number) => void;
    /** Lightweight session-level pending-interaction transition hook (zero content). */
    onSessionPendingChange?: (sessionId: string, state: "needs_user" | "pending_resolved") => void;
    now?: () => number;
    retentionMs?: number;
    /** Cancel-frame grace before closed-unconfirmed; test hook (default 3000ms). */
    cancelGraceMs?: number;
}
export declare function enrichFromToolArguments(raw: unknown): {
    commandText?: string;
    diffText?: string;
};
export declare function parseToolResultJson(content: unknown): Record<string, unknown> | undefined;
export declare function matchesQuestions(questions: QuestionItem[], answers: QuestionAnswerItem[]): boolean;
/** One mobile pending identity per occurrence. */
export declare class PendingManager {
    private readonly deps;
    private readonly now;
    private readonly live;
    private readonly byEventId;
    private readonly retained;
    private revision;
    private readonly scopedRevisions;
    private ownerGeneration;
    private readonly reminders;
    private readonly asked;
    private readonly toolCalls;
    private redeliveryTimer;
    private evidenceTimer;
    private retentionTimer;
    private readonly awaitingRedelivery;
    private readonly deletedSessions;
    private polling;
    private disposed;
    private readonly submitting;
    private readonly personalClaims;
    constructor(deps: PendingManagerDeps);
    get currentRevision(): number;
    get personalReady(): boolean;
    private capturePersonal;
    personalTarget(pendingId: string): {
        item: PendingItem;
        session: {
            readonly id: string;
        };
        timed: boolean;
        token: object;
    } | undefined;
    /** A reconnect may query a retained decision, never inherit another Agent or owner's attempt. */
    personalSettlement(bindingId: string, operationId: string): {
        token: object;
        session: {
            readonly id: string;
        };
    } | undefined;
    personalAcknowledged(pendingId: string, bindingId: string, operationId: string): boolean;
    private nextPendingId;
    private nextInteractionKey;
    reminderCurrent(pendingId: string): boolean;
    private openReminder;
    private closeReminder;
    private bumpRevision;
    onOwnerReady(info: {
        clientId: string;
        generation: number;
    }): void;
    onOwnerDisconnect(reason: string): void;
    private canAnswer;
    private assignRecentAskCall;
    onWaterfall(frame: WaterfallFrame): void;
    onCancel(eventId: string): void;
    private closeAfterEvidenceCheck;
    /**
     * Last-chance read of the session log for an approval's durable decision.
     *
     * The desktop may have answered while the phone was idle, in which case the
     * `approval/decided` event predates our subscription. Reading the tail of the
     * session through `session/history` is cold-safe and does not activate an Agent
     * (implementation-facts.md §A5), so this is safe to do on the close path.
     */
    private matchesApproval;
    private settleApprovalFromSessionEvents;
    respond(deviceId: string, bindingId: string | undefined, pendingId: string, kind: "approval" | "question", payload: AnswerPayload, authorize?: (sessionId: string) => void, operationId?: string, beforeAnswer?: (sessionId: string) => Promise<void>, confirmTarget?: () => void): Promise<RespondValue>;
    private respondOnce;
    private scheduleSettleGrace;
    /** Migrate an open timed question to the continued answer path (same pendingId). */
    private migrateToContinued;
    private settleQuestion;
    /** Poll the DSH userQuestions projection for timed questions (works without a phone subscription). */
    private pollQuestionEvidence;
    private projectionSubset;
    private applyProjection;
    private trySettleQuestionFromProjection;
    private refreshQuestionPhase;
    listItem(record: PendingRecord): PendingItem;
    /** Owning Workspace for a pending's session; undefined = Ungrouped / no workspace support. */
    private workspaceIdOf;
    sessionIdFor(pendingId: string): string | undefined;
    /** Inspect the originating attempt without retrying any host call. */
    settledAnswerEvidence(deviceId: string, bindingId: string | undefined, pendingId: string, kind: "approval" | "question", operationId: string, matchesPayload: (payload: AnswerPayload) => boolean): {
        submitted: true;
        settleState: "settled";
    } | undefined;
    private readonly audiences;
    private rememberCard;
    list(connection?: MobileSink, canRead?: (sessionId: string) => boolean): {
        revision: number;
        items: PendingItem[];
    };
    /** Pending counts for the Bot workbench, without prompts or action coordinates. */
    botSnapshot(): {
        items: {
            sessionId: string;
            kind: PendingRecord["kind"];
        }[];
    };
    /**
     * Read-only pending hints projected over `/mobile/bot-v2` for a single bound session.
     * Never exposes `pendingId`, prompts, commandText, diffText, questions, reason, or toolName.
     */
    taskPendingHints(taskId: string, sessionId: string): BotTaskPendingResponseWire;
    sendScoped(connection: MobileSink, frame: OutboundFrame, sessionId: string, canRead: (sessionId: string) => boolean): void;
    sendSnapshotTo(connection: MobileSink, canRead?: (sessionId: string) => boolean): void;
    retireSession(connectionId: string, sessionId: string): void;
    closeConnection(connectionId: string): void;
    /** Only for confirmed workspace/session-deleted members, never stop or archive. */
    onSessionDeleted(sessionId: string): void;
    /** Durable session-event evidence for approvals and questions. */
    onSessionEvent(sessionId: string, event: RawSessionEvent): void;
    private frameFor;
    private broadcastRecord;
    private settle;
    /** Revoke pendings answered by a binding, and notify that binding's sockets about the rest. */
    onBindingRevoked(bindingId: string, connections: MobileSink[]): void;
    /** Revoke pendings answered by a device, and notify that device's sockets about the rest. */
    onDeviceRevoked(deviceId: string, connections: MobileSink[]): void;
    private revokeScoped;
    private close;
    private dropRetained;
    private scheduleRetentionCleanup;
    /** Stop timers before Cordis releases the session services. */
    dispose(): void;
    /** Diagnostics for the admin endpoint (includes eventId to prove arbitration mapping in tests). */
    debugState(): Record<string, unknown>;
}
export {};
