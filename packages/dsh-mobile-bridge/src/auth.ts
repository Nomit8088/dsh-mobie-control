/**
 * Connection challenge and device authentication (docs/shared/protocol.md §3.3).
 * The bridge is the local authorization authority; the binding record in the
 * store is the source of truth for epoch and revocation.
 */
import {
  CHALLENGE_TTL_MS,
  PROTOCOL_VERSION,
  BridgeError,
  authProofContext,
  hostProofContext,
  signText,
  verifyText,
  b64urlDecode,
  b64urlEncode,
  randomBytes,
  type Ed25519Identity,
  type HelloFrame,
  CAP_ACCOUNT_CONTEXT,
  type AccountContext,
} from "@dsh-mobile/protocol";
import type { StoreData, StoredBinding, StoredDevice } from "./store.ts";
import { STORE_VERSION } from "./store.ts";
import { accountContextFor } from "./account-authority.ts";

export interface ChallengeState {
  nonce: string;
  issuedAt: number;
  expiresAt: number;
}

export interface ChallengePayload {
  state: ChallengeState;
  hostProof: { alg: "Ed25519"; sig: string };
}

export async function createChallenge(
  hostIdentity: Ed25519Identity,
  hostId: string,
  transportKind: "tailnet" = "tailnet",
  now = Date.now(),
): Promise<ChallengePayload> {
  const nonce = b64urlEncode(randomBytes(32));
  const issuedAt = now;
  const expiresAt = now + CHALLENGE_TTL_MS;
  const signature = await signText(hostIdentity.privateKey, hostProofContext(nonce, hostId, transportKind));
  return { state: { nonce, issuedAt, expiresAt }, hostProof: { alg: "Ed25519", sig: signature } };
}

export interface AuthenticatedDevice {
  device: StoredDevice;
  binding: StoredBinding;
  certificateExpiresAt: number;
  accountContext?: AccountContext;
}

export interface HelloVerificationInput {
  data: StoreData;
  hello: HelloFrame;
  challenge: ChallengeState;
  hostId: string;
  now?: number;
  caps: readonly string[];
}

function fail(code: string, message?: string): never {
  throw new BridgeError(code, message);
}

/** Validate a hello frame; throws BridgeError with the protocol's auth code on failure. */
export async function verifyHello(input: HelloVerificationInput): Promise<AuthenticatedDevice> {
  const now = input.now ?? Date.now();
  const { hello, challenge, data } = input;
  if (hello.v !== PROTOCOL_VERSION) fail("protocol/version-unsupported");
  if (hello.nonce !== challenge.nonce) fail("auth/bad-proof", "nonce does not match the challenge");
  if (now > challenge.expiresAt) fail("auth/challenge-expired");
  if (hello.hostId !== input.hostId) fail("auth/bad-proof", "hostId mismatch");
  if (hello.proof.alg !== "Ed25519") fail("auth/bad-proof", "proof algorithm must be Ed25519");
  const binding = data.bindings[hello.bindingId];
  if (binding === undefined) fail("auth/unknown-binding");
  if (binding.deviceId !== hello.deviceId) fail("auth/bad-proof", "binding does not belong to device");
  if (binding.revokedAt !== undefined) fail("auth/binding-revoked");
  const device = data.devices[hello.deviceId];
  if (device === undefined) fail("auth/unknown-binding");
  if (device.revokedAt !== undefined) fail("auth/binding-revoked");
  if (now >= binding.certificateExpiresAt) fail("auth/certificate-expired");
  if (hello.authEpoch !== binding.authEpoch) fail("auth/epoch-mismatch");
  if (hello.caps !== undefined) {
    for (const cap of hello.caps) {
      if (!input.caps.includes(cap)) fail("protocol/unsupported-capability", "unsupported capability " + cap);
    }
  }
  if (data.version === STORE_VERSION) {
    if (hello.caps?.includes(CAP_ACCOUNT_CONTEXT) !== true) fail("account/capability-required", "hello must accept account/context/v1");
  }
  let devicePublicKey: Uint8Array;
  try {
    devicePublicKey = b64urlDecode(device.publicKey);
  } catch {
    fail("auth/bad-proof", "stored device key is malformed");
  }
  const context = authProofContext(hello.nonce, input.hostId, hello.deviceId, hello.bindingId, hello.authEpoch);
  const ok = await verifyText(devicePublicKey, context, hello.proof.sig);
  if (!ok) fail("auth/bad-proof");
  const accountContext = data.version === STORE_VERSION ? accountContextFor(data, binding, device) : undefined;
  return { device, binding, certificateExpiresAt: binding.certificateExpiresAt, ...(accountContext === undefined ? {} : { accountContext }) };
}

/**
 * Lightweight per-request authorization check (docs/shared/protocol.md §8.3): every
 * request must still see a live, non-revoked binding at the exact authEpoch the
 * connection authenticated with. Runs before any method dispatch.
 */
export type AuthorizationFailureCode = "auth/unknown-binding" | "auth/binding-revoked" | "auth/epoch-mismatch" | "auth/certificate-expired" | "account/not-initialized" | "account/mismatch" | "account/policy-changed";
export type AuthorizationResult =
  | { ok: true; binding: StoredBinding; device: StoredDevice }
  | { ok: false; code: AuthorizationFailureCode };

export function checkConnectionAuthorization(
  data: StoreData,
  bindingId: string | undefined,
  currentAuthEpoch: number | undefined,
  now = Date.now(),
): AuthorizationResult {
  if (bindingId === undefined) return { ok: false, code: "auth/unknown-binding" };
  const binding = data.bindings[bindingId];
  if (binding === undefined) return { ok: false, code: "auth/unknown-binding" };
  if (binding.revokedAt !== undefined) return { ok: false, code: "auth/binding-revoked" };
  const device = data.devices[binding.deviceId];
  if (device === undefined) return { ok: false, code: "auth/unknown-binding" };
  if (device.revokedAt !== undefined) return { ok: false, code: "auth/binding-revoked" };
  if (currentAuthEpoch === undefined || binding.authEpoch !== currentAuthEpoch) return { ok: false, code: "auth/epoch-mismatch" };
  if (now >= binding.certificateExpiresAt) return { ok: false, code: "auth/certificate-expired" };
  if (data.version === STORE_VERSION) {
    if (data.owner === undefined) return { ok: false, code: "account/not-initialized" };
    if (binding.accountId !== data.owner.accountId) return { ok: false, code: "account/mismatch" };
    if (binding.policyRevision !== data.owner.policyRevision) return { ok: false, code: "account/policy-changed" };
  }
  return { ok: true, binding, device };
}

export function hostPublicKeyB64(hostIdentity: Ed25519Identity): string {
  return b64urlEncode(hostIdentity.publicKey);
}

export function decodePublicKey(text: string): Uint8Array {
  const bytes = b64urlDecode(text);
  if (bytes.length !== 32) throw new BridgeError("internal/bridge-error", "public key must be 32 bytes");
  return bytes;
}
