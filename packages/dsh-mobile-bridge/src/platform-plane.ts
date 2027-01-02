/**
 * Bridge platform plane: wires the five consumer modules (trust, authority,
 * control, handshake, admission) into a single object the Bridge starts when a
 * trusted platform origin is configured.
 *
 * Responsibilities kept here (and nowhere else):
 *   - Bootstrap trust from the *configured HTTPS origin only* (never a lease
 *     kid or arbitrary URL), then load the durable authority file.
 *   - Provide a trusted-time provider derived from a persisted anchor; refresh
 *     it online via `POST /api/v1/trust/time`.
 *   - Own the poll → durable-commit → ACK control loop.
 *   - Hand the transport a handshake-session factory and an admission gate.
 *
 * This object is deliberately side-effect light so it can be exercised in
 * isolation against a real in-process gateway control plane.
 */
import {
  advancePlatformTime,
  CAP_RESOURCES_V1,
  PLATFORM_BRIDGE_OBSERVATION_PATH, parseUpgradeObservation, type UpgradeObservation,
  CAP_SKILL_LIBRARY_V1,
  parseSkillRequest,
  SKILL_LIBRARY_HEADER,
  type SkillLibraryHealthReport,
  type SkillMethod,
  isPlatformBase64url,
  platformCanonicalJson,
  parseIrohEndpointDescriptor,
  type IrohEndpointDescriptor,
  parseBotDshEndpoint, BOT_TASK_PATH, BOT_TASK_OPTIONAL_METHODS, verifyBotTaskLease,
  verifyPlatformTimeResponse,
  verifyPlatformSigned,
  PLATFORM_TIME_PATH,
  type HostPolicySnapshot,
  type PlatformAudience,
  type PlatformTime,
  type PlatformTimeRequest,
  type PlatformVerify,
  type PushRecipient,
} from "@dsh-mobile/protocol";
import type { SkillConsumerOptions } from '@dsh-mobile/protocol/skill-consumer';
import type { SkillUploadRequest } from './platform-skill-sync.ts';
import type { SkillLibraryRequest } from './platform-skill-library.ts';
import { resolve } from "node:path";
import { FixedOwnerDomain, type FixedOwnerClaim } from "./platform-fixed-owner.ts";
import { createHash, randomBytes } from "node:crypto";
import { AuthorityStore } from "./platform-authority.ts";
import { PlatformTrustStore } from "./platform-trust.ts";
import { PlatformControlClient, type WireControlPoll } from "./platform-control.ts";
import type { PlatformNasFiles } from "./platform-nas.ts";
import { PlatformSessionService, type PlatformSessionTestAdapter } from "./platform-session-service.ts";
import { BridgePushReporter, type LocalPushAuthorization } from "./push.ts";
import {
  PlatformAdmissionGate,
} from "./platform-admission.ts";
import {
  PlatformHandshakeSession,
  type BindingResolver,
  type LocalBinding,
  type PlatformHandshakeDeps,
} from "./platform-handshake.ts";
import {
  createNodePlatformTransport,
  signPlatformRequest,
  ed25519SignerFromIdentity,
  verifyEd25519,
  type PlatformHttpTransport,
  type Ed25519Signer,
} from "./platform-http.ts";

function b64(bytes: number): string {
  return randomBytes(bytes).toString("base64url");
}

/** A protocol account id: `acc_` + exactly 16 bytes base64url (canonical low bits). */
function isAccountId(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("acc_") && isPlatformBase64url(value.slice(4), 16);
}
/** A protocol registration id: `reg_` + exactly 16 bytes base64url. */
function isRegistrationId(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("reg_") && isPlatformBase64url(value.slice(4), 16);
}
/** A protocol device id: `d_` + 32 lowercase hex characters. */
function isDeviceId(value: unknown): value is string {
  return typeof value === "string" && /^d_[0-9a-f]{32}$/.test(value);
}
/** A protocol binding id: `b_` + 32 lowercase hex characters. */
function isBindingId(value: unknown): value is string {
  return typeof value === "string" && /^b_[0-9a-f]{32}$/.test(value);
}
function nonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * The advertised business endpoint exactly as the gateway stores it: a Tailnet
 * `wss://<host>:<port>/mobile/v3` URL and a standard-base64 SHA-256 SPKI pin.
 * Rejects credentials, query, fragment, non-canonical base64 and wrong lengths,
 * mirroring the gateway's `validEndpoint` check.
 */
function parseBusinessEndpoint(input: unknown): { socketUrl: string; tlsSpkiSha256B64: string; iroh?: IrohEndpointDescriptor } | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const keys = Object.keys(input);
  if (keys.length < 2 || keys.length > 3 || !Object.hasOwn(input, "socketUrl") || !Object.hasOwn(input, "tlsSpkiSha256B64")
    || !keys.every(k => k === "socketUrl" || k === "tlsSpkiSha256B64" || k === "iroh")) return null;
  const { socketUrl, tlsSpkiSha256B64, iroh } = input as { socketUrl: unknown; tlsSpkiSha256B64: unknown; iroh?: unknown };
  if (typeof socketUrl !== "string" || typeof tlsSpkiSha256B64 !== "string") return null;
  const parsedIroh = iroh !== undefined ? parseIrohEndpointDescriptor(iroh) : null;
  if (iroh !== undefined && !parsedIroh) return null;
  if (parsedIroh && socketUrl === "" && tlsSpkiSha256B64 === "") {
    return { socketUrl: "", tlsSpkiSha256B64: "", iroh: parsedIroh };
  }
  const pin = Buffer.from(tlsSpkiSha256B64, "base64");
  if (pin.length !== 32 || pin.toString("base64") !== tlsSpkiSha256B64) return null;
  try {
    const url = new URL(socketUrl);
    if (url.protocol !== "wss:" || url.pathname !== "/mobile/v3") return null;
    if (url.username || url.password || url.hash || url.search) return null;
  } catch {
    return null;
  }
  return { socketUrl, tlsSpkiSha256B64, ...(parsedIroh && { iroh: parsedIroh }) };
}

type WireFixedOwnerCheckpoint = NonNullable<WireControlPoll["fixedOwnerCheckpoint"]>;
type WirePhoneBinding = NonNullable<WireControlPoll["phoneBindings"]>[number];

/**
 * Validate the center's fixed-owner checkpoint. An absent checkpoint (undefined
 * or null) is valid — the host simply has no claim yet. A present but malformed
 * checkpoint is `false`: the round must fail rather than trust a half-parsed
 * authority watermark (fail-closed, no silent acceptance).
 */
function parseFixedOwnerCheckpoint(raw: unknown): WireFixedOwnerCheckpoint | undefined | false {
  if (raw === undefined || raw === null) return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const checkpoint = raw as Record<string, unknown>;
  if (typeof checkpoint.domainId !== "string" || !/^[0-9a-f]{64}$/.test(checkpoint.domainId)) return false;
  if (!isAccountId(checkpoint.ownerId)) return false;
  if (!nonNegativeInteger(checkpoint.policyRevision) || !nonNegativeInteger(checkpoint.controlCursor)) return false;
  return {
    domainId: checkpoint.domainId,
    ownerId: checkpoint.ownerId,
    policyRevision: checkpoint.policyRevision,
    controlCursor: checkpoint.controlCursor,
  };
}

/**
 * Validate one polled phone binding. Invalid entries are skipped (never mapped
 * into admission), matching the phone-ownership grant rules: a binding only
 * resolves when its ids and public key are canonical protocol values.
 */
function parsePhoneBinding(raw: unknown): WirePhoneBinding | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const phone = raw as Record<string, unknown>;
  if (!isBindingId(phone.bindingId) || !isAccountId(phone.accountId)) return null;
  if (!isRegistrationId(phone.registrationId) || !isDeviceId(phone.deviceId)) return null;
  if (typeof phone.publicKey !== "string") return null;
  const key = Buffer.from(phone.publicKey, "base64url");
  if (key.length !== 32 || key.toString("base64url") !== phone.publicKey) return null;
  return {
    bindingId: phone.bindingId,
    accountId: phone.accountId,
    registrationId: phone.registrationId,
    deviceId: phone.deviceId,
    publicKey: phone.publicKey,
  };
}

export interface PlatformClockSample {
  bootId: string;
  monotonicMs: number;
  wallClockMs: number;
}

const taskCommandMethods = ["task/bind", "task/submit", "task/status", "task/context/put"] as const;
const taskExportMethods = ["task/export/list", "task/export/chunk"] as const;

