/**
 * Tailnet pairing: one-time code state machine (available -> claiming -> claimed)
 * with idempotent retries (docs/shared/protocol.md §3.2.3).
 */
import {
  BINDING_CERT_TTL_MS,
  PAIR_CLAIMED_RETENTION_MS,
  PAIR_CLAIMING_TIMEOUT_MS,
  PAIR_CODE_TTL_MS,
  PAIR_MAX_FAILURES_PER_MINUTE,
  PROTOCOL_VERSION,
  serializeCertificateBody,
  signBindingCertificate,
  BridgeError,
  pairClaimContext,
  verifyText,
  b64urlDecode,
  b64urlEncode,
  deriveDeviceId,
  generatePairCode,
  newBindingId,
  normalizePairCode,
  nowMs,
  sha256Text,
  toHex,
  type BindingCertificateBody,
  type SignedBindingCertificate,
  type Ed25519Identity,
} from "@dsh-mobile/protocol";
import type { BridgeStore, StoredBinding, StoredDevice, StoredPairing } from "./store.ts";
import { requireInstanceOwner } from "./account-authority.ts";

export interface PairingClaimInput {
  code: string;
  device: { deviceId: string; pubKey: string; platform?: string; appVersion?: string };
  claimProof: { alg: string; sig: string };
  push?: { provider: string; regId: string };
}

export interface PairingHostInfo {
  hostId: string;
  name: string;
  platform: string;
  dshVersion: string;
  bridgeVersion: string;
}

export interface PairingClaimResult {
  host: PairingHostInfo;
  binding: { bindingId: string; role: "operator"; authEpoch: number };
  certificate: SignedBindingCertificate;
  duplicate: boolean;
}

export interface PairingIssueResult {
  code: string;
  normalizedCode: string;
  codeHash: string;
  expiresAt: number;
}

interface FailureBucket {
  count: number;
  resetAt: number;
}

export interface PairingManagerOptions {
  hostId: string;
  hostName: string;
  hostIdentity: Ed25519Identity;
  tlsFp: string;
  dshVersion: string;
  platform: string;
  bridgeVersion: string;
  pairTtlMs?: number;
  now?: () => number;
}

function hashCode(normalizedCode: string): Promise<string> {
  return sha256Text("PAIR-CODE-V2:" + normalizedCode).then(toHex);
}

/** Canonical display form: XXXX-XXXX. */
export function formatPairCode(normalizedCode: string): string {
  return normalizedCode.slice(0, 4) + "-" + normalizedCode.slice(4);
}

export class PairingManager {
  private readonly store: BridgeStore;
  private readonly options: PairingManagerOptions;
  private readonly failures = new Map<string, FailureBucket>();
  private readonly now: () => number;

  constructor(store: BridgeStore, options: PairingManagerOptions) {
    this.store = store;
    this.options = options;
    this.now = options.now ?? nowMs;
  }

  /** Issue a fresh one-time code and persist its hash. */
  async issue(): Promise<PairingIssueResult> {
    const ttl = this.options.pairTtlMs ?? PAIR_CODE_TTL_MS;
    const code = generatePairCode();
    const normalizedCode = normalizePairCode(code);
    if (normalizedCode === null) throw new BridgeError("internal/bridge-error", "generated pair code is not canonical");
    const codeHash = await hashCode(normalizedCode);
    const createdAt = this.now();
    const expiresAt = createdAt + ttl;
    await this.store.mutate((data) => {
      for (const [hash, record] of Object.entries(data.pairings)) {
        if (record.state === "available" && record.expiresAt < createdAt) record.state = "expired";
        if (record.state === "claimed" && record.claimedAt !== undefined && createdAt - record.claimedAt > PAIR_CLAIMED_RETENTION_MS) delete data.pairings[hash];
      }
      const owner = requireInstanceOwner(data);
      data.pairings[codeHash] = {
        codeHash, state: "available", createdAt, expiresAt,
        accountId: owner.accountId, policyRevision: owner.policyRevision,
      };
    });
    return { code: formatPairCode(normalizedCode), normalizedCode, codeHash, expiresAt };
  }

  private claimChain: Promise<void> = Promise.resolve();

