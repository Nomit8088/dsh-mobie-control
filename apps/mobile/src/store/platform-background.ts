import type { PlatformRuntimeFence, PlatformScope } from "./platform-scope.ts";
import {
  resolvePlatformHostReminders,
  type PlatformHostPreferencePatch, type PlatformHostPreferenceScope, type PlatformHostPreferences, type PlatformReminderKind,
} from "./platform-host-preferences.ts";

export type PlatformBackgroundHostStatus = "off" | "connecting" | "connected" | "retrying" | "reconnecting" | "restricted" | "notAuthorized" | "unsupported";
type PreferenceIdentity = Omit<PlatformHostPreferenceScope, "hostId">;
type Fence = PlatformScope & PlatformRuntimeFence;

export interface PlatformBackgroundServiceState {
  readonly enabled: boolean;
  readonly running: boolean;
  readonly status: "off" | "starting" | "running" | "stopping" | "stopped" | "restricted";
  readonly reason?: "notForeground" | "backgroundRestricted" | "platformFence" | "userStopped" | "startDenied" | "startFailed";
  readonly userStopped: boolean;
  readonly backgroundRestricted?: boolean;
}

export interface PlatformBackgroundService {
  read(): Promise<PlatformBackgroundServiceState>;
  subscribe?(listener: (state: PlatformBackgroundServiceState) => void): () => void;
  sync(input: {
    configuredCount: number;
    connectedCount: number;
    anchor: Fence | null;
    enabled: boolean;
    userInitiated: boolean;
    appForeground: boolean;
    mode?: "dsh" | "events" | "both";
    eventsEnabled?: boolean;
    eventsConnected?: boolean;
  }): Promise<PlatformBackgroundServiceState>;
}

interface BackgroundCandidate {
  readonly hostId: string;
  readonly canConnect: boolean;
  readonly denied: boolean;
  readonly offline?: boolean;
}

interface Admission {
  readonly identity: PreferenceIdentity;
  readonly loginSessionId: string;
  readonly registrationEpoch: number;
  readonly overlayReady: boolean;
  readonly networkOffline?: boolean;
  readonly eventsEnabled?: boolean;
  readonly eventsConnected?: boolean;
  readonly hosts: readonly BackgroundCandidate[];
}

export interface PlatformBackgroundHost {
  readonly preferences: PlatformHostPreferences;
  readonly status: PlatformBackgroundHostStatus;
  readonly reminderCapabilities?: readonly PlatformReminderKind[];
  readonly legacyTurnResults: boolean;
}

export interface PlatformBackgroundSnapshot {
  readonly identity: PreferenceIdentity | null;
  readonly hosts: ReadonlyMap<string, PlatformBackgroundHost>;
  readonly enabledCount: number;
  readonly connectedCount: number;
  readonly eventsEnabled: boolean;
  readonly eventsConnected: boolean;
  readonly service: PlatformBackgroundServiceState | null;
  /** True after an explicit resume until the native service reports back. */
  readonly resuming: boolean;
}

interface BackgroundHold {
  ready: Promise<{ ok: true; identity: Fence; capabilities?: readonly PlatformReminderKind[] }
    | { ok: false; denied: boolean; retryAfterMs?: number; stop?: boolean }>;
  release(): void;
}

interface Options {
  admission(): Admission | null;
  preferences: {
    read(scope: PlatformHostPreferenceScope): Promise<PlatformHostPreferences>;
    update(scope: PlatformHostPreferenceScope, patch: PlatformHostPreferencePatch): Promise<PlatformHostPreferences>;
  };
  service?: PlatformBackgroundService;
  hold(hostId: string, signal: AbortSignal, onClosed: () => void): BackgroundHold;
  legacyTurnResults: (identity: PreferenceIdentity) => boolean;
  onPreferenceSaved?: () => Promise<void>;
}

interface HostEntry {
  admission: Admission;
  candidate: BackgroundCandidate;
  preferences?: PlatformHostPreferences;
  controller?: AbortController;
  connection?: Fence;
  capabilities?: readonly PlatformReminderKind[];
  hasConnected: boolean;
  denied: boolean;
  retryAt: number;
  failures: number;
}

