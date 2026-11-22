import type { PlatformSessionRecord } from "../contracts/platform-session.ts";
import type { KeyValueStore } from "../contracts/storage.ts";
import { parsePlatformScope, platformScopeMatches, type PlatformScope } from "./platform-scope.ts";

export const PLATFORM_RECENT_STORAGE_KEY = "dsh-mobile.platform.recent-sessions.v1";
const MAX_HOSTS = 6;
const MAX_SESSIONS = 12;
const MAX_TITLE = 160;

type SessionOwner = Pick<PlatformSessionRecord, "platformId" | "platformOrigin" | "accountId" | "deviceId" | "deviceKeyFingerprint" | "loginSessionId">;
type Registration = { registrationId: string; epoch: number };

export interface RecentPlatformSession {
  readonly sessionId: string;
  readonly title?: string;
  readonly updatedAt?: number;
  readonly openedAt: number;
}

type SessionSummary = Omit<RecentPlatformSession, "openedAt">;

export interface RecentPlatformHost {
  readonly hostId: string;
  readonly displayName: string;
  readonly sessions: readonly RecentPlatformSession[];
}

interface StoredHost extends RecentPlatformHost {
  readonly scope: PlatformScope;
  readonly registrationEpoch: number;
}

export interface PlatformRecentSnapshot {
  readonly preferredHostId: string | null;
  readonly autoConnectSuppressed: boolean;
  readonly hosts: readonly RecentPlatformHost[];
}

interface StoredSnapshot extends PlatformRecentSnapshot {
  readonly hosts: readonly StoredHost[];
}

const empty: StoredSnapshot = { preferredHostId: null, autoConnectSuppressed: false, hosts: [] };

function ownerKey(session: SessionOwner): string {
  return JSON.stringify([session.platformOrigin, session.platformId, session.accountId, session.deviceId,
    session.deviceKeyFingerprint, session.loginSessionId]);
}

function timestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
}