export interface PlatformPlaneOptions {
  taskDiscovery?: boolean;
  taskWrites?: boolean;
  taskInteractions?: boolean;
  /** P4-D read-only deliverable export (`task/export/list`, `task/export/chunk`); default off. */
  taskExports?: boolean;
  /** CET-055 mandatory paired dispatch-config enforcement; default off. */
  dispatchConfigMandatory?: boolean;
  /** Optional strict route pin matching Bridge personalBot configuration. */
  dispatchConfigRoute?: "ordinary" | "personal";
  hostId: string;
  hostName: string;
  hostIdentity: { publicKey: Uint8Array; privateKey: Uint8Array };
  origin: string;
  platformId: string;
  dataDir: string;
  /** Local, revocable evidence of backend identity only. */
  provider?: PlatformVerifiedProvider;
  /** Optional recovery hook to re-bind a lost or late-mounted provider. */
  rebindProvider?: () => Promise<PlatformVerifiedProvider | undefined>;
  /** Optional diagnostic logger for catalog/poll/recovery events. */
  log?: (level: "info" | "warn" | "error", message: string) => void;
  /** Direct test composition only. The plugin never resolves these from host configuration. */
  coordinatedTest?: { adapter: PlatformSessionTestAdapter; sessionRoot: string };
  onRecipientRetired?: (sessionId: string, accountId: string) => void;
  endpoint?: { socketUrl: string; tlsSpkiSha256B64: string };
  dshVersion: string;
  bridgeVersion: string;
  /** Injected for tests; defaults to a real node HTTPS transport to `origin`. */
  transport?: PlatformHttpTransport;
  /** Injected for tests; defaults to a wall+monotonic sample with a stable boot id. */
  clock?: () => PlatformClockSample;
  verify?: PlatformVerify;
  now?: () => number;
}

import type { PlatformVerifiedProvider } from "./platform-provider.ts";
import { BotDshHandshake } from "./bot-dsh-transport.ts";

export interface PlatformBusinessAvailabilityDiagnostics {
  available: boolean;
  reason: string;
  subConditions: {
    healthy: boolean;
    trustHalted: boolean;
    stopped: boolean;
    coordinatedTest: boolean;
    providerIdentity: boolean;
    domain: boolean;
    claim: boolean;
    policy: boolean;
    policyExclusive: boolean;
    policyDomainMatch: boolean;
    policyOwnerMatch: boolean;
    checkpoint: boolean;
    checkpointFresh: boolean;
    checkpointAgeMs: number | null;
    checkpointDomainMatch: boolean;
    checkpointOwnerMatch: boolean;
    checkpointCursorMatch: boolean;
    checkpointRevisionMatch: boolean;
    floorMatch: boolean;
  };
  catalogRevision: number | undefined;
  lastCatalogError: string | undefined;
  lastPollError: string | undefined;
  controlLoop: {
    mode: 'off' | 'normal' | 'recovery';
    inFlight: boolean;
    consecutiveFailures: number;
    retryInMs: number | null;
    lastRoundMs: number | null;
    lastRecoveryMs: number | null;
  };
  stream: PlatformControlClient['streamDiagnostics'];
  phoneBindingsCount: number;
}

// A raw failure may contain response bodies, credentials, operation IDs or socket addresses.
function pollFailure(error: unknown) {
  const e = error as { status?: number; challengeStatus?: number; retryAfterMs?: number; code?: string; phase?: string } | null;
  const status = e?.status ?? e?.challengeStatus;
  const retryAfter = e?.retryAfterMs;
  const retryAfterMs = typeof retryAfter === 'number' && Number.isFinite(retryAfter) && retryAfter > 0
    ? Math.ceil(retryAfter) : 0;
  if (typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599) {
    return { code: `http-${status}`, slow: status < 500 && status !== 408, retryAfterMs };
  }
  switch (e?.code) {
    case 'ETIMEDOUT': return { code: e.phase === 'connect' ? 'connect-timeout' : 'request-timeout', slow: false, retryAfterMs };
    case 'ENOTFOUND': case 'EAI_AGAIN': return { code: 'dns', slow: false, retryAfterMs };
    case 'ECONNRESET': case 'ECONNREFUSED': case 'ENETUNREACH': case 'EHOSTUNREACH': case 'EPIPE':
      return { code: 'network', slow: false, retryAfterMs };
    case 'ABORT_ERR': return { code: 'aborted', slow: false, retryAfterMs };
    default: return { code: 'control-failed', slow: false, retryAfterMs };
  }
}

export interface PlatformPlaneDurabilityReport {
  authority: AuthorityStore["durability"];
  trust: AuthorityStore["durability"];
}

/**
 * The Bridge-facing platform runtime. Construct, then `start()`.
 */
export class PlatformPlane {
  readonly trust: PlatformTrustStore;
  readonly authority: AuthorityStore;
  readonly control: PlatformControlClient;
  readonly sessions: PlatformSessionService;
  readonly admission: PlatformAdmissionGate;
  readonly origin: string;
  readonly platformId: string;
  private readonly hostId: string;
  private readonly hostName: string;
  private readonly dshVersion: string;
  private readonly bridgeVersion: string;
  private readonly origin_: string;
  private readonly transport: PlatformHttpTransport;
  private readonly ownsTransports: boolean;
  private readonly hostSigner: Ed25519Signer;
  private readonly shortRequestTransport: PlatformHttpTransport;
  private verifiedProvider: PlatformVerifiedProvider | undefined;
  private readonly rebindProvider: PlatformPlaneOptions["rebindProvider"];
  private readonly logFn: PlatformPlaneOptions["log"];
  private readonly dataDir: string;
  private endpoint: PlatformPlaneOptions['endpoint'];
  private taskEndpoint?: string;
  private readonly taskDiscovery: boolean;
  private readonly taskWrites: boolean;
  private readonly taskInteractions: boolean;
  private taskInteractionsActive: boolean;
  private readonly taskExports: boolean;
  private taskExportsActive: boolean;
  private botDshEndpoint: string | undefined;
  /** True after a host registration was accepted; late endpoints then re-register. */
  private registered = false;
  private observation?: (health: UpgradeObservation['health']) => UpgradeObservation;
  private reportingObservation = false;
  private refreshRegistration = false;
  private domain?: FixedOwnerDomain;
  private claim?: FixedOwnerClaim;
  private bindings = new Map<string, LocalBinding>();
  private checkpoint?: WireControlPoll['fixedOwnerCheckpoint'];
  private checkpointTime = 0;
  private lastPollSuccessMono: number | undefined;
  private catalogRevision: number | undefined;
  private lastRebindAttemptMs = 0;
  private recoveringProvider: Promise<boolean> | undefined;
  private lastCatalogError: string | undefined;
  private lastPollError: string | undefined;
  get providerIdentity() { return this.verifiedProvider?.identity(); }
  get observedCatalogRevision() { return this.providerIdentity ? this.catalogRevision : undefined; }
  /** Monotonic age in ms since the last completed control-plane poll, or null when unavailable/stopped or before the first poll. */
  get controlPollAgeMs(): number | null {
    if (this.stopped || !this.available || this.authority.unavailable !== undefined || this.lastPollSuccessMono === undefined) return null;
    return Math.max(0, this.clock().monotonicMs - this.lastPollSuccessMono);
  }

  async observeCatalog(): Promise<void> {
    const provider = this.verifiedProvider;
    const identity = provider?.identity();
    if (!provider || !identity || identity.hostId !== this.hostId) return;
    const { observeDomainCatalog } = await import("./platform-domain-catalog.ts");
    const isTransient = (error: unknown) =>
      error instanceof Error
      && /^domain-catalog\/(?:blocked\/(?:(?:disk-changed|empty-artifact)(?:,(?:disk-changed|empty-artifact))*)|stale-observation)$/.test(error.message);
    const backoffs = [150, 300];
    let lastError: unknown;
    for (let attempt = 0; attempt <= backoffs.length; attempt++) {
      if (this.stopped) return;
      try {
        const { revision } = await observeDomainCatalog({
          root: identity.canonicalRoot,
          hostId: this.hostId,
          dataDir: this.dataDir,
          list: () => provider.list(),
          minimumRevision: this.catalogRevision,
        });
        if (provider.identity() !== identity) throw new Error("provider: stale catalog observation");
        // A fixed owner includes new desktop sessions in the same physical root.
        this.catalogRevision = revision;
        this.lastCatalogError = undefined;
        return;
      } catch (error) {
        lastError = error;
        if (attempt < backoffs.length && !this.stopped && provider.identity() === identity && isTransient(error)) {
          await new Promise((resolve) => setTimeout(resolve, backoffs[attempt]));
          continue;
        }
        break;
      }
    }
    this.lastCatalogError = lastError instanceof Error ? lastError.message : String(lastError);
    // Transient disk changes from active desktop sessions must NOT permanently
    // revoke the verified provider; keep the previous catalog revision intact.
    if (provider.identity() === identity && isTransient(lastError)) {
      this.logFn?.("warn", `platform domain catalog transient check deferred: ${this.lastCatalogError}`);
      throw lastError;
    }
    this.logFn?.("warn", `platform domain catalog failed (closing provider): ${this.lastCatalogError}`);
    provider.close();
    throw lastError;
  }

