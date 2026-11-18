/**
 * Bridge platform trust store (work item 14, design §9a).
 *
 * Responsibilities, all "stop new authorization on any anomaly" biased:
 *   - accept the **first** signing key only from an explicitly configured HTTPS
 *     Serve origin (never from `lease.kid`, an arbitrary URL or a self-signed
 *     certificate), binding the origin + platformId before publishing trust;
 *   - persist the keyset and the per-key high-water `maxSignedExpiresAt` so a
 *     backup rollback or a downgrade cannot resurrect a retired key;
 *   - apply routine keyset rotation through `rotatePlatformKeyset` (old key
 *     signs the new keyset, monotonic version, sufficient overlap);
 *   - keep a persisted trusted-time anchor across boot;
 *   - reject a future schema version **before** any write, and fail closed
 *     (halt) on corruption instead of silently re-bootstrapping.
 *
 * It reuses the protocol's own `bootstrapPlatformTrust` / `rotatePlatformKeyset`
 * / `parsePlatformTrustState` / `recordPlatformSignedLifetime`; it never forks
 * the trust decisions.
 */
import { readFileSync } from "node:fs";
import {
  PLATFORM_REPLAY_RETENTION_MS,
  bootstrapPlatformTrust,
  parsePlatformSigned,
  parsePlatformTrustState,
  recordPlatformSignedLifetime,
  rotatePlatformKeyset,
  type PlatformAudience,
  type PlatformKeyset,
  type PlatformResult,
  type PlatformSigned,
  type PlatformTime,
  type PlatformTrustState,
  type PlatformVerify,
} from "@dsh-mobile/protocol";
import { durableWriteFile, type AuthorityDurability } from "./platform-authority.ts";

export const TRUST_SCHEMA_VERSION = 1;

/** Origin must be a Serve `https://<label>.<label>.ts.net` origin — no plaintext, no redirect. */
const ORIGIN_PATTERN = /^https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.ts\.net$/;

export interface TrustTimeAnchor {
  bootId: string;
  monotonicMs: number;
  wallClockMs: number;
  trustedNow: number;
}

export interface TrustSnapshot {
  schemaVersion: typeof TRUST_SCHEMA_VERSION;
  /** The single configured Serve origin this trust is bound to. */
  origin: string;
  platformId: string;
  trust: PlatformTrustState | null;
  timeAnchor: TrustTimeAnchor | null;
  lastTrustedNow: number;
  /** Non-null once trust is halted; every subsequent authorization attempt must refuse. */
  halted: string | null;
}

export interface TrustStoreOptions {
  filePath: string;
  origin: string;
  platformId: string;
  now?: () => number;
}

export class TrustSchemaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TrustSchemaError";
  }
}

export class TrustHaltedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TrustHaltedError";
  }
}

export function isTrustedServeOrigin(origin: string): boolean {
  return ORIGIN_PATTERN.test(origin);
}

export class PlatformTrustStore {
  readonly filePath: string;
  readonly origin: string;
  readonly platformId: string;
  durability: AuthorityDurability;
  private readonly now: () => number;
  private data: TrustSnapshot;
  private loaded = false;

  constructor(options: TrustStoreOptions) {
    if (!isTrustedServeOrigin(options.origin)) {
      throw new TrustSchemaError("trust: first key requires an explicit https://<label>.<label>.ts.net origin");
    }
    this.filePath = options.filePath;
    this.origin = options.origin;
    this.platformId = options.platformId;
    this.now = options.now ?? Date.now;
    this.durability = { fileFsync: true, atomicRename: true, dirFsync: false };
    this.data = this.empty();
  }

  private empty(): TrustSnapshot {
    return {
      schemaVersion: TRUST_SCHEMA_VERSION,
      origin: this.origin,
      platformId: this.platformId,
      trust: null,
      timeAnchor: null,
      lastTrustedNow: 0,
      halted: null,
    };
  }

