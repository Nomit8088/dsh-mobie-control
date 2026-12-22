/**
 * Pure-TS per-account notification preferences, DND policy, and local unread ledger
 * (CET-19: privacy 2A, unread 4A, DND 4-DND-A).
 *
 * Isolation & security invariants:
 *  - Strictly keyed by `dsh-mobile.notification-prefs.v1.${sha256Hex(JSON.stringify([platformOrigin, accountId]))}`
 *    so switching accounts or platform origins never leaks privacy, mute, or unread state.
 *  - Stores ONLY opaque target keys, booleans, minute ranges, counters, timestamps, and
 *    sequence watermarks. Never stores message bodies, titles, prompts, credentials, or tokens.
 *  - Switching or clearing scope resets the in-memory snapshot synchronously and fences all
 *    in-flight reads and queued writes with a monotonic epoch so stale account operations
 *    cannot pollute the new account.
 *  - Zero React Native imports so `node --test` exercises every branch directly.
 */
import { utf8 } from "@dsh-mobile/protocol";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { KeyValueStore } from "../contracts/storage.ts";

export const NOTIFICATION_PREFS_VERSION = 1;
export const NOTIFICATION_PREFS_KEY_PREFIX = "dsh-mobile.notification-prefs.v1.";

export const NOTIFICATION_PREFS_LIMITS = {
  maxMutedTargets: 256,
  maxUnreadTargets: 256,
  maxScopeFieldChars: 512,
  maxTargetKeyChars: 256,
  maxRecordChars: 131_072,
} as const;

const MINUTES_PER_DAY = 24 * 60;
const MAX_SAFE_TIMESTAMP = 8_640_000_000_000_000;
const CONTROL_OR_SURROGATE_RE = /[\p{Cc}\p{Cs}]/u;
const TARGET_KEY_PREFIXES = ["host:", "bot:", "group:", "shared:"] as const;

export interface NotificationPrefsScope {
  readonly platformOrigin: string;
  readonly accountId: string;
}

export type NotificationPrivacyMode = "hidden" | "source";

export interface NotificationDndSettings {
  readonly enabled: boolean;
  readonly quietHoursEnabled: boolean;
  readonly startMinute: number;
  readonly endMinute: number;
  readonly allowUrgentBypass: boolean;
}

export interface MutedTargetRule {
  readonly muted: boolean;
  readonly allowMention?: boolean;
}

export interface UnreadEntry {
  readonly count: number;
  readonly urgentCount: number;
  readonly lastEventAt: number;
  readonly lastReadAt: number;
  readonly lastReadSeq?: number;
}

export interface NotificationPrefsState {
  readonly scope: NotificationPrefsScope | null;
  readonly loaded: boolean;
  readonly privacyMode: NotificationPrivacyMode;
  readonly backgroundEventsEnabled: boolean;
  readonly dnd: NotificationDndSettings;
  readonly mutedTargets: Readonly<Record<string, MutedTargetRule>>;
  readonly unread: Readonly<Record<string, UnreadEntry>>;
}

export type NotificationDndReason = "global-dnd" | "quiet-hours" | "target-muted";

export interface NotificationDndDecision {
  readonly muted: boolean;
  readonly reason?: NotificationDndReason;
}

export interface RecordUnreadOptions {
  readonly urgent?: boolean;
  readonly at?: number;
  readonly seq?: number;
}

export interface MarkReadOptions {
  readonly at?: number;
  readonly seq?: number;
}

export interface EvaluateDndOptions {
  readonly urgent?: boolean;
  readonly mentioned?: boolean;
  readonly now?: Date | number;
}

