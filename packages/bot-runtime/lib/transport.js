import { detectMemorySecret } from "./memory-guard.js";
import { RouteOptions } from "./route-options.js";
import { replyReadLabels } from "./reply-action-read.js";
import { CoordService } from "./coord-service.js";
import { WorkConnection, WORK_RECHECK } from "./work-query.js";
import { OriginalWork } from "./work-original.js";
import { deliverableWorkSource } from "./work-deliverables.js";
import { ToolTraces } from "./tool-trace.js";
import { PrivateService, privateApprovalEnabled, privateRecordsEnabled, replyActionsEnabled, reviewRoutingEnabled } from "./private-service.js";
import { DispatchConfigService, dispatchConfigEnabled, dispatchReceiptsEnabled } from "./dispatch-config-service.js";
import { dispatchOwnerKey } from "./dispatch-config-ledger.js";
import { projectDispatchReceiptText } from "./dispatch-receipt-text.js";
import { BOT_CAP_DISPATCH_CONFIG, BOT_CAP_BROWSER, BOT_CAP_WORK_ENTRY, BOT_CAP_GITLAB_PROJECT_READ, parseBotCoordResult, parseBotWorkEntryResult, BOT_CAP_TOOL_TRACE, acceptsBotToolTrace, isOwnedBotThreadId, isBotInternalTool, BOT_CAP_PRIVATE_REVISE, BOT_CAP_DISPATCH_PLAN, BOT_DISPATCH_LOOKUP_NAMESPACES, isBotDispatchConfigMethod, isBotDispatchPlanMethod, parseBotDispatchLookupArgs, parseDispatchRecordsTasks, BOT_CAP_PRIVATE_LEGACY_LIVE, BOT_CAP_ROUTE_OPTIONS, isBotRouteRpcMethod, parseBotRouteRpcArgs, BOT_CAP_CHAT_FOLLOW, BOT_CHAT_FOLLOW_CHANGED, BOT_CAP_COORD_PLAN, BOT_COORD_TOPICS_CHANGED, BOT_COORD_TOPICS_RESET, BOT_THREAD_MAX_PER_BOT, isBotCoordMethod, isBotCoordTopicId, parseBotCoordRpcArgs, BOT_CAP_TASKS, BOT_CAP_TASKS_VIEW, BOT_CAP_TASK_FILES, BOT_CAP_TASK_INTERACTIONS, BOT_CAP_TASK_QUEUE, BOT_CAP_TASK_REFUSAL, BOT_CAP_TASK_BIND_REFUSAL, BOT_CAP_TASK_ANCHORS, BOT_CAP_TASK_COMMAND_READ, BOT_CAP_TASKS_EXECUTE, isTaskExecuteRpcMethod, isTaskFileRpcMethod, isTaskQueueRpcMethod, isTaskRpcMethod, isTaskViewRpcMethod, parseBotTaskPendingResponse, } from "@dsh-mobile/protocol";
import { randomBytes } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { WebSocket, WebSocketServer } from "ws";
import { BOT_CAP_AUTO_REVIEW, BOT_CAP_COMPUTER, BOT_CAP_CONNECTOR_ACCESS, BOT_CAP_MODEL_OPTIONS, BOT_CAP_MANAGED_SKILLS, BOT_CAP_MANAGED_SKILLS_DISPATCH, BOT_CAP_PERSONAL_SETTINGS, BOT_CAP_REASONING, BOT_CAP_SCHEDULES, BOT_CAP_THREAD_SUGGEST, BOT_CLI_CONNECTORS, BOT_DEFAULT_LIMITS, BOT_GROUP_PUSH_MAX_ACCOUNTS, BOT_CAP_GROUPS, BOT_SHARED_GROUP_ANCHOR, botAuthEpochsEqual, isAccountId, isBotGroupRpcMethod, isBotKnowledgeRpcMethod, isBotKnowledgeHubRpcMethod, isBotPrivateMethod, isBotSpaceRpcMethod, makeBotGroupPushEventId, makeBotPushEventId, isBotPersonalAvatar, BOT_GOOGLE_CALLBACK_PATH, BOT_GOOGLE_SERVICES, BOT_MAIL_PROVIDERS, BOT_MCP_CLIENT_METADATA_PATH, BOT_MCP_OAUTH_CALLBACK_PATH, BOT_PROTOCOL_PATH, BOT_PROTOCOL_VERSION, BotError, botMainThreadId, botValueCanonicalJson, checkBotPersonalLegacyInstructions, encodeBotFrame, parseBotClientFrame, toBotWireError, } from "@dsh-mobile/protocol";
import { nodeSha256Hex, } from "./admission.js";
import { appConnectorAccessForSession } from "./app-connector-access.js";
import { isDshWriteTool } from "./capabilities/dsh-dispatch.js";
import { isCet079ConnectorWriteTool } from "./capabilities/google-writes.js";
import { DEFAULT_BOT_MEMORY_CONFIG } from "./config.js";
import { GroupOrchestrator, resolveGroupExecutionPrivacy } from "./engine/group-orchestrator.js";
import { managedReads } from "./read-provider.js";
import { TURN_NOT_DISPATCHED_ERROR_CODE } from "./ledger.js";
import { scopeDenied } from "./space-scope.js";
/** P6 Notion authorization callback, served only when the node knowledge service is wired. */
const BOT_NOTION_OAUTH_CALLBACK_PATH = "/oauth/notion/callback";
/** P6 Notion authorization start: binds the browser with an HttpOnly cookie, then redirects. */
const BOT_NOTION_OAUTH_START_PATH = "/oauth/notion/start";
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
/**
 * Curated, user-facing managed task RPC messages that may pass through wire sanitization (R2 N-10).
 * Every other `BotError` message on the task RPC path is replaced by its code's default text.
 */