  async tryRecoverProvider(force = false): Promise<boolean> {
    if (this.stopped || this.providerIdentity !== undefined || !this.rebindProvider) return false;
    if (this.recoveringProvider) return this.recoveringProvider;
    const nowMono = this.clock().monotonicMs;
    if (!force && this.lastRebindAttemptMs > 0 && nowMono - this.lastRebindAttemptMs < 5_000) return false;
    this.lastRebindAttemptMs = nowMono;
    const work = (async () => {
      try {
        const candidate = await this.rebindProvider!();
        if (!candidate) return false;
        if (this.stopped) {
          candidate.close();
          return false;
        }
        const identity = candidate.identity();
        if (!identity || identity.hostId !== this.hostId) {
          candidate.close();
          return false;
        }
        let nextDomain: FixedOwnerDomain;
        let nextClaim: FixedOwnerClaim | undefined;
        try {
          nextDomain = new FixedOwnerDomain(identity.canonicalRoot);
          nextClaim = nextDomain.read();
          if (nextClaim) {
            if (nextClaim.hostId !== this.hostId || nextClaim.platformId !== this.platformId
              || nextClaim.authorityPath !== resolve(this.authority.filePath)) {
              candidate.close();
              return false;
            }
            if (nextDomain.floor(nextClaim) !== this.authority.commitGeneration) {
              candidate.close();
              return false;
            }
          }
        } catch {
          candidate.close();
          return false;
        }
        this.verifiedProvider = candidate;
        this.domain = nextDomain;
        this.claim = nextClaim;
        await this.observeCatalog().catch((error: unknown) => {
          this.logFn?.("warn", `platform catalog observation during provider recovery failed: ${error instanceof Error ? error.message : String(error)}`);
        });
        if (!this.stopped && this.registered && this.endpoint && this.catalogRevision !== undefined) {
          await this.registerHost().catch((error: unknown) => {
            this.logFn?.("warn", `platform host re-registration after provider recovery failed: ${error instanceof Error ? error.message : String(error)}`);
          });
        }
        this.logFn?.("info", "platform provider identity recovered");
        return this.providerIdentity !== undefined;
      } catch (error) {
        this.logFn?.("warn", `platform provider recovery attempt failed: ${error instanceof Error ? error.message : String(error)}`);
        return false;
      }
    })();
    this.recoveringProvider = work;
    try {
      return await work;
    } finally {
      if (this.recoveringProvider === work) this.recoveringProvider = undefined;
    }
  }

  businessAvailabilityDiagnostics(): PlatformBusinessAvailabilityDiagnostics {
    const coordinatedTest = this.hasCoordinatedTestAuthority();
    const healthy = this.healthy;
    let trustHalted = true;
    try { trustHalted = this.trust.isHalted(); } catch { trustHalted = true; }
    const stopped = this.stopped;
    const providerIdentity = !!this.providerIdentity;
    const domain = !!this.domain;
    const claim = !!this.claim;
    let policy: HostPolicySnapshot | null = null;
    try { policy = this.authority.current.policy; } catch { policy = null; }
    const checkpoint = this.checkpoint;
    let checkpointAgeMs: number | null = null;
    let checkpointFresh = false;
    if (checkpoint) {
      try {
        checkpointAgeMs = Math.max(0, this.clock().monotonicMs - this.checkpointTime);
        checkpointFresh = checkpointAgeMs < 60_000;
      } catch {
        checkpointAgeMs = null;
        checkpointFresh = false;
      }
    }
    const policyExclusive = !!policy && policy.mode === "exclusive";
    const policyDomainMatch = !!(policy && this.domain && policy.fixedOwnerDomainId === this.domain.domainId);
    const policyOwnerMatch = !!(policy && this.claim && policy.exclusiveOwnerAccountId === this.claim.ownerId);
    const checkpointDomainMatch = !!(checkpoint && this.domain && checkpoint.domainId === this.domain.domainId);
    const checkpointOwnerMatch = !!(checkpoint && this.claim && checkpoint.ownerId === this.claim.ownerId);
    let checkpointCursorMatch = false;
    let checkpointRevisionMatch = false;
    let floorMatch = false;
    try {
      checkpointCursorMatch = !!(checkpoint && checkpoint.controlCursor === this.authority.current.controlCursor);
      checkpointRevisionMatch = !!(checkpoint && policy && checkpoint.policyRevision === policy.policyRevision);
      floorMatch = !!(this.domain && this.claim && this.domain.floor(this.claim) === this.authority.commitGeneration);
    } catch {
      checkpointCursorMatch = false;
      checkpointRevisionMatch = false;
      floorMatch = false;
    }
    const available = this.businessAvailable;
    let reason = "ok";
    if (!available) {
      if (stopped) reason = "stopped";
      else if (!healthy) reason = "unhealthy";
      else if (trustHalted) reason = "trust-halted";
      else if (!providerIdentity) reason = "provider-missing";
      else if (!domain) reason = "domain-missing";
      else if (!policy) reason = "policy-missing";
      else if (!claim) reason = "claim-missing";
      else if (!checkpoint) reason = "checkpoint-missing";
      else if (!checkpointFresh) reason = "checkpoint-stale";
      else if (!policyExclusive) reason = "policy-mode-not-exclusive";
      else if (!policyDomainMatch) reason = "policy-domain-mismatch";
      else if (!policyOwnerMatch) reason = "policy-owner-mismatch";
      else if (!checkpointDomainMatch) reason = "checkpoint-domain-mismatch";
      else if (!checkpointOwnerMatch) reason = "checkpoint-owner-mismatch";
      else if (!checkpointCursorMatch) reason = "checkpoint-cursor-mismatch";
      else if (!checkpointRevisionMatch) reason = "checkpoint-revision-mismatch";
      else if (!floorMatch) reason = "domain-floor-mismatch";
      else reason = "unavailable";
    }
    return {
      available,
      reason,
      subConditions: {
        healthy,
        trustHalted,
        stopped,
        coordinatedTest,
        providerIdentity,
        domain,
        claim,
        policy: !!policy,
        policyExclusive,
        policyDomainMatch,
        policyOwnerMatch,
        checkpoint: !!checkpoint,
        checkpointFresh,
        checkpointAgeMs,
        checkpointDomainMatch,
        checkpointOwnerMatch,
        checkpointCursorMatch,
        checkpointRevisionMatch,
        floorMatch,
      },
      catalogRevision: this.observedCatalogRevision,
      lastCatalogError: this.lastCatalogError,
      lastPollError: this.lastPollError,
      controlLoop: {
        mode: this.controlWaitMs === undefined ? 'off' : this.quickPoll ? 'recovery' : 'normal',
        inFlight: this.polling,
        consecutiveFailures: this.pollFailures,
        retryInMs: this.retryAt === undefined ? null : Math.max(0, this.retryAt - this.clock().monotonicMs),
        lastRoundMs: this.lastRoundMs,
        lastRecoveryMs: this.lastRecoveryMs,
      },
      stream: this.control.streamDiagnostics,
      phoneBindingsCount: this.bindings.size,
    };
  }

  private hasCoordinatedTestAuthority(): boolean {
    try {
      if (!this.available || this.stopped || this.claim || this.domain) return false;
      this.sessions.assertCoordinated(false);
      return true;
    } catch { return false; }
  }

  /** Requires independently implemented domain-wide writer and binding authority. */
  protected hasDomainAuthority(): boolean {
    try {
      if (this.hasCoordinatedTestAuthority()) return true;
      const policy = this.authority.current.policy, checkpoint = this.checkpoint, claim = this.claim;
      return !!(this.providerIdentity && policy && claim && checkpoint && this.domain && !this.stopped &&
        this.clock().monotonicMs - this.checkpointTime < 60_000 &&
        policy.fixedOwnerDomainId === this.domain.domainId && policy.mode === 'exclusive' &&
        policy.exclusiveOwnerAccountId === claim.ownerId && checkpoint.domainId === this.domain.domainId &&
        checkpoint.ownerId === claim.ownerId && checkpoint.controlCursor === this.authority.current.controlCursor &&
        checkpoint.policyRevision === policy.policyRevision && this.domain.floor(claim) === this.authority.commitGeneration);
    } catch { return false; }
  }

