/**
 * Tailnet mobile/v2 transport: HTTPS listener (pairing) + WSS listener (mobile/v2)
 * with challenge/hello authentication, per-binding supersede, app-level ping,
 * idle timeout and outbound backpressure (docs/shared/protocol.md §2).
 */
import { createServer } from "node:https";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const wsModule = require("ws");
const RealWebSocket = (wsModule.WebSocket ?? wsModule);
const RealWebSocketServer = (wsModule.WebSocketServer ?? wsModule.Server);
import { CLOSE_CODES, DEFAULT_LIMITS, MAX_CONNECTIONS_PER_HOST, OUTBOUND_BUFFER_MAX_BYTES, OUTBOUND_BUFFER_MAX_FRAMES, BridgeError, toWireError, encodeFrame, frameByteLength, makeBye, makeChallenge, makeErrorFrame, makeHelloOk, makePong, makeResError, parseInboundFrame, CAP_DEVICE_CONTROL_V2, isTailnetHost, } from "@dsh-mobile/protocol";
import { checkConnectionAuthorization, createChallenge, verifyHello } from "./auth.js";
const CHALLENGE_TIMEOUT_MS = 30_000;
const MAX_PAIR_BODY_BYTES = 64 * 1024;
function jsonResponse(response, status, value) {
    const text = JSON.stringify(value);
    response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    response.end(text);
}
function readBody(request, limit) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        request.on("data", (chunk) => {
            size += chunk.length;
            if (size > limit) {
                reject(new BridgeError("transport/frame-too-large", "pairing request body too large"));
                request.destroy();
                return;
            }
            chunks.push(chunk);
        });
        request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        request.on("error", reject);
    });
}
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
    challenge;
    helloInProgress = false;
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
        void this.beginChallenge();
    }
    async beginChallenge() {
        const challenge = await createChallenge(this.transport.hostIdentity, this.transport.hostId, this.transportKind, this.now());
        if (this.state !== "awaiting-hello")
            return;
        this.challenge = challenge.state;
        this.challengeTimer = setTimeout(() => {
            if (this.state === "awaiting-hello")
                this.closeWithError(new BridgeError("auth/challenge-expired"));
        }, CHALLENGE_TIMEOUT_MS);
        const frame = makeChallenge({
            hostId: this.transport.hostId,
            hostName: this.transport.hostName,
            hostBootId: this.transport.hostBootId,
            nonce: challenge.state.nonce,
            issuedAt: challenge.state.issuedAt,
            expiresAt: challenge.state.expiresAt,
            transport: { kind: this.transportKind },
            hostProof: challenge.hostProof,
            ...(this.transport.deps.caps.some((cap) => cap === CAP_DEVICE_CONTROL_V2) ? { caps: [...this.transport.deps.caps] } : {}),
        });
        this.send(frame);
    }
    async handleMessage(data, isBinary) {
        this.touchIdle();
        if (isBinary) {
            this.closeWithError(new BridgeError("protocol/bad-frame", "binary frames are not supported"));
            return;
        }
        const text = data.toString();
        let frame;
        try {
            frame = parseInboundFrame(text, this.negotiatedCapabilities);
        }
        catch (error) {
            this.closeWithError(error instanceof BridgeError ? error : new BridgeError("protocol/bad-frame"));
            return;
        }
        try {
            if (frame.t === "hello") {
                await this.handleHello(frame);
            }
            else if (frame.t === "ping") {
                if (this.state !== "closed")
                    this.send(makePong(frame.at));
            }
            else if (frame.t === "bye") {
                this.close(frame.code, frame.reason ?? "client bye", false);
            }
            else if (frame.t === "req") {
                await this.handleRequest(frame);
            }
            else if (frame.t === "res") {
                if (this.state !== "ready")
                    throw new BridgeError("protocol/bad-frame", "res before hello");
                this.transport.callbacks.onDeviceRes?.(this, frame);
            }
            else if (frame.t === "device/tool/result") {
                if (this.state !== "ready")
                    throw new BridgeError("protocol/bad-frame", "device result before hello");
                this.transport.callbacks.onDeviceResult?.(this, frame);
            }
            else if (frame.t === "device/control/event") {
                if (this.state !== "ready")
                    throw new BridgeError("protocol/bad-frame", "control event before hello");
                this.transport.callbacks.onDeviceControlEvent?.(this, frame);
            }
            else if (frame.t === "device/tool/progress") {
                this.transport.callbacks.onDeviceProgress?.(this, frame);
            }
        }
        catch (error) {
            if (error instanceof BridgeError)
                this.closeWithError(error);
            else
                this.closeWithError(new BridgeError("internal/bridge-error", error instanceof Error ? error.message : String(error)));
        }
    }
    async handleHello(frame) {
        if (this.state !== "awaiting-hello" || this.challenge === undefined || this.helloInProgress) {
            throw new BridgeError("protocol/bad-frame", "hello already handled");
        }
        this.helloInProgress = true;
        const auth = await verifyHello({
            data: this.transport.storeData,
            hello: frame,
            challenge: this.challenge,
            hostId: this.transport.hostId,
            caps: this.transport.deps.caps,
            now: this.now(),
        });
        // Signature verification yields: disconnect/revocation can win meanwhile.
        if (this.state !== "awaiting-hello")
            return;
        const currentAuth = checkConnectionAuthorization(this.transport.storeData, auth.binding.bindingId, frame.authEpoch, this.now());
        if (!currentAuth.ok)
            throw new BridgeError(currentAuth.code);
        if (this.now() >= currentAuth.binding.certificateExpiresAt)
            throw new BridgeError("auth/certificate-expired");
        this.transport.checkReadyCapacity(auth.binding.bindingId);
        this.state = "ready";
        this.negotiatedCapabilities = this.transport.deps.caps.filter((cap) => cap !== CAP_DEVICE_CONTROL_V2 || frame.caps?.includes(cap) === true);
        this.bindingId = auth.binding.bindingId;
        this.deviceId = auth.device.deviceId;
        this.authEpoch = auth.binding.authEpoch;
        if (this.challengeTimer !== undefined)
            clearTimeout(this.challengeTimer);
        this.challengeTimer = undefined;
        this.generation = this.transport.nextGeneration();
        this.publicationScope = {
            generation: this.generation,
            bindingId: this.bindingId,
            deviceId: this.deviceId,
            authEpoch: this.authEpoch,
        };
        // Supersede any older live connection for the same binding.
        this.transport.supersede(auth.binding.bindingId, this);
        const binding = {
            bindingId: auth.binding.bindingId,
            role: "operator",
            authEpoch: auth.binding.authEpoch,
            certificateExpiresAt: auth.certificateExpiresAt,
            authMode: "host-local",
        };
        const helloSent = this.send(makeHelloOk({
            hostBootId: this.transport.hostBootId,
            generation: this.generation,
            host: this.transport.hostDescriptor,
            binding,
            caps: [...this.negotiatedCapabilities],
            // Advertise the ceiling actually enforced by send(), so the phone can
            // budget its own payloads against the same number.
            limits: { ...DEFAULT_LIMITS, maxFrameBytes: this.transport.maxFrameBytes },
            time: this.now(),
            ...(auth.accountContext === undefined ? {} : { accountContext: auth.accountContext }),
        }));
        if (!helloSent || this.state !== "ready")
            return;
        this.transport.callbacks.onReady(this, auth);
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
        // A dispatched mutation may already have committed. Retire its result; never
        // invoke the callback again or hand it to a replacement connection.
        if (this.state !== "ready" || this.generation !== generation)
            return;
        try {
            guard();
        }
        catch (error) {
            const failure = error instanceof BridgeError ? error : new BridgeError("auth/unknown-binding");
            const answer = frame.method === "approval/respond" || frame.method === "question/respond";
            const responseError = answer && failure.code === "auth/binding-revoked" ? new BridgeError("interaction/revoked") : failure;
            // Only the freshly constructed failure is allowed past a lost binding.
            this.sendControl(makeResError(frame.id, responseError.toWire()));
            this.closeWithError(failure);
            return;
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
            const authorization = checkConnectionAuthorization(this.transport.storeData, scope.bindingId, scope.authEpoch, this.now());
            if (!authorization.ok)
                throw new BridgeError(authorization.code);
            if (authorization.binding.deviceId !== scope.deviceId || authorization.device.deviceId !== scope.deviceId
                || authorization.binding.hostId !== this.transport.hostId) {
                throw new BridgeError("auth/unknown-binding");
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
    }
    send(frame) {
        switch (frame.t) {
            // Handshake, heartbeat and teardown must work before ready or after local
            // revocation. All content-bearing responses and streams use the guard.
            case "challenge":
            case "hello_ok":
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
            // A frame that is simply too big is a deterministic failure: reconnecting
            // and re-subscribing would rebuild the very same payload, so this must NOT
            // masquerade as retryable backpressure (4006) or the phone loops forever.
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
        // A separate bounded handshake pool lets a full host authenticate a
        // replacement without trusting a claimed binding or evicting another phone.
        const pending = [...this.connections].filter((connection) => connection.state === "awaiting-hello").length;
        if (pending >= MAX_CONNECTIONS_PER_HOST) {
            socket.close(CLOSE_CODES.rateLimited, "too many pending connections");
            return undefined;
        }
        const connection = new MobileConnection(this, socket, remoteIp, this.now);
        this.connections.add(connection);
        socket.on("close", () => this.connections.delete(connection));
        return connection;
    }
    async start() {
        if (!isTailnetHost(this.deps.bindHost))
            throw new Error("bridge listener requires a Tailscale IP address");
        const { certPem, keyPem } = this.deps.tls;
        const httpsServer = createServer({ cert: certPem, key: keyPem }, (request, response) => void this.handleHttp(request, response));
        const wss = new RealWebSocketServer({ noServer: true });
        httpsServer.on("upgrade", (request, socket, head) => {
            const url = request.url ?? "/";
            if (url !== "/mobile/v2") {
                socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
                socket.destroy();
                return;
            }
            wss.handleUpgrade(request, socket, head, (ws) => {
                // mobile/v2 is a request/response + streaming protocol over small JSON
                // frames, so Nagle's algorithm adds nothing but latency: it holds a
                // small frame back until the previous segment is ACKed, which on a
                // mobile/cellular RTT is felt directly as "every tap
                // takes a second". Both knobs are no-ops once the socket is a WS stream,
                // so they are set here on the raw TCP socket before the first frame.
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
        this.log("info", "mobile/v2 listening on wss://" + hostForUrl + ":" + port + "/mobile/v2 (SPKI " + this.deps.tls.spkiFingerprint + ")");
        this.log("info", "pairing admin listening on http://" + this.deps.adminHost + ":" + this.deps.adminPort + "/admin");
        return {
            wsUrl: "wss://" + hostForUrl + ":" + port + "/mobile/v2",
            httpUrl: "https://" + hostForUrl + ":" + port,
            listenAddress: this.deps.bindHost,
            port,
        };
    }
    async handleHttp(request, response) {
        const url = new URL(request.url ?? "/", "https://bridge.invalid");
        if (request.method === "POST" && url.pathname === "/mobile/v2/pair/claim") {
            try {
                const bodyText = await readBody(request, MAX_PAIR_BODY_BYTES);
                let body;
                try {
                    body = JSON.parse(bodyText);
                }
                catch {
                    throw new BridgeError("protocol/bad-frame", "pair/claim body is not JSON");
                }
                const value = await this.deps.pairingHandler(body, request.socket.remoteAddress ?? "unknown");
                jsonResponse(response, 200, value);
            }
            catch (error) {
                const wire = toWireError(error);
                jsonResponse(response, error instanceof BridgeError ? 400 : 500, { error: wire });
            }
            return;
        }
        jsonResponse(response, 404, { error: new BridgeError("protocol/not-found", "not found").toWire() });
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
