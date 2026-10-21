/**
 * Byte, base64url, hashing and identifier helpers shared by the bridge and the
 * probe. Uses only web-standard globals (TextEncoder, atob/btoa, crypto.subtle)
 * so the same code can run in Node and, later, in React Native after a crypto
 * adapter for Ed25519.
 */
export declare function utf8(text: string): Uint8Array;
export declare function fromUtf8(bytes: Uint8Array): string;
export declare function concatBytes(...parts: Uint8Array[]): Uint8Array;
export declare function b64urlEncode(bytes: Uint8Array): string;
export declare function b64urlDecode(text: string): Uint8Array;
/**
 * Standard base64 (RFC 4648, with padding) that works on Node and Hermes
 * without relying on `btoa`/`atob` being present in the JS runtime. Attachment
 * chunks use this form because DSH prompt image parts expect canonical base64.
 */
export declare function base64Encode(bytes: Uint8Array): string;
/** Strict standard-base64 decode: rejects non-canonical text and bad padding. */
export declare function base64Decode(text: string): Uint8Array;
export declare function randomBytes(length: number): Uint8Array;
/** Copy into an ArrayBuffer-backed view (satisfies DOM BufferSource typings). */
export declare function toBufferSource(bytes: Uint8Array): Uint8Array<ArrayBuffer>;
export declare function sha256(bytes: Uint8Array): Promise<Uint8Array>;
export declare function sha256Text(text: string): Promise<Uint8Array>;
/** Constant-time byte comparison; false for length mismatch. */
export declare function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean;
export declare function toHex(bytes: Uint8Array): string;
export declare function nowMs(): number;
/** d_<sha256(pubKey) first 16 bytes hex> */
export declare function deriveDeviceId(devicePubKey: Uint8Array): Promise<string>;
/** h_<sha256(pubKey) first 16 bytes hex> */
export declare function deriveHostId(hostPubKey: Uint8Array): Promise<string>;
export declare function newBindingId(): string;
export declare function newHostBootId(): string;
export declare function newRequestId(prefix?: string): string;
/** Crockford base32 encoding of exactly 5 bytes (40 bits) as 8 chars. */
export declare function encodePairCode(bytes: Uint8Array): string;
/** Generate a fresh 8-char pair code grouped as XXXX-XXXX. */
export declare function generatePairCode(): string;
/** Canonical form used for storage/compare: uppercase, separators stripped. */
export declare function normalizePairCode(input: string): string | null;
export declare function parsePositiveInteger(value: unknown, field: string): number;
export declare function parseString(value: unknown, field: string): string;