function summary(row: SessionSummary, openedAt: number): RecentPlatformSession {
  const title = row.title?.trim().slice(0, MAX_TITLE);
  return { sessionId: row.sessionId, openedAt, ...(title ? { title } : {}),
    ...(timestamp(row.updatedAt) ? { updatedAt: row.updatedAt } : {}) };
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function parseSession(value: unknown): RecentPlatformSession | null {
  const row = record(value);
  if (!row || typeof row.sessionId !== "string" || !row.sessionId || row.sessionId.length > 512 || !timestamp(row.openedAt)) return null;
  return summary({ sessionId: row.sessionId, ...(typeof row.title === "string" ? { title: row.title } : {}),
    ...(timestamp(row.updatedAt) ? { updatedAt: row.updatedAt } : {}) }, row.openedAt);
}

function parseSnapshot(raw: string, owner: SessionOwner): StoredSnapshot | null {
  try {
    const parsed = record(JSON.parse(raw));
    if (!parsed || parsed.version !== 1 || parsed.owner !== ownerKey(owner) || !Array.isArray(parsed.hosts)) return null;
    const hosts: StoredHost[] = [];
    for (const value of parsed.hosts.slice(0, MAX_HOSTS)) {
      const row = record(value);
      if (!row || typeof row.displayName !== "string" || !timestamp(row.registrationEpoch) || !Array.isArray(row.sessions)) continue;
      const scope = parsePlatformScope(row.scope);
      if (!scope.ok || scope.scope.accountId !== owner.accountId || hosts.some(host => host.hostId === scope.scope.hostId)) continue;
      const sessions = row.sessions.slice(0, MAX_SESSIONS).map(parseSession).filter(item => item !== null);
      hosts.push({ hostId: scope.scope.hostId, displayName: row.displayName.slice(0, MAX_TITLE) || scope.scope.hostId,
        scope: scope.scope, registrationEpoch: row.registrationEpoch, sessions });
    }
    const preferredHostId = hosts.find(host => host.hostId === parsed.preferredHostId)?.hostId ?? null;
    return { hosts, preferredHostId, autoConnectSuppressed: parsed.autoConnectSuppressed === true };
  } catch {
    return null;
  }
}

/** Encrypted, local-only summaries. The authenticated business store is their only producer. */
export class PlatformRecentSessions {
  private state = empty;
  private owner: SessionOwner | null = null;
  private registration: Registration | null = null;
  private pending = Promise.resolve();
  private readonly listeners = new Set<() => void>();

  private readonly storage: KeyValueStore;
  private readonly now: () => number;

  constructor(storage: KeyValueStore, now = Date.now) {
    this.storage = storage;
    this.now = now;
  }

  async init(session: SessionOwner | null): Promise<void> {
    this.owner = session;
    try {
      const raw = await this.storage.get(PLATFORM_RECENT_STORAGE_KEY);
      if (raw === null) return;
      const cached = session && parseSnapshot(raw, session);
      if (cached) this.publish(cached);
      else await this.storage.delete(PLATFORM_RECENT_STORAGE_KEY);
    } catch { /* An unreadable optional cache must not block startup. */ }
  }

  readonly getSnapshot = (): PlatformRecentSnapshot => this.state;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  setSession(session: SessionOwner | null): void {
    if (session === this.owner || (session && this.owner && ownerKey(this.owner) === ownerKey(session))) return;
    this.owner = session;
    this.registration = null;
    this.commit(empty);
  }

  /** Await queued writes before removing the cache as part of durable login retirement. */
  async retireLogin(): Promise<void> {
    await this.pending;
    await this.storage.delete(PLATFORM_RECENT_STORAGE_KEY);
  }

  confirmRegistration(registration: Registration | null): boolean {
    const previous = this.registration;
    this.registration = registration;
    this.filterHosts(host => registration !== null && host.scope.registrationId === registration.registrationId
      && host.registrationEpoch === registration.epoch);
    return registration === null || (previous !== null && (previous.registrationId !== registration.registrationId || previous.epoch !== registration.epoch));
  }

  recordConnection(scope: PlatformScope, displayName: string | undefined, preferred: boolean): void {
    const registration = this.registration;
    if (!this.owner || scope.accountId !== this.owner.accountId || scope.registrationId !== registration?.registrationId) return;
    const previous = this.state.hosts.find(host => host.hostId === scope.hostId);
    const sameScope = previous && platformScopeMatches(previous.scope, scope);
    const label = displayName?.trim().slice(0, MAX_TITLE) || (sameScope ? previous.displayName : scope.hostId);
    if (sameScope && previous.displayName === label && (!preferred || this.state.preferredHostId === scope.hostId)) return;
    const host: StoredHost = { hostId: scope.hostId, displayName: label, scope: {
      schemaVersion: scope.schemaVersion, accountId: scope.accountId, hostId: scope.hostId,
      registrationId: scope.registrationId, bindingId: scope.bindingId,
    }, registrationEpoch: registration.epoch, sessions: sameScope ? previous.sessions : [] };
    const hosts = [host, ...this.state.hosts.filter(item => item.hostId !== scope.hostId)].slice(0, MAX_HOSTS);
    const preferredHostId = preferred ? scope.hostId : hosts.find(item => item.hostId === this.state.preferredHostId)?.hostId ?? null;
    this.commit({ hosts, preferredHostId, autoConnectSuppressed: preferred ? false : this.state.autoConnectSuppressed });
  }

  setPreferred(hostId: string | null): void {
    if (hostId !== null && !this.state.hosts.some(host => host.hostId === hostId)) return;
    const autoConnectSuppressed = hostId === null;
    if (hostId === this.state.preferredHostId && autoConnectSuppressed === this.state.autoConnectSuppressed) return;
    this.commit({ ...this.state, preferredHostId: hostId, autoConnectSuppressed });
  }

  recordOpened(scope: PlatformScope, row: SessionSummary): void {
    this.updateSessions(scope, sessions => [summary(row, this.now()), ...sessions.filter(item => item.sessionId !== row.sessionId)].slice(0, MAX_SESSIONS));
  }

  reconcileSessions(scope: PlatformScope, rows: readonly SessionSummary[]): void {
    const authorized = new Map(rows.map(row => [row.sessionId, row]));
    this.updateSessions(scope, sessions => sessions.flatMap(cached => {
      const live = authorized.get(cached.sessionId);
      return live ? [summary(live, cached.openedAt)] : [];
    }));
  }

  forgetSession(scope: PlatformScope, sessionId: string): void {
    this.updateSessions(scope, sessions => sessions.filter(row => row.sessionId !== sessionId));
  }

  forgetHost(hostId: string): void {
    this.filterHosts(host => host.hostId !== hostId);
  }

  reconcileHosts(allowedHostIds: readonly string[]): void {
    const allowed = new Set(allowedHostIds);
    this.filterHosts(host => allowed.has(host.hostId));
  }

  private updateSessions(scope: PlatformScope, update: (sessions: StoredHost["sessions"]) => StoredHost["sessions"]): void {
    const current = this.state.hosts.find(host => platformScopeMatches(host.scope, scope));
    if (!current) return;
    const sessions = update(current.sessions);
    if (JSON.stringify(sessions) === JSON.stringify(current.sessions)) return;
    this.commit({ ...this.state, hosts: this.state.hosts.map(host => host === current ? { ...host, sessions } : host) });
  }

  private filterHosts(keep: (host: StoredHost) => boolean): void {
    const hosts = this.state.hosts.filter(keep);
    if (hosts.length === this.state.hosts.length) return;
    const preferredHostId = hosts.some(host => host.hostId === this.state.preferredHostId) ? this.state.preferredHostId : null;
    this.commit({ ...this.state, hosts, preferredHostId });
  }

  private publish(state: StoredSnapshot): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }

  private commit(state: StoredSnapshot): void {
    const owner = this.owner;
    const value = owner && (state.hosts.length || state.autoConnectSuppressed)
      ? JSON.stringify({ version: 1, owner: ownerKey(owner), ...state }) : null;
    this.pending = this.pending.then(() => value === null ? this.storage.delete(PLATFORM_RECENT_STORAGE_KEY)
      : this.storage.set(PLATFORM_RECENT_STORAGE_KEY, value)).catch(() => { /* Keep online access independent of local cache I/O. */ });
    if (this.state !== state) this.publish(state);
  }
}
