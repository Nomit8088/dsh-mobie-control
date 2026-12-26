import type { PlatformAccountClient, PlatformAccountFailure } from "./platform-account.ts";
import type { TailnetPath, TailnetProbe, TailnetRuntime, TailnetSnapshot } from "../contracts/tailnet.ts";

export type PlatformOverlayState = "idle" | "unregistered" | "pending" | "blocked" | "approved" | "enrolling" | "reporting" | "ready" | "retrying";
const PROBE_COOLDOWN_MS = 5_000;

export interface PlatformOverlayOptions {
  now?: () => number;
  offlineRestartDelayMs?: number;
  restartCooldownMs?: number;
  foregroundPollMs?: number;
  backgroundPollMs?: number;
  steadyForegroundPollMs?: number;
  steadyBackgroundPollMs?: number;
  /**
   * When false (pure-Bot or pre-workbench discovery), only phone registration admission is checked
   * and Tailscale overlay enrollment / startup is completely skipped. Defaults to true for backward
   * compatibility with DSH-workbench callers and unit tests.
   */
  overlayRequired?: boolean;
  /** Current authorized sockets only. Reading these handles never starts a connection. */
  getTailnetProbes?: () => readonly (TailnetProbe | undefined)[];
  onTailnetPath?: (probe: TailnetProbe, sample: TailnetPath) => void;
  onRegistrationChecked?: (registration: { registrationId: string; epoch: number } | null) => void;
}

/** Foreground-owned poller. Splits phone registration admission (Layer 1) from Tailscale overlay activation (Layer 2). */
export class PlatformOverlay {
  private state: PlatformOverlayState = "idle";
  private readonly listeners = new Set<() => void>();
  private foreground = false;
  private backgroundRetention = false;
  private baseOverlayRequired: boolean;
  private readonly temporaryDemands = new Set<symbol>();
  private tailnetTouched = false;
  private timer?: ReturnType<typeof setTimeout>;
  private active?: AbortController;
  private wake = false;
  private failures = 0;
  private retiredLogin?: string;
  private accountGeneration = 0;
  private mustStop = false;
  private stopping?: Promise<void>;
  private stopped = false;
  private approvedRegistration: { registrationId: string; epoch: number } | null = null;
  private readonly registrationListeners = new Set<() => void>();
  private confirmed?: { registrationId: string; epoch: number; device: string; generation: number };
  private joining?: { hostname: string; registrationId: string; expiresAt: number };
  private offlineSince?: number;
  private lastRestartAt?: number;
  private manualRecoverRequested = false;
  private readonly getTailnetProbes: PlatformOverlayOptions["getTailnetProbes"];
  private readonly onTailnetPath: PlatformOverlayOptions["onTailnetPath"];
  private probeTimer?: ReturnType<typeof setTimeout>;
  private lastProbeAt?: number;
  private paths = new WeakMap<TailnetProbe, { at: number; result?: TailnetPath }>();
  private readonly pathListeners = new Set<() => void>();
  private offline = false;

  private readonly account: PlatformAccountClient;
  private readonly tailnet: TailnetRuntime;
  private readonly now: () => number;
  private readonly offlineRestartDelayMs: number;
  private readonly restartCooldownMs: number;
  private readonly foregroundPollMs: number;
  private readonly backgroundPollMs: number;
  private readonly steadyForegroundPollMs: number;
  private readonly steadyBackgroundPollMs: number;
  private readonly onRegistrationChecked: PlatformOverlayOptions["onRegistrationChecked"];

  constructor(account: PlatformAccountClient, tailnet: TailnetRuntime, options: PlatformOverlayOptions = {}) {
    this.account = account;
    this.tailnet = tailnet;
    this.now = options.now ?? Date.now;
    this.offlineRestartDelayMs = options.offlineRestartDelayMs ?? 15_000;
    this.restartCooldownMs = options.restartCooldownMs ?? 30_000;
    this.foregroundPollMs = options.foregroundPollMs ?? 5_000;
    this.backgroundPollMs = options.backgroundPollMs ?? 30_000;
    this.steadyForegroundPollMs = options.steadyForegroundPollMs ?? 60_000;
    this.steadyBackgroundPollMs = options.steadyBackgroundPollMs ?? 180_000;
    this.baseOverlayRequired = options.overlayRequired ?? true;
    this.getTailnetProbes = options.getTailnetProbes;
    this.onTailnetPath = options.onTailnetPath;
    this.onRegistrationChecked = options.onRegistrationChecked;
  }