  protected claimProposal(proposal: HostPolicySnapshot | undefined, operationId: string): boolean {
    try {
      // No verifiable signed target snapshot means there is nothing to claim; the
      // control client classifies that delivery as revision/conflict, never applied.
      if (!proposal) return false;
      if (!this.healthy || this.stopped || !this.providerIdentity || !this.domain || this.catalogRevision === undefined ||
        proposal.fixedOwnerDomainId !== this.domain.domainId || proposal.mode !== 'exclusive' || !proposal.exclusiveOwnerAccountId) return false;
      if (!this.claim && this.authority.current.policy !== null) return false;
      const expected = { hostId: this.hostId, platformId: this.platformId, ownerId: proposal.exclusiveOwnerAccountId,
        operationId, authorityPath: resolve(this.authority.filePath) };
      this.domain.claim(expected);
      this.claim = expected;
      return true;
    } catch { return false; }
  }
  private readonly verify: PlatformVerify;
  private readonly clock: () => PlatformClockSample;
  private readonly now: () => number;
  private bootSample: PlatformClockSample;
  private controlTimer: ReturnType<typeof setTimeout> | undefined;
  private controlWaitMs: number | undefined;
  private quickPoll = true;
  private pollFailures = 0;
  private retryAt: number | undefined;
  private wakeAfter = 0;
  private recoveryStarted: number | undefined;
  private lastRoundMs: number | null = null;
  private lastRecoveryMs: number | null = null;
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  private nasReportTimer: ReturnType<typeof setTimeout> | undefined;
  private polling = false;
  private refreshing = false;
  private stopped = false;
  /** In-flight platform work (poll round / refresh round) tracked for the stop drain. */
  private busy = 0;
  private idleWaiters: Array<() => void> = [];
  /** True only after `start()` fully succeeded; fail-closed until then. */
  private healthy = false;

  constructor(options: PlatformPlaneOptions) {
    this.taskDiscovery = options.taskDiscovery === true;
    this.taskWrites = options.taskWrites === true;
    this.taskInteractions = options.taskInteractions === true;
    this.taskInteractionsActive = this.taskInteractions;
    this.taskExports = options.taskExports === true;
    this.taskExportsActive = this.taskExports;
    this.hostId = options.hostId;
    this.hostName = options.hostName;
    this.dshVersion = options.dshVersion;
    this.bridgeVersion = options.bridgeVersion;
    this.origin = options.origin;
    this.origin_ = options.origin;
    this.platformId = options.platformId;
    this.now = options.now ?? Date.now;
    this.clock = options.clock ?? (() => ({ bootId: `boot-${process.pid}`, monotonicMs: Math.round(performance.now()), wallClockMs: this.now() }));
    this.bootSample = this.clock();
    this.verify = options.verify ?? verifyEd25519;
    this.verifiedProvider = options.provider;
    this.rebindProvider = options.rebindProvider;
    this.logFn = options.log;
    this.dataDir = options.dataDir;
    this.endpoint = options.endpoint;
    const identity = this.providerIdentity;
    if (identity && identity.hostId === this.hostId) this.domain = new FixedOwnerDomain(identity.canonicalRoot);
    this.ownsTransports = options.transport === undefined;
    this.transport = options.transport ?? createNodePlatformTransport({ baseUrl: options.origin, origin: options.origin });
    this.shortRequestTransport = options.transport ?? createNodePlatformTransport({ baseUrl: options.origin, origin: options.origin, timeoutMs: 5_000 });

    this.trust = new PlatformTrustStore({
      filePath: `${options.dataDir}/platform-trust.json`,
      origin: options.origin,
      platformId: options.platformId,
    });
    this.authority = new AuthorityStore({
      filePath: `${options.dataDir}/platform-authority.json`,
      reserveGeneration: (previous, next) => {
        if (this.claim && this.domain) {
          const floor = this.domain.floor(this.claim);
          if (floor !== previous && floor !== 0) throw new Error('fixed-owner: authority generation mismatch');
          this.domain.advance(this.claim, floor, next);
        }
      },
      hostId: options.hostId,
      now: this.now,
    });
    this.sessions = new PlatformSessionService({
      authority: this.authority,
      ...(options.coordinatedTest === undefined ? {} : options.coordinatedTest),
      requestShareReceipt: (input) => this.control.requestShareReceipt(input),
      receiptVerification: () => this.control.shareReceiptVerification(),
      ...(options.onRecipientRetired === undefined ? {} : { onRecipientRetired: options.onRecipientRetired }),
      now: this.now,
    });
    this.hostSigner = ed25519SignerFromIdentity(options.hostIdentity);
    this.admission = new PlatformAdmissionGate({
      authority: this.authority,
      hostId: options.hostId,
      time: () => this.time(),
      halted: () => this.trust.isHalted(),
      // Identity and catalog observations alone cannot authorize
      // business admission. A running control loop is NOT evidence of A-05.
      verified: () => this.hasDomainAuthority(),
      // C-01: an accepted connection is re-authorized against the CURRENT
      // platform binding on every request/publication, so a revoked, re-bound or
      // superseded binding stops acting immediately. Same provider as the
      // handshake; absent one the resolver yields nothing and every recheck
      // fails closed.
      resolveBinding: (bindingId) => this.resolvePlatformBinding(bindingId),
      sharedVerified: () => this.hasCoordinatedTestAuthority(),
      leaseCurrent: (lease) => {
        const keyset = this.trust.keyset;
        return !!keyset && verifyPlatformSigned(lease, { purpose: 'business-lease', issuer: this.platformId,
          audience: { kind: 'host', hostId: this.hostId }, keyset, time: this.time(), verify: this.verify }).ok;
      },
      botDsh: {
        hostPublicKey: this.hostSigner.publicKey,
        taskLeaseValid: (lease,time) => {
          const keyset = this.trust.keyset;
          const payload = keyset && verifyBotTaskLease(lease,{hostId:this.hostId,issuer:this.platformId,keyset,time,verify:this.verify});
          return !!payload && !!this.taskEndpoint && payload.tailnetEndpoint === this.taskEndpoint
            && !!this.endpoint && payload.tlsSpkiSha256B64 === Buffer.from(this.endpoint.tlsSpkiSha256B64,"base64").toString("base64url")
            && (payload.purpose === "discover"
              ? this.taskDiscovery && payload.requestedCaps.every(m => m === "task/discover")
              : payload.purpose === "task" && payload.requestedCaps.length === 1
                && ((this.taskInteractionsActive && payload.requestedCaps[0] === "task/pending")
                  || (this.taskExportsActive && taskExportMethods.some(m => m === payload.requestedCaps[0]))
                  || (this.taskWrites && taskCommandMethods.some(m => m === payload.requestedCaps[0]))));
        },
        configMandatory: options.dispatchConfigMandatory === true,
        leaseError: (lease, time) => {
          if (this.taskDiscovery || this.taskWrites || this.taskInteractions || this.taskExports) return "permission/denied";
          const keyset = this.trust.keyset;
          if (!keyset) return "authority/unavailable";
          const checked = verifyPlatformSigned(lease, { purpose: "bot-dsh-lease", issuer: this.platformId,
            audience: { kind: "host", hostId: this.hostId }, keyset, time, verify: this.verify });
          if (checked.ok) return undefined;
          if (checked.error === "auth/unknown-kid") this.refreshKeysetSoon();
          return checked.error;
        },
        configLeaseError: (lease, time) => {
          if (this.taskDiscovery || this.taskWrites || this.taskInteractions || this.taskExports) return "permission/denied";
          const keyset = this.trust.keyset;
          if (!keyset) return "authority/unavailable";
          const checked = verifyPlatformSigned(lease, { purpose: "bot-dsh-config-lease", issuer: this.platformId,
            audience: { kind: "host", hostId: this.hostId }, keyset, time, verify: this.verify });
          if (checked.ok) return undefined;
          if (checked.error === "auth/unknown-kid") this.refreshKeysetSoon();
          return checked.error;
        },
      },
    });
    this.control = new PlatformControlClient({
      hostId: options.hostId,
      transport: this.transport,
      nasTransport: this.shortRequestTransport,
      signer: this.hostSigner,
      authority: this.authority,
      sessions: this.sessions,
      trust: this.trust,
      time: () => this.time(),
      verify: this.verify,
      // Fail-closed: without a verified durable provider a mode change is
      // blocked, not applied.
      canApplyMode: (proposal, id) => this.claimProposal(proposal, id),
    });
  }

