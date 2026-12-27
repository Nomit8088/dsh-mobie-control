import { type ActiveStreamSession, type AuthEpochValue, type BotActionOwner, type ControlMode, type ContextControlMode, type IssuedStreamTicket, type RevokeFilter, type StreamTicketBinding } from "./types.ts";
export interface ControlStateOptions {
    readonly hidYieldSeconds?: number;
    readonly hidWaitTimeoutMs?: number;
    readonly hidPollIntervalMs?: number;
    readonly botQueueTimeoutMs?: number;
    readonly ticketTtlMs?: number;
    readonly bridgeDisconnectGraceMs?: number;
    readonly now?: () => number;
    readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
    readonly onStateChange?: (mode: ControlMode, previous: ControlMode, reason: string) => void;
    readonly onRevokeStreams?: (sessionIds: readonly string[], reason: string) => void;
    readonly onEmergencyCleanup?: (reason: string) => void;
}
export interface BotActionProbe {
    readonly screenLocked: boolean;
    readonly tccReady: boolean;
    readonly hidIdleSeconds: number;
    readonly humanIdleSeconds?: number;
    readonly humanActive?: boolean;
}
export interface BotActionOptions {
    readonly owner?: BotActionOwner;
    readonly signal?: AbortSignal;
    readonly queueTimeoutMs?: number;
    readonly skipHidYield?: boolean;
}
export interface BotActionLease {
    readonly owner: BotActionOwner;
    readonly release: () => void;
}
export declare function canonicalizeAuthEpoch(epoch: AuthEpochValue): string;
export declare function authEpochsEqual(a: AuthEpochValue, b: AuthEpochValue): boolean;
export declare function toContextControlMode(mode: ControlMode): ContextControlMode;
export declare class ControlStateMachine {
    private currentMode;
    private takeoverActor;
    private botWaitAbort;
    private botLeaseCount;
    private leaseGeneration;
    private activeBotOwner;
    private readonly botWaitQueue;
    private readonly hidYieldSeconds;
    private readonly hidWaitTimeoutMs;
    private readonly hidPollIntervalMs;
    private readonly botQueueTimeoutMs;
    private readonly ticketTtlMs;
    private readonly bridgeDisconnectGraceMs;
    private readonly now;
    private readonly sleepFn;
    private readonly stateListeners;
    private readonly revokeListeners;
    private readonly cleanupListeners;
    private readonly pendingTickets;
    private readonly activeSessions;
    private bridgeGraceTimer;
    private bridgeConnected;
    constructor(options?: ControlStateOptions);
    get mode(): ControlMode;
    get isBridgeConnected(): boolean;
    get activeTakeoverActor(): string | null;
    get activeOwner(): BotActionOwner | null;
    get activeOwnerBotId(): string | undefined;
    get activeOwnerBotName(): string | undefined;
    get queuedBotCount(): number;
    onStateChange(listener: (mode: ControlMode, previous: ControlMode, reason: string) => void): () => void;
    onRevokeStreams(listener: (sessionIds: readonly string[], reason: string) => void): () => void;
    onEmergencyCleanup(listener: (reason: string) => void): () => void;
    private transition;
    private emitEmergencyCleanup;
    private emitRevoke;
    private acquireBotSlot;
    private rejectAllQueuedBots;
    private releaseBotSlot;
    /**
     * Acquire exclusive Bot GUI execution lease.
     * Enforces cross-Bot single-owner FIFO mutex, screen-lock, TCC readiness,
     * takeover/estop lockout, and HID-active yielding.
     */
    beginBotAction(probe: () => Promise<BotActionProbe> | BotActionProbe, options?: BotActionOptions): Promise<BotActionLease>;
    private assertBotAllowed;
    /** Switch into human takeover mode (suspends Bot GUI input & enables remote input forwarding). */
    requestTakeover(actor?: string): ControlMode;
    /** Release human takeover (or clear estop) back to idle. */
    releaseTakeover(actor?: string): ControlMode;
    /** Emergency stop: abort waiting Bot loops, release modifiers, kill execs, and downgrade to read-only. */
    triggerEstop(reason?: string): ControlMode;
    clearEstop(reason?: string): ControlMode;
    /** Accepts remote mouse/key upstream events ONLY when human_takeover is active. */
    canAcceptRemoteInput(): boolean;
    pruneExpiredTickets(): number;
    issueStreamTicket(binding: StreamTicketBinding): IssuedStreamTicket;
    /**
     * Atomically verify and consume a single-use stream ticket.
     * Rejects unknown, expired, mismatched, or already-consumed tickets.
     */
    consumeStreamTicket(sessionId: string, ticket: string): ActiveStreamSession;
    unregisterStreamSession(sessionId: string): void;
    getActiveSessions(): readonly ActiveStreamSession[];
    getPendingTicketCount(): number;
    getStreamSessionIds(): string[];
    /**
     * Revoke pending tickets and active stream sessions matching filter.
     * If `currentAuthEpoch` semantics are desired (kick any stale epoch != latest),
     * use `revokeStaleAuthEpoch()`.
     */
    revokeStreams(filter: RevokeFilter): string[];
    /**
     * Revoke all pending tickets and active stream sessions for an account (or all accounts)
     * whose bound authEpoch no longer equals `currentAuthEpoch`.
     */
    revokeStaleAuthEpoch(currentAuthEpoch: AuthEpochValue, scope?: {
        accountId?: string;
        reason?: string;
    }): string[];
    revokeAllStreams(reason?: string): string[];
    onBridgeConnected(): void;
    onBridgeDisconnected(): void;
    private handleBridgeGraceExpired;
    dispose(): void;
}