export interface NotificationPrefsStore {
  subscribe(listener: () => void): () => void;
  getSnapshot(): NotificationPrefsState;
  setScope(scope: NotificationPrefsScope | null): Promise<NotificationPrefsState>;
  clearScope(): void;
  setPrivacyMode(mode: NotificationPrivacyMode): void;
  setBackgroundEventsEnabled(enabled: boolean): void;
  updateDnd(patch: Partial<NotificationDndSettings>): void;
  setTargetMuted(targetKey: string, rule: MutedTargetRule | null): void;
  recordUnread(targetKey: string, options?: RecordUnreadOptions): void;
  markRead(targetKey: string, options?: MarkReadOptions): void;
  decrementUrgent(targetKey: string): void;
  pruneTargets(allowedKeys: Iterable<string>): void;
  flush(): Promise<void>;
}

interface PrefsPayload {
  readonly privacyMode: NotificationPrivacyMode;
  readonly backgroundEventsEnabled: boolean;
  readonly dnd: NotificationDndSettings;
  readonly mutedTargets: Readonly<Record<string, MutedTargetRule>>;
  readonly unread: Readonly<Record<string, UnreadEntry>>;
}

export const DEFAULT_NOTIFICATION_DND: NotificationDndSettings = Object.freeze({
  enabled: false,
  quietHoursEnabled: false,
  startMinute: 23 * 60,
  endMinute: 7 * 60,
  allowUrgentBypass: true,
});

const EMPTY_MUTED_TARGETS: Readonly<Record<string, MutedTargetRule>> = Object.freeze({});
const EMPTY_UNREAD: Readonly<Record<string, UnreadEntry>> = Object.freeze({});

const DEFAULT_PAYLOAD: PrefsPayload = Object.freeze({
  privacyMode: "source",
  backgroundEventsEnabled: false,
  dnd: DEFAULT_NOTIFICATION_DND,
  mutedTargets: EMPTY_MUTED_TARGETS,
  unread: EMPTY_UNREAD,
});

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefsState = Object.freeze({
  scope: null,
  loaded: false,
  privacyMode: "source",
  backgroundEventsEnabled: false,
  dnd: DEFAULT_NOTIFICATION_DND,
  mutedTargets: EMPTY_MUTED_TARGETS,
  unread: EMPTY_UNREAD,
});

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonNegSafeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isTimestamp(value: unknown): value is number {
  return isNonNegSafeInt(value) && value <= MAX_SAFE_TIMESTAMP;
}

function isMinuteOfDay(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < MINUTES_PER_DAY;
}

function sha256Hex(text: string): string {
  return bytesToHex(sha256(utf8(text)));
}

function assertSegment(value: string, label: string): string {
  if (
    typeof value !== "string"
    || value.length === 0
    || value.length > NOTIFICATION_PREFS_LIMITS.maxTargetKeyChars
    || CONTROL_OR_SURROGATE_RE.test(value)
  ) {
    throw new Error(`Invalid notification target ${label}`);
  }
  return value;
}

export function isValidNotificationTargetKey(value: unknown): value is string {
  if (
    typeof value !== "string"
    || value.length === 0
    || value.length > NOTIFICATION_PREFS_LIMITS.maxTargetKeyChars
    || CONTROL_OR_SURROGATE_RE.test(value)
  ) {
    return false;
  }
  return TARGET_KEY_PREFIXES.some((prefix) => value.startsWith(prefix) && value.length > prefix.length);
}

export function hostTargetKey(hostId: string): string {
  return `host:${assertSegment(hostId, "hostId")}`;
}

export function botTargetKey(nodeId: string, botId: string): string {
  return `bot:${assertSegment(nodeId, "nodeId")}:${assertSegment(botId, "botId")}`;
}

export function groupTargetKey(nodeId: string, groupId: string, shared = false): string {
  const prefix = shared ? "shared" : "group";
  return `${prefix}:${assertSegment(nodeId, "nodeId")}:${assertSegment(groupId, "groupId")}`;
}

