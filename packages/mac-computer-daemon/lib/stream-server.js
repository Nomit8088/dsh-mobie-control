/**
 * Tailscale-only TLS + SPKI WebSocket desktop stream server.
 *
 * Wire contract (docs/bot/mac-computer.md §6.1):
 *  - Endpoint: wss://<tailnet-ipv4>:<streamPort>/computer/v1/stream
 *  - Client first frame (text JSON): { t: "auth", sessionId, ticket }
 *  - Server auth ok (text JSON):     { t: "ready", width, height, mode, fps }
 *  - Server video frame (binary):    [1B 0x01][4B seq uint32BE][8B tsMs float64BE][2B w uint16BE][2B h uint16BE][JPEG]
 *  - Client upstream (text JSON):    mouse / key (accepted ONLY in human_takeover, otherwise silently dropped), mode, ping
 */
import { parseMacBrowserAction } from "@dsh-mobile/protocol";
import { createServer as createHttpsServer } from "node:https";
import { WebSocket, WebSocketServer } from "ws";
import { isTailnetIpv4 } from "./tls.js";
import { ComputerError, } from "./types.js";
export const STREAM_PATH = "/computer/v1/stream";
export const VIDEO_FRAME_TYPE = 0x01;
export const VIDEO_FRAME_HEADER_BYTES = 17; // 1B type + 4B seq + 8B tsMs + 2B w + 2B h
const DEFAULT_MAX_FRAME_BYTES = 1_572_864; // 1.5 MiB
const DEFAULT_MAX_BUFFERED_BYTES = 2 * 1024 * 1024; // 2 MiB backpressure skip threshold
const MAX_CLIENT_TEXT_BYTES = 16_384;
export function encodeStreamVideoFrame(frame) {
    const buf = Buffer.allocUnsafe(VIDEO_FRAME_HEADER_BYTES + frame.jpeg.length);
    buf.writeUInt8(VIDEO_FRAME_TYPE, 0);
    buf.writeUInt32BE(frame.seq >>> 0, 1);
    buf.writeDoubleBE(frame.timestampMs, 5);
    buf.writeUInt16BE(frame.width & 0xffff, 13);
    buf.writeUInt16BE(frame.height & 0xffff, 15);
    frame.jpeg.copy(buf, VIDEO_FRAME_HEADER_BYTES);
    return buf;
}
export function decodeStreamVideoFrame(packet) {
    if (packet.length < VIDEO_FRAME_HEADER_BYTES) {
        throw new Error(`video frame packet too short: ${packet.length} bytes`);
    }
    const type = packet.readUInt8(0);
    if (type !== VIDEO_FRAME_TYPE) {
        throw new Error(`unexpected video frame type: 0x${type.toString(16)}`);
    }
    const seq = packet.readUInt32BE(1);
    const timestampMs = packet.readDoubleBE(5);
    const width = packet.readUInt16BE(13);
    const height = packet.readUInt16BE(15);
    const jpeg = Buffer.from(packet.subarray(VIDEO_FRAME_HEADER_BYTES));
    return { seq, timestampMs, width, height, jpeg };
}
export class StreamServer {
    browser;
    bindHost;
    requestedPort;
    tls;
    controlState;
    helper;
    displayWidth;
    displayHeight;
    watchFps;
    watchQuality;
    takeoverFps;
    takeoverQuality;
    maxFrameBytes;
    maxBufferedBytes;
    authTimeoutMs;
    audit;
    httpsServer = null;
    wss = null;
    boundPort;
    clients = new Map();
    pendingSockets = new Set();
    helperStreaming = false;
    unsubFrame = null;
    unsubState = null;
    unsubRevoke = null;
    droppedInputsCount = 0;
    droppedFramesCount = 0;
    broadcastFramesCount = 0;
    constructor(options) {
        const host = options.bindHost.trim();
        const isAllowed = isTailnetIpv4(host) || (options.allowTestLoopback === true && host === "127.0.0.1");
        if (!isAllowed) {
            throw new Error(`StreamServer refuses non-Tailscale bind address "${host}" (0.0.0.0 / LAN / wildcard binding is strictly forbidden)`);
        }
        this.bindHost = host;
        this.requestedPort = options.port;
        this.boundPort = options.port;
        this.tls = options.tls;
        this.controlState = options.controlState;
        this.helper = options.helper;
        this.browser = options.browser;
        this.displayWidth = options.displayWidth;
        this.displayHeight = options.displayHeight;
        this.watchFps = options.watchFps ?? 4;
        this.watchQuality = options.watchQuality ?? 0.58;
        this.takeoverFps = options.takeoverFps ?? 10;
        this.takeoverQuality = options.takeoverQuality ?? 0.65;
        this.maxFrameBytes = options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES;
        this.maxBufferedBytes = options.maxBufferedBytes ?? DEFAULT_MAX_BUFFERED_BYTES;
        this.authTimeoutMs = options.authTimeoutMs ?? 5_000;
        this.audit = options.audit;
    }
    get host() {
        return this.bindHost;
    }
    get port() {
        return this.boundPort;
    }
    get tailnetUrl() {
        return `wss://${this.bindHost}:${this.boundPort}${STREAM_PATH}`;
    }
    get activeClientCount() {
        return this.clients.size;
    }
    async start() {
        if (this.httpsServer) {
            return { host: this.bindHost, port: this.boundPort, tailnetUrl: this.tailnetUrl };
        }
        const httpsServer = createHttpsServer({
            cert: this.tls.certPem,
            key: this.tls.keyPem,
            minVersion: "TLSv1.2",
        }, (_req, res) => {
            res.statusCode = 404;
            res.setHeader("Content-Type", "text/plain; charset=utf-8");
            res.end("Not Found\n");
        });
        const wss = new WebSocketServer({
            noServer: true,
            maxPayload: MAX_CLIENT_TEXT_BYTES,
        });
        httpsServer.on("upgrade", (req, socket, head) => {
            let pathname = "";
            try {
                pathname = new URL(req.url ?? "/", `https://${this.bindHost}`).pathname;
            }
            catch {
                socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
                socket.destroy();
                return;
            }
            if (pathname !== STREAM_PATH) {
                socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
                socket.destroy();
                return;
            }
            wss.handleUpgrade(req, socket, head, (ws) => {
                this.handleConnection(ws);
            });
        });
        await new Promise((resolvePromise, rejectPromise) => {
            httpsServer.once("error", rejectPromise);
            httpsServer.listen(this.requestedPort, this.bindHost, () => {
                httpsServer.removeListener("error", rejectPromise);
                const addr = httpsServer.address();
                if (addr && typeof addr.port === "number") {
                    this.boundPort = addr.port;
                }
                resolvePromise();
            });
        });
        this.httpsServer = httpsServer;
        this.wss = wss;
        this.unsubFrame = this.helper.onFrame((frame) => {
            this.broadcastFrame(frame);
        });
        this.unsubState = this.controlState.onStateChange((mode) => {
            this.handleModeChange(mode);
        });
        this.unsubRevoke = this.controlState.onRevokeStreams((sessionIds, reason) => {
            this.revokeSessions(sessionIds, reason);
        });
        this.audit?.log({
            event: "stream.server_started",
            outcome: "ok",
            summary: `Listening on ${this.tailnetUrl}`,
            details: { spkiFingerprint: this.tls.spkiFingerprint },
        });
        return { host: this.bindHost, port: this.boundPort, tailnetUrl: this.tailnetUrl };
    }
    async stop() {
        this.unsubFrame?.();
        this.unsubFrame = null;
        this.unsubState?.();
        this.unsubState = null;
        this.unsubRevoke?.();
        this.unsubRevoke = null;
        for (const ws of this.pendingSockets) {
            try {
                ws.close(1001, "server-shutdown");
            }
            catch {
                // Ignore.
            }
        }
        this.pendingSockets.clear();
        for (const [, client] of this.clients) {
            try {
                this.endBrowserView(client);
                client.ws.close(1001, "server-shutdown");
            }
            catch {
                // Ignore.
            }
        }
        this.clients.clear();
        await this.stopHelperStreamIfIdle();
        if (this.wss) {
            await new Promise((resolvePromise) => {
                this.wss.close(() => resolvePromise());
            });
            this.wss = null;
        }
        if (this.httpsServer) {
            await new Promise((resolvePromise) => {
                this.httpsServer.close(() => resolvePromise());
            });
            this.httpsServer = null;
        }
    }
    targetStreamProfile() {
        const isTakeover = this.controlState.mode === "human_takeover";
        let baseFps = isTakeover ? this.takeoverFps : this.watchFps;
        const maxAllowed = isTakeover ? 12 : 4;
        for (const client of this.clients.values()) {
            if (client.requestedFps !== undefined) {
                baseFps = Math.max(1, Math.min(maxAllowed, client.requestedFps));
            }
        }
        return {
            fps: baseFps,
            quality: isTakeover ? this.takeoverQuality : this.watchQuality,
        };
    }
    async ensureHelperStreamRunning(forceKeyframe = false) {
        if (!this.hasDesktopViewer() || !this.helper.isConnected)
            return;
        const { fps, quality } = this.targetStreamProfile();
        try {
            if (!this.helperStreaming) {
                await this.helper.startStream(fps, quality);
                this.helperStreaming = true;
            }
            else {
                await this.helper.updateStream(fps, quality);
                if (forceKeyframe) {
                    await this.helper.requestKeyframe();
                }
            }
        }
        catch (err) {
            const code = err instanceof ComputerError ? err.code : "computer/unavailable";
            const message = err instanceof Error ? err.message : String(err);
            this.broadcastJson({ t: "error", code, message });
        }
    }
    async stopHelperStreamIfIdle() {
        if (this.hasDesktopViewer() || !this.helperStreaming)
            return;
        this.helperStreaming = false;
        if (this.helper.isConnected) {
            try {
                await this.helper.stopStream();
            }
            catch {
                // Ignore stop errors during teardown.
            }
        }
    }
    handleConnection(ws) {
        this.pendingSockets.add(ws);
        let authenticated = null;
        const authTimer = setTimeout(() => {
            if (!authenticated) {
                this.sendJson(ws, { t: "error", code: "computer/auth-failed", message: "Stream authentication timed out" });
                ws.close(4001, "auth-timeout");
            }
        }, this.authTimeoutMs);
        authTimer.unref?.();
        ws.on("message", (data, isBinary) => {
            if (isBinary) {
                if (!authenticated) {
                    clearTimeout(authTimer);
                    this.sendJson(ws, { t: "error", code: "computer/auth-failed", message: "First frame must be text JSON auth" });
                    ws.close(4001, "binary-before-auth");
                }
                return;
            }
            const rawText = rawDataToString(data);
            let msg;
            try {
                const parsed = JSON.parse(rawText);
                if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
                    throw new Error("not object");
                }
                msg = parsed;
            }
            catch {
                if (!authenticated) {
                    clearTimeout(authTimer);
                    this.sendJson(ws, { t: "error", code: "computer/auth-failed", message: "Malformed JSON auth frame" });
                    ws.close(4001, "malformed-auth");
                }
                return;
            }
            if (!authenticated) {
                clearTimeout(authTimer);
                if (msg.t !== "auth" || typeof msg.sessionId !== "string" || typeof msg.ticket !== "string") {
                    this.sendJson(ws, { t: "error", code: "computer/auth-failed", message: "Expected { t: 'auth', sessionId, ticket }" });
                    ws.close(4001, "invalid-auth-frame");
                    return;
                }
                try {
                    const session = this.controlState.consumeStreamTicket(msg.sessionId, msg.ticket);
                    // Replace any stale socket with same sessionId.
                    const existing = this.clients.get(session.sessionId);
                    if (existing) {
                        this.endBrowserView(existing);
                        existing.ws.close(4009, "session-replaced");
                        this.clients.delete(session.sessionId);
                    }
                    authenticated = { ws, session };
                    this.pendingSockets.delete(ws);
                    this.clients.set(session.sessionId, authenticated);
                    const { fps } = this.targetStreamProfile();
                    this.sendJson(ws, {
                        t: "ready",
                        ...(session.botId && this.browser ? { browserReady: true } : {}),
                        sessionId: session.sessionId,
                        width: this.displayWidth,
                        height: this.displayHeight,
                        mode: this.controlState.mode,
                        fps,
                    });
                    this.audit?.log({
                        event: "stream.client_authenticated",
                        outcome: "ok",
                        actor: session.accountId,
                        details: { sessionId: session.sessionId, deviceId: session.deviceId },
                    });
                    void this.ensureHelperStreamRunning(true);
                }
                catch (err) {
                    const code = err instanceof ComputerError ? err.code : "computer/auth-failed";
                    const message = err instanceof Error ? err.message : "Authentication failed";
                    this.audit?.log({
                        event: "stream.auth_failed",
                        outcome: "denied",
                        summary: message,
                        details: { sessionId: msg.sessionId, code },
                    });
                    this.sendJson(ws, { t: "error", code, message });
                    ws.close(4003, "auth-failed");
                }
                return;
            }
            const client = authenticated;
            if ((client.pendingInputs ?? 0) >= 64) {
                ws.close(4002, "input-overflow");
                return;
            }
            const mayControl = this.controlState.canAcceptRemoteInput();
            const generation = this.inputGeneration;
            client.pendingInputs = (client.pendingInputs ?? 0) + 1;
            client.queue = (client.queue ?? Promise.resolve()).then(async () => {
                if (this.clients.get(client.session.sessionId) !== client)
                    return;
                const input = msg.t === "key" || msg.t === "mouse" || (msg.t === "browser" && msg.input?.action !== "status");
                if (input && (!mayControl || generation !== this.inputGeneration)) {
                    this.droppedInputsCount++;
                    return;
                }
                await this.handleClientMessage(client, msg);
            }).catch(() => {
                this.sendJson(ws, { t: "browser", error: "浏览器操作失败，请检查连接和页面状态" });
            }).finally(() => { client.pendingInputs = (client.pendingInputs ?? 1) - 1; });
        });
        ws.on("close", () => {
            clearTimeout(authTimer);
            this.pendingSockets.delete(ws);
            if (authenticated) {
                const current = this.clients.get(authenticated.session.sessionId);
                if (current?.ws === ws) {
                    this.endBrowserView(authenticated);
                    this.clients.delete(authenticated.session.sessionId);
                    this.controlState.unregisterStreamSession(authenticated.session.sessionId);
                    void this.stopHelperStreamIfIdle();
                }
            }
        });
        ws.on("error", () => {
            // Close event handles cleanup.
        });
    }
    inputGeneration = 0;
    hasDesktopViewer() {
        return Array.from(this.clients.values()).some(c => !c.browserView);
    }
    endBrowserView(client) {
        client.browserInput?.abort("takeover");
        client.browserView?.abort();
        client.browserView = undefined;
    }
    async assertBrowserAvailable(signal) {
        const status = await this.helper.getStatus();
        signal.throwIfAborted();
        if (status.screenLocked || !status.tcc.screenCapture || this.controlState.mode === "estop") {
            throw new ComputerError("computer/unavailable", "浏览器已暂停，请检查锁屏、录屏权限和急停状态");
        }
    }
    async streamBrowser(client, owner, signal) {
        if (!this.browser)
            return;
        let failed = false;
        while (!signal.aborted && client.ws.readyState === WebSocket.OPEN) {
            try {
                if (client.ws.bufferedAmount <= this.maxBufferedBytes) {
                    await this.assertBrowserAvailable(signal);
                    const frame = await this.browser.frame(owner);
                    await this.assertBrowserAvailable(signal);
                    if (signal.aborted)
                        return;
                    if (frame.jpeg.length > 0 && frame.jpeg.length <= this.maxFrameBytes) {
                        client.ws.send(encodeStreamVideoFrame(frame), { binary: true });
                        this.broadcastFramesCount++;
                        failed = false;
                    }
                    else
                        this.droppedFramesCount++;
                }
                else
                    this.droppedFramesCount++;
            }
            catch {
                if (signal.aborted)
                    return;
                if (!failed)
                    this.sendJson(client.ws, { t: "browser", error: "浏览器画面暂停，请检查 Chrome、锁屏状态和权限" });
                failed = true;
            }
            await new Promise(resolve => setTimeout(resolve, failed ? 1500 : 1000 / this.targetStreamProfile().fps));
        }
    }
    async handleClientMessage(client, msg) {
        const type = msg.t;
        if (type === "ping") {
            this.sendJson(client.ws, { t: "pong", ts: msg.ts ?? null, serverTs: Date.now() });
            return;
        }
        if (type === "mode") {
            if (typeof msg.fps === "number" && Number.isFinite(msg.fps) && msg.fps >= 1) {
                client.requestedFps = Math.round(msg.fps);
                await this.ensureHelperStreamRunning(false);
                const { fps } = this.targetStreamProfile();
                this.sendJson(client.ws, { t: "state", mode: this.controlState.mode, fps });
            }
            return;
        }
        const { accountId, botId } = client.session;
        const owner = botId && this.browser ? { accountId, botId } : undefined;
        if (type === "source") {
            if (!owner || (msg.source !== "desktop" && msg.source !== "browser")) {
                this.sendJson(client.ws, { t: "browser", error: "当前连接不支持专属浏览器" });
                return;
            }
            this.endBrowserView(client);
            if (msg.source === "browser")
                client.browserView = new AbortController();
            this.sendJson(client.ws, { t: "source", source: msg.source });
            if (client.browserView) {
                void this.streamBrowser(client, owner, client.browserView.signal);
                await this.stopHelperStreamIfIdle();
            }
            else
                await this.ensureHelperStreamRunning(true);
            return;
        }
        if (type !== "mouse" && type !== "key" && type !== "browser")
            return;
        const browser = client.browserView && owner ? this.browser : undefined;
        if (type === "browser" && !browser)
            return;
        if (type !== "browser" && (msg.source ?? "desktop") !== (browser ? "browser" : "desktop")) {
            this.droppedInputsCount++;
            return;
        }
        if (browser && owner && client.browserView) {
            const watching = type === "browser" && msg.input?.action === "status";
            const signal = watching ? client.browserView.signal : (client.browserInput = new AbortController()).signal;
            await this.assertBrowserAvailable(signal);
            if (type === "browser") {
                const input = parseMacBrowserAction(msg.input, "phone");
                if (!input || (input.action !== "status" && !this.controlState.canAcceptRemoteInput())) {
                    this.sendJson(client.ws, { t: "browser", error: "请先接管浏览器并检查请求参数" });
                    return;
                }
                if (input.action !== "status") {
                    await browser.run(owner, input, signal);
                    signal.throwIfAborted();
                }
                const status = await browser.run(owner, { action: "status" }, signal);
                await this.assertBrowserAvailable(signal);
                if (!signal.aborted)
                    this.sendJson(client.ws, { t: "browser", status });
                return;
            }
        }
        if (type === "mouse") {
            // Strictly accept mouse input ONLY in human_takeover mode; silently drop otherwise.
            if (!this.controlState.canAcceptRemoteInput()) {
                this.droppedInputsCount += 1;
                return;
            }
            const action = msg.action;
            const x = msg.x;
            const y = msg.y;
            if (typeof action !== "string"
                || !["click", "double_click", "right_click", "move", "drag", "scroll"].includes(action)
                || typeof x !== "number"
                || typeof y !== "number"
                || !Number.isFinite(x)
                || !Number.isFinite(y)
                || x < 0
                || x > this.displayWidth
                || y < 0
                || y > this.displayHeight) {
                return;
            }
            const params = {
                action: action,
                x,
                y,
                ...(typeof msg.toX === "number" && Number.isFinite(msg.toX) ? { toX: msg.toX } : {}),
                ...(typeof msg.toY === "number" && Number.isFinite(msg.toY) ? { toY: msg.toY } : {}),
                ...(msg.button === "left" || msg.button === "right" || msg.button === "middle" ? { button: msg.button } : {}),
                ...(typeof msg.deltaX === "number" && Number.isFinite(msg.deltaX) ? { deltaX: msg.deltaX } : {}),
                ...(typeof msg.deltaY === "number" && Number.isFinite(msg.deltaY) ? { deltaY: msg.deltaY } : {}),
                restoreCursor: false,
            };
            try {
                if (browser && owner)
                    await browser.mouse(owner, params, client.browserInput?.signal);
                else
                    await this.helper.mouse(params);
            }
            catch (err) {
                if (browser)
                    throw err;
                const code = err instanceof ComputerError ? err.code : "computer/unavailable";
                this.sendJson(client.ws, { t: "error", code, message: err.message });
            }
            return;
        }
        if (type === "key") {
            // Strictly accept keyboard input ONLY in human_takeover mode; silently drop otherwise.
            if (!this.controlState.canAcceptRemoteInput()) {
                this.droppedInputsCount += 1;
                return;
            }
            const action = msg.action;
            if (typeof action !== "string"
                || !["type", "hotkey", "key_press", "key_down", "key_up"].includes(action)) {
                return;
            }
            const modifiers = Array.isArray(msg.modifiers)
                ? msg.modifiers.filter((m) => typeof m === "string").slice(0, 6)
                : undefined;
            const params = {
                action: action,
                ...(typeof msg.text === "string" ? { text: msg.text } : {}),
                ...(msg.mode === "auto" || msg.mode === "unicode" || msg.mode === "clipboard" ? { mode: msg.mode } : {}),
                ...(typeof msg.key === "string" ? { key: msg.key } : {}),
                ...(modifiers ? { modifiers } : {}),
            };
            try {
                // Note: typed text during takeover (passwords/2FA) is NEVER logged or sent to bot-runtime.
                if (browser && owner)
                    await browser.keyboard(owner, params, client.browserInput?.signal);
                else
                    await this.helper.keyboard(params);
            }
            catch (err) {
                if (browser)
                    throw err;
                const code = err instanceof ComputerError ? err.code : "computer/unavailable";
                this.sendJson(client.ws, { t: "error", code, message: err.message });
            }
        }
    }
    /** Broadcast a binary video frame to all authenticated viewers with size and backpressure guards. */
    broadcastFrame(frame) {
        if (frame.jpeg.length === 0 || frame.jpeg.length > this.maxFrameBytes) {
            this.droppedFramesCount += 1;
            return false;
        }
        if (this.clients.size === 0) {
            return false;
        }
        const packet = encodeStreamVideoFrame(frame);
        let sent = 0;
        for (const client of this.clients.values()) {
            if (client.browserView || client.ws.readyState !== WebSocket.OPEN)
                continue;
            if (client.ws.bufferedAmount > this.maxBufferedBytes) {
                this.droppedFramesCount += 1;
                continue;
            }
            client.ws.send(packet, { binary: true });
            sent += 1;
        }
        if (sent > 0) {
            this.broadcastFramesCount += 1;
            return true;
        }
        return false;
    }
    handleModeChange(mode) {
        this.inputGeneration++;
        if (mode === "idle" || mode === "estop") {
            for (const client of this.clients.values())
                client.browserInput?.abort(mode === "idle" ? "takeover" : "estop");
        }
        const { fps } = this.targetStreamProfile();
        this.broadcastJson({ t: "state", mode, fps });
        if (this.clients.size > 0) {
            void this.ensureHelperStreamRunning(false);
        }
    }
    revokeSessions(sessionIds, reason) {
        for (const sessionId of sessionIds) {
            const client = this.clients.get(sessionId);
            if (!client)
                continue;
            this.endBrowserView(client);
            this.clients.delete(sessionId);
            this.sendJson(client.ws, { t: "revoked", sessionId, reason });
            try {
                client.ws.close(4008, reason.slice(0, 100));
            }
            catch {
                // Ignore.
            }
        }
        void this.stopHelperStreamIfIdle();
        this.audit?.log({
            event: "stream.sessions_revoked",
            outcome: "info",
            summary: `Revoked ${sessionIds.length} stream session(s): ${reason}`,
            details: { count: sessionIds.length, reason },
        });
    }
    broadcastJson(payload) {
        const encoded = JSON.stringify(payload);
        for (const client of this.clients.values()) {
            if (client.ws.readyState === WebSocket.OPEN) {
                client.ws.send(encoded);
            }
        }
    }
    sendJson(ws, payload) {
        if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify(payload));
        }
    }
}
function rawDataToString(data) {
    if (typeof data === "string")
        return data;
    if (Buffer.isBuffer(data))
        return data.toString("utf8");
    if (Array.isArray(data))
        return Buffer.concat(data).toString("utf8");
    return Buffer.from(data).toString("utf8");
}