  createPushReporter(
    readyRegistrations: () => ReadonlySet<string>,
    pendingCurrent: (pendingId: string) => boolean,
    readyAccounts: () => ReadonlySet<string> = () => new Set(),
  ): BridgePushReporter {
    return new BridgePushReporter({ hostId: this.hostId, signer: this.hostSigner, transport: this.shortRequestTransport, now: this.now, pendingCurrent,
      currentPolicyRevision: () => this.currentBusinessPolicy()?.policy.policyRevision ?? null,
      authorize: (event, recipients, accountRecipients) =>
        this.authorizePush(event.sessionId, recipients, readyRegistrations(), accountRecipients, readyAccounts()) });
  }

  environmentChannel(): import('./platform-environments.ts').EnvironmentChannel {
    return { transport: this.shortRequestTransport, signer: this.hostSigner, authority: () => {
      const policy = this.currentBusinessPolicy()?.policy;
      const keyset = this.trust.keyset;
      if (!policy || !keyset || policy.hostId !== this.hostId || !this.claim || policy.mode !== 'exclusive'
        || !this.domain || policy.fixedOwnerDomainId !== this.domain.domainId
        || policy.exclusiveOwnerAccountId !== this.claim.ownerId) return;
      const member = policy.members.find(m => m.accountId === policy.exclusiveOwnerAccountId);
      if (member?.status !== 'enabled') return;
      return { issuer: this.platformId, hostId: this.hostId, accountId: member.accountId, hostEpoch: policy.hostEpoch,
        grantEpoch: member.membershipEpoch, policyRevision: policy.policyRevision, keyset, time: this.time(), verify: this.verify };
    } };
  }

  private currentBusinessPolicy(): { policy: HostPolicySnapshot; checkedAt: number } | null {
    if (this.stopped || !this.businessAvailable || this.authority.unavailable !== undefined) return null;
    const policy = this.authority.effectivePolicy();
    const time = this.time();
    if (!policy || policy.hostStatus !== "enabled" || policy.hostApproval !== "approved" || !time.trusted
      || time.now < policy.issuedAt || time.now >= policy.expiresAt) return null;
    return { policy, checkedAt: time.now };
  }

  /**
   * Host skill channel. `library` is personal library mode: Bridge registers no provider there, so Bot v1 prompts
   * cannot reach a managed entry through it and `botHostGrants` no longer closes the channel. Every request then also
   * carries the library header, and the `library` methods are served only by a Gateway that echoes it.
   */
  skillChannel(options: { library?: boolean } = {}): Pick<SkillConsumerOptions, 'targetId' | 'kind' | 'trust' | 'request' | 'authority' | 'capabilities'>
    & { upload: SkillUploadRequest; library: SkillLibraryRequest; health?(report: SkillLibraryHealthReport): Promise<unknown>; accountId(): string | undefined } {
    const hostId = this.hostId;
    const libraryMode = options.library === true;
    const owner = () => {
      const policy = this.currentBusinessPolicy()?.policy;
      // Bot v1 prompts arrive as user messages. This registry cannot distinguish their origin.
      if (!policy || policy.hostId !== hostId || policy.mode !== 'exclusive' || !this.claim || (!libraryMode && policy.botHostGrants?.length)
        || policy.exclusiveOwnerAccountId !== this.claim.ownerId) return;
      const member = policy.members.find(m => m.accountId === policy.exclusiveOwnerAccountId);
      if (member?.status === 'enabled') return { accountId: member.accountId,
        grantEpoch: member.membershipEpoch, policyRevision: policy.policyRevision };
    };
    const signed = async (path: string, payload: unknown) => {
      const current = owner()!;
      const unchanged = () => {
        const next = owner();
        return next && current.accountId === next.accountId && current.grantEpoch === next.grantEpoch
          && current.policyRevision === next.policyRevision;
      };
      const request = await signPlatformRequest(this.shortRequestTransport, this.hostSigner, {
        method: 'POST', path, payload, identity: { hostId, deviceId: null, publicKey: null, registrationId: null },
        resources: { platformId: this.platformId, time: () => this.time() },
      });
      if (!unchanged()) throw new Error('skill: authority changed');
      const headers = libraryMode ? { ...request.headers, [SKILL_LIBRARY_HEADER]: CAP_SKILL_LIBRARY_V1 } : request.headers;
      const response = await this.shortRequestTransport.send({ method: 'POST', path, ...request, headers });
      if (!unchanged()) throw new Error('skill: request unavailable');
      return response;
    };
    const send = async (method: SkillMethod, data: unknown, methods: readonly SkillMethod[], statuses: readonly SkillMethod[]) => {
      const current = owner();
      const payload = parseSkillRequest('host', method, data);
      if (!current || !methods.includes(method) || !payload
        || ('targetId' in payload && payload.targetId !== hostId) || ('method' in payload && !statuses.includes(payload.method))) {
        throw new Error('skill: request denied');
      }
      const response = await signed(`/api/v1/bridge/resources/skills/${method}`, payload);
      if (response.status !== 200 || response.headers['x-cetus-resources'] !== CAP_RESOURCES_V1) {
        // Only a negotiated Gateway answer may carry a code. Everything else is transient.
        let code: unknown;
        try { code = response.headers['x-cetus-resources'] === CAP_RESOURCES_V1 ? response.json<{ error?: unknown }>().error : undefined; } catch { /* transient */ }
        throw Object.assign(new Error('skill: request unavailable'), typeof code === 'string' ? { code } : {});
      }
      return response.json();
    };
    const library: SkillLibraryRequest = async (method, data) => {
      const payload = parseSkillRequest('library', method, data);
      if (!libraryMode || !owner() || !payload) throw new Error('skill: request denied');
      let response: Awaited<ReturnType<typeof signed>>;
      try { response = await signed(`/api/v1/bridge/resources/skills/library/${method}`, payload); } catch (error) {
        // A Gateway without library mode rejects the unknown path already at the challenge, without the resources header.
        const { challengeStatus: status, challengeResources: negotiated } = (error ?? {}) as { challengeStatus?: unknown; challengeResources?: unknown };
        if (typeof status === 'number' && status >= 400 && status < 500 && status !== 429 && negotiated !== true) {
          throw Object.assign(new Error('skill: library unsupported'), { unsupported: true });
        }
        throw error;
      }
      const echoed = response.headers[SKILL_LIBRARY_HEADER] === CAP_SKILL_LIBRARY_V1;
      if (echoed && response.status === 200) return response.json();
      if (echoed) {
        let code: unknown;
        try { code = response.json<{ error?: unknown }>().error; } catch { /* transient */ }
        throw Object.assign(new Error('skill: library request refused'), typeof code === 'string' ? { code } : {});
      }
      // A Gateway without library mode answers the unknown path without the header. Server errors stay transient.
      if (response.status >= 500 || response.status === 429) throw new Error('skill: request unavailable');
      throw Object.assign(new Error('skill: library unsupported'), { unsupported: true });
    };
    return {
      kind: 'host', targetId: hostId,
      capabilities: () => owner() ? [CAP_RESOURCES_V1] : [],
      authority: target => {
        const current = owner();
        if (current && target.targetKind === 'host' && target.targetId === hostId && target.accountId === current.accountId) {
          return { grantEpoch: current.grantEpoch, policyRevision: current.policyRevision };
        }
      },
      trust: () => {
        const keyset = this.trust.keyset;
        if (!keyset || !owner()) throw new Error('skill: authority unavailable');
        return { issuer: this.platformId, keyset, time: this.time(), verify: this.verify };
      },
      request: (method, data) => send(method, data, ['plan', 'download', 'report', 'status'], ['report']),
      // Local edits: the same host identity and checks, limited to the upload methods and their status.
      upload: (method, data) => send(method, data, ['begin', 'upload', 'candidate', 'status'], ['begin', 'upload', 'candidate']),
      library,
      ...(libraryMode ? { health: (report: SkillLibraryHealthReport) => library('health', report) } : {}),
      accountId: () => owner()?.accountId,
    };
  }