export function notificationPrefsStorageKey(scope: NotificationPrefsScope): string {
  const fields = [scope.platformOrigin, scope.accountId];
  if (
    fields.some(
      (field) =>
        typeof field !== "string"
        || field.length === 0
        || field.length > NOTIFICATION_PREFS_LIMITS.maxScopeFieldChars
        || CONTROL_OR_SURROGATE_RE.test(field),
    )
  ) {
    throw new Error("Invalid notification preferences scope");
  }
  return `${NOTIFICATION_PREFS_KEY_PREFIX}${sha256Hex(JSON.stringify(fields))}`;
}

function normalizeTimestamp(value: number | undefined, fallback: number): number {
  if (value !== undefined && isTimestamp(value)) return value;
  return isTimestamp(fallback) ? fallback : 0;
}

function normalizeMinuteInput(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const truncated = Math.trunc(value);
  return Math.max(0, Math.min(MINUTES_PER_DAY - 1, truncated));
}

/**
 * Checks whether local-time quiet hours are currently active.
 * Supports normal same-day windows (e.g. `09:00–18:00`) and cross-midnight windows
 * (e.g. `23:00–07:00`) using half-open `[startMinute, endMinute)` semantics.
 */
export function isQuietHoursActive(dnd: NotificationDndSettings, nowDate: Date = new Date()): boolean {
  if (!dnd.quietHoursEnabled) return false;
  if (!isMinuteOfDay(dnd.startMinute) || !isMinuteOfDay(dnd.endMinute)) return false;
  if (dnd.startMinute === dnd.endMinute) return false;
  const time = nowDate.getTime();
  if (!Number.isFinite(time)) return false;
  const minute = nowDate.getHours() * 60 + nowDate.getMinutes();
  if (dnd.startMinute < dnd.endMinute) {
    return minute >= dnd.startMinute && minute < dnd.endMinute;
  }
  return minute >= dnd.startMinute || minute < dnd.endMinute;
}

/**
 * Evaluates local DND rules (4-DND-A):
 *  - Global DND and quiet hours suppress alerts unless `urgent && dnd.allowUrgentBypass`.
 *  - Target mute suppresses alerts for that target independently of global urgent bypass;
 *    for shared collaboration groups (`shared:...`), `allowMention: true` allows `@me`
 *    events through target mute (still subject to global DND / quiet hours).
 */
export function evaluateDndDecision(
  prefs: Pick<NotificationPrefsState, "dnd" | "mutedTargets">,
  targetKey: string,
  options: EvaluateDndOptions = {},
): NotificationDndDecision {
  const urgent = options.urgent === true;
  const mentioned = options.mentioned === true;
  const urgentBypass = urgent && prefs.dnd.allowUrgentBypass;

  if (prefs.dnd.enabled && !urgentBypass) {
    return { muted: true, reason: "global-dnd" };
  }

  const nowDate =
    options.now instanceof Date
      ? options.now
      : new Date(options.now !== undefined && Number.isFinite(options.now) ? options.now : Date.now());
  if (isQuietHoursActive(prefs.dnd, nowDate) && !urgentBypass) {
    return { muted: true, reason: "quiet-hours" };
  }

  const rule = Object.prototype.hasOwnProperty.call(prefs.mutedTargets, targetKey)
    ? prefs.mutedTargets[targetKey]
    : undefined;
  if (rule?.muted) {
    const mentionBypass = rule.allowMention === true && mentioned && targetKey.startsWith("shared:");
    if (!mentionBypass) {
      return { muted: true, reason: "target-muted" };
    }
  }

  return { muted: false };
}