  /**
   * Load persisted trust. A future schema is refused before any write; a
   * corrupt body halts (it is never treated as a fresh bootstrap).
   */
  load(): void {
    let text: string;
    try {
      text = readFileSync(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.data = this.empty();
        this.loaded = true;
        return;
      }
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.data = { ...this.empty(), halted: "trust: corrupt store" };
      this.loaded = true;
      throw new TrustHaltedError("trust: corrupt store");
    }
    const candidate = parsed as Partial<TrustSnapshot>;
    if (typeof candidate?.schemaVersion !== "number") {
      this.data = { ...this.empty(), halted: "trust: missing schemaVersion" };
      this.loaded = true;
      throw new TrustSchemaError("trust: missing schemaVersion");
    }
    if (candidate.schemaVersion > TRUST_SCHEMA_VERSION) {
      this.data = { ...this.empty(), halted: `trust: future schema ${candidate.schemaVersion}` };
      this.loaded = true;
      throw new TrustSchemaError(`trust: unsupported future schema ${candidate.schemaVersion}`);
    }
    if (candidate.schemaVersion !== TRUST_SCHEMA_VERSION) {
      throw new TrustSchemaError(`trust: unsupported schema ${candidate.schemaVersion}`);
    }
    if (candidate.origin !== this.origin) {
      this.data = { ...this.empty(), halted: "trust: persisted origin does not match configured origin" };
      this.loaded = true;
      throw new TrustHaltedError("trust: persisted origin does not match configured origin");
    }
    // Config identity pin: the persisted platform identity must equal the
    // configured one. A mismatch means the file belongs to another platform (or a
    // rollback swapped it) — refuse and stay halted, never silently accept.
    if (candidate.platformId !== this.platformId) {
      this.data = { ...this.empty(), halted: "trust: persisted platformId does not match configured platform" };
      this.loaded = true;
      throw new TrustHaltedError("trust: persisted platformId does not match configured platformId");
    }
    // Corrupt trust body must halt, not silently re-bootstrap.
    if (candidate.trust != null && parsePlatformTrustState(candidate.trust) === null) {
      this.data = { ...(candidate as TrustSnapshot), halted: "trust: corrupt trust state" };
      this.loaded = true;
      throw new TrustHaltedError("trust: corrupt trust state");
    }
    // The persisted keyset's issuer must also pin to the configured platform —
    // otherwise a cross-platform key swap would be accepted on restart.
    const persistedTrust = candidate.trust != null ? parsePlatformTrustState(candidate.trust) : null;
    if (persistedTrust !== null && persistedTrust.keyset.issuer !== this.platformId) {
      this.data = { ...(candidate as TrustSnapshot), halted: "trust: persisted keyset issuer does not match configured platformId" };
      this.loaded = true;
      throw new TrustHaltedError("trust: persisted keyset issuer does not match configured platformId");
    }
    this.data = candidate as TrustSnapshot;
    this.loaded = true;
  }

  get state(): TrustSnapshot {
    if (!this.loaded) throw new Error("trust: not loaded");
    return this.data;
  }

  get keyset(): PlatformKeyset | null {
    return this.current().trust?.keyset ?? null;
  }

  isHalted(): boolean {
    return this.data.halted !== null;
  }

  private current(): TrustSnapshot {
    return this.data;
  }

  private commit(next: TrustSnapshot): TrustSnapshot {
    this.durability = durableWriteFile(this.filePath, JSON.stringify(next));
    this.data = next;
    return next;
  }

  /** Halt new authorization permanently and persist the reason. */
  halt(reason: string): void {
    if (this.data.halted === reason) return;
    this.commit({ ...this.data, halted: reason });
  }

  private assertUsable(): void {
    if (this.data.halted !== null) throw new TrustHaltedError(`trust: halted (${this.data.halted})`);
  }

