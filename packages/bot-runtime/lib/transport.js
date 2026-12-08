import { randomBytes } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocket, WebSocketServer } from "ws";
import { BOT_CAP_COMPUTER, BOT_CAP_PERSONAL_SETTINGS, BOT_CAP_REASONING, BOT_CAP_SCHEDULES, BOT_CLI_CONNECTORS, BOT_DEFAULT_LIMITS, BOT_GOOGLE_CALLBACK_PATH, BOT_GOOGLE_SERVICES, BOT_MAIL_PROVIDERS, BOT_MCP_CLIENT_METADATA_PATH, BOT_MCP_OAUTH_CALLBACK_PATH, BOT_PROTOCOL_PATH, BOT_PROTOCOL_VERSION, BotError, botMainThreadId, botValueCanonicalJson, encodeBotFrame, parseBotClientFrame, toBotWireError, } from "@dsh-mobile/protocol";
import { nodeSha256Hex, } from "./admission.js";
import { TURN_NOT_DISPATCHED_ERROR_CODE } from "./ledger.js";
function rawDataToUtf8(data, maxBytes) {
    if (typeof data === "string") {
        if (Buffer.byteLength(data, "utf8") > maxBytes) {
            throw new BotError("transport/frame-too-large");
        }
        return data;
    }
    if (Buffer.isBuffer(data)) {
        if (data.length > maxBytes)
            throw new BotError("transport/frame-too-large");
        return data.toString("utf8");
    }
    if (Array.isArray(data)) {
        const total = data.reduce((sum, b) => sum + b.length, 0);
        if (total > maxBytes)
            throw new BotError("transport/frame-too-large");
        return Buffer.concat(data).toString("utf8");
    }
    const view = new Uint8Array(data);
    if (view.byteLength > maxBytes)
        throw new BotError("transport/frame-too-large");
    return Buffer.from(view).toString("utf8");
}
function isAccountOrGrantRevoke(reason) {
    return (reason === "grant_revoked" ||
        reason === "grant_disabled" ||
        reason === "account_disabled" ||
        reason === "node_revoked");
}
/**
 * `/bot/v1` WebSocket transport server (designed to sit behind a TLS reverse proxy
 * on loopback or bind ephemeral loopback ports for testing).
 */
