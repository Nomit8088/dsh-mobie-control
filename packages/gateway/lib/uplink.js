import { makeUplinkHelloOk, } from "@dsh-mobile/protocol";
import { hashToken } from "./db.js";
import { timingSafeEqualString } from "./credentials.js";
import { GATEWAY_VERSION } from "./types.js";
export class UplinkHandler {
    db;
    router;
    gatewayId;
    workerCredentialHash;
    constructor(db, router, gatewayId, workerCredential) {
        this.db = db;
        this.router = router;
        this.gatewayId = gatewayId;
        this.workerCredentialHash = hashToken(workerCredential);
    }
    handleConnection(ws) {
        let client = null;
        let authTimeout = setTimeout(() => {
            if (!client) {
                try {
                    ws.close(4004, "auth-timeout");
                }
                catch {
                    // ignore
                }
            }
        }, 10000);
        ws.on("error", () => {
            try {
                ws.close(4007, "socket-error");
            }
            catch {
                // ignore
            }
        });
        ws.on("message", (raw) => {
            try {
                const text = typeof raw === "string" ? raw : raw.toString("utf8");
                const frame = JSON.parse(text);
                if (frame.t === "ping") {
                    ws.send(JSON.stringify({ t: "pong", at: Date.now() }));
                    if (client)
                        client.lastPingAt = Date.now();
                    return;
                }
                if (frame.t === "pong") {
                    if (client)
                        client.lastPingAt = Date.now();
                    return;
                }
                if (!client) {
                    if (frame.t !== "uplink/hello") {
                        ws.close(4003, "expected-uplink-hello");
                        return;
                    }
                    if (authTimeout) {
                        clearTimeout(authTimeout);
                        authTimeout = null;
                    }
                    const hello = frame;
                    if (!hello.hostId || !hello.hostPubKey || !hello.hostName || !hello.workerCredential) {
                        ws.close(4003, "malformed-hello");
                        return;
                    }
                    if (!timingSafeEqualString(hashToken(hello.workerCredential), this.workerCredentialHash)) {
                        this.db.recordAudit("uplink/bad-credential", hello.hostId, null, null);
                        ws.close(4003, "bad-worker-credential");
                        return;
                    }
                    const existing = this.db.getHost(hello.hostId);
                    if (existing && existing.revoked_at !== null) {
                        ws.close(4001, "host-revoked");
                        return;
                    }
                    if (!existing) {
                        if (!hello.enrollCode) {
                            ws.close(4003, "enroll-code-required");
                            return;
                        }
                        const claim = this.db.claimJoinCode(hello.enrollCode, hello.hostId);
                        if (!claim.ok || claim.purpose !== "host-enroll") {
                            this.db.recordAudit("uplink/enroll-failed", hello.hostId, claim.reason ?? "unknown", null);
                            ws.close(4003, "enroll-code-invalid");
                            return;
                        }
                    }
                    try {
                        this.db.registerHost({
                            hostId: hello.hostId,
                            name: hello.hostName,
                            platform: hello.platform ?? "unknown",
                            hostPubKey: hello.hostPubKey,
                            dshVersion: hello.dshVersion,
                            bridgeVersion: hello.bridgeVersion,
                        });
                    }
                    catch (err) {
                        if (err.message === "host-key-mismatch") {
                            this.db.recordAudit("uplink/host-key-mismatch", hello.hostId, null, null);
                            ws.close(4003, "host-key-mismatch");
                            return;
                        }
                        throw err;
                    }
                    client = {
                        ws,
                        hostId: hello.hostId,
                        hostName: hello.hostName,
                        platform: hello.platform ?? "unknown",
                        hostPubKey: hello.hostPubKey,
                        dshVersion: hello.dshVersion,
                        bridgeVersion: hello.bridgeVersion,
                        caps: hello.caps ?? [],
                        authSynced: false,
                        connectedAt: Date.now(),
                        lastPingAt: Date.now(),
                    };
                    this.router.registerUplink(client);
                    ws.send(JSON.stringify(makeUplinkHelloOk({
                        gateway: { id: this.gatewayId, version: GATEWAY_VERSION },
                    })));
                    ws.send(JSON.stringify({ t: "auth/sync", op: "req" }));
                    return;
                }
                if (frame.t === "auth/sync" && frame.op === "res") {
                    const sync = frame;
                    if (Array.isArray(sync.bindings)) {
                        for (const b of sync.bindings) {
                            if (b.deviceId && b.devicePubKey) {
                                this.db.registerDevice({
                                    deviceId: b.deviceId,
                                    name: b.deviceName ?? null,
                                    devicePubKey: b.devicePubKey,
                                });
                            }
                            this.db.upsertBinding({
                                bindingId: b.bindingId,
                                hostId: client.hostId,
                                deviceId: b.deviceId,
                                role: b.role ?? "operator",
                                authEpoch: b.authEpoch ?? 1,
                                revokedAt: b.revokedAt,
                            });
                        }
                    }
                    if (Array.isArray(sync.revokedBindings)) {
                        for (const bId of sync.revokedBindings) {
                            this.db.revokeBinding(bId);
                            this.router.closeLinksForBinding(bId);
                        }
                    }
                    client.authSynced = true;
                    return;
                }
                if (frame.t === "link/revalidate" && frame.op === "res") {
                    const res = frame;
                    this.router.handleRevalidateRes(res);
                    return;
                }
                if (frame.t === "link/frame") {
                    const linkFrame = frame;
                    this.router.forwardToPhone(linkFrame.linkId, linkFrame.frame);
                    return;
                }
                if (frame.t === "link/close") {
                    const linkClose = frame;
                    this.router.closeLink(linkClose.linkId, linkClose.code ?? 1000, linkClose.reason ?? "closed-by-host");
                    return;
                }
            }
            catch (err) {
                try {
                    ws.close(4007, "bad-frame");
                }
                catch {
                    // ignore
                }
            }
        });
        ws.on("close", () => {
            if (authTimeout) {
                clearTimeout(authTimeout);
                authTimeout = null;
            }
            if (client) {
                this.router.removeUplink(client.hostId, ws);
                this.db.updateHostLastSeen(client.hostId);
            }
        });
    }
}
