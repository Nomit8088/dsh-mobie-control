/**
 * DSH session adapter: maps mobile/v1 session methods onto
 * ctx.sessionController, owns per-connection follow subscriptions and forwards
 * raw durable events + assistant frames without changing seq/type
 * (docs/protocol.md §5–§6).
 */
import { BridgeError, toWireError, makeAssistantFrame, makeEventFrame, makeSubEnd, } from "@dsh-mobile/protocol";
function requestSignal(ms) {
    return AbortSignal.timeout(ms);
}
/** Bounds for bridge-owned settlement-evidence follows (see watchInternal). */
const INTERNAL_WATCH_TTL_MS = 10 * 60_000;
const MAX_INTERNAL_WATCHES = 16;
const KNOWN_SESSION_CODES = new Set([
    "session/not-found",
    "session/agent-busy",
    "session/attachment-invalid",
    "session/create-failed",
    "session/fork-failed",
    "session/rename-failed",
    "session/stop-failed",
    "session/history-unavailable",
    "session/projection-unsupported",
]);
export function mapUpstreamError(error) {
    if (error instanceof BridgeError)
        return error;
    const candidate = error;
    const message = typeof candidate?.message === "string" ? candidate.message : String(error);
    if (candidate?.name === "ApiSessionNotFound")
        return new BridgeError("session/not-found", message);
    if (typeof candidate?.code === "string") {
        if (KNOWN_SESSION_CODES.has(candidate.code))
            return new BridgeError(candidate.code, message);
        if (candidate.code === "session/writer-held")
            return new BridgeError("session/agent-busy", message);
        if (candidate.code.startsWith("session/"))
            return new BridgeError("internal/upstream-error", candidate.code + ": " + message);
    }
    return new BridgeError("internal/upstream-error", message);
}
/**
 * Create-specific mapping: the Workspace verbs a create can fail through must
 * stay distinguishable on the phone (protocol §5.9.3), because each one needs a
 * different user action — refresh workspaces, fix host config, or nothing.
 */
export function mapCreateError(error) {
    const candidate = error;
    const message = typeof candidate?.message === "string" ? candidate.message : String(error);
    switch (candidate?.code) {
        case "workspace/not-found":
            return new BridgeError("workspace/not-found", message, asDetails(candidate.details));
        case "session/workspace-attach-failed":
            // The session exists but was not accounted: the phone must be able to say
            // "created, but it landed in Ungrouped" instead of "create failed".
            return new BridgeError("workspace/attach-failed", message, asDetails(candidate.details));
        case "gateway/bad-request":
            return new BridgeError("protocol/args-invalid", message);
        default:
            return mapUpstreamError(error);
    }
}
function asDetails(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
}
/**
 * Map one host SessionSummary row to the mobile/v1 projection. Only the title
 * is kept from the official projection block: the full projection hints make a
 * 70-session list exceed the 1 MiB bridge->mobile frame budget.
 */