export class BotWssServer {
    #options;
    #admission;
    #engine;
    #ledger;
    #sandbox;
    #maxFrameBytes;
    #handshakeTimeoutMs;
    #idleTimeoutMs;
    #accessCheckIntervalMs;
    #maxBufferedEvents;
    #maxRetainedTurnsPerUser;
    #now;
    #httpServer;
    #wss;
    #connections = new Set();
    #turnsById = new Map();
    #turnsByUser = new Map();
    #turnsByReqKey = new Map();
    #pendingTurnSends = new Map();
    #personalRpcs = new Map();
    #unsubscribeComputerState = null;
    #sweepTimer = null;
    #listening = false;
    #port = 0;
    #host = "127.0.0.1";
    constructor(options) {
        this.#options = options;
        this.#admission = options.admission;
        this.#engine = options.engine;
        this.#ledger = options.ledger;
        this.#sandbox = options.sandbox;
        this.#maxFrameBytes = options.maxFrameBytes ?? BOT_DEFAULT_LIMITS.maxFrameBytes;
        this.#handshakeTimeoutMs = options.handshakeTimeoutMs ?? 30_000;
        this.#idleTimeoutMs = options.idleTimeoutMs ?? BOT_DEFAULT_LIMITS.idleTimeoutMs;
        this.#accessCheckIntervalMs = options.accessCheckIntervalMs ?? 500;
        this.#maxBufferedEvents = options.maxBufferedEventsPerTurn ?? 2048;
        this.#maxRetainedTurnsPerUser = options.maxRetainedTurnsPerUser ?? 20;
        this.#now = options.now ?? (() => Date.now());
        this.#httpServer = createHttpServer((req, res) => this.handleHttpRequest(req, res));
        this.#wss = new WebSocketServer({
            noServer: true,
            maxPayload: this.#maxFrameBytes + 1024,
        });
        this.#httpServer.on("upgrade", (req, socket, head) => {
            this.handleUpgrade(req, socket, head);
        });
        if (options.computer) {
            this.#unsubscribeComputerState = options.computer.onStateChange(frame => {
                this.broadcastComputerState(frame);
            });
        }
    }
    get host() {
        return this.#host;
    }
    get port() {
        return this.#port;
    }
    get url() {
        return `ws://${this.#host}:${this.#port}${BOT_PROTOCOL_PATH}`;
    }
    get activeConnectionCount() {
        return this.#connections.size;
    }
    hasActiveUserConnection(botId, accountId) {
        for (const conn of this.#connections) {
            if (!conn.closed &&
                conn.authenticated &&
                conn.session &&
                conn.session.botId === botId &&
                conn.session.accountId === accountId &&
                conn.ws.readyState === WebSocket.OPEN) {
                return true;
            }
        }
        return false;
    }
    getActiveTurnSnapshot(botId, accountId) {
        const userKey = this.userKey(botId, accountId);
        const ids = this.#turnsByUser.get(userKey);
        if (!ids)
            return null;
        for (let i = ids.length - 1; i >= 0; i--) {
            const buf = this.#turnsById.get(ids[i]);
            if (buf && !buf.done) {
                return {
                    turnId: buf.turnId,
                    requestId: buf.requestId,
                    threadId: buf.threadId,
                    status: buf.status === "awaiting_confirmation" ? "awaiting_confirmation" : "running",
                    model: buf.model,
                    startedAt: buf.startedAt,
                    lastSeq: buf.seq,
                };
            }
        }
        return null;
    }
    async listen() {
        if (this.#listening) {
            return { host: this.#host, port: this.#port, url: this.url };
        }
        const host = this.#options.host ?? "127.0.0.1";
        const port = this.#options.port ?? 0;
        await new Promise((resolve, reject) => {
            this.#httpServer.once("error", reject);
            this.#httpServer.listen(port, host, () => {
                this.#httpServer.off("error", reject);
                resolve();
            });
        });
        const addr = this.#httpServer.address();
        if (!addr || typeof addr === "string") {
            throw new Error("Failed to determine bound BotWssServer address");
        }
        this.#host = host;
        this.#port = addr.port;
        this.#listening = true;
        this.#sweepTimer = setInterval(() => {
            void this.sweepConnections();
        }, this.#accessCheckIntervalMs);
        this.#sweepTimer.unref?.();
        return { host: this.#host, port: this.#port, url: this.url };
    }
    async close() {
        this.#unsubscribeComputerState?.();
        if (this.#sweepTimer) {
            clearInterval(this.#sweepTimer);
            this.#sweepTimer = null;
        }
        // Abort any running turns
        for (const buf of this.#turnsById.values()) {
            if (!buf.done) {
                buf.controller.abort(new BotError("turn/cancelled", "server closing"));
            }
        }
        // Close all active WS clients cleanly
        for (const conn of [...this.#connections]) {
            this.closeConnection(conn, 1001, "server shutting down");
        }
        this.#connections.clear();
        await new Promise(resolve => {
            this.#wss.close(() => resolve());
        });
        if (this.#listening) {
            this.#listening = false;
            this.#httpServer.closeAllConnections();
            await new Promise((resolve, reject) => {
                this.#httpServer.close(err => (err ? reject(err) : resolve()));
            });
        }
    }
    userKey(botId, accountId) {
        return `${botId}\0${accountId}`;
    }
    reqKey(botId, accountId, requestId) {
        return `${botId}\0${accountId}\0${requestId}`;
    }
    handleHttpRequest(req, res) {
        const pathname = (req.url ?? "").split("?")[0];
        if (req.method === "GET" && pathname === BOT_GOOGLE_CALLBACK_PATH && this.#options.google) {
            const query = req.url?.slice(BOT_GOOGLE_CALLBACK_PATH.length + 1) ?? "";
            void this.handleGoogleCallback(query, res);
            return;
        }
        if (req.method === "GET" && pathname === BOT_MCP_OAUTH_CALLBACK_PATH && this.#options.mcp) {
            const query = req.url?.slice(BOT_MCP_OAUTH_CALLBACK_PATH.length + 1) ?? "";
            void this.handleMcpCallback(query, res);
            return;
        }
        if (req.method === "GET" && pathname === BOT_MCP_CLIENT_METADATA_PATH && this.#options.mcp) {
            const doc = this.#options.mcp.clientMetadataDocument();
            if (doc) {
                res.writeHead(200, {
                    "Content-Type": "application/json; charset=utf-8",
                    "Cache-Control": "public, max-age=3600",
                });
                res.end(JSON.stringify(doc));
                return;
            }
        }
        if (req.method === "GET" && pathname === "/healthz") {
            const body = JSON.stringify({
                ok: true,
                nodeId: this.#admission.nodeId,
                protocol: BOT_PROTOCOL_VERSION,
            });
            res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
            res.end(body);
            return;
        }
        res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "not_found" }));
    }
    async handleGoogleCallback(query, res) {
        const connected = query.length <= 8192 && await this.#options.google.callback(new URLSearchParams(query)).catch(() => false);
        res.writeHead(connected ? 200 : 400, {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "no-store",
            "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
        });
        res.end(connected ? "Google 已连接，所有 Bot 均可直接使用。请返回 Cetus。" : "Google 授权未完成。请返回 Cetus 检查状态或重试。");
    }
    async handleMcpCallback(query, res) {
        const connected = query.length <= 8192 && await this.#options.mcp.oauthCallback(new URLSearchParams(query)).catch(() => false);
        res.writeHead(connected ? 200 : 400, {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "no-store",
            "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
        });
        res.end(connected ? "MCP 授权已完成，所有 Bot 均可直接使用。请返回 Cetus。" : "MCP 授权未完成。请返回 Cetus 检查状态或重试。");
    }
    handleUpgrade(req, socket, head) {
        const rawUrl = req.url ?? "";
        if (rawUrl !== BOT_PROTOCOL_PATH) {
            socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
            socket.destroy();
            return;
        }
        this.#wss.handleUpgrade(req, socket, head, ws => {
            this.attachConnection(ws);
        });
    }
    sendFrame(conn, frame, withoutSources) {
        if (conn.closed || conn.ws.readyState !== WebSocket.OPEN)
            return false;
        try {
            if (frame.t === "bot/turn/terminal" &&
                (frame.sources !== undefined || frame.connectorHints !== undefined || frame.assistantMessageId !== undefined)) {
                const { sources, connectorHints, assistantMessageId, ...plainTerminal } = frame;
                withoutSources = () => plainTerminal;
            }
            const supportsSources = conn.session?.context.turnSources === true;
            let payload = encodeBotFrame(withoutSources && !supportsSources ? withoutSources() : frame);
            if (withoutSources && supportsSources &&
                Buffer.byteLength(payload, "utf8") > Math.min(this.#maxFrameBytes, BOT_DEFAULT_LIMITS.maxFrameBytes)) {
                payload = encodeBotFrame(withoutSources());
            }
            conn.ws.send(payload);
            return true;
        }
        catch {
            return false;
        }
    }
    closeConnection(conn, code, reason) {
        if (conn.closed)
            return;
        conn.closed = true;
        this.#connections.delete(conn);
        for (const buf of this.#turnsById.values()) {
            buf.subscribers.delete(conn);
        }
        if (conn.ws.readyState === WebSocket.OPEN) {
            this.sendFrame(conn, { t: "bye", code, reason });
            try {
                conn.ws.close(code, reason.slice(0, 120));
            }
            catch {
                conn.ws.terminate();
            }
        }
        else if (conn.ws.readyState === WebSocket.CONNECTING) {
            conn.ws.terminate();
        }
    }
    attachConnection(ws) {
        const now = this.#now();
        const conn = {
            id: `conn_${randomBytes(8).toString("hex")}`,
            ws,
            handshake: this.#admission.createHandshakeSession(Boolean(this.#options.google), this.#options.cli?.advertised(), this.#options.mcp?.advertised(), this.#options.mail?.advertised(), this.#options.computer ? () => this.#options.computer.getContext() : undefined),
            connectedAt: now,
            lastActivityAt: now,
            authenticated: false,
            session: null,
            revokedSent: false,
            closed: false,
            lastSentSeqByTurn: new Map(),
        };
        this.#connections.add(conn);
        ws.on("message", (data) => {
            void this.onClientMessage(conn, data);
        });
        ws.on("close", () => {
            conn.closed = true;
            this.#connections.delete(conn);
            for (const buf of this.#turnsById.values()) {
                buf.subscribers.delete(conn);
            }
        });
        ws.on("error", () => {
            this.closeConnection(conn, 1011, "socket error");
        });
    }
    /**
     * Immediately evaluates all connected clients against current admission policy.
     * Any revoked/expired connection receives `bot/access/revoked`, has in-flight streams
     * aborted, and is closed immediately.
     */
    async enforcePolicyNow() {
        let revokedCount = 0;
        const suspendedUsers = new Set();
        for (const conn of [...this.#connections]) {
            if (!conn.authenticated || !conn.session)
                continue;
            const check = this.#admission.checkRuntimeAccess(conn.session);
            if (check.allowed)
                continue;
            revokedCount++;
            this.revokeConnection(conn, check.revokeReason, check.currentEpoch);
            if (isAccountOrGrantRevoke(check.revokeReason)) {
                const uk = this.userKey(conn.session.botId, conn.session.accountId);
                if (!suspendedUsers.has(uk)) {
                    suspendedUsers.add(uk);
                    await this.#engine.suspendAllForUser(conn.session.botId, conn.session.accountId);
                }
            }
        }
        // Also abort any active turn whose user/grant is no longer authorized even if WS disconnected
        for (const buf of this.#turnsById.values()) {
            if (buf.done)
                continue;
            const accessCheck = this.#admission.checkAccountBotAccess(buf.botId, buf.accountId);
            if (!accessCheck.allowed) {
                buf.controller.abort(new BotError("permission/denied", "access revoked during turn"));
                const uk = this.userKey(buf.botId, buf.accountId);
                if (!suspendedUsers.has(uk)) {
                    suspendedUsers.add(uk);
                    await this.#engine.suspendAllForUser(buf.botId, buf.accountId);
                }
            }
        }
        // Also close idle browser contexts belonging to revoked users or accounts losing browser permission
        for (const activeUser of this.#engine.listActiveBrowserUsers?.() ?? []) {
            const uk = this.userKey(activeUser.botId, activeUser.accountId);
            if (suspendedUsers.has(uk))
                continue;
            const browserCheck = this.#admission.checkAccountBotAccess(activeUser.botId, activeUser.accountId, "browser");
            if (!browserCheck.allowed) {
                suspendedUsers.add(uk);
                await this.#engine.suspendAllForUser(activeUser.botId, activeUser.accountId);
            }
        }
        // Enforce live policy & authEpoch against active Mac computer stream sessions and turns
        this.enforceComputerPolicyNow();
        return revokedCount;
    }
    enforceComputerPolicyNow() {
        const computer = this.#options.computer;
        if (!computer)
            return;
        const ownerId = computer.ownerAccountId;
        const fresh = this.#admission.loadFreshPolicy();
        if (!fresh.ok) {
            if (computer.getTrackedSessions().length > 0) {
                computer.revokeAllForAccount(ownerId, fresh.reason);
            }
            this.#engine.onComputerEstop?.(ownerId, `computer policy unavailable: ${fresh.reason}`);
            return;
        }
        const policy = fresh.policy;
        const ownerPolicy = this.#admission.getAccountPolicy(policy, ownerId);
        const ownerAccountDisabled = policy.subjectEpochs.some(se => se.accountId === ownerId && se.accountStatus !== "active");
        const computerAllowed = policy.nodeStatus === "enabled" &&
            policy.nodeApproval === "approved" &&
            !ownerAccountDisabled &&
            this.#admission.isComputerAuthorizedForAccount(ownerId, ownerPolicy);
        if (!computerAllowed) {
            if (computer.getTrackedSessions().length > 0) {
                computer.revokeAllForAccount(ownerId, "computer_permission_revoked");
            }
            this.#engine.onComputerEstop?.(ownerId, "computer permission revoked");
            return;
        }
        const now = this.#now();
        for (const tracked of computer.getTrackedSessions()) {
            const loginRevoked = policy.revokedLoginSessions.some(r => r.nodeId === policy.nodeId && r.loginSessionId === tracked.loginSessionId) || this.#ledger.isLoginSessionRevoked(tracked.loginSessionId, now);
            if (loginRevoked) {
                computer.revokeLoginSession(tracked.loginSessionId, tracked.accountId, "login_revoked");
                continue;
            }
            const subjectEpoch = policy.subjectEpochs.find(s => s.nodeId === policy.nodeId &&
                s.botId === tracked.botId &&
                s.accountId === tracked.accountId &&
                s.registrationId === tracked.registrationId &&
                s.deviceId === tracked.deviceId);
            if (!subjectEpoch ||
                subjectEpoch.accountStatus !== "active" ||
                subjectEpoch.registrationStatus !== "enabled" ||
                subjectEpoch.registrationApproval !== "approved") {
                computer.revokeRegistration(tracked.accountId, tracked.registrationId, "registration_revoked");
                continue;
            }
            if (subjectEpoch.authEpoch.node !== tracked.authEpoch.node ||
                subjectEpoch.authEpoch.account !== tracked.authEpoch.account ||
                subjectEpoch.authEpoch.botGrant !== tracked.authEpoch.botGrant ||
                subjectEpoch.authEpoch.registration !== tracked.authEpoch.registration) {
                computer.pushAuthEpoch({
                    authEpoch: subjectEpoch.authEpoch,
                    accountId: tracked.accountId,
                    reason: "epoch_mismatch",
                });
            }
        }
    }
    broadcastComputerState(frame) {
        const computer = this.#options.computer;
        if (!computer)
            return;
        for (const conn of [...this.#connections]) {
            if (conn.closed || !conn.authenticated || !conn.session || conn.ws.readyState !== WebSocket.OPEN) {
                continue;
            }
            const session = conn.session;
            if (session.accountId !== computer.ownerAccountId ||
                session.scope.permissions.computer !== true ||
                !session.context.negotiatedCaps.includes(BOT_CAP_COMPUTER)) {
                continue;
            }
            const check = this.#admission.checkRuntimeAccess(session);
            if (!check.allowed) {
                this.revokeConnection(conn, check.revokeReason, check.currentEpoch);
                continue;
            }
            const liveAccountPolicy = this.#admission.getAccountPolicy(check.policy, session.accountId);
            if (!this.#admission.isComputerAuthorizedForAccount(session.accountId, liveAccountPolicy)) {
                continue;
            }
            this.sendFrame(conn, frame);
        }
    }
    assertComputerRpcAccess(session, livePolicy) {
        const computer = this.#options.computer;
        if (!computer) {
            throw new BotError("capability/unavailable", "Mac computer control is not enabled on this node");
        }
        if (session.accountId !== computer.ownerAccountId) {
            throw new BotError("permission/denied", "Mac computer control is restricted to the configured admin owner");
        }
        if (!session.context.negotiatedCaps.includes(BOT_CAP_COMPUTER) || session.scope.permissions.computer !== true) {
            throw new BotError("permission/denied", "Mac computer control capability was not granted for this session");
        }
        const liveAccountPolicy = this.#admission.getAccountPolicy(livePolicy, session.accountId);
        if (!this.#admission.isComputerAuthorizedForAccount(session.accountId, liveAccountPolicy)) {
            throw new BotError("permission/denied", "Mac computer control permission has been revoked for this account");
        }
        return computer;
    }
    async drainPersonalUser(botId, accountId) {
        for (const conn of this.#connections) {
            if (conn.session?.botId === botId && conn.session.accountId === accountId) {
                this.revokeConnection(conn, "grant_revoked");
            }
        }
        const key = this.userKey(botId, accountId);
        const pending = this.#personalRpcs.get(key);
        if (pending?.size) {
            const timer = new AbortController();
            try {
                await Promise.race([
                    Promise.allSettled(pending),
                    delay(2_000, undefined, { signal: timer.signal }).then(() => { throw new BotError("turn/busy", "waiting for personal Bot requests to stop"); }),
                ]);
            }
            finally {
                timer.abort();
            }
        }
        for (const buf of this.#turnsById.values()) {
            if (buf.botId !== botId || buf.accountId !== accountId)
                continue;
            buf.controller.abort(new BotError("permission/denied", "personal Bot deleted"));
            buf.subscribers.clear();
            buf.events.length = 0;
            this.#turnsById.delete(buf.turnId);
            this.#turnsByReqKey.delete(this.reqKey(botId, accountId, buf.requestId));
        }
        this.#turnsByUser.delete(key);
    }
    revokeConnection(conn, reason, currentEpoch) {
        if (!conn.session || conn.revokedSent) {
            this.closeConnection(conn, 1008, reason);
            return;
        }
        conn.revokedSent = true;
        const frame = {
            t: "bot/access/revoked",
            nodeId: conn.session.nodeId,
            botId: conn.session.botId,
            accountId: conn.session.accountId,
            reason,
            ...(currentEpoch ? { authEpoch: currentEpoch } : {}),
            at: this.#now(),
        };
        this.sendFrame(conn, frame);
        // Abort any active turns associated with this connection/user when account/grant/policy revoked,
        // or if this specific device/login started the active turn.
        for (const buf of this.#turnsById.values()) {
            if (!buf.done &&
                buf.botId === conn.session.botId &&
                buf.accountId === conn.session.accountId &&
                (isAccountOrGrantRevoke(reason) ||
                    reason === "policy_expired" ||
                    reason === "time_untrusted" ||
                    buf.subscribers.has(conn))) {
                buf.controller.abort(new BotError("permission/denied", `access revoked: ${reason}`));
            }
        }
        // Link active revocation to the Mac computer daemon so live Tailnet streams disconnect immediately
        const computer = this.#options.computer;
        if (computer && conn.session.accountId === computer.ownerAccountId) {
            if (reason === "epoch_mismatch" && currentEpoch) {
                computer.pushAuthEpoch({ authEpoch: currentEpoch, accountId: conn.session.accountId, reason });
            }
            else if (reason === "login_revoked") {
                computer.revokeLoginSession(conn.session.loginSessionId, conn.session.accountId, reason);
            }
            else if (reason === "registration_revoked") {
                computer.revokeRegistration(conn.session.accountId, conn.session.registrationId, reason);
            }
            else {
                computer.revokeAllForAccount(conn.session.accountId, reason);
            }
        }
        this.closeConnection(conn, 1008, `revoked:${reason}`);
    }
    async sweepConnections() {
        const now = this.#now();
        for (const conn of [...this.#connections]) {
            if (conn.closed)
                continue;
            if (!conn.authenticated && now - conn.connectedAt >= this.#handshakeTimeoutMs) {
                this.sendFrame(conn, { t: "bot/rejected", code: "auth/expired", message: "handshake timeout" });
                this.closeConnection(conn, 1008, "handshake timeout");
                continue;
            }
            if (now - conn.lastActivityAt >= this.#idleTimeoutMs) {
                this.sendFrame(conn, {
                    t: "error",
                    error: new BotError("transport/idle-timeout").toWire(),
                });
                this.closeConnection(conn, 1001, "idle timeout");
                continue;
            }
        }
        await this.enforcePolicyNow();
    }
    async onClientMessage(conn, raw) {
        if (conn.closed)
            return;
        conn.lastActivityAt = this.#now();
        let text;
        let frame;
        try {
            text = rawDataToUtf8(raw, this.#maxFrameBytes);
            frame = parseBotClientFrame(text, this.#maxFrameBytes);
        }
        catch (error) {
            const wireErr = toBotWireError(error, "protocol/bad-frame");
            this.sendFrame(conn, { t: "error", error: wireErr });
            this.closeConnection(conn, 1008, wireErr.code);
            return;
        }
        if (frame.t === "ping") {
            if (conn.authenticated && conn.session) {
                const check = this.#admission.checkRuntimeAccess(conn.session);
                if (!check.allowed) {
                    this.revokeConnection(conn, check.revokeReason, check.currentEpoch);
                    return;
                }
            }
            this.sendFrame(conn, { t: "pong", at: this.#now() });
            return;
        }
        if (frame.t === "bye") {
            this.closeConnection(conn, 1000, frame.reason ?? "client bye");
            return;
        }
        if (frame.t === "bot/offer") {
            if (conn.authenticated) {
                this.sendFrame(conn, {
                    t: "error",
                    error: new BotError("protocol/bad-frame", "already authenticated").toWire(),
                });
                this.closeConnection(conn, 1008, "already authenticated");
                return;
            }
            const step = conn.handshake.handleOffer(frame);
            this.sendFrame(conn, step.frame);
            if (!step.ok) {
                this.closeConnection(conn, 1008, step.code);
            }
            return;
        }
        if (frame.t === "bot/hello") {
            if (conn.authenticated) {
                this.sendFrame(conn, {
                    t: "error",
                    error: new BotError("protocol/bad-frame", "already authenticated").toWire(),
                });
                this.closeConnection(conn, 1008, "already authenticated");
                return;
            }
            const step = conn.handshake.handleHello(frame);
            if (!step.ok) {
                this.sendFrame(conn, step.frame);
                this.closeConnection(conn, 1008, step.code);
                return;
            }
            if (step.state === "accepted") {
                // Hydrate live activeTurn snapshot from transport coordinator if any
                const liveActive = this.getActiveTurnSnapshot(step.session.botId, step.session.accountId);
                const context = liveActive
                    ? { ...step.frame.context, activeTurn: liveActive }
                    : step.frame.context;
                conn.authenticated = true;
                conn.session = { ...step.session, context };
                this.sendFrame(conn, { t: "bot/accepted", context });
            }
            return;
        }
        // RPC request requires completed mutual authentication
        if (!conn.authenticated || !conn.session) {
            this.sendFrame(conn, {
                t: "error",
                error: new BotError("protocol/not-authenticated").toWire(),
            });
            this.closeConnection(conn, 1008, "not authenticated");
            return;
        }
        const fence = this.#admission.checkRuntimeAccess(conn.session);
        if (!fence.allowed) {
            this.sendFrame(conn, {
                t: "res",
                id: frame.id,
                ok: false,
                error: new BotError(fence.code, `access denied: ${fence.revokeReason}`).toWire(),
            });
            this.revokeConnection(conn, fence.revokeReason, fence.currentEpoch);
            if (isAccountOrGrantRevoke(fence.revokeReason)) {
                void this.#engine.suspendAllForUser(conn.session.botId, conn.session.accountId);
            }
            return;
        }
        const session = conn.session;
        const request = this.handleRpc(conn, session, frame, fence.policy);
        if (session.scope.personalDefinitionRevision === undefined) {
            await request;
            return;
        }
        const key = this.userKey(session.botId, session.accountId);
        const pending = this.#personalRpcs.get(key) ?? new Set();
        this.#personalRpcs.set(key, pending);
        pending.add(request);
        try {
            await request;
        }
        finally {
            pending.delete(request);
            if (pending.size === 0)
                this.#personalRpcs.delete(key);
        }
    }
    async handleRpc(conn, session, frame, livePolicy) {
        try {
            const livePerms = this.#admission.getAccountPolicy(livePolicy, session.accountId)?.permissions;
            if (frame.method.startsWith("bot/schedule/") && (!session.scope.permissions.schedules || !livePerms?.schedules)) {
                throw new BotError("capability/unavailable", "定时任务未对该账号开放");
            }
            if (frame.method.startsWith("bot/personal/settings/") &&
                (!session.context.negotiatedCaps.includes(BOT_CAP_PERSONAL_SETTINGS) ||
                    this.#admission.getBotConfig(session.botId)?.ownerAccountId !== session.accountId)) {
                throw new BotError("permission/denied", "Bot settings require the owner and negotiated capability");
            }
            let value;
            switch (frame.method) {
                case "bot/personal/settings/get":
                    value = this.#ledger.getPersonalSettings(session.botId, session.accountId);
                    break;
                case "bot/personal/settings/set":
                    value = this.#ledger.setPersonalSettings(session.botId, session.accountId, frame.args.expectedRevision, frame.args.instructions);
                    break;
                case "bot/google/connection":
                    if (!this.#options.google || !session.context.googleConnection || !session.scope.permissions.connectors || !livePerms?.connectors) {
                        throw new BotError("capability/unavailable");
                    }
                    value = this.#options.google.request(session, frame.args);
                    break;
                case "bot/cli/connection":
                    if (!this.#options.cli || !session.context.cliConnectors || !session.scope.permissions.connectors || !livePerms?.connectors) {
                        throw new BotError("capability/unavailable");
                    }
                    value = await this.#options.cli.request(session, frame.args);
                    break;
                case "bot/mcp/connection":
                    if (!this.#options.mcp || !session.context.mcpConnections || !session.scope.permissions.connectors || !livePerms?.connectors) {
                        throw new BotError("capability/unavailable");
                    }
                    value = await this.#options.mcp.request(session, frame.args);
                    break;
                case "bot/mail/connection":
                    if (!this.#options.mail || !session.context.mailConnection || !session.scope.permissions.connectors || !livePerms?.connectors) {
                        throw new BotError("capability/unavailable");
                    }
                    value = await this.#options.mail.request(session, frame.args);
                    break;
                case "bot/turn/send":
                    value = await this.rpcTurnSend(conn, session, frame.args);
                    break;
                case "bot/turn/cancel":
                    await this.rpcTurnCancel(session, frame.args);
                    value = { cancelled: true, turnId: frame.args.turnId };
                    break;
                case "bot/turn/subscribe":
                    value = this.rpcTurnSubscribe(conn, session, frame.args);
                    break;
                case "bot/turn/status":
                    value = this.rpcTurnStatus(session, frame.args);
                    break;
                case "bot/history": {
                    if (frame.args.threadId && frame.args.threadId !== session.scope.threadId) {
                        throw new BotError("permission/denied", "cannot access another thread");
                    }
                    if (frame.args.order === "recent" && !session.context.recentHistory) {
                        throw new BotError("capability/unavailable", "recent history was not negotiated");
                    }
                    const page = await this.#engine.listHistory(session.scope, frame.args.cursor, frame.args.limit, frame.args.order);
                    const response = { t: "res", id: frame.id, ok: true, value: page };
                    const hasSources = page.items.some(item => item.sources !== undefined || item.connectorHints !== undefined);
                    this.sendFrame(conn, response, hasSources ? () => ({
                        ...response,
                        value: { ...page, items: page.items.map(({ sources, connectorHints, ...item }) => item) },
                    }) : undefined);
                    return;
                }
                case "bot/confirm/respond":
                    await this.#engine.respondConfirmation({
                        scope: session.scope,
                        confirmId: frame.args.confirmId,
                        turnId: frame.args.turnId,
                        toolCallId: frame.args.toolCallId,
                        argsDigest: frame.args.argsDigest,
                        decision: frame.args.decision,
                    });
                    value = { accepted: true, confirmId: frame.args.confirmId };
                    break;
                case "bot/model/set": {
                    const { reasoningEffort } = frame.args;
                    if (reasoningEffort !== undefined) {
                        if (!session.context.negotiatedCaps.includes(BOT_CAP_REASONING)) {
                            throw new BotError("capability/unavailable", "reasoning effort was not negotiated");
                        }
                        // A model outside the allowlist is reported by the ledger as turn/model-not-allowed.
                        if (session.scope.allowedModels.includes(frame.args.model) &&
                            !session.scope.modelReasoningEfforts?.[frame.args.model]?.includes(reasoningEffort)) {
                            throw new BotError("protocol/args-invalid", "reasoningEffort is not offered for this model");
                        }
                    }
                    const model = this.#ledger.setUserModel(session.botId, session.accountId, frame.args.model, session.scope.allowedModels, this.#now(), reasoningEffort);
                    value = reasoningEffort === undefined ? { model } : { model, reasoningEffort };
                    break;
                }
                case "bot/schedule/list":
                    value = { schedules: await this.#engine.listSchedules(session.scope) };
                    break;
                case "bot/schedule/create":
                    value = { schedule: await this.#engine.createSchedule(session.scope, frame.args) };
                    break;
                case "bot/schedule/update": {
                    const { scheduleId, ...patch } = frame.args;
                    value = { schedule: await this.#engine.updateSchedule(session.scope, scheduleId, patch) };
                    break;
                }
                case "bot/schedule/pause":
                    await this.#engine.pauseSchedule(session.scope, frame.args.scheduleId);
                    value = { scheduleId: frame.args.scheduleId, status: "paused" };
                    break;
                case "bot/schedule/delete":
                    await this.#engine.deleteSchedule(session.scope, frame.args.scheduleId);
                    value = { scheduleId: frame.args.scheduleId, deleted: true };
                    break;
                case "bot/attachment/begin": {
                    const bot = this.#admission.getBotConfig(session.botId);
                    if (!bot)
                        throw new BotError("capability/unavailable", "此 Bot 的附件处理暂不可用");
                    const supported = this.#admission.describeChatFeatures(bot, session.scope).attachmentMimeTypes;
                    if (!supported.some(mime => mime === frame.args.mimeType)) {
                        throw new BotError("attachment/mime-not-allowed", "此 Bot 无法处理该附件类型");
                    }
                    value = await this.#sandbox.beginAttachmentUpload({ botId: session.botId, accountId: session.accountId }, frame.args, this.#now());
                    break;
                }
                case "bot/attachment/chunk":
                    value = await this.#sandbox.appendAttachmentChunk({ botId: session.botId, accountId: session.accountId }, frame.args, this.#now());
                    break;
                case "bot/attachment/commit":
                    value = {
                        attachment: await this.#sandbox.commitAttachmentUpload({ botId: session.botId, accountId: session.accountId }, frame.args, this.#now()),
                    };
                    break;
                case "bot/attachment/abort":
                    await this.#sandbox.abortAttachmentUpload({ botId: session.botId, accountId: session.accountId }, frame.args);
                    value = { aborted: true, uploadId: frame.args.uploadId };
                    break;
                case "bot/deliverable/read": {
                    const fenceBeforeRead = this.#admission.checkRuntimeAccess(session);
                    if (!fenceBeforeRead.allowed) {
                        this.revokeConnection(conn, fenceBeforeRead.revokeReason, fenceBeforeRead.currentEpoch);
                        if (isAccountOrGrantRevoke(fenceBeforeRead.revokeReason)) {
                            void this.#engine.suspendAllForUser(session.botId, session.accountId);
                        }
                        throw new BotError(fenceBeforeRead.code);
                    }
                    value = await this.#sandbox.readDeliverableChunk({ botId: session.botId, accountId: session.accountId }, frame.args);
                    break;
                }
                case "bot/computer/status": {
                    const computer = this.assertComputerRpcAccess(session, livePolicy);
                    const status = await computer.getStatus();
                    const botSettings = this.#ledger.getBotComputerSettings(session.botId, session.accountId);
                    value = {
                        ...status,
                        context: {
                            ...status.context,
                            botEnabled: botSettings.enabled,
                            execPolicy: botSettings.execPolicy,
                        },
                    };
                    break;
                }
                case "bot/computer/settings/get": {
                    this.assertComputerRpcAccess(session, livePolicy);
                    value = this.#ledger.getBotComputerSettings(session.botId, session.accountId);
                    break;
                }
                case "bot/computer/settings/set": {
                    const computer = this.assertComputerRpcAccess(session, livePolicy);
                    const updated = this.#ledger.setBotComputerSettings(session.botId, session.accountId, frame.args, this.#now());
                    this.#ledger.appendAudit({
                        at: this.#now(),
                        event: "computer.settings.updated",
                        nodeId: session.nodeId,
                        botId: session.botId,
                        accountId: session.accountId,
                        subject: `enabled:${updated.enabled ? 1 : 0},policy:${updated.execPolicy}`,
                        outcome: `rev:${updated.revision}`,
                    });
                    if (!updated.enabled) {
                        computer.revokeForBot(session.botId, session.accountId, "bot_computer_disabled");
                        this.#engine.onComputerBotDisabled?.(session.botId, session.accountId);
                    }
                    value = updated;
                    break;
                }
                case "bot/computer/stream/open": {
                    const computer = this.assertComputerRpcAccess(session, livePolicy);
                    const botSettings = this.#ledger.getBotComputerSettings(session.botId, session.accountId);
                    if (!botSettings.enabled) {
                        throw new BotError("permission/denied", "Mac computer control is disabled for this Bot");
                    }
                    value = await computer.openStream({
                        accountId: session.accountId,
                        botId: session.botId,
                        deviceId: session.deviceId,
                        registrationId: session.registrationId,
                        loginSessionId: session.loginSessionId,
                        authEpoch: session.authEpoch,
                    });
                    break;
                }
                case "bot/computer/stream/close": {
                    const computer = this.assertComputerRpcAccess(session, livePolicy);
                    value = await computer.closeStream(frame.args.sessionId, session.accountId);
                    break;
                }
                case "bot/computer/control": {
                    const computer = this.assertComputerRpcAccess(session, livePolicy);
                    const botSettings = this.#ledger.getBotComputerSettings(session.botId, session.accountId);
                    if (!botSettings.enabled) {
                        throw new BotError("permission/denied", "Mac computer control is disabled for this Bot");
                    }
                    const action = frame.args.action;
                    if (action === "takeover") {
                        this.#engine.onComputerTakeover?.(session.accountId);
                        try {
                            const { result } = await computer.control(action, session.accountId);
                            value = result;
                        }
                        catch (err) {
                            if (computer.controlMode !== "human_takeover") {
                                this.#engine.onComputerRelease?.(null, session.accountId);
                            }
                            throw err;
                        }
                    }
                    else if (action === "release") {
                        const { result, observe } = await computer.control(action, session.accountId);
                        this.#engine.onComputerRelease?.(observe, session.accountId);
                        value = result;
                    }
                    else {
                        this.#engine.onComputerEstop?.(session.accountId, "computer emergency stop");
                        for (const buf of this.#turnsById.values()) {
                            if (!buf.done && buf.accountId === session.accountId) {
                                buf.controller.abort(new BotError("turn/cancelled", "computer emergency stop"));
                            }
                        }
                        const { result } = await computer.control(action, session.accountId);
                        value = result;
                    }
                    break;
                }
            }
            this.sendFrame(conn, { t: "res", id: frame.id, ok: true, value });
        }
        catch (error) {
            this.sendFrame(conn, {
                t: "res",
                id: frame.id,
                ok: false,
                error: toBotWireError(error, "internal/error"),
            });
        }
    }
    async rpcTurnSend(conn, session, args) {
        const threadId = botMainThreadId(session.botId, session.accountId);
        if (args.threadId && args.threadId !== threadId) {
            throw new BotError("permission/denied", "cannot send turn to another thread");
        }
        const argsDigest = nodeSha256Hex(Buffer.from(botValueCanonicalJson({
            text: args.text,
            threadId,
            attachments: (args.attachments ?? []).map(a => ({ id: a.attachmentId, sha256: a.sha256 })),
            modelOverride: args.modelOverride ?? null,
        }), "utf8"));
        // Dedup / attach if same requestId is already buffered in memory
        const rk = this.reqKey(session.botId, session.accountId, args.requestId);
        const existingTurnId = this.#turnsByReqKey.get(rk);
        if (existingTurnId) {
            const existingBuf = this.#turnsById.get(existingTurnId);
            if (existingBuf) {
                if (existingBuf.argsDigest !== argsDigest) {
                    throw new BotError("turn/request-id-conflict");
                }
                if (!existingBuf.done) {
                    existingBuf.subscribers.add(conn);
                    return {
                        turnId: existingBuf.turnId,
                        requestId: existingBuf.requestId,
                        threadId: existingBuf.threadId,
                        status: "in_flight",
                        attached: true,
                        lastSeq: existingBuf.seq,
                    };
                }
            }
        }
        const turnId = `turn_${randomBytes(10).toString("base64url")}`;
        const controller = new AbortController();
        const buf = {
            turnId,
            requestId: args.requestId,
            botId: session.botId,
            accountId: session.accountId,
            threadId,
            argsDigest,
            model: args.modelOverride ?? session.context.selectedModel ?? session.scope.allowedModels[0] ?? "default",
            startedAt: this.#now(),
            controller,
            subscribers: new Set([conn]),
            events: [],
            status: "running",
            seq: 0,
            firstRetainedSeq: 1,
            done: false,
        };
        const assertAccess = (require) => {
            const check = this.#admission.checkRuntimeAccess(session);
            if (!check.allowed) {
                // Trigger immediate revocation push on all affected connections for this session/user
                for (const c of [...this.#connections]) {
                    if (c.authenticated &&
                        c.session &&
                        c.session.botId === session.botId &&
                        c.session.accountId === session.accountId &&
                        (isAccountOrGrantRevoke(check.revokeReason) ||
                            check.revokeReason === "policy_expired" ||
                            check.revokeReason === "time_untrusted" ||
                            c.session.registrationId === session.registrationId)) {
                        this.revokeConnection(c, check.revokeReason, check.currentEpoch);
                    }
                }
                throw new BotError(check.code, `runtime access revoked: ${check.revokeReason}`);
            }
            const perm = require === true ? "search" : typeof require === "string" ? require : undefined;
            if (perm) {
                const accountPolicy = this.#admission.getAccountPolicy(check.policy, session.accountId);
                if (!accountPolicy || accountPolicy.status !== "enabled" || !accountPolicy.permissions[perm]) {
                    throw new BotError(perm === "computer" ? "permission/denied" : "capability/unavailable", `Capability "${perm}" is unavailable for this account`);
                }
                if (perm === "computer" && !this.#admission.isComputerAuthorizedForAccount(session.accountId, accountPolicy)) {
                    throw new BotError("permission/denied", "Computer control is restricted to the configured admin owner");
                }
            }
        };
        assertAccess();
        const google = this.#options.google;
        const cli = this.#options.cli;
        const mcp = this.#options.mcp;
        const mail = this.#options.mail;
        const showHints = session.context.turnSources === true;
        const cliConnectors = cli && session.scope.permissions.connectors
            ? BOT_CLI_CONNECTORS.filter(connector => cli.isConfigured(connector) && (showHints || cli.isEnabledForBot(session, connector)))
            : [];
        const showMailHints = Boolean(session.context.mailConnection) && showHints;
        const mailProviders = mail && session.scope.permissions.connectors
            ? BOT_MAIL_PROVIDERS.filter(provider => mail.isConfigured(provider) && (showMailHints || mail.isAvailable(session, provider)))
            : [];
        const showGoogleHints = session.context.googleConnection === true && showHints;
        const googleServices = session.scope.permissions.connectors
            ? (showGoogleHints ? BOT_GOOGLE_SERVICES : google?.availableServices(session))
            : undefined;
        const iterable = this.#engine.sendTurnStream({
            scope: session.scope,
            turnId,
            requestId: args.requestId,
            text: args.text,
            attachments: args.attachments,
            modelOverride: args.modelOverride,
            signal: controller.signal,
            assertAccess,
            ...(google && googleServices?.length ? { google: {
                    services: googleServices,
                    ...(showGoogleHints ? { isAvailable: (service) => {
                            assertAccess("connectors");
                            return google.availableServices(session).includes(service);
                        } } : {}),
                    execute: async (request, signal) => {
                        assertAccess("connectors");
                        signal.throwIfAborted();
                        if (!google.availableServices(session).includes(request.service)) {
                            throw new BotError("capability/unavailable", "Google access is unavailable for this Bot");
                        }
                        const result = await google.execute(session, request, signal);
                        signal.throwIfAborted();
                        assertAccess("connectors");
                        return result;
                    },
                } } : {}),
            ...(cli && cliConnectors.length ? {
                cli: {
                    connectors: cliConnectors,
                    isAvailable: (connector) => {
                        assertAccess("connectors");
                        return cli.isEnabledForBot(session, connector);
                    },
                    execute: async (connector, cliArgs, signal) => {
                        assertAccess("connectors");
                        signal.throwIfAborted();
                        const result = await cli.execute(session, connector, cliArgs, signal);
                        signal.throwIfAborted();
                        assertAccess("connectors");
                        return result;
                    },
                },
            } : {}),
            ...(mcp && session.scope.permissions.connectors ? {
                loadUserMcpTools: async (signal) => {
                    assertAccess("connectors");
                    return mcp.loadToolsForTurn(session, this.#ledger, signal);
                },
            } : {}),
            ...(mail && mailProviders.length ? {
                mail: {
                    providers: mailProviders,
                    isAvailable: (provider) => {
                        assertAccess("connectors");
                        return mail.isAvailable(session, provider);
                    },
                    execute: async (request, signal) => {
                        assertAccess("connectors");
                        signal.throwIfAborted();
                        const result = await mail.execute(session, request, signal);
                        signal.throwIfAborted();
                        assertAccess("connectors");
                        return result;
                    },
                },
            } : {}),
        });
        const iterator = iterable[Symbol.asyncIterator]();
        // Wait for the first event before replying so preflight errors surface directly on the RPC response.
        // Status queries can see the pending send before preflight writes an intent or registers a live buffer.
        this.#pendingTurnSends.set(rk, (this.#pendingTurnSends.get(rk) ?? 0) + 1);
        let firstStep;
        try {
            firstStep = await iterator.next();
        }
        finally {
            const remaining = this.#pendingTurnSends.get(rk) - 1;
            if (remaining > 0)
                this.#pendingTurnSends.set(rk, remaining);
            else
                this.#pendingTurnSends.delete(rk);
        }
        if (firstStep.done) {
            throw new BotError("turn/failed", "turn stream ended without events");
        }
        const firstEvent = firstStep.value;
        if (firstEvent.type === "terminal") {
            await iterator.return?.();
            // Idempotent replay of an already settled turn from ledger
            return {
                turnId: firstEvent.turnId,
                requestId: firstEvent.requestId,
                threadId: firstEvent.threadId,
                status: firstEvent.status,
                replayed: true,
                ...(firstEvent.usage ? { usage: firstEvent.usage } : {}),
            };
        }
        // Register active turn buffer and retain bounded per-user history
        const liveBuf = firstEvent.type === "started"
            ? { ...buf, model: firstEvent.model, startedAt: firstEvent.startedAt }
            : buf;
        this.registerTurnBuffer(liveBuf);
        // Pump first event and remaining stream in background (detached from WS disconnect)
        void this.pumpTurnStream(liveBuf, firstEvent, iterator, session);
        return {
            turnId: liveBuf.turnId,
            requestId: liveBuf.requestId,
            threadId: liveBuf.threadId,
            status: "started",
            model: liveBuf.model,
        };
    }
    registerTurnBuffer(buf) {
        this.#turnsById.set(buf.turnId, buf);
        const rk = this.reqKey(buf.botId, buf.accountId, buf.requestId);
        this.#turnsByReqKey.set(rk, buf.turnId);
        const uk = this.userKey(buf.botId, buf.accountId);
        const list = this.#turnsByUser.get(uk) ?? [];
        list.push(buf.turnId);
        while (list.length > this.#maxRetainedTurnsPerUser) {
            const oldestId = list.shift();
            if (oldestId) {
                const old = this.#turnsById.get(oldestId);
                if (old && old.done) {
                    this.#turnsById.delete(oldestId);
                    this.#turnsByReqKey.delete(this.reqKey(old.botId, old.accountId, old.requestId));
                }
            }
        }
        this.#turnsByUser.set(uk, list);
    }
    emitTurnEvent(buf, event) {
        const seq = ++buf.seq;
        let frame;
        switch (event.type) {
            case "started":
                buf.status = "running";
                frame = {
                    t: "bot/turn/started",
                    turnId: event.turnId,
                    requestId: event.requestId,
                    threadId: event.threadId,
                    seq,
                    model: event.model,
                    startedAt: event.startedAt,
                };
                break;
            case "delta":
                frame = {
                    t: "bot/turn/delta",
                    turnId: event.turnId,
                    threadId: event.threadId,
                    seq,
                    kind: event.kind,
                    delta: event.delta,
                    at: event.at,
                };
                break;
            case "tool_progress":
                frame = {
                    t: "bot/tool/progress",
                    turnId: event.turnId,
                    threadId: event.threadId,
                    seq,
                    toolCallId: event.toolCallId,
                    toolName: event.toolName,
                    phase: event.phase,
                    ...(event.summary !== undefined ? { summary: event.summary } : {}),
                    ...(event.deliverableIds !== undefined ? { deliverableIds: event.deliverableIds } : {}),
                    at: event.at,
                };
                break;
            case "confirm_request":
                buf.status = "awaiting_confirmation";
                frame = {
                    t: "bot/confirm/request",
                    turnId: event.turnId,
                    threadId: event.threadId,
                    seq,
                    confirmation: event.confirmation,
                };
                break;
            case "confirm_closed":
                buf.status = "running";
                frame = {
                    t: "bot/confirm/closed",
                    confirmId: event.confirmId,
                    turnId: event.turnId,
                    threadId: event.threadId,
                    seq,
                    reason: event.reason,
                    at: event.at,
                };
                break;
            case "terminal":
                buf.status = "done";
                buf.done = true;
                frame = {
                    t: "bot/turn/terminal",
                    turnId: event.turnId,
                    requestId: event.requestId,
                    threadId: event.threadId,
                    seq,
                    status: event.status,
                    ...(event.text !== undefined ? { text: event.text } : {}),
                    ...(event.assistantMessageId !== undefined ? { assistantMessageId: event.assistantMessageId } : {}),
                    ...(event.sources !== undefined ? { sources: event.sources } : {}),
                    ...(event.connectorHints !== undefined ? { connectorHints: event.connectorHints } : {}),
                    ...(event.usage !== undefined ? { usage: event.usage } : {}),
                    ...(event.deliverables !== undefined ? { deliverables: event.deliverables } : {}),
                    ...(event.error !== undefined ? { error: event.error } : {}),
                    finishedAt: event.finishedAt,
                };
                break;
        }
        buf.events.push({ seq, frame });
        while (buf.events.length > this.#maxBufferedEvents) {
            buf.events.shift();
            buf.firstRetainedSeq = buf.events[0]?.seq ?? seq;
        }
        for (const sub of [...buf.subscribers]) {
            if (sub.closed || !sub.session) {
                buf.subscribers.delete(sub);
                continue;
            }
            const check = this.#admission.checkRuntimeAccess(sub.session);
            if (!check.allowed) {
                this.revokeConnection(sub, check.revokeReason, check.currentEpoch);
                buf.subscribers.delete(sub);
                continue;
            }
            const lastSent = sub.lastSentSeqByTurn.get(buf.turnId) ?? 0;
            if (seq > lastSent) {
                this.sendFrame(sub, frame);
                sub.lastSentSeqByTurn.set(buf.turnId, seq);
            }
        }
        if (event.type === "terminal") {
            this.#options.onTurnTerminal?.({
                botId: buf.botId,
                accountId: buf.accountId,
                threadId: buf.threadId,
                turnId: event.turnId,
                status: event.status,
                at: event.finishedAt,
                hasActiveConnection: this.hasActiveUserConnection(buf.botId, buf.accountId),
            });
        }
        else if (event.type === "confirm_request") {
            this.#options.onConfirmRequest?.({
                botId: buf.botId,
                accountId: buf.accountId,
                threadId: buf.threadId,
                turnId: event.turnId,
                confirmId: event.confirmation.confirmId,
                expiresAt: event.confirmation.expiresAt,
                at: event.confirmation.createdAt,
                hasActiveConnection: this.hasActiveUserConnection(buf.botId, buf.accountId),
            });
        }
        else if (event.type === "confirm_closed") {
            this.#options.onConfirmClosed?.({
                botId: buf.botId,
                accountId: buf.accountId,
                threadId: buf.threadId,
                turnId: event.turnId,
                confirmId: event.confirmId,
                at: event.at,
            });
        }
    }
    async pumpTurnStream(buf, firstEvent, iterator, _session) {
        // Allow RPC `res` frame to flush before pushing `bot/turn/started`
        await new Promise(resolve => setImmediate(resolve));
        try {
            this.emitTurnEvent(buf, firstEvent);
            while (true) {
                const next = await iterator.next();
                if (next.done)
                    break;
                this.emitTurnEvent(buf, next.value);
            }
        }
        catch (error) {
            if (!buf.done) {
                this.emitTurnEvent(buf, {
                    type: "terminal",
                    turnId: buf.turnId,
                    requestId: buf.requestId,
                    threadId: buf.threadId,
                    status: "failed",
                    error: toBotWireError(error, "turn/failed"),
                    finishedAt: this.#now(),
                });
            }
        }
        finally {
            buf.done = true;
            buf.status = "done";
        }
    }
    rpcTurnStatus(session, args) {
        if (!session.context.turnStatus) {
            throw new BotError("capability/unavailable", "turn status was not negotiated");
        }
        const { requestId, threadId } = args;
        if (threadId !== session.scope.threadId) {
            throw new BotError("permission/denied", "cannot access another thread");
        }
        const record = this.#ledger.getTurnByRequestId(session.botId, session.accountId, requestId);
        if (record) {
            if (record.threadId !== threadId)
                return { requestId, status: "unknown" };
            const { turnId, status, errorCode } = record;
            if (status === "intent" || status === "dispatched")
                return { requestId, turnId, status: "running" };
            if (status === "incomplete" && errorCode === TURN_NOT_DISPATCHED_ERROR_CODE) {
                return { requestId, turnId, status: "not_dispatched" };
            }
            return { requestId, turnId, status };
        }
        const key = this.reqKey(session.botId, session.accountId, requestId);
        const liveTurnId = this.#turnsByReqKey.get(key);
        const liveTurn = liveTurnId ? this.#turnsById.get(liveTurnId) : undefined;
        if (liveTurn?.threadId === threadId && !liveTurn.done) {
            return { requestId, turnId: liveTurn.turnId, status: "running" };
        }
        return { requestId, status: this.#pendingTurnSends.has(key) ? "running" : "unknown" };
    }
    async rpcTurnCancel(session, args) {
        const buf = this.#turnsById.get(args.turnId);
        if (buf) {
            if (buf.botId !== session.botId || buf.accountId !== session.accountId) {
                throw new BotError("permission/denied", "cannot cancel another user's turn");
            }
            buf.controller.abort(new BotError("turn/cancelled", args.reason ?? "cancelled by user"));
        }
        await this.#engine.cancelTurn(session.scope, args.turnId, args.reason);
    }
    rpcTurnSubscribe(conn, session, args) {
        const expectedThread = botMainThreadId(session.botId, session.accountId);
        if (args.threadId && args.threadId !== expectedThread) {
            throw new BotError("permission/denied", "cannot subscribe to another thread");
        }
        let target;
        if (args.turnId) {
            const candidate = this.#turnsById.get(args.turnId);
            if (candidate) {
                if (candidate.botId !== session.botId || candidate.accountId !== session.accountId) {
                    throw new BotError("permission/denied", "cannot subscribe to another user's turn");
                }
                target = candidate;
            }
        }
        else {
            const ids = this.#turnsByUser.get(this.userKey(session.botId, session.accountId));
            if (ids && ids.length > 0) {
                target = this.#turnsById.get(ids[ids.length - 1]);
            }
        }
        const pendingConfirmations = this.#ledger.listPendingConfirmations(session.botId, session.accountId, this.#now());
        if (!target) {
            return {
                subscribed: true,
                turnId: null,
                active: false,
                replayed: 0,
                gap: false,
                lastSeq: 0,
                activeTurn: null,
                pendingConfirmations,
            };
        }
        const afterSeq = args.afterSeq ?? 0;
        const gap = target.events.length > 0 && afterSeq < target.firstRetainedSeq - 1;
        let replayed = 0;
        if (!gap) {
            // Queue replay frames right after RPC response flushes (or immediately)
            const toReplay = target.events.filter(e => e.seq > afterSeq);
            replayed = toReplay.length;
            if (toReplay.length > 0) {
                const lastSeq = toReplay[toReplay.length - 1].seq;
                conn.lastSentSeqByTurn.set(target.turnId, lastSeq);
                setImmediate(() => {
                    for (const item of toReplay) {
                        if (conn.closed)
                            break;
                        const check = this.#admission.checkRuntimeAccess(session);
                        if (!check.allowed) {
                            this.revokeConnection(conn, check.revokeReason, check.currentEpoch);
                            break;
                        }
                        this.sendFrame(conn, item.frame);
                    }
                });
            }
        }
        if (!target.done) {
            target.subscribers.add(conn);
        }
        return {
            subscribed: true,
            turnId: target.turnId,
            active: !target.done,
            replayed,
            gap,
            lastSeq: target.seq,
            activeTurn: this.getActiveTurnSnapshot(session.botId, session.accountId),
            pendingConfirmations,
        };
    }
}
