import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign as cryptoSign, verify as cryptoVerify, } from "node:crypto";
import { b64urlDecode, b64urlEncode, isPlatformBase64url, PLATFORM_CHALLENGE_LIFETIME_MS, PLATFORM_CLOCK_TOLERANCE_MS, PLATFORM_MAX_LIFETIME_MS, platformCanonicalJson, platformInteger, utf8, } from "@dsh-mobile/protocol";
import { botMainThreadId } from "./types.js";
import { isPublicDnsHostname } from "./egress-proxy.js";
/**
 * M0 prototype of `/bot/v1` mutual Ed25519 handshake (ADR-1 + §6.1–§6.2).
 * Kept internal to `packages/bot-runtime` until M1 moves wire contracts into
 * `packages/mobile-protocol/src/bot.ts`.
 */
export const BOT_PROTOCOL_VERSION = "bot/v1";
export const BOT_PROTOCOL_PATH = "/bot/v1";
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
export function sha256Hex(data) {
    return createHash("sha256").update(data).digest("hex");
}
export function generateEd25519KeyPair() {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const spki = publicKey.export({ format: "der", type: "spki" });
    const rawPub = spki.subarray(spki.length - 32);
    const publicKeyB64Url = b64urlEncode(rawPub);
    const fingerprint = sha256Hex(rawPub);
    return { publicKeyB64Url, fingerprint, privateKey, publicKey };
}
export function ed25519PublicKeyFromRawB64Url(rawB64Url) {
    if (!isPlatformBase64url(rawB64Url, 32))
        return null;
    const raw = b64urlDecode(rawB64Url);
    const der = Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(raw)]);
    return createPublicKey({ key: der, format: "der", type: "spki" });
}
export function signEnvelope(unsigned, privateKey) {
    const bytes = utf8(platformCanonicalJson(unsigned));
    const sig = cryptoSign(null, bytes, privateKey);
    return {
        ...unsigned,
        signature: b64urlEncode(sig),
    };
}
export function verifyEnvelopeSignature(envelope, rawPublicKeyB64Url) {
    if (!isPlatformBase64url(envelope.signature, 64))
        return false;
    const pubKey = ed25519PublicKeyFromRawB64Url(rawPublicKeyB64Url);
    if (!pubKey)
        return false;
    const { signature, ...unsigned } = envelope;
    try {
        const bytes = utf8(platformCanonicalJson(unsigned));
        return cryptoVerify(null, bytes, pubKey, Buffer.from(b64urlDecode(signature)));
    }
    catch {
        return false;
    }
}
export function deriveBotBindingId(input) {
    const tuple = JSON.stringify([
        "dsh-mobile/bot-binding/v1",
        input.platformId,
        input.platformOrigin,
        input.nodeId,
        input.botId,
        input.accountId,
        input.registrationId,
        input.deviceId,
        input.deviceKeyFingerprint,
    ]);
    return `bb_${sha256Hex(tuple).slice(0, 32)}`;
}
export function isValidBotSocketUrl(socketUrl, transport) {
    let parsed;
    try {
        parsed = new URL(socketUrl);
    }
    catch {
        return false;
    }
    if (parsed.protocol !== "wss:")
        return false;
    if (parsed.username !== "" || parsed.password !== "")
        return false;
    if (parsed.search !== "" || parsed.hash !== "")
        return false;
    if (parsed.pathname !== BOT_PROTOCOL_PATH)
        return false;
    if (`${parsed.origin}${BOT_PROTOCOL_PATH}` !== socketUrl)
        return false;
    if (transport === "public-wss") {
        return isPublicDnsHostname(parsed.hostname);
    }
    return parsed.hostname.endsWith(".ts.net");
}
export function botEpochsEqual(a, b) {
    return (a.account === b.account &&
        a.node === b.node &&
        a.registration === b.registration &&
        a.botGrant === b.botGrant);
}
function checkTrustedWindow(issuedAt, expiresAt, time, maxLifetimeMs) {
    if (!time.trusted || !platformInteger(time.now) || !platformInteger(time.lastTrustedNow) || time.now < time.lastTrustedNow) {
        return "auth/time-untrusted";
    }
    if (!platformInteger(issuedAt) || !platformInteger(expiresAt) || expiresAt <= issuedAt || expiresAt - issuedAt > maxLifetimeMs) {
        return "auth/invalid";
    }
    if (issuedAt > time.now + PLATFORM_CLOCK_TOLERANCE_MS || time.now >= expiresAt) {
        return "auth/expired";
    }
    return "ok";
}
function sameAudience(a, b) {
    return ((a.kind === "bot-node" && b.kind === "bot-node" && a.nodeId === b.nodeId) ||
        (a.kind === "device" && b.kind === "device" && a.deviceId === b.deviceId));
}
export function verifyGatewaySigned(envelope, context) {
    if (envelope.schemaVersion !== 1 || envelope.purpose !== context.purpose) {
        return { ok: false, code: "auth/invalid" };
    }
    if (envelope.issuer !== context.issuer || context.keyset.issuer !== context.issuer) {
        return { ok: false, code: "auth/invalid" };
    }
    if (!sameAudience(envelope.audience, context.audience)) {
        return { ok: false, code: "auth/invalid" };
    }
    const keysetWindow = checkTrustedWindow(context.keyset.issuedAt, context.keyset.expiresAt, context.time, 7 * 86_400_000);
    if (keysetWindow === "auth/time-untrusted")
        return { ok: false, code: "authority/unavailable" };
    if (keysetWindow !== "ok")
        return { ok: false, code: keysetWindow };
    const key = context.keyset.keys.find(k => k.kid === envelope.kid);
    if (!key || key.algorithm !== "Ed25519" || !key.purposes.includes(context.purpose)) {
        return { ok: false, code: "auth/invalid" };
    }
    if (context.time.now < key.notBefore || context.time.now >= key.expiresAt) {
        return { ok: false, code: "auth/expired" };
    }
    const payload = envelope.payload;
    if (key.notBefore > payload.issuedAt || key.expiresAt < payload.expiresAt || context.keyset.expiresAt < payload.expiresAt) {
        return { ok: false, code: "auth/expired" };
    }
    const payloadWindow = checkTrustedWindow(payload.issuedAt, payload.expiresAt, context.time, PLATFORM_MAX_LIFETIME_MS);
    if (payloadWindow === "auth/time-untrusted")
        return { ok: false, code: "authority/unavailable" };
    if (payloadWindow !== "ok")
        return { ok: false, code: payloadWindow };
    if (!verifyEnvelopeSignature(envelope, key.publicKey)) {
        return { ok: false, code: "auth/invalid" };
    }
    return { ok: true, payload };
}
function rejectNode(code) {
    return { ok: false, code, frame: { t: "bot/rejected", code } };
}
/**
 * Node side of the `/bot/v1` 4-step mutual Ed25519 handshake.
 */
