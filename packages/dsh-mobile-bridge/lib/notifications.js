/**
 * Host-wide live append observer. Source contract verified against current
 * dsh-session/lib/types/index.d.ts (`session/event`) and types.d.ts (header,
 * TurnEndReasonMap): restored seeds do not publish; only committed live appends
 * enter here. No session scan/follow or Agent activation is needed.
 */
import { randomBytes } from "node:crypto";
import { BridgeError, CAP_NOTIFICATION_SUBSCRIBE } from "@dsh-mobile/protocol";
import { hostPushEventId } from "./push.js";
function row(value) { return value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined; }
function integer(value) { return typeof value === "number" && Number.isSafeInteger(value) && value >= 0; }
function outcome(reason) {
    switch (reason.kind) {
        case "completed": return "succeeded";
        case "blocked":
        case "max-tokens": return "failed";
        case "error": return "error";
        case "aborted": return row(reason.reason)?.kind === "user" ? "cancelled" : "interrupted";
        default: return "unknown";
    }
}
export class NotificationService {
    sequence = 0;
    ring = [];
    subscribers = new Map();
    scopedConnections = new Map();
    scopedRecipients = new Map();
    seen = new WeakMap();
    stopped = false;
    capacity;
    options;
    constructor(options) {
        this.options = options;
        this.capacity = Math.max(1, Math.min(256, options.capacity ?? 256));
    }
    cursor() { return { hostBootId: this.options.hostBootId, seq: this.sequence }; }
    usesScopedNotifications(connection) {
        return this.options.isScoped?.(connection) ?? this.options.authorizeSession !== undefined;
    }
    mayRead(connection, sessionId) {
        try {
            return this.options.authorizeSession?.(connection, sessionId) === true;
        }
        catch {
            return false;
        }
    }
    sessionVersion(state, sessionId) {
        try {
            if (state.recipient)
                return state.recipient.sessionVersion(sessionId);
            const connection = state.connections.values().next().value;
            return connection && this.mayRead(connection, sessionId) ? "connection" : null;
        }
        catch {
            return null;
        }
    }
    subscribeScoped(connection, args) {
        if (this.stopped || !this.options.authorize(connection))
            throw new BridgeError("protocol/not-authenticated");
        const recipient = this.options.scopedRecipient?.(connection);
        if (this.options.scopedRecipient && !recipient)
            throw new BridgeError("protocol/not-authenticated");
        let state = recipient ? this.scopedRecipients.get(recipient.key) : this.scopedConnections.get(connection.id);
        if (this.scopedConnections.get(connection.id) !== state)
            this.unsubscribe(connection.id);
        if (!state) {
            state = { boot: randomBytes(24).toString("base64url"), sequence: 0, floor: 0, ring: [], connections: new Map() };
            if (recipient)
                this.scopedRecipients.set(recipient.key, state);
        }
        if (recipient)
            state.recipient = recipient;
        state.connections.set(connection.id, connection);
        this.scopedConnections.set(connection.id, state);
        state.ring = state.ring.filter(({ event, sessionVersion }) => this.sessionVersion(state, event.sessionId) === sessionVersion);
        const cursor = { hostBootId: state.boot, seq: state.sequence }, prior = args.cursor;
        const reset = prior === undefined || prior.hostBootId !== state.boot || prior.seq > state.sequence || prior.seq < state.floor;
        const events = reset ? [] : state.ring.flatMap(({ event }) => event.cursor.seq > prior.seq && this.mayRead(connection, event.sessionId) ? [event] : []);
        return { cursor, events, reset };
    }
    subscribe(connection, args) {
        if (this.usesScopedNotifications(connection))
            return this.subscribeScoped(connection, args);
        const current = this.cursor(), prior = args.cursor;
        const earliest = this.ring[0]?.cursor.seq ?? current.seq + 1;
        const reset = prior === undefined || prior.hostBootId !== current.hostBootId || prior.seq > current.seq || prior.seq < earliest - 1;
        const events = reset ? [] : this.ring.filter(event => event.cursor.seq > prior.seq);
        this.subscribers.set(connection.id, connection);
        return { cursor: current, events, reset };
    }
    unsubscribe(id, forgetReplay = false) {
        this.subscribers.delete(id);
        const state = this.scopedConnections.get(id);
        this.scopedConnections.delete(id);
        if (!state)
            return;
        state.connections.delete(id);
        if (forgetReplay && state.recipient && state.connections.size === 0)
            this.scopedRecipients.delete(state.recipient.key);
    }
    removeFromReplay(state, sessionId) {
        state.ring = state.ring.filter(({ event }) => event.sessionId !== sessionId);
    }
    retireSession(connectionId, sessionId) {
        const state = this.scopedConnections.get(connectionId);
        if (state)
            this.removeFromReplay(state, sessionId);
    }
    retireRecipientSession(accountId, sessionId) {
        for (const state of this.scopedRecipients.values()) {
            if (state.recipient?.accountId === accountId)
                this.removeFromReplay(state, sessionId);
        }
    }
    retireDeletedSession(sessionId) {
        for (let i = this.ring.length - 1; i >= 0; --i) {
            if (this.ring[i].sessionId === sessionId)
                this.ring.splice(i, 1);
        }
        for (const state of new Set([...this.scopedRecipients.values(), ...this.scopedConnections.values()])) {
            this.removeFromReplay(state, sessionId);
        }
    }
    dispose() {
        this.stopped = true;
        this.subscribers.clear();
        this.scopedConnections.clear();
        this.scopedRecipients.clear();
        this.ring.length = 0;
    }
    publishScoped(state, notification) {
        const version = this.sessionVersion(state, notification.sessionId);
        if (version === null)
            return;
        const cursor = { hostBootId: state.boot, seq: ++state.sequence };
        const event = { ...notification, id: state.boot + ":" + cursor.seq, cursor };
        state.ring.push({ event, sessionVersion: version });
        if (state.ring.length > this.capacity)
            state.floor = state.ring.shift().event.cursor.seq;
        for (const connection of state.connections.values()) {
            if (!connection.negotiatedCapabilities?.includes(CAP_NOTIFICATION_SUBSCRIBE) || !this.options.authorize(connection)) {
                this.unsubscribe(connection.id);
                continue;
            }
            if (this.mayRead(connection, notification.sessionId) && !connection.send({ t: "notification/event", event }))
                this.unsubscribe(connection.id);
        }
    }
    onSessionEvent(input, raw) {
        if (this.stopped)
            return;
        const session = row(input), event = row(raw), header = row(session?.header);
        if (!session || !header || typeof session.id !== "string" || !session.id || header.id !== session.id || header.origin === "subagent" || (typeof header.delegationDepth === "number" && header.delegationDepth > 0))
            return;
        if (event?.type !== "turn/end" || !integer(event.seq) || !integer(event.time))
            return;
        // firstLiveSeq is an explicit in-process restore cut, not a guessed time.
        if (integer(session.firstLiveSeq) && event.seq < session.firstLiveSeq)
            return;
        if ((this.seen.get(session) ?? -1) >= event.seq)
            return;
        const data = row(event.data), reason = row(data?.reason);
        if (!data || !integer(data.turn) || !reason || typeof reason.kind !== "string" || !reason.kind || reason.kind.length > 128)
            return;
        // These are synthetic repair/fork closers, never live loop completion.
        if (reason.kind === "interrupted" || reason.kind === "forked")
            return;
        this.seen.set(session, event.seq);
        const cursor = { hostBootId: this.options.hostBootId, seq: ++this.sequence };
        const workspaceId = this.options.workspaceIdForSession?.(session.id);
        const pushEventId = this.options.hostId && hostPushEventId(this.options.hostId, "session/turn-ended", session.id, event.seq);
        const notification = {
            id: this.options.hostBootId + ":" + cursor.seq, cursor, kind: "session/turn-ended", sessionId: session.id,
            turn: data.turn, seq: event.seq, at: event.time, outcome: outcome(reason), reason: reason.kind,
            ...(workspaceId === undefined ? {} : { workspaceId }),
            ...(pushEventId ? { pushEventId } : {}),
        };
        this.options.onLiveTurn?.(notification);
        this.ring.push(notification);
        if (this.ring.length > this.capacity)
            this.ring.shift();
        for (const connection of this.subscribers.values()) {
            if (!connection.negotiatedCapabilities?.includes(CAP_NOTIFICATION_SUBSCRIBE) || !this.options.authorize(connection)) {
                this.unsubscribe(connection.id);
                continue;
            }
            if (!connection.send({ t: "notification/event", event: notification }))
                this.unsubscribe(connection.id);
        }
        for (const state of new Set(this.scopedConnections.values())) {
            if (!state.recipient)
                this.publishScoped(state, notification);
        }
        for (const state of this.scopedRecipients.values())
            this.publishScoped(state, notification);
    }
}