  private authorizePush(
    sessionId: string,
    recipients: readonly PushRecipient[],
    online: ReadonlySet<string>,
    accountRecipients?: readonly { accountId: string }[],
    onlineAccounts: ReadonlySet<string> = new Set(),
  ): LocalPushAuthorization | null {
    const current = this.currentBusinessPolicy();
    if (!current) return null;
    const { policy, checkedAt } = current;
    const allAccountIds = [...new Set([
      ...recipients.map(recipient => recipient.accountId),
      ...(accountRecipients ?? []).map(recipient => recipient.accountId),
    ])];
    const access = this.sessions.pushAccess(policy, sessionId, allAccountIds);
    if (!access) return null;
    const subscriptionIds = recipients.filter(({ accountId, registrationId }) => {
      if (online.has(registrationId) || !access.accounts.has(accountId)) return false;
      const subject = policy.subjectEpochs.find(row => row.accountId === accountId && row.registrationId === registrationId);
      const member = policy.members.find(row => row.accountId === accountId);
      const grant = policy.phoneGrants.find(row => row.accountId === accountId && row.registrationId === registrationId && row.deviceId === subject?.deviceId);
      return subject?.accountStatus === "active" && subject.registrationStatus === "enabled" && subject.registrationApproval === "approved"
        && subject.authEpoch.host === policy.hostEpoch && member?.status === "enabled" && subject.authEpoch.membership === member.membershipEpoch
        && grant?.status === "enabled" && subject.authEpoch.grant === grant.grantEpoch;
    }).map(recipient => recipient.subscriptionId).sort();
    const accountAuthorizations = accountRecipients === undefined ? undefined
      : accountRecipients.filter(({ accountId }) => {
        if (!access.accounts.has(accountId)) return false;
        if (policy.mode === "exclusive" && policy.exclusiveOwnerAccountId !== accountId) return false;
        const member = policy.members.find(row => row.accountId === accountId);
        return member?.status === "enabled";
      }).map(({ accountId }) => ({ accountId, online: onlineAccounts.has(accountId) }))
        .sort((a, b) => a.accountId.localeCompare(b.accountId));
    return {
      checkedAt, policyRevision: policy.policyRevision, policyExpiresAt: policy.expiresAt,
      aclRevision: access.aclRevision, subscriptionIds,
      ...(accountAuthorizations !== undefined ? { accountAuthorizations } : {}),
    };
  }

  /** Load durable state and, on first boot, bootstrap trust from the origin. */
  async start(options: { registerHost?: boolean } = {}): Promise<void> {
    this.healthy = false;
    this.refreshRegistration = options.registerHost !== false;
    await this.observeCatalog().catch((error: unknown) => {
      this.logFn?.("warn", `platform initial catalog observation failed: ${error instanceof Error ? error.message : String(error)}`);
    });
    this.trust.load();
    this.claim = this.domain?.read();
    if (this.claim && (this.claim.hostId !== this.hostId || this.claim.platformId !== this.platformId ||
      this.claim.authorityPath !== resolve(this.authority.filePath))) throw new Error('fixed-owner: authority location mismatch');
    this.authority.load({ freshOk: !this.claim });
    if (this.claim && this.domain?.floor(this.claim) !== this.authority.commitGeneration) throw new Error('fixed-owner: authority generation mismatch');
    if (this.trust.keyset === null) {
      await this.bootstrapKeyset();
    }
    await this.refreshTime().catch(() => undefined);
    if (this.refreshRegistration) {
      await this.registerHost().catch(() => undefined);
    }
    this.healthy = true;
  }

  /**
   * Whether the *control loop machinery* is usable: trust chain loaded/healthy
   * and durable authority loaded. This does NOT mean A-05 is satisfied — it only
   * means the poll loop can run. Never treat it as authorization.
   */
  get available(): boolean {
    return this.healthy && !this.trust.isHalted();
  }

  /**
   * Whether business admission may be granted. Requires BOTH the control
   * machinery to be healthy AND an explicit test-only verified durable provider.
   * In production there is no such provider, so this is always `false` — the
   * mobile/v3 business path stays disabled until A-05 is genuinely verified.
   */
  get businessAvailable(): boolean {
    return this.available && this.hasDomainAuthority();
  }

  private async bootstrapKeyset(): Promise<void> {
    const response = await this.transport.send({
      method: "GET",
      path: "/api/v1/trust/keys",
      headers: {},
    });
    if (response.status !== 200) throw new Error(`platform: keyset fetch failed (${response.status})`);
    const result = this.trust.bootstrap(response.json(), this.verify);
    if (!result.ok) throw new Error(`platform: trust bootstrap failed (${result.error})`);
  }

  /** Perform an online signed-time exchange and persist the resulting anchor. */
  async refreshTime(): Promise<PlatformTime> {
    const request: PlatformTimeRequest = {
      schemaVersion: 1,
      challengeId: `ch_${b64(16)}`,
      nonce: b64(32),
      origin: this.origin_,
      audience: { kind: "platform", platformId: this.platformId } as PlatformAudience,
    };
    const started = this.clock();
    const body = platformCanonicalJson(request);
    const response = await this.transport.send({
      method: "POST",
      path: PLATFORM_TIME_PATH,
      headers: { "content-type": "application/json" },
      body,
    });
    const received = this.clock();
    if (response.status !== 200) throw new Error(`platform: time fetch failed (${response.status})`);
    const keyset = this.trust.keyset;
    if (keyset === null) throw new Error("platform: no trusted keyset");
    const verified = verifyPlatformTimeResponse(response.json(), {
      keyset,
      issuer: this.platformId,
      expected: request,
      consumedChallengeIds: [],
      transport: { authenticatedHttps: true, origin: this.origin_, redirected: false },
      started,
      received,
      lastTrustedNow: this.trust.state.lastTrustedNow,
      verify: this.verify,
    });
    if (!verified.ok) throw new Error(`platform: time verify failed (${verified.error})`);
    this.bootSample = started;
    this.trust.recordTrustedTime(verified.value.anchor, verified.value.time.lastTrustedNow);
    return verified.value.time;
  }

  private isRegistrationRejected400(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    const candidate = error as { status?: unknown; code?: unknown; message?: unknown };
    if (candidate.status === 400) return true;
    if (candidate.code === "request/invalid" || candidate.code === "protocol/args-invalid") return true;
    return typeof candidate.message === "string" && /^control: host registration failed \(400\)(?:\s|$)/.test(candidate.message);
  }

  async registerHost(): Promise<{ approval: string; hostId: string }> {
    const domainId = this.domain && this.providerIdentity && this.catalogRevision !== undefined
      ? this.domain.domainId
      : this.hasCoordinatedTestAuthority()
        ? createHash("sha256").update("phase-d-fixture\0" + this.hostId).digest("hex")
        : undefined;
    const buildRequest = (includeOptional: boolean) => {
      const botTaskCapabilities = [
        ...(this.taskDiscovery ? ["task/discover" as const] : []),
        ...(this.taskWrites ? taskCommandMethods : []),
        ...(includeOptional && this.taskInteractions ? ["task/pending" as const] : []),
        ...(includeOptional && this.taskExports ? taskExportMethods : []),
      ];
      const includeTask = Boolean(this.taskEndpoint) && botTaskCapabilities.length > 0;
      return {
        displayName: this.hostName,
        description: "DSH Mobile bridge",
        // The fixed-owner domain and mobile endpoint are sent together.
        ...(domainId && this.endpoint ? {
          fixedOwnerDomainId: domainId,
          endpoint: this.endpoint,
          ...(includeTask ? { botTaskEndpoint: this.taskEndpoint, botTaskCapabilities } : {}),
          ...(this.botDshEndpoint ? { botDshEndpoint: this.botDshEndpoint } : {}),
        } : {}),
        osVersion: process.platform,
        dshVersion: this.dshVersion,
        bridgeVersion: this.bridgeVersion,
      };
    };
    // Optional read methods (BOT_TASK_OPTIONAL_METHODS) are advertised together; an old Gateway that
    // rejects any of them with HTTP 400 gets one retry without all of them.
    const advertisingOptional = Boolean(domainId && this.endpoint && this.taskEndpoint && (this.taskInteractions || this.taskExports));
    let result: { approval: string; hostId: string };
    try {
      result = await this.control.registerHost(buildRequest(advertisingOptional));
      if (advertisingOptional) {
        this.taskInteractionsActive = this.taskInteractions;
        this.taskExportsActive = this.taskExports;
      }
    } catch (error) {
      if (!advertisingOptional || !this.isRegistrationRejected400(error)) throw error;
      this.logFn?.("warn", "platform gateway rejected optional task capabilities; retrying host registration without " + BOT_TASK_OPTIONAL_METHODS.join(", "));
      result = await this.control.registerHost(buildRequest(false));
      this.taskInteractionsActive = false;
      this.taskExportsActive = false;
    }
    this.registered = true;
    // Registration invalidates the previous process's sample, including on a periodic refresh.
    void this.reportObservation();
    return result;
  }