  private get overlayRequired(): boolean {
    return this.baseOverlayRequired || this.temporaryDemands.size > 0;
  }

  readonly getSnapshot = () => this.state;
  readonly getReadyRegistrationId = () => this.state === "ready" ? this.confirmed?.registrationId ?? null : null;
  readonly getApprovedRegistration = () => this.approvedRegistration;
  readonly subscribeApprovedRegistration = (listener: () => void) => {
    this.registrationListeners.add(listener);
    return () => { this.registrationListeners.delete(listener); };
  };
  readonly isOverlayRequired = () => this.overlayRequired;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(state: PlatformOverlayState) {
    if (this.state !== state) {
      this.state = state;
      if (state !== "ready") this.resetPaths();
      for (const listener of this.listeners) { try { listener(); } catch { /* UI observer */ } }
    }
    // After an offline retry or return to foreground a live socket can outlast the network change.
    if (state === "ready" && this.probeTimer === undefined) this.probeConnectedPeers();
  }

  readonly subscribePaths = (listener: () => void) => {
    this.pathListeners.add(listener);
    return () => { this.pathListeners.delete(listener); };
  };

  private resetPaths() {
    clearTimeout(this.probeTimer);
    this.probeTimer = undefined;
    this.paths = new WeakMap();
    this.pathsChanged();
  }

  private pathsChanged() {
    for (const notify of this.pathListeners) { try { notify(); } catch { /* UI observer */ } }
  }

  private canProbe(probe: TailnetProbe) {
    return this.foreground && !this.offline && this.overlayRequired && this.state === "ready"
      && !!this.confirmed && this.confirmed.registrationId === this.approvedRegistration?.registrationId
      && this.confirmed.epoch === this.approvedRegistration.epoch && this.getTailnetProbes?.().includes(probe);
  }

  readonly getPath = (probe: TailnetProbe) => this.canProbe(probe) ? this.paths.get(probe) : undefined;

  /** A successful handshake can start path discovery without delaying application traffic. */
  peerConnected(probe: TailnetProbe | undefined): void {
    if (probe && !this.paths.has(probe)) void this.probePath(probe);
  }

  private probeConnectedPeers() {
    if (!this.foreground || this.offline || this.state !== "ready") return;
    for (const probe of this.getTailnetProbes?.() ?? []) this.peerConnected(probe);
  }

  async probePath(probe: TailnetProbe): Promise<void> {
    if (!this.canProbe(probe)) return;
    const previous = this.paths.get(probe);
    const at = this.now();
    if (previous && (!previous.result || (at >= previous.at && at - previous.at < PROBE_COOLDOWN_MS))) return;
    this.lastProbeAt = at;
    const pending = { at };
    this.paths.set(probe, pending);
    let result: TailnetPath;
    try {
      const reply = probe();
      this.pathsChanged();
      result = await reply;
    } catch { result = { path: "unknown" }; }
    if (this.paths.get(probe) !== pending) return;
    if (!this.canProbe(probe)) {
      this.paths.delete(probe);
      this.pathsChanged();
      return;
    }
    this.paths.set(probe, { at, result });
    try { this.onTailnetPath?.(probe, result); } catch { /* Diagnostics cannot interrupt a live connection. */ }
    this.pathsChanged();
  }

  /** Let Android publish the new link to netmon before asking Tailscale to rediscover a path. */
  networkChanged(online: boolean) {
    this.offline = !online;
    this.resetPaths();
    if (!online || !this.foreground || !this.overlayRequired) return;
    const elapsed = this.lastProbeAt === undefined ? PROBE_COOLDOWN_MS : Math.max(0, this.now() - this.lastProbeAt);
    this.probeTimer = setTimeout(() => {
      this.probeTimer = undefined;
      if (!this.foreground || !this.overlayRequired) return;
      if (this.state === "retrying") this.refresh();
      else this.probeConnectedPeers();
    }, Math.max(750, PROBE_COOLDOWN_MS - elapsed));
  }