  /**
   * Claim one code. Throws BridgeError for every protocol failure.
   *
   * Claims are serialized per manager instance (single bridge process) AND each
   * store transition re-validates the record, so concurrent claims can never
   * create more than one binding:
   *   - same device: first caller transitions available -> claiming (reserving a
   *     bindingId), signs, finalizes; later callers see claiming/claimed and get
   *     the same certificate (duplicate:true);
   *   - different device: only the first can transition; others get invalid/used.
   * A crash after claiming but before signing is resumable with the same
   * bindingId (signing failure leaves the record in claiming).
   */
  async claim(input: PairingClaimInput, sourceIp: string): Promise<PairingClaimResult> {
    const run = this.claimChain.then(() => this.claimSerialized(input, sourceIp));
    this.claimChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async claimSerialized(input: PairingClaimInput, sourceIp: string): Promise<PairingClaimResult> {
    const now = this.now();
    if (!this.allowAttempt(sourceIp, now)) throw new BridgeError("auth/pairing-rate-limited");
    const normalized = normalizePairCode(input.code);
    if (normalized === null) {
      this.recordFailure(sourceIp, now);
      throw new BridgeError("auth/pairing-code-invalid");
    }
    let devicePubKey: Uint8Array;
    try {
      devicePubKey = b64urlDecode(input.device.pubKey);
    } catch {
      this.recordFailure(sourceIp, now);
      throw new BridgeError("auth/pairing-code-invalid");
    }
    if (devicePubKey.length !== 32) {
      this.recordFailure(sourceIp, now);
      throw new BridgeError("auth/pairing-code-invalid");
    }
    const derivedDeviceId = await deriveDeviceId(devicePubKey);
    if (input.device.deviceId !== derivedDeviceId) {
      this.recordFailure(sourceIp, now);
      throw new BridgeError("auth/pairing-code-invalid", "deviceId does not match device public key");
    }
    if (input.claimProof.alg !== "Ed25519") {
      this.recordFailure(sourceIp, now);
      throw new BridgeError("auth/pairing-code-invalid", "claim proof algorithm must be Ed25519");
    }
    const displayCode = formatPairCode(normalized);
    const proofOk = await verifyText(devicePubKey, pairClaimContext(displayCode, this.options.hostId, input.device.deviceId), input.claimProof.sig);
    if (!proofOk) {
      this.recordFailure(sourceIp, now);
      throw new BridgeError("auth/pairing-code-invalid", "claim proof did not verify");
    }
    const codeHash = await hashCode(normalized);

    // Phase 1: one atomic decision. Reserves bindingId when transitioning to claiming.
    type Decision =
      | { kind: "invalid" }
      | { kind: "used" }
      | { kind: "result"; record: StoredPairing; duplicate: boolean }
      | { kind: "claim"; record: StoredPairing; bindingId: string };
    const decision = await this.store.mutate<Decision>((state) => {
      const record = state.pairings[codeHash];
      const decisionNow = this.now();
      if (record === undefined) return { kind: "invalid" };
      if (record.state === "expired" || (record.state === "available" && record.expiresAt <= decisionNow)) {
        record.state = "expired";
        return { kind: "invalid" };
      }
      if (record.state === "claimed") {
        if (
          record.devicePubKey === input.device.pubKey &&
          record.claimedAt !== undefined &&
          decisionNow - record.claimedAt <= PAIR_CLAIMED_RETENTION_MS &&
          record.certificate !== undefined &&
          record.bindingId !== undefined
        ) {
          return { kind: "result", record, duplicate: true };
        }
        return { kind: "used" };
      }
      if (record.state === "claiming") {
        if (record.devicePubKey !== input.device.pubKey) return { kind: "invalid" };
        if (record.certificate !== undefined && record.bindingId !== undefined) {
          return { kind: "result", record, duplicate: true };
        }
        if (record.bindingId === undefined) record.bindingId = newBindingId();
        return { kind: "claim", record, bindingId: record.bindingId };
      }
      // available -> claiming: reserve claimId + bindingId in the SAME transaction.
      record.state = "claiming";
      record.claimId = "cl_" + b64urlEncode(crypto.getRandomValues(new Uint8Array(8)));
      record.devicePubKey = input.device.pubKey;
      record.deviceId = input.device.deviceId;
      record.bindingId = newBindingId();
      return { kind: "claim", record, bindingId: record.bindingId };
    });
    if (decision.kind === "invalid") {
      this.recordFailure(sourceIp, now);
      throw new BridgeError("auth/pairing-code-invalid");
    }
    if (decision.kind === "used") {
      this.recordFailure(sourceIp, now);
      throw new BridgeError("auth/pairing-code-used");
    }
    if (decision.kind === "result") {
      this.clearFailures(sourceIp);
      return this.resultFromRecord(decision.record, input, decision.duplicate);
    }

    const bindingId = decision.bindingId;
    const issuedAt = now;
    const expiresAt = now + BINDING_CERT_TTL_MS;
    const body: BindingCertificateBody = {
      v: PROTOCOL_VERSION,
      kind: "binding-certificate",
      hostId: this.options.hostId,
      hostName: this.options.hostName,
      hostPubKey: b64urlEncode(this.options.hostIdentity.publicKey),
      deviceId: input.device.deviceId,
      devicePubKey: b64urlEncode(devicePubKey),
      bindingId,
      role: "operator",
      authEpoch: 1,
      tlsFp: this.options.tlsFp,
      issuedAt,
      expiresAt,
    };
    // Signing is async and therefore outside the store transaction; the reserved
    // bindingId makes a retry after a failed sign resume the same identity.
    const certificate = await signBindingCertificate(this.options.hostIdentity, body);

    const finalized = await this.store.mutate<{ record: StoredPairing; duplicate: boolean }>((state) => {
      const record = state.pairings[codeHash];
      if (record === undefined) throw new BridgeError("auth/pairing-code-invalid");
      if (record.state === "claimed" && record.certificate !== undefined && record.bindingId !== undefined) {
        return { record, duplicate: record.devicePubKey === input.device.pubKey };
      }
      if (record.state !== "claiming" || record.devicePubKey !== input.device.pubKey || record.bindingId !== bindingId) {
        throw new BridgeError("auth/pairing-code-invalid");
      }
      record.state = "claimed";
      record.claimedAt = this.now();
      record.certificate = certificate;
      const existingDevice = state.devices[input.device.deviceId];
      state.devices[input.device.deviceId] = {
        deviceId: input.device.deviceId,
        publicKey: input.device.pubKey,
        name: input.device.platform,
        platform: input.device.platform,
        appVersion: input.device.appVersion,
        createdAt: existingDevice?.createdAt ?? this.now(),
      };
      const owner = requireInstanceOwner(state);
      if (record.accountId !== owner.accountId) throw new BridgeError("account/mismatch", "pairing code does not belong to this instance owner");
      if (record.policyRevision !== owner.policyRevision) throw new BridgeError("account/policy-changed", "pairing code was issued under a replaced authorization policy");
      if (state.bindings[bindingId] === undefined) {
        const bindingRecord: StoredBinding = {
          bindingId,
          deviceId: input.device.deviceId,
          hostId: this.options.hostId,
          role: "operator",
          authEpoch: 1,
          certificateExpiresAt: expiresAt,
          authMode: "host-local",
          accountId: owner.accountId,
          policyRevision: owner.policyRevision,
          createdAt: this.now(),
        };
        state.bindings[bindingId] = bindingRecord;
      }
      return { record, duplicate: false };
    });
    this.clearFailures(sourceIp);
    return this.resultFromRecord(finalized.record, input, finalized.duplicate);
  }

  private resultFromRecord(record: StoredPairing, input: PairingClaimInput, duplicate: boolean): PairingClaimResult {
    if (record.certificate === undefined || record.bindingId === undefined) {
      throw new BridgeError("internal/bridge-error", "pairing record has no certificate");
    }
    return {
      host: {
        hostId: this.options.hostId,
        name: this.options.hostName,
        platform: this.options.platform,
        dshVersion: this.options.dshVersion,
        bridgeVersion: this.options.bridgeVersion,
      },
      binding: { bindingId: record.bindingId, role: "operator", authEpoch: record.certificate.authEpoch },
      certificate: record.certificate,
      duplicate,
    };
  }

  private async markExpired(codeHash: string): Promise<void> {
    await this.store.mutate((data) => {
      const record = data.pairings[codeHash];
      if (record !== undefined && record.state !== "claimed") record.state = "expired";
    });
  }

  private allowAttempt(sourceIp: string, now: number): boolean {
    const bucket = this.failures.get(sourceIp);
    if (bucket === undefined) return true;
    if (bucket.resetAt <= now) {
      this.failures.delete(sourceIp);
      return true;
    }
    return bucket.count < PAIR_MAX_FAILURES_PER_MINUTE;
  }

  private recordFailure(sourceIp: string, now: number): void {
    const bucket = this.failures.get(sourceIp);
    if (bucket === undefined || bucket.resetAt <= now) {
      this.failures.set(sourceIp, { count: 1, resetAt: now + 60_000 });
      return;
    }
    bucket.count += 1;
  }

  private clearFailures(identifier: string): void {
    this.failures.delete(identifier);
  }

  /** Expire stale claiming records; called periodically by the bridge. */
  async maintain(now = this.now()): Promise<void> {
    const staleHashes: string[] = [];
    const data = this.store.current;
    for (const [hash, record] of Object.entries(data.pairings)) {
      if (record.state === "claiming" && now - record.createdAt > PAIR_CLAIMING_TIMEOUT_MS * 40) staleHashes.push(hash);
      if (record.state === "available" && record.expiresAt < now) staleHashes.push(hash);
    }
    if (staleHashes.length === 0) return;
    await this.store.mutate((state) => {
      for (const hash of staleHashes) {
        const record = state.pairings[hash];
        if (record !== undefined && record.state !== "claimed") delete state.pairings[hash];
      }
    });
  }
}
