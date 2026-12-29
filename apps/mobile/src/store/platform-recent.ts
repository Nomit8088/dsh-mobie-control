import { platformBindingIdFromDigest, platformBindingIdInput, toHex, utf8, type SessionPage } from "@dsh-mobile/protocol";
import { sha256 } from "@noble/hashes/sha2.js";
import { createChatReducer } from "../chat/index.ts";
import { messageText } from "../chat/message-quote.ts";
import { isHumanUserMessage } from "../chat/parse.ts";
import { historyCursor } from "../chat/transcript.ts";
import type { PlatformSessionRecord } from "../contracts/platform-session.ts";
import type { KeyValueStore } from "../contracts/storage.ts";
import { parsePlatformScope, platformScopeMatches, type PlatformScope } from "./platform-scope.ts";

// Keep the established encrypted key so a v1 snapshot can migrate in one atomic write.
export const PLATFORM_RECENT_STORAGE_KEY = "dsh-mobile.platform.recent-sessions.v1";
// The native platform KV rewrites one AtomicFile. Cap plaintext before AES-GCM and base64.
const MAX_RECORD_BYTES = 512 * 1024;
const MAX_HOSTS = 6;
const MAX_RECENT_SESSIONS = 12;
const MAX_SESSION_ROWS = 80;
const MAX_WORKSPACES = 32;
const MAX_RECENT_WORKSPACES = 12;
const MAX_HISTORIES = 8;
const MAX_MESSAGES = 60;
const MAX_TITLE = 160;
const MAX_ID = 512;
const MAX_MESSAGE_TEXT = 32 * 1024;
const MAX_MESSAGE_BYTES = 48 * 1024;

// JSON UTF-8 budgets, before the native store encrypts and base64 encodes the record.
const RECENT_BYTES = 8 * 1024;
const DIRECTORY_BYTES = 16 * 1024;
const WORKSPACE_BYTES = 8 * 1024;
const HISTORY_BYTES = 128 * 1024;

type SessionOwner = Pick<PlatformSessionRecord, "platformId" | "platformOrigin" | "accountId" | "deviceId" | "deviceKeyFingerprint" | "loginSessionId">;
type Registration = { registrationId: string; epoch: number };

export interface OfflinePlatformSession {
  readonly sessionId: string;
  readonly title?: string;
  readonly updatedAt?: number;
  readonly workspaceId?: string;
  readonly pinned?: boolean;
}

export interface RecentPlatformSession extends OfflinePlatformSession {
  readonly openedAt: number;
}

export interface OfflinePlatformWorkspace {
  readonly workspaceId: string;
  readonly title: string;
  readonly sessionCount: number;
}

export type OfflinePlatformTruncationReason = "cache" | "source";

export interface OfflinePlatformMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly time?: number;
  readonly truncated?: true;
  readonly truncatedBy?: OfflinePlatformTruncationReason;
}

export interface OfflinePlatformHistory {
  readonly savedAt: number;
  readonly partial: boolean;
  readonly messages: readonly OfflinePlatformMessage[];
}

interface StoredHistory extends OfflinePlatformHistory {
  readonly sessionId: string;
}

export interface RecentPlatformHost {
  readonly hostId: string;
  readonly displayName: string;
  readonly sessions: readonly RecentPlatformSession[];
  readonly sessionList: readonly OfflinePlatformSession[] | null;
  readonly listSyncedAt?: number;
  readonly workspaces: readonly OfflinePlatformWorkspace[] | null;
  readonly preferredWorkspaceId?: string;
  readonly recentWorkspaces?: readonly { workspaceId: string; selectedAt: number }[];
  readonly listPartial: boolean;
}

interface StoredHost extends RecentPlatformHost {
  readonly scope: PlatformScope;
  readonly registrationEpoch: number;
  readonly histories: readonly StoredHistory[];
}

export interface PlatformRecentSnapshot {
  readonly preferredHostId: string | null;
  readonly autoConnectSuppressed: boolean;
  readonly hosts: readonly RecentPlatformHost[];
}

interface StoredSnapshot extends PlatformRecentSnapshot {
  readonly hosts: readonly StoredHost[];
}

