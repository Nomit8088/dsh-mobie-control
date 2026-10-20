/**
 * Byte, base64url, hashing and identifier helpers shared by the bridge and the
 * probe. Uses only web-standard globals (TextEncoder, atob/btoa, crypto.subtle)
 * so the same code can run in Node and, later, in React Native after a crypto
 * adapter for Ed25519.
 */
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
export function utf8(text) {
    return textEncoder.encode(text);
}
export function fromUtf8(bytes) {
    return textDecoder.decode(bytes);
}
export function concatBytes(...parts) {
    let total = 0;
    for (const part of parts)
        total += part.length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
        out.set(part, offset);
        offset += part.length;
    }
    return out;
}
export function b64urlEncode(bytes) {
    let binary = "";
    for (let index = 0; index < bytes.length; index += 1) {
        binary += String.fromCharCode(bytes[index]);
    }
    return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
export function b64urlDecode(text) {
    if (!/^[A-Za-z0-9_-]*$/.test(text))
        throw new TypeError("invalid base64url text");
    const normalized = text.replaceAll("-", "+").replaceAll("_", "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1)
        out[index] = binary.charCodeAt(index);
    return out;
}
export function randomBytes(length) {
    const out = new Uint8Array(length);
    globalThis.crypto.getRandomValues(out);
    return out;
}
/** Copy into an ArrayBuffer-backed view (satisfies DOM BufferSource typings). */
export function toBufferSource(bytes) {
    return new Uint8Array(bytes);
}
export async function sha256(bytes) {
    return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", toBufferSource(bytes)));
}
export async function sha256Text(text) {
    return sha256(utf8(text));
}
/** Constant-time byte comparison; false for length mismatch. */
export function constantTimeEqual(left, right) {
    if (left.length !== right.length)
        return false;
    let diff = 0;
    for (let index = 0; index < left.length; index += 1)
        diff |= left[index] ^ right[index];
    return diff === 0;
}
export function toHex(bytes) {
    let out = "";
    for (const byte of bytes)
        out += byte.toString(16).padStart(2, "0");
    return out;
}
export function nowMs() {
    return Date.now();
}
/** d_<sha256(pubKey) first 16 bytes hex> */
export async function deriveDeviceId(devicePubKey) {
    return "d_" + toHex(await sha256(devicePubKey)).slice(0, 32);
}
/** h_<sha256(pubKey) first 16 bytes hex> */
export async function deriveHostId(hostPubKey) {
    return "h_" + toHex(await sha256(hostPubKey)).slice(0, 32);
}
export function newBindingId() {
    return "b_" + toHex(randomBytes(16));
}
export function newHostBootId() {
    return "hb_" + toHex(randomBytes(8));
}
export function newRequestId(prefix = "c_") {
    return prefix + b64urlEncode(randomBytes(12));
}
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** Crockford base32 encoding of exactly 5 bytes (40 bits) as 8 chars. */
export function encodePairCode(bytes) {
    if (bytes.length !== 5)
        throw new TypeError("pair code needs exactly 5 bytes");
    let value = 0n;
    for (const byte of bytes)
        value = (value << 8n) | BigInt(byte);
    let out = "";
    for (let index = 0; index < 8; index += 1) {
        out = CROCKFORD[Number(value & 31n)] + out;
        value >>= 5n;
    }
    return out;
}
/** Generate a fresh 8-char pair code grouped as XXXX-XXXX. */
export function generatePairCode() {
    const code = encodePairCode(randomBytes(5));
    return code.slice(0, 4) + "-" + code.slice(4);
}
/** Canonical form used for storage/compare: uppercase, separators stripped. */
export function normalizePairCode(input) {
    const compact = input.toUpperCase().replaceAll("-", "").replaceAll(" ", "");
    if (compact.length !== 8)
        return null;
    for (const char of compact)
        if (!CROCKFORD.includes(char))
            return null;
    return compact;
}
export function parsePositiveInteger(value, field) {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
        throw new TypeError(field + " must be a positive safe integer");
    }
    return value;
}
export function parseString(value, field) {
    if (typeof value !== "string" || value.length === 0)
        throw new TypeError(field + " must be a non-empty string");
    return value;
}