const TASK_RPC_SAFE_MESSAGES = new Set([
    "任务完整载荷超出编码限制或包含不支持的字段",
]);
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
/** App-visible projection of execute results. Internal proof digests and channel facts never cross the wire. */
export function projectTaskExecuteValue(method, value, flags) {
    const result = value;
    if (!result || typeof result !== "object")
        return value;
    const receipt = method === "bot/task/queue/submit" ? result.receipt : result;
    if (receipt && "refusal" in receipt) {
        const { refusalDigest: _proof, refusal, ...legacy } = receipt;
        const visible = flags.taskRefusalSupported ? { ...legacy, refusal } : legacy;
        value = method === "bot/task/queue/submit" ? { ...result, receipt: visible } : visible;
    }
    if ((method === "bot/task/send" || method === "bot/task/status") && "bindRefusal" in result) {
        const { bindRefusal, ...legacy } = result;
        const proof = bindRefusal;
        const visible = flags.bindRefusalSupported && proof && proof.phase === "cancelled"
            && proof.requestId === legacy.requestId
            && (proof.refusal === "busy" || proof.refusal === "unverified")
            && Number.isSafeInteger(proof.sourceSeq) && proof.sourceSeq > 0;
        value = visible ? { ...legacy, bindRefusal: { refusal: proof.refusal, sourceSeq: proof.sourceSeq } } : legacy;
    }
    return value;
}
export class BotWssServer {
    #options;
    #admission;
    #engine;
    #ledger;
    #coord;
    #dispatchConfig;
    #privateService;
    #restoredPreviews = new WeakMap();
    #sandbox;
    #groups;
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
    #privateRpcs = new Set();
    #unsubscribeComputerState = null;
    #sweepTimer = null;
    #requests = 0;
    #closing = false;
    get hasActiveWork() {
        return this.#requests > 0 || this.#privateService.hasActiveWork || this.#dispatchConfig?.hasActiveWork
            || this.#coord?.hasActiveWork || this.#options.dshDispatch?.hasActiveOperation;
    }
    async track(work) {
        this.#requests++;
        try {
            await work;
        }
        finally {
            this.#requests--;
        }
    }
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
        this.#accessCheckIntervalMs = Math.min(options.accessCheckIntervalMs ?? 500, 1_000);
        this.#maxBufferedEvents = options.maxBufferedEventsPerTurn ?? 2048;
        this.#maxRetainedTurnsPerUser = options.maxRetainedTurnsPerUser ?? 20;
        this.#now = options.now ?? (() => Date.now());
        this.#dispatchConfig = options.dispatchConfig;
        this.#privateService = new PrivateService(options, {
            peers: this.#connections,
            send: (peer, frame) => this.sendFrame(peer, frame),
            visible: (session, owner, turnId) => this.turnVisible(session, { ...owner, turnId }),
            coord: () => this.#coord,
            dispatchConfig: () => this.#dispatchConfig,
        });
        if (options.dshDispatch && typeof this.#admission.coordEnabled === "function" && this.#ledger.coord) {
            this.#coord = new CoordService(this.#ledger, this.#admission, options.dshDispatch, this.#now, (s, threadId, id) => this.#engine.readTaskText?.({ ...s.scope, threadId }, id) ?? null, options.coordPublisher ?? (() => undefined), (scope, turn, message) => this.#engine.readDispatchOriginMessage?.(scope, turn, message) ?? null);
            this.#coord.onArchived = (owner, id) => {
                for (const peer of this.topicReaders(undefined, owner, id))
                    this.resetTopics(peer);
            };
            this.#coord.followTasks = (session, threadId) => this.#dispatchConfig?.tasksForFollow(session, threadId);
            this.#coord.onFollowChanged = (session, revision, threadId, sender) => {
                for (const peer of this.#connections) {
                    const other = peer.session;
                    if (peer === sender || peer.closed || !peer.coordWatch || !other?.context.chatFollow || other.groupScope
                        || !other.context.negotiatedCaps.includes(BOT_CAP_CHAT_FOLLOW) || other.nodeId !== session.nodeId
                        || other.accountId !== session.accountId || other.botId !== session.botId || threadId && peer.coordWatch !== threadId)
                        continue;
                    try {
                        if (!this.#coord || !this.#admission.checkRuntimeAccess(other).allowed)
                            continue;
                        this.#coord.view(other, peer.coordWatch);
                        this.sendFrame(peer, { t: "bot/coord/changed", goalId: BOT_CHAT_FOLLOW_CHANGED, revision, lastSeq: 0 });
                    }
                    catch { /* A revoked viewer receives no preference metadata. */ }
                }
            };
            this.#ledger.coord.onChange = (row, lastSeq) => {
                this.#privateService.invalidate(row, true);
                for (const conn of this.#connections) {
                    const s = conn.session;
                    if (!s?.context.coordView || conn.closed || !conn.coordWatch || s.accountId !== row.accountId || s.botId !== row.botId)
                        continue;
                    const across = conn.coordWatch !== row.threadId;
                    if (across && (!s.context.coordTopics || !this.#admission.checkRuntimeAccess(s).allowed))
                        continue;
                    try {
                        this.#ledger.coord.items(this.#coord.view(s, row.threadId), row.goalId);
                        if (across)
                            this.sendFrame(conn, { t: "bot/coord/changed", goalId: BOT_COORD_TOPICS_CHANGED, revision: 0, lastSeq: 0 });
                        else
                            this.sendFrame(conn, { t: "bot/coord/changed", goalId: row.goalId, revision: lastSeq, lastSeq });
                    }
                    catch { /* No metadata for revoked targets. */ }
                }
            };
        }
        const memory = options.groupMemoryConfig ?? DEFAULT_BOT_MEMORY_CONFIG;
        this.#ledger.groups.reconcileActiveChains(this.#now());
        this.#groups = new GroupOrchestrator({
            store: this.#ledger.groups, engine: this.#engine, now: this.#now,
            hotWindowTokens: memory.hotWindowTokens, hotMaxMessages: memory.hotMaxMessages,
            memoryBudgetTokens: memory.pinnedBudgetTokens, memoryRecallTopK: memory.recallTopK,
            assertAnchor: session => this.assertGroupActor(session),
            assertGroupAccess: (viewer, group) => {
                if (!this.isGroupViewer(viewer, group))
                    throw new BotError("group/forbidden");
            },
            resolveSpeaker: (anchor, group, botId) => this.isGroupViewer(anchor, group) ? this.resolveGroupSpeaker(anchor, group, botId) : null,
            assertSpeaker: (speaker, require) => this.assertGroupActor(speaker.actor, require),
            routingCapabilities: async ({ actor }) => {
                const livePermissions = this.assertGroupActor(actor);
                const statuses = await this.#options.connectorStatusRegistry?.collect({ session: actor, livePermissions, scene: "personal_group" }) ?? [];
                return [...actor.scope.capabilityPacks, ...statuses.filter(item => item.status === "connected").map(item => item.label)];
            },
            turnTools: async ({ actor }, signal, assertAccess) => {
                signal.throwIfAborted();
                const permissions = this.assertGroupActor(actor);
                return actor.groupScope ? {} : this.resolveTurnTools(actor, assertAccess, permissions, "personal_group");
            },
            confirmationVisible: (actor, card) => !isDshWriteTool(card.toolName) || this.canSeeDshHost(actor, card.argsPreview.hostId),
            broadcast: (group, frame) => this.broadcastGroupFrame(group, frame),
        });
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
    get listening() { return this.#httpServer.listening; }
    get hasActiveChat() {
        if (this.#groups.hasActiveChain || this.#pendingTurnSends.size)
            return true;
        for (const turn of this.#turnsById.values())
            if (!turn.done)
                return true;
        return false;
    }
    getActiveGroupAccountIds(groupId) {
        const accounts = [];
        for (const conn of this.#connections) {
            if (!conn.closed &&
                conn.authenticated &&
                conn.session &&
                conn.ws.readyState === WebSocket.OPEN &&
                (conn.groupWatches.has(groupId) || conn.session.groupScope?.groupId === groupId)) {
                const accountId = conn.session.accountId;
                if (isAccountId(accountId) && !accounts.includes(accountId)) {
                    accounts.push(accountId);
                    if (accounts.length >= BOT_GROUP_PUSH_MAX_ACCOUNTS)
                        break;
                }
            }
        }
        return accounts;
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
        this.#privateService.tick();
        this.#sweepTimer = setInterval(() => {
            if (this.#closing)
                return;
            const accepting = this.#options.canStartWork?.() !== false;
            if (accepting || this.#connections.size)
                void this.track(this.sweepConnections());
            if (accepting)
                this.#coord?.tick(this.#connections);
            if (accepting)
                this.#dispatchConfig?.tick(this.#connections);
            this.#privateService.tick();
        }, this.#accessCheckIntervalMs);
        this.#sweepTimer.unref?.();
        return { host: this.#host, port: this.#port, url: this.url };
    }
    async close() {
        this.#closing = true;
        await this.#privateService.close();
        await this.#coord?.close();
        this.#unsubscribeComputerState?.();
        const groupsClosed = this.#groups.close();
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
        // Let interrupted writes record their last proven state before closing SQLite.
        await Promise.allSettled(this.#privateRpcs);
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
        await groupsClosed;
    }
    userKey(botId, accountId) {
        return `${botId}\0${accountId}`;
    }
    reqKey(botId, accountId, requestId) {
        return `${botId}\0${accountId}\0${requestId}`;
    }
    handleHttpRequest(req, res) {
        const pathname = (req.url ?? "").split("?")[0];
        if (pathname !== "/healthz" && this.#options.canStartWork?.() === false) {
            res.writeHead(503).end();
            return;
        }
        if (req.method === "GET" && pathname === BOT_GOOGLE_CALLBACK_PATH && this.#options.google) {
            const query = req.url?.slice(BOT_GOOGLE_CALLBACK_PATH.length + 1) ?? "";
            void this.track(this.handleGoogleCallback(query, res));
            return;
        }
        if (req.method === "GET" && pathname === BOT_MCP_OAUTH_CALLBACK_PATH && this.#options.mcp) {
            const query = req.url?.slice(BOT_MCP_OAUTH_CALLBACK_PATH.length + 1) ?? "";
            void this.track(this.handleMcpCallback(query, res));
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
        if (req.method === "GET" && pathname === BOT_NOTION_OAUTH_START_PATH && this.#options.spaces?.knowledge?.handleOAuthStart) {
            void this.track(this.handleNotionStart(req.url ?? "", res));
            return;
        }
        if (req.method === "GET" && pathname === BOT_NOTION_OAUTH_CALLBACK_PATH && this.#options.spaces?.knowledge?.handleOAuthCallback) {
            const cookie = req.headers.cookie;
            void this.track(this.handleNotionCallback(req.url ?? "", typeof cookie === "string" ? cookie : undefined, res));
            return;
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
    async handleNotionStart(rawUrl, res) {
        let result;
        try {
            if (rawUrl.length > 8192)
                throw new Error("start url too long");
            result = await this.#options.spaces.knowledge.handleOAuthStart(new URL(rawUrl, "http://localhost"));
        }
        catch {
            result = undefined;
        }
        const status = result && Number.isSafeInteger(result.status) && result.status >= 200 && result.status < 600 ? result.status : 400;
        res.writeHead(status, result?.headers ?? {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
        });
        res.end(result ? result.html ?? "" : "Notion 授权未开始。请返回 Cetus 重试。");
    }
    async handleNotionCallback(rawUrl, cookie, res) {
        let result;
        try {
            if (rawUrl.length > 8192)
                throw new Error("callback too long");
            result = await this.#options.spaces.knowledge.handleOAuthCallback(new URL(rawUrl, "http://localhost"), cookie === undefined ? {} : { cookie });
        }
        catch {
            result = { status: 400, html: "<!doctype html><meta charset=\"utf-8\"><p>Notion 授权未完成。请返回 Cetus 检查状态或重试。</p>" };
        }
        const status = Number.isSafeInteger(result.status) && result.status >= 200 && result.status < 600 ? result.status : 500;
        // The knowledge service's own headers are written as given; the defaults only cover a failed call.
        res.writeHead(status, result.headers ?? {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
        });
        res.end(typeof result.html === "string" ? result.html : "");
    }
    handleUpgrade(req, socket, head) {
        if (this.#options.canStartWork?.() === false) {
            socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
            return;
        }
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
    canSeeDshHost(session, hostId) {
        return !!session && this.#options.dshDispatch?.canSee(session, hostId) === true;
    }
    /** Broadcast CET-055 task state change strictly to sockets owning the same (node, account, bot). */
    broadcastDispatchTaskChanged(intent) {
        for (const conn of this.#connections) {
            const s = conn.session;
            if (conn.closed || !s || !dispatchConfigEnabled(s))
                continue;
            if (!this.#admission.checkRuntimeAccess(s).allowed)
                continue;
            if (nodeSha256Hex(Buffer.from(JSON.stringify([s.nodeId, s.accountId, s.botId]))) !== intent.owner)
                continue;
            this.sendFrame(conn, {
                t: "bot/private/changed",
                schemaVersion: 1,
                threadId: intent.topic.threadId,
                kind: "task",
                id: intent.attemptId,
                revision: intent.revision,
            });
        }
    }
    broadcastDispatchPreview(notice) {
        for (const conn of this.#connections) {
            const s = conn.session;
            if (conn.closed || !s || !dispatchConfigEnabled(s))
                continue;
            if (!this.#admission.checkRuntimeAccess(s).allowed)
                continue;
            if (dispatchOwnerKey({ nodeId: s.nodeId, accountId: s.accountId, botId: s.botId }) !== notice.ownerKey)
                continue;
            if (this.#dispatchConfig?.latestPendingPreview(s, { threadId: notice.threadId })?.previewId !== notice.previewId)
                continue;
            this.sendFrame(conn, {
                t: "bot/private/changed",
                schemaVersion: 1,
                threadId: notice.threadId,
                kind: "preview",
                id: notice.previewId,
                revision: notice.originRevision,
                originRef: notice.originRef,
            });
        }
    }
    canSeeConfirmation(conn, turnId) {
        const owner = this.#turnsById.get(turnId)?.routeConnectionId;
        return !owner || (owner === conn.id && conn.route?.sourceMessageId === `user:${turnId}`);
    }
    sendFrame(conn, frame, fallbackFrame) {
        if (conn.closed || conn.ws.readyState !== WebSocket.OPEN)
            return false;
        try {
            const supportsSources = conn.session?.context.turnSources === true;
            const supportsMemory = conn.session?.context.memory?.enabled === true;
            const supportsThreadSuggest = conn.session?.context.negotiatedCaps.includes(BOT_CAP_THREAD_SUGGEST) === true;
            let effectiveFrame = frame;
            let fallback = fallbackFrame;
            if (frame.t === "bot/tool/progress" && frame.toolName === "bot_resolve_execution_target"
                && (conn.session?.context.routeOptions !== true || !this.#options.dshDispatch?.usable(conn.session)
                    || (frame.phase === "progress" && frame.toolCallId !== conn.route?.intentId))) {
                effectiveFrame = { ...frame, toolName: "tool", toolCallId: "tool" };
            }
            if (frame.t === "bot/confirm/request" && conn.session) {
                effectiveFrame = { ...frame, confirmation: this.confirmationFor(conn.session, frame.confirmation) };
            }
            if (frame.t === "bot/confirm/request" && isDshWriteTool(frame.confirmation.toolName)
                && (!this.canSeeConfirmation(conn, frame.turnId) || !this.canSeeDshHost(conn.session, frame.confirmation.argsPreview.hostId))) {
                effectiveFrame = { t: "bot/tool/progress", turnId: frame.turnId, threadId: frame.threadId,
                    seq: frame.seq, toolCallId: frame.confirmation.toolCallId, toolName: "tool", phase: "failed", at: frame.confirmation.createdAt };
            }
            if (frame.t === "bot/turn/started" && frame.space !== undefined
                && !(conn.session && this.#options.spaces?.negotiated(conn.session))) {
                const { space: _space, ...plainStarted } = frame;
                effectiveFrame = plainStarted;
            }
            if (frame.t === "bot/turn/terminal") {
                const hasSourceMeta = frame.sources !== undefined ||
                    frame.connectorHints !== undefined ||
                    frame.assistantMessageId !== undefined;
                const hasMemoryEvents = frame.memoryEvents !== undefined;
                if (hasSourceMeta || hasMemoryEvents || frame.dshDispatches !== undefined || frame.threadSuggestion !== undefined) {
                    const { sources, connectorHints, assistantMessageId, memoryEvents, dshDispatches, threadSuggestion, ...plainTerminal } = frame;
                    if (assistantMessageId?.startsWith('work:'))
                        plainTerminal.text = conn.work?.restore(assistantMessageId) ?? WORK_RECHECK;
                    const visibleDispatches = dshDispatches?.filter(receipt => this.canSeeDshHost(conn.session, receipt.hostId));
                    effectiveFrame = {
                        ...plainTerminal,
                        ...(supportsSources && sources !== undefined ? { sources } : {}),
                        ...(supportsSources && connectorHints !== undefined ? { connectorHints } : {}),
                        ...((supportsSources || (conn.session && privateRecordsEnabled(conn.session))) && assistantMessageId !== undefined ? { assistantMessageId } : {}),
                        ...(supportsMemory && memoryEvents !== undefined ? { memoryEvents } : {}),
                        ...(visibleDispatches?.length ? { dshDispatches: visibleDispatches } : {}),
                        ...(supportsThreadSuggest && threadSuggestion !== undefined ? { threadSuggestion } : {}),
                    };
                    fallback = () => plainTerminal;
                }
            }
            let payload = encodeBotFrame(effectiveFrame);
            if (fallback &&
                Buffer.byteLength(payload, "utf8") > Math.min(this.#maxFrameBytes, BOT_DEFAULT_LIMITS.maxFrameBytes)) {
                payload = encodeBotFrame(fallback());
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
        conn.closedSignal.abort(new BotError("turn/cancelled"));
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
            handshake: this.#admission.createHandshakeSession(Boolean(this.#options.google), this.#options.cli?.advertised(), this.#options.mcp?.advertised(), this.#options.mail?.advertised(), this.#options.computer ? () => this.#options.computer.getContext() : undefined, Boolean(this.#options.connectorAccess)),
            connectedAt: now,
            lastActivityAt: now,
            authenticated: false,
            session: null,
            revokedSent: false,
            closed: false,
            lastSentSeqByTurn: new Map(),
            groupWatches: new Map(),
            closedSignal: new AbortController(),
        };
        this.#connections.add(conn);
        conn.closedSignal.signal.addEventListener('abort', () => {
            conn.traces?.clear();
            conn.work?.close();
        }, { once: true });
        conn.closedSignal.signal.addEventListener("abort", () => this.#ledger.replyActions?.disconnect(conn.id), { once: true });
        ws.on("message", (data) => {
            void this.track(this.onClientMessage(conn, data));
        });
        ws.on("close", () => {
            conn.closed = true;
            conn.closedSignal.abort(new BotError("turn/cancelled"));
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
        this.#groups.enforcePolicy();
        this.refreshGroupWatches();
        let revokedCount = 0;
        const suspensions = new Map();
        const suspend = (botId, accountId) => {
            suspensions.set(this.userKey(botId, accountId), { botId, accountId });
        };
        for (const conn of [...this.#connections]) {
            if (!conn.authenticated || !conn.session)
                continue;
            const check = this.#admission.checkRuntimeAccess(conn.session);
            if (check.allowed) {
                conn.traces?.sweep();
                try {
                    conn.work?.check(true);
                }
                catch {
                    delete conn.work;
                }
                if (conn.session.context.coordTopics)
                    this.checkTopicGrant(conn, conn.session);
                continue;
            }
            revokedCount++;
            this.revokeConnection(conn, check.revokeReason, check.currentEpoch);
            if (!conn.session.groupScope && isAccountOrGrantRevoke(check.revokeReason)) {
                suspend(conn.session.botId, conn.session.accountId);
            }
        }
        this.#engine.enforceSpaceGrants?.();
        // Also abort any active turn whose user/grant is no longer authorized even if WS disconnected
        for (const buf of this.#turnsById.values()) {
            if (buf.done)
                continue;
            const accessCheck = this.#admission.checkAccountBotAccess(buf.botId, buf.accountId);
            if (!accessCheck.allowed) {
                buf.controller.abort(new BotError("permission/denied", "access revoked during turn"));
                suspend(buf.botId, buf.accountId);
            }
        }
        // Also close idle browser contexts belonging to revoked users or accounts losing browser permission
        for (const activeUser of this.#engine.listActiveBrowserUsers?.() ?? []) {
            const uk = this.userKey(activeUser.botId, activeUser.accountId);
            if (suspensions.has(uk))
                continue;
            const browserCheck = this.#admission.checkAccountBotAccess(activeUser.botId, activeUser.accountId, "browser");
            if (!browserCheck.allowed) {
                suspend(activeUser.botId, activeUser.accountId);
            }
        }
        // Enforce live policy & authEpoch against active Mac computer stream sessions and turns
        this.enforceComputerPolicyNow();
        for (const { botId, accountId } of suspensions.values()) {
            await this.#engine.suspendAllForUser(botId, accountId);
        }
        return revokedCount;
    }
    broadcastConnectorChanged(accountId, nodeId, frame) {
        for (const conn of this.#connections) {
            const s = conn.session;
            if (conn.closed || !s || s.groupScope || s.accountId !== accountId || s.nodeId !== nodeId)
                continue;
            conn.traces?.clear();
            for (const check of conn.readChecks ?? [])
                check();
            if (s.context.connectorAccess !== true || !s.context.negotiatedCaps.includes(BOT_CAP_CONNECTOR_ACCESS))
                continue;
            if (!this.#admission.checkRuntimeAccess(s).allowed)
                continue;
            this.sendFrame(conn, frame);
        }
    }
    invalidateConnectorContexts(accountIds) {
        this.#groups.invalidateAccountTools(accountIds);
        for (const buf of this.#turnsById.values()) {
            if (!buf.done && accountIds.has(buf.accountId)) {
                buf.controller.abort(new BotError("permission/denied", "connector permissions changed"));
            }
        }
        for (const conn of this.#connections) {
            if (conn.session && !conn.session.groupScope && accountIds.has(conn.session.accountId) && this.#admission.checkRuntimeAccess(conn.session).allowed) {
                this.closeConnection(conn, 1012, "connector permissions changed");
            }
        }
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
            if (!this.#admission.checkAccountBotAccess(tracked.botId, tracked.accountId, "computer").allowed) {
                computer.revokeForBot(tracked.botId, tracked.accountId, "grant_revoked");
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
                computer.revokeSubject(tracked, "registration_revoked");
                continue;
            }
            if (!botAuthEpochsEqual(subjectEpoch.authEpoch, tracked.authEpoch)) {
                computer.revokeSubject(tracked, "epoch_mismatch");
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
        this.#groups.retireBot(botId, accountId);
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
        const scope = conn.session.groupScope;
        if (scope) {
            if (this.#admission.isSharedMembershipRetired(conn.session)) {
                this.sendFrame(conn, { t: "bot/group/changed", groupId: scope.groupId, change: "deleted" });
            }
            this.sendFrame(conn, { t: "bot/access/revoked", nodeId: conn.session.nodeId, botId: conn.session.botId,
                accountId: conn.session.accountId, reason, at: this.#now(), ...(currentEpoch ? { authEpoch: currentEpoch } : {}) });
            this.closeConnection(conn, 1008, `revoked:${reason}`);
            return;
        }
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
            if (reason === "epoch_mismatch" || reason === "registration_revoked") {
                computer.revokeSubject(conn.session, reason);
            }
            else if (reason === "login_revoked" || reason === "lease_expired") {
                computer.revokeLoginSession(conn.session.loginSessionId, conn.session.accountId, reason);
            }
            else if (reason === "grant_disabled" || reason === "grant_revoked") {
                computer.revokeForBot(conn.session.botId, conn.session.accountId, reason);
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
        if (conn.closed || this.#closing)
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
        if (this.#options.canStartWork?.() === false) {
            if (frame.t === "bot/offer" || frame.t === "bot/hello") {
                this.closeConnection(conn, 1013, "draining");
                return;
            }
            const stoppingComputer = frame.method === "bot/computer/stream/close"
                || (frame.method === "bot/computer/control" && frame.args.action !== "takeover");
            if (!stoppingComputer && !["bot/turn/cancel", "bot/confirm/respond", "bot/group/turn/cancel", "bot/group/confirm/respond"].includes(frame.method)) {
                this.sendFrame(conn, { t: "res", id: frame.id, ok: false, error: new BotError("turn/busy", "draining").toWire() });
                return;
            }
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
                const activeBuffer = liveActive && this.#turnsById.get(liveActive.turnId);
                const accepted = {
                    ...step.frame.context,
                    activeTurn: activeBuffer && this.turnVisible(step.session, activeBuffer) ? liveActive : null,
                };
                // P7: confirmations of turns this session may not replay stay out of the accepted context.
                const context = accepted.pendingConfirmations
                    ? { ...accepted, pendingConfirmations: this.visibleConfirmations(step.session, accepted.pendingConfirmations.filter(item => this.canSeeConfirmation(conn, item.turnId) && (!isDshWriteTool(item.toolName) || this.canSeeDshHost(step.session, item.argsPreview.hostId)))) }
                    : accepted;
                conn.authenticated = true;
                conn.session = { ...step.session, context };
                const session = conn.session;
                if (session.traceOffer && acceptsBotToolTrace(session.traceOffer, context)) {
                    conn.traces = new ToolTraces(this.#now, () => this.traceGrant(conn, session));
                }
                if (context.coordTopics)
                    this.checkTopicGrant(conn, conn.session);
                const groupId = step.session.groupScope?.groupId;
                const group = groupId && this.#ledger.groups.getGroup(groupId);
                if (group)
                    conn.groupWatches.set(group.groupId, group.revision);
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
            if (!conn.session.groupScope && isAccountOrGrantRevoke(fence.revokeReason)) {
                await this.#engine.suspendAllForUser(conn.session.botId, conn.session.accountId);
            }
            return;
        }
        const session = conn.session;
        const request = this.handleRpc(conn, session, frame, fence.policy);
        if (isBotPrivateMethod(frame.method))
            this.#privateRpcs.add(request);
        else if (session.scope.personalDefinitionRevision === undefined) {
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
            this.#privateRpcs.delete(request);
            pending.delete(request);
            if (pending.size === 0)
                this.#personalRpcs.delete(key);
        }
    }
    resolveSessionThreadId(session, requestedThreadId) {
        const mainThread = botMainThreadId(session.botId, session.accountId);
        if (!requestedThreadId || requestedThreadId === mainThread) {
            return mainThread;
        }
        if (!session.context.threadsSummary) {
            throw new BotError("permission/denied", "cannot access another thread");
        }
        return this.#ledger.threads.resolveOwnedThread(session.botId, session.accountId, requestedThreadId, this.#now()).threadId;
    }
    buildSkillPermissionContext(session, livePerms, scene = "private") {
        const configured = new Set();
        if (this.#options.google)
            configured.add("google");
        if (this.#options.cli) {
            for (const c of BOT_CLI_CONNECTORS) {
                if (this.#options.cli.isConfigured(c))
                    configured.add(c);
            }
        }
        if (this.#options.mail) {
            for (const p of BOT_MAIL_PROVIDERS) {
                if (this.#options.mail.isConfigured(p)) {
                    configured.add(p);
                    configured.add("mail");
                }
            }
        }
        if (this.#options.mcp)
            configured.add("mcp");
        const effectivePerms = livePerms
            ? {
                search: session.scope.permissions.search && livePerms.search,
                browser: session.scope.permissions.browser && livePerms.browser,
                schedules: session.scope.permissions.schedules && livePerms.schedules,
                connectors: session.scope.permissions.connectors && livePerms.connectors,
                dshDispatch: session.scope.permissions.dshDispatch === true && livePerms.dshDispatch === true,
                ...(session.scope.permissions.computer === true && livePerms.computer === true ? { computer: true } : {}),
                ...(session.scope.permissions.enterpriseConnectors === true && livePerms.enterpriseConnectors === true ? { enterpriseConnectors: true } : {}),
                ...(session.scope.permissions.intranetConnectors === true && livePerms.intranetConnectors === true ? { intranetConnectors: true } : {}),
            }
            : session.scope.permissions;
        return {
            accountId: session.accountId,
            botId: session.botId,
            permissions: effectivePerms,
            ...(session.context.negotiatedCaps.includes(BOT_CAP_MANAGED_SKILLS) && session.context.managedSkillSpaceId ? {
                managedSkillSpaceId: session.context.managedSkillSpaceId,
                ...(session.context.negotiatedCaps.includes(BOT_CAP_MANAGED_SKILLS_DISPATCH) ? { managedDispatch: true } : {}),
                managedAccess: () => this.#admission.checkRuntimeAccess(session).allowed,
                managedConnector: (id) => {
                    if (id === "dsh")
                        return !!session.context.dshDispatch && this.#options.dshDispatch?.usable(session) === true;
                    if (id === "mcp" || id.startsWith("mcp:"))
                        return !!session.context.mcpConnections && this.#options.mcp?.isSkillDependencyAvailable(session, id, scene) === true;
                    if (id === "google")
                        return !!session.context.googleConnection && !!this.#options.google?.availableServices(session, scene).length;
                    if (id === "mail" || id === "qq")
                        return !!session.context.mailConnection && !!this.#options.mail?.isAvailable(session, "qq", scene);
                    const cli = BOT_CLI_CONNECTORS.find(kind => kind === id);
                    if (cli)
                        return scene === "private" && !!session.context.cliConnectors && this.#options.cli?.isEnabledForBot(session, cli) === true;
                    if (id === "computer")
                        return !!session.context.computer && this.#ledger.getBotComputerSettings(session.botId, session.accountId).enabled;
                    if (id === "search" || id === "web") {
                        const caps = this.#admission.getNodeCapabilities();
                        return id === "search" ? caps.webSearch : caps.webRead;
                    }
                    if (id === "browser" || id === "schedules")
                        return effectivePerms[id];
                    return (id === "gitlab" || id === "obsidian" || id === "cteam") && this.#options.isSkillConnectorAuthorized?.(id, session) === true;
                },
            } : {}),
            configuredConnectors: configured,
            isConnectorAuthorized: id => {
                if (id === "dsh")
                    return !!session.context.dshDispatch && this.#options.dshDispatch?.usable(session) === true;
                if (!effectivePerms.connectors)
                    return false;
                if (id === "mcp" || id.startsWith("mcp:"))
                    return !!session.context.mcpConnections && this.#options.mcp?.isSkillDependencyAvailable(session, id, scene) === true;
                if (id === "google" || id.startsWith("google:")) {
                    const services = this.#options.google?.availableServices(session, scene) ?? [];
                    return services.some(service => id === "google" || id === `google:${service}`);
                }
                if (id === "mail" || id.startsWith("mail:") || id === "qq")
                    return BOT_MAIL_PROVIDERS.some(p => (id === "mail" || id === p || id === `mail:${p}`) && this.#options.mail?.isAvailable(session, p, scene));
                const cli = BOT_CLI_CONNECTORS.find(kind => kind === id);
                if (cli)
                    return scene === "private" && this.#options.cli?.isEnabledForBot(session, cli) === true;
                return this.#options.isSkillConnectorAuthorized?.(id, session) === true;
            },
        };
    }
    isGroupTurn(turnId) {
        return this.#ledger.getTurnById(turnId)?.threadId.startsWith("group:") === true;
    }
    assertGroupActor(actor, requirement) {
        if (!actor.context.groups?.enabled || !actor.context.negotiatedCaps.includes(BOT_CAP_GROUPS))
            throw new BotError("capability/unavailable");
        if (actor.groupScope && actor.botId !== BOT_SHARED_GROUP_ANCHOR) {
            const current = this.#admission.resolveSharedGroupSpeaker(actor, actor.botId);
            if (!current || current.scope.personalDefinitionRevision !== actor.scope.personalDefinitionRevision) {
                throw new BotError("group/member-invalid");
            }
            if (actor.scope.allowedModels.some(model => !current.scope.allowedModels.includes(model)))
                throw new BotError("turn/model-not-allowed");
            if (requirement && ((requirement !== true && requirement !== "search") || !current.scope.permissions.search || !actor.scope.permissions.search)) {
                throw new BotError("capability/unavailable");
            }
            return current.scope.permissions;
        }
        const access = this.#admission.checkRuntimeAccess(actor);
        if (!access.allowed)
            throw new BotError(access.code);
        const account = this.#admission.getAccountPolicy(access.policy, actor.accountId);
        if (!account || account.status !== "enabled")
            throw new BotError("group/forbidden");
        const perm = requirement === true ? "search" : typeof requirement === "string" ? requirement : undefined;
        if (perm && (!actor.scope.permissions[perm] || !account.permissions[perm]))
            throw new BotError("capability/unavailable");
        if (perm === "computer" && !this.#admission.isComputerAuthorizedForAccount(actor.accountId, account))
            throw new BotError("permission/denied");
        return account.permissions;
    }
    resolveGroupSpeaker(anchor, group, botId) {
        const privacy = resolveGroupExecutionPrivacy(group, anchor.accountId, botId);
        const actor = group.visibilityMode === "multi_account"
            ? this.#admission.resolveSharedGroupSpeaker(anchor, botId)
            : this.#admission.resolveGroupSpeaker(anchor, botId);
        const bot = actor && this.#admission.getBotConfig(botId);
        if (!actor || !bot)
            return null;
        const profile = privacy.personalInstructions ? this.#ledger.getPersonalSettingsProfile(botId, anchor.accountId) : null;
        const persona = profile?.personaPreset ?? this.#ledger.getSharedSpeakerPersona(botId, group.ownerAccountId);
        return {
            actor, botId, name: bot.displayName, persona,
            ...(bot.avatar && isBotPersonalAvatar(bot.avatar) ? { avatar: bot.avatar } : {}),
            ...(profile?.instructions ? { specialty: profile.instructions.replace(/\s+/g, " ").slice(0, 400) } : {}),
        };
    }
    isGroupViewer(session, group) {
        if (group.status !== "active" || group.nodeId !== session.nodeId)
            return false;
        if (group.visibilityMode === "single_account")
            return !session.groupScope && group.ownerAccountId === session.accountId;
        return this.sharedGroupMember(session, group) !== undefined;
    }
    sharedGroupMember(session, group) {
        if (session.groupScope?.groupId !== group.groupId)
            return undefined;
        const projection = this.#admission.getSharedGroup(session);
        const store = this.#ledger.groups;
        if (!projection || projection.ownerAccountId !== group.ownerAccountId
            || projection.groupEpoch !== store.getSharedGroupEpoch(group.groupId)
            || projection.membershipRevision !== store.getSharedGroupMembershipRevision(group.groupId))
            return undefined;
        return projection.members.find(member => member.accountId === session.accountId);
    }
    requireGroup(session, groupId) {
        const group = this.#ledger.groups.getGroup(groupId);
        if (!group || !this.isGroupViewer(session, group))
            throw new BotError("group/not-found");
        return group;
    }
    assertGroupBotIds(session, botIds) {
        for (const id of botIds) {
            if (!this.#admission.resolveGroupSpeaker(session, id))
                throw new BotError("group/member-invalid");
        }
    }
    groupSummary(session, group) {
        const members = this.#ledger.groups.listMembers(group.groupId, { includeRemoved: true })
            .filter(member => member.memberKind === "bot").sort((a, b) => Number(a.status === "removed") - Number(b.status === "removed"))
            .slice(0, session.context.groups.maxBotsPerGroup).map(member => {
            const bot = this.#admission.getBotConfig(member.memberId);
            const owned = bot?.ownerAccountId === group.ownerAccountId ? bot : undefined;
            const avatar = owned?.avatar;
            const historyName = owned?.displayName?.trim() || member.displayAlias?.trim()
                ? undefined
                : this.#ledger.groups.getLatestBotSenderName(group.groupId, member.memberId);
            const displayName = owned?.displayName?.trim() || member.displayAlias?.trim() || historyName || "已删除 Bot";
            return { botId: member.memberId, displayName,
                ...(isBotPersonalAvatar(avatar) ? { avatar } : {}), status: member.status,
                ready: member.status === "active" && (group.visibilityMode === "multi_account"
                    ? owned !== undefined : !!this.#admission.resolveGroupSpeaker(session, member.memberId)) };
        });
        const item = this.#ledger.groups.listMessages(group.groupId, { order: "recent", limit: 1 }).items[0];
        const { metadata: _metadata, ...preview } = item ?? {};
        return { group, members, running: this.#groups.isRunning(group.groupId),
            latestMessage: item ? { ...preview, text: item.text.slice(0, 240) } : null };
    }
    groupDetail(session, group) {
        return { ...this.groupSummary(session, group), activeChain: this.#groups.snapshot(group.groupId, session) };
    }
    groupMessageForViewer(session, message) {
        if (session.groupScope && message.metadata) {
            const { metadata, ...plain } = message;
            const sources = metadata.sources?.filter(source => source.kind === "web");
            return sources?.length ? { ...plain, metadata: { sources } } : plain;
        }
        if (!message.metadata?.dshDispatches?.length)
            return message;
        const { dshDispatches, ...metadata } = message.metadata;
        const speaker = message.senderKind === "bot" ? this.#admission.resolveGroupSpeaker(session, message.senderId) : null;
        const visible = dshDispatches.filter(entry => this.canSeeDshHost(speaker, entry.hostId));
        return { ...message, metadata: { ...metadata, ...(visible.length ? { dshDispatches: visible } : {}) } };
    }
    groupHistory(session, args) {
        const { groupId, cursor } = args;
        const order = args.order === "recent" ? "recent" : "forward";
        const cursorPrefix = `${groupId}:${order}:`;
        const seq = cursor?.startsWith(cursorPrefix) ? Number(cursor.slice(cursorPrefix.length)) : NaN;
        if (cursor && (!Number.isSafeInteger(seq) || seq < 1 || cursor !== cursorPrefix + seq)) {
            throw new BotError("protocol/args-invalid", "invalid group history cursor");
        }
        const page = this.#ledger.groups.listMessages(groupId, { order, limit: args.limit ?? 30,
            ...(cursor ? order === "recent" ? { beforeSeq: seq } : { afterSeq: seq } : {}) });
        const ordered = order === "recent" ? [...page.items].reverse() : page.items;
        // Keep the cursor at the last actually returned sequence when the byte budget cuts a page.
        let remaining = Math.min(this.#maxFrameBytes, BOT_DEFAULT_LIMITS.maxFrameBytes) - 2048;
        const items = [];
        for (const row of ordered) {
            let item = this.groupMessageForViewer(session, row);
            let bytes = Buffer.byteLength(JSON.stringify(item)) + 1;
            if (bytes > remaining && !items.length) {
                const { metadata: _metadata, ...plain } = item;
                item = plain;
                while (item.text.length && Buffer.byteLength(JSON.stringify(item)) + 1 > remaining) {
                    item = { ...item, text: item.text.slice(0, Math.floor(item.text.length / 2)) };
                }
                bytes = Buffer.byteLength(JSON.stringify(item)) + 1;
            }
            if (bytes > remaining)
                break;
            items.push(item);
            remaining -= bytes;
        }
        if (ordered.length && !items.length)
            throw new BotError("transport/frame-too-large");
        const hasMore = items.length < ordered.length || page.hasMore;
        const nextCursor = hasMore ? cursorPrefix + items.at(-1).seq : null;
        return { groupId, items: order === "recent" ? items.reverse() : items, hasMore, nextCursor };
    }
    /** Filter by current group scope at the point of emission. Multi-account fanout can supply a live member ACL here. */
    broadcastGroupFrame(group, frame) {
        const groupKind = group.visibilityMode === "multi_account" ? "shared" : "personal";
        let outgoing = frame;
        let notifyHumanMessage = null;
        if (frame.t === "bot/group/message/created" && groupKind === "shared" && frame.message.senderKind === "account") {
            const mentionedAccountIds = (frame.message.mentions ?? []).filter(isAccountId).slice(0, BOT_GROUP_PUSH_MAX_ACCOUNTS);
            const kind = mentionedAccountIds.length > 0 ? "bot/group-mention" : "bot/group-message";
            const pushEventId = makeBotGroupPushEventId(this.#admission.nodeId, group.groupId, kind, `msg:${frame.message.messageId}`, nodeSha256Hex);
            outgoing = { ...frame, pushEventId };
            notifyHumanMessage = {
                messageId: frame.message.messageId,
                senderAccountId: frame.message.senderId,
                mentionedAccountIds,
                at: frame.message.createdAt,
            };
        }
        else if (frame.t === "bot/group/chain/started" && groupKind === "shared" && frame.message.senderKind === "account") {
            const mentionedAccountIds = (frame.message.mentions ?? []).filter(isAccountId).slice(0, BOT_GROUP_PUSH_MAX_ACCOUNTS);
            notifyHumanMessage = {
                messageId: frame.message.messageId,
                senderAccountId: frame.message.senderId,
                mentionedAccountIds,
                at: frame.message.createdAt,
            };
        }
        else if (frame.t === "bot/group/chain/terminal" &&
            groupKind === "personal" &&
            (frame.status === "completed" || frame.status === "failed" || frame.status === "partial")) {
            const pushEventId = makeBotGroupPushEventId(this.#admission.nodeId, group.groupId, "bot/group-message", `chain:${frame.chainId}`, nodeSha256Hex);
            outgoing = { ...frame, pushEventId };
        }
        else if (frame.t === "bot/group/confirm/request" && groupKind === "personal") {
            const pushEventId = makeBotGroupPushEventId(this.#admission.nodeId, group.groupId, "bot/group-confirm-request", `confirm:${frame.confirmation.confirmId}`, nodeSha256Hex);
            outgoing = { ...frame, pushEventId };
        }
        for (const conn of this.#connections) {
            const session = conn.session;
            if (conn.closed || !session?.context.groups?.enabled || !this.isGroupViewer(session, group)
                || (!session.groupScope && !this.#admission.checkRuntimeAccess(session).allowed))
                continue;
            if (outgoing.t === "bot/group/changed") {
                if (outgoing.change === "deleted")
                    conn.groupWatches.delete(group.groupId);
                else if (conn.groupWatches.has(group.groupId))
                    conn.groupWatches.set(group.groupId, group.revision);
                this.sendFrame(conn, outgoing);
                continue;
            }
            if (group.visibilityMode === "single_account" && !conn.groupWatches.has(group.groupId))
                continue;
            if (group.visibilityMode === "multi_account" && (outgoing.t === "bot/group/confirm/request" || outgoing.t === "bot/group/confirm/closed"))
                continue;
            if (outgoing.t === "bot/group/confirm/request" && isDshWriteTool(outgoing.confirmation.toolName)
                && !this.canSeeDshHost(this.#admission.resolveGroupSpeaker(session, outgoing.speakerBotId), outgoing.confirmation.argsPreview.hostId))
                continue;
            if (outgoing.t === "bot/group/turn/terminal" && outgoing.message) {
                const message = this.groupMessageForViewer(session, outgoing.message);
                const { metadata: _metadata, ...plain } = message;
                const turnFrame = outgoing;
                this.sendFrame(conn, { ...turnFrame, message }, () => ({ ...turnFrame, message: plain }));
            }
            else {
                this.sendFrame(conn, outgoing);
            }
        }
        const onlineAccountIds = this.getActiveGroupAccountIds(group.groupId);
        if (notifyHumanMessage && isAccountId(notifyHumanMessage.senderAccountId)) {
            this.#options.onGroupMessageCreated?.({
                groupId: group.groupId,
                groupKind: "shared",
                messageId: notifyHumanMessage.messageId,
                senderAccountId: notifyHumanMessage.senderAccountId,
                mentionedAccountIds: notifyHumanMessage.mentionedAccountIds,
                at: notifyHumanMessage.at,
                onlineAccountIds,
            });
        }
        else if (outgoing.t === "bot/group/chain/terminal" && groupKind === "personal") {
            if (outgoing.status === "completed" || outgoing.status === "failed" || outgoing.status === "partial") {
                this.#options.onGroupChainTerminal?.({
                    groupId: group.groupId,
                    groupKind: "personal",
                    ownerAccountId: group.ownerAccountId,
                    chainId: outgoing.chainId,
                    status: outgoing.status,
                    at: outgoing.finishedAt,
                    onlineAccountIds,
                });
            }
        }
        else if (outgoing.t === "bot/group/confirm/request" && groupKind === "personal") {
            this.#options.onGroupConfirmRequest?.({
                groupId: group.groupId,
                ownerAccountId: group.ownerAccountId,
                confirmId: outgoing.confirmation.confirmId,
                expiresAt: outgoing.confirmation.expiresAt,
                at: outgoing.confirmation.createdAt,
                onlineAccountIds,
            });
        }
        else if (outgoing.t === "bot/group/confirm/closed" && groupKind === "personal") {
            this.#options.onGroupConfirmClosed?.({
                groupId: group.groupId,
                confirmId: outgoing.confirmId,
                at: this.#now(),
            });
        }
    }
    refreshGroupWatches() {
        const changed = new Map();
        for (const conn of this.#connections) {
            const session = conn.session;
            if (conn.closed || !session?.context.groups?.enabled || !this.#admission.checkRuntimeAccess(session).allowed)
                continue;
            for (const [groupId, revision] of conn.groupWatches) {
                const group = this.#ledger.groups.getGroup(groupId);
                if (!group || !this.isGroupViewer(session, group)) {
                    conn.groupWatches.delete(groupId);
                    this.sendFrame(conn, { t: "bot/group/changed", groupId, change: "deleted" });
                }
                else if (group.revision !== revision) {
                    changed.set(groupId, group);
                }
            }
        }
        for (const group of changed.values())
            this.broadcastGroupFrame(group, { t: "bot/group/changed", groupId: group.groupId, change: "configuration" });
    }
    async handleGroupRpc(conn, session, frame) {
        this.assertGroupActor(session);
        const store = this.#ledger.groups;
        const { method, args } = frame;
        if (method === "bot/group/list") {
            if (session.groupScope)
                return { items: [this.groupSummary(session, this.requireGroup(session, session.groupScope.groupId))] };
            return { items: store.listGroups(session.nodeId, session.accountId, { includeArchived: false })
                    .filter(group => group.visibilityMode === "single_account").map(group => this.groupSummary(session, group)) };
        }
        if (method === "bot/group/create") {
            if (session.groupScope)
                throw new BotError("group/forbidden");
            this.assertGroupBotIds(session, args.botIds);
            const group = store.createGroup({ ...args, nodeId: session.nodeId, ownerAccountId: session.accountId, now: this.#now() });
            this.broadcastGroupFrame(group, { t: "bot/group/changed", groupId: group.groupId, change: "configuration" });
            return this.groupDetail(session, group);
        }
        const group = this.requireGroup(session, args.groupId);
        const { groupId } = group;
        const member = session.groupScope ? this.sharedGroupMember(session, group) : undefined;
        if (session.groupScope && !member)
            throw new BotError("group/forbidden");
        const owner = !member || member.role === "owner";
        const memoryActor = owner ? "user" : "member";
        switch (method) {
            case "bot/group/get": return this.groupDetail(session, group);
            case "bot/group/update": {
                if (!owner || (member && (args.title !== undefined || args.botIds !== undefined)))
                    throw new BotError("group/forbidden");
                if (args.botIds)
                    this.assertGroupBotIds(session, args.botIds);
                const { groupId: _groupId, expectedRevision, ...patch } = args;
                const updated = store.updateGroup(groupId, expectedRevision, { ...patch, now: this.#now() });
                this.#groups.enforcePolicy(groupId);
                this.broadcastGroupFrame(updated, { t: "bot/group/changed", groupId, change: "configuration" });
                return this.groupDetail(session, updated);
            }
            case "bot/group/clear":
                if (!owner)
                    throw new BotError("group/forbidden");
                store.clearMessages(groupId);
                this.broadcastGroupFrame(group, { t: "bot/group/changed", groupId, change: "cleared" });
                return { cleared: true };
            case "bot/group/delete":
                if (member)
                    throw new BotError("group/forbidden");
                store.deleteGroup(groupId);
                this.#groups.enforcePolicy(groupId);
                this.broadcastGroupFrame(group, { t: "bot/group/changed", groupId, change: "deleted" });
                return { deleted: true };
            case "bot/group/history": return this.groupHistory(session, args);
            case "bot/group/turn/send":
                conn.groupWatches.set(groupId, group.revision);
                // Shared groups name members from the signed Gateway policy; only a personal group takes the App's label.
                if (member && args.senderName !== undefined)
                    throw new BotError("group/forbidden");
                return this.#groups.start(session, group, args, member?.displayName ?? args.senderName ?? "群主");
            case "bot/group/turn/cancel": return { cancelled: this.#groups.cancel(groupId, args.chainId, member ? session.accountId : undefined) };
            case "bot/group/turn/subscribe": {
                if (args.subscribe === false) {
                    conn.groupWatches.delete(groupId);
                    return { activeChain: null };
                }
                conn.groupWatches.set(groupId, group.revision);
                return { activeChain: this.#groups.snapshot(groupId, session) };
            }
            case "bot/group/confirm/respond":
                if (member)
                    throw new BotError("group/forbidden");
                await this.#groups.respondConfirmation(group, session, args);
                return { accepted: true };
            case "bot/group/memory/list": return store.listMemories({ ...args, limit: Math.min(args.limit ?? 50, 50) });
            case "bot/group/memory/search": return { items: store.searchMemories(args) };
            case "bot/group/memory/upsert": {
                const { item, created } = store.upsertMemory({ ...args, actor: memoryActor, now: this.#now() });
                return { item, created };
            }
            case "bot/group/memory/delete": return { deleted: store.deleteMemory({ ...args, actor: memoryActor }).deleted };
            case "bot/group/memory/clear": return { deletedCount: store.clearMemories(groupId, { ...args, actor: memoryActor }) };
        }
    }
    /**
     * P6/P7 `bot/space/*` and `bot/knowledge/*`. Requires the negotiated capability; `threadId` must be
     * the session's own non-group topic. The live actor is node-built from the authenticated session;
     * `spaceId` in knowledge arguments only selects a space the live signed policy already allows.
     */
    async handleSpaceRpc(conn, session, method, args) {
        const spaces = this.#options.spaces;
        if (!spaces || !spaces.negotiated(session))
            throw new BotError("capability/unavailable");
        const knowledge = isBotKnowledgeRpcMethod(method);
        if (knowledge && (!spaces.knowledgeNegotiated(session) || !spaces.knowledge))
            throw new BotError("capability/unavailable");
        const threadId = args.threadId;
        if (typeof threadId !== "string" || threadId.startsWith("group:") || this.resolveSessionThreadId(session, threadId) !== threadId) {
            throw scopeDenied();
        }
        this.#ledger.threads.resolveOwnedThread(session.botId, session.accountId, threadId, this.#now());
        const actor = spaces.actor(session, threadId);
        if (!actor())
            throw scopeDenied();
        try {
            if (knowledge) {
                const hub = spaces.hubNegotiated(session);
                if (isBotKnowledgeHubRpcMethod(method) && !hub)
                    throw new BotError("capability/unavailable");
                const bootstrap = method === "bot/knowledge/catalog" || method === "bot/knowledge/register" || method === "bot/knowledge/forget" || method === "bot/knowledge/default";
                if (!bootstrap && typeof args.spaceId !== "string")
                    throw scopeDenied();
                const conversation = method === "bot/knowledge/preview" || method === "bot/knowledge/confirm" || method === "bot/knowledge/receipt";
                const current = hub ? spaces.hubSession(session, actor, args.spaceId, conversation) : spaces.manageSession(actor, args.spaceId);
                const manage = () => conn.closed ? undefined : current();
                if (!manage())
                    throw scopeDenied();
                const dsh = this.#options.dshDispatch;
                const value = await spaces.knowledge.handle(method, manage, args, hub && dsh && session.context.dshDispatch === true ? {
                    list: () => {
                        const grant = dsh.turnGrant(session);
                        if (!grant)
                            return [];
                        return dsh.authorizedHosts(session).map(h => ({ hostId: h.hostId, label: h.displayAlias || h.displayName || h.hostId,
                            revision: `${grant.revision}:${h.grantEpoch}` }));
                    },
                    call: (hostId, request, signal, check) => dsh.knowledgeHost(session, hostId, request, signal, check),
                } : undefined);
                if (conn.closed || !manage())
                    throw scopeDenied();
                return value;
            }
            const value = method === "bot/space/transfer/confirm"
                ? await spaces.service.confirmAndWrite(actor, args)
                : await spaces.service.handle(method, actor, args);
            if (conn.closed || !actor())
                throw scopeDenied();
            return value;
        }
        catch (error) {
            if (error instanceof BotError)
                throw error;
            throw new BotError("internal/error");
        }
    }
    /**
     * P7 visibility of a topic for a session: topics bound to a space (and `ctx_…` temporary contexts)
     * exist only for sessions that negotiated `bot/v1/spaces`; everything else is unchanged.
     */
    topicVisible(session, threadId) {
        if (threadId.startsWith("ctx_"))
            return this.#options.spaces?.negotiated(session) === true;
        if (this.#ledger.spaces.threadScope(session.botId, session.accountId, threadId) === null)
            return true;
        return this.#options.spaces?.negotiated(session) === true;
    }
    assertTopicVisible(session, threadId) {
        if (!this.topicVisible(session, threadId))
            throw scopeDenied();
    }
    assertScheduleVisible(session, scheduleId) {
        const owner = this.#ledger.getScheduleOwner(scheduleId);
        if (owner && owner.botId === session.botId && owner.accountId === session.accountId)
            this.assertTopicVisible(session, owner.threadId);
    }
    /**
     * P7 replay/subscribe gate. A turn of a bound topic or a turn that ran in a space is visible only to a
     * spaces session whose live route to that topic still reaches the same space; others are unchanged.
     */
    turnVisible(session, buf) {
        if (session.groupScope || session.botId !== buf.botId || session.accountId !== buf.accountId
            || buf.threadId.startsWith("group:") || isBotCoordTopicId(buf.threadId)
            || (!session.context.threadsSummary && buf.threadId !== botMainThreadId(session.botId, session.accountId)))
            return false;
        const bound = this.#ledger.spaces.threadScope(buf.botId, buf.accountId, buf.threadId);
        if (!bound && !buf.space)
            return true;
        const spaces = this.#options.spaces;
        if (!spaces?.negotiated(session))
            return false;
        const actor = spaces.actor(session, buf.threadId);
        const live = actor();
        if (!live)
            return false;
        try {
            if (buf.space?.mode === "temporary") {
                const context = this.#ledger.spaces.context(buf.botId, buf.accountId, buf.space.contextId);
                return context?.spaceId === buf.space.spaceId && context.displayThreadId === buf.threadId && context.messageId === `user:${buf.turnId}`
                    && spaces.router.allowedSpace(live, buf.space.spaceId) !== undefined;
            }
            const route = spaces.router.route(actor);
            route.grant.check();
            return route.mode === "primary" && route.spaceId !== null
                && (!buf.space || (route.spaceId === buf.space.spaceId && route.contextId === buf.space.contextId));
        }
        catch {
            return false;
        }
    }
    confirmationFor(session, item) {
        // Only a retained originating turn proves the legacy route. Missing records prove nothing.
        return session.context.negotiatedCaps.includes(BOT_CAP_PRIVATE_LEGACY_LIVE) && privateApprovalEnabled(session)
            && this.#turnsById.get(item.turnId)?.privateApproval === false && !isDshWriteTool(item.toolName)
            ? { ...item, legacyLive: true } : item;
    }
    /** Pending confirmations a session may see: same rules as turn replay. */
    visibleConfirmations(session, items) {
        return items.filter(item => {
            const buf = this.#turnsById.get(item.turnId);
            if (buf)
                return this.turnVisible(session, buf);
            const turn = this.#ledger.getTurnById(item.turnId);
            return !!turn && this.turnVisible(session, turn);
        }).map(item => this.confirmationFor(session, item));
    }
    taskScope(session, threadId) {
        const { nodeId, botId, accountId, context, deviceId, authEpoch } = session;
        const spaceId = context.managedSkillSpaceId;
        if (!spaceId || session.groupScope || threadId.startsWith("group:") || context.tasks !== true
            || !context.negotiatedCaps.includes(BOT_CAP_TASKS) || !context.dshDispatch
            || this.#admission.managedSkillSpace(accountId, botId)?.spaceId !== spaceId
            || !this.#options.dshDispatch?.usable(session) || this.resolveSessionThreadId(session, threadId) !== threadId
            // P7: task paths have no space routing yet, so a topic bound to a space is never a task source.
            || this.#ledger.spaces.threadScope(botId, accountId, threadId) !== null) {
            throw new BotError("permission/denied");
        }
        return { platformId: this.#admission.platformId, nodeId, accountId, botId, threadId, spaceId, deviceId,
            deviceEpoch: authEpoch.registration, accountEpoch: authEpoch.account, nodeEpoch: authEpoch.node, botGrantEpoch: authEpoch.botGrant };
    }
    /**
     * Build the production TaskSources for one authenticated private session/thread, including synchronous
     * matchesSnapshot (live directory) and matchesLocal (persisted target + persisted messages, works offline).
     */
    createTaskSources(session, threadId, scope, assertAccess, signal) {
        const discovered = new Map();
        const targetKey = (candidate) => JSON.stringify([candidate.hostId, candidate.projectId, candidate.versionFamily, candidate.workspaceId, candidate.sessionId ?? null]);
        const readMessageSync = (id) => {
            const text = this.#engine.readTaskText?.({ ...session.scope, threadId }, id) ?? null;
            return text && !detectMemorySecret(text).rejected ? this.#ledger.taskInput(scope, id, text) : null;
        };
        return {
            assertAccess,
            readMessage: async (id) => readMessageSync(id),
            matchesSnapshot: (messages, target) => {
                assertAccess();
                if (!messages.length)
                    return false;
                const dispatch = this.#options.dshDispatch;
                if (!dispatch?.matchesAuthorizedTarget(session, target))
                    return false;
                const currentTarget = discovered.get(targetKey(target));
                if (!currentTarget || !isDeepStrictEqual(currentTarget, target))
                    return false;
                return messages.every(message => {
                    const current = readMessageSync(message.messageId);
                    return current !== null && isDeepStrictEqual(current, message);
                });
            },
            // Offline: only the still-authorized persisted target and the exact persisted messages. Never dials.
            matchesLocal: (messages, target) => {
                assertAccess();
                if (!messages.length)
                    return false;
                if (!this.#options.dshDispatch?.matchesAuthorizedTarget(session, target))
                    return false;
                return messages.every(message => {
                    const current = readMessageSync(message.messageId);
                    return current !== null && isDeepStrictEqual(current, message);
                });
            },
            discover: async (filter) => {
                const dispatch = this.#options.dshDispatch;
                if (!dispatch)
                    throw new BotError("permission/denied");
                const items = await dispatch.discoverTasks(session, scope, filter, assertAccess, signal);
                for (const [key, prior] of discovered) {
                    if ((!filter.hostId || prior.hostId === filter.hostId)
                        && (!filter.projectId || prior.projectId === filter.projectId)
                        && (!filter.versionFamily || prior.versionFamily === filter.versionFamily)
                        && (!filter.workspaceId || prior.workspaceId === filter.workspaceId)
                        && (!filter.sessionId || prior.sessionId === filter.sessionId)) {
                        discovered.delete(key);
                    }
                }
                for (const item of items)
                    discovered.set(targetKey(item), item);
                return items;
            },
        };
    }
    /**
     * P4-D `bot/task/file/*`. Reads, lists and changes stay node-local (never dial a host).
     * `exports` and `snapshot` use the read-only Bridge export reader, registered with
     * `BotDshDispatch.trackTaskOperation` so a revocation aborts them. A snapshot copy is fenced by the
     * grant (runtime access, DSH switch revision, host grant), not by this socket, so it may finish after the RPC replies.
     */
    async handleTaskFileRpc(method, args, params) {
        const store = this.#options.taskFiles;
        const { session, threadId, scope, revision } = params;
        const checkGrant = () => {
            const current = this.taskScope(session, threadId);
            if (current.spaceId !== scope.spaceId || !this.#admission.checkRuntimeAccess(session).allowed
                || revision !== this.#ledger.getDshDispatchSettings(scope.botId, scope.accountId).revision)
                throw new BotError("permission/denied");
        };
        const dispatch = this.#options.dshDispatch;
        const createReader = this.#options.createTaskExportReader;
        const ctx = {
            scope,
            assertAccess: params.assertAccess,
            checkGrant,
            resolveHost: params.resolveHost,
            signal: params.signal,
            ...(createReader ? { createReader: (authorize, signal) => createReader({ session, scope, authorize, signal }) } : {}),
            ...(dispatch ? { trackOperation: dispatch.trackTaskOperation.bind(dispatch) } : {}),
        };
        switch (method) {
            case "bot/task/file/list":
                return store.list(ctx, {
                    ...(typeof args.taskId === "string" ? { taskId: args.taskId } : {}),
                    ...(typeof args.cursor === "string" ? { cursor: args.cursor } : {}),
                    ...(typeof args.limit === "number" ? { limit: args.limit } : {}),
                });
            case "bot/task/file/exports":
                return store.exports(ctx, String(args.taskId));
            case "bot/task/file/snapshot":
                return store.snapshot(ctx, String(args.taskId), String(args.exportId));
            case "bot/task/file/read":
                return store.read(ctx, {
                    snapshotId: String(args.snapshotId), digest: String(args.digest),
                    offset: Number(args.offset), length: Number(args.length),
                });
            case "bot/task/file/change":
                return store.change(ctx, { snapshotId: String(args.snapshotId), action: args.action });
            default:
                throw new BotError("capability/unavailable");
        }
    }
    checkTopicGrant(conn, session) {
        const grant = JSON.stringify([this.#options.dshDispatch?.turnGrant(session),
            this.#admission.managedSkillSpace(session.accountId, session.botId)?.spaceId]);
        if (conn.coordGrant !== grant && conn.coordWatch)
            this.resetTopics(conn);
        conn.coordGrant = grant;
    }
    resetTopics(conn) {
        this.sendFrame(conn, { t: "bot/coord/changed", goalId: BOT_COORD_TOPICS_RESET, revision: 0, lastSeq: 0 });
    }
    topicReaders(sender, owner, topicId) {
        return [...this.#connections].filter(peer => {
            const s = peer.session;
            if (peer === sender || peer.closed || !peer.coordWatch || !s?.context.coordTopics || s.groupScope
                || s.botId !== owner.botId || s.accountId !== owner.accountId || s.nodeId !== owner.nodeId)
                return false;
            try {
                return this.#coord?.listTopics(s, true).some(t => t.threadId === topicId);
            }
            catch {
                return false;
            }
        });
    }
    /** Read only local grant revisions. Never open a connector, resolve a target or query a business source. */
    traceGrant(conn, session) {
        const { accountId, botId, context } = session;
        if (conn.closed || conn.session !== session || !privateRecordsEnabled(session) || !session.traceOffer
            || !acceptsBotToolTrace(session.traceOffer, context) || !this.#admission.privateChatEnabled(accountId, BOT_CAP_TOOL_TRACE)
            || this.#admission.getBotConfig(botId)?.ownerAccountId !== accountId || this.#admission.managedSkillSpace(accountId, botId))
            return;
        const check = this.#admission.checkRuntimeAccess(session);
        if (!check.allowed)
            return;
        const account = this.#admission.getAccountPolicy(check.policy, accountId);
        if (!account || account.status !== "enabled" || account.policyRevision !== session.scope.accountPolicyRevision)
            return;
        const owner = this.#options.connectorAccess?.ownerKey(session);
        return nodeSha256Hex(Buffer.from(JSON.stringify([
            check.policy.policyRevision, account.permissions, this.#options.dshDispatch?.turnGrant(session),
            this.#ledger.getBotComputerSettings(botId, accountId).revision,
            owner && this.#ledger.connectorAccess.listSlotsForOwner(owner).map(s => [s.slotKey, s.generation, s.settingsRevision]),
        ])));
    }
    clearTraces(owner, threadId) {
        for (const peer of this.#connections) {
            if (peer.session?.accountId === owner.accountId && peer.session.botId === owner.botId)
                peer.traces?.clear(threadId);
        }
    }
    notifyThreadReset(sender, owner, threadId) {
        this.clearTraces(owner, threadId);
        for (const peer of this.#connections) {
            if (peer.work && peer.session?.accountId === owner.accountId && peer.session.botId === owner.botId) {
                if (peer.work.threadId !== threadId) {
                    try {
                        peer.work.check(true);
                        continue;
                    }
                    catch { /* Retire an invalid connection below. */ }
                }
                peer.work?.close();
                delete peer.work;
            }
        }
        this.#privateService.invalidate({ ...owner, threadId });
        // Keep durable request digests, but never replay the erased transcript through turn/subscribe.
        const key = this.userKey(owner.botId, owner.accountId);
        const retained = this.#turnsByUser.get(key);
        for (const [id, turn] of this.#turnsById) {
            if (turn.botId !== owner.botId || turn.accountId !== owner.accountId || turn.threadId !== threadId || !turn.done)
                continue;
            this.#turnsById.delete(id);
            const request = this.reqKey(turn.botId, turn.accountId, turn.requestId);
            if (this.#turnsByReqKey.get(request) === id)
                this.#turnsByReqKey.delete(request);
            for (const peer of this.#connections)
                peer.lastSentSeqByTurn.delete(id);
        }
        if (retained)
            this.#turnsByUser.set(key, retained.filter(id => this.#turnsById.has(id)));
        for (const peer of this.#connections) {
            const s = peer.session;
            if (peer === sender || peer.closed || !peer.coordWatch || !s?.context.coordView || s.groupScope
                || s.botId !== owner.botId || s.nodeId !== owner.nodeId || s.accountId !== owner.accountId)
                continue;
            try {
                if (!this.#coord || !this.#admission.checkRuntimeAccess(s).allowed)
                    continue;
                this.#coord.view(s, threadId);
                if (peer.coordWatch === threadId) {
                    this.sendFrame(peer, { t: 'bot/coord/changed', goalId: nodeSha256Hex(Buffer.from(threadId)), revision: 0, lastSeq: 0 });
                }
                else if (s.context.coordTopics)
                    this.resetTopics(peer);
            }
            catch { /* A revoked watch receives no metadata. */ }
        }
    }
    workConnection(conn, s, threadId) {
        const coord = this.#coord, dsh = this.#options.dshDispatch, offered = s.workOffer;
        if (!s.context.workLookup || !s.workDispatch || !coord || !dsh || !offered)
            throw new BotError('capability/unavailable');
        if (conn.work?.threadId === threadId)
            return conn.work;
        conn.work?.close();
        const { botId, accountId } = s;
        const model = this.#admission.workModel(s.scope);
        const context = { ...s.context, threadsSummary: { ...s.context.threadsSummary, activeThreadId: threadId } };
        const actor = { ...s, context, scope: { ...s.scope, threadId } };
        const config = dispatchConfigEnabled(actor) && this.#dispatchConfig;
        const sources = [coord.workSource(actor, !!config)];
        if (config)
            sources.push(config.workSource(actor));
        const send = (frame) => conn.session === s && this.sendFrame(conn, frame);
        const original = new OriginalWork(actor, this.#ledger, coord, config || undefined, dsh, this.#now, send);
        if (config && context.negotiatedCaps.includes(BOT_CAP_WORK_ENTRY))
            sources.push(original.previews());
        const receipts = privateApprovalEnabled(actor) && s.scope.permissions.connectors;
        const files = privateRecordsEnabled(actor) && s.scope.permissions.browser && s.scope.capabilityPacks.includes('browser')
            && offered.includes(BOT_CAP_BROWSER) && context.negotiatedCaps.includes(BOT_CAP_BROWSER);
        if (receipts)
            sources.push(this.#privateService.workSource(actor));
        if (files)
            sources.push(deliverableWorkSource(this.#ledger, this.#sandbox, actor, this.#now));
        const live = () => {
            if (!model || conn.closed || conn.session !== s || s.groupScope || !s.context.coordView || !this.#ledger.spaceScopeReady
                || this.#now() >= s.loginAbsoluteExpiresAt || this.#admission.workModel(s.scope) !== model || !this.#admission.workDispatchEnabled(s.scope)
                || this.#admission.managedSkillSpace(accountId, botId) || this.#ledger.spaces.threadScope(botId, accountId, threadId)
                || !this.#ledger.threads.getThread(botId, accountId, threadId) || this.#ledger.coord.erasing(botId, accountId, threadId))
                return null;
            const check = this.#admission.checkRuntimeAccess(s);
            if (!check.allowed || check.policy.policyRevision !== context.policyRevision)
                return null;
            const policy = this.#admission.getAccountPolicy(check.policy, accountId);
            if (!policy?.permissions.dshDispatch || policy.policyRevision !== s.scope.accountPolicyRevision)
                return null;
            const grant = dsh.turnGrant(s);
            if (!grant?.hosts.length)
                return null;
            const hosts = dsh.authorizedHosts(s);
            const actions = ['status', 'recap', 'artifact', 'readiness', 'errors', 'changes', 'blocker', 'pending'];
            const grants = hosts.filter(h => grant.hosts.some(g => g.hostId === h.hostId && g.grantEpoch === h.grantEpoch))
                .map(h => ({ hostId: h.hostId, grantEpoch: h.grantEpoch, label: h.displayAlias || h.displayName, aliases: [h.displayName], actions }));
            if (!grants.length)
                return null;
            if (files || receipts) {
                if (files && (!policy.permissions.browser || !this.#admission.checkAccountBotAccess(botId, accountId, 'browser').allowed)
                    || receipts && !policy.permissions.connectors)
                    return null;
                grants.push({ hostId: 'bot-local', grantEpoch: s.authEpoch.botGrant, label: '本话题', actions: files ? [...actions, 'content'] : actions });
            }
            return { access: { context, offered, threadId, connectionId: conn.id, loginSessionId: s.loginSessionId,
                    spaceId: null, grantRevision: grant.revision, generation: conn.connectedAt, scene: 'managed-private', allowed: true },
                completeSources: sources.map(source => source.id), hosts: grants };
        };
        const work = new WorkConnection(threadId, live, sources, this.#now, send, conn.workRequests ??= new Map(), original);
        conn.work = work;
        return work;
    }
    async handleRpc(conn, session, frame, livePolicy) {
        try {
            if (session.groupScope && !isBotGroupRpcMethod(frame.method))
                throw new BotError("group/forbidden");
            if (frame.method === "bot/private/toolTrace") {
                if (!conn.traces || !this.#admission.privateChatEnabled(session.accountId, BOT_CAP_TOOL_TRACE)) {
                    conn.traces?.clear();
                    throw new BotError("capability/unavailable");
                }
                const { threadId, turnId } = frame.args;
                const { botId, accountId } = session;
                // Missing, retired, foreign and erased coordinates must be indistinguishable.
                const turn = this.#turnsById.get(turnId);
                const visible = conn.coordThread === threadId && isOwnedBotThreadId(threadId, botId, accountId)
                    && turn?.done && turn.threadId === threadId && !turn.space && this.turnVisible(session, turn)
                    && this.#ledger.spaceScopeReady && !this.#ledger.spaces.threadScope(botId, accountId, threadId)
                    && !this.#ledger.coord.erasing(botId, accountId, threadId) && this.#ledger.threads.getThread(botId, accountId, threadId);
                const value = visible ? conn.traces.read(threadId, turnId) : { schemaVersion: 1, state: "unavailable" };
                this.sendFrame(conn, { t: "res", id: frame.id, ok: true, value });
                return;
            }
            // Never reinterpret an unsupported work query as an ordinary turn.
            if (frame.method === 'bot/work/entry') {
                const { threadId, viewRef, entryRef } = frame.args;
                if (!session.context.workLookup || !session.context.negotiatedCaps.includes(BOT_CAP_WORK_ENTRY)
                    || !session.workOffer?.includes(BOT_CAP_WORK_ENTRY))
                    throw new BotError('capability/unavailable');
                const work = conn.work;
                if (!work || work.threadId !== threadId || this.resolveSessionThreadId(session, threadId) !== threadId)
                    throw scopeDenied();
                const entry = await work.entry(viewRef, entryRef, conn.closedSignal.signal);
                const value = parseBotWorkEntryResult({ schemaVersion: 1, entry });
                if (!value || conn.work !== work || conn.session !== session)
                    throw scopeDenied();
                work.check(true);
                this.sendFrame(conn, { t: 'res', id: frame.id, ok: true, value });
                return;
            }
            if (frame.method === 'bot/work/lookup') {
                if (!session.context.workLookup)
                    throw new BotError('capability/unavailable');
                const { requestId, threadId } = frame.args;
                if (this.resolveSessionThreadId(session, threadId) !== threadId)
                    throw scopeDenied();
                if (this.#ledger.getTurnByRequestId(session.botId, session.accountId, requestId))
                    throw new BotError('turn/request-id-conflict');
                await this.workConnection(conn, session, threadId).lookup(frame.args, conn.closedSignal.signal, value => this.sendFrame(conn, { t: 'res', id: frame.id, ok: true, value }));
                return;
            }
            if (frame.method === "bot/turn/send" && frame.args.workContext && !session.context.workLookup) {
                throw new BotError("capability/unavailable");
            }
            if (conn.work && (frame.method === 'bot/history' || frame.method === 'bot/turn/send')
                && conn.work.threadId !== this.resolveSessionThreadId(session, frame.args.threadId)) {
                conn.work.close();
                delete conn.work;
            }
            const livePerms = this.#admission.getAccountPolicy(livePolicy, session.accountId)?.permissions;
            // A task projection is not a chat, space, queue, approval or history source.
            if ("threadId" in frame.args && isBotCoordTopicId(frame.args.threadId)) {
                if (!this.#coord || !session.context.coordTopics || !livePerms?.dshDispatch)
                    throw new BotError("permission/denied");
                const threadId = String(frame.args.threadId);
                const readers = this.topicReaders(conn, session, threadId);
                let value;
                if (frame.method === "bot/thread/update" && frame.args.title === undefined) {
                    value = { thread: this.#coord.updateTopic(session, threadId, frame.args) };
                }
                else if (frame.method === "bot/thread/delete") {
                    this.#coord.deleteTopic(session, threadId);
                    value = { threadId, deleted: true };
                }
                else
                    throw new BotError("permission/denied");
                for (const peer of readers)
                    this.resetTopics(peer);
                this.sendFrame(conn, { t: "res", id: frame.id, ok: true, value });
                return;
            }
            if (isBotDispatchConfigMethod(frame.method)) {
                if (!this.#dispatchConfig || !dispatchConfigEnabled(session))
                    throw new BotError("capability/unavailable");
                if ((isBotDispatchPlanMethod(frame.method) || (frame.method === "bot/dispatch/revise" && "instruction" in frame.args))
                    && (!session.context.dispatchPlan || !session.context.negotiatedCaps.includes(BOT_CAP_DISPATCH_PLAN)))
                    throw new BotError("capability/unavailable");
                if (!("threadId" in frame.args))
                    throw new BotError("protocol/args-invalid");
                const threadId = this.resolveSessionThreadId(session, String(frame.args.threadId));
                if (threadId !== frame.args.threadId || !this.turnVisible(session, { ...session.scope, threadId }))
                    throw scopeDenied();
                const actor = (session.context.workLookup || session.context.dispatchPlan)
                    && session.context.threadsSummary && session.scope.threadId !== threadId
                    ? { ...session, scope: { ...session.scope, threadId }, context: { ...session.context,
                            threadsSummary: { ...session.context.threadsSummary, activeThreadId: threadId } } } : session;
                const value = await this.#dispatchConfig.rpc(actor, frame.method, frame.args, conn.closedSignal.signal);
                if (conn.closed || !this.#admission.checkRuntimeAccess(session).allowed)
                    return;
                const response = { t: "res", id: frame.id, ok: true, value };
                if (Buffer.byteLength(encodeBotFrame(response)) > this.#maxFrameBytes)
                    throw new BotError("transport/frame-too-large");
                this.sendFrame(conn, response);
                return;
            }
            if (frame.method === "bot/private/lookup" && "namespace" in frame.args
                && BOT_DISPATCH_LOOKUP_NAMESPACES.includes(String(frame.args.namespace))) {
                if (!this.#dispatchConfig || !dispatchConfigEnabled(session))
                    throw new BotError("capability/unavailable");
                const args = parseBotDispatchLookupArgs(frame.args);
                if (!args)
                    throw new BotError("protocol/args-invalid");
                const threadId = this.resolveSessionThreadId(session, args.threadId);
                if (threadId !== args.threadId || !this.turnVisible(session, { ...session.scope, threadId }))
                    throw scopeDenied();
                const value = this.#dispatchConfig.lookup(session, args);
                if (conn.closed || !this.#admission.checkRuntimeAccess(session).allowed)
                    return;
                this.sendFrame(conn, { t: "res", id: frame.id, ok: true, value });
                return;
            }
            if (isBotPrivateMethod(frame.method)) {
                if (!privateRecordsEnabled(session))
                    throw new BotError("capability/unavailable");
                if (frame.method === "bot/private/revise" && (!privateApprovalEnabled(session)
                    || !session.context.privateRevise || !session.context.negotiatedCaps.includes(BOT_CAP_PRIVATE_REVISE)))
                    throw new BotError("capability/unavailable");
                if (!("threadId" in frame.args))
                    throw new BotError("protocol/args-invalid");
                const threadId = this.resolveSessionThreadId(session, frame.args.threadId);
                if (threadId !== frame.args.threadId || !this.turnVisible(session, { ...session.scope, threadId }))
                    throw scopeDenied();
                const rawValue = await this.#privateService.rpc(conn, session, frame.method, frame.args, async (retry) => {
                    const sent = await this.rpcTurnSend(conn, session, { requestId: retry.requestId, threadId, text: "重新查询" }, livePerms, retry);
                    return sent.turnId;
                }, async (requestId, turnId, action) => {
                    const text = replyReadLabels[action.kind];
                    const sent = await this.rpcTurnSend(conn, session, { requestId, threadId, text }, livePerms, undefined, { turnId, action });
                    if (sent.turnId !== turnId)
                        throw new BotError("private/conflict");
                });
                let value = rawValue;
                if (frame.method === "bot/private/records" && this.#dispatchConfig && dispatchConfigEnabled(session) && rawValue && typeof rawValue === "object") {
                    const spaceId = "spaceId" in frame.args && typeof frame.args.spaceId === "string" ? frame.args.spaceId : undefined;
                    const contextId = "contextId" in frame.args && typeof frame.args.contextId === "string" ? frame.args.contextId : undefined;
                    const tasks = parseDispatchRecordsTasks(this.#dispatchConfig.tasksForRecords(session, {
                        threadId, ...(spaceId ? { spaceId } : {}), ...(contextId ? { contextId } : {}),
                    }));
                    if (!tasks)
                        throw new BotError("internal/error");
                    value = { ...rawValue, tasks };
                }
                if (conn.closed || !this.#admission.checkRuntimeAccess(session).allowed)
                    return;
                const response = { t: "res", id: frame.id, ok: true, value };
                if (Buffer.byteLength(encodeBotFrame(response)) > this.#maxFrameBytes)
                    throw new BotError("transport/frame-too-large");
                this.sendFrame(conn, response);
                if (frame.method === "bot/private/records" && this.#dispatchConfig && dispatchConfigEnabled(session) && !conn.closed) {
                    const spaceId = "spaceId" in frame.args && typeof frame.args.spaceId === "string" ? frame.args.spaceId : undefined;
                    const contextId = "contextId" in frame.args && typeof frame.args.contextId === "string" ? frame.args.contextId : undefined;
                    const pending = this.#dispatchConfig.latestPendingPreview(session, {
                        threadId, ...(spaceId ? { spaceId } : {}), ...(contextId ? { contextId } : {}),
                    });
                    if (pending) {
                        let sent = this.#restoredPreviews.get(conn);
                        if (!sent) {
                            sent = new Set();
                            this.#restoredPreviews.set(conn, sent);
                        }
                        if (!sent.has(pending.previewId)) {
                            sent.add(pending.previewId);
                            this.sendFrame(conn, {
                                t: "bot/private/changed",
                                schemaVersion: 1,
                                threadId,
                                kind: "preview",
                                id: pending.previewId,
                                originRef: pending.originRef,
                                revision: pending.originRevision,
                            });
                        }
                    }
                }
                return;
            }
            if (isBotCoordMethod(frame.method)) {
                if (!this.#coord)
                    throw new BotError("capability/unavailable");
                const args = parseBotCoordRpcArgs(frame.method, frame.args);
                if (!args || !livePerms?.dshDispatch || this.resolveSessionThreadId(session, args.threadId) !== args.threadId)
                    throw new BotError("permission/denied");
                if (frame.method === "bot/dispatch/decide" && "confirmId" in args
                    && (this.#ledger.dispatchConfig.hasPreviewForConfirm(args.confirmId) || dispatchConfigEnabled(session)
                        || this.#options.accountDispatchConfigEnabled?.(session.accountId) === true)) {
                    throw new BotError("dispatch/config-mismatch", "use bot/dispatch/confirm with model selection preview");
                }
                if ((frame.method === "bot/coord/plan" || frame.method === "bot/coord/hold" || frame.method === "bot/coord/cancel")
                    && (session.context.coordPlan !== true || !session.context.negotiatedCaps.includes(BOT_CAP_COORD_PLAN))) {
                    throw new BotError("capability/unavailable");
                }
                const value = await this.#coord.rpc(conn, session, frame.method, args);
                const delivered = this.sendFrame(conn, { t: "res", id: frame.id, ok: true, value });
                if (delivered && frame.method === 'bot/coord/plan' && session.context.workLookup && session.context.negotiatedCaps.includes(BOT_CAP_WORK_ENTRY)) {
                    const plan = parseBotCoordResult('bot/coord/plan', value);
                    if (plan) {
                        try {
                            this.workConnection(conn, session, args.threadId).original?.rememberPlan(plan);
                        }
                        catch { /* The original plan remains usable without the optional handoff. */ }
                    }
                }
                return;
            }
            if (isBotRouteRpcMethod(frame.method)) {
                if (!session.context.routeOptions || !session.context.negotiatedCaps.includes(BOT_CAP_ROUTE_OPTIONS)) {
                    throw new BotError("capability/unavailable");
                }
                const args = parseBotRouteRpcArgs(frame.method, frame.args);
                if (!args)
                    throw new BotError("protocol/args-invalid");
                if (!session.context.dshDispatch || !livePerms?.dshDispatch || !this.#options.dshDispatch?.usable(session)
                    || this.resolveSessionThreadId(session, args.threadId) !== args.threadId)
                    throw new BotError("permission/denied");
                const route = conn.route?.threadId === args.threadId ? conn.route : undefined;
                let value;
                if ("sourceMessageId" in args)
                    value = route?.current(args.sourceMessageId) ?? {};
                else {
                    if (!route || route.intentId !== args.intentId)
                        throw new BotError("dsh/target-changed");
                    value = "optionId" in args ? await route.select(args) : route.list(args);
                }
                this.sendFrame(conn, { t: "res", id: frame.id, ok: true, value });
                return;
            }
            if (isTaskRpcMethod(frame.method)) {
                try {
                    const { threadId, ...args } = frame.args;
                    // Never drop confirmed attachments and dispatch a text-only command.
                    if (frame.method === 'bot/task/send' && 'fileReferenceIds' in args) {
                        throw new BotError('capability/unavailable');
                    }
                    // Main-topic-only task paths (queue, execute) compare against this Bot user's main topic.
                    const isMainThread = threadId === botMainThreadId(session.botId, session.accountId);
                    const tasksViewSupported = session.context.tasksView === true
                        && session.context.negotiatedCaps.includes(BOT_CAP_TASKS_VIEW);
                    const taskFilesSupported = tasksViewSupported && this.#options.taskFiles !== undefined
                        && session.context.taskFiles === true && session.context.negotiatedCaps.includes(BOT_CAP_TASK_FILES);
                    if (isTaskFileRpcMethod(frame.method) && !taskFilesSupported)
                        throw new BotError("capability/unavailable");
                    const taskRefusalSupported = session.context.negotiatedCaps.includes(BOT_CAP_TASK_REFUSAL);
                    const taskQueueSupported = tasksViewSupported && this.#options.dshTaskQueue === true
                        && session.context.taskQueue === true && session.context.negotiatedCaps.includes(BOT_CAP_TASK_QUEUE);
                    const executeSupported = this.#options.dshTaskWrites === true && Boolean(this.#options.dshDispatch)
                        && session.context.tasksExecute === true && session.context.negotiatedCaps.includes(BOT_CAP_TASKS_EXECUTE);
                    const bindRefusalSupported = tasksViewSupported && executeSupported && isMainThread
                        && session.context.negotiatedCaps.includes(BOT_CAP_TASK_BIND_REFUSAL);
                    if (isTaskQueueRpcMethod(frame.method)) {
                        if (!taskQueueSupported)
                            throw new BotError("capability/unavailable");
                        if (frame.method === "bot/task/queue/submit"
                            && (!executeSupported || !this.#options.createTaskCall || !this.#options.createTaskLookup)) {
                            throw new BotError("capability/unavailable");
                        }
                        if (!isMainThread)
                            throw new BotError("dsh/target-changed");
                    }
                    if ((isTaskViewRpcMethod(frame.method) || (frame.method === "bot/task/context/read" && args.taskId !== undefined))
                        && !tasksViewSupported) {
                        throw new BotError("capability/unavailable");
                    }
                    if (isTaskExecuteRpcMethod(frame.method)) {
                        if (this.#options.dshTaskWrites !== true || !this.#options.dshDispatch
                            || session.context.tasksExecute !== true || !session.context.negotiatedCaps.includes(BOT_CAP_TASKS_EXECUTE)) {
                            throw new BotError("capability/unavailable");
                        }
                        if (!isMainThread)
                            throw new BotError("dsh/target-changed");
                        if (frame.method === "bot/task/send" && !this.#options.createTaskCall) {
                            throw new BotError("capability/unavailable");
                        }
                        if (frame.method === "bot/task/status" && !this.#options.createTaskLookup) {
                            throw new BotError("capability/unavailable");
                        }
                    }
                    const scope = this.taskScope(session, threadId);
                    const revision = this.#ledger.getDshDispatchSettings(scope.botId, scope.accountId).revision;
                    const assertAccess = () => {
                        const current = this.taskScope(session, threadId);
                        if (conn.closed || current.spaceId !== scope.spaceId || !this.#admission.checkRuntimeAccess(session).allowed
                            || revision !== this.#ledger.getDshDispatchSettings(scope.botId, scope.accountId).revision)
                            throw new BotError("permission/denied");
                    };
                    let value;
                    if (isTaskExecuteRpcMethod(frame.method)) {
                        const timeoutSignal = AbortSignal.any([conn.closedSignal.signal, AbortSignal.timeout(60_000)]);
                        value = await this.#options.dshDispatch.trackTaskOperation(assertAccess, timeoutSignal, async (signal) => {
                            const sources = this.createTaskSources(session, threadId, scope, assertAccess, signal);
                            if (frame.method === "bot/task/send") {
                                const call = this.#options.createTaskCall({ session, scope, authorize: assertAccess, signal });
                                const send = () => this.#ledger.commands.send(scope, String(args.taskId), sources, call);
                                return await (this.#coord ? this.#coord.withSource(conn, session, send) : send());
                            }
                            const lookup = this.#options.createTaskLookup({ session, scope, authorize: assertAccess, signal });
                            return await this.#ledger.commands.status(scope, { taskId: String(args.taskId), commandId: String(args.commandId), requestId: String(args.requestId) }, sources, lookup);
                        });
                    }
                    else {
                        const sources = this.createTaskSources(session, threadId, scope, assertAccess, conn.closedSignal.signal);
                        const taskInteractionsSupported = tasksViewSupported
                            && session.context.taskInteractions === true
                            && session.context.negotiatedCaps.includes(BOT_CAP_TASK_INTERACTIONS);
                        const resolveHost = hostId => {
                            const dispatch = this.#options.dshDispatch;
                            if (!dispatch || !dispatch.usable(session))
                                return null;
                            const settings = this.#ledger.getDshDispatchSettings(session.botId, session.accountId);
                            if (!settings.enabled)
                                return null;
                            const access = this.#admission.checkRuntimeAccess(session);
                            if (!access.allowed)
                                return null;
                            const accountPolicy = this.#admission.getAccountPolicy(access.policy, session.accountId);
                            if (accountPolicy?.status !== "enabled" || accountPolicy.permissions.dshDispatch !== true)
                                return null;
                            const host = accountPolicy.dshHosts?.find(item => item.hostId === hostId);
                            if (!host)
                                return null;
                            if (dispatch.grantEpochForHost(session, hostId) !== host.grantEpoch)
                                return null;
                            const hostName = host.displayAlias || host.displayName;
                            const online = this.#options.isHostOnline?.(hostId, session);
                            return {
                                ...(hostName ? { hostName } : {}),
                                grantEpoch: host.grantEpoch,
                                switchRevision: settings.revision,
                                ...(typeof online === "boolean" ? { online } : {}),
                            };
                        };
                        const createPendingReader = this.#options.createTaskPendingReader;
                        const readPendingHints = taskInteractionsSupported && createPendingReader
                            ? async (target) => {
                                assertAccess();
                                const initialHost = resolveHost(target.hostId);
                                if (!initialHost)
                                    throw new BotError("permission/denied");
                                const hostAuthorize = () => {
                                    assertAccess();
                                    const currentHost = resolveHost(target.hostId);
                                    if (!currentHost
                                        || currentHost.grantEpoch !== initialHost.grantEpoch
                                        || currentHost.switchRevision !== initialHost.switchRevision) {
                                        throw new BotError("permission/denied");
                                    }
                                };
                                const timeoutController = new AbortController();
                                const timer = setTimeout(() => timeoutController.abort(new DOMException("timeout", "TimeoutError")), 8_000);
                                timer.unref?.();
                                const timeoutSignal = AbortSignal.any([conn.closedSignal.signal, timeoutController.signal]);
                                const runRead = async (signal) => {
                                    hostAuthorize();
                                    signal.throwIfAborted();
                                    const reader = createPendingReader({ session, scope, authorize: hostAuthorize, signal });
                                    const raw = await reader(target);
                                    hostAuthorize();
                                    signal.throwIfAborted();
                                    if (raw === null)
                                        return null;
                                    const parsed = parseBotTaskPendingResponse({
                                        taskId: target.taskId,
                                        sessionId: target.sessionId,
                                        revision: 0,
                                        hints: raw,
                                    });
                                    return parsed ? parsed.hints : null;
                                };
                                try {
                                    return this.#options.dshDispatch
                                        ? await this.#options.dshDispatch.trackTaskOperation(hostAuthorize, timeoutSignal, runRead)
                                        : await runRead(timeoutSignal);
                                }
                                finally {
                                    clearTimeout(timer);
                                }
                            }
                            : undefined;
                        const viewCtx = {
                            tasksViewSupported,
                            taskInteractionsSupported,
                            taskQueueSupported, taskRefusalSupported, bindRefusalSupported,
                            taskAnchors: (frame.method === "bot/task/get" || frame.method === "bot/task/command/get")
                                && tasksViewSupported && executeSupported && isMainThread
                                && session.context.taskAnchors === true && session.context.negotiatedCaps.includes(BOT_CAP_TASK_ANCHORS),
                            ...(readPendingHints ? { readPendingHints } : {}),
                            ...(taskFilesSupported ? {
                                readFiles: (taskId) => this.#options.taskFiles.filesForTask(scope, taskId, resolveHost),
                            } : {}),
                            canExecute: this.#options.dshTaskWrites === true
                                && session.context.tasksExecute === true
                                && session.context.negotiatedCaps.includes(BOT_CAP_TASKS_EXECUTE),
                            resolveHost,
                        };
                        const statusPath = executeSupported && this.#options.createTaskLookup !== undefined;
                        if (frame.method === "bot/task/command/get") {
                            if (!viewCtx.taskAnchors || session.context.taskCommandRead !== true
                                || !session.context.negotiatedCaps.includes(BOT_CAP_TASK_COMMAND_READ)) {
                                throw new BotError("capability/unavailable");
                            }
                            assertAccess();
                            value = await this.#ledger.tasks.readCommand(scope, {
                                taskId: String(args.taskId), commandId: String(args.commandId), requestId: String(args.requestId),
                            }, sources, viewCtx);
                        }
                        else if (frame.method === "bot/task/queue/submit" || (frame.method === "bot/task/queue/review" && statusPath)) {
                            // Host-facing queue steps share the execute fence: a revocation aborts the lookup or send.
                            const timeoutSignal = AbortSignal.any([conn.closedSignal.signal, AbortSignal.timeout(60_000)]);
                            value = await this.#options.dshDispatch.trackTaskOperation(assertAccess, timeoutSignal, async (signal) => {
                                const tracked = this.createTaskSources(session, threadId, scope, assertAccess, signal);
                                const lookup = this.#options.createTaskLookup({ session, scope, authorize: assertAccess, signal });
                                if (frame.method === "bot/task/queue/review") {
                                    return await this.#ledger.commands.reviewQueuedRpc(scope, args, tracked, viewCtx, lookup);
                                }
                                const call = this.#options.createTaskCall({ session, scope, authorize: assertAccess, signal });
                                const submit = () => this.#ledger.commands.submitQueued(scope, args, tracked, viewCtx, lookup, call);
                                return await (this.#coord ? this.#coord.withSource(conn, session, submit) : submit());
                            });
                        }
                        else if (frame.method === "bot/task/queue/review") {
                            value = await this.#ledger.commands.reviewQueuedRpc(scope, args, sources, viewCtx);
                        }
                        else if (isTaskQueueRpcMethod(frame.method)) {
                            value = await this.#ledger.tasks.queueRpc(scope, frame.method, args, sources, viewCtx);
                        }
                        else {
                            value = isTaskFileRpcMethod(frame.method)
                                ? await this.handleTaskFileRpc(frame.method, args, {
                                    session, threadId, scope, revision, assertAccess, resolveHost, signal: conn.closedSignal.signal,
                                })
                                : await this.#ledger.tasks.handle(scope, frame.method, args, sources, viewCtx);
                        }
                    }
                    assertAccess();
                    // Keep the host proof local. Shape replayed queue receipts for this connection too.
                    if (isTaskExecuteRpcMethod(frame.method) || frame.method === "bot/task/queue/submit") {
                        value = projectTaskExecuteValue(frame.method, value, { taskRefusalSupported, bindRefusalSupported });
                    }
                    this.sendFrame(conn, { t: "res", id: frame.id, ok: true, value });
                    return;
                }
                catch (error) {
                    // P1-6: Never leak internal SQLite/runtime/DOMException messages on managed task RPC wire errors.
                    // R2 N-10: keep only messages from the curated allow-list below; everything else gets the code default.
                    if (error instanceof BotError) {
                        throw TASK_RPC_SAFE_MESSAGES.has(error.message) ? new BotError(error.code, error.message) : new BotError(error.code);
                    }
                    const errName = error instanceof Error ? error.name : "";
                    if ((isTaskExecuteRpcMethod(frame.method) || frame.method === "bot/task/queue/submit"
                        || frame.method === "bot/task/queue/review") && (errName === "TimeoutError" || errName === "AbortError")) {
                        throw new BotError("dsh/result-unknown");
                    }
                    if (isTaskFileRpcMethod(frame.method) && (errName === "TimeoutError" || errName === "AbortError")) {
                        throw new BotError("dsh/host-offline");
                    }
                    throw new BotError("internal/error");
                }
            }
            if (frame.method.startsWith("bot/schedule/") && (!session.scope.permissions.schedules || !livePerms?.schedules)) {
                throw new BotError("capability/unavailable", "定时任务未对该账号开放");
            }
            if (frame.method.startsWith("bot/personal/settings/") &&
                (!session.context.negotiatedCaps.includes(BOT_CAP_PERSONAL_SETTINGS) ||
                    this.#admission.getBotConfig(session.botId)?.ownerAccountId !== session.accountId)) {
                throw new BotError("permission/denied", "Bot settings require the owner and negotiated capability");
            }
            if (isBotSpaceRpcMethod(frame.method) || isBotKnowledgeRpcMethod(frame.method)) {
                const value = await this.handleSpaceRpc(conn, session, frame.method, frame.args);
                if (!conn.closed && this.#admission.checkRuntimeAccess(session).allowed) {
                    this.sendFrame(conn, { t: "res", id: frame.id, ok: true, value });
                }
                return;
            }
            if (isBotGroupRpcMethod(frame.method)) {
                const value = await this.handleGroupRpc(conn, session, frame);
                if (!conn.closed && this.#admission.checkRuntimeAccess(session).allowed) {
                    this.sendFrame(conn, { t: "res", id: frame.id, ok: true, value });
                }
                return;
            }
            let value;
            switch (frame.method) {
                case "bot/personal/settings/get":
                    value = session.context.agentProfile
                        ? this.#ledger.getPersonalSettingsProfile(session.botId, session.accountId)
                        : this.#ledger.getPersonalSettings(session.botId, session.accountId);
                    break;
                case "bot/personal/settings/set": {
                    if (session.context.agentProfile) {
                        value = this.#ledger.setPersonalSettingsProfile(session.botId, session.accountId, frame.args);
                    }
                    else {
                        const hasExtended = frame.args.personaPreset !== undefined ||
                            frame.args.memoryEnabled !== undefined ||
                            frame.args.inheritAccountMemory !== undefined ||
                            frame.args.disabledSkillIds !== undefined;
                        if (hasExtended) {
                            throw new BotError("capability/unavailable", "agent profile settings were not negotiated");
                        }
                        if (frame.args.instructions === undefined ||
                            !checkBotPersonalLegacyInstructions(frame.args.instructions)) {
                            throw new BotError("protocol/args-invalid", "invalid personal Bot settings");
                        }
                        value = this.#ledger.setPersonalSettings(session.botId, session.accountId, frame.args.expectedRevision, frame.args.instructions);
                    }
                    break;
                }
                case "bot/memory/list": {
                    if (!session.context.memory?.enabled) {
                        throw new BotError("capability/unavailable", "memory capability was not negotiated");
                    }
                    const listed = this.#ledger.memories.list({
                        scope: frame.args.scope,
                        accountId: session.accountId,
                        botId: frame.args.scope === "bot" ? session.botId : undefined,
                        category: frame.args.category,
                        pinnedOnly: frame.args.pinnedOnly,
                        limit: frame.args.limit,
                        offset: frame.args.offset,
                    });
                    value = { scope: frame.args.scope, ...listed };
                    break;
                }
                case "bot/memory/search": {
                    if (!session.context.memory?.enabled) {
                        throw new BotError("capability/unavailable", "memory capability was not negotiated");
                    }
                    const items = this.#ledger.memories.search({
                        scope: frame.args.scope ?? "all",
                        accountId: session.accountId,
                        botId: session.botId,
                        query: frame.args.query,
                        category: frame.args.category,
                        limit: frame.args.limit,
                        includeAccountScope: true,
                    });
                    value = { items };
                    break;
                }
                case "bot/memory/upsert": {
                    if (!session.context.memory?.enabled) {
                        throw new BotError("capability/unavailable", "memory capability was not negotiated");
                    }
                    const res = this.#ledger.memories.upsert({
                        scope: frame.args.scope,
                        accountId: session.accountId,
                        botId: frame.args.scope === "bot" ? session.botId : undefined,
                        memoryId: frame.args.memoryId,
                        category: frame.args.category,
                        key: frame.args.key,
                        content: frame.args.content,
                        tags: frame.args.tags,
                        pinned: frame.args.pinned,
                        locked: frame.args.locked,
                        source: "explicit",
                        actor: "user",
                        maxPerScope: session.context.memory.maxPerScope,
                        now: this.#now(),
                    });
                    value = { item: res.item, created: res.created };
                    break;
                }
                case "bot/memory/delete": {
                    if (!session.context.memory?.enabled) {
                        throw new BotError("capability/unavailable", "memory capability was not negotiated");
                    }
                    const res = this.#ledger.memories.delete({
                        scope: frame.args.scope,
                        accountId: session.accountId,
                        botId: frame.args.scope === "bot" ? session.botId : undefined,
                        memoryId: frame.args.memoryId,
                        actor: "user",
                    });
                    value = { scope: frame.args.scope, memoryId: frame.args.memoryId, deleted: res.deleted };
                    break;
                }
                case "bot/memory/clear": {
                    if (!session.context.memory?.enabled) {
                        throw new BotError("capability/unavailable", "memory capability was not negotiated");
                    }
                    const deletedCount = this.#ledger.memories.clear({
                        scope: frame.args.scope,
                        accountId: session.accountId,
                        botId: frame.args.scope === "bot" ? session.botId : undefined,
                        includeLocked: frame.args.includeLocked,
                    });
                    value = { scope: frame.args.scope, deletedCount };
                    break;
                }
                case "bot/thread/list": {
                    if (!session.context.threadsSummary) {
                        throw new BotError("capability/unavailable", "threads capability was not negotiated");
                    }
                    const threads = this.#engine.listThreads
                        ? await this.#engine.listThreads(session.scope, frame.args)
                        : this.#ledger.threads.listThreads(session.botId, session.accountId, {
                            ...frame.args,
                            now: this.#now(),
                        });
                    // P7: a session without spaces never lists topics bound to a space (titles and summaries stay hidden).
                    const visible = threads.filter(thread => this.topicVisible(session, thread.threadId));
                    if (this.#coord && session.context.coordTopics && this.#options.dshDispatch?.usable(session)) {
                        // Manual threads keep their original slots, even after a downgrade or a change of authority.
                        const remaining = (frame.args.limit ?? BOT_THREAD_MAX_PER_BOT) - visible.length;
                        if (remaining > 0)
                            visible.push(...this.#coord.listTopics(session, frame.args.includeArchived).slice(0, remaining));
                        visible.sort((a, b) => Number(b.isMain) - Number(a.isMain) || Number(b.pinned) - Number(a.pinned)
                            || (b.lastMessageAt ?? b.updatedAt) - (a.lastMessageAt ?? a.updatedAt) || b.createdAt - a.createdAt);
                    }
                    value = { threads: visible.slice(0, frame.args.limit ?? BOT_THREAD_MAX_PER_BOT) };
                    break;
                }
                case "bot/thread/create": {
                    if (!session.context.threadsSummary) {
                        throw new BotError("capability/unavailable", "threads capability was not negotiated");
                    }
                    const thread = this.#engine.createThread
                        ? await this.#engine.createThread(session.scope, frame.args.title)
                        : this.#ledger.threads.createThread(session.botId, session.accountId, frame.args.title, undefined, this.#now());
                    value = { thread };
                    break;
                }
                case "bot/thread/update": {
                    if (!session.context.threadsSummary) {
                        throw new BotError("capability/unavailable", "threads capability was not negotiated");
                    }
                    const { threadId, ...patch } = frame.args;
                    this.assertTopicVisible(session, threadId);
                    const thread = this.#engine.updateThread
                        ? await this.#engine.updateThread(session.scope, threadId, patch)
                        : this.#ledger.threads.updateThread(session.botId, session.accountId, threadId, patch, this.#now());
                    value = { thread };
                    break;
                }
                case "bot/thread/clear": {
                    if (!session.context.threadsSummary) {
                        throw new BotError("capability/unavailable", "threads capability was not negotiated");
                    }
                    this.assertTopicVisible(session, frame.args.threadId);
                    this.clearTraces(session, frame.args.threadId);
                    if (this.#engine.clearThread) {
                        value = await this.#engine.clearThread(session.scope, frame.args.threadId);
                    }
                    else {
                        const cleared = this.#ledger.threads.clearThreadData(session.botId, session.accountId, frame.args.threadId, this.#now());
                        value = { thread: cleared.thread, clearedMessages: cleared.clearedIndexCount };
                    }
                    this.notifyThreadReset(conn, session, frame.args.threadId);
                    break;
                }
                case "bot/thread/delete": {
                    if (!session.context.threadsSummary) {
                        throw new BotError("capability/unavailable", "threads capability was not negotiated");
                    }
                    this.assertTopicVisible(session, frame.args.threadId);
                    this.clearTraces(session, frame.args.threadId);
                    if (this.#engine.deleteThread) {
                        await this.#engine.deleteThread(session.scope, frame.args.threadId);
                    }
                    else {
                        if (this.#ledger.countActiveSchedulesForThread(session.botId, session.accountId, frame.args.threadId) > 0) {
                            throw new BotError("thread/has-active-schedules");
                        }
                        this.#ledger.threads.deleteThreadRecord(session.botId, session.accountId, frame.args.threadId, this.#now());
                    }
                    this.notifyThreadReset(conn, session, frame.args.threadId);
                    value = { threadId: frame.args.threadId, deleted: true };
                    break;
                }
                case "bot/skill/managed/list":
                case "bot/skill/managed/set": {
                    const managed = this.#options.skills?.managed;
                    const ctx = this.buildSkillPermissionContext(session, livePerms);
                    if (!managed || !ctx.managedSkillSpaceId || !session.context.skills)
                        throw new BotError("capability/unavailable");
                    value = frame.method === "bot/skill/managed/list" ? { skills: managed.list(ctx) } : { skill: managed.set(ctx, frame.args) };
                    break;
                }
                case "bot/skill/list": {
                    if (!session.context.skills || !this.#options.skills) {
                        throw new BotError("capability/unavailable", "skills capability was not negotiated");
                    }
                    const profile = this.#ledger.getPersonalSettingsProfile(session.botId, session.accountId);
                    const skillCtx = this.buildSkillPermissionContext(session, livePerms);
                    value = this.#options.skills.listForBot(skillCtx, profile.disabledSkillIds, frame.args);
                    break;
                }
                case "bot/skill/get": {
                    if (!session.context.skills || !this.#options.skills) {
                        throw new BotError("capability/unavailable", "skills capability was not negotiated");
                    }
                    const profile = this.#ledger.getPersonalSettingsProfile(session.botId, session.accountId);
                    const skillCtx = this.buildSkillPermissionContext(session, livePerms);
                    value = {
                        skill: this.#options.skills.getSkill(skillCtx, profile.disabledSkillIds, frame.args.slug, frame.args.source),
                    };
                    break;
                }
                case "bot/skill/upsert": {
                    if (!session.context.skills || !this.#options.skills) {
                        throw new BotError("capability/unavailable", "skills capability was not negotiated");
                    }
                    const profile = this.#ledger.getPersonalSettingsProfile(session.botId, session.accountId);
                    const skillCtx = this.buildSkillPermissionContext(session, livePerms);
                    value = this.#options.skills.upsertPrivateSkill(skillCtx, profile.disabledSkillIds, frame.args);
                    break;
                }
                case "bot/skill/delete": {
                    if (!session.context.skills || !this.#options.skills) {
                        throw new BotError("capability/unavailable", "skills capability was not negotiated");
                    }
                    const deleted = this.#options.skills.deletePrivateSkill(session.accountId, frame.args.slug);
                    value = { slug: frame.args.slug, deleted };
                    break;
                }
                case "bot/connector/access":
                    if (!this.#options.connectorAccess || session.context.connectorAccess !== true || session.groupScope
                        || !session.scope.permissions.connectors || !livePerms?.connectors) {
                        throw new BotError("capability/unavailable");
                    }
                    value = await this.#options.connectorAccess.rpc(session, frame.args);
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
                case "bot/gitlab/connection":
                case "bot/cteam/connection":
                case "bot/obsidian/connection": {
                    const connectors = this.#options.appConnections;
                    if (!connectors || !livePerms?.connectors || !session.scope.permissions.connectors)
                        throw new BotError("capability/unavailable");
                    const actor = appConnectorAccessForSession(this.#admission, session);
                    if (frame.method === "bot/gitlab/connection" && session.context.gitlabConnection === true) {
                        if (frame.args.action === 'get_project_scope' || frame.args.action === 'set_project_scope') {
                            if (session.groupScope || !session.context.workLookup || !session.workOffer?.includes(BOT_CAP_GITLAB_PROJECT_READ)
                                || !session.context.negotiatedCaps.includes(BOT_CAP_GITLAB_PROJECT_READ)
                                || this.#admission.managedSkillSpace(session.accountId, session.botId)
                                || this.#ledger.spaces.threadScope(session.botId, session.accountId, this.resolveSessionThreadId(session)))
                                throw scopeDenied();
                        }
                        value = await connectors.gitlab(actor, frame.args, conn.closedSignal.signal);
                        if (!["view", "list", "test", "get_project_scope"].includes(frame.args.action)) {
                            this.#privateService.invalidate({ accountId: session.accountId });
                            for (const peer of this.#connections) {
                                const other = peer.session;
                                if (peer.closed || !other || other.accountId !== session.accountId || other.nodeId !== session.nodeId)
                                    continue;
                                peer.traces?.clear();
                                if (!other.groupScope && other.context.workLookup && other.context.gitlabConnection
                                    && other.workOffer?.includes(BOT_CAP_GITLAB_PROJECT_READ) && other.context.negotiatedCaps.includes(BOT_CAP_GITLAB_PROJECT_READ)
                                    && this.#admission.checkRuntimeAccess(other).allowed)
                                    this.sendFrame(peer, { t: 'bot/gitlab/project-changed' });
                            }
                        }
                    }
                    else if (frame.method === "bot/cteam/connection" && session.context.cteamConnection === true && livePerms.enterpriseConnectors === true) {
                        value = await connectors.cteam(actor, frame.args, conn.closedSignal.signal);
                    }
                    else if (frame.method === "bot/obsidian/connection" && session.context.obsidianConnection === true) {
                        value = await connectors.obsidian(actor, frame.args, conn.closedSignal.signal);
                    }
                    else {
                        throw new BotError("capability/unavailable");
                    }
                    break;
                }
                case "bot/personal":
                    if (!this.#options.dshDispatch || !session.context.personal || !livePerms?.dshDispatch
                        || this.#admission.getBotConfig(session.botId)?.ownerAccountId !== session.accountId) {
                        throw new BotError("permission/denied");
                    }
                    if (dispatchConfigEnabled(session) || this.#options.accountDispatchConfigEnabled?.(session.accountId) === true) {
                        const pAction = frame.args && typeof frame.args === "object" ? frame.args.action : undefined;
                        if (pAction === "enqueue" || pAction === "edit") {
                            throw new BotError("dispatch/config-mismatch", "personal queue writes require dispatch-config preview confirmation");
                        }
                        if (pAction === "list") {
                            const pArgs = frame.args;
                            value = this.#ledger.personal.inspect(session, pArgs.hostId, pArgs.sessionId);
                            break;
                        }
                    }
                    value = await this.#ledger.personal.request(session, frame.args, conn.closedSignal.signal);
                    if (conn.closed || !this.#admission.checkRuntimeAccess(session).allowed)
                        return;
                    break;
                case "bot/dsh/connection":
                    if (!this.#options.dshDispatch || session.context.dshDispatch !== true || livePerms?.dshDispatch !== true) {
                        throw new BotError("permission/denied");
                    }
                    value = await this.#options.dshDispatch.connection(session, frame.args, conn.closedSignal.signal);
                    break;
                case "bot/turn/send":
                    value = await this.rpcTurnSend(conn, session, frame.args, livePerms);
                    break;
                case "bot/turn/cancel":
                    value = await this.rpcTurnCancel(session, frame.args);
                    break;
                case "bot/turn/subscribe":
                    value = this.rpcTurnSubscribe(conn, session, frame.args);
                    break;
                case "bot/turn/status":
                    value = this.rpcTurnStatus(session, frame.args);
                    break;
                case "bot/history": {
                    const targetThreadId = this.resolveSessionThreadId(session, frame.args.threadId);
                    if (conn.coordThread !== targetThreadId)
                        delete conn.coordWatch;
                    conn.coordThread = targetThreadId;
                    if (frame.args.order === "recent" && !session.context.recentHistory) {
                        throw new BotError("capability/unavailable", "recent history was not negotiated");
                    }
                    const historyScope = targetThreadId === session.scope.threadId
                        ? session.scope
                        : { ...session.scope, threadId: targetThreadId };
                    const historySpaces = this.#options.spaces?.negotiated(session) ? this.#options.spaces : undefined;
                    const page = await this.#engine.listHistory(historyScope, frame.args.cursor, frame.args.limit, frame.args.order, historySpaces ? { spaceActor: historySpaces.actor(session, targetThreadId) } : undefined);
                    const supportsSources = session.context.turnSources === true;
                    const supportsMemory = session.context.memory?.enabled === true;
                    const supportsThreadSuggest = session.context.negotiatedCaps.includes(BOT_CAP_THREAD_SUGGEST);
                    const supportsDispatchReceipts = dispatchReceiptsEnabled(session);
                    const filteredItems = page.items.map(item => {
                        const { turnId, dispatchReceipt, sources, connectorHints, memoryEvents, dshDispatches, threadSuggestion, ...plain } = item;
                        const visibleDispatches = dshDispatches?.filter(receipt => this.canSeeDshHost(session, receipt.hostId));
                        const visibleReceipt = supportsDispatchReceipts && dispatchReceipt && this.canSeeDshHost(session, dispatchReceipt.hostId)
                            ? this.#dispatchConfig?.historyReceipt(session, targetThreadId, dispatchReceipt) : undefined;
                        return {
                            ...(visibleDispatches?.length ? { dshDispatches: visibleDispatches } : {}),
                            ...plain,
                            text: item.messageId.startsWith('work:') ? conn.work?.restore(item.messageId) ?? WORK_RECHECK
                                : projectDispatchReceiptText(item.role, item.messageId, item.text),
                            ...(supportsDispatchReceipts && turnId !== undefined ? { turnId } : {}),
                            ...(visibleReceipt !== undefined ? { dispatchReceipt: visibleReceipt } : {}),
                            ...(supportsSources && sources !== undefined ? { sources } : {}),
                            ...(supportsSources && connectorHints !== undefined ? { connectorHints } : {}),
                            ...(supportsMemory && memoryEvents !== undefined ? { memoryEvents } : {}),
                            ...(supportsThreadSuggest && threadSuggestion !== undefined ? { threadSuggestion } : {}),
                        };
                    });
                    const filteredPage = { ...page, items: filteredItems };
                    const response = { t: "res", id: frame.id, ok: true, value: filteredPage };
                    const hasOptionalMeta = filteredItems.some(item => item.turnId !== undefined || item.dispatchReceipt !== undefined
                        || item.sources !== undefined || item.connectorHints !== undefined || item.memoryEvents !== undefined
                        || item.dshDispatches !== undefined || item.threadSuggestion !== undefined);
                    this.sendFrame(conn, response, hasOptionalMeta ? () => ({
                        ...response,
                        value: {
                            ...page,
                            items: filteredItems.map(({ turnId, dispatchReceipt, sources, connectorHints, memoryEvents, dshDispatches, threadSuggestion, ...item }) => item),
                        },
                    }) : undefined);
                    return;
                }
                case "bot/confirm/respond": {
                    if (this.isGroupTurn(frame.args.turnId) || this.#ledger.privateRecords?.detached(frame.args.turnId)) {
                        throw new BotError("confirm/not-found");
                    }
                    const pending = this.#ledger.listPendingConfirmations(session.botId, session.accountId, this.#now())
                        .find(item => item.confirmId === frame.args.confirmId);
                    if (pending && isCet079ConnectorWriteTool(pending.toolName)) {
                        throw new BotError("permission/denied", "连接器写入必须通过本人私聊确认卡逐次确认");
                    }
                    if (pending && !this.visibleConfirmations(session, [pending]).length)
                        throw scopeDenied();
                    if (pending && !isDshWriteTool(pending.toolName) && frame.args.decision.approved) {
                        const origin = this.#turnsById.get(pending.turnId);
                        if (!origin || (origin.privateApproval && !this.#ledger.privateRecords.card({ ...session.scope, threadId: origin.threadId }, pending.confirmId)))
                            throw new BotError("confirm/not-found");
                    }
                    if (pending && isDshWriteTool(pending.toolName) && (!this.canSeeConfirmation(conn, pending.turnId)
                        || !this.canSeeDshHost(session, pending.argsPreview.hostId))) {
                        throw new BotError("permission/denied");
                    }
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
                }
                case "bot/model/options": {
                    if (session.context.modelOptions !== true || !session.context.negotiatedCaps.includes(BOT_CAP_MODEL_OPTIONS)) {
                        throw new BotError("capability/unavailable", "model options were not negotiated");
                    }
                    const bot = this.#admission.getBotConfig(session.botId);
                    if (!bot)
                        throw new BotError("capability/unavailable", "此 Bot 的模型选项暂不可用");
                    value = this.#admission.describeModelOptions(bot, session.scope, session.context.negotiatedCaps.includes(BOT_CAP_REASONING));
                    break;
                }
                case "bot/model/set": {
                    const { reasoningEffort } = frame.args;
                    if (reasoningEffort !== undefined) {
                        if (!session.context.negotiatedCaps.includes(BOT_CAP_REASONING)) {
                            throw new BotError("capability/unavailable", "reasoning effort was not negotiated");
                        }
                        // A model outside the allowlist is reported by the ledger as turn/model-not-allowed.
                        if (session.scope.allowedModels.includes(frame.args.model) &&
                            !this.#admission.getModelReasoningEfforts(frame.args.model)?.includes(reasoningEffort)) {
                            throw new BotError("protocol/args-invalid", "reasoningEffort is not offered for this model");
                        }
                    }
                    const model = this.#ledger.setUserModel(session.botId, session.accountId, frame.args.model, session.scope.allowedModels, this.#now(), reasoningEffort);
                    this.#engine.onComputerSettingsChanged?.(session.botId, session.accountId);
                    value = reasoningEffort === undefined ? { model } : { model, reasoningEffort };
                    break;
                }
                case "bot/schedule/list": {
                    const filterThreadId = frame.args.threadId
                        ? this.resolveSessionThreadId(session, frame.args.threadId)
                        : undefined;
                    const schedules = await this.#engine.listSchedules(session.scope, filterThreadId);
                    value = { schedules: schedules.filter(item => this.topicVisible(session, item.threadId)) };
                    break;
                }
                case "bot/schedule/create": {
                    const targetThreadId = this.resolveSessionThreadId(session, frame.args.threadId);
                    this.assertTopicVisible(session, targetThreadId);
                    value = {
                        schedule: await this.#engine.createSchedule(session.scope, {
                            ...frame.args,
                            threadId: targetThreadId,
                        }),
                    };
                    break;
                }
                case "bot/schedule/update": {
                    const { scheduleId, ...patch } = frame.args;
                    this.assertScheduleVisible(session, scheduleId);
                    value = { schedule: await this.#engine.updateSchedule(session.scope, scheduleId, patch) };
                    break;
                }
                case "bot/schedule/pause":
                    this.assertScheduleVisible(session, frame.args.scheduleId);
                    await this.#engine.pauseSchedule(session.scope, frame.args.scheduleId);
                    value = { scheduleId: frame.args.scheduleId, status: "paused" };
                    break;
                case "bot/schedule/delete":
                    this.assertScheduleVisible(session, frame.args.scheduleId);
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
                            await this.#engine.suspendAllForUser(session.botId, session.accountId);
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
                case "bot/computer/settings/get":
                case "bot/computer/settings/set": {
                    const computer = this.assertComputerRpcAccess(session, livePolicy);
                    const review = session.context.autoReview && privateApprovalEnabled(session)
                        && session.context.negotiatedCaps.includes(BOT_CAP_AUTO_REVIEW)
                        && this.#admission.autoReviewStage(session.accountId) === session.context.autoReview;
                    const authorized = this.#admission.getAccountPolicy(livePolicy, session.accountId)?.allowedModels;
                    const routing = review && reviewRoutingEnabled(session);
                    const localState = () => this.#options.localReview?.state(session.accountId) ?? "unknown";
                    const project = ({ autoReview, localReviewState, ...base }) => {
                        if (!review)
                            return base;
                        const projected = routing ? { ...base, localReviewState: localState() } : base;
                        // A temporarily unavailable model remains selected, so the user can see and disable it.
                        if (!autoReview || (autoReview.reviewModelId && !authorized?.includes(autoReview.reviewModelId)))
                            return projected;
                        if (routing)
                            return { ...projected, autoReview };
                        const { route, ...legacy } = autoReview;
                        return route === "node" ? base : { ...base, autoReview: legacy };
                    };
                    if (frame.method === "bot/computer/settings/get") {
                        value = project(this.#ledger.getBotComputerSettings(session.botId, session.accountId));
                        break;
                    }
                    if (frame.args.autoReview) {
                        if (!review)
                            throw new BotError("capability/unavailable");
                        const { route, mode, reviewModelId: model } = frame.args.autoReview;
                        const current = this.#ledger.getBotComputerSettings(session.botId, session.accountId);
                        if (current.revision !== frame.args.expectedRevision)
                            throw new BotError("personal/settings-conflict");
                        if (routing && mode === "smart" && !route)
                            throw new BotError("protocol/args-invalid");
                        if ((!routing && route) || (mode === "smart" && !route && current.autoReview?.route === "node")) {
                            throw new BotError("capability/unavailable");
                        }
                        if (route === "node") {
                            const state = localState();
                            if (state === "unauthorized")
                                throw new BotError("permission/denied");
                            if (state !== "ready")
                                throw new BotError("capability/unavailable");
                        }
                        if (model && (!authorized?.includes(model) || !session.scope.allowedModels.includes(model)
                            || !this.#admission.modelCatalog.hasModel(model)))
                            throw new BotError("turn/model-not-allowed");
                        if (route === "selected" && model === (this.#ledger.getUserModel(session.botId, session.accountId, session.scope.allowedModels)
                            ?? session.scope.defaultModel ?? session.scope.allowedModels[0]))
                            throw new BotError("protocol/args-invalid", "请使用复用当前 Bot 模型");
                    }
                    const updated = this.#ledger.setBotComputerSettings(session.botId, session.accountId, frame.args, this.#now());
                    this.#engine.onComputerSettingsChanged?.(session.botId, session.accountId);
                    this.#ledger.appendAudit({
                        at: this.#now(),
                        event: "computer.settings.updated",
                        nodeId: session.nodeId,
                        botId: session.botId,
                        accountId: session.accountId,
                        subject: `enabled:${updated.enabled ? 1 : 0},policy:${updated.execPolicy}`
                            + (frame.args.autoReview ? `,review:${frame.args.autoReview.mode}` : ""),
                        outcome: `rev:${updated.revision}`,
                    });
                    this.clearTraces(session);
                    if (!updated.enabled) {
                        computer.revokeForBot(session.botId, session.accountId, "bot_computer_disabled");
                        this.#engine.onComputerBotDisabled?.(session.botId, session.accountId);
                    }
                    value = project(updated);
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
            if (frame.method.endsWith("/connection"))
                this.#engine.enforceSpaceGrants?.();
            if (frame.method.endsWith("/connection") && "action" in frame.args && !["view", "list", "test", "status", "get"].includes(String(frame.args.action))) {
                for (const peer of this.#connections)
                    if (peer.session?.accountId === session.accountId)
                        peer.traces?.clear();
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
    async resolveTurnTools(session, assertAccess, livePerms, scene = "private") {
        const google = this.#options.google;
        const cli = this.#options.cli;
        const mcp = this.#options.mcp;
        const mail = this.#options.mail;
        const allowed = session.scope.permissions.connectors && livePerms?.connectors === true;
        const cliConnectors = cli && allowed && scene === "private" && session.context.cliConnectors
            ? BOT_CLI_CONNECTORS.filter(connector => cli.isConfigured(connector) && cli.isEnabledForBot(session, connector))
            : [];
        const mailProviders = mail && allowed && session.context.mailConnection
            ? BOT_MAIL_PROVIDERS.filter(provider => mail.isConfigured(provider) && mail.isAvailable(session, provider, scene))
            : [];
        const googleServices = allowed && session.context.googleConnection ? google?.availableServices(session, scene) : undefined;
        const allowPrivateWrite = scene === "private" && allowed && privateApprovalEnabled(session);
        const calendarWriteActions = allowPrivateWrite && session.context.googleConnection && google
            ? google.availableActionsForActor(session, "calendar", () => assertAccess("connectors"), "private")
                .filter((a) => a === "create_event" || a === "update_event" || a === "delete_event")
            : [];
        const gmailWriteActions = allowPrivateWrite && session.context.googleConnection && google
            ? google.availableActionsForActor(session, "gmail", () => assertAccess("connectors"), "private")
                .filter((a) => a === "create_draft" || a === "send")
            : [];
        const driveWriteActions = allowPrivateWrite && session.context.googleConnection && google
            ? google.availableActionsForActor(session, "drive", () => assertAccess("connectors"), "private")
                .filter((a) => a === "create_file")
            : [];
        const mailWriteActions = allowPrivateWrite && session.context.mailConnection && mail && mail.isConfigured("qq")
            ? mail.availableActionsForActor(session, "qq", () => assertAccess("connectors"), "private")
                .filter((a) => a === "create_draft" || a === "mark_read" || a === "mark_unread" || a === "send")
            : [];
        const connectorVersion = () => JSON.stringify([
            ...cliConnectors.map(c => [c, cli.turnVersion(session, c), cli.isEnabledForBot(session, c)]),
            mailProviders.length && [mail.turnVersion(session), mailProviders.map(p => mail.isAvailable(session, p, scene))],
            google && session.context.googleConnection ? [google.turnVersion(session), google.availableServices(session, scene)] : null,
        ]);
        const version = connectorVersion();
        const check = () => {
            assertAccess("connectors");
            if (connectorVersion() !== version)
                throw new BotError("permission/denied");
        };
        const skillPermissionContext = this.buildSkillPermissionContext(session, livePerms, scene);
        return {
            ...(allowed ? { connectorVersion, appConnectorActor: appConnectorAccessForSession(this.#admission, session) } : {}),
            skillPermissionContext,
            ...(session.context.dshDispatch ? { dshSession: session } : {}),
            ...(google && (googleServices?.length || calendarWriteActions.length || gmailWriteActions.length || driveWriteActions.length) ? { google: {
                    services: googleServices ?? [],
                    isAvailable: (service) => {
                        check();
                        return google.availableServices(session, scene).includes(service);
                    },
                    execute: async (request, signal) => {
                        assertAccess("connectors");
                        signal.throwIfAborted();
                        if (!google.availableServices(session, scene).includes(request.service)) {
                            throw new BotError("capability/unavailable", "Google access is unavailable for this Bot");
                        }
                        const result = await google.executeForActor(session, request, () => assertAccess("connectors"), {
                            signal,
                            readOnlyOnly: true,
                            scene,
                        });
                        signal.throwIfAborted();
                        assertAccess("connectors");
                        return result;
                    },
                    ...(calendarWriteActions.length ? {
                        calendarWrite: {
                            allowedActions: calendarWriteActions,
                            resolveSnapshot: (action) => google.resolveSnapshotForActor(session, "calendar", action, () => assertAccess("connectors"), "primary", "private"),
                            inspectEvent: (eventId, signal) => google.inspectCalendarEvent(session, eventId, () => assertAccess("connectors"), { signal }),
                            executeWrite: (request, opts) => google.executeForActor(session, request, () => assertAccess("connectors"), {
                                signal: opts.signal,
                                scene: "private",
                                resourceId: "primary",
                                approvedSnapshot: opts.approvedSnapshot,
                                beforeOutbound: opts.beforeOutbound,
                            }),
                        },
                    } : {}),
                    ...(gmailWriteActions.length ? {
                        gmailWrite: {
                            allowedActions: gmailWriteActions,
                            resolveSnapshot: (action) => google.resolveSnapshotForActor(session, "gmail", action, () => assertAccess("connectors"), undefined, "private"),
                            executeWrite: (request, opts) => google.executeForActor(session, request, () => assertAccess("connectors"), {
                                signal: opts.signal,
                                scene: "private",
                                approvedSnapshot: opts.approvedSnapshot,
                                beforeOutbound: opts.beforeOutbound,
                            }),
                        },
                    } : {}),
                    ...(driveWriteActions.length ? {
                        driveWrite: {
                            allowedActions: driveWriteActions,
                            resolveSnapshot: (action, resourceId, candidateResourceIds) => google.resolveSnapshotForActor(session, "drive", action, () => assertAccess("connectors"), resourceId, "private", undefined, candidateResourceIds),
                            inspectFile: (fileId, signal) => google.inspectDriveFile(session, fileId, () => assertAccess("connectors"), { signal }),
                            executeWrite: (request, opts) => google.executeForActor(session, request, () => assertAccess("connectors"), {
                                signal: opts.signal,
                                scene: "private",
                                resourceId: opts.resourceId,
                                approvedSnapshot: opts.approvedSnapshot,
                                beforeOutbound: opts.beforeOutbound,
                            }),
                        },
                    } : {}),
                } } : {}),
            ...(cli && cliConnectors.length ? {
                cli: {
                    connectors: cliConnectors,
                    isAvailable: (connector) => {
                        check();
                        return cli.isEnabledForBot(session, connector, scene);
                    },
                    execute: async (connector, cliArgs, signal) => {
                        assertAccess("connectors");
                        signal.throwIfAborted();
                        const result = await cli.execute(session, connector, cliArgs, signal, { readOnlyOnly: true, scene });
                        signal.throwIfAborted();
                        assertAccess("connectors");
                        return result;
                    },
                    ...(allowPrivateWrite && cliConnectors.includes("github") ? (() => {
                        const allowedActions = cli.availableActionsForSession(session, "github", "github", "private")
                            .filter((a) => a === "create_issue" || a === "comment_issue" || a === "create_pr" || a === "comment_pr");
                        return allowedActions.length ? {
                            githubWrite: {
                                allowedActions,
                                resolveSnapshot: (action, repo) => cli.resolveSnapshotForSession(session, "github", "github", action, repo, "private"),
                                executeWrite: (cliArgs, opts) => cli.execute(session, "github", cliArgs, opts.signal, {
                                    scene: "private",
                                    approvedSnapshot: opts.approvedSnapshot,
                                    beforeOutbound: opts.beforeOutbound,
                                }),
                            },
                        } : {};
                    })() : {}),
                    ...(allowPrivateWrite && cliConnectors.includes("feishu") ? (() => {
                        const allowedCalendarActions = cli.availableActionsForSession(session, "feishu", "calendar", "private")
                            .filter((a) => a === "create_event");
                        const allowedImActions = cli.availableActionsForSession(session, "feishu", "im", "private")
                            .filter((a) => a === "send");
                        return (allowedCalendarActions.length || allowedImActions.length) ? {
                            feishuWrite: {
                                allowedCalendarActions,
                                allowedImActions,
                                resolveSnapshot: (service, action) => cli.resolveSnapshotForSession(session, "feishu", service, action, undefined, "private"),
                                executeWrite: (cliArgs, opts) => cli.execute(session, "feishu", cliArgs, opts.signal, {
                                    scene: "private",
                                    approvedSnapshot: opts.approvedSnapshot,
                                    beforeOutbound: opts.beforeOutbound,
                                }),
                            },
                        } : {};
                    })() : {}),
                },
            } : {}),
            ...(mcp && allowed && session.context.mcpConnections ? {
                listUserMcpServers: () => { check(); return mcp.listServersForTurn(session, scene); },
                loadUserMcpTools: async (signal, serverIds) => {
                    check();
                    return mcp.loadToolsForTurn(session, this.#ledger, signal, serverIds, scene);
                },
            } : {}),
            ...(mail && (mailProviders.length || mailWriteActions.length) ? {
                mail: {
                    providers: mailProviders,
                    isAvailable: (provider) => {
                        check();
                        return mail.isAvailable(session, provider, scene);
                    },
                    execute: async (request, signal) => {
                        assertAccess("connectors");
                        signal.throwIfAborted();
                        const result = await mail.executeForActor(session, request, () => assertAccess("connectors"), {
                            signal,
                            readOnlyOnly: true,
                            scene,
                        });
                        signal.throwIfAborted();
                        assertAccess("connectors");
                        return result;
                    },
                    ...(mailWriteActions.length ? {
                        mailWrite: {
                            provider: "qq",
                            allowedActions: mailWriteActions,
                            resolveSnapshot: (action) => mail.resolveSnapshotForActor(session, "qq", action, () => assertAccess("connectors"), "private"),
                            inspectMessage: async (uid, folder, signal) => {
                                const res = await mail.executeForActor(session, { action: "read", provider: "qq", uid, ...(folder ? { folder } : {}) }, () => assertAccess("connectors"), { signal, readOnlyOnly: true, scene: "private" });
                                if (res.action !== "read")
                                    throw new BotError("mail/connect-failed", "无法读取目标邮件元数据");
                                return res.message;
                            },
                            executeWrite: (request, opts) => mail.executeForActor(session, request, () => assertAccess("connectors"), {
                                signal: opts.signal,
                                scene: "private",
                                approvedSnapshot: opts.approvedSnapshot,
                                beforeOutbound: opts.beforeOutbound,
                            }),
                        },
                    } : {}),
                },
            } : {}),
        };
    }
    async rpcTurnSend(conn, session, args, livePerms, retryRead, read) {
        const dedicated = !!(retryRead || read);
        const threadId = this.resolveSessionThreadId(session, args.threadId);
        if (conn.workRequests?.has(args.requestId))
            throw new BotError('turn/request-id-conflict');
        const workModel = session.context.workLookup && !dedicated && !args.attachments?.length && !args.spaceTarget
            && !this.#ledger.spaces.threadScope(session.botId, session.accountId, threadId)
            ? this.#admission.workModel(session.scope, args.modelOverride) : undefined;
        if (args.workContext && (!workModel || workModel !== this.#admission.workModel(session.scope)))
            throw new BotError('permission/denied');
        // P7: only sessions that negotiated spaces may target a space or use a topic bound to one.
        const spaces = this.#options.spaces?.negotiated(session) ? this.#options.spaces : undefined;
        if (args.spaceTarget !== undefined && !spaces)
            throw new BotError("capability/unavailable", "spaces were not negotiated");
        if (!spaces && this.#ledger.spaces.threadScope(session.botId, session.accountId, threadId))
            throw scopeDenied();
        const argsDigest = nodeSha256Hex(Buffer.from(botValueCanonicalJson({
            text: args.text,
            threadId,
            attachments: (args.attachments ?? []).map(a => ({ id: a.attachmentId, sha256: a.sha256 })),
            modelOverride: args.modelOverride ?? null,
            ...(args.workContext && { workContext: args.workContext }),
            ...(retryRead ? { retryRead } : {}),
            ...(read ? { replyAction: read.action } : {}),
            ...(args.spaceTarget !== undefined ? { spaceTarget: args.spaceTarget } : {}),
        }), "utf8"));
        // Dedup / attach if same requestId is already buffered in memory
        const rk = this.reqKey(session.botId, session.accountId, args.requestId);
        const existingTurnId = this.#turnsByReqKey.get(rk);
        if (existingTurnId) {
            const existingBuf = this.#turnsById.get(existingTurnId);
            if (existingBuf) {
                if (!this.turnVisible(session, existingBuf))
                    throw scopeDenied();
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
        const turnId = read?.turnId ?? `turn_${randomBytes(10).toString("base64url")}`;
        const controller = new AbortController();
        const buf = {
            privateApproval: !dedicated && privateApprovalEnabled(session),
            ...(workModel && { readConnectionId: conn.id }),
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
        let spaceActor;
        let spaceTarget;
        if (spaces) {
            this.#ledger.threads.resolveOwnedThread(session.botId, session.accountId, threadId, this.#now());
            spaceActor = spaces.actor(session, threadId);
            const live = spaceActor();
            if (!live)
                throw scopeDenied();
            if (args.spaceTarget !== undefined) {
                // The main topic stays general: it is never bound and never opens a temporary context.
                if (threadId === botMainThreadId(session.botId, session.accountId))
                    throw scopeDenied("scope/denied: the main topic stays general");
                // The App's explicit choice: an empty unbound topic takes it as its primary space; otherwise a
                // space other than the primary one runs in a temporary context keyed by this user message.
                if (spaces.router.bindable(spaceActor))
                    spaces.router.bindThread(spaceActor, args.spaceTarget);
                else if (!spaces.router.allowedSpace(live, args.spaceTarget))
                    throw scopeDenied();
                else
                    spaceTarget = { spaceId: args.spaceTarget, messageId: `user:${turnId}` };
            }
            // Fail fast on a bound topic the session may no longer use (the engine re-checks every step).
            if (!spaceTarget && this.#ledger.spaces.threadScope(session.botId, session.accountId, threadId))
                spaces.router.route(spaceActor);
        }
        const onToolTrace = conn.traces && !dedicated && !args.spaceTarget && !this.#ledger.spaces.threadScope(session.botId, session.accountId, threadId)
            ? conn.traces?.begin(threadId, turnId) : undefined;
        const tools = dedicated ? {} : await this.resolveTurnTools(session, assertAccess, livePerms);
        const readModel = workModel && workModel === this.#admission.workModel(session.scope) ? workModel : undefined;
        const work = readModel && session.workDispatch
            ? this.workConnection(conn, session, threadId) : undefined;
        const services = readModel && session.scope.permissions.connectors && livePerms?.connectors && !spaceActor && !args.workContext?.viewRef;
        if (args.workContext && !work && !services)
            throw new BotError('permission/denied');
        if (!dedicated && session.context.tasks && !args.attachments?.length && this.#options.dshDispatch?.usable(session)
            && !spaceTarget && this.#ledger.spaces.threadScope(session.botId, session.accountId, threadId) === null) {
            this.#ledger.rememberTaskInput(this.taskScope(session, threadId), `user:${turnId}`, args.text);
        }
        const selectedRoutes = [];
        let lastPlanItem = 0;
        const routeChoice = async (targets, signal, checkTurn) => {
            const active = this.#turnsById.get(turnId);
            if (!active || active.done || conn.closed || !targets.options().length)
                return;
            if (conn.route) {
                if (!session.context.dispatchPlan || !lastPlanItem || !targets.planItem || targets.planItem <= lastPlanItem
                    || (conn.route.current(`user:${turnId}`).revision ?? 0) <= 1)
                    return;
                // Earlier selections must remain valid until the complete plan has been checked.
                selectedRoutes.push(conn.route);
            }
            const check = () => {
                checkTurn();
                if (conn.closed || conn.session !== session || active.done || !this.turnVisible(session, active)) {
                    throw new BotError("permission/denied");
                }
            };
            check();
            const route = new RouteOptions(threadId, `user:${turnId}`, targets, check, AbortSignal.any([signal, conn.closedSignal.signal, controller.signal]));
            conn.route = route;
            lastPlanItem = targets.planItem ?? 0;
            active.routeConnectionId = conn.id;
            this.emitTurnEvent(active, { type: "tool_progress", turnId, threadId, toolCallId: route.intentId,
                toolName: "bot_resolve_execution_target", phase: "progress", at: this.#now() });
            return route.wait();
        };
        if (conn.coordThread !== threadId)
            delete conn.coordWatch;
        conn.coordThread = threadId;
        const personalText = !dedicated && !spaceTarget && !args.attachments?.length && !this.#ledger.spaces.threadScope(session.botId, session.accountId, threadId)
            ? args.text : undefined;
        const iterable = this.#engine.sendTurnStream({
            ...(personalText !== undefined ? this.#coord?.hooks(conn, session, threadId, turnId, assertAccess, personalText) : {}),
            scope: threadId === session.scope.threadId ? session.scope : { ...session.scope, threadId },
            ...(!dedicated && session.context.routeOptions && !args.attachments?.length ? { routeChoice } : {}),
            ...(this.#dispatchConfig && dispatchConfigEnabled(session) ? {
                verifyConfigDelivery: (dispatchId, attemptId) => this.#dispatchConfig.verifyDelivery(session, { threadId }, dispatchId, attemptId, controller.signal),
                presentDispatchSheet: async (choice) => this.#dispatchConfig.presentVerified(session, { threadId }, turnId, `user:${turnId}`, choice, controller.signal),
                pendingDispatchContext: this.#dispatchConfig.pendingContextSummary(session, { threadId }),
                dispatchContextSummary: this.#dispatchConfig.dispatchContextSummary(session, { threadId }),
            } : {}),
            ...(privateRecordsEnabled(session) ? { privateRecords: true } : {}),
            ...(onToolTrace && { onToolTrace }),
            ...(replyActionsEnabled(session) ? { replyActions: true } : {}),
            ...(read ? { replyAction: read.action, appConnectorActor: appConnectorAccessForSession(this.#admission, session) } : {}),
            ...(buf.privateApproval ? { privateApproval: true } : {}),
            ...(buf.privateApproval && personalText !== undefined && session.context.autoReview
                && session.context.negotiatedCaps.includes(BOT_CAP_AUTO_REVIEW)
                ? { autoReview: { stage: session.context.autoReview, disconnected: conn.closedSignal.signal,
                        routing: reviewRoutingEnabled(session) } } : {}),
            ...(retryRead ? { retryRead } : {}),
            turnId,
            requestId: args.requestId,
            threadId,
            text: args.text,
            attachments: args.attachments,
            modelOverride: args.modelOverride,
            signal: controller.signal,
            ...(!dedicated && session.context.negotiatedCaps.includes(BOT_CAP_THREAD_SUGGEST) ? { threadSuggest: true } : {}),
            ...tools,
            ...(readModel && (services || work) && { workContext: args.workContext, work, workModel: readModel,
                ...(services && {
                    readSession: session,
                    readTrial: () => managedReads({
                        session: { ...session, scope: { ...session.scope, threadId } }, options: this.#options,
                        text: args.text, turnId, timeZone: args.workContext?.timeZone ?? '', now: this.#now,
                        watchGrants: check => {
                            const checks = conn.readChecks ??= new Set();
                            checks.add(check);
                            return () => checks.delete(check);
                        },
                        assertAccess: () => {
                            if (conn.work !== work || conn.session !== session || conn.closed || conn.coordThread !== threadId
                                || this.#now() >= session.loginAbsoluteExpiresAt || !this.#ledger.spaceScopeReady
                                || this.#admission.workModel(session.scope) !== readModel || this.#admission.managedSkillSpace(session.accountId, session.botId)
                                || this.#ledger.spaces.threadScope(session.botId, session.accountId, threadId)
                                || !this.#ledger.threads.getThread(session.botId, session.accountId, threadId)
                                || this.#ledger.coord.erasing(session.botId, session.accountId, threadId))
                                throw scopeDenied();
                            controller.signal.throwIfAborted();
                            assertAccess('connectors');
                            work?.check();
                        },
                    }, grants => work ? work.trial(args.requestId, args.text, readModel, args.workContext, grants) : {
                        // A connector-only turn has no host inventory, work reader, original card or dispatch adapter.
                        snapshot: () => {
                            const checked = this.#admission.checkRuntimeAccess(session);
                            if (!checked.allowed || checked.policy.policyRevision !== session.context.policyRevision
                                || this.#admission.getAccountPolicy(checked.policy, session.accountId)?.policyRevision !== session.scope.accountPolicyRevision)
                                return null;
                            return { access: { context: { ...session.context, threadsSummary: { ...session.context.threadsSummary, activeThreadId: threadId } },
                                    offered: session.workOffer, threadId, connectionId: conn.id, loginSessionId: session.loginSessionId,
                                    spaceId: null, grantRevision: session.context.policyRevision, generation: conn.connectedAt, scene: 'managed-private', allowed: true },
                                modelId: readModel, revision: session.context.policyRevision, toolCalls: true, allowBusiness: true,
                                only: null, exclude: [], services: grants() };
                        },
                    }),
                }),
                workHandoff: work?.original?.forTurn(turnId, args.requestId, args.workContext, controller.signal, () => {
                    if (conn.work !== work || conn.session !== session || conn.closed || conn.coordThread !== threadId)
                        throw scopeDenied();
                    controller.signal.throwIfAborted();
                    assertAccess('dshDispatch');
                    work.check();
                }) }),
            ...(spaceActor ? { spaceActor } : {}),
            ...(spaceTarget ? { spaceTarget } : {}),
            assertAccess,
        });
        const iterator = iterable[Symbol.asyncIterator]();
        // Wait for the first event before replying so preflight errors surface directly on the RPC response.
        // Status queries can see the pending send before preflight writes an intent or registers a live buffer.
        const pendingKey = JSON.stringify([rk, threadId]);
        this.#pendingTurnSends.set(pendingKey, (this.#pendingTurnSends.get(pendingKey) ?? 0) + 1);
        let firstStep;
        try {
            firstStep = await (this.#coord ? this.#coord.withSource(conn, session, () => iterator.next(), turnId, personalText) : iterator.next());
        }
        finally {
            const remaining = this.#pendingTurnSends.get(pendingKey) - 1;
            if (remaining > 0)
                this.#pendingTurnSends.set(pendingKey, remaining);
            else
                this.#pendingTurnSends.delete(pendingKey);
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
            ? { ...buf, model: firstEvent.model, startedAt: firstEvent.startedAt, ...(firstEvent.space ? { space: firstEvent.space } : {}) }
            : buf;
        this.registerTurnBuffer(liveBuf);
        // Pump first event and remaining stream in background (detached from WS disconnect)
        const pump = () => this.pumpTurnStream(liveBuf, firstEvent, iterator, session);
        void (this.#coord ? this.#coord.withSource(conn, session, pump, turnId, personalText) : pump()).finally(() => {
            for (const route of selectedRoutes)
                route.close();
            if (conn.route?.sourceMessageId === `user:${turnId}`) {
                conn.route.close();
                delete conn.route;
            }
        });
        return {
            turnId: liveBuf.turnId,
            requestId: liveBuf.requestId,
            threadId: liveBuf.threadId,
            status: "started",
            model: liveBuf.model,
        };
    }
    registerTurnBuffer(buf) {
        this.#privateService.invalidate(buf);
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
        if (event.type === "tool_progress" && isBotInternalTool(event.toolName))
            return;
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
                    ...(event.space !== undefined ? { space: event.space } : {}),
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
                    pushEventId: makeBotPushEventId(this.#admission.nodeId, buf.botId, "bot/confirm-request", buf.threadId, `${buf.botId}:${buf.accountId}:${event.confirmation.confirmId}`, nodeSha256Hex),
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
                    ...(event.text !== undefined ? { text: /^(work|read):/.test(event.assistantMessageId ?? '') ? WORK_RECHECK : event.text } : {}),
                    ...(event.assistantMessageId !== undefined ? { assistantMessageId: event.assistantMessageId } : {}),
                    ...(event.sources !== undefined ? { sources: event.sources } : {}),
                    ...(event.connectorHints !== undefined ? { connectorHints: event.connectorHints } : {}),
                    ...(event.memoryEvents !== undefined ? { memoryEvents: event.memoryEvents } : {}),
                    ...(event.dshDispatches !== undefined ? { dshDispatches: event.dshDispatches } : {}),
                    ...(event.threadSuggestion !== undefined ? { threadSuggestion: event.threadSuggestion } : {}),
                    ...(event.usage !== undefined ? { usage: event.usage } : {}),
                    ...(event.deliverables !== undefined ? { deliverables: event.deliverables } : {}),
                    ...(event.error !== undefined ? { error: event.error } : {}),
                    finishedAt: event.finishedAt,
                    ...(!this.#ledger.privateRecords?.detached(buf.turnId) && (event.status === "completed" || event.status === "failed" || event.status === "incomplete")
                        ? {
                            pushEventId: makeBotPushEventId(this.#admission.nodeId, buf.botId, "bot/turn-ended", buf.threadId, `${buf.botId}:${buf.accountId}:${event.turnId}`, nodeSha256Hex),
                        }
                        : {}),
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
            if (buf.space && !this.turnVisible(sub.session, buf)) {
                // End an existing subscription without leaking a late delta, result, tool arguments or evidence.
                this.sendFrame(sub, { t: "bot/turn/terminal", turnId: buf.turnId, requestId: buf.requestId,
                    threadId: buf.threadId, seq, status: "failed", finishedAt: this.#now(), error: new BotError("permission/denied").toWire() });
                buf.subscribers.delete(sub);
                continue;
            }
            const lastSent = sub.lastSentSeqByTurn.get(buf.turnId) ?? 0;
            if (seq > lastSent) {
                // Only the initiating connection gets this single live copy. The retained frame is already redacted.
                if (event.type === 'terminal' && frame.t === 'bot/turn/terminal' && event.assistantMessageId?.startsWith('read:')
                    && sub.id === buf.readConnectionId && sub.coordThread === buf.threadId) {
                    this.sendFrame(sub, { ...frame, text: event.text });
                }
                else
                    this.sendFrame(sub, frame);
                sub.lastSentSeqByTurn.set(buf.turnId, seq);
            }
        }
        if (event.type === "terminal") {
            this.#privateService.tick();
            if (!this.#ledger.coord.detached(buf.turnId) && !this.#ledger.privateRecords?.detached(buf.turnId))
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
        const { requestId } = args;
        const threadId = this.resolveSessionThreadId(session, args.threadId);
        const record = this.#ledger.getTurnByRequestId(session.botId, session.accountId, requestId);
        if (record) {
            const owner = this.#turnsById.get(record.turnId) ?? this.#ledger.privateRecords?.visibility(record.turnId);
            if (record.threadId !== threadId || !this.turnVisible(session, owner ? { ...owner, turnId: record.turnId } : record)) {
                return { requestId, status: "unknown" };
            }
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
        if (liveTurn?.threadId === threadId && !liveTurn.done && this.turnVisible(session, liveTurn)) {
            return { requestId, turnId: liveTurn.turnId, status: "running" };
        }
        return { requestId, status: this.#pendingTurnSends.has(JSON.stringify([key, threadId])) ? "running" : "unknown" };
    }
    async rpcTurnCancel(session, args) {
        const stored = this.#ledger.getTurnById(args.turnId);
        if (!stored || stored.threadId.startsWith("group:") || stored.botId !== session.botId || stored.accountId !== session.accountId) {
            throw new BotError("turn/not-found");
        }
        const buf = this.#turnsById.get(args.turnId);
        if (privateRecordsEnabled(session) && !args.threadId)
            throw new BotError("protocol/args-invalid");
        const threadId = this.resolveSessionThreadId(session, args.threadId ?? stored.threadId);
        if (stored.threadId !== threadId || (buf && (buf.threadId !== threadId || buf.requestId !== stored.requestId))
            || !this.turnVisible(session, buf ?? stored))
            throw scopeDenied();
        if (stored.status !== "dispatched" && stored.status !== "intent") {
            if (stored.status !== "cancelled")
                throw new BotError("turn/not-found");
            return { cancelled: true, turnId: args.turnId };
        }
        // A missing or retired transport handle cannot be replaced by the account's current turn.
        if (!buf || buf.done || buf.controller.signal.aborted)
            throw new BotError("turn/not-found");
        await this.#engine.cancelTurn({ ...session.scope, threadId }, args.turnId, args.reason);
        return { cancelled: true, turnId: args.turnId };
    }
    rpcTurnSubscribe(conn, session, args) {
        const threadId = args.threadId ? this.resolveSessionThreadId(session, args.threadId) : undefined;
        let target;
        if (args.turnId) {
            const candidate = this.#turnsById.get(args.turnId);
            if (candidate) {
                if (candidate.botId !== session.botId || candidate.accountId !== session.accountId) {
                    throw new BotError("permission/denied", "cannot subscribe to another user's turn");
                }
                // P7: the named topic must be the turn's own, and the turn must be visible to this session.
                if ((threadId !== undefined && candidate.threadId !== threadId) || !this.turnVisible(session, candidate))
                    throw scopeDenied();
                target = candidate;
            }
        }
        else {
            // Latest visible turn, within the named topic when one is given.
            const ids = this.#turnsByUser.get(this.userKey(session.botId, session.accountId)) ?? [];
            for (let i = ids.length - 1; i >= 0 && !target; i--) {
                const candidate = this.#turnsById.get(ids[i]);
                if (candidate && (threadId === undefined || candidate.threadId === threadId) && this.turnVisible(session, candidate))
                    target = candidate;
            }
        }
        const pendingConfirmations = this.visibleConfirmations(session, this.#ledger.listPendingConfirmations(session.botId, session.accountId, this.#now()).filter(item => (!threadId || this.#ledger.getTurnById(item.turnId)?.threadId === threadId)
            && !this.isGroupTurn(item.turnId) && this.canSeeConfirmation(conn, item.turnId)
            && (!isDshWriteTool(item.toolName) || this.canSeeDshHost(session, item.argsPreview.hostId))));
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
        const toReplay = gap ? [] : target.events.filter(e => e.seq > afterSeq);
        const replayed = toReplay.length;
        if (!gap && toReplay.length > 0) {
            // Queue replay frames right after RPC response flushes, and defer joining live fanout
            // until replay + any events emitted before the callback have been sent strictly in seq order.
            // Otherwise a live frame emitted before setImmediate advances client seq and causes replay drops.
            const original = target;
            setImmediate(() => {
                if (this.#turnsById.get(original.turnId) !== original || conn.session !== session || conn.closed
                    || !this.turnVisible(session, original))
                    return;
                const ordered = original.events.filter(e => e.seq > afterSeq);
                for (const item of ordered) {
                    if (conn.closed)
                        return;
                    const check = this.#admission.checkRuntimeAccess(session);
                    if (!check.allowed) {
                        this.revokeConnection(conn, check.revokeReason, check.currentEpoch);
                        return;
                    }
                    this.sendFrame(conn, item.frame);
                    conn.lastSentSeqByTurn.set(original.turnId, Math.max(conn.lastSentSeqByTurn.get(original.turnId) ?? 0, item.seq));
                }
                if (!original.done && !conn.closed) {
                    original.subscribers.add(conn);
                }
            });
        }
        else if (!target.done) {
            target.subscribers.add(conn);
        }
        return {
            subscribed: true,
            turnId: target.turnId,
            active: !target.done,
            replayed,
            gap,
            lastSeq: target.seq,
            activeTurn: target.done ? null : this.getActiveTurnSnapshot(session.botId, session.accountId),
            pendingConfirmations,
        };
    }
}