  /**
   * Report the business endpoint once `transport.start()` has bound a listener
   * (the WS URL only exists after the plane is constructed). The endpoint is
   * held for the next registration; when a fixed-owner host is already
   * registered, its registration is replayed with `fixedOwnerDomainId` +
   * `endpoint` so the gateway can report the fixed domain.
   */
  async reportBusinessEndpoint(endpoint: { socketUrl: string; tlsSpkiSha256B64: string; iroh?: IrohEndpointDescriptor }, botDshEndpoint?: string): Promise<void> {
    const valid = parseBusinessEndpoint(endpoint);
    if (!valid) throw new Error("platform: invalid business endpoint");
    const botEndpoint = parseBotDshEndpoint(botDshEndpoint);
    this.endpoint = valid;
    this.botDshEndpoint = botEndpoint ?? undefined;
    this.taskEndpoint = botEndpoint && (this.taskDiscovery || this.taskWrites || this.taskInteractions || this.taskExports) ? new URL(botEndpoint).origin + BOT_TASK_PATH : undefined;
    if (this.registered && ((this.domain && this.providerIdentity && this.catalogRevision !== undefined) || this.hasCoordinatedTestAuthority())) {
      await this.registerHost();
    }
  }

  startObservations(snapshot: (health: UpgradeObservation['health']) => UpgradeObservation): void {
    this.observation = snapshot;
    void this.reportObservation();
  }

  /** Independent of both control transports. Older platforms reject this path at challenge time. */
  async reportObservation(): Promise<void> {
    const snapshot = this.observation;
    if (!snapshot || this.stopped || !this.registered || this.reportingObservation || this.trust.isHalted()) return;
    this.reportingObservation = true;
    await this.track(async () => {
      try {
        const health = !this.available || this.authority.unavailable !== undefined ? 'unhealthy'
          : this.lastPollError || !this.currentBusinessPolicy() ? 'degraded' : 'healthy';
        const payload = parseUpgradeObservation(snapshot(health), 'bridge');
        if (!payload) return;
        const path = PLATFORM_BRIDGE_OBSERVATION_PATH;
        const proof = await signPlatformRequest(this.shortRequestTransport, this.hostSigner, {
          method: 'POST', path, payload,
          identity: { hostId: this.hostId, deviceId: null, publicKey: null, registrationId: null },
          hostControl: { platformId: this.platformId, time: () => this.time() },
        });
        if (!this.stopped && !this.trust.isHalted()) await this.shortRequestTransport.send({ method: 'POST', path, ...proof });
      } catch { /* Optional telemetry. Sample current state again on the next tick. */ }
      finally { this.reportingObservation = false; }
    });
  }

  /** The trusted-time value used by every decision at call time. */
  time(): PlatformTime {
    const anchor = this.trust.state.timeAnchor;
    const lastTrustedNow = this.trust.state.lastTrustedNow;
    if (anchor === null) {
      return { now: Math.max(this.now(), lastTrustedNow), lastTrustedNow, trusted: false };
    }
    const sample: PlatformClockSample = this.clock();
    const advanced = advancePlatformTime(anchor, sample, lastTrustedNow);
    if (!advanced.ok) {
      return { now: Math.max(sample.wallClockMs, lastTrustedNow), lastTrustedNow, trusted: false };
    }
    return advanced.value.time;
  }

  /**
   * Platform-scoped binding resolution — the ONLY binding source for mobile/v3
   * (handshake AND live re-authorization). Absent an explicit verified provider
   * this resolves nothing, so a legacy `store.devices`/`bindings` entry can never
   * become platform trust.
   */
  protected resolvePlatformBinding(bindingId: string): LocalBinding | undefined {
    return this.hasDomainAuthority() && this.clock().monotonicMs - this.checkpointTime < 60_000
      ? this.bindings.get(bindingId) : undefined;
  }

  /** A fresh proof transcript on the independent Bot socket. Bind refusal is offered only to task writers that can decide. */
  createBotDshHandshake(tasks = false, bindRefusal = false, expectedRoute?: "ordinary" | "personal"): BotDshHandshake {
    return new BotDshHandshake(this.admission, this.hostSigner, tasks, this.taskWrites, bindRefusal && this.taskWrites, expectedRoute);
  }

  /** Shared handshake deps for both legacy v3 and iroh v4 1-RTT auth/renewal. */
  handshakeDeps(): PlatformHandshakeDeps {
    const resolveBinding: BindingResolver = (bindingId) => this.resolvePlatformBinding(bindingId);
    return {
      hostId: this.hostId,
      hostSigner: this.hostSigner,
      trust: this.trust,
      authority: this.authority,
      resolveBinding,
      time: () => this.time(),
      verify: this.verify,
      origin: this.origin,
      now: this.now,
      sharedVerified: () => this.hasCoordinatedTestAuthority(),
      onUnknownKid: () => this.refreshKeysetSoon(),
    };
  }

  /** A fresh handshake session for one mobile/v3 connection. */
  createHandshakeSession(): PlatformHandshakeSession {
    return new PlatformHandshakeSession(this.handshakeDeps(), this.origin);
  }

  /** One poll → reconcile outstanding ACKs → apply/commit/ACK deliveries. */
  async pollOnce(waitMs = 0): Promise<WireControlPoll> {
    const poll = await this.control.poll(
      this.authority.current.controlCursor,
      this.control.pendingReconciliations(),
      waitMs,
    );
    // C-03: a host-wide stop forbids STARTING new durable publishes/ACKs. Work
    // already inside one commit/ACK completes (authority is fsynced per commit,
    // so it is never lost), but nothing new begins after stopAdmission().
    if (this.stopped) return poll;
    if (!this.providerIdentity && this.rebindProvider) {
      await this.tryRecoverProvider().catch(() => false);
    }
    this.control.observeRestriction(poll);
    // Preserve the preceding roster while applying unrelated restrictions. Live
    // admission independently checks the committed policy, including every grant.
    // The checkpoint is the per-poll authority watermark used by admission. A
    // malformed value fails the whole round (control-loop backoff) and marks the
    // plane unhealthy instead of being stored half-parsed.
    const checkpoint = parseFixedOwnerCheckpoint(poll.fixedOwnerCheckpoint);
    if (checkpoint === false) {
      this.healthy = false;
      throw new Error("platform: invalid fixed-owner checkpoint");
    }
    // Finalize any lost-ACK results the center now holds (by ORIGINAL id).
    for (const entry of poll.reconciliation ?? []) {
      if (this.stopped) return poll;
      await this.control.acceptReconciled(entry, poll.deliveries.length === 0);
    }
    for (const delivery of poll.deliveries) {
      if (this.stopped) return poll;
      await this.control.applyAndAck(delivery);
    }
    this.checkpoint = checkpoint;
    const pollMono = this.clock().monotonicMs;
    this.checkpointTime = pollMono;
    this.lastPollSuccessMono = pollMono;
    this.lastPollError = undefined;
    const policy = this.authority.current.policy;
    const bindings = new Map<string, LocalBinding>();
    if (policy && this.hasDomainAuthority() && Array.isArray(poll.phoneBindings)) {
      for (const raw of poll.phoneBindings) {
        const phone = parsePhoneBinding(raw);
        if (!phone || (this.claim && phone.accountId !== this.claim.ownerId)) continue;
        const grant = policy.phoneGrants.find(g => g.registrationId === phone.registrationId && g.accountId === phone.accountId &&
          g.deviceId === phone.deviceId && g.status === 'enabled');
        if (!grant) continue;
        const key = Buffer.from(phone.publicKey, 'base64url');
        bindings.set(phone.bindingId, {bindingId:phone.bindingId, deviceId:phone.deviceId, devicePublicKey:phone.publicKey,
          deviceKeyFingerprint:createHash('sha256').update(key).digest('hex'), certificateExpiresAt:policy.expiresAt,
          accountId: phone.accountId, registrationId: phone.registrationId });
      }
    }
    this.bindings = bindings;
    if (!this.stopped && policy?.mode === 'shared' && this.hasCoordinatedTestAuthority()) {
      // Metadata reports are short-lived at the centre. A failed report must not
      // undo a committed policy, and the next poll will refresh it.
      await this.control.reportUnassigned().catch(() => undefined);
    }
    return poll;
  }

  /** Track an in-flight platform round so `stop()` can drain it. */
  private track<T>(work: () => Promise<T>): Promise<T> {
    this.busy += 1;
    return work().finally(() => {
      this.busy -= 1;
      if (this.busy === 0) {
        for (const waiter of this.idleWaiters.splice(0)) waiter();
      }
    });
  }