function evictUnreadMap(map: Record<string, UnreadEntry>): Record<string, UnreadEntry> {
  const entries = Object.entries(map);
  if (entries.length <= NOTIFICATION_PREFS_LIMITS.maxUnreadTargets) return map;

  const removeCount = entries.length - NOTIFICATION_PREFS_LIMITS.maxUnreadTargets;
  const sorted = entries
    .map(([key, entry], index) => ({
      key,
      isRead: entry.count === 0,
      age: entry.count === 0 ? Math.max(entry.lastReadAt, entry.lastEventAt) : entry.lastEventAt,
      index,
    }))
    .sort((a, b) => {
      // Evict already-read entries before unread ones; within each tier evict oldest first.
      if (a.isRead !== b.isRead) return a.isRead ? -1 : 1;
      if (a.age !== b.age) return a.age - b.age;
      return a.index - b.index;
    });

  const evicted = new Set(sorted.slice(0, removeCount).map((item) => item.key));
  const out: Record<string, UnreadEntry> = {};
  for (const [key, entry] of entries) {
    if (!evicted.has(key)) out[key] = entry;
  }
  return out;
}

function evictMutedMap(map: Record<string, MutedTargetRule>): Record<string, MutedTargetRule> {
  const keys = Object.keys(map);
  if (keys.length <= NOTIFICATION_PREFS_LIMITS.maxMutedTargets) return map;
  const keepFrom = keys.length - NOTIFICATION_PREFS_LIMITS.maxMutedTargets;
  const out: Record<string, MutedTargetRule> = {};
  for (let i = keepFrom; i < keys.length; i++) {
    const key = keys[i]!;
    const rule = map[key];
    if (rule) out[key] = rule;
  }
  return out;
}

function parseDnd(raw: unknown): NotificationDndSettings {
  if (!isPlainRecord(raw)) return DEFAULT_NOTIFICATION_DND;
  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : DEFAULT_NOTIFICATION_DND.enabled,
    quietHoursEnabled:
      typeof raw.quietHoursEnabled === "boolean"
        ? raw.quietHoursEnabled
        : DEFAULT_NOTIFICATION_DND.quietHoursEnabled,
    startMinute: isMinuteOfDay(raw.startMinute) ? raw.startMinute : DEFAULT_NOTIFICATION_DND.startMinute,
    endMinute: isMinuteOfDay(raw.endMinute) ? raw.endMinute : DEFAULT_NOTIFICATION_DND.endMinute,
    allowUrgentBypass:
      typeof raw.allowUrgentBypass === "boolean"
        ? raw.allowUrgentBypass
        : DEFAULT_NOTIFICATION_DND.allowUrgentBypass,
  };
}

function parseMutedTargets(raw: unknown): Readonly<Record<string, MutedTargetRule>> {
  if (!isPlainRecord(raw)) return EMPTY_MUTED_TARGETS;
  const out: Record<string, MutedTargetRule> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!isValidNotificationTargetKey(key) || !isPlainRecord(value)) continue;
    if (value.muted !== true) continue;
    out[key] = {
      muted: true,
      ...(typeof value.allowMention === "boolean" ? { allowMention: value.allowMention } : {}),
    };
  }
  const bounded = evictMutedMap(out);
  return Object.keys(bounded).length === 0 ? EMPTY_MUTED_TARGETS : bounded;
}

function parseUnread(raw: unknown): Readonly<Record<string, UnreadEntry>> {
  if (!isPlainRecord(raw)) return EMPTY_UNREAD;
  const out: Record<string, UnreadEntry> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!isValidNotificationTargetKey(key) || !isPlainRecord(value)) continue;
    if (!isNonNegSafeInt(value.count) || !isTimestamp(value.lastEventAt) || !isTimestamp(value.lastReadAt)) {
      continue;
    }
    const rawUrgent = isNonNegSafeInt(value.urgentCount) ? value.urgentCount : 0;
    const urgentCount = Math.min(rawUrgent, value.count);
    out[key] = {
      count: value.count,
      urgentCount,
      lastEventAt: value.lastEventAt,
      lastReadAt: value.lastReadAt,
      ...(isNonNegSafeInt(value.lastReadSeq) ? { lastReadSeq: value.lastReadSeq } : {}),
    };
  }
  const bounded = evictUnreadMap(out);
  return Object.keys(bounded).length === 0 ? EMPTY_UNREAD : bounded;
}

