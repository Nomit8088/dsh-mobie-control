/**
 * Synchronous Ed25519 verifier for the shared platform protocol.
 *
 * The protocol's `PlatformVerify` contract (used by `verifyPlatformSigned`,
 * `verifyPlatformTimeResponse`, `verifyPlatformProof`, `rotatePlatformKeyset`, …) is deliberately
 * SYNC: `(publicKeyRaw32, message, signatureRaw64) => boolean`. The App crypto surface
 * (`DeviceCrypto.verifyText`) is async (WebCrypto), so it cannot be plugged into that contract
 * directly. We therefore wire a pure-JS synchronous Ed25519 path from `@noble/ed25519`, giving it an
 * explicit SHA-512 provider from `@noble/hashes` — both are already App dependencies and run inside
 * Hermes/React Native without native crypto.
 *
 * `@noble/ed25519` only exposes its synchronous API once `hashes.sha512` is installed, so this is
 * done exactly once at module load. Signatures are standard Ed25519 (raw 32-byte key, 64-byte
 * signature) and interoperate with the gateway's `node:crypto` signer and the App's WebCrypto
 * signer.
 */
import * as ed from "@noble/ed25519";
import { sha256 as nobleSha256, sha512 } from "@noble/hashes/sha2.js";
import type { PlatformVerify } from "@dsh-mobile/protocol";

// Install the synchronous SHA-512 provider exactly once. `hashes.sha512` is the documented switch
// that turns `ed.verify`/`ed.sign` into the sync path; without it they throw.
ed.hashes.sha512 = sha512;

const RAW_PUBLIC_KEY_BYTES = 32;
const SIGNATURE_BYTES = 64;

/**
 * Reusable `PlatformVerify`: verifies a raw Ed25519 signature synchronously. Rejects any malformed
 * input (wrong slice lengths, non-bytes) and never throws — a verification error is a failed
 * verification, never a crash.
 */
export const platformEd25519Verify: PlatformVerify = (publicKey, message, signature) => {
  if (!(publicKey instanceof Uint8Array) || publicKey.length !== RAW_PUBLIC_KEY_BYTES) return false;
  if (!(signature instanceof Uint8Array) || signature.length !== SIGNATURE_BYTES) return false;
  if (!(message instanceof Uint8Array)) return false;
  try {
    return ed.verify(signature, message, publicKey);
  } catch {
    return false;
  }
};

/**
 * Hermes-safe SHA-256.
 *
 * The shared protocol's `sha256` helper (packages/mobile-protocol/src/util.ts) uses
 * `globalThis.crypto.subtle`, which does not exist on Hermes/React Native. Passing this pure-JS
 * implementation to `createPlatformAccountClient` keeps the App's fingerprints, body digests and
 * ACK digests byte-identical to the Node/gateway side while running on device.
 */
export const platformSha256 = async (bytes: Uint8Array): Promise<Uint8Array> => nobleSha256(bytes);
