/**
 * Optional mobile/v1 frame seal. Pairing Ed25519 keys sign the transcript;
 * each connection uses fresh X25519 keys. Gateway still sees the envelope.
 */
import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { b64urlDecode, b64urlEncode, utf8, fromUtf8 } from "./util.js";
export const E2EE_COUNTER_MAX = 0xffff_ffff;
/** Raw device payload that still seals under the 256 KiB phone-to-bridge limit. */
export const E2EE_DEVICE_TOOL_RESULT_MAX_BYTES = 128 * 1024;
function sealEnvelopeBytes(counter) {
    return JSON.stringify({ t: "seal", n: counter, d: "s2c", c: "" }).length;
}
/** Wire bytes including the AEAD tag, unpadded base64url and seal envelope. */
export function e2eeSealedFrameBytes(plaintextBytes, counter = E2EE_COUNTER_MAX) {
    return sealEnvelopeBytes(counter) + Math.ceil((plaintextBytes + 16) * 4 / 3);
}
/** Plaintext ceiling that remains sendable even at the largest valid counter. */
export function e2eePlaintextBudget(maxFrameBytes) {
    return Math.max(0, Math.floor((maxFrameBytes - sealEnvelopeBytes(E2EE_COUNTER_MAX)) * 3 / 4) - 16);
}
function field(name, value) {
    return name + ":" + String(value.length) + ":" + value + "\n";
}
function contextFields(ctx) {
    return field("hostId", ctx.hostId) + field("deviceId", ctx.deviceId) + field("bindingId", ctx.bindingId)
        + field("authEpoch", String(ctx.authEpoch)) + field("generation", String(ctx.generation)) + field("hostBootId", ctx.hostBootId);
}
export function e2eeHelloTranscript(ctx, clientEk) {
    return "DSHMOBILE-E2EE-HELLO-V1\n" + contextFields(ctx) + field("ek", clientEk);
}
export function e2eeAcceptTranscript(ctx, clientEk, serverEk) {
    return "DSHMOBILE-E2EE-ACCEPT-V1\n" + contextFields(ctx) + field("clientEk", clientEk) + field("serverEk", serverEk);
}
export function createE2eeEphemeral(seed) {
    // A caller-supplied seed skips noble's crypto.getRandomValues. Hermes does not
    // provide that WebCrypto entry, and the phone supplies expo-crypto bytes instead.
    // Clamping happens inside getPublicKey, same as randomSecretKey(seed).
    const secretKey = seed === undefined ? x25519.utils.randomSecretKey() : seed.slice();
    if (secretKey.length !== 32)
        throw new Error("e2ee seed must be 32 bytes");
    return { secretKey, publicKey: b64urlEncode(x25519.getPublicKey(secretKey)) };
}
function keyBytes(text) {
    const bytes = b64urlDecode(text);
    if (bytes.length !== 32)
        throw new Error("e2ee public key must be 32 bytes");
    return bytes;
}
function record(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined;
}
function signature(value) {
    return typeof value === "string" && /^[A-Za-z0-9_-]{64,128}$/.test(value) ? value : undefined;
}
function publicKey(value) {
    if (typeof value !== "string")
        return undefined;
    try {
        return keyBytes(value).length === 32 ? value : undefined;
    }
    catch {
        return undefined;
    }
}
export function readE2eeHello(value) {
    const frame = record(value);
    const ek = frame?.t === "e2ee/hello" && frame.v === 1 ? publicKey(frame.ek) : undefined;
    const sig = signature(frame?.sig);
    return frame === undefined || ek === undefined || sig === undefined ? undefined : { t: "e2ee/hello", v: 1, ek, sig };
}
export function readE2eeAccept(value) {
    const frame = record(value);
    const ek = frame?.t === "e2ee/accept" && frame.v === 1 ? publicKey(frame.ek) : undefined;
    const sig = signature(frame?.sig);
    return frame === undefined || ek === undefined || sig === undefined ? undefined : { t: "e2ee/accept", v: 1, ek, sig };
}
function nonce(direction, counter) {
    const out = new Uint8Array(12);
    out[3] = direction === "c2s" ? 1 : 2;
    new DataView(out.buffer).setUint32(8, counter);
    return out;
}
function aad(direction, counter) {
    return utf8("DSHMOBILE-E2EE-SEAL-V1|" + direction + "|" + String(counter));
}
function encrypt(key, direction, counter, plain) {
    return chacha20poly1305(key, nonce(direction, counter), aad(direction, counter)).encrypt(plain);
}
function decrypt(key, direction, counter, cipher) {
    return chacha20poly1305(key, nonce(direction, counter), aad(direction, counter)).decrypt(cipher);
}
export class E2eeSession {
    sendCounter = 0;
    recvCounter = 0;
    role;
    c2s;
    s2c;
    constructor(role, c2s, s2c) {
        this.role = role;
        this.c2s = c2s;
        this.s2c = s2c;
    }
    /** Consumes secretKey. Both sides must use the same accept transcript. */
    static open(input) {
        const shared = x25519.getSharedSecret(input.secretKey, keyBytes(input.remotePublicKey));
        input.secretKey.fill(0);
        const okm = hkdf(sha256, shared, sha256(utf8(input.acceptTranscript)), utf8("DSHMOBILE-E2EE-KEYS-V1"), 64);
        shared.fill(0);
        return new E2eeSession(input.role, okm.slice(0, 32), okm.slice(32));
    }
    seal(plaintextJson) {
        const direction = this.role === "client" ? "c2s" : "s2c";
        if (this.sendCounter > E2EE_COUNTER_MAX)
            throw new Error("e2ee counter exhausted");
        const counter = this.sendCounter;
        const sealed = encrypt(direction === "c2s" ? this.c2s : this.s2c, direction, counter, utf8(plaintextJson));
        this.sendCounter += 1;
        return JSON.stringify({ t: "seal", n: counter, d: direction, c: b64urlEncode(sealed) });
    }
    open(envelope) {
        const direction = this.role === "client" ? "s2c" : "c2s";
        const frame = record(envelope);
        if (frame?.t !== "seal" || frame.d !== direction || frame.n !== this.recvCounter || typeof frame.c !== "string") {
            throw new Error("e2ee envelope rejected");
        }
        if (!Number.isSafeInteger(frame.n) || frame.n < 0 || frame.n > E2EE_COUNTER_MAX)
            throw new Error("e2ee counter rejected");
        let plain;
        try {
            plain = decrypt(direction === "c2s" ? this.c2s : this.s2c, direction, frame.n, b64urlDecode(frame.c));
        }
        catch {
            throw new Error("e2ee open failed");
        }
        this.recvCounter += 1;
        return fromUtf8(plain);
    }
}