export function parseNotificationPrefs(raw: string | null): Omit<NotificationPrefsState, "scope" | "loaded"> {
  if (raw === null || raw.length === 0 || raw.length > NOTIFICATION_PREFS_LIMITS.maxRecordChars) {
    return DEFAULT_PAYLOAD;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed) || parsed.version !== NOTIFICATION_PREFS_VERSION) {
      return DEFAULT_PAYLOAD;
    }
    const privacyMode: NotificationPrivacyMode = parsed.privacyMode === "hidden" ? "hidden" : "source";
    const backgroundEventsEnabled = parsed.backgroundEventsEnabled === true;
    return {
      privacyMode,
      backgroundEventsEnabled,
      dnd: parseDnd(parsed.dnd),
      mutedTargets: parseMutedTargets(parsed.mutedTargets),
      unread: parseUnread(parsed.unread),
    };
  } catch {
    return DEFAULT_PAYLOAD;
  }
}

function serializePayload(payload: PrefsPayload): string {
  return JSON.stringify({
    version: NOTIFICATION_PREFS_VERSION,
    privacyMode: payload.privacyMode,
    backgroundEventsEnabled: payload.backgroundEventsEnabled,
    dnd: payload.dnd,
    mutedTargets: payload.mutedTargets,
    unread: payload.unread,
  });
}

function extractPayload(state: NotificationPrefsState): PrefsPayload {
  return {
    privacyMode: state.privacyMode,
    backgroundEventsEnabled: state.backgroundEventsEnabled,
    dnd: state.dnd,
    mutedTargets: state.mutedTargets,
    unread: state.unread,
  };
}

function applyPrivacyMode(current: PrefsPayload, mode: NotificationPrivacyMode): PrefsPayload {
  if (mode !== "hidden" && mode !== "source") return current;
  if (current.privacyMode === mode) return current;
  return { ...current, privacyMode: mode };
}

function applyBackgroundEventsEnabled(current: PrefsPayload, enabled: boolean): PrefsPayload {
  if (current.backgroundEventsEnabled === enabled) return current;
  return { ...current, backgroundEventsEnabled: enabled };
}

function applyDndPatch(current: PrefsPayload, patch: Partial<NotificationDndSettings>): PrefsPayload {
  const nextDnd: NotificationDndSettings = {
    enabled: typeof patch.enabled === "boolean" ? patch.enabled : current.dnd.enabled,
    quietHoursEnabled:
      typeof patch.quietHoursEnabled === "boolean" ? patch.quietHoursEnabled : current.dnd.quietHoursEnabled,
    startMinute: patch.startMinute !== undefined ? normalizeMinuteInput(patch.startMinute, current.dnd.startMinute) : current.dnd.startMinute,
    endMinute: patch.endMinute !== undefined ? normalizeMinuteInput(patch.endMinute, current.dnd.endMinute) : current.dnd.endMinute,
    allowUrgentBypass:
      typeof patch.allowUrgentBypass === "boolean" ? patch.allowUrgentBypass : current.dnd.allowUrgentBypass,
  };
  if (
    nextDnd.enabled === current.dnd.enabled
    && nextDnd.quietHoursEnabled === current.dnd.quietHoursEnabled
    && nextDnd.startMinute === current.dnd.startMinute
    && nextDnd.endMinute === current.dnd.endMinute
    && nextDnd.allowUrgentBypass === current.dnd.allowUrgentBypass
  ) {
    return current;
  }
  return { ...current, dnd: nextDnd };
}

