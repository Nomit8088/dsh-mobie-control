import { PLATFORM_INSTANCE_PRESENCE_MS, utf8, type PlatformInstance, type PlatformInstancePresence } from "@dsh-mobile/protocol";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { PlatformAccountClient, PlatformAccountFailure } from "../agent/platform-account.ts";
import { platformMonotonicNow, type PlatformFailureDiagnostics } from "../contracts/platform-diagnostics.ts";
import type { PlatformSessionRecord } from "../contracts/platform-session.ts";
import type { KeyValueStore } from "../contracts/storage.ts";

export const computerIcons = { monitor: "台式机", laptop: "笔记本", server: "服务器", grid: "工作站" } as const;
export type ComputerIconKey = keyof typeof computerIcons;
export const COMPUTER_NAME_LIMIT = 32;

interface DisplayPreference {
  readonly displayNameOverride: string;
  readonly iconKey: ComputerIconKey;
}

const defaults: DisplayPreference = { displayNameOverride: "", iconKey: "monitor" };
const retryDelays = [1000, 3000, 8000] as const;
const HOST_ID = /^h_[0-9a-f]{32}$/;

export function isComputerIcon(value: unknown): value is ComputerIconKey {
  return typeof value === "string" && Object.hasOwn(computerIcons, value);
}

export function isValidComputerName(value: string): boolean {
  return value.length <= COMPUTER_NAME_LIMIT * 2 && [...value].length <= COMPUTER_NAME_LIMIT
    && !/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(value);
}

function parsePreference(raw: string | null): DisplayPreference {
  if (raw === null) return defaults;
  const value = JSON.parse(raw) as Record<string, unknown> | null;
  if (!value || value.version !== 1) throw new Error("unknown computer display schema");
  const name = typeof value.displayNameOverride === "string" ? value.displayNameOverride.trim() : "";
  return { displayNameOverride: isValidComputerName(name) ? name : "", iconKey: isComputerIcon(value.iconKey) ? value.iconKey : defaults.iconKey };
}

type Owner = Pick<PlatformSessionRecord, "platformId" | "platformOrigin" | "accountId" | "loginSessionId" | "deviceKeyFingerprint">;

function sameLogin(left: Owner | null, right: Owner | null): boolean {
  return left === right || (left !== null && right !== null && left.loginSessionId === right.loginSessionId
    && left.platformOrigin === right.platformOrigin && left.platformId === right.platformId
    && left.accountId === right.accountId && left.deviceKeyFingerprint === right.deviceKeyFingerprint);
}

export function computerDisplayStorageKey(owner: Pick<Owner, "platformId" | "platformOrigin" | "accountId">, hostId: string): string {
  const partition = bytesToHex(sha256(utf8(JSON.stringify([owner.platformId, owner.platformOrigin, owner.accountId]))));
  return `dsh-mobile.computer-display.v1.${partition}.${hostId}`;
}

export function allowsCachedHost(instance: PlatformInstance, accountId: string): boolean {
  return instance.status === "enabled" && instance.approval === "approved"
    && (instance.mode !== "exclusive" || instance.exclusiveOwnerAccountId === accountId);
}

// A discoverable computer may still need the platform to verify this phone at dial time.
export function instanceAvailability(instance: PlatformInstance, accountId: string) {
  if (instance.status !== "enabled") return { connect: false, reason: "实例已停用或撤销，请联系管理员" };
  if (instance.approval !== "approved") return { connect: false, reason: "实例尚未获批，请联系管理员" };
  if (instance.pendingModeOperationId !== null) return { connect: false, reason: "模式变更正在同步，请稍后刷新" };
  if (instance.mode === null) return { connect: false, reason: "实例模式尚未启用，请联系管理员" };
  if (instance.mode === "exclusive" && instance.exclusiveOwnerAccountId !== accountId) {
    return { connect: false, reason: "独享实例属于其他账号，请联系管理员" };
  }
  if (instance.desiredRevision > instance.appliedRevision) {
    return { connect: true, reason: "策略版本尚未同步，可尝试连接以核对此手机授权" };
  }
  return { connect: true, reason: "连接时由平台核验手机授权" };
}