const maxConcurrentDials = 2;
const maxRetryMs = 60_000;
const retryBaseMs = 2_000;
const noHosts = new Map<string, PlatformBackgroundHost>();
export const emptyPlatformBackground = (): PlatformBackgroundSnapshot => empty;
const empty: PlatformBackgroundSnapshot = {
  identity: null,
  hosts: noHosts,
  enabledCount: 0,
  connectedCount: 0,
  eventsEnabled: false,
  eventsConnected: false,
  service: null,
  resuming: false,
};

function sameIdentity(a: PreferenceIdentity, b: PreferenceIdentity): boolean {
  return a.platformId === b.platformId && a.platformOrigin === b.platformOrigin && a.accountId === b.accountId
    && a.registrationId === b.registrationId;
}

function sameAdmission(a: Admission | null, b: Admission | null): boolean {
  return a === b || (a !== null && b !== null && sameIdentity(a.identity, b.identity)
    && a.loginSessionId === b.loginSessionId && a.registrationEpoch === b.registrationEpoch);
}

/** Runs only for a verified login/registration and owns the background holds and foreground service intent. */
export class PlatformBackground {
  private readonly options: Options;
  private readonly listeners = new Set<() => void>();
  private readonly hosts = new Map<string, HostEntry>();
  private snapshot = empty;
  private admission: Admission | null = null;
  private service: PlatformBackgroundServiceState | null = null;
  private foreground = false;
  private resumePending = false;
  private retry?: ReturnType<typeof setTimeout>;
  private serviceRevision = 0;
  private serviceRequest = Promise.resolve();
  private lastServiceIntent = "";
  private queued = false;
  private resuming = false;

  constructor(options: Options) {
    this.options = options;
    options.service?.subscribe?.(state => {
      this.serviceRevision++;
      this.observeService(state);
    });
  }

  readonly getSnapshot = () => this.snapshot;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  setForeground(foreground: boolean): void {
    if (this.foreground === foreground) return;
    this.foreground = foreground;
    this.lastServiceIntent = "";
    if (foreground) this.readService();
    if (!foreground) this.resumePending = false;
    this.schedule();
  }

  /** Disconnect before an account lifecycle transition releases the old login. */
  invalidate(): void {
    this.admission = null;
    this.resumePending = false;
    for (const host of this.hosts.values()) this.release(host);
    this.hosts.clear();
    this.publish();
    this.syncService(0, 0, null, false, false);
  }