function applyTargetMuted(current: PrefsPayload, targetKey: string, rule: MutedTargetRule | null): PrefsPayload {
  if (!isValidNotificationTargetKey(targetKey)) return current;
  const hasExisting = Object.prototype.hasOwnProperty.call(current.mutedTargets, targetKey);
  if (rule === null || rule.muted !== true) {
    if (!hasExisting) return current;
    const next: Record<string, MutedTargetRule> = {};
    for (const [key, value] of Object.entries(current.mutedTargets)) {
      if (key !== targetKey) next[key] = value;
    }
    return { ...current, mutedTargets: Object.keys(next).length === 0 ? EMPTY_MUTED_TARGETS : next };
  }
  const normalizedRule: MutedTargetRule = {
    muted: true,
    ...(typeof rule.allowMention === "boolean" ? { allowMention: rule.allowMention } : {}),
  };
  const existing = hasExisting ? current.mutedTargets[targetKey] : undefined;
  if (existing && existing.muted === normalizedRule.muted && existing.allowMention === normalizedRule.allowMention) {
    return current;
  }
  const next: Record<string, MutedTargetRule> = {};
  for (const [key, value] of Object.entries(current.mutedTargets)) {
    if (key !== targetKey) next[key] = value;
  }
  next[targetKey] = normalizedRule;
  return { ...current, mutedTargets: evictMutedMap(next) };
}

function applyRecordUnread(
  current: PrefsPayload,
  targetKey: string,
  options: RecordUnreadOptions,
  nowMs: number,
): PrefsPayload {
  if (!isValidNotificationTargetKey(targetKey)) return current;
  const existing = Object.prototype.hasOwnProperty.call(current.unread, targetKey)
    ? current.unread[targetKey]
    : undefined;
  const seq = options.seq !== undefined && isNonNegSafeInt(options.seq) ? options.seq : undefined;
  if (seq !== undefined && existing?.lastReadSeq !== undefined && seq <= existing.lastReadSeq) {
    return current;
  }
  const at = normalizeTimestamp(options.at, nowMs);
  const prevCount = existing?.count ?? 0;
  const prevUrgent = existing?.urgentCount ?? 0;
  const nextCount = prevCount < Number.MAX_SAFE_INTEGER ? prevCount + 1 : prevCount;
  const nextUrgent =
    options.urgent === true
      ? Math.min(nextCount, prevUrgent < Number.MAX_SAFE_INTEGER ? prevUrgent + 1 : prevUrgent)
      : prevUrgent;
  const entry: UnreadEntry = {
    count: nextCount,
    urgentCount: nextUrgent,
    lastEventAt: Math.max(existing?.lastEventAt ?? 0, at),
    lastReadAt: existing?.lastReadAt ?? 0,
    ...(existing?.lastReadSeq !== undefined ? { lastReadSeq: existing.lastReadSeq } : {}),
  };
  const next: Record<string, UnreadEntry> = { ...current.unread, [targetKey]: entry };
  return { ...current, unread: evictUnreadMap(next) };
}

function applyMarkRead(
  current: PrefsPayload,
  targetKey: string,
  options: MarkReadOptions,
  nowMs: number,
): PrefsPayload {
  if (!isValidNotificationTargetKey(targetKey)) return current;
  const existing = Object.prototype.hasOwnProperty.call(current.unread, targetKey)
    ? current.unread[targetKey]
    : undefined;
  const at = normalizeTimestamp(options.at, nowMs);
  const seq = options.seq !== undefined && isNonNegSafeInt(options.seq) ? options.seq : undefined;
  const nextReadAt = Math.max(existing?.lastReadAt ?? 0, at);
  const nextReadSeq =
    seq !== undefined
      ? Math.max(existing?.lastReadSeq ?? 0, seq)
      : existing?.lastReadSeq;
  if (
    existing
    && existing.count === 0
    && existing.urgentCount === 0
    && existing.lastReadAt === nextReadAt
    && existing.lastReadSeq === nextReadSeq
  ) {
    return current;
  }
  const entry: UnreadEntry = {
    count: 0,
    urgentCount: 0,
    lastEventAt: existing?.lastEventAt ?? 0,
    lastReadAt: nextReadAt,
    ...(nextReadSeq !== undefined ? { lastReadSeq: nextReadSeq } : {}),
  };
  const next: Record<string, UnreadEntry> = { ...current.unread, [targetKey]: entry };
  return { ...current, unread: evictUnreadMap(next) };
}