export function hostAccessDenied(failure: PlatformFailureDiagnostics): boolean {
  return failure.stage !== "syncTime" && (failure.code === "permission/denied" || failure.code === "auth/binding-revoked"
    || failure.code === "device/not-approved");
}

export interface ComputerAccessCheck {
  readonly hostId: string;
  readonly registrationId: string;
  readonly session: Owner;
  readonly failure: PlatformFailureDiagnostics | null;
}

interface ComputerPresenceSample {
  readonly state: PlatformInstancePresence["state"];
  readonly observedAt: number;
  readonly expiresAt: number;
  readonly wallObservedAt: number;
  readonly wallExpiresAt: number;
}

export interface PlatformComputersSnapshot {
  readonly rows: readonly PlatformInstance[] | null;
  readonly presence: ReadonlyMap<string, ComputerPresenceSample>;
  readonly checkedAt: number | null;
  readonly failure: PlatformAccountFailure | null;
  readonly refreshing: boolean;
  readonly denied: ReadonlyMap<string, PlatformFailureDiagnostics>;
  readonly preferences: ReadonlyMap<string, DisplayPreference | null>;
}

const empty: PlatformComputersSnapshot = {
  rows: null, presence: new Map(), checkedAt: null, failure: null, refreshing: false, denied: new Map(), preferences: new Map(),
};

function presenceRemaining(sample: ComputerPresenceSample, now: number, wallNow: number): number {
  if (now < sample.observedAt || wallNow < sample.wallObservedAt) return 0;
  return Math.min(sample.expiresAt - now, sample.wallExpiresAt - wallNow);
}

export function computerPresence(state: PlatformComputersSnapshot, hostId: string, now = platformMonotonicNow()) {
  const sample = state.presence.get(hostId);
  return !state.denied.has(hostId) && sample && presenceRemaining(sample, now, Date.now()) > 0 ? sample.state : "unknown";
}

export function computerPresentation(state: PlatformComputersSnapshot, hostId: string, fallback?: string | null) {
  const originalName = state.rows?.find(row => row.hostId === hostId)?.displayName || fallback || hostId;
  const preference = state.preferences.get(hostId) ?? defaults;
  return { originalName, ...preference, title: preference.displayNameOverride || originalName };
}

interface Options {
  account: Pick<PlatformAccountClient, "getAuthorizedSession" | "listComputerDirectory">;
  storage: KeyValueStore;
  onListVerified: (allowedHostIds: readonly string[]) => void;
}

/** One discovery view per login. Display preferences can survive logins to the same account. */
export class PlatformComputers {
  private state = empty;
  private owner: Owner | null = null;
  private foreground = false;
  private backgroundRetention = false;
  private registration: { registrationId: string; epoch: number } | null = null;
  private request: { controller: AbortController; done: Promise<void> } | null = null;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private presenceExpiry: ReturnType<typeof setTimeout> | undefined;
  private presenceSupported = false;
  private readonly queues = new Map<string, Promise<void>>();
  private readonly listeners = new Set<() => void>();

  private readonly options: Options;

  constructor(options: Options) { this.options = options; }

  readonly getSnapshot = () => this.state;
  readonly getRegistration = () => this.registration;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  syncSession(): void {
    const session = this.options.account.getAuthorizedSession();
    if (sameLogin(this.owner, session)) return;
    this.cancelRefresh();
    this.owner = session;
    this.registration = null;
    this.presenceSupported = false;
    this.publish(empty);
    if (this.foreground && session) void this.refresh();
  }

  setForeground(foreground: boolean): void {
    if (this.foreground === foreground) return;
    this.foreground = foreground;
    if (foreground) {
      this.syncSession();
      this.expirePresence();
      void this.refresh();
    } else if (!this.backgroundRetention) {
      this.cancelRefresh();
      if (this.state.refreshing) this.publish({ ...this.state, refreshing: false });
    }
  }

