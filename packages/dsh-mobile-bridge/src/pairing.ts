/**
 * P1 LAN pairing: one-time code state machine (available -> claiming -> claimed)
 * with idempotent retries (docs/protocol.md §3.2.3).
 */
import { BINDING_CERT_TTL_MS, PAIR_CLAIMED_RETENTION_MS, PAIR_CLAIMING_TIMEOUT_MS, PAIR_CODE_TTL_MS, PAIR_MAX_FAILURES_PER_MINUTE, PROTOCOL_VERSION } from "../../mobile-protocol/src/constants.ts";
import { serializeCertificateBody, signBindingCertificate, type BindingCertificateBody, type SignedBindingCertificate } from "../../mobile-protocol/src/cert.ts";
import { BridgeError } from "../../mobile-protocol/src/errors.ts";
import { pairClaimContext, verifyText, type Ed25519Identity } from "../../mobile-protocol/src/sign.ts";
import { b64urlDecode, b64urlEncode, deriveDeviceId, generatePairCode, newBindingId, normalizePairCode, nowMs, sha256Text, toHex } from "../../mobile-protocol/src/util.ts";
import type { BridgeStore, StoredBinding, StoredDevice, StoredPairing } from "./store.ts";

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
  return sha256Text("PAIR-CODE-V1:" + normalizedCode).then(toHex);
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
      data.pairings[codeHash] = { codeHash, state: "available", createdAt, expiresAt };
    });
    return { code: formatPairCode(normalizedCode), normalizedCode, codeHash, expiresAt };
  }

  /** Claim one code. Throws BridgeError for every protocol failure. */
  async claim(input: PairingClaimInput, sourceIp: string): Promise<PairingClaimResult> {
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
    const data = this.store.current;
    const existing = data.pairings[codeHash];
    if (existing === undefined) {
      this.recordFailure(sourceIp, now);
      throw new BridgeError("auth/pairing-code-invalid");
    }
    if (existing.state === "expired" || (existing.state === "available" && existing.expiresAt <= now)) {
      await this.markExpired(codeHash);
      this.recordFailure(sourceIp, now);
      throw new BridgeError("auth/pairing-code-invalid");
    }
    if (existing.state === "claimed") {
      if (existing.devicePubKey === input.device.pubKey && existing.claimedAt !== undefined && now - existing.claimedAt <= PAIR_CLAIMED_RETENTION_MS) {
        return this.resultFromRecord(existing, input, true);
      }
      this.recordFailure(sourceIp, now);
      throw new BridgeError("auth/pairing-code-used");
    }
    if (existing.state === "claiming") {
      if (existing.devicePubKey !== input.device.pubKey) {
        this.recordFailure(sourceIp, now);
        throw new BridgeError("auth/pairing-code-invalid");
      }
      if (existing.claimedAt !== undefined) {
        return this.resultFromRecord(existing, input, true);
      }
      return this.finalizeClaim(codeHash, existing, input, now);
    }

    // available -> claiming (single atomic transition), then sign the certificate.
    const claimId = "cl_" + b64urlEncode(crypto.getRandomValues(new Uint8Array(8)));
    const claimedPairing = await this.store.mutate((state) => {
      const record = state.pairings[codeHash] as StoredPairing;
      record.state = "claiming";
      record.claimId = claimId;
      record.devicePubKey = input.device.pubKey;
      record.deviceId = input.device.deviceId;
      return record;
    });
    return this.finalizeClaim(codeHash, claimedPairing, input, now);
  }

  private async finalizeClaim(codeHash: string, record: StoredPairing, input: PairingClaimInput, now: number): Promise<PairingClaimResult> {
    // Idempotent resume: if a previous attempt already issued the certificate, return it.
    if (record.certificate !== undefined && record.bindingId !== undefined && record.deviceId === input.device.deviceId) {
      return this.resultFromRecord(record, input, true);
    }
    const data = this.store.current;
    const devicePubKey = b64urlDecode(input.device.pubKey);
    const bindingId = record.bindingId ?? newBindingId();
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
    const certificate = await signBindingCertificate(this.options.hostIdentity, body);
    const deviceRecord: StoredDevice = {
      deviceId: input.device.deviceId,
      publicKey: input.device.pubKey,
      name: input.device.platform,
      platform: input.device.platform,
      appVersion: input.device.appVersion,
      createdAt: data.devices[input.device.deviceId]?.createdAt ?? now,
    };
    const bindingRecord: StoredBinding = {
      bindingId,
      deviceId: input.device.deviceId,
      hostId: this.options.hostId,
      role: "operator",
      authEpoch: 1,
      certificateExpiresAt: expiresAt,
      authMode: "lan-local",
      createdAt: now,
    };
    const finalized = await this.store.mutate((state) => {
      const pairing = state.pairings[codeHash] as StoredPairing;
      pairing.state = "claimed";
      pairing.bindingId = bindingId;
      pairing.claimedAt = now;
      pairing.certificate = certificate;
      state.devices[deviceRecord.deviceId] = deviceRecord;
      state.bindings[bindingId] = bindingRecord;
      return pairing;
    });
    this.clearFailures(input.device.deviceId);
    void finalized;
    void serializeCertificateBody(body);
    return this.resultFromRecord(finalized, input, false);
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