function applyDecrementUrgent(current: PrefsPayload, targetKey: string): PrefsPayload {
  if (!isValidNotificationTargetKey(targetKey)) return current;
  const existing = Object.prototype.hasOwnProperty.call(current.unread, targetKey)
    ? current.unread[targetKey]
    : undefined;
  if (!existing || existing.urgentCount <= 0) return current;
  const nextEntry: UnreadEntry = {
    ...existing,
    urgentCount: Math.max(0, existing.urgentCount - 1),
  };
  return { ...current, unread: { ...current.unread, [targetKey]: nextEntry } };
}

function applyPruneTargets(current: PrefsPayload, allowed: ReadonlySet<string>): PrefsPayload {
  let mutedChanged = false;
  const nextMuted: Record<string, MutedTargetRule> = {};
  for (const [key, rule] of Object.entries(current.mutedTargets)) {
    if (allowed.has(key)) nextMuted[key] = rule;
    else mutedChanged = true;
  }
  let unreadChanged = false;
  const nextUnread: Record<string, UnreadEntry> = {};
  for (const [key, entry] of Object.entries(current.unread)) {
    if (allowed.has(key)) nextUnread[key] = entry;
    else unreadChanged = true;
  }
  if (!mutedChanged && !unreadChanged) return current;
  return {
    ...current,
    mutedTargets: mutedChanged
      ? (Object.keys(nextMuted).length === 0 ? EMPTY_MUTED_TARGETS : nextMuted)
      : current.mutedTargets,
    unread: unreadChanged
      ? (Object.keys(nextUnread).length === 0 ? EMPTY_UNREAD : nextUnread)
      : current.unread,
  };
}

export interface CreateNotificationPrefsStoreOptions {
  readonly now?: () => number;
}

/**
 * Reactive, account-isolated notification preferences & unread ledger store.
 */
