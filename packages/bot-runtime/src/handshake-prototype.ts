import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyObject,
} from "node:crypto";
import {
  b64urlDecode,
  b64urlEncode,
  isPlatformBase64url,
  PLATFORM_CHALLENGE_LIFETIME_MS,
  PLATFORM_CLOCK_TOLERANCE_MS,
  PLATFORM_MAX_LIFETIME_MS,
  platformCanonicalJson,
  platformInteger,
  utf8,
  type PlatformTime,
} from "@dsh-mobile/protocol";
import { botMainThreadId } from "./types.ts";
import { isPublicDnsHostname } from "./egress-proxy.ts";

/**
 * M0 prototype of `/bot/v1` mutual Ed25519 handshake (ADR-1 + §6.1–§6.2).
 * Kept internal to `packages/bot-runtime` until M1 moves wire contracts into
 * `packages/mobile-protocol/src/bot.ts`.
 */

export const BOT_PROTOCOL_VERSION = "bot/v1" as const;
export const BOT_PROTOCOL_PATH = "/bot/v1" as const;

export type BotPurpose = "bot-lease" | "bot-policy" | "node-proof" | "app-proof";

export type BotAudience =
  | { readonly kind: "bot-node"; readonly nodeId: string }
  | { readonly kind: "device"; readonly deviceId: string };

export interface BotAuthEpoch {
  readonly account: number;
  readonly node: number;
  readonly registration: number;
  readonly botGrant: number;
}

export interface BotSubject {
  readonly nodeId: string;
  readonly botId: string;
  readonly accountId: string;
  readonly registrationId: string;
  readonly deviceId: string;
}

export interface BotBinding extends BotSubject {
  readonly schemaVersion: 1;
  readonly platformId: string;
  readonly platformOrigin: string;
  readonly deviceKeyFingerprint: string;
  readonly bindingId: string;
  readonly transport: "public-wss" | "tailnet-wss";
  readonly socketUrl: string;
  readonly tlsSpkiSha256B64: string | null;
  readonly nodePublicKey: string;
  readonly nodeKeyFingerprint: string;
  readonly definitionRevision: number;
  readonly grantEpoch: number;
  readonly leaseId: string;
  readonly expiresAt: number;
}

export interface BotLease extends BotSubject {
  readonly schemaVersion: 1;
  readonly leaseId: string;
  readonly loginSessionId: string;
  readonly deviceKeyFingerprint: string;
  readonly authEpoch: BotAuthEpoch;
  readonly policyRevision: number;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly loginAbsoluteExpiresAt: number;
}

export interface BotGrantEntry {
  readonly botId: string;
  readonly accountId: string;
  readonly role: "manager" | "user";
  readonly status: "enabled" | "disabled" | "revoked";
  readonly grantEpoch: number;
}

export interface BotDefinitionPolicyEntry {
  readonly botId: string;
  readonly status: "enabled" | "disabled";
  readonly definitionRevision: number;
  readonly allowedModels: readonly string[];
}

export interface BotSubjectEpochEntry extends BotSubject {
  readonly devicePublicKey: string;
  readonly deviceKeyFingerprint: string;
  readonly authEpoch: BotAuthEpoch;
  readonly accountStatus: "active" | "disabled";
  readonly registrationStatus: "enabled" | "disabled" | "revoked";
  readonly registrationApproval: "pending" | "approved" | "rejected";
}

export interface BotLoginRevocationEntry {
  readonly nodeId: string;
  readonly accountId: string;
  readonly loginSessionId: string;
  readonly revokedAt: number;
  readonly retainUntil: number;
}

export interface BotNodePolicySnapshot {
  readonly schemaVersion: 1;
  readonly nodeId: string;
  readonly policyRevision: number;
  readonly nodeEpoch: number;
  readonly nodeStatus: "enabled" | "disabled" | "revoked";
  readonly nodeApproval: "pending" | "approved" | "rejected";
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly bots: readonly BotDefinitionPolicyEntry[];
  readonly grants: readonly BotGrantEntry[];
  readonly subjectEpochs: readonly BotSubjectEpochEntry[];
  readonly revokedLoginSessions: readonly BotLoginRevocationEntry[];
}

