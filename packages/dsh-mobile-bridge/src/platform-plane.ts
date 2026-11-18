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
  platformCanonicalJson,
  verifyPlatformTimeResponse,
  PLATFORM_TIME_PATH,
  type PlatformAudience,
  type PlatformTime,
  type PlatformTimeRequest,
  type PlatformVerify,
} from "@dsh-mobile/protocol";
import { randomBytes } from "node:crypto";
import { AuthorityStore } from "./platform-authority.ts";
import { PlatformTrustStore } from "./platform-trust.ts";
import { PlatformControlClient, type WireControlPoll } from "./platform-control.ts";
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
  ed25519SignerFromIdentity,
  verifyEd25519,
  type PlatformHttpTransport,
  type Ed25519Signer,
} from "./platform-http.ts";

function b64(bytes: number): string {
  return randomBytes(bytes).toString("base64url");
}

export interface PlatformClockSample {
  bootId: string;
  monotonicMs: number;
  wallClockMs: number;
}

export interface PlatformPlaneOptions {
  hostId: string;
  hostName: string;
  hostIdentity: { publicKey: Uint8Array; privateKey: Uint8Array };
  origin: string;
  platformId: string;
  dataDir: string;
  /**
   * OPTIONAL, and only ever supplied by an out-of-band, test-only fixture.
   * Production MUST NOT set this: there is no CLI/config path to it, and the
   * legacy pairing store (`store.current.devices`/`bindings`) is NOT an
   * acceptable source. When absent, no platform-scoped binding can be resolved,
   * so `createHandshakeSession()` disallows every mobile/v3 offer — the fail-
   * closed default for an unproven (A-05) provider.
   */
  verifiedProvider?: PlatformVerifiedProvider;
  dshVersion: string;
  bridgeVersion: string;
  /** Injected for tests; defaults to a real node HTTPS transport to `origin`. */
  transport?: PlatformHttpTransport;
  /** Injected for tests; defaults to a wall+monotonic sample with a stable boot id. */
  clock?: () => PlatformClockSample;
  verify?: PlatformVerify;
  now?: () => number;
}

/**
 * Explicit, test-only evidence that a *verified* durable provider (A-05) exists
 * AND a platform-scoped binding can be resolved from grant proof / host
 * metadata — never from the legacy pairing store. Only an isolated test may
 * construct this; there is no production wiring for it.
 */
export interface PlatformVerifiedProvider {
  readonly kind: "test-only-verified-provider";
  /** Platform-scoped binding from verified platform evidence (NOT legacy store). */
  resolvePlatformBinding(bindingId: string): LocalBinding | undefined;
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
  readonly admission: PlatformAdmissionGate;
  readonly origin: string;
  readonly platformId: string;
  private readonly hostId: string;
  private readonly hostName: string;
  private readonly dshVersion: string;
  private readonly bridgeVersion: string;
  private readonly origin_: string;
  private readonly transport: PlatformHttpTransport;
  private readonly hostSigner: Ed25519Signer;
  private readonly verifiedProvider: PlatformVerifiedProvider | undefined;
  private readonly verify: PlatformVerify;
  private readonly clock: () => PlatformClockSample;
  private readonly now: () => number;
  private bootSample: PlatformClockSample;
  private controlTimer: ReturnType<typeof setTimeout> | undefined;
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  private polling = false;
  private refreshing = false;
  private stopped = false;
  /** In-flight platform work (poll round / refresh round) tracked for the stop drain. */
  private busy = 0;
  private idleWaiters: Array<() => void> = [];
  /** True only after `start()` fully succeeded; fail-closed until then. */
  private healthy = false;

  constructor(options: PlatformPlaneOptions) {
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
    this.verifiedProvider = options.verifiedProvider;
    this.transport = options.transport ?? createNodePlatformTransport({ baseUrl: options.origin, origin: options.origin });

    this.trust = new PlatformTrustStore({
      filePath: `${options.dataDir}/platform-trust.json`,
      origin: options.origin,
      platformId: options.platformId,
      now: this.now,
    });
    this.authority = new AuthorityStore({
      filePath: `${options.dataDir}/platform-authority.json`,
      hostId: options.hostId,
      now: this.now,
    });
    this.admission = new PlatformAdmissionGate({
      authority: this.authority,
      hostId: options.hostId,
      time: () => this.time(),
      halted: () => this.trust.isHalted(),
      // Fail-closed: only an explicit test-only verified provider authorizes
      // business admission. A running control loop is NOT evidence of A-05.
      verified: () => this.verifiedProvider !== undefined,
      // C-01: an accepted connection is re-authorized against the CURRENT
      // platform binding on every request/publication, so a revoked, re-bound or
      // superseded binding stops acting immediately. Same provider as the
      // handshake; absent one the resolver yields nothing and every recheck
      // fails closed.
      resolveBinding: (bindingId) => this.resolvePlatformBinding(bindingId),
    });
    this.hostSigner = ed25519SignerFromIdentity(options.hostIdentity);
    this.control = new PlatformControlClient({
      hostId: options.hostId,
      transport: this.transport,
      signer: this.hostSigner,
      authority: this.authority,
      trust: this.trust,
      time: () => this.time(),
      verify: this.verify,
      // Fail-closed: without a verified durable provider a mode change is
      // blocked, not applied.
      canApplyMode: () => this.verifiedProvider !== undefined,
    });
  }