export function createNotificationPrefsStore(
  storage: KeyValueStore,
  options: CreateNotificationPrefsStoreOptions = {},
): NotificationPrefsStore {
  const now = options.now ?? Date.now;
  const listeners = new Set<() => void>();
  const slotQueues = new Map<string, Promise<void>>();

  let snapshot: NotificationPrefsState = DEFAULT_NOTIFICATION_PREFS;
  let currentScope: NotificationPrefsScope | null = null;
  let currentStorageKey: string | null = null;
  let scopeEpoch = 0;
  let loadPromise: Promise<NotificationPrefsState> = Promise.resolve(snapshot);
  let pendingMutations: Array<(base: PrefsPayload) => PrefsPayload> = [];

  const emit = () => {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // Keep listeners isolated.
      }
    }
  };

  const enqueuePersist = (epoch: number, storageKey: string, payload: PrefsPayload): void => {
    const serialized = serializePayload(payload);
    if (serialized.length > NOTIFICATION_PREFS_LIMITS.maxRecordChars) return;
    const prev = slotQueues.get(storageKey) ?? Promise.resolve();
    const next = prev
      .then(async () => {
        // Drop stale writes immediately when scope has switched away (even A -> B -> A).
        if (scopeEpoch !== epoch || currentStorageKey !== storageKey) return;
        await storage.set(storageKey, serialized);
      })
      .catch(() => undefined);
    slotQueues.set(storageKey, next);
  };

  const setScope = (scope: NotificationPrefsScope | null): Promise<NotificationPrefsState> => {
    if (scope === null) {
      if (currentScope === null && currentStorageKey === null) {
        return Promise.resolve(snapshot);
      }
      ++scopeEpoch;
      currentScope = null;
      currentStorageKey = null;
      pendingMutations = [];
      snapshot = DEFAULT_NOTIFICATION_PREFS;
      emit();
      loadPromise = Promise.resolve(snapshot);
      return loadPromise;
    }

    const nextKey = notificationPrefsStorageKey(scope);
    const nextScope: NotificationPrefsScope = {
      platformOrigin: scope.platformOrigin,
      accountId: scope.accountId,
    };
    if (currentStorageKey === nextKey) {
      return loadPromise;
    }

    const epoch = ++scopeEpoch;
    currentScope = nextScope;
    currentStorageKey = nextKey;
    pendingMutations = [];
    // Synchronously wipe the previous account's snapshot before any async read.
    snapshot = {
      ...DEFAULT_NOTIFICATION_PREFS,
      scope: nextScope,
      loaded: false,
    };
    emit();

    const slotPending = slotQueues.get(nextKey) ?? Promise.resolve();
    const promise = (async (): Promise<NotificationPrefsState> => {
      await slotPending;
      if (scopeEpoch !== epoch || currentStorageKey !== nextKey) return snapshot;
      let loadedPayload: PrefsPayload = DEFAULT_PAYLOAD;
      try {
        const raw = await storage.get(nextKey);
        loadedPayload = parseNotificationPrefs(raw);
      } catch {
        loadedPayload = DEFAULT_PAYLOAD;
      }
      if (scopeEpoch !== epoch || currentStorageKey !== nextKey) return snapshot;

      const queued = pendingMutations;
      pendingMutations = [];
      let merged = loadedPayload;
      for (const mutate of queued) {
        merged = mutate(merged);
      }
      snapshot = {
        scope: nextScope,
        loaded: true,
        ...merged,
      };
      if (queued.length > 0 && merged !== loadedPayload) {
        enqueuePersist(epoch, nextKey, merged);
      }
      emit();
      return snapshot;
    })();

    loadPromise = promise;
    return promise;
  };

  const applyMutation = (updater: (current: PrefsPayload) => PrefsPayload): void => {
    const epoch = scopeEpoch;
    const storageKey = currentStorageKey;
    const scope = currentScope;
    if (!storageKey || !scope) return;

    const currentPayload = extractPayload(snapshot);
    const nextPayload = updater(currentPayload);
    if (nextPayload === currentPayload) return;

    snapshot = {
      scope,
      loaded: snapshot.loaded,
      ...nextPayload,
    };
    if (!snapshot.loaded) {
      pendingMutations.push(updater);
    } else {
      enqueuePersist(epoch, storageKey, nextPayload);
    }
    emit();
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot() {
      return snapshot;
    },
    setScope,
    clearScope() {
      void setScope(null);
    },
    setPrivacyMode(mode) {
      if (mode !== "hidden" && mode !== "source") return;
      applyMutation((current) => applyPrivacyMode(current, mode));
    },
    setBackgroundEventsEnabled(enabled) {
      if (typeof enabled !== "boolean") return;
      applyMutation((current) => applyBackgroundEventsEnabled(current, enabled));
    },
    updateDnd(patch) {
      applyMutation((current) => applyDndPatch(current, patch));
    },
    setTargetMuted(targetKey, rule) {
      applyMutation((current) => applyTargetMuted(current, targetKey, rule));
    },
    recordUnread(targetKey, opts = {}) {
      const capturedNow = now();
      applyMutation((current) => applyRecordUnread(current, targetKey, opts, capturedNow));
    },
    markRead(targetKey, opts = {}) {
      const capturedNow = now();
      applyMutation((current) => applyMarkRead(current, targetKey, opts, capturedNow));
    },
    decrementUrgent(targetKey) {
      applyMutation((current) => applyDecrementUrgent(current, targetKey));
    },
    pruneTargets(allowedKeys) {
      const allowed = new Set<string>(allowedKeys);
      applyMutation((current) => applyPruneTargets(current, allowed));
    },
    async flush() {
      await loadPromise;
      const key = currentStorageKey;
      if (key) {
        await (slotQueues.get(key) ?? Promise.resolve());
      } else {
        await Promise.all([...slotQueues.values()]);
      }
    },
  };
}