export interface BotHandshakeChallenge {
  readonly schemaVersion: 1;
  readonly challengeId: string;
  readonly nonce: string;
  readonly purpose: "bot-handshake";
  readonly issuer: string;
  readonly audience: BotAudience;
  readonly subject: BotSubject;
  readonly origin: string;
  readonly path: typeof BOT_PROTOCOL_PATH;
  readonly offerDigest: string;
  readonly connectionNonce: string;
  readonly loginSessionId: string;
  readonly leaseId: string;
  readonly bindingId: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

export interface BotProof {
  readonly schemaVersion: 1;
  readonly challenge: BotHandshakeChallenge;
  readonly keyFingerprint: string;
}

export interface BotKey {
  readonly kid: string;
  readonly algorithm: "Ed25519";
  readonly publicKey: string;
  readonly purposes: readonly BotPurpose[];
  readonly notBefore: number;
  readonly expiresAt: number;
}

export interface BotKeyset {
  readonly schemaVersion: 1;
  readonly issuer: string;
  readonly version: number;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly keys: readonly BotKey[];
}

export interface BotSignedPayloadMap {
  "bot-lease": BotLease;
  "bot-policy": BotNodePolicySnapshot;
  "node-proof": BotProof;
  "app-proof": BotProof;
}

export interface BotSignedEnvelope<P extends BotPurpose = BotPurpose> {
  readonly schemaVersion: 1;
  readonly purpose: P;
  readonly issuer: string;
  readonly audience: BotAudience;
  readonly kid: string;
  readonly payload: BotSignedPayloadMap[P];
  readonly signature: string;
}

export interface BotContextV1 {
  readonly schemaVersion: 1;
  readonly nodeId: string;
  readonly botId: string;
  readonly accountId: string;
  readonly registrationId: string;
  readonly deviceId: string;
  readonly leaseId: string;
  readonly bindingId: string;
  readonly threadId: string;
  readonly negotiatedCaps: readonly string[];
  readonly authEpoch: BotAuthEpoch;
  readonly policyRevision: number;
  readonly leaseExpiresAt: number;
  readonly policyExpiresAt: number;
  readonly modelCatalog: readonly string[];
}

export type BotHandshakeRejectCode =
  | "protocol/incompatible"
  | "auth/invalid"
  | "auth/expired"
  | "auth/replay"
  | "auth/node-key-mismatch"
  | "permission/denied"
  | "authority/unavailable";

export type BotHandshakeFrame =
  | {
      readonly t: "bot/offer";
      readonly schemaVersion: 1;
      readonly caps: readonly string[];
      readonly binding: BotBinding;
      readonly connectionNonce: string;
      readonly lease: BotSignedEnvelope<"bot-lease">;
    }
  | {
      readonly t: "bot/challenge";
      readonly proof: BotSignedEnvelope<"node-proof">;
    }
  | {
      readonly t: "bot/hello";
      readonly proof: BotSignedEnvelope<"app-proof">;
    }
  | {
      readonly t: "bot/accepted";
      readonly context: BotContextV1;
    }
  | {
      readonly t: "bot/rejected";
      readonly code: BotHandshakeRejectCode;
    };

export interface Ed25519KeyPair {
  readonly publicKeyB64Url: string;
  readonly fingerprint: string;
  readonly privateKey: KeyObject;
  readonly publicKey: KeyObject;
}

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export function generateEd25519KeyPair(): Ed25519KeyPair {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const spki = publicKey.export({ format: "der", type: "spki" });
  const rawPub = spki.subarray(spki.length - 32);
  const publicKeyB64Url = b64urlEncode(rawPub);
  const fingerprint = sha256Hex(rawPub);
  return { publicKeyB64Url, fingerprint, privateKey, publicKey };
}

export function ed25519PublicKeyFromRawB64Url(rawB64Url: string): KeyObject | null {
  if (!isPlatformBase64url(rawB64Url, 32)) return null;
  const raw = b64urlDecode(rawB64Url);
  const der = Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(raw)]);
  return createPublicKey({ key: der, format: "der", type: "spki" });
}

export function signEnvelope<P extends BotPurpose>(
  unsigned: Omit<BotSignedEnvelope<P>, "signature">,
  privateKey: KeyObject,
): BotSignedEnvelope<P> {
  const bytes = utf8(platformCanonicalJson(unsigned));
  const sig = cryptoSign(null, bytes, privateKey);
  return {
    ...unsigned,
    signature: b64urlEncode(sig),
  };
}

export function verifyEnvelopeSignature<P extends BotPurpose>(
  envelope: BotSignedEnvelope<P>,
  rawPublicKeyB64Url: string,
): boolean {
  if (!isPlatformBase64url(envelope.signature, 64)) return false;
  const pubKey = ed25519PublicKeyFromRawB64Url(rawPublicKeyB64Url);
  if (!pubKey) return false;
  const { signature, ...unsigned } = envelope;
  try {
    const bytes = utf8(platformCanonicalJson(unsigned));
    return cryptoVerify(null, bytes, pubKey, Buffer.from(b64urlDecode(signature)));
  } catch {
    return false;
  }
}