  /** Load durable state and, on first boot, bootstrap trust from the origin. */
  async start(options: { registerHost?: boolean } = {}): Promise<void> {
    this.healthy = false;
    this.trust.load();
    this.authority.load({ freshOk: true });
    if (this.trust.keyset === null) {
      await this.bootstrapKeyset();
    }
    await this.refreshTime().catch(() => undefined);
    if (options.registerHost !== false) {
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
    return this.available && this.verifiedProvider !== undefined;
  }

  private async bootstrapKeyset(): Promise<void> {
    const response = await this.transport.send({
      method: "GET",
      path: "/api/v1/trust/keys",
      headers: {},
    });
    if (response.status !== 200) throw new Error(`platform: keyset fetch failed (${response.status})`);
    const body = response.json<{ latestVersion: number; keyset: unknown }>();
    const result = this.trust.bootstrap(body.keyset);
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

  async registerHost(): Promise<{ approval: string; hostId: string }> {
    return this.control.registerHost({
      displayName: this.hostName,
      description: "DSH Mobile bridge",
      osVersion: process.platform,
      dshVersion: this.dshVersion,
      bridgeVersion: this.bridgeVersion,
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
  private resolvePlatformBinding(bindingId: string): LocalBinding | undefined {
    return this.verifiedProvider ? this.verifiedProvider.resolvePlatformBinding(bindingId) : undefined;
  }

  /** A fresh handshake session for one mobile/v3 connection. */
  createHandshakeSession(): PlatformHandshakeSession {
    // Platform-scoped binding only. Absent a verified provider we resolve
    // nothing and every offer is rejected — legacy devices/bindings are NOT used.
    const resolveBinding: BindingResolver = (bindingId) => this.resolvePlatformBinding(bindingId);
    const deps: PlatformHandshakeDeps = {
      hostId: this.hostId,
      hostSigner: this.hostSigner,
      trust: this.trust,
      authority: this.authority,
      resolveBinding,
      time: () => this.time(),
      verify: this.verify,
      origin: this.origin,
      now: this.now,
    };
    return new PlatformHandshakeSession(deps, this.origin);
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
    // Finalize any lost-ACK results the center now holds (by ORIGINAL id).
    for (const entry of poll.reconciliation ?? []) {
      if (this.stopped) return poll;
      await this.control.acceptReconciled(entry);
    }
    for (const delivery of poll.deliveries) {
      if (this.stopped) return poll;
      await this.control.applyAndAck(delivery);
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

  /**
   * Runtime control loop: a bounded long-poll against the real B route
   * (`GET /api/v1/bridge/control` with `waitMs <= 25_000`) instead of a tight
   * interval that re-polls with `waitMs: 0`. Each iteration long-polls for a
   * delivery (or the wait ceiling), applies/ACKs it, then immediately re-polls;
   * the loop is single-flight and stops on `stop()`.
   */
  startControlLoop(options: { waitMs?: number } = {}): void {
    if (this.controlTimer !== undefined) return;
    const waitMs = Math.min(Math.max(options.waitMs ?? 25_000, 0), 25_000);
    // Small exponential backoff on consecutive failures (a hung/failed long
    // poll or a reconciliation mismatch must not spin at 0ms). Resets on a
    // successful round; capped at 30s.
    let backoffMs = 0;
    const schedule = (delayMs = 0): void => {
      if (this.stopped) return;
      this.controlTimer = setTimeout(() => {
        void (async () => {
          if (this.polling || this.stopped) {
            schedule(0);
            return;
          }
          this.polling = true;
          try {
            await this.track(() => this.pollOnce(waitMs));
            backoffMs = 0;
          } catch {
            // Transient network/authority/reconciliation-mismatch errors are
            // retried after a bounded backoff on the next tick.
            backoffMs = backoffMs === 0 ? 1_000 : Math.min(backoffMs * 2, 30_000);
          } finally {
            this.polling = false;
          }
          schedule(backoffMs);
        })();
      }, delayMs);
      this.controlTimer.unref?.();
    };
    schedule();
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

  private async refreshOnce(): Promise<void> {
    if (this.refreshing || this.stopped) return;
    this.refreshing = true;
    try {
      await this.track(() => this.refreshKeyset().catch(() => undefined));
      await this.track(() => this.refreshTime().catch(() => undefined));
    } finally {
      this.refreshing = false;
    }
  }

  /**
   * Fetch the latest keyset and, when it advanced, apply it through
   * `updateKeyset` (old key signs the new set, monotonic version). A same-or-older
   * version is a no-op — never a downgrade. A rotation conflict halts trust
   * inside the trust store (fail closed) rather than silently accepting.
   */
  async refreshKeyset(): Promise<void> {
    if (this.trust.isHalted()) return;
    if (this.trust.keyset === null) {
      await this.bootstrapKeyset();
      return;
    }
    const response = await this.transport.send({ method: "GET", path: "/api/v1/trust/keys", headers: {} });
    if (response.status !== 200) throw new Error(`platform: keyset refresh failed (${response.status})`);
    const body = response.json<{ latestVersion: number; keyset: unknown }>();
    const current = this.trust.keyset;
    if (current === null || body.latestVersion <= current.version) return;
    const result = this.trust.updateKeyset(body.keyset, { time: this.time(), verify: this.verify });
    if (!result.ok) throw new Error(`platform: keyset rotation failed (${result.error})`);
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
    if (this.controlTimer !== undefined) {
      clearTimeout(this.controlTimer);
      this.controlTimer = undefined;
    }
    if (this.refreshTimer !== undefined) {
      clearTimeout(this.refreshTimer);
      this.refreshTimer = undefined;
    }
    // 2) drain: let an in-flight poll/refresh round settle before the caller
    //    closes the transport, so no ACK/publish runs after close.
    await this.drain();
  }

  durabilityReport(): PlatformPlaneDurabilityReport {
    return { authority: this.authority.durability, trust: this.trust.durability };
  }
}
