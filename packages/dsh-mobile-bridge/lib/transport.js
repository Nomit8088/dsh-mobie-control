/**
 * Tailnet WSS transport for mobile/v3 business connections, with canonical-JSON
 * platform handshake, per-binding supersede, app-level ping, idle timeout, and
 * outbound backpressure (docs/shared/platform.md & protocol.md).
 */
import { createServer } from "node:https";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const wsModule = require("ws");
const RealWebSocket = (wsModule.WebSocket ?? wsModule);
const RealWebSocketServer = (wsModule.WebSocketServer ?? wsModule.Server);
import { CLOSE_CODES, DEFAULT_LIMITS, MAX_CONNECTIONS_PER_HOST, OUTBOUND_BUFFER_MAX_BYTES, OUTBOUND_BUFFER_MAX_FRAMES, BridgeError, toWireError, encodeFrame, frameByteLength, makeBye, makeErrorFrame, makePong, makeResError, parseInboundFrame, isTailnetHost, PLATFORM_BUSINESS_PATH, PLATFORM_REQUIRED_CAPABILITIES, parsePlatformCanonicalWire, platformCanonicalJson, } from "@dsh-mobile/protocol";
/**
 * Pure, side-effect-free upgrade routing. Matches `rawTarget` byte-exactly
 * (no `new URL` normalization) and accepts only `/mobile/v3` when available.
 */