export class BotNodeHandshakeSession {
    #deps;
    #stage = "offer";
    #expectedAppChallenge = null;
    #verifiedLease = null;
    #offerBinding = null;
    #negotiatedCaps = [];
    constructor(deps) {
        this.#deps = deps;
    }
    loadVerifiedFreshPolicy(time) {
        const signedPolicy = this.#deps.getSignedPolicy();
        if (!signedPolicy)
            return { ok: false, code: "authority/unavailable" };
        const checked = verifyGatewaySigned(signedPolicy, {
            purpose: "bot-policy",
            issuer: this.#deps.platformId,
            audience: { kind: "bot-node", nodeId: this.#deps.nodeId },
            keyset: this.#deps.keyset,
            time,
        });
        if (!checked.ok) {
            // Fail-closed: expired or invalid policy snapshot halts admission as authority/unavailable.
            return { ok: false, code: "authority/unavailable" };
        }
        if (checked.payload.nodeId !== this.#deps.nodeId) {
            return { ok: false, code: "authority/unavailable" };
        }
        return { ok: true, policy: checked.payload };
    }
    evaluatePolicyAdmission(policy, lease, time) {
        if (time.now >= lease.expiresAt || time.now >= lease.loginAbsoluteExpiresAt) {
            return { ok: false, code: "auth/expired" };
        }
        if (policy.nodeStatus !== "enabled" || policy.nodeApproval !== "approved") {
            return { ok: false, code: "permission/denied" };
        }
        if (policy.nodeEpoch !== lease.authEpoch.node) {
            return { ok: false, code: "permission/denied" };
        }
        if (policy.revokedLoginSessions.some(r => r.nodeId === policy.nodeId && r.loginSessionId === lease.loginSessionId)) {
            return { ok: false, code: "permission/denied" };
        }
        const botDef = policy.bots.find(b => b.botId === lease.botId);
        if (!botDef || botDef.status !== "enabled") {
            return { ok: false, code: "permission/denied" };
        }
        const grant = policy.grants.find(g => g.botId === lease.botId && g.accountId === lease.accountId);
        if (!grant || grant.status !== "enabled" || grant.grantEpoch !== lease.authEpoch.botGrant) {
            return { ok: false, code: "permission/denied" };
        }
        const subjectEpoch = policy.subjectEpochs.find(s => s.nodeId === lease.nodeId &&
            s.botId === lease.botId &&
            s.accountId === lease.accountId &&
            s.registrationId === lease.registrationId &&
            s.deviceId === lease.deviceId);
        if (!subjectEpoch ||
            subjectEpoch.accountStatus !== "active" ||
            subjectEpoch.registrationStatus !== "enabled" ||
            subjectEpoch.registrationApproval !== "approved" ||
            subjectEpoch.deviceKeyFingerprint !== lease.deviceKeyFingerprint ||
            !botEpochsEqual(subjectEpoch.authEpoch, lease.authEpoch)) {
            return { ok: false, code: "permission/denied" };
        }
        const rawPubKey = isPlatformBase64url(subjectEpoch.devicePublicKey, 32)
            ? b64urlDecode(subjectEpoch.devicePublicKey)
            : null;
        if (!rawPubKey || sha256Hex(rawPubKey) !== subjectEpoch.deviceKeyFingerprint) {
            return { ok: false, code: "auth/invalid" };
        }
        return { ok: true, subjectEpoch, botDef };
    }
    handleOffer(offer) {
        if (this.#stage !== "offer") {
            this.#stage = "failed";
            return rejectNode("auth/invalid");
        }
        if (offer.schemaVersion !== 1 || !isPlatformBase64url(offer.connectionNonce, 32)) {
            this.#stage = "failed";
            return rejectNode("protocol/incompatible");
        }
        if (!isValidBotSocketUrl(offer.binding.socketUrl, offer.binding.transport)) {
            this.#stage = "failed";
            return rejectNode("auth/invalid");
        }
        if (offer.binding.transport === "public-wss" && offer.binding.tlsSpkiSha256B64 !== null) {
            this.#stage = "failed";
            return rejectNode("auth/invalid");
        }
        const time = this.#deps.time();
        // 1. Offline verification of Gateway-signed BotLease
        const leaseChecked = verifyGatewaySigned(offer.lease, {
            purpose: "bot-lease",
            issuer: this.#deps.platformId,
            audience: { kind: "bot-node", nodeId: this.#deps.nodeId },
            keyset: this.#deps.keyset,
            time,
        });
        if (!leaseChecked.ok) {
            this.#stage = "failed";
            return rejectNode(leaseChecked.code);
        }
        const lease = leaseChecked.payload;
        // 2. Verify binding consistency with lease and node identity
        const expectedBindingId = deriveBotBindingId({
            platformId: this.#deps.platformId,
            platformOrigin: this.#deps.platformOrigin,
            nodeId: lease.nodeId,
            botId: lease.botId,
            accountId: lease.accountId,
            registrationId: lease.registrationId,
            deviceId: lease.deviceId,
            deviceKeyFingerprint: lease.deviceKeyFingerprint,
        });
        if (offer.binding.platformId !== this.#deps.platformId ||
            offer.binding.platformOrigin !== this.#deps.platformOrigin ||
            offer.binding.nodeId !== this.#deps.nodeId ||
            offer.binding.botId !== lease.botId ||
            offer.binding.accountId !== lease.accountId ||
            offer.binding.registrationId !== lease.registrationId ||
            offer.binding.deviceId !== lease.deviceId ||
            offer.binding.deviceKeyFingerprint !== lease.deviceKeyFingerprint ||
            offer.binding.leaseId !== lease.leaseId ||
            offer.binding.bindingId !== expectedBindingId) {
            this.#stage = "failed";
            return rejectNode("auth/invalid");
        }
        // 3. Load and verify fresh local signed policy snapshot (fail-closed when expired)
        const policyRes = this.loadVerifiedFreshPolicy(time);
        if (!policyRes.ok) {
            this.#stage = "failed";
            return rejectNode(policyRes.code);
        }
        const admission = this.evaluatePolicyAdmission(policyRes.policy, lease, time);
        if (!admission.ok) {
            this.#stage = "failed";
            return rejectNode(admission.code);
        }
        // 4. Construct bound challenges (differing only in audience) & sign node-proof
        const offerDigest = sha256Hex(platformCanonicalJson(offer));
        const challengeId = `ch_${b64urlEncode(randomBytes(16))}`;
        const nonce = b64urlEncode(randomBytes(32));
        const baseChallenge = {
            schemaVersion: 1,
            challengeId,
            nonce,
            purpose: "bot-handshake",
            issuer: this.#deps.nodeId,
            subject: {
                nodeId: lease.nodeId,
                botId: lease.botId,
                accountId: lease.accountId,
                registrationId: lease.registrationId,
                deviceId: lease.deviceId,
            },
            origin: this.#deps.platformOrigin,
            path: BOT_PROTOCOL_PATH,
            offerDigest,
            connectionNonce: offer.connectionNonce,
            loginSessionId: lease.loginSessionId,
            leaseId: lease.leaseId,
            bindingId: offer.binding.bindingId,
            issuedAt: time.now,
            expiresAt: time.now + PLATFORM_CHALLENGE_LIFETIME_MS,
        };
        const nodeChallenge = {
            ...baseChallenge,
            audience: { kind: "device", deviceId: lease.deviceId },
        };
        const appChallenge = {
            ...baseChallenge,
            audience: { kind: "bot-node", nodeId: this.#deps.nodeId },
        };
        const nodeProof = signEnvelope({
            schemaVersion: 1,
            purpose: "node-proof",
            issuer: this.#deps.nodeId,
            audience: { kind: "device", deviceId: lease.deviceId },
            kid: this.#deps.nodeKeyPair.fingerprint,
            payload: {
                schemaVersion: 1,
                challenge: nodeChallenge,
                keyFingerprint: this.#deps.nodeKeyPair.fingerprint,
            },
        }, this.#deps.nodeKeyPair.privateKey);
        this.#expectedAppChallenge = appChallenge;
        this.#verifiedLease = lease;
        this.#offerBinding = offer.binding;
        this.#negotiatedCaps = [...offer.caps];
        this.#stage = "hello";
        return {
            ok: true,
            state: "awaiting-hello",
            frame: { t: "bot/challenge", proof: nodeProof },
        };
    }
    handleHello(hello) {
        if (this.#stage !== "hello" || !this.#expectedAppChallenge || !this.#verifiedLease || !this.#offerBinding) {
            // Distinguish explicit replay of an already-consumed challenge from out-of-order state.
            if (this.#deps.consumedChallengeIds.has(hello.proof.payload.challenge.challengeId)) {
                return rejectNode("auth/replay");
            }
            this.#stage = "failed";
            return rejectNode("auth/invalid");
        }
        const challenge = this.#expectedAppChallenge;
        if (this.#deps.consumedChallengeIds.has(challenge.challengeId)) {
            this.#stage = "failed";
            return rejectNode("auth/replay");
        }
        const time = this.#deps.time();
        const policyRes = this.loadVerifiedFreshPolicy(time);
        if (!policyRes.ok) {
            this.#stage = "failed";
            return rejectNode(policyRes.code);
        }
        const admission = this.evaluatePolicyAdmission(policyRes.policy, this.#verifiedLease, time);
        if (!admission.ok) {
            this.#stage = "failed";
            return rejectNode(admission.code);
        }
        // Verify challenge window before accepting proof
        const challengeWindow = checkTrustedWindow(challenge.issuedAt, challenge.expiresAt, time, PLATFORM_CHALLENGE_LIFETIME_MS);
        if (challengeWindow === "auth/time-untrusted") {
            this.#stage = "failed";
            return rejectNode("authority/unavailable");
        }
        if (challengeWindow !== "ok") {
            this.#stage = "failed";
            return rejectNode(challengeWindow);
        }
        const proof = hello.proof;
        if (proof.schemaVersion !== 1 ||
            proof.purpose !== "app-proof" ||
            proof.issuer !== this.#verifiedLease.deviceId ||
            !sameAudience(proof.audience, { kind: "bot-node", nodeId: this.#deps.nodeId }) ||
            proof.kid !== admission.subjectEpoch.deviceKeyFingerprint ||
            proof.payload.keyFingerprint !== admission.subjectEpoch.deviceKeyFingerprint) {
            this.#stage = "failed";
            return rejectNode("auth/invalid");
        }
        // Check challenge replay on caller-provided challengeId too
        if (this.#deps.consumedChallengeIds.has(proof.payload.challenge.challengeId)) {
            this.#stage = "failed";
            return rejectNode("auth/replay");
        }
        if (platformCanonicalJson(proof.payload.challenge) !== platformCanonicalJson(challenge)) {
            this.#stage = "failed";
            return rejectNode("auth/invalid");
        }
        if (!verifyEnvelopeSignature(proof, admission.subjectEpoch.devicePublicKey)) {
            this.#stage = "failed";
            return rejectNode("auth/invalid");
        }
        // Consume challenge single-use
        this.#deps.consumedChallengeIds.add(challenge.challengeId);
        this.#stage = "done";
        const context = {
            schemaVersion: 1,
            nodeId: this.#deps.nodeId,
            botId: this.#verifiedLease.botId,
            accountId: this.#verifiedLease.accountId,
            registrationId: this.#verifiedLease.registrationId,
            deviceId: this.#verifiedLease.deviceId,
            leaseId: this.#verifiedLease.leaseId,
            bindingId: this.#offerBinding.bindingId,
            threadId: botMainThreadId(this.#verifiedLease.botId, this.#verifiedLease.accountId),
            negotiatedCaps: this.#negotiatedCaps,
            authEpoch: this.#verifiedLease.authEpoch,
            policyRevision: policyRes.policy.policyRevision,
            leaseExpiresAt: this.#verifiedLease.expiresAt,
            policyExpiresAt: policyRes.policy.expiresAt,
            modelCatalog: admission.botDef.allowedModels,
        };
        return {
            ok: true,
            state: "accepted",
            context,
            frame: { t: "bot/accepted", context },
        };
    }
}
/**
 * App side of the `/bot/v1` handshake:
 * 1. Builds `bot/offer` with fresh 32-byte `connectionNonce`.
 * 2. Verifies `bot/challenge` (`node-proof`) STRICTLY against `binding.nodePublicKey`
 *    and `binding.nodeKeyFingerprint` (preventing rogue-node / MITM impersonation),
 *    then signs and returns `bot/hello` (`app-proof`).
 */
export class BotAppHandshakeClient {
    #binding;
    #lease;
    #deviceKeyPair;
    #time;
    #offer = null;
    #offerDigest = null;
    constructor(deps) {
        this.#binding = deps.binding;
        this.#lease = deps.lease;
        this.#deviceKeyPair = deps.deviceKeyPair;
        this.#time = deps.time;
    }
    createOffer(caps = ["bot/v1/core"]) {
        const connectionNonce = b64urlEncode(randomBytes(32));
        const offer = {
            t: "bot/offer",
            schemaVersion: 1,
            caps: [...caps],
            binding: this.#binding,
            connectionNonce,
            lease: this.#lease,
        };
        this.#offer = offer;
        this.#offerDigest = sha256Hex(platformCanonicalJson(offer));
        return offer;
    }
    respondToChallenge(challengeFrame) {
        if (!this.#offer || !this.#offerDigest) {
            return { ok: false, code: "auth/invalid" };
        }
        const proof = challengeFrame.proof;
        const rawExpectedNodeKey = isPlatformBase64url(this.#binding.nodePublicKey, 32)
            ? b64urlDecode(this.#binding.nodePublicKey)
            : null;
        if (!rawExpectedNodeKey || sha256Hex(rawExpectedNodeKey) !== this.#binding.nodeKeyFingerprint) {
            return { ok: false, code: "auth/node-key-mismatch" };
        }
        if (proof.schemaVersion !== 1 ||
            proof.purpose !== "node-proof" ||
            proof.issuer !== this.#binding.nodeId ||
            !sameAudience(proof.audience, { kind: "device", deviceId: this.#binding.deviceId })) {
            return { ok: false, code: "auth/invalid" };
        }
        if (proof.kid !== this.#binding.nodeKeyFingerprint ||
            proof.payload.keyFingerprint !== this.#binding.nodeKeyFingerprint) {
            return { ok: false, code: "auth/node-key-mismatch" };
        }
        // Cryptographically verify node-proof using Gateway-attested binding.nodePublicKey
        if (!verifyEnvelopeSignature(proof, this.#binding.nodePublicKey)) {
            return { ok: false, code: "auth/node-key-mismatch" };
        }
        const ch = proof.payload.challenge;
        const time = this.#time();
        const chWindow = checkTrustedWindow(ch.issuedAt, ch.expiresAt, time, PLATFORM_CHALLENGE_LIFETIME_MS);
        if (chWindow === "auth/time-untrusted")
            return { ok: false, code: "authority/unavailable" };
        if (chWindow !== "ok")
            return { ok: false, code: chWindow };
        if (ch.purpose !== "bot-handshake" ||
            ch.issuer !== this.#binding.nodeId ||
            !sameAudience(ch.audience, { kind: "device", deviceId: this.#binding.deviceId }) ||
            ch.origin !== this.#binding.platformOrigin ||
            ch.path !== BOT_PROTOCOL_PATH ||
            ch.offerDigest !== this.#offerDigest ||
            ch.connectionNonce !== this.#offer.connectionNonce ||
            ch.leaseId !== this.#binding.leaseId ||
            ch.bindingId !== this.#binding.bindingId ||
            ch.subject.nodeId !== this.#binding.nodeId ||
            ch.subject.botId !== this.#binding.botId ||
            ch.subject.accountId !== this.#binding.accountId ||
            ch.subject.registrationId !== this.#binding.registrationId ||
            ch.subject.deviceId !== this.#binding.deviceId) {
            return { ok: false, code: "auth/invalid" };
        }
        // Mirror challenge with audience switched to bot-node and sign with device key
        const appChallenge = {
            ...ch,
            audience: { kind: "bot-node", nodeId: this.#binding.nodeId },
        };
        const appProof = signEnvelope({
            schemaVersion: 1,
            purpose: "app-proof",
            issuer: this.#binding.deviceId,
            audience: { kind: "bot-node", nodeId: this.#binding.nodeId },
            kid: this.#deviceKeyPair.fingerprint,
            payload: {
                schemaVersion: 1,
                challenge: appChallenge,
                keyFingerprint: this.#deviceKeyPair.fingerprint,
            },
        }, this.#deviceKeyPair.privateKey);
        return {
            ok: true,
            hello: { t: "bot/hello", proof: appProof },
        };
    }
}
export { createPrivateKey };
