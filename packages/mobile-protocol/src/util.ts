/**
 * Byte, base64url, hashing and identifier helpers shared by the bridge and the
 * probe. Uses only web-standard globals (TextEncoder, atob/btoa, crypto.subtle)
 * so the same code can run in Node and, later, in React Native after a crypto
 * adapter for Ed25519.
 */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function utf8(text: string): Uint8Array {
  return textEncoder.encode(text);
}

export function fromUtf8(bytes: Uint8Array): string {
  return textDecoder.decode(bytes);
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function b64urlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index] as number);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function b64urlDecode(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new TypeError("invalid base64url text");
  const normalized = text.replaceAll("-", "+").replaceAll("_", "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index);
  return out;
}

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * Standard base64 (RFC 4648, with padding) that works on Node and Hermes
 * without relying on `btoa`/`atob` being present in the JS runtime. Attachment
 * chunks use this form because DSH prompt image parts expect canonical base64.
 */
export function base64Encode(bytes: Uint8Array): string {
  let out = "";
  let index = 0;
  for (; index + 2 < bytes.length; index += 3) {
    const value = ((bytes[index] as number) << 16) | ((bytes[index + 1] as number) << 8) | (bytes[index + 2] as number);
    out +=
      B64_ALPHABET[(value >> 18) & 63] +
      B64_ALPHABET[(value >> 12) & 63] +
      B64_ALPHABET[(value >> 6) & 63] +
      B64_ALPHABET[value & 63];
  }
  const remaining = bytes.length - index;
  if (remaining === 1) {
    const value = (bytes[index] as number) << 16;
    out += B64_ALPHABET[(value >> 18) & 63] + B64_ALPHABET[(value >> 12) & 63] + "==";
  } else if (remaining === 2) {
    const value = ((bytes[index] as number) << 16) | ((bytes[index + 1] as number) << 8);
    out +=
      B64_ALPHABET[(value >> 18) & 63] +
      B64_ALPHABET[(value >> 12) & 63] +
      B64_ALPHABET[(value >> 6) & 63] +
      "=";
  }
  return out;
}

const B64_REVERSE = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let index = 0; index < B64_ALPHABET.length; index += 1) table[B64_ALPHABET.charCodeAt(index)] = index;
  return table;
})();

/** Strict standard-base64 decode: rejects non-canonical text and bad padding. */
export function base64Decode(text: string): Uint8Array {
  if (text.length % 4 !== 0) throw new TypeError("invalid base64 length");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text)) throw new TypeError("invalid base64 characters");
  const padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  const output = new Uint8Array((text.length / 4) * 3 - padding);
  let outIndex = 0;
  for (let index = 0; index < text.length; index += 4) {
    const a = B64_REVERSE[text.charCodeAt(index)] as number;
    const b = B64_REVERSE[text.charCodeAt(index + 1)] as number;
    const c = text[index + 2] === "=" ? 0 : (B64_REVERSE[text.charCodeAt(index + 2)] as number);
    const d = text[index + 3] === "=" ? 0 : (B64_REVERSE[text.charCodeAt(index + 3)] as number);
    if (a < 0 || b < 0 || c < 0 || d < 0) throw new TypeError("invalid base64 characters");
    const value = (a << 18) | (b << 12) | (c << 6) | d;
    if (outIndex < output.length) output[outIndex++] = (value >> 16) & 0xff;
    if (outIndex < output.length) output[outIndex++] = (value >> 8) & 0xff;
    if (outIndex < output.length) output[outIndex++] = value & 0xff;
  }
  return output;
}

export function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  globalThis.crypto.getRandomValues(out);
  return out;
}

/** Copy into an ArrayBuffer-backed view (satisfies DOM BufferSource typings). */
export function toBufferSource(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return new Uint8Array(bytes);
}

export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", toBufferSource(bytes)));
}

export async function sha256Text(text: string): Promise<Uint8Array> {
  return sha256(utf8(text));
}

/** Constant-time byte comparison; false for length mismatch. */
export function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) diff |= (left[index] as number) ^ (right[index] as number);
  return diff === 0;
}

export function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

export function nowMs(): number {
  return Date.now();
}

/** d_<sha256(pubKey) first 16 bytes hex> */
export async function deriveDeviceId(devicePubKey: Uint8Array): Promise<string> {
  return "d_" + toHex(await sha256(devicePubKey)).slice(0, 32);
}

/** h_<sha256(pubKey) first 16 bytes hex> */
export async function deriveHostId(hostPubKey: Uint8Array): Promise<string> {
  return "h_" + toHex(await sha256(hostPubKey)).slice(0, 32);
}

export function newBindingId(): string {
  return "b_" + toHex(randomBytes(16));
}

export function newHostBootId(): string {
  return "hb_" + toHex(randomBytes(8));
}

export function newRequestId(prefix = "c_"): string {
  return prefix + b64urlEncode(randomBytes(12));
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** Crockford base32 encoding of exactly 5 bytes (40 bits) as 8 chars. */
export function encodePairCode(bytes: Uint8Array): string {
  if (bytes.length !== 5) throw new TypeError("pair code needs exactly 5 bytes");
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  let out = "";
  for (let index = 0; index < 8; index += 1) {
    out = CROCKFORD[Number(value & 31n)] + out;
    value >>= 5n;
  }
  return out;
}

/** Generate a fresh 8-char pair code grouped as XXXX-XXXX. */
export function generatePairCode(): string {
  const code = encodePairCode(randomBytes(5));
  return code.slice(0, 4) + "-" + code.slice(4);
}

/** Canonical form used for storage/compare: uppercase, separators stripped. */
export function normalizePairCode(input: string): string | null {
  const compact = input.toUpperCase().replaceAll("-", "").replaceAll(" ", "");
  if (compact.length !== 8) return null;
  for (const char of compact) if (!CROCKFORD.includes(char)) return null;
  return compact;
}

export function parsePositiveInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError(field + " must be a positive safe integer");
  }
  return value;
}

export function parseString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) throw new TypeError(field + " must be a non-empty string");
  return value;
}
