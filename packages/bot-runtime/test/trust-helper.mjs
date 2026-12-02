// Test-only unified trust state: one bot-domain leaf (the fixture gateway key) under a generated root.
import { createPublicKey, verify } from "node:crypto";
import { bootstrapTrust, trustKeyFingerprint } from "@dsh-mobile/protocol";
import { trustBundleFor, trustLeaf } from "../../dsh-mobile-bridge/test/trust-fixture.mjs";

const SPKI = Buffer.from("302a300506032b6570032100", "hex");
const verifyRaw = (raw, bytes, signature) =>
  verify(null, bytes, createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(raw)]), format: "der", type: "spki" }), signature);

export const botKid = publicKeyB64 => trustKeyFingerprint(publicKeyB64);

export function botTrustState(platformId, publicKeyB64, now) {
  const bundle = trustBundleFor(platformId, trustLeaf(publicKeyB64, { domain: "bot", notBefore: now - 60_000 }), { now });
  const result = bootstrapTrust(bundle, { issuer: platformId, verify: verifyRaw });
  if (!result.ok) throw new Error(`fixture trust bootstrap failed: ${result.error}`);
  return result.value;
}