export function deriveBotBindingId(input: {
  platformId: string;
  platformOrigin: string;
  nodeId: string;
  botId: string;
  accountId: string;
  registrationId: string;
  deviceId: string;
  deviceKeyFingerprint: string;
}): string {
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

export function isValidBotSocketUrl(
  socketUrl: string,
  transport: "public-wss" | "tailnet-wss",
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(socketUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "wss:") return false;
  if (parsed.username !== "" || parsed.password !== "") return false;
  if (parsed.search !== "" || parsed.hash !== "") return false;
  if (parsed.pathname !== BOT_PROTOCOL_PATH) return false;
  if (`${parsed.origin}${BOT_PROTOCOL_PATH}` !== socketUrl) return false;
  if (transport === "public-wss") {
    return isPublicDnsHostname(parsed.hostname);
  }
  return parsed.hostname.endsWith(".ts.net");
}

export function botEpochsEqual(a: BotAuthEpoch, b: BotAuthEpoch): boolean {
  return (
    a.account === b.account &&
    a.node === b.node &&
    a.registration === b.registration &&
    a.botGrant === b.botGrant
  );
}

function checkTrustedWindow(
  issuedAt: number,
  expiresAt: number,
  time: PlatformTime,
  maxLifetimeMs: number,
): "ok" | "auth/time-untrusted" | "auth/expired" | "auth/invalid" {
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

function sameAudience(a: BotAudience, b: BotAudience): boolean {
  return (
    (a.kind === "bot-node" && b.kind === "bot-node" && a.nodeId === b.nodeId) ||
    (a.kind === "device" && b.kind === "device" && a.deviceId === b.deviceId)
  );
}

export function verifyGatewaySigned<P extends "bot-lease" | "bot-policy">(
  envelope: BotSignedEnvelope<P>,
  context: {
    readonly purpose: P;
    readonly issuer: string;
    readonly audience: BotAudience;
    readonly keyset: BotKeyset;
    readonly time: PlatformTime;
  },
): { ok: true; payload: BotSignedPayloadMap[P] } | { ok: false; code: BotHandshakeRejectCode } {
  if (envelope.schemaVersion !== 1 || envelope.purpose !== context.purpose) {
    return { ok: false, code: "auth/invalid" };
  }
  if (envelope.issuer !== context.issuer || context.keyset.issuer !== context.issuer) {
    return { ok: false, code: "auth/invalid" };
  }
  if (!sameAudience(envelope.audience, context.audience)) {
    return { ok: false, code: "auth/invalid" };
  }

  const keysetWindow = checkTrustedWindow(
    context.keyset.issuedAt,
    context.keyset.expiresAt,
    context.time,
    7 * 86_400_000,
  );
  if (keysetWindow === "auth/time-untrusted") return { ok: false, code: "authority/unavailable" };
  if (keysetWindow !== "ok") return { ok: false, code: keysetWindow };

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

  const payloadWindow = checkTrustedWindow(
    payload.issuedAt,
    payload.expiresAt,
    context.time,
    PLATFORM_MAX_LIFETIME_MS,
  );
  if (payloadWindow === "auth/time-untrusted") return { ok: false, code: "authority/unavailable" };
  if (payloadWindow !== "ok") return { ok: false, code: payloadWindow };

  if (!verifyEnvelopeSignature(envelope, key.publicKey)) {
    return { ok: false, code: "auth/invalid" };
  }
  return { ok: true, payload };
}

export interface BotNodeHandshakeDeps {
  readonly nodeId: string;
  readonly nodeKeyPair: Ed25519KeyPair;
  readonly platformId: string;
  readonly platformOrigin: string;
  readonly keyset: BotKeyset;
  readonly getSignedPolicy: () => BotSignedEnvelope<"bot-policy"> | null;
  readonly time: () => PlatformTime;
  readonly consumedChallengeIds: Set<string>;
}

export type BotNodeHandshakeStep =
  | { readonly ok: true; readonly state: "awaiting-hello"; readonly frame: Extract<BotHandshakeFrame, { t: "bot/challenge" }> }
  | { readonly ok: true; readonly state: "accepted"; readonly frame: Extract<BotHandshakeFrame, { t: "bot/accepted" }>; readonly context: BotContextV1 }
  | { readonly ok: false; readonly frame: Extract<BotHandshakeFrame, { t: "bot/rejected" }>; readonly code: BotHandshakeRejectCode };

function rejectNode(code: BotHandshakeRejectCode): BotNodeHandshakeStep {
  return { ok: false, code, frame: { t: "bot/rejected", code } };
}

/**
 * Node side of the `/bot/v1` 4-step mutual Ed25519 handshake.
 */
export class BotNodeHandshakeSession {
  readonly #deps: BotNodeHandshakeDeps;
  #stage: "offer" | "hello" | "done" | "failed" = "offer";
  #expectedAppChallenge: BotHandshakeChallenge | null = null;
  #verifiedLease: BotLease | null = null;
  #offerBinding: BotBinding | null = null;
  #negotiatedCaps: readonly string[] = [];

  constructor(deps: BotNodeHandshakeDeps) {
    this.#deps = deps;
  }

  private loadVerifiedFreshPolicy(time: PlatformTime): { ok: true; policy: BotNodePolicySnapshot } | { ok: false; code: BotHandshakeRejectCode } {
    const signedPolicy = this.#deps.getSignedPolicy();
    if (!signedPolicy) return { ok: false, code: "authority/unavailable" };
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

  private evaluatePolicyAdmission(
    policy: BotNodePolicySnapshot,
    lease: BotLease,
    time: PlatformTime,
  ): { ok: true; subjectEpoch: BotSubjectEpochEntry; botDef: BotDefinitionPolicyEntry } | { ok: false; code: BotHandshakeRejectCode } {
    if (time.now >= lease.expiresAt || time.now >= lease.loginAbsoluteExpiresAt) {
      return { ok: false, code: "auth/expired" };
    }
    if (policy.nodeStatus !== "enabled" || policy.nodeApproval !== "approved") {
      return { ok: false, code: "permission/denied" };
    }
    if (policy.nodeEpoch !== lease.authEpoch.node) {
      return { ok: false, code: "permission/denied" };
    }
    if (
      policy.revokedLoginSessions.some(
        r => r.nodeId === policy.nodeId && r.loginSessionId === lease.loginSessionId,
      )
    ) {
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
    const subjectEpoch = policy.subjectEpochs.find(
      s =>
        s.nodeId === lease.nodeId &&
        s.botId === lease.botId &&
        s.accountId === lease.accountId &&
        s.registrationId === lease.registrationId &&
        s.deviceId === lease.deviceId,
    );
    if (
      !subjectEpoch ||
      subjectEpoch.accountStatus !== "active" ||
      subjectEpoch.registrationStatus !== "enabled" ||
      subjectEpoch.registrationApproval !== "approved" ||
      subjectEpoch.deviceKeyFingerprint !== lease.deviceKeyFingerprint ||
      !botEpochsEqual(subjectEpoch.authEpoch, lease.authEpoch)
    ) {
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

  handleOffer(offer: Extract<BotHandshakeFrame, { t: "bot/offer" }>): BotNodeHandshakeStep {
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
    if (
      offer.binding.platformId !== this.#deps.platformId ||
      offer.binding.platformOrigin !== this.#deps.platformOrigin ||
      offer.binding.nodeId !== this.#deps.nodeId ||
      offer.binding.botId !== lease.botId ||
      offer.binding.accountId !== lease.accountId ||
      offer.binding.registrationId !== lease.registrationId ||
      offer.binding.deviceId !== lease.deviceId ||
      offer.binding.deviceKeyFingerprint !== lease.deviceKeyFingerprint ||
      offer.binding.leaseId !== lease.leaseId ||
      offer.binding.bindingId !== expectedBindingId
    ) {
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
      schemaVersion: 1 as const,
      challengeId,
      nonce,
      purpose: "bot-handshake" as const,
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

    const nodeChallenge: BotHandshakeChallenge = {
      ...baseChallenge,
      audience: { kind: "device", deviceId: lease.deviceId },
    };
    const appChallenge: BotHandshakeChallenge = {
      ...baseChallenge,
      audience: { kind: "bot-node", nodeId: this.#deps.nodeId },
    };

    const nodeProof = signEnvelope(
      {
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
      },
      this.#deps.nodeKeyPair.privateKey,
    );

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

  handleHello(hello: Extract<BotHandshakeFrame, { t: "bot/hello" }>): BotNodeHandshakeStep {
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
    const challengeWindow = checkTrustedWindow(
      challenge.issuedAt,
      challenge.expiresAt,
      time,
      PLATFORM_CHALLENGE_LIFETIME_MS,
    );
    if (challengeWindow === "auth/time-untrusted") {
      this.#stage = "failed";
      return rejectNode("authority/unavailable");
    }
    if (challengeWindow !== "ok") {
      this.#stage = "failed";
      return rejectNode(challengeWindow);
    }

    const proof = hello.proof;
    if (
      proof.schemaVersion !== 1 ||
      proof.purpose !== "app-proof" ||
      proof.issuer !== this.#verifiedLease.deviceId ||
      !sameAudience(proof.audience, { kind: "bot-node", nodeId: this.#deps.nodeId }) ||
      proof.kid !== admission.subjectEpoch.deviceKeyFingerprint ||
      proof.payload.keyFingerprint !== admission.subjectEpoch.deviceKeyFingerprint
    ) {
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

    const context: BotContextV1 = {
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

export interface BotAppHandshakeResult {
  readonly ok: true;
  readonly hello: Extract<BotHandshakeFrame, { t: "bot/hello" }>;
}

export interface BotAppHandshakeFailure {
  readonly ok: false;
  readonly code: BotHandshakeRejectCode;
}

/**
 * App side of the `/bot/v1` handshake:
 * 1. Builds `bot/offer` with fresh 32-byte `connectionNonce`.
 * 2. Verifies `bot/challenge` (`node-proof`) STRICTLY against `binding.nodePublicKey`
 *    and `binding.nodeKeyFingerprint` (preventing rogue-node / MITM impersonation),
 *    then signs and returns `bot/hello` (`app-proof`).
 */
export class BotAppHandshakeClient {
  readonly #binding: BotBinding;
  readonly #lease: BotSignedEnvelope<"bot-lease">;
  readonly #deviceKeyPair: Ed25519KeyPair;
  readonly #time: () => PlatformTime;
  #offer: Extract<BotHandshakeFrame, { t: "bot/offer" }> | null = null;
  #offerDigest: string | null = null;

  constructor(deps: {
    binding: BotBinding;
    lease: BotSignedEnvelope<"bot-lease">;
    deviceKeyPair: Ed25519KeyPair;
    time: () => PlatformTime;
  }) {
    this.#binding = deps.binding;
    this.#lease = deps.lease;
    this.#deviceKeyPair = deps.deviceKeyPair;
    this.#time = deps.time;
  }

  createOffer(caps: readonly string[] = ["bot/v1/core"]): Extract<BotHandshakeFrame, { t: "bot/offer" }> {
    const connectionNonce = b64urlEncode(randomBytes(32));
    const offer: Extract<BotHandshakeFrame, { t: "bot/offer" }> = {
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

  respondToChallenge(
    challengeFrame: Extract<BotHandshakeFrame, { t: "bot/challenge" }>,
  ): BotAppHandshakeResult | BotAppHandshakeFailure {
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

    if (
      proof.schemaVersion !== 1 ||
      proof.purpose !== "node-proof" ||
      proof.issuer !== this.#binding.nodeId ||
      !sameAudience(proof.audience, { kind: "device", deviceId: this.#binding.deviceId })
    ) {
      return { ok: false, code: "auth/invalid" };
    }

    if (
      proof.kid !== this.#binding.nodeKeyFingerprint ||
      proof.payload.keyFingerprint !== this.#binding.nodeKeyFingerprint
    ) {
      return { ok: false, code: "auth/node-key-mismatch" };
    }

    // Cryptographically verify node-proof using Gateway-attested binding.nodePublicKey
    if (!verifyEnvelopeSignature(proof, this.#binding.nodePublicKey)) {
      return { ok: false, code: "auth/node-key-mismatch" };
    }

    const ch = proof.payload.challenge;
    const time = this.#time();
    const chWindow = checkTrustedWindow(ch.issuedAt, ch.expiresAt, time, PLATFORM_CHALLENGE_LIFETIME_MS);
    if (chWindow === "auth/time-untrusted") return { ok: false, code: "authority/unavailable" };
    if (chWindow !== "ok") return { ok: false, code: chWindow };

    if (
      ch.purpose !== "bot-handshake" ||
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
      ch.subject.deviceId !== this.#binding.deviceId
    ) {
      return { ok: false, code: "auth/invalid" };
    }

    // Mirror challenge with audience switched to bot-node and sign with device key
    const appChallenge: BotHandshakeChallenge = {
      ...ch,
      audience: { kind: "bot-node", nodeId: this.#binding.nodeId },
    };
    const appProof = signEnvelope(
      {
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
      },
      this.#deviceKeyPair.privateKey,
    );

    return {
      ok: true,
      hello: { t: "bot/hello", proof: appProof },
    };
  }
}

export { createPrivateKey };