  /**
   * First-key bootstrap. `keysetEnvelope` is the signed keyset returned by
   * `GET /api/v1/trust/keys`; trust is only the TOFU of *that* payload over the
   * configured origin. It must not already be bootstrapped (rotation must go
   * through `updateKeyset`), and the envelope must be a self-consistent
   * `keyset` statement for this platform.
   */
  bootstrap(keysetEnvelope: unknown): PlatformResult<PlatformTrustState> {
    this.assertUsable();
    if (this.data.trust !== null) return { ok: false, error: "trust/key-conflict" };
    // Strict parse of the bootstrap envelope (shape + purposes + audience), not a
    // loose cast — a truncated or cross-purpose envelope must not establish trust.
    const signed = parsePlatformSigned(keysetEnvelope);
    if (!signed) return { ok: false, error: "request/invalid" };
    if (signed.purpose !== "keyset") return { ok: false, error: "request/invalid" };
    if (signed.issuer !== this.platformId) return { ok: false, error: "auth/issuer" };
    const audience = signed.audience as PlatformAudience | undefined;
    if (!audience || audience.kind !== "platform" || audience.platformId !== this.platformId) {
      return { ok: false, error: "auth/audience" };
    }
    const state = bootstrapPlatformTrust(signed.payload);
    if (state === null) return { ok: false, error: "request/invalid" };
    // The keyset payload's own issuer must also pin to the configured platform —
    // never trust a keyset for a different platform even if the envelope issuer matches.
    if (state.keyset.issuer !== this.platformId) return { ok: false, error: "auth/issuer" };
    // Record the signed keyset lifetime as the first high-water mark.
    const withLifetime = recordPlatformSignedLifetime(state, signed) ?? state;
    this.commit({ ...this.data, trust: withLifetime });
    return { ok: true, value: withLifetime };
  }

  /**
   * Routine keyset update. The current keyset must verify the new envelope and
   * the version must advance; the new set + high-water are persisted **before**
   * it is published. Any verify/monotonicity failure stops (halts) trust.
   */
  updateKeyset(
    keysetEnvelope: unknown,
    context: { time: PlatformTime; verify: PlatformVerify },
  ): PlatformResult<PlatformTrustState> {
    this.assertUsable();
    const current = this.data.trust;
    if (current === null) return { ok: false, error: "trust/key-conflict" };
    const rotated = rotatePlatformKeyset(current, keysetEnvelope, {
      issuer: this.platformId,
      audience: { kind: "platform", platformId: this.platformId },
      time: context.time,
      verify: context.verify,
    });
    if (!rotated.ok) {
      // A conflict/rollback invalidates the trust chain — stop issuing.
      this.halt(`keyset-rotation:${rotated.error}`);
      return rotated;
    }
    this.commit({ ...this.data, trust: rotated.value });
    return { ok: true, value: rotated.value };
  }

  /**
   * Fold a verified-or-issued object's expiry into the per-key high-water. Must
   * be called (and persisted) before the object is used/published.
   */
  recordSignedLifetime(signed: PlatformSigned): void {
    this.assertUsable();
    const current = this.data.trust;
    if (current === null) return;
    const next = recordPlatformSignedLifetime(current, signed);
    if (next === null) return; // unknown kid / purpose — no high-water change
    this.commit({ ...this.data, trust: next });
  }

  /** Persist the trusted-time anchor (survives bridge restart). */
  recordTrustedTime(anchor: TrustTimeAnchor, lastTrustedNow: number): void {
    this.commit({ ...this.data, timeAnchor: anchor, lastTrustedNow: Math.max(this.data.lastTrustedNow, lastTrustedNow) });
  }

  /** Earliest moment a still-referenced historical key may be dropped. */
  keyRetirementAt(kid: string): number {
    const entry = this.data.trust?.keyHistory.find((key) => key.kid === kid);
    if (entry === undefined) throw new Error("trust: unknown kid");
    return Math.max(entry.expiresAt, entry.maxSignedExpiresAt) + PLATFORM_REPLAY_RETENTION_MS;
  }
}
