import { EventEmitter } from "node:events";
import { connect as tlsConnect } from "node:tls";
import { createHash, X509Certificate } from "node:crypto";
import { URL } from "node:url";
import { WebSocket } from "ws";
import { b64urlEncode, makeLinkRevalidateRes, } from "@dsh-mobile/protocol";
export function peerSpkiFingerprint(tlsSocket) {
    const cert = tlsSocket.getPeerCertificate(true);
    if (!cert || !cert.raw)
        throw new Error("missing peer certificate");
    const x509 = new X509Certificate(cert.raw);
    const spki = x509.publicKey.export({ type: "spki", format: "der" });
    const digest = createHash("sha256").update(spki).digest();
    return b64urlEncode(new Uint8Array(digest));
}
export class VirtualRelaySocket extends EventEmitter {
    linkId;
    sendToGateway;
    onCloseLink;
    readyState = 1; // 1 = OPEN
    bufferedAmount = 0;
    constructor(linkId, sendToGateway, onCloseLink) {
        super();
        this.linkId = linkId;
        this.sendToGateway = sendToGateway;
        this.onCloseLink = onCloseLink;
    }
    send(data, cb) {
        if (this.readyState !== 1) {
            cb?.(new Error("socket not open"));
            return;
        }
        const text = typeof data === "string" ? data : data.toString("utf8");
        try {
            const frame = JSON.parse(text);
            this.sendToGateway({ t: "link/frame", linkId: this.linkId, frame });
            cb?.();
        }
        catch (err) {
            cb?.(err);
        }
    }
    receiveFrame(frame) {
        if (this.readyState !== 1)
            return;
        const buf = Buffer.from(JSON.stringify(frame));
        this.emit("message", buf, false);
    }
    close(code = 1000, reason = "normal") {
        if (this.readyState === 2 || this.readyState === 3)
            return;
        this.readyState = 3; // CLOSED
        this.onCloseLink(this.linkId, code, reason);
        this.emit("close", code, Buffer.from(reason));
    }
    handleRemoteClose(code = 1000, reason = "closed-by-gateway") {
        if (this.readyState === 2 || this.readyState === 3)
            return;
        this.readyState = 3;
        this.emit("close", code, Buffer.from(reason));
    }
}
export class GatewayUplinkClient {
    options;
    ws = null;
    virtualSockets = new Map();
    virtualConnections = new Map();
    pingTimer = null;
    reconnectTimer = null;
    isDisposed = false;
    isConnected = false;
    reconnectAttempt = 0;
    authSynced = false;
    enrollConsumed = false;
    connectedAt = null;
    lastCloseAt = null;
    lastError = null;
    constructor(options) {
        this.options = options;
    }
    log(level, message) {
        this.options.log?.(level, `[gateway-uplink] ${message}`);
    }
    start() {
        if (this.isDisposed)
            return;
        // The gateway rejects an uplink whose `workerCredential` is empty with
        // `4003 malformed-hello`, which reads like a protocol bug rather than the
        // configuration gap it actually is. Catching it here also stops the
        // pointless reconnect loop: no retry can invent a credential.
        if (!this.options.workerCredential) {
            this.log("error", "gatewayWorkerCredential is not configured; refusing to open the uplink " +
                "(the gateway would close it with 4003 malformed-hello). " +
                "Set gatewayWorkerCredential to the gateway's worker.credential, then restart DSH.");
            return;
        }
        this.connect();
    }
    connect() {
        if (this.isDisposed)
            return;
        try {
            const parsed = new URL(this.options.gatewayUrl);
            const port = parsed.port ? Number(parsed.port) : 8443;
            const expectedPin = this.options.gatewayPin;
            let pinFailed = false;
            const ws = new WebSocket(new URL("/v1/uplink", parsed).toString(), {
                createConnection: () => {
                    const tlsSocket = tlsConnect({
                        host: parsed.hostname,
                        port,
                        rejectUnauthorized: false,
                        checkServerIdentity: () => undefined,
                        minVersion: "TLSv1.2",
                    });
                    tlsSocket.on("error", () => undefined);
                    tlsSocket.once("secureConnect", () => {
                        try {
                            const actualPin = peerSpkiFingerprint(tlsSocket);
                            if (actualPin !== expectedPin) {
                                pinFailed = true;
                                tlsSocket.destroy(new Error(`gateway pin mismatch: expected ${expectedPin}, got ${actualPin}`));
                            }
                        }
                        catch (err) {
                            pinFailed = true;
                            tlsSocket.destroy(err instanceof Error ? err : new Error(String(err)));
                        }
                    });
                    return tlsSocket;
                },
            });
            this.ws = ws;
            ws.on("open", () => {
                this.isConnected = true;
                this.connectedAt = Date.now();
                this.lastError = null;
                this.log("info", `connected to gateway ${this.options.gatewayUrl}`);
                // Send uplink/hello
                const hello = {
                    t: "uplink/hello",
                    // start() refuses to connect without a credential, so an empty string
                    // here would mean a programming error rather than a deployment gap.
                    workerCredential: this.options.workerCredential ?? "",
                    ...(!this.enrollConsumed && this.options.enrollCode ? { enrollCode: this.options.enrollCode } : {}),
                    hostId: this.options.transport.hostId,
                    hostName: this.options.transport.hostName,
                    platform: this.options.transport.hostDescriptor.platform,
                    hostPubKey: b64urlEncode(this.options.transport.hostIdentity.publicKey),
                    dshVersion: this.options.transport.hostDescriptor.dshVersion,
                    bridgeVersion: this.options.transport.hostDescriptor.bridgeVersion,
                    caps: [...this.options.transport.caps],
                };
                ws.send(JSON.stringify(hello));
                // Start ping timer
                this.pingTimer = setInterval(() => {
                    if (ws.readyState === 1) {
                        ws.send(JSON.stringify({ t: "ping", at: Date.now() }));
                    }
                }, 25000);
            });
            ws.on("message", (data) => {
                try {
                    const text = data.toString("utf8");
                    const frame = JSON.parse(text);
                    if (frame.t === "auth/sync" && frame.op === "req") {
                        this.sendSync("handshake");
                        return;
                    }
                    if (frame.t === "uplink/hello_ok") {
                        return;
                    }
                    if (frame.t === "link/revalidate" && frame.op === "req") {
                        const req = frame;
                        const bindings = this.options.getSyncBindings();
                        const match = bindings.find((item) => item.bindingId === req.bindingId);
                        const valid = Boolean(match && !match.revokedAt && match.authEpoch === req.authEpoch);
                        if (valid)
                            this.virtualConnections.get(req.linkId)?.extendAuthLease();
                        ws.send(JSON.stringify(makeLinkRevalidateRes({
                            linkId: req.linkId,
                            valid,
                            ...(valid ? {} : { reason: "epoch-mismatch" }),
                        })));
                        return;
                    }
                    if (frame.t === "link/open") {
                        if (!this.authSynced) {
                            this.log("warn", "ignoring link/open before auth/sync");
                            return;
                        }
                        const openFrame = frame;
                        const { linkId } = openFrame;
                        // Replayed opens must not orphan an already tracked socket.
                        if (this.virtualSockets.has(linkId))
                            return;
                        // P3 relay diagnostics: without this line a relayed phone and a
                        // LAN phone look identical in the bridge log ("phone authenticated").
                        this.log("info", `relay link opened: linkId=${linkId} device=${openFrame.deviceId} binding=${openFrame.bindingId} role=${openFrame.role}`);
                        const vSocket = new VirtualRelaySocket(linkId, (outFrame) => {
                            if (this.ws?.readyState === 1) {
                                this.ws.send(JSON.stringify(outFrame));
                            }
                        }, (closedLinkId, code, reason) => {
                            this.virtualSockets.delete(closedLinkId);
                            this.virtualConnections.delete(closedLinkId);
                            if (this.ws?.readyState === 1) {
                                this.ws.send(JSON.stringify({ t: "link/close", linkId: closedLinkId, code, reason }));
                            }
                        });
                        this.virtualSockets.set(linkId, vSocket);
                        const conn = this.options.transport.registerVirtualConnection(vSocket, "gateway-relay", "relay");
                        // Admission may close the virtual socket synchronously; its close
                        // callback already removed the link from virtualSockets.
                        if (conn !== undefined)
                            this.virtualConnections.set(linkId, conn);
                        return;
                    }
                    if (frame.t === "link/frame") {
                        const linkFrame = frame;
                        const vSocket = this.virtualSockets.get(linkFrame.linkId);
                        if (vSocket) {
                            vSocket.receiveFrame(linkFrame.frame);
                        }
                        return;
                    }
                    if (frame.t === "link/close") {
                        const linkClose = frame;
                        const vSocket = this.virtualSockets.get(linkClose.linkId);
                        if (vSocket) {
                            vSocket.handleRemoteClose(linkClose.code ?? 1000, linkClose.reason);
                            this.virtualSockets.delete(linkClose.linkId);
                            this.virtualConnections.delete(linkClose.linkId);
                        }
                        return;
                    }
                }
                catch (err) {
                    this.log("warn", `failed to handle gateway frame: ${err.message}`);
                }
            });
            ws.on("close", (code, reason) => {
                this.isConnected = false;
                this.authSynced = false;
                this.lastCloseAt = Date.now();
                this.lastError = `uplink closed (${code} ${reason.toString()})`;
                if (this.pingTimer) {
                    clearInterval(this.pingTimer);
                    this.pingTimer = null;
                }
                // Close all existing virtual connections
                for (const [linkId, vSocket] of Array.from(this.virtualSockets.entries())) {
                    vSocket.handleRemoteClose(4012, "gateway-uplink-closed");
                    this.virtualSockets.delete(linkId);
                    this.virtualConnections.delete(linkId);
                }
                if (!this.isDisposed && !pinFailed) {
                    this.reconnectAttempt += 1;
                    const delay = Math.min(60_000, 3000 * 2 ** Math.min(this.reconnectAttempt - 1, 5));
                    const jitter = Math.floor(delay * 0.2 * Math.random());
                    this.log("warn", `uplink closed (${code} ${reason.toString()}); reconnecting in ${delay + jitter}ms...`);
                    this.reconnectTimer = setTimeout(() => this.connect(), delay + jitter);
                }
                else if (pinFailed) {
                    this.log("error", `uplink TLS pin check failed; not reconnecting`);
                }
            });
            ws.on("error", (err) => {
                this.lastError = `uplink socket error: ${err.message}`;
                this.log("warn", `uplink socket error: ${err.message}`);
            });
        }
        catch (err) {
            this.lastError = `uplink setup error: ${err.message}`;
            this.log("error", `uplink setup error: ${err.message}`);
            if (!this.isDisposed) {
                this.reconnectAttempt += 1;
                const delay = Math.min(60_000, 3000 * 2 ** Math.min(this.reconnectAttempt - 1, 5));
                this.reconnectTimer = setTimeout(() => this.connect(), delay);
            }
        }
    }
    close() {
        this.isDisposed = true;
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        if (this.pingTimer) {
            clearInterval(this.pingTimer);
            this.pingTimer = null;
        }
        for (const vSocket of this.virtualSockets.values()) {
            vSocket.close(1000, "bridge-disposed");
        }
        this.virtualSockets.clear();
        this.virtualConnections.clear();
        if (this.ws) {
            try {
                this.ws.close(1000, "normal");
            }
            catch {
                // ignore
            }
            this.ws = null;
        }
    }
    /**
     * Compose the current binding snapshot for the gateway. Shared by the
     * handshake reply (a gateway-initiated `auth/sync req`) and by pushes after a
     * local change, so both paths can never drift apart.
     */
    buildSyncFrame() {
        const bindings = this.options.getSyncBindings();
        const revokedBindings = this.options.getRevokedBindingIds?.() ?? bindings.filter((b) => b.revokedAt).map((b) => b.bindingId);
        const authEpoch = this.options.hostAuthEpoch?.()
            ?? bindings.reduce((max, item) => Math.max(max, item.authEpoch ?? 1), 1);
        return {
            t: "auth/sync",
            op: "res",
            hostId: this.options.transport.hostId,
            authEpoch,
            bindings,
            revokedBindings,
        };
    }
    /**
     * Send the current binding snapshot. The gateway's `auth/sync res` handler is
     * stateless — it registers/upserts whatever it is given and revokes whatever
     * is listed — so sending it outside the handshake is valid.
     */
    sendSync(reason) {
        const ws = this.ws;
        if (this.isDisposed || ws === null || ws.readyState !== 1)
            return false;
        const res = this.buildSyncFrame();
        ws.send(JSON.stringify(res));
        this.authSynced = true;
        this.enrollConsumed = true;
        this.reconnectAttempt = 0;
        this.log("info", reason === "handshake"
            ? `synchronized ${res.bindings.length} bindings with gateway`
            : `pushed ${res.bindings.length} bindings to gateway (bindings changed)`);
        return true;
    }
    /**
     * Push a fresh binding snapshot after the durable binding set changed: a phone
     * claimed a pairing code, or a binding/device was revoked.
     *
     * The gateway asks for `auth/sync` exactly once per uplink handshake, so
     * without this a binding created while the uplink stays connected would remain
     * unknown to the gateway and every relay dial would fail with
     * `unknown-binding` until the uplink happened to reconnect.
     *
     * Safe to call at any time: when the uplink is down, or the handshake's
     * `auth/sync req` has not arrived yet, the next handshake sends a full
     * snapshot anyway, so there is nothing to push.
     */
    notifyBindingsChanged() {
        if (!this.isConnected || !this.authSynced)
            return;
        this.sendSync("bindings-changed");
    }
    isUplinkConnected() {
        return this.isConnected;
    }
    /**
     * Operator-facing uplink state for the bridge admin surface. Never includes
     * the worker credential; the gateway URL and pin are already public in the
     * pairing QR.
     */
    status() {
        return {
            url: this.options.gatewayUrl,
            connected: this.isConnected,
            authSynced: this.authSynced,
            reconnectAttempt: this.reconnectAttempt,
            lastError: this.lastError,
            connectedAt: this.connectedAt,
            lastCloseAt: this.lastCloseAt,
            activeLinks: this.virtualConnections.size,
        };
    }
}