  setBackgroundRetention(enabled: boolean): void {
    if (this.backgroundRetention === enabled) return;
    this.backgroundRetention = enabled;
    if (enabled) {
      this.syncSession();
      void this.refresh();
    } else if (!this.foreground) {
      this.cancelRefresh();
      if (this.state.refreshing) this.publish({ ...this.state, refreshing: false });
    }
  }

  confirmRegistration(registration: { registrationId: string; epoch: number } | null): void {
    if (!this.current(this.owner) || (this.registration?.registrationId === registration?.registrationId
      && this.registration?.epoch === registration?.epoch)) return;
    this.registration = registration;
    if (this.state.denied.size) this.publish({ ...this.state, denied: new Map() });
  }

  noteHostAccess({ session, registrationId, hostId, failure }: ComputerAccessCheck): void {
    if (!this.current(this.owner) || !sameLogin(this.owner, session) || this.registration?.registrationId !== registrationId) return;
    const denied = new Map(this.state.denied);
    if (failure === null) {
      if (!denied.delete(hostId)) return;
    } else {
      if (!hostAccessDenied(failure)) return;
      denied.set(hostId, failure);
    }
    this.publish({ ...this.state, denied });
  }

  refresh(): Promise<void> {
    return this.loadList(0);
  }

  loadPreferences(hostIds: readonly string[]): void {
    const owner = this.owner;
    if (!owner || !this.current(owner)) return;
    for (const hostId of hostIds) {
      if (!HOST_ID.test(hostId) || this.state.preferences.has(hostId)) continue;
      const key = computerDisplayStorageKey(owner, hostId);
      if (this.queues.has(key)) {
        void this.queues.get(key)?.then(() => { if (this.current(owner)) this.loadPreferences([hostId]); });
        continue;
      }
      void this.enqueue(key, async () => {
        try {
          this.notePreference(owner, hostId, parsePreference(await this.options.storage.get(key)));
        } catch {
          this.notePreference(owner, hostId, null);
        }
      });
    }
  }

  async savePreference(hostId: string, patch: Partial<DisplayPreference>, loginSessionId: string): Promise<boolean> {
    const owner = this.owner;
    const name = patch.displayNameOverride?.trim();
    if (!owner || owner.loginSessionId !== loginSessionId || !this.canEdit(owner, hostId)
      || (name !== undefined && !isValidComputerName(name)) || (patch.iconKey !== undefined && !isComputerIcon(patch.iconKey))) return false;
    const key = computerDisplayStorageKey(owner, hostId);
    let saved = false;
    try {
      await this.enqueue(key, async () => {
        if (!this.canEdit(owner, hostId)) return;
        const previous = parsePreference(await this.options.storage.get(key));
        if (!this.canEdit(owner, hostId)) return;
        const next = { displayNameOverride: name ?? previous.displayNameOverride, iconKey: patch.iconKey ?? previous.iconKey };
        if (next.displayNameOverride || next.iconKey !== defaults.iconKey) {
          await this.options.storage.set(key, JSON.stringify({ version: 1, ...next }));
        } else {
          await this.options.storage.delete(key);
        }
        if (!this.current(owner)) return;
        this.notePreference(owner, hostId, next);
        saved = true;
      });
    } catch { return false; }
    return saved;
  }

  private canEdit(owner: Owner, hostId: string): boolean {
    return this.current(owner) && HOST_ID.test(hostId) && this.state.rows?.some(row => row.hostId === hostId) === true;
  }

  private current(owner: Owner | null): boolean {
    return owner !== null && this.owner === owner && sameLogin(owner, this.options.account.getAuthorizedSession());
  }

  private cancelRefresh(): void {
    this.request?.controller.abort();
    this.request = null;
    clearTimeout(this.retry);
    clearTimeout(this.presenceExpiry);
  }

