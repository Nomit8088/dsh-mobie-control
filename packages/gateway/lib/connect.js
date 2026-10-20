import { randomBytes } from "node:crypto";
import { b64urlDecode, b64urlEncode, makeRelayChallenge, relayProofContext, verifyText, } from "@dsh-mobile/protocol";
export class ConnectHandler {
    db;
    router;
    gatewayId;
    challengeTtlMs;
    constructor(db, router, gatewayId, challengeTtlMs = 10000) {
        this.db = db;
        this.router = router;
        this.gatewayId = gatewayId;
        this.challengeTtlMs = challengeTtlMs;
    }
    handleConnection(ws) {
        const nonce = b64urlEncode(new Uint8Array(randomBytes(16)));
        const expiresAt = Date.now() + this.challengeTtlMs;
        let link = null;
        let authTimeout = setTimeout(() => {
            if (!link) {
                try {
                    ws.close(4004, "auth-timeout");
                }
                catch {
                    // ignore
                }
            }
        }, this.challengeTtlMs);
        // 1. Send relay/challenge immediately
        const challenge = makeRelayChallenge({
            gatewayId: this.gatewayId,
            nonce,
            expiresAt,
        });
        ws.send(JSON.stringify(challenge));
        ws.on("error", () => {
            try {
                ws.close(4007, "socket-error");
            }
            catch {
                // ignore
            }
        });
        ws.on("message", async (raw) => {
            try {
                const text = typeof raw === "string" ? raw : raw.toString("utf8");
                const frame = JSON.parse(text);
                // 2. Handshake phase: expect relay/hello
                if (!link) {
                    if (frame.t !== "relay/hello") {
                        ws.close(4003, "expected-relay-hello");
                        return;
                    }
                    if (authTimeout) {
                        clearTimeout(authTimeout);
                        authTimeout = null;
                    }
                    if (Date.now() > expiresAt) {
                        ws.close(4003, "challenge-expired");
                        return;
                    }
                    const hello = frame;
                    const { sessionToken, hostId, deviceId, bindingId, proof } = hello;
                    if (!sessionToken || !hostId || !deviceId || !bindingId || !proof?.sig) {
                        ws.close(4003, "invalid-relay-hello");
                        return;
                    }
                    // Verify session token
                    const sessionVerify = this.db.verifyDeviceSession(sessionToken);
                    if (!sessionVerify.valid || sessionVerify.deviceId !== deviceId) {
                        ws.close(4003, "invalid-session-token");
                        return;
                    }
                    // Check device revocation
                    const device = this.db.getDevice(deviceId);
                    if (!device || device.revoked_at !== null) {
                        ws.close(4001, "device-revoked");
                        return;
                    }
                    // Check binding
                    const binding = this.db.getBinding(bindingId);
                    if (!binding || binding.host_id !== hostId || binding.device_id !== deviceId) {
                        ws.close(4003, "unknown-binding");
                        return;
                    }
                    if (binding.revoked_at !== null) {
                        ws.close(4001, "binding-revoked");
                        return;
                    }
                    // Verify Ed25519 proof of holding device key
                    const context = relayProofContext(nonce, this.gatewayId, hostId, deviceId, bindingId);
                    const validSig = await verifyText(b64urlDecode(device.device_pubkey), context, proof.sig);
                    if (!validSig) {
                        ws.close(4003, "bad-proof");
                        return;
                    }
                    // Check target host uplink online
                    const uplink = this.router.getUplink(hostId);
                    if (!uplink || !this.router.isHostOnline(hostId) || !uplink.authSynced) {
                        ws.close(uplink && !uplink.authSynced ? 4010 : 4012, uplink && !uplink.authSynced ? "auth-sync-required" : "host-offline");
                        return;
                    }
                    // Create and register relay link (sends relay/hello_ok to phone and link/open to host)
                    link = this.router.createLink({
                        hostId,
                        deviceId,
                        bindingId,
                        authEpoch: binding.auth_epoch,
                        phoneWs: ws,
                        uplink,
                        gatewayId: this.gatewayId,
                    });
                    return;
                }
                // 3. Relayed traffic: forward frame to host
                this.router.forwardToHost(link.linkId, frame);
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
        ws.on("close", (code, reason) => {
            if (authTimeout) {
                clearTimeout(authTimeout);
                authTimeout = null;
            }
            if (link) {
                this.router.closeLink(link.linkId, code, reason.toString("utf8"));
            }
        });
    }
}