/** Ephemeral reader state. Never serialize this with the offline transcript. */
export interface SessionReader {
  offset: number;
  anchor?: string;
  newest?: string;
  draft?: { saved: string; text: string; limit: number; rich: boolean };
}

const empty: StoredSnapshot = { preferredHostId: null, autoConnectSuppressed: false, hosts: [] };

function ownerKey(session: SessionOwner): string {
  return JSON.stringify([session.platformOrigin, session.platformId, session.accountId, session.deviceId,
    session.deviceKeyFingerprint, session.loginSessionId]);
}

function belongsToOwner(scope: PlatformScope, owner: SessionOwner): boolean {
  const { platformId } = owner;
  return platformId !== null && scope.accountId === owner.accountId && scope.bindingId === platformBindingIdFromDigest(toHex(sha256(utf8(
    platformBindingIdInput({ ...owner, platformId, hostId: scope.hostId, registrationId: scope.registrationId }),
  ))));
}

function matchesRegistration(host: StoredHost, registration: Registration | null): boolean {
  return registration !== null && host.scope.registrationId === registration.registrationId && host.registrationEpoch === registration.epoch;
}

function timestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function id(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_ID;
}

function clip(value: string, max: number): string {
  if (value.length <= max) return value;
  const last = value.charCodeAt(max - 1);
  return value.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

function jsonBytes(value: unknown): number {
  return utf8(JSON.stringify(value)).length;
}

function clipMessage(text: string): string {
  const limited = clip(text, MAX_MESSAGE_TEXT);
  if (jsonBytes(limited) <= MAX_MESSAGE_BYTES) return limited;
  let low = 0;
  let high = limited.length;
  while (low + 1 < high) {
    const middle = Math.floor((low + high) / 2);
    if (jsonBytes(clip(limited, middle)) <= MAX_MESSAGE_BYTES) low = middle;
    else high = middle;
  }
  return clip(limited, low);
}

function boundedPrefix<T>(items: readonly T[], maxItems: number, maxBytes: number): T[] {
  const result: T[] = [];
  let bytes = 2; // Array delimiters.
  for (const item of items) {
    if (result.length >= maxItems) break;
    bytes += jsonBytes(item) + (result.length ? 1 : 0);
    if (bytes > maxBytes) break;
    result.push(item);
  }
  return result;
}

function projectSession(value: unknown): OfflinePlatformSession | null {
  const row = record(value);
  if (!row || !id(row.sessionId)) return null;
  const title = typeof row.title === "string" ? clip(row.title.trim(), MAX_TITLE) : "";
  return { sessionId: row.sessionId, ...(title ? { title } : {}),
    ...(timestamp(row.updatedAt) ? { updatedAt: row.updatedAt } : {}),
    ...(id(row.workspaceId) ? { workspaceId: row.workspaceId } : {}),
    ...(row.pinned === true ? { pinned: true } : {}) };
}

function projectRecent(value: unknown): RecentPlatformSession | null {
  const row = record(value);
  if (!row || !timestamp(row.openedAt)) return null;
  const session = projectSession(row);
  return session && { ...session, openedAt: row.openedAt };
}

function projectWorkspace(value: unknown): OfflinePlatformWorkspace | null {
  const row = record(value);
  if (!row || !id(row.workspaceId) || typeof row.title !== "string" || typeof row.sessionCount !== "number"
    || !Number.isSafeInteger(row.sessionCount) || row.sessionCount < 0) return null;
  return { workspaceId: row.workspaceId, title: clip(row.title, MAX_TITLE), sessionCount: row.sessionCount };
}

function projectHistory(value: unknown): StoredHistory | null {
  const row = record(value);
  if (!row || !id(row.sessionId) || !timestamp(row.savedAt) || typeof row.partial !== "boolean" || !Array.isArray(row.messages)) return null;
  const messages: OfflinePlatformMessage[] = [];
  let partial = row.partial || row.messages.length > MAX_MESSAGES;
  for (const entry of row.messages.slice(-MAX_MESSAGES).reverse()) {
    const message = record(entry);
    if (!message || (message.role !== "user" && message.role !== "assistant") || typeof message.text !== "string" || !message.text.trim()) return null;
    const text = clipMessage(message.text);
    const cacheClipped = text !== message.text;
    const explicitCache = message.truncatedBy === "cache";
    const explicitSource = message.truncatedBy === "source";
    const truncated = message.truncated === true || cacheClipped;
    const truncatedBy: OfflinePlatformTruncationReason | undefined = cacheClipped || explicitCache
      ? "cache"
      : explicitSource
        ? "source"
        : undefined;
    partial ||= truncated;
    if (!text.trim()) continue;
    messages.push({ role: message.role, text, ...(timestamp(message.time) && message.time > 0 ? { time: message.time } : {}),
      ...(truncated ? { truncated: true } : {}),
      ...(truncated && truncatedBy ? { truncatedBy } : {}) });
  }
  const tail = boundedPrefix(messages, MAX_MESSAGES, HISTORY_BYTES);
  return { sessionId: row.sessionId, savedAt: row.savedAt, partial: partial || messages.length > tail.length, messages: tail.reverse() };
}

function parseSnapshot(raw: string, owner: SessionOwner): StoredSnapshot | null {
  try {
    // Legacy records already had a small row count, but could exceed the v2 byte budget.
    if (raw.length > MAX_RECORD_BYTES * 2) return null;
    const parsed = record(JSON.parse(raw));
    if (!parsed || (parsed.version !== 1 && parsed.version !== 2) || parsed.owner !== ownerKey(owner) || !Array.isArray(parsed.hosts)) return null;
    const hosts: StoredHost[] = [];
    for (const value of parsed.hosts.slice(0, MAX_HOSTS)) {
      const row = record(value);
      if (!row || typeof row.displayName !== "string" || !timestamp(row.registrationEpoch) || !Array.isArray(row.sessions)) continue;
      const scope = parsePlatformScope(row.scope);
      if (!scope.ok || !belongsToOwner(scope.scope, owner) || hosts.some(host => host.hostId === scope.scope.hostId)) continue;
      const sessions = boundedPrefix(row.sessions.slice(0, MAX_RECENT_SESSIONS).map(projectRecent).filter(item => item !== null),
        MAX_RECENT_SESSIONS, RECENT_BYTES);
      const list = parsed.version === 2 && Array.isArray(row.sessionList) ? row.sessionList : null;
      const registry = parsed.version === 2 && Array.isArray(row.workspaces) ? row.workspaces : null;
      const sessionList = list && boundedPrefix(list.slice(0, MAX_SESSION_ROWS).map(projectSession).filter(item => item !== null),
        MAX_SESSION_ROWS, DIRECTORY_BYTES);
      const workspaces = registry && boundedPrefix(registry.slice(0, MAX_WORKSPACES).map(projectWorkspace).filter(item => item !== null),
        MAX_WORKSPACES, WORKSPACE_BYTES);
      const recentWorkspaces = parsed.version === 2 && Array.isArray(row.recentWorkspaces)
        ? row.recentWorkspaces.slice(0, MAX_RECENT_WORKSPACES).flatMap(value => {
          const entry = record(value);
          return entry && id(entry.workspaceId) && timestamp(entry.selectedAt)
            ? [{ workspaceId: entry.workspaceId, selectedAt: entry.selectedAt }] : [];
        }) : [];
      const histories = parsed.version === 2 && Array.isArray(row.histories)
        ? row.histories.slice(0, MAX_HISTORIES).map(projectHistory).filter(item => item !== null) : [];
      const listPartial = parsed.version === 2 && (row.listPartial === true || list?.length !== sessionList?.length
        || registry?.length !== workspaces?.length);
      hosts.push({ hostId: scope.scope.hostId, displayName: clip(row.displayName, MAX_TITLE) || scope.scope.hostId,
        scope: scope.scope, registrationEpoch: row.registrationEpoch, sessions, sessionList, workspaces, histories, listPartial,
        ...(sessionList && timestamp(row.listSyncedAt) && { listSyncedAt: row.listSyncedAt }),
        ...(recentWorkspaces.length && { recentWorkspaces }),
        ...(parsed.version === 2 && id(row.preferredWorkspaceId) ? { preferredWorkspaceId: row.preferredWorkspaceId } : {}) });
    }
    return {
      hosts,
      preferredHostId: hosts.find(host => host.hostId === parsed.preferredHostId)?.hostId ?? null,
      autoConnectSuppressed: parsed.autoConnectSuppressed === true,
    };
  } catch {
    return null;
  }
}

function fitRecord(initial: StoredSnapshot, owner: SessionOwner | null) {
  let state = initial;
  if (!owner) return { state: empty, value: null };
  const ownerId = ownerKey(owner);
  while (state.hosts.length || state.autoConnectSuppressed) {
    const value = JSON.stringify({ version: 2, owner: ownerId, ...state });
    if (utf8(value).length <= MAX_RECORD_BYTES) return { state, value };
    const oldest = state.hosts.flatMap(host => host.histories.map(history => ({ host, history })))
      .reduce<{ host: StoredHost; history: StoredHistory } | null>((prior, row) =>
        !prior || row.history.savedAt <= prior.history.savedAt ? row : prior, null);
    if (oldest) {
      state = { ...state, hosts: state.hosts.map(host => host === oldest.host
        ? { ...host, histories: host.histories.filter(history => history !== oldest.history) } : host) };
      continue;
    }
    const evicted = state.hosts.slice().reverse().find(host => host.hostId !== state.preferredHostId) ?? state.hosts.at(-1);
    if (!evicted) break;
    const hosts = state.hosts.filter(host => host !== evicted);
    state = { ...state, hosts, preferredHostId: evicted.hostId === state.preferredHostId ? null : state.preferredHostId };
  }
  return { state, value: null };
}

/** Local read-only projection using the Android platform encrypted store. */
export class PlatformRecentSessions {
  private state = empty;
  private snapshot: PlatformRecentSnapshot = empty;
  private owner: SessionOwner | null = null;
  private registration: Registration | null | undefined;
  private pending = Promise.resolve();
  private revision = 0;
  private readonly listeners = new Set<() => void>();
  private readonly readers = new Map<string, { hostId: string; sessionId: string; bindingId: string; reader: SessionReader }>();

  private readonly storage: KeyValueStore;
  private readonly now: () => number;

  constructor(storage: KeyValueStore, now = Date.now) {
    this.storage = storage;
    this.now = now;
  }

  async init(session: SessionOwner | null): Promise<void> {
    this.owner = session;
    this.registration = undefined;
    const revision = ++this.revision;
    if (this.state !== empty) this.publish(empty);
    try {
      const raw = await this.storage.get(PLATFORM_RECENT_STORAGE_KEY).catch(() => undefined);
      if (this.revision !== revision || raw === null) return;
      const cached = raw !== undefined && session && parseSnapshot(raw, session);
      const fitted = fitRecord(cached || empty, session);
      const registration = this.registration;
      const hosts = registration === undefined ? fitted.state.hosts
        : fitted.state.hosts.filter(host => matchesRegistration(host, registration));
      const state = hosts === fitted.state.hosts ? fitted.state : { ...fitted.state, hosts,
        preferredHostId: hosts.find(host => host.hostId === fitted.state.preferredHostId)?.hostId ?? null };
      if (state !== fitted.state || fitted.value !== raw) {
        this.commit(state);
        await this.pending;
      } else this.publish(state);
    } catch { /* An unreadable optional cache must not block startup. */ }
  }

  readonly getSnapshot = (): PlatformRecentSnapshot => this.snapshot;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  hasCachedHost(session: SessionOwner, allowed: (hostId: string) => boolean): boolean {
    return this.owner !== null && ownerKey(this.owner) === ownerKey(session)
      && this.state.hosts.some(host => allowed(host.hostId));
  }

  getCachedScope(hostId: string): PlatformScope | null {
    const host = this.state.hosts.find(row => row.hostId === hostId);
    return host ? { ...host.scope } : null;
  }

  getCachedHostScope(hostId: string): { scope: PlatformScope; registrationEpoch: number } | null {
    const host = this.state.hosts.find(row => row.hostId === hostId);
    return host ? { scope: { ...host.scope }, registrationEpoch: host.registrationEpoch } : null;
  }

  isCacheTarget(hostId: string, sessionId: string, bindingId?: string): boolean {
    const host = this.cachedHost(hostId, bindingId);
    return !!host && (host.sessions.some(row => row.sessionId === sessionId)
      || host.sessionList?.some(row => row.sessionId === sessionId) === true
      || host.histories.some(row => row.sessionId === sessionId));
  }

  getHistory(hostId: string, sessionId: string, bindingId?: string): OfflinePlatformHistory | null {
    const history = this.cachedHost(hostId, bindingId)?.histories.find(row => row.sessionId === sessionId);
    return history ? { savedAt: history.savedAt, partial: history.partial, messages: history.messages } : null;
  }

  readerFor(hostId: string, sessionId: string, bindingId: string): SessionReader | undefined {
    if (!this.isCacheTarget(hostId, sessionId, bindingId)) return undefined;
    const key = JSON.stringify([hostId, bindingId, sessionId]);
    const entry = this.readers.get(key) ?? { hostId, sessionId, bindingId, reader: { offset: 0 } };
    this.readers.delete(key);
    this.readers.set(key, entry);
    if (this.readers.size > 5) this.readers.delete(this.readers.keys().next().value!);
    return entry.reader;
  }

  private cachedHost(hostId: string, bindingId?: string): StoredHost | undefined {
    return this.state.hosts.find(host => host.hostId === hostId && (bindingId === undefined || host.scope.bindingId === bindingId));
  }

  setSession(session: SessionOwner | null): void {
    if (session === this.owner || (session && this.owner && ownerKey(this.owner) === ownerKey(session))) return;
    this.owner = session;
    this.registration = undefined;
    this.commit(empty);
  }

  /** Await queued writes before removing the cache as part of durable login retirement. */
  async retireLogin(): Promise<void> {
    this.owner = null;
    this.registration = null;
    ++this.revision;
    const pending = this.pending.then(() => this.storage.delete(PLATFORM_RECENT_STORAGE_KEY));
    this.pending = pending.catch(() => {});
    if (this.state !== empty) this.publish(empty);
    await pending;
  }

  confirmRegistration(registration: Registration | null): boolean {
    const previous = this.registration;
    this.registration = registration;
    this.filterHosts(host => matchesRegistration(host, registration));
    return registration === null || (previous != null && (previous.registrationId !== registration.registrationId || previous.epoch !== registration.epoch));
  }

  recordConnection(scope: PlatformScope, displayName: string | undefined, preferred: boolean): void {
    const registration = this.registration;
    if (!this.owner || !registration || scope.registrationId !== registration.registrationId || !belongsToOwner(scope, this.owner)) return;
    const previous = this.cachedHost(scope.hostId);
    const current = previous && matchesRegistration(previous, registration) && platformScopeMatches(previous.scope, scope) ? previous : undefined;
    const label = (displayName && clip(displayName.trim(), MAX_TITLE)) || current?.displayName || scope.hostId;
    if (current && current.displayName === label && (!preferred || (this.state.preferredHostId === scope.hostId && !this.state.autoConnectSuppressed))) return;
    const host: StoredHost = { hostId: scope.hostId, displayName: label, scope: {
      schemaVersion: scope.schemaVersion, accountId: scope.accountId, hostId: scope.hostId,
      registrationId: scope.registrationId, bindingId: scope.bindingId,
    }, registrationEpoch: registration.epoch, sessions: current?.sessions ?? [], sessionList: current?.sessionList ?? null,
    workspaces: current?.workspaces ?? null, histories: current?.histories ?? [], listPartial: current?.listPartial ?? false,
      ...(current?.listSyncedAt !== undefined && { listSyncedAt: current.listSyncedAt }),
      ...(current?.recentWorkspaces && { recentWorkspaces: current.recentWorkspaces }),
      ...(current?.preferredWorkspaceId ? { preferredWorkspaceId: current.preferredWorkspaceId } : {}) };
    const hosts = [host, ...this.state.hosts.filter(item => item.hostId !== scope.hostId)].slice(0, MAX_HOSTS);
    const preferredHostId = preferred ? scope.hostId : hosts.find(item => item.hostId === this.state.preferredHostId)?.hostId ?? null;
    this.commit({ hosts, preferredHostId, autoConnectSuppressed: preferred ? false : this.state.autoConnectSuppressed });
  }

  setPreferred(hostId: string | null): void {
    if (hostId !== null && !this.cachedHost(hostId)) return;
    const autoConnectSuppressed = hostId === null;
    if (hostId === this.state.preferredHostId && autoConnectSuppressed === this.state.autoConnectSuppressed) return;
    this.commit({ ...this.state, preferredHostId: hostId, autoConnectSuppressed });
  }

  setPreferredWorkspace(scope: PlatformScope, workspaceId: string | null, recordRecent = true): void {
    if (workspaceId !== null && !id(workspaceId)) return;
    this.updateHost(scope, host => {
      const { preferredWorkspaceId, ...rest } = host;
      if (workspaceId === null) return rest;
      if (!recordRecent) return { ...rest, preferredWorkspaceId: workspaceId };
      const previous = host.recentWorkspaces?.filter(row => row.workspaceId !== workspaceId) ?? [];
      return { ...rest, preferredWorkspaceId: workspaceId,
        recentWorkspaces: [{ workspaceId, selectedAt: this.now() }, ...previous].slice(0, MAX_RECENT_WORKSPACES) };
    }, true);
  }

  recordOpened(scope: PlatformScope, row: OfflinePlatformSession): void {
    const recent = projectRecent({ ...row, openedAt: this.now() });
    if (!recent) return;
    this.updateHost(scope, host => ({ ...host, sessions: boundedPrefix(
      [recent, ...host.sessions.filter(item => item.sessionId !== row.sessionId)], MAX_RECENT_SESSIONS, RECENT_BYTES,
    ) }));
  }

  /** Only a successful, unfiltered session/list response replaces the cached session directory. */
  reconcileLists(scope: PlatformScope, rows: readonly OfflinePlatformSession[] | null, registry: readonly OfflinePlatformWorkspace[] | null): void {
    this.updateHost(scope, ({ preferredWorkspaceId, recentWorkspaces, ...host }) => {
      const known = (id: string) => registry === null || registry.some(row => row.workspaceId === id);
      const selected = recentWorkspaces?.filter(entry => known(entry.workspaceId));
      const preference = { ...(preferredWorkspaceId && known(preferredWorkspaceId) && { preferredWorkspaceId }),
        ...(selected?.length && { recentWorkspaces: selected }) };
      const authorized = rows && new Map(rows.map(row => [row.sessionId, projectSession(row)]));
      const workspaces = registry && boundedPrefix(registry.slice(0, MAX_WORKSPACES).map(projectWorkspace).filter(item => item !== null),
        MAX_WORKSPACES, WORKSPACE_BYTES);
      const sessionList = rows && boundedPrefix(rows.slice(0, MAX_SESSION_ROWS).map(projectSession).filter(item => item !== null),
        MAX_SESSION_ROWS, DIRECTORY_BYTES);
      if (!authorized) return { ...host, ...preference, workspaces, listPartial: host.listPartial || registry?.length !== workspaces?.length };
      const sessions = boundedPrefix(host.sessions.flatMap(cached => {
        const live = authorized.get(cached.sessionId);
        return live ? [{ ...live, openedAt: cached.openedAt }] : [];
      }), MAX_RECENT_SESSIONS, RECENT_BYTES);
      const histories = host.histories.filter(history => authorized.get(history.sessionId) != null);
      return { ...host, ...preference, workspaces, sessionList, listSyncedAt: this.now(), sessions, histories,
        listPartial: rows?.length !== sessionList?.length || registry?.length !== workspaces?.length };
    });
  }

  renameSession(scope: PlatformScope, sessionId: string, title: string): void {
    const rename = <T extends OfflinePlatformSession>(row: T): T => row.sessionId === sessionId
      ? { ...row, title: clip(title, MAX_TITLE) } : row;
    this.updateHost(scope, host => {
      const sessionList = host.sessionList && boundedPrefix(host.sessionList.map(rename), MAX_SESSION_ROWS, DIRECTORY_BYTES);
      return { ...host, sessionList, listPartial: host.listPartial || sessionList?.length !== host.sessionList?.length,
        sessions: boundedPrefix(host.sessions.map(rename), MAX_RECENT_SESSIONS, RECENT_BYTES) };
    });
  }

  recordHistory(scope: PlatformScope, sessionId: string, page: SessionPage): void {
    if (!id(sessionId)) return;
    this.updateHost(scope, host => {
      // Apply durable surface replacements as chat does, without the live assistant baseline or projections.
      const reducer = createChatReducer(sessionId);
      const records = page.records.filter(({ event }) => event.type === "user/message" || event.type === "assistant/message" || event.surfaceOp !== undefined);
      reducer.applySnapshot({ records, cursor: historyCursor(page), hasMore: page.hasMore, projections: {} }, sessionId);
      const human = new Set(records.filter(row => row.event.type === "user/message" && isHumanUserMessage(row.event.data))
        .map(row => row.event.seq));
      const clipped = new Set(records.filter(row => row.truncated === true).map(row => row.event.seq));
      const messages = reducer.getState().items.flatMap(item => {
        if (item.kind !== "user" && item.kind !== "assistant") return [];
        const message = messageText(item);
        if (!message || (message.kind === "user" && !human.has(item.seq))) return [];
        const sourceTruncated = message.truncated || clipped.has(item.seq);
        return [{ role: message.kind, text: message.text, time: item.time, truncated: sourceTruncated,
          ...(sourceTruncated ? { truncatedBy: "source" as const } : {}) }];
      });
      const history = projectHistory({ sessionId, savedAt: this.now(), messages, partial: page.hasMore });
      const existing = host.histories.find(row => row.sessionId === sessionId);
      if (!history || (existing?.partial === history.partial && JSON.stringify(existing.messages) === JSON.stringify(history.messages))) return host;
      return { ...host, histories: [history, ...host.histories.filter(row => row !== existing)].slice(0, MAX_HISTORIES) };
    });
  }

  forgetSession(scope: PlatformScope, sessionId: string): void {
    this.updateHost(scope, host => ({ ...host,
      sessions: host.sessions.filter(row => row.sessionId !== sessionId),
      sessionList: host.sessionList?.filter(row => row.sessionId !== sessionId) ?? null,
      histories: host.histories.filter(row => row.sessionId !== sessionId),
    }));
  }

  forgetHost(hostId: string): void {
    this.filterHosts(host => host.hostId !== hostId);
  }

  reconcileHosts(allowedHostIds: readonly string[]): void {
    const allowed = new Set(allowedHostIds);
    this.filterHosts(host => allowed.has(host.hostId));
  }

  private updateHost(scope: PlatformScope, update: (host: StoredHost) => StoredHost, allowUnconfirmedRegistration = false): void {
    const current = this.state.hosts.find(host => platformScopeMatches(host.scope, scope));
    if (!current) return;
    // Browsing preferences can change as soon as a cached host is available on cold start.
    if (!(allowUnconfirmedRegistration && this.registration === undefined) && !matchesRegistration(current, this.registration ?? null)) return;
    const next = update(current);
    if (next === current || JSON.stringify(next) === JSON.stringify(current)) return;
    this.commit({ ...this.state, hosts: this.state.hosts.map(host => host === current ? next : host) });
  }

  private filterHosts(keep: (host: StoredHost) => boolean): void {
    const hosts = this.state.hosts.filter(keep);
    if (hosts.length === this.state.hosts.length) return;
    const preferredHostId = hosts.some(host => host.hostId === this.state.preferredHostId) ? this.state.preferredHostId : null;
    this.commit({ ...this.state, hosts, preferredHostId });
  }

  private publish(state: StoredSnapshot): void {
    this.state = state;
    for (const [key, entry] of this.readers) {
      if (!this.isCacheTarget(entry.hostId, entry.sessionId, entry.bindingId)) this.readers.delete(key);
    }
    this.snapshot = { ...state, hosts: state.hosts.map(({ scope, registrationEpoch, histories, ...host }) => host) };
    for (const listener of this.listeners) listener();
  }

  private commit(initial: StoredSnapshot): void {
    const { state, value } = fitRecord(initial, this.owner);
    const revision = ++this.revision;
    this.pending = this.pending.then(async () => {
      if (this.revision !== revision) return;
      if (value === null) await this.storage.delete(PLATFORM_RECENT_STORAGE_KEY);
      else await this.storage.set(PLATFORM_RECENT_STORAGE_KEY, value);
    }).catch(async () => {
      // If replacement fails, try to remove the old disk value, which may contain revoked rows.
      await this.storage.delete(PLATFORM_RECENT_STORAGE_KEY).catch(() => {});
    });
    if (this.state !== state) this.publish(state);
  }
}
