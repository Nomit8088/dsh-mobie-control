/**
 * Mutual-exclusion control state machine, HID auto-yielding,
 * 30s single-use stream ticket registry, authEpoch revocation,
 * and 15s bridge disconnect grace timer.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { ComputerError, } from "./types.js";
function defaultSleep(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            reject(new Error("aborted"));
            return;
        }
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        timer.unref?.();
        const onAbort = () => {
            clearTimeout(timer);
            reject(new Error("aborted"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}
export function canonicalizeAuthEpoch(epoch) {
    if (typeof epoch === "string" || typeof epoch === "number") {
        return String(epoch);
    }
    const keys = Object.keys(epoch).sort();
    const normalized = {};
    for (const key of keys) {
        const val = epoch[key];
        if (val !== undefined) {
            normalized[key] = val;
        }
    }
    return JSON.stringify(normalized);
}
export function authEpochsEqual(a, b) {
    return canonicalizeAuthEpoch(a) === canonicalizeAuthEpoch(b);
}
export function toContextControlMode(mode) {
    return mode === "estop" ? "idle" : mode;
}
export class ControlStateMachine {
    currentMode = "idle";
    takeoverActor = null;
    botWaitAbort = null;
    botLeaseCount = 0;
    leaseGeneration = 0;
    activeBotOwner = null;
    botWaitQueue = [];
    hidYieldSeconds;
    hidWaitTimeoutMs;
    hidPollIntervalMs;
    botQueueTimeoutMs;
    ticketTtlMs;
    bridgeDisconnectGraceMs;
    now;
    sleepFn;
    stateListeners = new Set();
    revokeListeners = new Set();
    cleanupListeners = new Set();
    pendingTickets = new Map();
    activeSessions = new Map();
    bridgeGraceTimer = null;
    bridgeConnected = false;
    constructor(options = {}) {
        this.hidYieldSeconds = options.hidYieldSeconds ?? 3;
        this.hidWaitTimeoutMs = options.hidWaitTimeoutMs ?? 15_000;
        this.hidPollIntervalMs = options.hidPollIntervalMs ?? 250;
        this.botQueueTimeoutMs = options.botQueueTimeoutMs ?? 15_000;
        this.ticketTtlMs = options.ticketTtlMs ?? 30_000;
        this.bridgeDisconnectGraceMs = options.bridgeDisconnectGraceMs ?? 15_000;
        this.now = options.now ?? (() => Date.now());
        this.sleepFn = options.sleep ?? defaultSleep;
        if (options.onStateChange)
            this.stateListeners.add(options.onStateChange);
        if (options.onRevokeStreams)
            this.revokeListeners.add(options.onRevokeStreams);
        if (options.onEmergencyCleanup)
            this.cleanupListeners.add(options.onEmergencyCleanup);
    }
    get mode() {
        return this.currentMode;
    }
    get isBridgeConnected() {
        return this.bridgeConnected;
    }
    get activeTakeoverActor() {
        return this.takeoverActor;
    }
    get activeOwner() {
        return this.activeBotOwner;
    }
    get activeOwnerBotId() {
        return this.activeBotOwner?.botId;
    }
    get activeOwnerBotName() {
        return this.activeBotOwner?.botName;
    }
    get queuedBotCount() {
        return this.botWaitQueue.length;
    }
    onStateChange(listener) {
        this.stateListeners.add(listener);
        return () => this.stateListeners.delete(listener);
    }
    onRevokeStreams(listener) {
        this.revokeListeners.add(listener);
        return () => this.revokeListeners.delete(listener);
    }
    onEmergencyCleanup(listener) {
        this.cleanupListeners.add(listener);
        return () => this.cleanupListeners.delete(listener);
    }
    transition(next, reason) {
        if (this.currentMode === next)
            return;
        const prev = this.currentMode;
        this.currentMode = next;
        for (const listener of this.stateListeners) {
            try {
                listener(next, prev, reason);
            }
            catch {
                // Isolate listener failures.
            }
        }
    }
    emitEmergencyCleanup(reason) {
        for (const listener of this.cleanupListeners) {
            try {
                listener(reason);
            }
            catch {
                // Isolate listener failures.
            }
        }
    }
    emitRevoke(sessionIds, reason) {
        if (sessionIds.length === 0)
            return;
        for (const listener of this.revokeListeners) {
            try {
                listener(sessionIds, reason);
            }
            catch {
                // Isolate listener failures.
            }
        }
    }
    acquireBotSlot(owner, signal, queueTimeoutMs) {
        this.assertBotAllowed();
        if (signal?.aborted) {
            return Promise.reject(new ComputerError("computer/unavailable", "Bot GUI action aborted"));
        }
        if (this.activeBotOwner === null) {
            this.activeBotOwner = owner;
            this.botLeaseCount = 1;
            return Promise.resolve(this.leaseGeneration);
        }
        if (this.activeBotOwner.botId === owner.botId) {
            if (!this.activeBotOwner.botName && owner.botName) {
                this.activeBotOwner = owner;
            }
            this.botLeaseCount += 1;
            return Promise.resolve(this.leaseGeneration);
        }
        const timeoutMs = queueTimeoutMs ?? this.botQueueTimeoutMs;
        if (timeoutMs <= 0) {
            const current = this.activeBotOwner;
            const label = current.botName || current.botId;
            return Promise.reject(new ComputerError("computer/busy-by-other-bot", `Another Bot (${label}) is currently using the Mac virtual display`, {
                ownerBotId: current.botId,
                ...(current.botName ? { ownerBotName: current.botName } : {}),
                waitedMs: 0,
            }));
        }
        const enqueuedAt = this.now();
        return new Promise((resolve, reject) => {
            const removeFromQueue = (target) => {
                const idx = this.botWaitQueue.indexOf(target);
                if (idx >= 0)
                    this.botWaitQueue.splice(idx, 1);
            };
            const onAbort = () => {
                if (waiter.settled)
                    return;
                waiter.settled = true;
                clearTimeout(waiter.timer);
                removeFromQueue(waiter);
                reject(new ComputerError("computer/unavailable", "Bot GUI action aborted while waiting for Mac display"));
            };
            const timer = setTimeout(() => {
                if (waiter.settled)
                    return;
                waiter.settled = true;
                waiter.cleanupSignal?.();
                removeFromQueue(waiter);
                const current = this.activeBotOwner;
                const label = current?.botName || current?.botId || "another Bot";
                reject(new ComputerError("computer/busy-by-other-bot", `Another Bot (${label}) is currently using the Mac virtual display`, {
                    ...(current ? { ownerBotId: current.botId } : {}),
                    ...(current?.botName ? { ownerBotName: current.botName } : {}),
                    waitedMs: Math.max(0, this.now() - enqueuedAt),
                }));
            }, timeoutMs);
            timer.unref?.();
            const waiter = {
                owner,
                enqueuedAt,
                resolve: () => resolve(this.leaseGeneration),
                reject,
                timer,
                signal,
                cleanupSignal: signal ? () => signal.removeEventListener("abort", onAbort) : undefined,
                settled: false,
            };
            signal?.addEventListener("abort", onAbort, { once: true });
            this.botWaitQueue.push(waiter);
        });
    }
    rejectAllQueuedBots(error) {
        while (this.botWaitQueue.length > 0) {
            const waiter = this.botWaitQueue.shift();
            if (waiter.settled)
                continue;
            waiter.settled = true;
            clearTimeout(waiter.timer);
            waiter.cleanupSignal?.();
            waiter.reject(error);
        }
    }
    releaseBotSlot(expectedGeneration) {
        if (expectedGeneration !== this.leaseGeneration)
            return;
        this.botLeaseCount = Math.max(0, this.botLeaseCount - 1);
        if (this.botLeaseCount > 0)
            return;
        // Hand off to the next waiting Bot in strict FIFO order if still allowed.
        if (this.currentMode !== "human_takeover" && this.currentMode !== "estop") {
            while (this.botWaitQueue.length > 0) {
                const next = this.botWaitQueue.shift();
                if (next.settled)
                    continue;
                next.settled = true;
                clearTimeout(next.timer);
                next.cleanupSignal?.();
                if (next.signal?.aborted) {
                    next.reject(new ComputerError("computer/unavailable", "Bot GUI action aborted while waiting for Mac display"));
                    continue;
                }
                // Synchronously assign next owner before resolving so no concurrent caller can cut in line.
                this.activeBotOwner = next.owner;
                this.botLeaseCount = 1;
                if (this.currentMode === "bot_active" || this.currentMode === "yielding") {
                    this.transition("idle", "bot-owner-handoff");
                }
                next.resolve();
                return;
            }
        }
        this.activeBotOwner = null;
        if (this.currentMode === "bot_active" || this.currentMode === "yielding") {
            this.transition("idle", "bot-action-complete");
        }
    }
    /**
     * Acquire exclusive Bot GUI execution lease.
     * Enforces cross-Bot single-owner FIFO mutex, screen-lock, TCC readiness,
     * takeover/estop lockout, and HID-active yielding.
     */
    async beginBotAction(probe, options = {}) {
        const owner = options.owner?.botId
            ? {
                botId: options.owner.botId,
                ...(options.owner.botName ? { botName: options.owner.botName } : {}),
            }
            : { botId: "default" };
        const slotGeneration = await this.acquireBotSlot(owner, options.signal, options.queueTimeoutMs);
        let slotReleased = false;
        const releaseSlotOnce = () => {
            if (slotReleased)
                return;
            slotReleased = true;
            this.releaseBotSlot(slotGeneration);
        };
        try {
            this.assertBotAllowed();
            if (options.signal?.aborted) {
                throw new ComputerError("computer/unavailable", "Bot GUI action aborted");
            }
            const startedAt = this.now();
            let yielded = false;
            while (true) {
                this.assertBotAllowed();
                if (options.signal?.aborted) {
                    throw new ComputerError("computer/unavailable", "Bot GUI action aborted");
                }
                const status = await probe();
                this.assertBotAllowed();
                if (status.screenLocked) {
                    throw new ComputerError("computer/screen-locked", "Mac screen is locked; Layer 2 GUI control is unavailable");
                }
                if (!status.tccReady) {
                    throw new ComputerError("computer/permission-missing", "macOS Screen Recording or Accessibility TCC permission is missing");
                }
                const effectiveIdle = status.humanIdleSeconds ?? status.hidIdleSeconds;
                const hostBusy = options.skipHidYield !== true &&
                    (status.humanActive === true || effectiveIdle < this.hidYieldSeconds);
                if (!hostBusy) {
                    this.assertBotAllowed();
                    this.transition("bot_active", yielded ? "hid-idle-resumed" : "bot-action-start");
                    return {
                        owner,
                        release: releaseSlotOnce,
                    };
                }
                const elapsed = this.now() - startedAt;
                if (elapsed >= this.hidWaitTimeoutMs) {
                    throw new ComputerError("computer/host-busy", `Host user is actively using Mac (HID idle ${effectiveIdle.toFixed(1)}s < ${this.hidYieldSeconds}s); Bot yielded`, { hidIdleSeconds: effectiveIdle, waitedMs: elapsed });
                }
                if (!yielded) {
                    yielded = true;
                    this.transition("yielding", "host-hid-active");
                }
                const waitMs = Math.min(this.hidPollIntervalMs, Math.max(1, this.hidWaitTimeoutMs - elapsed));
                const ac = new AbortController();
                this.botWaitAbort = ac;
                const onExternalAbort = () => ac.abort();
                options.signal?.addEventListener("abort", onExternalAbort, { once: true });
                try {
                    await this.sleepFn(waitMs, ac.signal);
                }
                catch {
                    // Aborted by takeover, estop, disconnect, or caller signal.
                    this.assertBotAllowed();
                    if (options.signal?.aborted) {
                        throw new ComputerError("computer/unavailable", "Bot GUI action aborted while yielding");
                    }
                    throw new ComputerError("computer/host-busy", "Bot GUI action interrupted while yielding");
                }
                finally {
                    options.signal?.removeEventListener("abort", onExternalAbort);
                    if (this.botWaitAbort === ac) {
                        this.botWaitAbort = null;
                    }
                }
            }
        }
        catch (err) {
            releaseSlotOnce();
            throw err;
        }
    }
    assertBotAllowed() {
        if (this.currentMode === "human_takeover") {
            throw new ComputerError("computer/takeover-active", "Human takeover is active; Bot GUI input is suspended");
        }
        if (this.currentMode === "estop") {
            throw new ComputerError("computer/unavailable", "Emergency stop is active; release or clear estop before resuming Bot actions");
        }
    }
    /** Switch into human takeover mode (suspends Bot GUI input & enables remote input forwarding). */
    requestTakeover(actor = "admin") {
        this.takeoverActor = actor;
        this.leaseGeneration += 1;
        this.botLeaseCount = 0;
        this.activeBotOwner = null;
        this.botWaitAbort?.abort();
        this.botWaitAbort = null;
        this.rejectAllQueuedBots(new ComputerError("computer/takeover-active", "Human takeover is active; Bot GUI input is suspended"));
        this.transition("human_takeover", `takeover:${actor}`);
        return this.currentMode;
    }
    /** Release human takeover (or clear estop) back to idle. */
    releaseTakeover(actor = "admin") {
        this.takeoverActor = null;
        this.leaseGeneration += 1;
        this.botLeaseCount = 0;
        this.activeBotOwner = null;
        this.transition("idle", `release:${actor}`);
        return this.currentMode;
    }
    /** Emergency stop: abort waiting Bot loops, release modifiers, kill execs, and downgrade to read-only. */
    triggerEstop(reason = "estop") {
        this.takeoverActor = null;
        this.leaseGeneration += 1;
        this.botLeaseCount = 0;
        this.activeBotOwner = null;
        this.botWaitAbort?.abort();
        this.botWaitAbort = null;
        this.rejectAllQueuedBots(new ComputerError("computer/unavailable", "Emergency stop is active; release or clear estop before resuming Bot actions"));
        this.transition("estop", reason);
        this.emitEmergencyCleanup(reason);
        return this.currentMode;
    }
    clearEstop(reason = "estop-cleared") {
        if (this.currentMode === "estop") {
            this.transition("idle", reason);
        }
        return this.currentMode;
    }
    /** Accepts remote mouse/key upstream events ONLY when human_takeover is active. */
    canAcceptRemoteInput() {
        return this.currentMode === "human_takeover";
    }
    // MARK: - Stream Ticket Registry (30s TTL, Single-Use, Bound to Identity + authEpoch)
    pruneExpiredTickets() {
        const current = this.now();
        let removed = 0;
        for (const [sessionId, ticket] of this.pendingTickets) {
            if (current >= ticket.expiresAt) {
                this.pendingTickets.delete(sessionId);
                removed += 1;
            }
        }
        return removed;
    }
    issueStreamTicket(binding) {
        this.pruneExpiredTickets();
        if (!binding.accountId || !binding.deviceId || !binding.registrationId) {
            throw new ComputerError("computer/invalid-argument", "stream ticket requires accountId, deviceId, and registrationId");
        }
        const sessionId = binding.sessionId && binding.sessionId.trim().length > 0
            ? binding.sessionId.trim()
            : "cs_" + randomBytes(16).toString("hex");
        const ticket = randomBytes(32).toString("base64url");
        const expiresAt = this.now() + this.ticketTtlMs;
        const stored = {
            sessionId,
            ticket,
            ticketBuf: Buffer.from(ticket, "utf8"),
            expiresAt,
            accountId: binding.accountId,
            ...(binding.botId ? { botId: binding.botId } : {}),
            deviceId: binding.deviceId,
            registrationId: binding.registrationId,
            authEpoch: binding.authEpoch,
        };
        this.pendingTickets.set(sessionId, stored);
        return {
            sessionId: stored.sessionId,
            ticket: stored.ticket,
            expiresAt: stored.expiresAt,
            accountId: stored.accountId,
            ...(stored.botId ? { botId: stored.botId } : {}),
            deviceId: stored.deviceId,
            registrationId: stored.registrationId,
            authEpoch: stored.authEpoch,
        };
    }
    /**
     * Atomically verify and consume a single-use stream ticket.
     * Rejects unknown, expired, mismatched, or already-consumed tickets.
     */
    consumeStreamTicket(sessionId, ticket) {
        this.pruneExpiredTickets();
        if (!sessionId || !ticket) {
            throw new ComputerError("computer/auth-failed", "Missing sessionId or ticket");
        }
        const stored = this.pendingTickets.get(sessionId);
        if (!stored) {
            throw new ComputerError("computer/auth-failed", "Invalid, expired, or already consumed stream ticket");
        }
        // Delete immediately for strict single-use semantics (even on bad-ticket probe).
        this.pendingTickets.delete(sessionId);
        const nowMs = this.now();
        if (nowMs >= stored.expiresAt) {
            throw new ComputerError("computer/auth-failed", "Stream ticket expired");
        }
        const providedBuf = Buffer.from(ticket, "utf8");
        const match = providedBuf.length === stored.ticketBuf.length
            && timingSafeEqual(providedBuf, stored.ticketBuf);
        if (!match) {
            throw new ComputerError("computer/auth-failed", "Stream ticket mismatch");
        }
        const session = {
            sessionId: stored.sessionId,
            accountId: stored.accountId,
            ...(stored.botId ? { botId: stored.botId } : {}),
            deviceId: stored.deviceId,
            registrationId: stored.registrationId,
            authEpoch: stored.authEpoch,
            connectedAt: nowMs,
        };
        this.activeSessions.set(session.sessionId, session);
        return session;
    }
    unregisterStreamSession(sessionId) {
        this.activeSessions.delete(sessionId);
        // If the last stream disconnects during human_takeover, safely release takeover back to idle.
        if (this.activeSessions.size === 0 && this.currentMode === "human_takeover") {
            this.takeoverActor = null;
            this.transition("idle", "all-streams-closed");
        }
    }
    getActiveSessions() {
        return [...this.activeSessions.values()];
    }
    getPendingTicketCount() {
        this.pruneExpiredTickets();
        return this.pendingTickets.size;
    }
    // Ticket expiry only applies until consumption. A connected viewer can outlive its ticket.
    getStreamSessionIds() {
        this.pruneExpiredTickets();
        return [...this.pendingTickets.keys(), ...this.activeSessions.keys()];
    }
    /**
     * Revoke pending tickets and active stream sessions matching filter.
     * If `currentAuthEpoch` semantics are desired (kick any stale epoch != latest),
     * use `revokeStaleAuthEpoch()`.
     */
    revokeStreams(filter) {
        const reason = filter.reason ?? "revoked";
        const matches = (entry) => {
            if (filter.all)
                return true;
            if (filter.botId !== undefined && entry.botId !== filter.botId)
                return false;
            if (filter.sessionId !== undefined && entry.sessionId !== filter.sessionId)
                return false;
            if (filter.accountId !== undefined && entry.accountId !== filter.accountId)
                return false;
            if (filter.deviceId !== undefined && entry.deviceId !== filter.deviceId)
                return false;
            if (filter.registrationId !== undefined && entry.registrationId !== filter.registrationId)
                return false;
            if (filter.authEpoch !== undefined && !authEpochsEqual(entry.authEpoch, filter.authEpoch))
                return false;
            return (filter.botId !== undefined
                || filter.sessionId !== undefined
                || filter.accountId !== undefined
                || filter.deviceId !== undefined
                || filter.registrationId !== undefined
                || filter.authEpoch !== undefined);
        };
        for (const [sid, ticket] of this.pendingTickets) {
            if (matches(ticket)) {
                this.pendingTickets.delete(sid);
            }
        }
        const revokedSessionIds = [];
        for (const [sid, session] of this.activeSessions) {
            if (matches(session)) {
                this.activeSessions.delete(sid);
                revokedSessionIds.push(sid);
            }
        }
        if (revokedSessionIds.length > 0) {
            if (this.activeSessions.size === 0 && this.currentMode === "human_takeover") {
                this.takeoverActor = null;
                this.transition("idle", `takeover-revoked:${reason}`);
                this.emitEmergencyCleanup(`takeover-revoked:${reason}`);
            }
            this.emitRevoke(revokedSessionIds, reason);
        }
        return revokedSessionIds;
    }
    /**
     * Revoke all pending tickets and active stream sessions for an account (or all accounts)
     * whose bound authEpoch no longer equals `currentAuthEpoch`.
     */
    revokeStaleAuthEpoch(currentAuthEpoch, scope = {}) {
        const reason = scope.reason ?? "auth-epoch-changed";
        for (const [sid, ticket] of this.pendingTickets) {
            if (scope.accountId && ticket.accountId !== scope.accountId)
                continue;
            if (!authEpochsEqual(ticket.authEpoch, currentAuthEpoch)) {
                this.pendingTickets.delete(sid);
            }
        }
        const revokedSessionIds = [];
        for (const [sid, session] of this.activeSessions) {
            if (scope.accountId && session.accountId !== scope.accountId)
                continue;
            if (!authEpochsEqual(session.authEpoch, currentAuthEpoch)) {
                this.activeSessions.delete(sid);
                revokedSessionIds.push(sid);
            }
        }
        if (revokedSessionIds.length > 0) {
            if (this.activeSessions.size === 0 && this.currentMode === "human_takeover") {
                this.takeoverActor = null;
                this.transition("idle", `takeover-revoked:${reason}`);
                this.emitEmergencyCleanup(`takeover-revoked:${reason}`);
            }
            this.emitRevoke(revokedSessionIds, reason);
        }
        return revokedSessionIds;
    }
    revokeAllStreams(reason = "revoked-all") {
        return this.revokeStreams({ all: true, reason });
    }
    // MARK: - Reverse Bridge Connectivity & 15s Grace Revocation
    onBridgeConnected() {
        this.bridgeConnected = true;
        if (this.bridgeGraceTimer) {
            clearTimeout(this.bridgeGraceTimer);
            this.bridgeGraceTimer = null;
        }
    }
    onBridgeDisconnected() {
        this.bridgeConnected = false;
        this.rejectAllQueuedBots(new ComputerError("computer/unavailable", "Reverse bridge disconnected; queued Bot GUI action cancelled"));
        if (this.bridgeGraceTimer)
            return;
        this.bridgeGraceTimer = setTimeout(() => {
            this.bridgeGraceTimer = null;
            if (this.bridgeConnected)
                return;
            this.handleBridgeGraceExpired();
        }, this.bridgeDisconnectGraceMs);
        this.bridgeGraceTimer.unref?.();
    }
    handleBridgeGraceExpired() {
        const reason = "bridge-disconnected-grace-expired";
        this.botWaitAbort?.abort();
        this.botWaitAbort = null;
        this.takeoverActor = null;
        this.leaseGeneration += 1;
        this.botLeaseCount = 0;
        this.activeBotOwner = null;
        this.rejectAllQueuedBots(new ComputerError("computer/unavailable", reason));
        if (this.currentMode !== "idle") {
            this.transition("idle", reason);
        }
        this.revokeAllStreams(reason);
        this.emitEmergencyCleanup(reason);
    }
    dispose() {
        if (this.bridgeGraceTimer) {
            clearTimeout(this.bridgeGraceTimer);
            this.bridgeGraceTimer = null;
        }
        this.botWaitAbort?.abort();
        this.botWaitAbort = null;
        this.leaseGeneration += 1;
        this.botLeaseCount = 0;
        this.activeBotOwner = null;
        this.rejectAllQueuedBots(new ComputerError("computer/unavailable", "daemon-shutdown"));
        this.revokeAllStreams("daemon-shutdown");
    }
}
