// Test-only root-signed trust bundles. Keys are generated in-process; never production identities.
import { createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { TRUST_DOMAIN_PURPOSES, trustKeyFingerprint, trustKeyWindows, trustSigningBytes } from "@dsh-mobile/protocol";

function rootKey() {
  const pair = generateKeyPairSync("ed25519");
  const publicKey = createPublicKey(pair.privateKey).export({ format: "der", type: "spki" }).subarray(-32).toString("base64url");
  return { privateKey: pair.privateKey, root: { kid: trustKeyFingerprint(publicKey), publicKey } };
}
export const testRoot = rootKey();

/** A leaf entry for an existing raw Ed25519 public key (base64url). */
export function trustLeaf(publicKeyB64, { domain = "dsh", notBefore = Date.now() - 60_000 } = {}) {
  return { kid: trustKeyFingerprint(publicKeyB64), algorithm: "Ed25519", publicKey: publicKeyB64, domain,
    purposes: [...TRUST_DOMAIN_PURPOSES[domain]], ...trustKeyWindows(notBefore) };
}

/** Root-signed GET /api/v1/trust/keys body whose leaf keys are `leaves` (raw public keys or leaf entries). */
export function trustBundleFor(platformId, leaves, { now = Date.now(), version = 1, root = testRoot, revokedKeys = [], expiresAt } = {}) {
  const keys = (Array.isArray(leaves) ? leaves : [leaves]).map(leaf => typeof leaf === "string" ? trustLeaf(leaf) : leaf);
  const payload = { schemaVersion: 2, issuer: platformId, version, issuedAt: now - 1000,
    expiresAt: expiresAt ?? now - 1000 + 72 * 3600 * 1000, root: root.root, keys, revokedKeys };
  const unsigned = { schemaVersion: 1, purpose: "trust-keyset", issuer: platformId, kid: root.root.kid, payload };
  return { keyset: { ...unsigned, signature: sign(null, trustSigningBytes(unsigned), root.privateKey).toString("base64url") }, rootChain: [] };
}

/** A different root, for forged-bundle negatives. */
export const otherRoot = rootKey();