  private setApprovedRegistration(registration: typeof this.approvedRegistration): void {
    if (this.approvedRegistration?.registrationId === registration?.registrationId
      && this.approvedRegistration?.epoch === registration?.epoch) return;
    this.approvedRegistration = registration;
    for (const listener of this.registrationListeners) { try { listener(); } catch { /* UI observer */ } }
  }

  /** Layer-2 toggle: enable Tailscale overlay only when the account actually needs a DSH workbench. */
  setOverlayRequired(required: boolean): void {
    const previous = this.overlayRequired;
    this.baseOverlayRequired = required;
    this.reconcileOverlayDemand(previous);
  }

  /**
   * Temporary on-demand Layer-2 Tailnet hold (e.g. Admin Bot Computer screen).
   * Preserves pure-Bot zero-Tailnet startup until acquired, and restores the underlying
   * workbench policy as soon as the returned release callback runs.
   */
  acquireTemporaryOverlay(): () => void {
    const token = Symbol("temporary-overlay");
    const previous = this.overlayRequired;
    this.temporaryDemands.add(token);
    this.reconcileOverlayDemand(previous);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const before = this.overlayRequired;
      this.temporaryDemands.delete(token);
      this.reconcileOverlayDemand(before);
    };
  }

  private reconcileOverlayDemand(previousRequired: boolean): void {
    const required = this.overlayRequired;
    if (previousRequired === required) return;
    if (!required) {
      this.confirmed = undefined;
      this.joining = undefined;
      if (this.tailnetTouched) {
        this.mustStop = true;
        void this.stopNode().catch(() => { /* retried on next reconcile */ });
      }
      if (this.approvedRegistration !== null && (this.state === "ready" || this.state === "enrolling" || this.state === "reporting" || this.state === "retrying")) {
        this.publish("approved");
      }
    } else if (this.foreground || this.backgroundRetention) {
      this.refresh();
    }
  }

  setForeground(active: boolean) {
    if (this.foreground === active) return;
    this.foreground = active;
    if (!active) this.resetPaths();
    if (active) this.refresh();
    else if (!this.backgroundRetention) this.pausePolling();
    else if (!this.active) this.scheduleNext();
  }

  setBackgroundRetention(enabled: boolean): void {
    if (this.backgroundRetention === enabled) return;
    this.backgroundRetention = enabled;
    if (!this.foreground) {
      if (enabled) this.refresh();
      else this.pausePolling();
    }
  }

  private pausePolling(): void {
    clearTimeout(this.timer);
    this.active?.abort();
  }

  refresh(options?: { recover?: boolean }) {
    if (options?.recover) this.manualRecoverRequested = true;
    if (!this.foreground && !this.backgroundRetention) return;
    clearTimeout(this.timer);
    if (this.active) { this.wake = true; return; }
    void this.run();
  }

  /** Synchronous fence at logout/switch, before the old session is removed from storage. */
  invalidate() {
    const hadOverlay = this.overlayRequired || this.tailnetTouched;
    this.temporaryDemands.clear();
    this.accountGeneration++;
    this.retiredLogin = this.account.getSession()?.loginSessionId;
    this.setApprovedRegistration(null);
    this.active?.abort();
    this.publish("idle");
    if (hadOverlay) {
      this.mustStop = true;
      void this.stopNode().catch(() => { /* retried by the next poll */ });
    }
    this.refresh();
  }

  private async stopNode() {
    this.joining = undefined;
    this.confirmed = undefined;
    this.offlineSince = undefined;
    this.manualRecoverRequested = false;
    if (this.stopping) return this.stopping;
    if (this.stopped && !this.mustStop) return;
    this.mustStop = true;
    this.stopping = this.tailnet.stop().then(snapshot => {
      if (snapshot.state !== "stopped") throw new Error("stop-pending");
      this.stopped = true;
      this.mustStop = false;
    }).finally(() => { this.stopping = undefined; });
    return this.stopping;
  }

  private async restartNode(): Promise<TailnetSnapshot> {
    if (this.tailnet.restart) return this.tailnet.restart();
    await this.tailnet.stop();
    return this.tailnet.start();
  }

  private async run() {
    const generation = this.accountGeneration;
    const controller = new AbortController();
    this.active = controller;
    this.wake = false;
    try {
      if (this.mustStop) await this.stopNode();
      if (!controller.signal.aborted) await this.reconcile(controller.signal);
    } catch {
      if (!controller.signal.aborted) this.retryUnlessAdmissionDenied();
    } finally {
      // A native start already dispatched at logout can finish after the first stop.
      if (generation !== this.accountGeneration && (this.overlayRequired || this.tailnetTouched)) {
        if (this.stopping) await this.stopping.catch(() => {});
        this.mustStop = true;
        await this.stopNode().catch(() => {});
      }
      this.active = undefined;
      if (this.foreground || this.backgroundRetention) {
        this.failures = this.state === "retrying" ? Math.min(5, this.failures + 1) : 0;
        this.scheduleNext(this.wake ? 0 : undefined);
      }
    }
  }

  private scheduleNext(overrideDelayMs?: number): void {
    clearTimeout(this.timer);
    if (!this.foreground && !this.backgroundRetention) return;
    const steady = (this.state === "ready" || this.state === "approved") && this.failures === 0;
    const baseDelay = this.foreground
      ? (steady ? this.steadyForegroundPollMs : this.foregroundPollMs)
      : (steady ? this.steadyBackgroundPollMs : this.backgroundPollMs);
    const delay = overrideDelayMs ?? (this.failures ? Math.min(60_000, 2_000 * 2 ** (this.failures - 1)) : baseDelay);
    this.timer = setTimeout(() => this.refresh(), delay);
  }

  private retryUnlessAdmissionDenied() {
    if (this.state !== "blocked" && this.state !== "unregistered" && this.state !== "pending") this.publish("retrying");
  }

  private async handleFailure(result: PlatformAccountFailure) {
    if (result.status === 403 || result.error === "unauthorized" || result.code === "overlay/mismatch") {
      this.setApprovedRegistration(null);
      this.onRegistrationChecked?.(null);
      this.publish("blocked");
      if (this.overlayRequired || this.tailnetTouched) await this.stopNode();
    } else this.retryUnlessAdmissionDenied();
  }

  private async reconcile(signal: AbortSignal) {
    const session = this.account.getSession();
    if (!session || session.loginSessionId === this.retiredLogin) {
      this.setApprovedRegistration(null);
      if (this.overlayRequired || this.tailnetTouched) await this.stopNode();
      if (!signal.aborted) this.publish("idle");
      return;
    }
    const result = await this.account.listRegistrations({ signal });
    if (signal.aborted) return;
    if (!result.ok) return this.handleFailure(result);
    const phone = result.value.find(row => row.deviceId === session.deviceId && row.accountId === session.accountId
      && row.deviceKeyFingerprint === session.deviceKeyFingerprint);
    if (!phone || phone.status !== "enabled" || phone.approval !== "approved") {
      this.setApprovedRegistration(null);
      this.onRegistrationChecked?.(null);
      this.publish(!phone ? "unregistered" : phone.status === "enabled" && phone.approval === "pending" ? "pending" : "blocked");
      if (this.overlayRequired || this.tailnetTouched) await this.stopNode();
      return;
    }
    const registration = { registrationId: phone.registrationId, epoch: phone.registrationEpoch };
    if (!this.overlayRequired) {
      this.setApprovedRegistration(registration);
      this.confirmed = undefined;
      if (this.tailnetTouched) await this.stopNode();
      if (signal.aborted) return;
      this.onRegistrationChecked?.(registration);
      this.publish("approved");
      return;
    }
    if (phone.overlayStatus === "revoke_pending") {
      this.setApprovedRegistration(null);
      this.onRegistrationChecked?.(null);
      this.publish("blocked");
      await this.stopNode();
      return;
    }
    this.setApprovedRegistration(registration);
    this.tailnetTouched = true;
    if (this.confirmed && (phone.overlayStatus === "revoked" || this.confirmed.registrationId !== phone.registrationId || this.confirmed.epoch !== phone.registrationEpoch)) {
      this.confirmed = undefined;
      this.publish("retrying");
    }
    if (!this.foreground && (phone.overlayStatus !== "enrolled" || this.confirmed?.registrationId !== registration.registrationId
      || this.confirmed.epoch !== registration.epoch)) {
      this.onRegistrationChecked?.(null);
      this.publish("retrying");
      await this.stopNode();
      return;
    }
    this.onRegistrationChecked?.(phone.overlayStatus === "revoked" ? null : registration);

    const isOnline = (snapshot: TailnetSnapshot) => snapshot.state === "running" && snapshot.online === true;
    let node = await this.tailnet.status();
    if (signal.aborted) return;
    const id = phone.registrationId;
    const confirmed = this.confirmed;
    if (phone.overlayStatus === "enrolled" && confirmed?.registrationId === id && confirmed.epoch === phone.registrationEpoch
      && isOnline(node) && node.hostname === phone.overlayHostname && confirmed.generation === node.generation
      && confirmed.device === node.tailscaleDeviceId) {
      this.offlineSince = undefined;
      this.manualRecoverRequested = false;
      this.publish("ready");
      return;
    }

    let hostname = phone.overlayHostname;
    const joining = this.joining;
    const inProgress = joining?.registrationId === id && joining.expiresAt > this.now();
    this.stopped = false;
    if (inProgress) hostname = joining.hostname;
    const canReport = (snapshot: TailnetSnapshot) =>
      isOnline(snapshot) && snapshot.hostname === hostname && !!snapshot.tailscaleDeviceId;
    // Restore a confirmed node, finish reporting a pending enrollment, or recover an offline/errored node.
    if (hostname && (phone.overlayStatus === "enrolled" || phone.overlayStatus === "pending")) {
      if (node.state === "stopped") {
        this.offlineSince = undefined;
        this.manualRecoverRequested = false;
        node = await this.tailnet.start();
        if (signal.aborted) return;
      } else if (node.state === "error") {
        this.offlineSince = undefined;
        this.manualRecoverRequested = false;
        this.lastRestartAt = this.now();
        node = await this.restartNode();
        if (signal.aborted) return;
        if (node.state === "error") { this.publish("retrying"); return; }
      }
      if (node.state === "running" && !isOnline(node) && (!node.hostname || node.hostname === hostname)) {
        const currentTime = this.now();
        this.offlineSince ??= currentTime;
        const sinceRestart = this.lastRestartAt === undefined ? Number.POSITIVE_INFINITY : currentTime - this.lastRestartAt;
        const shouldRestart =
          (this.manualRecoverRequested && sinceRestart >= 5_000)
          || (currentTime - this.offlineSince >= this.offlineRestartDelayMs && sinceRestart >= this.restartCooldownMs);
        if (shouldRestart) {
          this.manualRecoverRequested = false;
          this.offlineSince = undefined;
          this.lastRestartAt = currentTime;
          node = await this.restartNode();
          if (signal.aborted) return;
        }
        if (!canReport(node)) {
          if (node.state === "starting") this.publish("enrolling");
          else this.publish("retrying");
          return;
        }
      }
    }
    if (!((inProgress || phone.overlayStatus === "enrolled" || phone.overlayStatus === "pending") && canReport(node))) {
      if ((inProgress || phone.overlayStatus === "enrolled" || phone.overlayStatus === "pending") && node.state === "starting") { this.publish("enrolling"); return; }
      if (!this.foreground) { this.publish("retrying"); return; }
      this.publish("enrolling");
      const credentials = await this.account.enrollOverlay(id, signal);
      if (signal.aborted) return;
      if (!credentials.ok) {
        if (credentials.code !== "overlay/already-enrolled") return this.handleFailure(credentials);
        node = await this.tailnet.start();
      } else {
        const key = credentials.value;
        if (key.expiresAt <= this.now()) { this.publish("retrying"); return; }
        hostname = key.hostname;
        this.joining = { registrationId: id, hostname, expiresAt: key.expiresAt };
        node = await this.tailnet.startWithAuthKey(key.authKey, key.hostname);
      }
      if (signal.aborted) return;
    }
    if (!hostname || !canReport(node) || !node.tailscaleDeviceId) { this.publish("retrying"); return; }
    this.offlineSince = undefined;
    this.manualRecoverRequested = false;
    this.publish("reporting");
    const report = await this.account.reportOverlay(id, node.tailscaleDeviceId, hostname, signal);
    if (signal.aborted) return;
    if (!report.ok) return this.handleFailure(report);
    this.onRegistrationChecked?.(registration);
    this.confirmed = { ...registration, device: node.tailscaleDeviceId, generation: node.generation };
    this.joining = undefined;
    this.publish("ready");
  }
}