  schedule(): void {
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      this.reconcile();
    });
  }

  allowsReminder(hostId: string, kind: PlatformReminderKind): boolean {
    const host = this.hosts.get(hostId);
    if (!this.admission || host?.candidate.denied || host?.denied) return false;
    const preferences = resolvePlatformHostReminders(host?.preferences ?? { backgroundEnabled: false, reminders: null },
      this.options.legacyTurnResults(this.admission.identity));
    return preferences.enabled && preferences.kinds.includes(kind);
  }

  async updatePreferences(scope: PlatformHostPreferenceScope, patch: PlatformHostPreferencePatch): Promise<boolean> {
    const admission = this.admission;
    const host = this.hosts.get(scope.hostId);
    if (!host || !admission || !sameIdentity(scope, admission.identity) || !this.canEdit(host)) return false;
    try {
      const saved = await this.options.preferences.update(scope, patch);
      if (!this.canEdit(host)) return false;
      const backgroundChanged = host.preferences?.backgroundEnabled !== saved.backgroundEnabled;
      host.preferences = saved;
      if (backgroundChanged) {
        host.hasConnected = false;
        host.failures = 0;
        host.retryAt = 0;
      }
      if (patch.backgroundEnabled && this.service?.userStopped && this.foreground) this.resumePending = true;
      this.reconcile();
      await this.options.onPreferenceSaved?.();
      return this.canEdit(host);
    } catch { return false; }
  }

  async resume(): Promise<boolean> {
    if (!this.foreground || !this.admission || (this.snapshot.enabledCount === 0 && !this.snapshot.eventsEnabled) || !this.options.service) return false;
    this.resumePending = true;
    this.resuming = true;
    this.lastServiceIntent = "";
    this.publish();
    this.schedule();
    return true;
  }

  /** Called when the user explicitly toggles unified background event delivery in foreground. */
  requestEventsIntent(enabled: boolean): void {
    if (enabled && this.foreground && this.service?.userStopped) {
      this.resumePending = true;
      this.resuming = true;
    }
    this.lastServiceIntent = "";
    this.schedule();
  }

  private canEdit(host: HostEntry): boolean {
    const admission = this.options.admission();
    return this.hosts.get(host.candidate.hostId) === host && sameAdmission(admission, host.admission) && !host.denied
      && admission?.hosts.some(candidate => candidate.hostId === host.candidate.hostId && candidate.canConnect && !candidate.denied) === true;
  }

  private readService(): void {
    const current = ++this.serviceRevision;
    void this.options.service?.read().then(state => {
      if (current === this.serviceRevision) this.observeService(state);
    }).catch(() => {});
  }

  private observeService(state: PlatformBackgroundServiceState): void {
    const previous = this.service;
    this.service = state;
    this.resuming = false;
    if (state.running || !state.userStopped) this.resumePending = false;
    if (previous?.running && !state.running) this.lastServiceIntent = "";
    this.schedule();
  }

  private reconcile(): void {
    clearTimeout(this.retry);
    const admission = this.options.admission();
    if (!sameAdmission(this.admission, admission)) {
      for (const host of this.hosts.values()) this.release(host);
      this.hosts.clear();
    }
    this.admission = admission;
    const candidates = new Map(admission?.hosts.map(candidate => [candidate.hostId, candidate]));
    for (const [hostId, host] of this.hosts) {
      if (candidates.has(hostId)) continue;
      this.release(host);
      this.hosts.delete(hostId);
    }
    if (admission) for (const candidate of candidates.values()) {
      const host = this.hosts.get(candidate.hostId);
      if (host) {
        if (host.candidate.denied && !candidate.denied) {
          host.denied = false;
          host.retryAt = 0;
        }
        if (host.candidate.offline && !candidate.offline && host.retryAt !== Infinity) {
          host.retryAt = 0;
          host.failures = 0;
        }
        host.candidate = candidate;
      } else this.loadPreferences(admission, candidate);
    }

    const overlayReady = admission?.overlayReady === true;
    // A temporary overlay check failure can coexist with a working authenticated socket.
    for (const host of this.hosts.values()) {
      if (!this.canHold(host) || (!overlayReady && !host.connection)) this.release(host);
    }
    let dials = 0;
    let enabled = 0;
    let connected = 0;
    let anchor: Fence | null = null;
    for (const host of this.hosts.values()) {
      if (host.preferences?.backgroundEnabled && host.candidate.canConnect && !host.candidate.denied && !host.denied) enabled++;
      if (host.controller && !host.connection) dials++;
      if (host.connection) { connected++; anchor ??= host.connection; }
    }
    let next = Infinity;
    const now = Date.now();
    for (const host of this.hosts.values()) {
      if (!overlayReady || admission?.networkOffline || dials >= maxConcurrentDials || host.controller || host.candidate.offline || !this.canHold(host)) continue;
      if (host.retryAt > now) { next = Math.min(next, host.retryAt); continue; }
      dials++;
      this.start(host);
    }
    if (next !== Infinity) this.retry = setTimeout(() => this.schedule(), Math.max(0, next - now));
    const eventsEnabled = admission?.eventsEnabled === true;
    const eventsConnected = eventsEnabled && admission?.eventsConnected === true;
    this.syncService(enabled, connected, anchor, eventsEnabled, eventsConnected);
    this.publish();
  }

  private canHold(host: HostEntry): boolean {
    return !!this.options.service && this.service !== null
      && (this.foreground || this.service.running) && !this.service.backgroundRestricted
      && (!this.service.userStopped || this.resumePending) && host.preferences?.backgroundEnabled === true
      && host.candidate.canConnect && !host.candidate.denied && !host.denied;
  }

  private loadPreferences(admission: Admission, candidate: BackgroundCandidate): void {
    const host: HostEntry = { admission, candidate, hasConnected: false, denied: false, retryAt: 0, failures: 0 };
    this.hosts.set(candidate.hostId, host);
    void this.options.preferences.read({ ...admission.identity, hostId: candidate.hostId }).then(preferences => {
      if (this.hosts.get(candidate.hostId) !== host) return;
      host.preferences = preferences;
      this.schedule();
    }).catch(() => {});
  }

  private start(host: HostEntry): void {
    const controller = new AbortController();
    host.controller = controller;
    const current = () => !controller.signal.aborted && this.hosts.get(host.candidate.hostId) === host
      && sameAdmission(host.admission, this.options.admission());
    const failed = (denied: boolean, retryAfterMs?: number, stop?: boolean) => {
      if (!current() || host.controller !== controller) return;
      this.release(host);
      host.denied = denied;
      host.retryAt = stop ? Infinity : Date.now() + (retryAfterMs ?? Math.min(maxRetryMs, retryBaseMs * 2 ** host.failures++));
      this.schedule();
    };
    const hold = this.options.hold(host.candidate.hostId, controller.signal, () => {
      // Let the open result report the actionable failure before treating a ready socket closure as retryable.
      if (host.connection) failed(false);
    });
    void hold.ready.then(result => {
      if (!current()) { hold.release(); return; }
      if (!result.ok) { failed(result.denied, result.retryAfterMs, result.stop); return; }
      host.connection = result.identity;
      host.hasConnected = true;
      host.capabilities = result.capabilities;
      host.failures = 0;
      this.schedule();
    }).catch(() => failed(false));
  }

  private release(host: HostEntry): void {
    const controller = host.controller;
    host.controller = undefined;
    host.connection = undefined;
    controller?.abort();
  }

  private syncService(
    configuredCount: number,
    connectedCount: number,
    anchor: Fence | null,
    eventsEnabled: boolean,
    eventsConnected: boolean,
  ): void {
    const service = this.options.service;
    if (!service) return;
    // Once running, the service can maintain retries with zero sockets. An explicit resume still
    // reaches native before a background socket exists, so the user-stop latch can drop immediately.
    const hasWork = configuredCount > 0 || eventsEnabled;
    const mode: "dsh" | "events" | "both" =
      eventsEnabled && configuredCount > 0 ? "both" : eventsEnabled ? "events" : "dsh";
    const userInitiated = this.resumePending && this.foreground;
    const enabled = hasWork && (this.service?.running === true || (this.foreground && (anchor !== null || eventsEnabled || userInitiated)));
    if (!enabled && !userInitiated && hasWork) return;
    if (!enabled && !userInitiated && this.service?.enabled !== true && !this.service?.running && !this.lastServiceIntent.startsWith("true")) return;
    const intent = JSON.stringify([configuredCount, connectedCount, mode, eventsEnabled, eventsConnected, anchor?.bindingId, anchor?.connectionGeneration, userInitiated]);
    const key = `${enabled}:${intent}`;
    if (this.lastServiceIntent === key) return;
    this.lastServiceIntent = key;
    this.serviceRequest = this.serviceRequest.then(async () => {
      if (this.lastServiceIntent !== key) return;
      const revision = ++this.serviceRevision;
      const state = await service.sync({
        configuredCount,
        connectedCount,
        anchor,
        enabled,
        userInitiated,
        appForeground: this.foreground,
        mode,
        eventsEnabled,
        eventsConnected,
      });
      if (revision === this.serviceRevision) this.observeService(state);
    }).catch(() => { this.resuming = false; this.schedule(); });
  }

  private publish(): void {
    const hosts = new Map<string, PlatformBackgroundHost>();
    let enabledCount = 0;
    let connectedCount = 0;
    for (const [hostId, host] of this.hosts) {
      if (!host.preferences) continue;
      const enabled = host.preferences.backgroundEnabled;
      const unauthorized = host.candidate.denied || !host.candidate.canConnect || host.denied;
      const status: PlatformBackgroundHostStatus = unauthorized ? "notAuthorized" : !enabled ? "off"
        : !this.options.service ? "unsupported" : this.service?.backgroundRestricted || this.service?.userStopped || host.retryAt === Infinity ? "restricted"
        : host.connection ? "connected" : host.hasConnected ? "reconnecting" : host.controller ? "connecting" : "retrying";
      if (enabled && !unauthorized) enabledCount++;
      if (host.connection) connectedCount++;
      hosts.set(hostId, { status, preferences: host.preferences, legacyTurnResults: this.options.legacyTurnResults(host.admission.identity),
        ...(host.capabilities && { reminderCapabilities: host.capabilities }) });
    }
    const eventsEnabled = this.admission?.eventsEnabled === true;
    const eventsConnected = eventsEnabled && this.admission?.eventsConnected === true;
    this.snapshot = {
      identity: this.admission?.identity ?? null,
      hosts,
      enabledCount,
      connectedCount,
      eventsEnabled,
      eventsConnected,
      service: this.service,
      resuming: this.resuming,
    };
    for (const listener of this.listeners) listener();
  }
}