export function decideTransportUpgrade(rawTarget, platformRequired, platformAvailable) {
    if (rawTarget.includes("?") || rawTarget.includes("#")) {
        return { action: "reject", status: 404, reason: "non-canonical target" };
    }
    if (rawTarget === PLATFORM_BUSINESS_PATH) {
        if (platformAvailable)
            return { action: "v3" };
        return {
            action: "reject",
            status: platformRequired ? 503 : 404,
            reason: "platform business path unavailable",
        };
    }
    return { action: "reject", status: 404, reason: "unknown path" };
}
const CHALLENGE_TIMEOUT_MS = 30_000;
function closeCodeFor(error) {
    switch (error.code) {
        case "protocol/version-unsupported":
        case "protocol/unsupported-capability":
        case "protocol/bad-frame":
            return CLOSE_CODES.versionUnsupported;
        case "transport/frame-too-large":
            return CLOSE_CODES.frameTooLarge;
        case "transport/rate-limited":
            return CLOSE_CODES.rateLimited;
        case "transport/backpressure":
            return CLOSE_CODES.backpressure;
        case "transport/idle-timeout":
            return CLOSE_CODES.idleTimeout;
        case "auth/binding-revoked":
            return CLOSE_CODES.revoked;
        case "auth/challenge-expired":
            return CLOSE_CODES.authTimeout;
        default:
            return CLOSE_CODES.authFailed;
    }
}
export class MobileConnection {
    id;
    remoteIp;
    openedAt;
    transportKind;
    generation = 0;
    negotiatedCapabilities = [];
    state = "awaiting-hello";
    bindingId;
    deviceId;
    authEpoch;
    /** Always true for mobile/v3 platform business connections. */
    platformMode = true;
    /** The verified platform principal once the business handshake is accepted. */
    platformPrincipal;
    platformContext;
    /** The full admission authorization (principal + binding + deadlines) captured at accept. */
    platformAuthorization;
    platformSession;
    challengeTimer;
    idleTimer;
    closedNotified = false;
    pendingFrames = 0;
    publicationScope;
    lifetime = new AbortController();
    /** Aborted when this socket leaves the authenticated generation. */
    get signal() { return this.lifetime.signal; }
    transport;
    socket;
    now;
    constructor(transport, socket, remoteIp, now, transportKind = "tailnet") {
        this.transport = transport;
        this.socket = socket;
        this.now = now;
        this.transportKind = transportKind;
        this.id = "conn_" + Math.random().toString(36).slice(2, 10);
        this.remoteIp = remoteIp;
        this.openedAt = now();
        socket.on("message", (data, isBinary) => void this.handleMessage(data, isBinary));
        socket.on("close", (code, reason) => this.handleSocketClose(code, reason.toString()));
        socket.on("error", (error) => this.transport.log("warn", "mobile connection error: " + error.message));
        this.platformSession = transport.deps.platformTransport?.createSession();
        this.challengeTimer = setTimeout(() => {
            if (this.state === "awaiting-hello")
                this.closeWithError(new BridgeError("auth/challenge-expired"));
        }, CHALLENGE_TIMEOUT_MS);
        this.challengeTimer.unref?.();
    }
    async handleMessage(data, isBinary) {
        this.touchIdle();
        if (isBinary) {
            this.closeWithError(new BridgeError("protocol/bad-frame", "binary frames are not supported"));
            return;
        }
        await this.handlePlatformMessage(data.toString());
    }
    sendPlatformFrame(frame) {
        return this.sendText(platformCanonicalJson(frame));
    }
    async handlePlatformMessage(text) {
        const parsed = parsePlatformCanonicalWire(Buffer.from(text, "utf8"));
        if (!parsed.ok) {
            this.closeWithError(new BridgeError("protocol/bad-frame", "platform frame is not canonical JSON"));
            return;
        }
        const raw = parsed.value;
        try {
            if (this.state === "awaiting-hello") {
                const session = this.platformSession;
                if (!session) {
                    this.closeWithError(new BridgeError("protocol/bad-frame", "platform handshake unavailable"));
                    return;
                }
                const t = raw && typeof raw === "object" ? raw.t : undefined;
                if (t === "platform/offer") {
                    const origin = this.transport.deps.platformTransport?.origin ?? "";
                    const step = await session.offer(raw, { origin, method: "POST", path: PLATFORM_BUSINESS_PATH });
                    if (!step.ok) {
                        this.sendPlatformFrame({ t: "platform/rejected", code: step.code });
                        this.close(CLOSE_CODES.authFailed, "platform rejected:" + step.code, false);
                        return;
                    }
                    this.sendPlatformFrame(step.frame);
                    return;
                }
                if (t === "platform/hello") {
                    const step = session.hello(raw);
                    if (!step.ok) {
                        this.sendPlatformFrame({ t: "platform/rejected", code: step.code });
                        this.close(CLOSE_CODES.authFailed, "platform rejected:" + step.code, false);
                        return;
                    }
                    if (step.state !== "accepted") {
                        this.closeWithError(new BridgeError("protocol/bad-frame", "platform handshake did not accept"));
                        return;
                    }
                    const accepted = this.acceptPlatform(step.principal, step.context, step.authorization);
                    if (!accepted) {
                        this.sendPlatformFrame({ t: "platform/rejected", code: "auth/invalid" });
                        this.close(CLOSE_CODES.authFailed, "platform binding unavailable", false);
                        return;
                    }
                    if (!this.sendPlatformFrame(step.frame))
                        return;
                    this.transport.callbacks.onPlatformReady?.(this, step.principal, step.context);
                    return;
                }
                this.closeWithError(new BridgeError("protocol/bad-frame", "expected platform/offer"));
                return;
            }
            if (this.state !== "ready")
                return;
            if (this.platformPrincipal === undefined) {
                this.closeWithError(new BridgeError("protocol/not-authenticated", "platform principal missing"));
                return;
            }
            let frame;
            try {
                frame = parseInboundFrame(text, this.negotiatedCapabilities);
            }
            catch (error) {
                this.closeWithError(error instanceof BridgeError ? error : new BridgeError("protocol/bad-frame"));
                return;
            }
            if (frame.t === "ping")
                this.send(makePong(frame.at));
            else if (frame.t === "bye")
                this.close(frame.code, frame.reason ?? "client bye", false);
            else if (frame.t === "req")
                await this.handleRequest(frame);
            else if (frame.t === "res")
                this.transport.callbacks.onDeviceRes?.(this, frame);
            else if (frame.t === "device/tool/result")
                this.transport.callbacks.onDeviceResult?.(this, frame);
            else if (frame.t === "device/control/event")
                this.transport.callbacks.onDeviceControlEvent?.(this, frame);
            else if (frame.t === "device/tool/progress")
                this.transport.callbacks.onDeviceProgress?.(this, frame);
            else
                this.closeWithError(new BridgeError("protocol/bad-frame", "unsupported platform frame"));
        }
        catch (error) {
            if (error instanceof BridgeError)
                this.closeWithError(error);
            else
                this.closeWithError(new BridgeError("internal/bridge-error", error instanceof Error ? error.message : String(error)));
        }
    }
    /** Promote a verified platform handshake to a ready business connection. */
    acceptPlatform(principal, context, authorization) {
        if (this.state !== "awaiting-hello")
            return false;
        const gate = this.transport.deps.platformTransport?.admission;
        if (gate === undefined)
            return false;
        const decision = gate.recheckConnection(authorization);
        if (!decision.admit)
            return false;
        this.transport.checkReadyCapacity(principal.bindingId);
        this.state = "ready";
        this.bindingId = principal.bindingId;
        this.deviceId = principal.deviceId;
        this.authEpoch = principal.authEpoch.account;
        this.negotiatedCapabilities = [...new Set([
                ...PLATFORM_REQUIRED_CAPABILITIES,
                ...(this.transport.deps.platformTransport?.capabilities?.(context) ?? []),
            ])];
        this.platformPrincipal = principal;
        this.platformContext = context;
        this.platformAuthorization = authorization;
        if (this.challengeTimer !== undefined)
            clearTimeout(this.challengeTimer);
        this.challengeTimer = undefined;
        this.generation = this.transport.nextGeneration();
        this.publicationScope = {
            generation: this.generation,
            bindingId: principal.bindingId,
            deviceId: principal.deviceId,
            authEpoch: this.authEpoch,
        };
        this.transport.supersede(principal.bindingId, this);
        return true;
    }
    async handleRequest(frame) {
        if (this.state !== "ready") {
            if (this.state === "awaiting-hello")
                this.sendControl(makeResError(frame.id, new BridgeError("protocol/not-authenticated").toWire()));
            return;
        }
        const generation = this.generation;
        const guard = this.capturePublicationGuard();
        let response;
        try {
            guard();
            response = await this.transport.callbacks.onRequest(this, frame);
        }
        catch (error) {
            response = makeResError(frame.id, toWireError(error));
        }
        if (this.state !== "ready" || this.generation !== generation)
            return;
        try {
            guard();
        }
        catch (error) {
            const failure = error instanceof BridgeError ? error : new BridgeError("auth/unknown-binding");
            const answer = frame.method === "approval/respond" || frame.method === "question/respond";
            const responseError = answer && failure.code === "auth/binding-revoked" ? new BridgeError("interaction/revoked") : failure;
            this.sendControl(makeResError(frame.id, responseError.toWire()));
            this.closeWithError(failure);
            return;
        }
        try {
            this.transport.callbacks.authorizeResponse?.(this, frame);
        }
        catch (error) {
            const code = error instanceof BridgeError && error.code === "revision/conflict" ? error.code : "session/not-found";
            response = makeResError(frame.id, new BridgeError(code).toWire());
        }
        this.send(response);
    }
    /** Capture the initiating identity for asynchronous work and publication. */
    capturePublicationGuard() {
        const scope = this.publicationScope;
        return () => {
            if (scope === undefined || this.state !== "ready" || this.publicationScope !== scope
                || this.generation !== scope.generation || this.bindingId !== scope.bindingId
                || this.deviceId !== scope.deviceId || this.authEpoch !== scope.authEpoch) {
                throw new BridgeError("protocol/not-authenticated", "connection is no longer current");
            }
            const gate = this.transport.deps.platformTransport?.admission;
            if (this.platformAuthorization === undefined || gate === undefined) {
                throw new BridgeError("protocol/not-authenticated", "platform principal missing");
            }
            const decision = gate.recheckConnection(this.platformAuthorization);
            if (!decision.admit) {
                throw new BridgeError(decision.code === "auth/expired" ? "auth/expired" : "auth/binding-revoked", "platform admission fence denied: " + decision.code);
            }
            this.transport.callbacks.authorizePublication?.(this);
        };
    }
    touchIdle() {
        if (this.idleTimer !== undefined)
            clearTimeout(this.idleTimer);
        this.idleTimer = setTimeout(() => {
            if (this.state === "ready")
                this.closeWithError(new BridgeError("transport/idle-timeout"));
        }, DEFAULT_LIMITS.idleTimeoutMs);
        this.idleTimer.unref?.();
    }
    send(frame) {
        switch (frame.t) {
            case "pong":
            case "error":
            case "bye":
            case "binding/revoked":
                return this.sendControl(frame);
            default:
                return this.sendText(encodeFrame(frame), this.capturePublicationGuard());
        }
    }
    sendControl(frame) {
        return this.sendText(encodeFrame(frame));
    }
    sendText(text, guard) {
        if (this.state === "closed" || this.socket.readyState !== RealWebSocket.OPEN)
            return false;
        try {
            guard?.();
        }
        catch (error) {
            this.closeWithError(error instanceof BridgeError ? error : new BridgeError("auth/unknown-binding"));
            return false;
        }
        const wireBytes = frameByteLength(text);
        if (wireBytes > this.transport.maxFrameBytes) {
            this.transport.log("warn", "outbound frame exceeds maxFrameBytes; closing connection for resync");
            this.closeWithError(new BridgeError("transport/frame-too-large", "outbound frame exceeds maxFrameBytes"));
            return false;
        }
        if (this.pendingFrames >= OUTBOUND_BUFFER_MAX_FRAMES || (this.socket.bufferedAmount ?? 0) > OUTBOUND_BUFFER_MAX_BYTES) {
            this.closeWithError(new BridgeError("transport/backpressure"));
            return false;
        }
        this.pendingFrames += 1;
        this.socket.send(text, () => {
            this.pendingFrames = Math.max(0, this.pendingFrames - 1);
        });
        return true;
    }
    closeWithError(error) {
        if (this.state === "closed" || this.state === "closing")
            return;
        this.state = "closing";
        this.send(makeErrorFrame(error.toWire()));
        this.close(closeCodeFor(error), error.code, true);
    }
    close(code, reason, notify = true) {
        if (this.state === "closed")
            return;
        if (this.state !== "closing" && notify)
            this.send(makeBye(code, reason));
        this.state = "closing";
        this.cleanupTimers();
        try {
            this.socket.close(code, reason.slice(0, 120));
        }
        catch {
            // Socket already gone.
        }
        this.state = "closed";
        this.transport.retireConnection(this);
        if (!this.closedNotified) {
            this.closedNotified = true;
            this.transport.callbacks.onClose(this, code, reason);
        }
    }
    handleSocketClose(code, reason) {
        this.state = "closed";
        this.cleanupTimers();
        this.transport.retireConnection(this);
        if (!this.closedNotified) {
            this.closedNotified = true;
            this.transport.callbacks.onClose(this, code, reason);
        }
    }
    cleanupTimers() {
        if (!this.lifetime.signal.aborted)
            this.lifetime.abort();
        if (this.challengeTimer !== undefined)
            clearTimeout(this.challengeTimer);
        if (this.idleTimer !== undefined)
            clearTimeout(this.idleTimer);
        this.challengeTimer = undefined;
        this.idleTimer = undefined;
    }
    subscribeIdle() {
        this.touchIdle();
    }
}
export class MobileTransport {
    deps;
    callbacks;
    httpServer;
    wss;
    connections = new Set();
    generationCounter = 0;
    lastUnavailableLogAt = 0;
    now;
    log;
    constructor(deps, callbacks, log, now = Date.now) {
        this.deps = deps;
        this.callbacks = callbacks;
        this.log = log;
        this.now = now;
    }
    get storeData() { return this.deps.store.current; }
    get hostIdentity() { return this.deps.hostIdentity; }
    get hostId() { return this.deps.hostId; }
    get hostName() { return this.deps.hostName; }
    get hostBootId() { return this.deps.hostBootId; }
    get hostDescriptor() {
        return {
            hostId: this.deps.hostId,
            name: this.deps.hostName,
            platform: this.deps.platform,
            dshVersion: this.deps.dshVersion,
            bridgeVersion: this.deps.bridgeVersion,
        };
    }
    get caps() { return this.deps.caps; }
    /** Effective bridge→mobile frame ceiling (config override or protocol default). */
    get maxFrameBytes() {
        return this.deps.maxFrameBytes ?? DEFAULT_LIMITS.maxFrameBytes;
    }
    nextGeneration() {
        this.generationCounter += 1;
        return this.generationCounter;
    }
    supersede(bindingId, current) {
        for (const connection of this.connections) {
            if (connection === current)
                continue;
            if (connection.bindingId === bindingId && connection.state === "ready") {
                connection.close(CLOSE_CODES.superseded, "superseded");
            }
        }
    }
    readyConnections() {
        return [...this.connections].filter((connection) => connection.state === "ready");
    }
    activeConnectionsForDevice(deviceId) {
        return [...this.connections].filter((connection) => connection.state === "ready" && connection.deviceId === deviceId);
    }
    activeConnectionsForBinding(bindingId) {
        return [...this.connections].filter((connection) => connection.state === "ready" && connection.bindingId === bindingId);
    }
    retireConnection(connection) {
        this.connections.delete(connection);
    }
    /** Reserve authenticated capacity only after proving which binding is reconnecting. */
    checkReadyCapacity(bindingId) {
        const others = this.readyConnections().filter((connection) => connection.bindingId !== bindingId);
        if (others.length >= MAX_CONNECTIONS_PER_HOST) {
            throw new BridgeError("transport/rate-limited", "too many authenticated connections");
        }
    }
    registerConnection(socket, remoteIp) {
        const pending = [...this.connections].filter((connection) => connection.state === "awaiting-hello").length;
        if (pending >= MAX_CONNECTIONS_PER_HOST) {
            socket.close(CLOSE_CODES.rateLimited, "too many pending connections");
            return undefined;
        }
        const connection = new MobileConnection(this, socket, remoteIp, this.now, "tailnet");
        this.connections.add(connection);
        socket.on("close", () => this.connections.delete(connection));
        return connection;
    }
    async start() {
        if (!isTailnetHost(this.deps.bindHost))
            throw new Error("bridge listener requires a Tailscale IP address");
        const { certPem, keyPem } = this.deps.tls;
        const httpsServer = createServer({ cert: certPem, key: keyPem }, (request, response) => {
            if (this.deps.devPreviewHttp?.(request, response) === true)
                return;
            response.writeHead(404, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
            response.end(JSON.stringify({ error: new BridgeError("protocol/not-found", "not found").toWire() }));
        });
        const wss = new RealWebSocketServer({ noServer: true });
        httpsServer.on("upgrade", (request, socket, head) => {
            if (this.deps.devPreviewUpgrade?.(request, socket, head) === true)
                return;
            const rawTarget = request.url ?? "/";
            const upgrade = decideTransportUpgrade(rawTarget, this.deps.platformRequired === true, this.deps.isPlatformAvailable ? this.deps.isPlatformAvailable() : this.deps.platformTransport !== undefined);
            if (upgrade.action === "reject") {
                if (upgrade.status === 503) {
                    const now = this.now();
                    if (now - this.lastUnavailableLogAt >= 10_000) {
                        this.lastUnavailableLogAt = now;
                        const detail = this.deps.platformUnavailableReason?.() ?? upgrade.reason;
                        this.log("warn", "rejected /mobile/v3 upgrade (HTTP 503): " + detail);
                    }
                    this.deps.onPlatformUnavailableUpgrade?.();
                    socket.write("HTTP/1.1 503 Service Unavailable\r\nRetry-After: 5\r\nX-Cetus-Error: authority/unavailable\r\nConnection: close\r\n\r\n");
                    socket.destroy();
                    return;
                }
                socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
                socket.destroy();
                return;
            }
            wss.handleUpgrade(request, socket, head, (ws) => {
                const raw = request.socket;
                raw.setNoDelay(true);
                raw.setKeepAlive(true, 30_000);
                const remoteIp = request.socket.remoteAddress ?? "unknown";
                this.registerConnection(ws, remoteIp);
            });
        });
        await new Promise((resolve, reject) => {
            httpsServer.once("error", reject);
            httpsServer.listen(this.deps.port, this.deps.bindHost, () => resolve());
        });
        this.httpServer = httpsServer;
        this.wss = wss;
        const address = httpsServer.address();
        const port = address?.port ?? this.deps.port;
        const advertisedHost = this.deps.bindHost;
        const hostForUrl = advertisedHost.includes(":") ? "[" + advertisedHost + "]" : advertisedHost;
        const platformAvailable = this.deps.isPlatformAvailable
            ? this.deps.isPlatformAvailable()
            : this.deps.platformTransport !== undefined;
        const advertisePath = platformAvailable ? PLATFORM_BUSINESS_PATH : null;
        const wsUrl = advertisePath === null ? "" : "wss://" + hostForUrl + ":" + port + advertisePath;
        if (advertisePath === null) {
            const detail = this.deps.platformUnavailableReason?.() ?? "platform authority not ready";
            this.log("warn", "platform business endpoint waiting (" + detail + "); /mobile/v3 answers HTTP 503 until ready");
        }
        else {
            this.log("info", advertisePath + " listening on " + wsUrl);
        }
        return {
            wsUrl,
            httpUrl: "https://" + hostForUrl + ":" + port,
            listenAddress: this.deps.bindHost,
            port,
        };
    }
    async stop() {
        for (const connection of [...this.connections])
            connection.close(CLOSE_CODES.hostRestart, "host-restart", false);
        this.connections.clear();
        const server = this.httpServer;
        this.httpServer = undefined;
        if (this.wss !== undefined) {
            this.wss.close();
            this.wss = undefined;
        }
        if (server !== undefined) {
            await new Promise((resolve) => server.close(() => resolve()));
        }
    }
}
