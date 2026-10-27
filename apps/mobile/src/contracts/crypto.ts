/**
 * Device identity + signing contract.
 *
 * The Android implementation must keep the Ed25519 private key in secure
 * storage and never expose it to JS; JS only sends signing-context text and
 * receives a base64url signature (docs/archive/design/security-v1-draft.md §5.1, §11). The Node
 * implementation (tests/e2e) uses WebCrypto and an in-memory/文件 key for the
 * fake phone only.
 */

export interface DeviceIdentity {
  /** "d_" + sha256(devicePubKey) first 32 hex chars, derived from the public key. */
  deviceId: string;
  /** Raw 32-byte Ed25519 public key, base64url (no padding). */
  publicKeyB64url: string;
}

export interface DeviceCrypto {
  /** Load the persisted identity, generating it on first use. Idempotent. */
  ensureIdentity(): Promise<DeviceIdentity>;
  /** Return the current identity without generating one, or null. */
  getIdentity(): Promise<DeviceIdentity | null>;
  /** Remove the identity (used only by explicit "forget device" / reinstall flows). */
  deleteIdentity(): Promise<void>;
  /** Sign the UTF-8 text with the device private key; returns base64url Ed25519 signature. */
  signText(context: string): Promise<string>;
  /** Verify an Ed25519 signature (base64url) over UTF-8 text with a base64url public key. */
  verifyText(publicKeyB64url: string, context: string, signatureB64url: string): Promise<boolean>;
  /** Cryptographically strong random bytes. */
  randomBytes(length: number): Promise<Uint8Array>;
}