  private expirePresence(): void {
    clearTimeout(this.presenceExpiry);
    const now = platformMonotonicNow(), wallNow = Date.now();
    const presence = new Map<string, ComputerPresenceSample>();
    let nextExpiry = Infinity;
    for (const [hostId, sample] of this.state.presence) {
      const remaining = presenceRemaining(sample, now, wallNow);
      if (remaining <= 0) continue;
      presence.set(hostId, sample);
      nextExpiry = Math.min(nextExpiry, remaining);
    }
    if (Number.isFinite(nextExpiry)) this.presenceExpiry = setTimeout(() => this.expirePresence(), Math.ceil(nextExpiry));
    if (presence.size !== this.state.presence.size) this.publish({ ...this.state, presence });
  }

  private loadList(attempt: number): Promise<void> {
    const owner = this.owner;
    if (!owner || (!this.foreground && !this.backgroundRetention) || !this.current(owner)) return Promise.resolve();
    if (this.request) return this.request.done;
    clearTimeout(this.retry);
    const controller = new AbortController();
    const { signal } = controller;
    const done = Promise.resolve().then(async () => {
      if (signal.aborted) return;
      // Measure from before the request so transit and proof setup never extend Gateway freshness.
      const observedAt = platformMonotonicNow(), wallObservedAt = Date.now();
      const result = await this.options.account.listComputerDirectory({ signal })
        .catch(() => ({ ok: false, error: "network", recoverable: true } as const));
      if (signal.aborted || !this.current(owner)) return;
      this.request = null;
      const presence = new Map<string, ComputerPresenceSample>();
      if (result.ok) {
        const { rows, presence: observations } = result.value;
        this.presenceSupported = observations !== null;
        const ids = new Set(rows.map(row => row.hostId));
        const denied = new Map([...this.state.denied].filter(([hostId]) => ids.has(hostId)));
        const now = platformMonotonicNow(), wallNow = Date.now();
        for (const { hostId, state, validForMs } of observations ?? []) {
          const sample = { state, observedAt, expiresAt: observedAt + validForMs,
            wallObservedAt, wallExpiresAt: wallObservedAt + validForMs };
          if (presenceRemaining(sample, now, wallNow) > 0) presence.set(hostId, sample);
        }
        this.publish({ ...this.state, rows, presence, checkedAt: wallNow, failure: null, refreshing: false, denied });
        if (!this.current(owner)) return;
        this.options.onListVerified(rows.filter(row => allowsCachedHost(row, owner.accountId)).map(row => row.hostId));
        this.loadPreferences([...ids]);
      } else {
        this.publish({ ...this.state, presence, failure: result, refreshing: false });
      }
      if (!this.current(owner) || (!this.foreground && !this.backgroundRetention)) return;
      this.expirePresence();
      if (this.request) return;
      const delay = retryDelays[attempt];
      const retry = result.ok ? result.value.rows.some(row => row.pendingModeOperationId !== null) : result.recoverable;
      if (delay !== undefined && retry) this.retry = setTimeout(() => void this.loadList(attempt + 1), delay);
      else if (this.backgroundRetention || (this.presenceSupported && (result.ok || retry))) {
        this.retry = setTimeout(() => void this.loadList(0), PLATFORM_INSTANCE_PRESENCE_MS / 2);
      }
    });
    this.request = { controller, done };
    this.publish({ ...this.state, refreshing: true });
    return done;
  }

  private notePreference(owner: Owner, hostId: string, preference: DisplayPreference | null): void {
    if (!this.current(owner)) return;
    this.publish({ ...this.state, preferences: new Map(this.state.preferences).set(hostId, preference) });
  }

  private enqueue(key: string, job: () => Promise<void>): Promise<void> {
    const next = (this.queues.get(key) ?? Promise.resolve()).then(job);
    const settled = next.catch(() => {}).then(() => { if (this.queues.get(key) === settled) this.queues.delete(key); });
    this.queues.set(key, settled);
    return next;
  }

  private publish(state: PlatformComputersSnapshot): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
}

export const emptyComputers = () => empty;
export const noComputersSubscription = () => () => {};