export function mapSessionSummary(row, workspaceId) {
    const rawProjections = row.projections;
    const title = rawProjections?.values?.title;
    const projections = rawProjections === undefined
        ? undefined
        : {
            kind: rawProjections.kind === "sequenced" ? "sequenced" : "cached",
            asOfSeq: typeof rawProjections.asOfSeq === "number" ? rawProjections.asOfSeq : 0,
            values: typeof title === "string" ? { title } : {},
        };
    return {
        sessionId: String(row.sessionId),
        ...(typeof title === "string" ? { title } : {}),
        ...(typeof row.running === "boolean" ? { running: row.running } : {}),
        ...(typeof row.blank === "boolean" ? { blank: row.blank } : {}),
        ...(typeof row.updatedAt === "number" ? { updatedAt: row.updatedAt } : {}),
        ...(typeof row.parentSessionId === "string" ? { parentSessionId: row.parentSessionId } : {}),
        ...(row.origin === undefined ? {} : { origin: row.origin }),
        ...(typeof row.cwd === "string" ? { cwd: row.cwd } : {}),
        ...(typeof row.agentAvailable === "boolean" ? { agentAvailable: row.agentAvailable } : {}),
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(projections === undefined ? {} : { projections: projections }),
    };
}
/** Recursively cap long string leaves so one event frame stays under the wire limit. */
export function truncateEventLeaves(event, maxString = 128 * 1024) {
    let truncated = false;
    const visit = (value) => {
        if (typeof value === "string") {
            if (value.length > maxString) {
                truncated = true;
                return value.slice(0, maxString) + "…[truncated]";
            }
            return value;
        }
        if (Array.isArray(value))
            return value.map(visit);
        if (typeof value === "object" && value !== null) {
            const out = {};
            for (const [key, child] of Object.entries(value))
                out[key] = visit(child);
            return out;
        }
        return value;
    };
    return { event: visit(event), truncated };
}
export class SessionService {
    controller;
    options;
    subscriptions = new Map();
    subscriptionCounter = 0;
    inFlightPrompts = new Map();
    recentPrompts = new Map();
    /** Bridge-owned follow streams used only for settlement evidence (§7.5). */
    internalWatches = new Map();
    constructor(controller, options = {}) {
        this.controller = controller;
        this.options = options;
    }
    get maxMessages() {
        return this.options.maxMessages;
    }
    get timeoutMs() {
        return this.options.requestTimeoutMs ?? 15_000;
    }
    /** Sessions hidden from the phone: archived plus subagent children (protocol §5.8.2). */
    isVisible(summary) {
        if (summary.origin === "subagent")
            return false;
        const archived = this.options.archivedSessionIds?.();
        if (archived !== undefined && archived.includes(summary.sessionId))
            return false;
        return true;
    }
    mapVisible(row) {
        const summary = mapSessionSummary(row, this.options.workspaceOwnership?.().get(String(row.sessionId)));
        return this.isVisible(summary) ? summary : undefined;
    }
    async list() {
        try {
            const value = await this.controller.list({}, requestSignal(this.timeoutMs));
            const items = [];
            for (const row of value.items ?? []) {
                const mapped = this.mapVisible(row);
                if (mapped !== undefined)
                    items.push(mapped);
            }
            return { items };
        }
        catch (error) {
            throw mapUpstreamError(error);
        }
    }
    /** Visible sessions only — the source for `workspace/list` counts (§5.8.1). */
    async listVisible() {
        return (await this.list()).items;
    }
    async search(args) {
        try {
            const value = await this.controller.search({ query: args.query }, requestSignal(this.timeoutMs));
            const items = [];
            for (const item of value.items ?? []) {
                const mapped = this.mapVisible(item);
                if (mapped !== undefined)
                    items.push(mapped);
            }
            return { items, hasMore: value.hasMore };
        }
        catch (error) {
            throw mapUpstreamError(error);
        }
    }
    async create(args) {
        if (args.workspaceId !== undefined && args.cwd !== undefined) {
            // Official create rejects both (implementation-facts.md §L3); fail locally
            // so the phone gets protocol/args-invalid instead of a gateway/bad-request.
            throw new BridgeError("protocol/args-invalid", "workspaceId and cwd are mutually exclusive");
        }
        try {
            const request = {};
            if (args.workspaceId !== undefined)
                request.workspaceId = args.workspaceId;
            if (args.cwd !== undefined)
                request.cwd = args.cwd;
            if (args.agentPreset !== undefined)
                request.agentPreset = args.agentPreset;
            const value = await this.controller.create(request);
            return {
                sessionId: value.sessionId,
                ...(value.agentPreset === undefined ? {} : { agentPreset: value.agentPreset }),
                ...(args.workspaceId === undefined ? {} : { workspaceId: args.workspaceId }),
            };
        }
        catch (error) {
            throw mapCreateError(error);
        }
    }
    async rename(args) {
        try {
            return await this.controller.rename({ sessionId: args.sessionId, title: args.title });
        }
        catch (error) {
            throw mapUpstreamError(error);
        }
    }
    async fork(args) {
        try {
            const request = { sessionId: args.sessionId };
            if (args.atSeq !== undefined)
                request.atSeq = args.atSeq;
            if (args.allowMigration !== undefined)
                request.allowMigration = args.allowMigration;
            return await this.controller.fork(request);
        }
        catch (error) {
            throw mapUpstreamError(error);
        }
    }
    async page(args) {
        try {
            const request = {
                address: { kind: "session", sessionId: args.sessionId },
                throughSeq: args.throughSeq,
            };
            if (args.beforeSeq !== undefined)
                request.beforeSeq = args.beforeSeq;
            if (args.maxMessages !== undefined)
                request.maxMessages = args.maxMessages;
            if (args.turnWindow !== undefined)
                request.turnWindow = args.turnWindow;
            const value = await this.controller.page(request, requestSignal(this.timeoutMs));
            return { records: [...value.records], hasMore: value.hasMore };
        }
        catch (error) {
            throw mapUpstreamError(error);
        }
    }
    async projections(args) {
        try {
            return await this.controller.projections({ sessionId: args.sessionId }, requestSignal(this.timeoutMs));
        }
        catch (error) {
            throw mapUpstreamError(error);
        }
    }
    /** Prompt with bridge-side in-flight coalescing keyed by (sessionId, requestId). */
    async prompt(args) {
        const key = args.sessionId + "\u0000" + args.requestId;
        const contentHash = JSON.stringify({ mode: args.mode, content: args.content, clientTimeZone: args.clientTimeZone ?? null });
        const recent = this.recentPrompts.get(key);
        if (recent !== undefined) {
            if (recent.expiresAt <= Date.now()) {
                this.recentPrompts.delete(key);
            }
            else {
                if (recent.contentHash !== contentHash)
                    throw new BridgeError("session/request-id-conflict");
                return { accepted: true, duplicate: true };
            }
        }
        const existing = this.inFlightPrompts.get(key);
        if (existing !== undefined) {
            if (existing.contentHash !== contentHash)
                throw new BridgeError("session/request-id-conflict");
            await existing.promise;
            return { accepted: true, duplicate: true };
        }
        const promise = this.controller.prompt({
            requestId: args.requestId,
            sessionId: args.sessionId,
            mode: args.mode,
            content: args.content,
            ...(args.clientTimeZone === undefined ? {} : { clientTimeZone: args.clientTimeZone }),
        }, requestSignal(60_000));
        this.inFlightPrompts.set(key, { contentHash, promise });
        try {
            const value = await promise;
            void value;
            // Keep a short accepted-idempotency window so a retry with different
            // content cannot slip past DSH's accepted-message dedupe by requestId.
            this.recentPrompts.set(key, { contentHash, expiresAt: Date.now() + 60_000 });
            if (this.recentPrompts.size > 2000) {
                const first = this.recentPrompts.keys().next().value;
                if (first !== undefined)
                    this.recentPrompts.delete(first);
            }
            return { accepted: true };
        }
        catch (error) {
            throw mapUpstreamError(error);
        }
        finally {
            if (this.inFlightPrompts.get(key)?.promise === promise)
                this.inFlightPrompts.delete(key);
        }
    }
    async cancel(args) {
        try {
            const value = this.controller.cancel({ sessionId: args.sessionId });
            return value.accepted === true ? { accepted: true } : { accepted: true };
        }
        catch (error) {
            throw mapUpstreamError(error);
        }
    }
    async resolveAgent(sessionId) {
        try {
            const result = await this.controller.resolveAgent(sessionId);
            if ("agent" in result)
                return result.agent;
            throw new BridgeError("session/not-found", result.error.message ?? "agent unavailable");
        }
        catch (error) {
            throw mapUpstreamError(error);
        }
    }
    /** Open a follow stream; resolves with the opening snapshot and then pumps frames. */
    async subscribe(conn, args) {
        const abort = new AbortController();
        const request = {
            address: { kind: "session", sessionId: args.sessionId },
            assistantStream: args.assistantStream !== false,
        };
        const maxMessages = args.maxMessages ?? this.maxMessages;
        if (maxMessages !== undefined)
            request.maxMessages = maxMessages;
        if (args.turnWindow !== undefined)
            request.turnWindow = args.turnWindow;
        let iterator;
        let first;
        try {
            iterator = this.controller.follow(request, abort.signal)[Symbol.asyncIterator]();
            first = await withTimeout(iterator.next(), this.timeoutMs, "session/subscribe snapshot");
        }
        catch (error) {
            throw mapUpstreamError(error);
        }
        if (first.done === true || typeof first.value !== "object" || first.value === null) {
            throw new BridgeError("session/history-unavailable", "follow stream ended before its snapshot");
        }
        const frame = first.value;
        if (frame.type !== "snapshot")
            throw new BridgeError("internal/upstream-error", "follow stream did not open with a snapshot");
        this.subscriptionCounter += 1;
        const subId = "s" + this.subscriptionCounter + "_" + Math.random().toString(36).slice(2, 8);
        const snapshot = {
            header: frame.header,
            cursor: Number(frame.cursor ?? 0),
            records: (frame.records ?? []),
            hasMore: Boolean(frame.hasMore),
            projections: (frame.projections ?? {}),
            ...(frame.assistantStream === undefined ? {} : { assistantStream: frame.assistantStream }),
        };
        const subscription = { subId, conn, sessionId: args.sessionId, abort, lastSeq: snapshot.cursor, iterator };
        this.subscriptions.set(subId, subscription);
        // The opening res frame must reach the phone before any event/assistant frame.
        setImmediate(() => {
            void this.pump(subscription);
        });
        return { subId, snapshot };
    }
    async pump(subscription) {
        try {
            while (!subscription.abort.signal.aborted) {
                const next = await subscription.iterator.next();
                if (next.done === true) {
                    this.sendSubEnd(subscription, "unsubscribed");
                    break;
                }
                const frame = next.value;
                if (frame.type === "event") {
                    const event = frame.event;
                    if (typeof event?.seq === "number") {
                        if (subscription.lastSeq !== null && event.seq !== subscription.lastSeq + 1) {
                            this.sendSubEnd(subscription, "resync-required");
                            break;
                        }
                        subscription.lastSeq = event.seq;
                    }
                    this.options.onSessionEvent?.(subscription.sessionId, event);
                    const truncated = truncateEventLeaves(event);
                    const eventFrame = makeEventFrame({
                        subId: subscription.subId,
                        sessionId: subscription.sessionId,
                        seq: typeof event.seq === "number" ? event.seq : -1,
                        event: truncated.event,
                        ...(truncated.truncated ? { truncated: true } : {}),
                    });
                    if (!subscription.conn.send(eventFrame)) {
                        subscription.abort.abort();
                        break;
                    }
                }
                else if (frame.type === "assistant-stream") {
                    const assistantFrame = makeAssistantFrame({
                        subId: subscription.subId,
                        sessionId: subscription.sessionId,
                        frame: frame.frame,
                    });
                    if (!subscription.conn.send(assistantFrame)) {
                        subscription.abort.abort();
                        break;
                    }
                }
            }
        }
        catch (error) {
            if (!subscription.abort.signal.aborted) {
                const wire = toWireError(mapUpstreamError(error));
                subscription.conn.send(makeSubEnd({ subId: subscription.subId, reason: "error", message: wire.message }));
            }
        }
        finally {
            this.subscriptions.delete(subscription.subId);
        }
    }
    sendSubEnd(subscription, reason) {
        if (subscription.conn.send(makeSubEnd({ subId: subscription.subId, reason }))) {
            // Keep the pump exiting; the client re-subscribes.
        }
    }
    unsubscribe(connId, subId) {
        const subscription = this.subscriptions.get(subId);
        if (subscription === undefined || subscription.conn.id !== connId)
            throw new BridgeError("stream/unknown-subscription");
        subscription.abort.abort();
        this.subscriptions.delete(subId);
        subscription.conn.send(makeSubEnd({ subId, reason: "unsubscribed" }));
        return {};
    }
    /**
     * Forward one session's durable events to the bridge itself, with no phone
     * subscriber attached. Settlement evidence (`approval/decided`, `tool/result`,
     * user-question replies) lives in the session log, so a desktop-side answer is
     * only observable when somebody is following that session (protocol §7.5).
     *
     * Idempotent and self-limiting: at most `MAX_INTERNAL_WATCHES` sessions are
     * followed, each for `INTERNAL_WATCH_TTL_MS`, and the sink drops every frame
     * after feeding `onSessionEvent`.
     */
    async watchInternal(sessionId) {
        const existing = this.internalWatches.get(sessionId);
        if (existing !== undefined) {
            existing.expiresAt = Date.now() + INTERNAL_WATCH_TTL_MS;
            return;
        }
        if (this.internalWatches.size >= MAX_INTERNAL_WATCHES) {
            // Evict the watch closest to expiry rather than refusing: the newest
            // pending is the one the user is about to act on.
            let oldestKey;
            let oldest = Number.POSITIVE_INFINITY;
            for (const [key, watch] of this.internalWatches) {
                if (watch.expiresAt < oldest) {
                    oldest = watch.expiresAt;
                    oldestKey = key;
                }
            }
            if (oldestKey !== undefined)
                this.stopInternalWatch(oldestKey);
        }
        const abort = new AbortController();
        const sink = {
            id: "internal:" + sessionId,
            send: () => true,
        };
        this.internalWatches.set(sessionId, { abort, expiresAt: Date.now() + INTERNAL_WATCH_TTL_MS });
        try {
            await this.subscribe(sink, { sessionId, assistantStream: false, maxMessages: 1 });
        }
        catch (error) {
            this.internalWatches.delete(sessionId);
            throw mapUpstreamError(error);
        }
    }
    stopInternalWatch(sessionId) {
        const watch = this.internalWatches.get(sessionId);
        if (watch === undefined)
            return;
        watch.abort.abort();
        this.internalWatches.delete(sessionId);
        for (const [subId, subscription] of [...this.subscriptions]) {
            if (subscription.conn.id === "internal:" + sessionId) {
                subscription.abort.abort();
                this.subscriptions.delete(subId);
            }
        }
    }
    /** Drop expired internal watches (called by the bridge maintenance timer). */
    maintainInternalWatches() {
        const now = Date.now();
        for (const [sessionId, watch] of [...this.internalWatches]) {
            if (watch.expiresAt <= now)
                this.stopInternalWatch(sessionId);
        }
    }
    closeConnection(connId) {
        for (const subscription of [...this.subscriptions.values()]) {
            if (subscription.conn.id !== connId)
                continue;
            subscription.abort.abort();
            this.subscriptions.delete(subscription.subId);
        }
    }
    /** Current open subscription ids (diagnostics/tests). */
    activeSubscriptionIds() {
        return [...this.subscriptions.keys()];
    }
}
function withTimeout(promise, ms, label) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new BridgeError("internal/upstream-timeout", label)), ms);
        promise.then((value) => {
            clearTimeout(timer);
            resolve(value);
        }, (error) => {
            clearTimeout(timer);
            reject(error);
        });
    });
}
