import type { PlatformAccountClient, PlatformAccountFailure } from "./platform-account.ts";
import type { TailnetRuntime, TailnetSnapshot } from "../contracts/tailnet.ts";

export type PlatformOverlayState = "idle" | "unregistered" | "pending" | "blocked" | "enrolling" | "reporting" | "ready" | "retrying";

/** Foreground-owned poller. Only the phase is published. The auth key lives in one enrollment call. */
export class PlatformOverlay {
  private state: PlatformOverlayState = "idle";
  private readonly listeners = new Set<() => void>();
  private foreground = false;
  private timer?: ReturnType<typeof setTimeout>;
  private active?: AbortController;
  private wake = false;
  private failures = 0;
  private retiredLogin?: string;
  private accountGeneration = 0;
  private mustStop = false;
  private stopping?: Promise<void>;
  private stopped = false;
  private confirmed?: { registrationId: string; epoch: number; device: string; generation: number };
  private joining?: { hostname: string; registrationId: string; expiresAt: number };

  private readonly account: PlatformAccountClient;
  private readonly tailnet: TailnetRuntime;

  constructor(account: PlatformAccountClient, tailnet: TailnetRuntime) {
    this.account = account;
    this.tailnet = tailnet;
  }

  readonly getSnapshot = () => this.state;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(state: PlatformOverlayState) {
    if (this.state === state) return;
    this.state = state;
    for (const listener of this.listeners) { try { listener(); } catch { /* UI observer */ } }
  }

  setForeground(active: boolean) {
    if (this.foreground === active) return;
    this.foreground = active;
    if (active) this.refresh();
    else {
      clearTimeout(this.timer);
      this.active?.abort();
    }
  }

  refresh() {
    if (!this.foreground) return;
    clearTimeout(this.timer);
    if (this.active) { this.wake = true; return; }
    void this.run();
  }

  /** Synchronous fence at logout/switch, before the old session is removed from storage. */
  invalidate() {
    this.accountGeneration++;
    this.retiredLogin = this.account.getSession()?.loginSessionId;
    this.active?.abort();
    this.publish("idle");
    this.mustStop = true;
    void this.stopNode().catch(() => { /* retried by the next poll */ });
    this.refresh();
  }

  private async stopNode() {
    this.joining = undefined;
    this.confirmed = undefined;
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

  private async run() {
    const generation = this.accountGeneration;
    const controller = new AbortController();
    this.active = controller;
    this.wake = false;
    try {
      if (this.mustStop) await this.stopNode();
      if (!controller.signal.aborted) await this.reconcile(controller.signal);
    } catch {
      if (!controller.signal.aborted) this.publish("retrying");
    } finally {
      // A native start already dispatched at logout can finish after the first stop.
      if (generation !== this.accountGeneration) {
        if (this.stopping) await this.stopping.catch(() => {});
        this.mustStop = true;
        await this.stopNode().catch(() => {});
      }
      this.active = undefined;
      if (this.foreground) {
        this.failures = this.state === "retrying" ? Math.min(5, this.failures + 1) : 0;
        const delay = this.failures ? Math.min(60_000, 2_000 * 2 ** (this.failures - 1)) : 5_000;
        this.timer = setTimeout(() => this.refresh(), this.wake ? 0 : delay);
      }
    }
  }

  private async handleFailure(result: PlatformAccountFailure) {
    if (result.status === 403 || result.error === "unauthorized" || result.code === "overlay/mismatch") {
      await this.stopNode();
      this.publish("blocked");
    } else this.publish("retrying");
  }

  private async reconcile(signal: AbortSignal) {
    const session = this.account.getSession();
    if (!session || session.loginSessionId === this.retiredLogin) {
      await this.stopNode();
      if (!signal.aborted) this.publish("idle");
      return;
    }
    const result = await this.account.listRegistrations({ signal });
    if (signal.aborted) return;
    if (!result.ok) return this.handleFailure(result);
    const phone = result.value.find(row => row.deviceId === session.deviceId && row.accountId === session.accountId
      && row.deviceKeyFingerprint === session.deviceKeyFingerprint);
    if (!phone || phone.status !== "enabled" || phone.approval !== "approved" || phone.overlayStatus === "revoke_pending") {
      await this.stopNode();
      if (!signal.aborted) this.publish(!phone ? "unregistered" : phone.status === "enabled" && phone.approval === "pending" ? "pending" : "blocked");
      return;
    }

    let node = await this.tailnet.status();
    if (signal.aborted) return;
    const id = phone.registrationId;
    const confirmed = this.confirmed;
    if (phone.overlayStatus === "enrolled" && confirmed?.registrationId === id && confirmed.epoch === phone.registrationEpoch
      && node.state === "running" && node.hostname === phone.overlayHostname && confirmed.generation === node.generation
      && confirmed.device === node.tailscaleDeviceId) { this.publish("ready"); return; }

    let hostname = phone.overlayHostname;
    const joining = this.joining;
    const inProgress = joining?.registrationId === id && joining.expiresAt > Date.now();
    this.stopped = false;
    if (inProgress) hostname = joining.hostname;
    const canReport = (snapshot: TailnetSnapshot) => snapshot.state === "running" && snapshot.hostname === hostname && !!snapshot.tailscaleDeviceId;
    // Restore a confirmed node, or finish reporting a pending enrollment after a process restart.
    if (hostname && (phone.overlayStatus === "enrolled" || phone.overlayStatus === "pending") && node.state === "stopped") {
      node = await this.tailnet.start();
      if (signal.aborted) return;
    }
    if (!((inProgress || phone.overlayStatus === "enrolled" || phone.overlayStatus === "pending") && canReport(node))) {
      if ((inProgress || phone.overlayStatus === "enrolled") && node.state === "starting") { this.publish("enrolling"); return; }
      this.publish("enrolling");
      const credentials = await this.account.enrollOverlay(id, signal);
      if (signal.aborted) return;
      if (!credentials.ok) {
        if (credentials.code !== "overlay/already-enrolled") return this.handleFailure(credentials);
        node = await this.tailnet.start();
      } else {
        const key = credentials.value;
        if (key.expiresAt <= Date.now()) { this.publish("retrying"); return; }
        hostname = key.hostname;
        this.joining = { registrationId: id, hostname, expiresAt: key.expiresAt };
        node = await this.tailnet.startWithAuthKey(key.authKey, key.hostname);
      }
      if (signal.aborted) return;
    }
    if (!hostname || !canReport(node) || !node.tailscaleDeviceId) { this.publish("retrying"); return; }
    this.publish("reporting");
    const report = await this.account.reportOverlay(id, node.tailscaleDeviceId, hostname, signal);
    if (signal.aborted) return;
    if (!report.ok) return this.handleFailure(report);
    this.confirmed = { registrationId: id, epoch: phone.registrationEpoch, device: node.tailscaleDeviceId, generation: node.generation };
    this.joining = undefined;
    this.publish("ready");
  }
}
