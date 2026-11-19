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
import { PLATFORM_BUSINESS_PATH, PLATFORM_REQUIRED_CAPABILITIES, parsePlatformCanonicalWire, platformCanonicalJson } from "@dsh-mobile/protocol";
/**
 * Pure, side-effect-free upgrade routing. Kept separate from the listener so the
 * fail-closed rules are unit-testable:
 *   - `/mobile/v3` is served only when the platform transport is wired; otherwise
 *     rejected (business plane not configured/failed).
 *   - `/mobile/v2` is rejected whenever the platform plane is explicitly
 *     configured, because that legacy handshake carries no platform principal and
 *     must never grant business access in platform mode.
 *   - every other path is rejected.
 *
 * `rawTarget` is the RAW HTTP request target (`request.url`), matched EXACTLY.
 * We deliberately do NOT run it through `new URL(..., base).pathname`: that
 * normalizes `/mobile/v3?x=1`, `/mobile/v3/`, `/%2e/mobile/v3` or
 * `/foo/../mobile/v3` down to `/mobile/v3` and would smuggle an upgrade past the
 * exact-route decision. Only a byte-exact `/mobile/v3` (or `/mobile/v2`) is a
 * candidate; any query/fragment/normalized variant is rejected.
 */
export function decideTransportUpgrade(rawTarget, platformRequired, platformAvailable) {
    if (rawTarget.includes("?") || rawTarget.includes("#")) {
        return { action: "reject", reason: "non-canonical target" };
    }
    if (rawTarget === PLATFORM_BUSINESS_PATH) {
        return platformAvailable ? { action: "v3" } : { action: "reject", reason: "platform business path unavailable" };
    }
    if (rawTarget === "/mobile/v2") {
        return platformRequired ? { action: "reject", reason: "platform mode requires mobile/v3" } : { action: "v2" };
    }
    return { action: "reject", reason: "unknown path" };
}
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
    /** True when this connection is a mobile/v3 platform business connection. */
    platformMode;
    /** The verified platform principal once the business handshake is accepted. */
    platformPrincipal;
    platformContext;
    /** The full admission authorization (principal + binding + deadlines) captured at accept. */
    platformAuthorization;
    platformSession;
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
    constructor(transport, socket, remoteIp, now, transportKind = "tailnet", platform = false) {
        this.transport = transport;
        this.socket = socket;
        this.now = now;
        this.transportKind = transportKind;
        this.platformMode = platform;
        this.id = "conn_" + Math.random().toString(36).slice(2, 10);
        this.remoteIp = remoteIp;
        this.openedAt = now();
        socket.on("message", (data, isBinary) => void this.handleMessage(data, isBinary));
        socket.on("close", (code, reason) => this.handleSocketClose(code, reason.toString()));
        socket.on("error", (error) => this.transport.log("warn", "mobile connection error: " + error.message));
        if (platform) {
            // mobile/v3: the App drives the business handshake with a platform/offer
            // first; the bridge arms a timeout and waits (it must NOT send a v2
            // challenge, which would leak an unrelated handshake on this path).
            this.platformSession = transport.deps.platformTransport?.createSession();
            this.challengeTimer = setTimeout(() => {
                if (this.state === "awaiting-hello")
                    this.closeWithError(new BridgeError("auth/challenge-expired"));
            }, CHALLENGE_TIMEOUT_MS);
        }
        else {
            void this.beginChallenge();
        }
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
        if (this.platformMode) {
            await this.handlePlatformMessage(text);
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
    sendPlatformFrame(frame) {
        // The platform handshake is a canonical-JSON wire in BOTH directions: the
        // consumer parses it with the same strict decoder this connection applies to
        // inbound frames (C-01), so every byte the bridge signs/proves must be
        // reproducible canonical JSON — never a JSON.stringify key order.
        return this.sendText(platformCanonicalJson(frame));
    }
    async handlePlatformMessage(text) {
        let raw;
        // Strict canonical decode (C-01): rejects duplicate members, non-canonical
        // number/key ordering and a BOM/prefix that a plain JSON.parse would accept at
        // the handshake trust boundary.
        const parsed = parsePlatformCanonicalWire(Buffer.from(text, "utf8"));
        if (!parsed.ok) {
            this.closeWithError(new BridgeError("protocol/bad-frame", "platform frame is not canonical JSON"));
            return;
        }
        raw = parsed.value;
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
            // Ready: reuse the existing request/response envelope for business calls;
            // the admission gate is applied in the dispatcher using platformPrincipal.
            if (this.state !== "ready")
                return;
            if (this.platformMode && this.platformPrincipal === undefined) {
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
    /**
     * Promote a verified platform handshake to a ready business connection.
     * Returns false (and leaves the connection un-ready) when the local durable
     * binding is missing, revoked, or does not belong to the same device — the
     * caller must then reject, never accept.
     */
    acceptPlatform(principal, context, authorization) {
        if (this.state !== "awaiting-hello")
            return false;
        // v3 never consults the legacy pairing store (`storeData.devices`/`bindings`):
        // the principal was already derived from the verified platform binding
        // provider inside the handshake session. Authorization is the live admission
        // gate — absent a gate (business plane unwired) we fail closed. The accept
        // re-validates the FULL authorization (current binding + certificate + lease +
        // login-absolute deadlines), not just the principal (C-01).
        const gate = this.transport.deps.platformTransport?.admission;
        if (gate === undefined)
            return false;
        const decision = gate.recheckConnection(authorization);
        if (!decision.admit)
            return false;
        this.state = "ready";
        this.bindingId = principal.bindingId;
        this.deviceId = principal.deviceId;
        this.authEpoch = principal.authEpoch.account;
        // v3 advertises the platform capability set, never the host's full business
        // capability set (C-05) — reverse/device-control caps stay v2-only.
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
            if (this.platformMode) {
                // v3 fence: never consult the legacy pairing store. The durable platform
                // authorization (principal + binding + deadlines) + the live admission
                // gate ARE the check; re-validate deadlines and the current binding too (C-01).
                const gate = this.transport.deps.platformTransport?.admission;
                if (this.platformAuthorization === undefined || gate === undefined) {
                    throw new BridgeError("protocol/not-authenticated", "platform principal missing");
                }
                const decision = gate.recheckConnection(this.platformAuthorization);
                if (!decision.admit) {
                    throw new BridgeError(decision.code === "auth/expired" ? "auth/expired" : "auth/binding-revoked", "platform admission fence denied: " + decision.code);
                }
            }
            else {
                const authorization = checkConnectionAuthorization(this.transport.storeData, scope.bindingId, scope.authEpoch, this.now());
                if (!authorization.ok)
                    throw new BridgeError(authorization.code);
                if (authorization.binding.deviceId !== scope.deviceId || authorization.device.deviceId !== scope.deviceId
                    || authorization.binding.hostId !== this.transport.hostId) {
                    throw new BridgeError("auth/unknown-binding");
                }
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
    registerConnection(socket, remoteIp, platform = false) {
        // A separate bounded handshake pool lets a full host authenticate a
        // replacement without trusting a claimed binding or evicting another phone.
        const pending = [...this.connections].filter((connection) => connection.state === "awaiting-hello").length;
        if (pending >= MAX_CONNECTIONS_PER_HOST) {
            socket.close(CLOSE_CODES.rateLimited, "too many pending connections");
            return undefined;
        }
        const connection = new MobileConnection(this, socket, remoteIp, this.now, "tailnet", platform);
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
            // Match the EXACT raw request target for the route decision (no `new URL`
            // pathname normalization) so `/mobile/v3?x=1`, trailing-slash or
            // dot-segment variants cannot reach the v3 route.
            const rawTarget = request.url ?? "/";
            const upgrade = decideTransportUpgrade(rawTarget, this.deps.platformRequired === true, this.deps.isPlatformAvailable ? this.deps.isPlatformAvailable() : this.deps.platformTransport !== undefined);
            if (upgrade.action === "reject") {
                socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
                socket.destroy();
                return;
            }
            const isV3 = upgrade.action === "v3";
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
                this.registerConnection(ws, remoteIp, isV3);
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
        const platformRequired = this.deps.platformRequired === true;
        const platformAvailable = this.deps.isPlatformAvailable
            ? this.deps.isPlatformAvailable()
            : this.deps.platformTransport !== undefined;
        // Only advertise a path the upgrade handler will actually accept. When the
        // platform plane is required but no verified provider makes it available there
        // is no acceptable business endpoint, so advertise none (and say so) instead
        // of publishing a /mobile/v3 URL (or, worse, a legacy /mobile/v2 URL) that
        // every upgrade would reject.
        let advertisePath;
        if (platformRequired)
            advertisePath = platformAvailable ? PLATFORM_BUSINESS_PATH : null;
        else
            advertisePath = "/mobile/v2";
        const wsUrl = advertisePath === null ? "" : "wss://" + hostForUrl + ":" + port + advertisePath;
        if (advertisePath === null) {
            this.log("warn", "platform business endpoint disabled: no verified provider; not advertising a mobile/v3 path, and legacy /mobile/v2 is blocked in platform mode");
        }
        else {
            this.log("info", advertisePath + " listening on " + wsUrl + (platformRequired ? "" : " (SPKI " + this.deps.tls.spkiFingerprint + ")"));
        }
        this.log("info", "pairing admin listening on http://" + this.deps.adminHost + ":" + this.deps.adminPort + "/admin");
        return {
            wsUrl,
            httpUrl: "https://" + hostForUrl + ":" + port,
            listenAddress: this.deps.bindHost,
            port,
        };
    }
    async handleHttp(request, response) {
        const url = new URL(request.url ?? "/", "https://bridge.invalid");
        // Legacy trust path: the HTTP pairing claim issues legacy pairings/bindings.
        // When the platform plane is explicitly configured the only business path is
        // /mobile/v3, so refuse to bootstrap legacy trust over HTTP. Unconfigured
        // deployments keep the exact legacy behaviour.
        if (this.deps.platformRequired === true) {
            response.writeHead(404, { "Content-Type": "application/json", "Cache-Control": "no-store" });
            response.end(JSON.stringify({ error: { code: "protocol/unknown-method", message: "platform mode requires mobile/v3" } }));
            return;
        }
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
