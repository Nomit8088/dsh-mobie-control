/**
 * Loopback official owner client used to join DSH's forwarded $events
 * broadcast (approvals and open questions). It exchanges the process launch
 * token for a v2 API-operator cookie, opens the /api/remote.mux WebSocket and
 * subscribes to the $events stream; answers go to POST /api/$events/result.
 *
 * docs/shared/implementation-facts.md §D3 / docs/shared/protocol.md §7.
 */
import WebSocket from "ws";
import { BridgeError } from "@dsh-mobile/protocol";
const MAX_FRAME_BYTES = 1024 * 1024;
const RECONNECT_MIN_MS = 500;
const RECONNECT_MAX_MS = 8000;
export class OwnerEventClient {
    deps;
    callbacks;
    socket;
    cookie;
    clientId;
    streamId;
    generation = 0;
    rpcSequence = 0;
    stopped = false;
    reconnectTimer;
    reconnectDelay = RECONNECT_MIN_MS;
    connecting;
    lastDisconnect;
    reconnectCount = 0;
    lifetime = new AbortController();
    constructor(deps, callbacks) {
        this.deps = deps;
        this.callbacks = callbacks;
    }
    diagnostics() {
        return {
            ready: this.ready,
            clientId: this.clientId,
            generation: this.generation,
            reconnectCount: this.reconnectCount,
            lastDisconnect: this.lastDisconnect ?? null,
            socketState: this.socket?.readyState ?? null,
            streamId: this.streamId ?? null,
        };
    }
    get ready() {
        return this.socket !== undefined && this.socket.readyState === WebSocket.OPEN && this.clientId !== undefined;
    }
    get currentClientId() {
        return this.clientId;
    }
    /** Connect once; failures reject. Reconnects after a previously successful start are automatic. */
    async start() {
        if (this.stopped)
            this.lifetime = new AbortController();
        this.stopped = false;
        await this.connect();
    }
    async stop() {
        this.stopped = true;
        this.lifetime.abort();
        if (this.reconnectTimer !== undefined)
            clearTimeout(this.reconnectTimer);
        this.reconnectTimer = undefined;
        const socket = this.socket;
        this.socket = undefined;
        this.clientId = undefined;
        this.streamId = undefined;
        this.cookie = undefined;
        if (socket !== undefined && socket.readyState !== WebSocket.CLOSED) {
            // Close the transport before Cordis releases this activation's services.
            // terminate also handles a socket still in CONNECTING state.
            await new Promise((resolve) => {
                socket.once("close", () => resolve());
                socket.terminate();
            });
        }
        await this.connecting?.catch(() => undefined);
    }
    async connect() {
        if (this.stopped)
            return;
        if (this.connecting !== undefined)
            return this.connecting;
        this.connecting = (async () => {
            try {
                if (this.socket !== undefined) {
                    const previous = this.socket;
                    this.socket = undefined;
                    try {
                        previous.close(1000, "reconnect");
                    }
                    catch {
                        // ignore
                    }
                }
                this.clientId = undefined;
                this.streamId = undefined;
                await this.exchangeCookie();
                if (this.stopped)
                    return;
                await this.openSocket();
                this.reconnectDelay = RECONNECT_MIN_MS;
            }
            catch (error) {
                this.connecting = undefined;
                this.scheduleReconnect("connect-failed");
                throw error;
            }
            finally {
                this.connecting = undefined;
            }
        })();
        return this.connecting;
    }
    async exchangeCookie() {
        const origin = this.deps.getOrigin();
        const authenticated = this.deps.authenticatedUrl(origin);
        const token = new URL(authenticated).searchParams.get("token");
        if (token === null || token.length === 0)
            throw new BridgeError("internal/bridge-error", "authenticatedUrl carries no launch token");
        const response = await fetch(origin + "/connect?token=" + encodeURIComponent(token) + "&interactions=answer", {
            redirect: "manual",
            signal: AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(10_000)]),
            headers: { accept: "application/json, text/plain, */*" },
        });
        if (response.status !== 302 && response.status !== 200) {
            throw new BridgeError("internal/bridge-error", "owner client /connect returned HTTP " + response.status);
        }
        const setCookies = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [response.headers.get("set-cookie") ?? ""];
        const cookie = setCookies.filter((value) => value.length > 0).map((value) => value.split(";", 1)[0]).join("; ");
        if (cookie.length === 0)
            throw new BridgeError("internal/bridge-error", "owner client /connect returned no Set-Cookie");
        this.cookie = cookie;
    }
    async openSocket() {
        const origin = this.deps.getOrigin();
        const wsUrl = origin.replace(/^http/, "ws") + "/api/remote.mux";
        const socket = new WebSocket(wsUrl, { headers: { cookie: this.cookie ?? "" } });
        this.socket = socket;
        socket.on("message", (data) => {
            if (this.socket === socket && !this.stopped)
                this.handleMessage(data.toString());
        });
        socket.on("close", (code) => {
            if (this.socket === socket)
                this.disconnect("socket-close-" + code);
        });
        socket.on("error", () => this.deps.log("warn", "owner $events socket error"));
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new BridgeError("internal/upstream-timeout", "owner $events socket open timed out")), 10_000);
            socket.once("open", () => {
                clearTimeout(timer);
                resolve();
            });
            socket.once("close", () => {
                clearTimeout(timer);
                reject(new BridgeError("interaction/unavailable", "owner $events socket closed during connect"));
            });
            socket.once("error", (error) => {
                clearTimeout(timer);
                reject(new BridgeError("internal/upstream-error", "owner $events socket failed: " + error.message));
            });
        });
        this.streamId = "events";
        this.callbacks.beforeStreamOpen?.();
        socket.send(JSON.stringify({ type: "open", streamId: this.streamId, endpoint: "$events", payload: { args: {} } }));
    }
    handleMessage(text) {
        if (text.length > MAX_FRAME_BYTES) {
            this.deps.log("warn", "owner $events frame exceeds limit; ignoring");
            return;
        }
        let decoded;
        try {
            decoded = JSON.parse(text);
        }
        catch {
            this.deps.log("warn", "owner $events received non-JSON frame");
            return;
        }
        if (!decoded || !this.streamId || decoded.streamId !== this.streamId)
            return;
        if (decoded.type === "item") {
            const value = decoded.value;
            if (!value || typeof value !== "object")
                return;
            if (value.type === "ready") {
                if (this.clientId !== undefined || typeof value.clientId !== "string" || !value.clientId) {
                    this.disconnect("invalid-ready");
                    return;
                }
                this.clientId = value.clientId;
                this.generation += 1;
                this.callbacks.onReady({ clientId: this.clientId, host: value.host, generation: this.generation });
                return;
            }
            if (!this.ready)
                return;
            if (value.type === "waterfall" && typeof value.eventId === "string" && value.eventId &&
                typeof value.agentId === "string" && value.agentId && value.request && typeof value.request === "object" && !Array.isArray(value.request)) {
                this.callbacks.onWaterfall(value);
                return;
            }
            if (value.type === "cancel" && typeof value.eventId === "string" && value.eventId) {
                this.callbacks.onCancel(value.eventId);
                return;
            }
            if (value.type === "emit") {
                this.callbacks.onEmit?.(value);
            }
            return;
        }
        if (decoded.type === "error" || decoded.type === "end")
            this.disconnect("stream-" + decoded.type);
    }
    disconnect(reason) {
        const socket = this.socket;
        this.clientId = undefined;
        this.socket = undefined;
        this.streamId = undefined;
        this.cookie = undefined;
        socket?.terminate();
        this.callbacks.onDisconnect?.(reason);
        this.scheduleReconnect(reason);
    }
    scheduleReconnect(reason) {
        if (this.stopped || this.reconnectTimer !== undefined || this.connecting !== undefined)
            return;
        const delay = this.reconnectDelay;
        this.reconnectCount += 1;
        this.lastDisconnect = reason;
        this.reconnectDelay = Math.min(RECONNECT_MAX_MS, Math.round(this.reconnectDelay * 1.8));
        this.deps.log("warn", "owner $events disconnected, reconnecting in " + delay + "ms");
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = undefined;
            this.connect().catch(() => {
                this.deps.log("warn", "owner $events reconnect failed");
                this.scheduleReconnect("reconnect-failed");
            });
        }, delay);
    }
    /** Answer one forwarded event. HTTP ok only means the Host received the frame. */
    async respond(eventId, outcome) {
        const clientId = this.clientId;
        const generation = this.generation;
        const cookie = this.cookie;
        if (this.stopped || !this.ready || clientId === undefined || cookie === undefined)
            throw new BridgeError("interaction/unavailable", "owner event client is not ready");
        const origin = this.deps.getOrigin();
        this.rpcSequence += 1;
        const rpcId = "owner-" + this.rpcSequence;
        const body = {
            type: "client-request",
            rpcId,
            method: "$events/result",
            payload: { args: { clientId, eventId, outcome } },
        };
        const response = await fetch(origin + "/api/$events/result", {
            method: "POST",
            redirect: "error",
            signal: AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(10_000)]),
            headers: { cookie, "content-type": "application/json" },
            body: JSON.stringify(body),
        });
        const text = await response.text();
        if (!this.ready || this.generation !== generation)
            throw new BridgeError("interaction/unavailable", "owner event stream changed");
        if (!response.ok)
            throw new BridgeError("internal/upstream-error", "$events/result returned HTTP " + response.status);
        let decoded;
        try {
            decoded = JSON.parse(text);
        }
        catch {
            throw new BridgeError("internal/upstream-error", "$events/result returned non-JSON (HTTP " + response.status + ")");
        }
        const result = decoded?.result;
        if (decoded?.type !== "server-response" || decoded.rpcId !== rpcId || typeof result?.ok !== "boolean") {
            throw new BridgeError("internal/upstream-error", "invalid $events/result response");
        }
        if (!result.ok && (typeof result.error?.code !== "string" || typeof result.error.message !== "string" ||
            !result.error.details || typeof result.error.details !== "object" || Array.isArray(result.error.details))) {
            throw new BridgeError("internal/upstream-error", "invalid $events/result error");
        }
        return { ok: result.ok };
    }
}