  /** Bounded wait until every tracked platform round finished. */
  async drain(): Promise<void> {
    if (this.busy === 0) return;
    await new Promise<void>((resolve) => this.idleWaiters.push(resolve));
  }

  /** The first round shares the loop's single-flight and shutdown fences. */
  async startControlLoop(options: { waitMs?: number } = {}): Promise<void> {
    if (this.controlWaitMs !== undefined || this.stopped) return;
    this.controlWaitMs = Math.min(Math.max(options.waitMs ?? 25_000, 0), 25_000);
    await this.runControlPoll();
  }

  /** A stale mobile upgrade may shorten network backoff, never a server cooldown or an in-flight round. */
  wakeControlLoop(): void {
    if (this.stopped || this.polling || this.controlTimer === undefined) return;
    const now = this.clock().monotonicMs;
    if (now < this.wakeAfter) return;
    this.wakeAfter = now + 5_000;
    clearTimeout(this.controlTimer);
    this.quickPoll = true;
    void this.runControlPoll();
  }

  private async runControlPoll(): Promise<void> {
    if (this.stopped || this.polling || this.controlWaitMs === undefined) return;
    this.controlTimer = undefined;
    this.retryAt = undefined;
    this.polling = true;
    const started = this.clock().monotonicMs;
    const waitMs = this.quickPoll ? 0 : this.controlWaitMs;
    let delay = 0;
    try {
      const round = await this.track(() => this.pollOnce(waitMs));
      if (this.stopped) return;
      this.quickPoll = false;
      this.pollFailures = 0;
      this.lastPollError = undefined;
      if (this.recoveryStarted !== undefined) {
        this.lastRecoveryMs = Math.max(0, this.clock().monotonicMs - this.recoveryStarted);
        this.recoveryStarted = undefined;
      }
      if (!round.deliveries.length && (round.reconciliation?.length || round.restrictionPendingRevision != null)) delay = 1_000;
    } catch (error) {
      if (this.stopped) return;
      const now = this.clock().monotonicMs;
      const failure = pollFailure(error);
      this.quickPoll = true;
      this.recoveryStarted ??= now;
      const failures = this.pollFailures++;
      const base = failure.slow ? Math.min(30_000, 5_000 * 2 ** Math.min(failures, 3))
        : [1_000, 2_000, 3_000][failures] ?? 5_000;
      delay = Math.min(2_147_483_647, Math.max(failure.retryAfterMs, base) + Math.floor(Math.random() * 250));
      if (failure.slow || failure.retryAfterMs) this.wakeAfter = Math.max(this.wakeAfter, now + delay);
      if (failure.code !== this.lastPollError) {
        this.lastPollError = failure.code;
        this.logFn?.('warn', `platform control poll failed: ${failure.code}`);
      }
    } finally {
      this.polling = false;
      this.lastRoundMs = Math.max(0, this.clock().monotonicMs - started);
    }
    if (this.stopped) return;
    if (delay) this.retryAt = this.clock().monotonicMs + delay;
    this.controlTimer = setTimeout(() => void this.runControlPoll(), delay);
    this.controlTimer.unref?.();
  }

  /**
   * Bounded periodic refresh of the signing keyset and the trusted-time anchor.
   *
   * Both are time-limited: the trusted time anchor goes stale within the
   * protocol round-trip bound, and the keyset is rotated on a schedule with a
   * pre-publish window. Without a refresh loop the bridge can only authorize
   * offline for as long as the last anchor stays inside its window. This loop is
   * deliberately bounded (fixed base interval + bounded jitter, unref'd timer,
   * cleared on stop) and never throws out of the timer — a failed round simply
   * leaves `time()` untrusted / trust halted so admission fails closed.
   */
  startRefreshLoop(options: { intervalMs?: number; jitterMs?: number } = {}): void {
    if (this.refreshTimer !== undefined || this.stopped) return;
    const intervalMs = options.intervalMs ?? 30 * 60 * 1000;
    const jitterMs = options.jitterMs ?? 60 * 1000;
    const schedule = (): void => {
      if (this.stopped) return;
      const delay = intervalMs + Math.floor(Math.random() * Math.max(0, jitterMs));
      this.refreshTimer = setTimeout(() => {
        void this.refreshOnce().finally(schedule);
      }, delay);
      this.refreshTimer.unref?.();
    };
    schedule();
  }

  /** NAS readiness expires independently of the policy polling and trust refresh cadence. */
  startNasReporting(files: PlatformNasFiles, intervalMs = 25_000): void {
    if (this.nasReportTimer !== undefined || this.stopped) return;
    const schedule = (delay: number) => {
      if (this.stopped) return;
      this.nasReportTimer = setTimeout(() => {
        void this.track(async () => {
          const report = await files.report();
          if (this.stopped) return;
          // A complete empty report clears earlier evidence after roots are removed.
          if (report.resources.length === 0) {
            await this.control.reportNas(report).catch(() => undefined);
            return;
          }
          await this.control.reportNas(report);
          schedule(intervalMs);
        }).catch(() => schedule(intervalMs));
      }, delay);
      this.nasReportTimer.unref();
    };
    schedule(0);
  }

  private async refreshOnce(): Promise<void> {
    if (this.refreshing || this.stopped) return;
    this.refreshing = true;
    try {
      await this.track(() => this.tryRecoverProvider().catch(() => false));
      await this.track(() => this.observeCatalog().catch((error: unknown) => {
        this.logFn?.("warn", `platform periodic catalog observation failed: ${error instanceof Error ? error.message : String(error)}`);
      }));
      await this.track(() => this.refreshKeyset().catch(() => undefined));
      await this.track(() => this.refreshTime().catch(() => undefined));
      // Repeat the existing signed registration so a running host can repopulate inventory
      // after a Gateway upgrade or a transient failure during startup.
      if (!this.stopped && this.refreshRegistration) await this.track(() => this.registerHost().catch(() => undefined));
    } finally {
      this.refreshing = false;
    }
  }

  /**
   * Fetch the root-signed trust bundle and apply it. Works even after the local
   * document expired (offline bridge). A same-or-older version is a no-op.
   */
  /** At most one out-of-band refresh per minute, triggered by an unknown lease kid. */
  private lastUnknownKidRefresh = 0;
  private refreshKeysetSoon(): void {
    const now = Date.now();
    if (this.stopped || now - this.lastUnknownKidRefresh < 60_000) return;
    this.lastUnknownKidRefresh = now;
    void this.track(() => this.refreshKeyset().catch(() => undefined));
  }

  async refreshKeyset(): Promise<void> {
    if (this.trust.isHalted()) return;
    if (this.trust.keyset === null) {
      await this.bootstrapKeyset();
      return;
    }
    const response = await this.transport.send({ method: "GET", path: "/api/v1/trust/keys", headers: {} });
    if (response.status !== 200) throw new Error(`platform: keyset refresh failed (${response.status})`);
    // Older/identical bundles are a no-op; only a root-signed key rewrite halts (inside the store).
    const result = this.trust.updateKeyset(response.json(), { verify: this.verify });
    if (!result.ok) throw new Error(`platform: keyset update failed (${result.error})`);
  }

  /**
   * Host-wide stop with the C-03 ordering: stop admission → stop scheduling new
   * rounds → drain the in-flight round (one durable commit/ACK finishes; the
   * authority file is fsynced per commit, so nothing needs a separate flush) →
   * return so the caller can close the listeners/transport last.
   */
  async stop(): Promise<void> {
    // 1) admission stop: no new business/authorization may begin, and every
    //    pending publication fence now denies.
    this.admission.stopAdmission();
    this.stopped = true;
    this.observation = undefined;
    this.healthy = false;
    this.controlWaitMs = undefined;
    this.retryAt = undefined;
    this.control.closeStream?.();
    this.lastPollSuccessMono = undefined;
    this.verifiedProvider?.close();
    if (this.controlTimer !== undefined) {
      clearTimeout(this.controlTimer);
      this.controlTimer = undefined;
    }
    if (this.refreshTimer !== undefined) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = undefined;
    }
    clearTimeout(this.nasReportTimer);
    this.nasReportTimer = undefined;
    // 2) drain: let an in-flight poll/refresh round settle before the caller
    //    closes the transport, so no ACK/publish runs after close.
    await this.drain();
    if (this.ownsTransports) {
      this.transport.close?.();
      this.shortRequestTransport.close?.();
    }
  }

  durabilityReport(): PlatformPlaneDurabilityReport {
    return { authority: this.authority.durability, trust: this.trust.durability };
  }
}
