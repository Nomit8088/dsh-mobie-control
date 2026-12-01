/**
 * Pure-TS account-scoped local UI preferences for Bots & dual-mode Home.
 *
 * Isolation & security invariants:
 *  - Strictly keyed by SHA-256(`[platformOrigin, accountId]`) so switching accounts
 *    or platforms never leaks pinned/workbench Bot preferences.
 *  - Stores ONLY opaque `"${nodeId}:${botId}"` keys and UI booleans/mode strings.
 *    Never stores messages, prompts, credentials, or tokens.
 *  - Consumers MUST intersect `pinnedKeys` / `workbenchKeys` with the live authorized
 *    Bot directory; revoked or deleted Bots vanish automatically without trusting
 *    stale local keys.
 *  - Zero React Native imports so `node --test` exercises every path directly.
 */
import { utf8 } from "@dsh-mobile/protocol";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { KeyValueStore } from "../contracts/storage.ts";

export type DualHomeMode = "workbench" | "bots";

export interface BotHomePrefsScope {
  readonly platformOrigin: string;
  readonly accountId: string;
}

export interface BotHomePrefsState {
  readonly pinnedKeys: readonly string[];
  readonly workbenchKeys: readonly string[];
  readonly homeMode: DualHomeMode;
  readonly workbenchBotsCollapsed: boolean;
}

const VERSION = 1;
const MAX_KEYS = 64;
const MAX_KEY_CHARS = 256;
const MAX_RECORD_CHARS = 16_384;

export const DEFAULT_BOT_HOME_PREFS: BotHomePrefsState = Object.freeze({
  pinnedKeys: Object.freeze([]),
  workbenchKeys: Object.freeze([]),
  homeMode: "workbench",
  workbenchBotsCollapsed: false,
});

export function botPrefKey(nodeId: string, botId: string): string {
  return `${nodeId}:${botId}`;
}

export function botHomePrefsStorageKey(scope: BotHomePrefsScope): string {
  const fields = [scope.platformOrigin, scope.accountId];
  if (fields.some(f => typeof f !== "string" || !f || f.length > 512 || /[\p{Cc}\p{Cs}]/u.test(f))) {
    throw new Error("Invalid bot home preferences scope");
  }
  return `dsh-mobile.bot-home-prefs.v1.${bytesToHex(sha256(utf8(JSON.stringify(fields))))}`;
}

function sanitizeKeyList(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string" || entry.length === 0 || entry.length > MAX_KEY_CHARS) continue;
    if (/[\p{Cc}\p{Cs}]/u.test(entry)) continue;
    if (seen.has(entry)) continue;
    seen.add(entry);
    out.push(entry);
    if (out.length >= MAX_KEYS) break;
  }
  return out;
}

export function parseBotHomePrefs(raw: string | null): BotHomePrefsState {
  if (raw === null || raw.length === 0 || raw.length > MAX_RECORD_CHARS) {
    return DEFAULT_BOT_HOME_PREFS;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return DEFAULT_BOT_HOME_PREFS;
    }
    const rec = parsed as Record<string, unknown>;
    if (rec.version !== VERSION) return DEFAULT_BOT_HOME_PREFS;
    const homeMode: DualHomeMode = rec.homeMode === "bots" ? "bots" : "workbench";
    return {
      pinnedKeys: sanitizeKeyList(rec.pinnedKeys),
      workbenchKeys: sanitizeKeyList(rec.workbenchKeys),
      homeMode,
      workbenchBotsCollapsed: rec.workbenchBotsCollapsed === true,
    };
  } catch {
    return DEFAULT_BOT_HOME_PREFS;
  }
}

function serializeBotHomePrefs(state: BotHomePrefsState): string {
  return JSON.stringify({
    version: VERSION,
    pinnedKeys: state.pinnedKeys,
    workbenchKeys: state.workbenchKeys,
    homeMode: state.homeMode,
    workbenchBotsCollapsed: state.workbenchBotsCollapsed,
  });
}

export interface BotHomePrefsStore {
  subscribe(listener: () => void): () => void;
  getSnapshot(): BotHomePrefsState;
  load(): Promise<BotHomePrefsState>;
  togglePinned(key: string): Promise<boolean>;
  toggleWorkbench(key: string): Promise<boolean>;
  setHomeMode(mode: DualHomeMode): Promise<void>;
  setWorkbenchBotsCollapsed(collapsed: boolean): Promise<void>;
  removeKey(key: string): Promise<void>;
}

/**
 * Reactive per-account preferences store.
 * Keeps an in-memory snapshot for `useSyncExternalStore` while serializing writes
 * safely to `KeyValueStore`.
 */
export function createBotHomePrefsStore(
  storage: KeyValueStore,
  scope: BotHomePrefsScope,
): BotHomePrefsStore {
  const storageKey = botHomePrefsStorageKey(scope);
  const listeners = new Set<() => void>();
  let snapshot: BotHomePrefsState = DEFAULT_BOT_HOME_PREFS;
  let loaded = false;
  let queue: Promise<void> = Promise.resolve();

  const emit = () => {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // Keep listeners isolated.
      }
    }
  };

  const commit = (updater: (current: BotHomePrefsState) => BotHomePrefsState): Promise<BotHomePrefsState> => {
    const next = updater(snapshot);
    snapshot = next;
    loaded = true;
    emit();
    const persisted = serializeBotHomePrefs(next);
    queue = queue
      .then(() => storage.set(storageKey, persisted))
      .catch(() => undefined);
    return queue.then(() => snapshot);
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
    async load() {
      await queue;
      if (loaded) return snapshot;
      try {
        const raw = await storage.get(storageKey);
        if (!loaded) {
          snapshot = parseBotHomePrefs(raw);
          loaded = true;
          emit();
        }
      } catch {
        loaded = true;
      }
      return snapshot;
    },
    async togglePinned(key) {
      if (!key || key.length > MAX_KEY_CHARS) return false;
      let nextPinned = false;
      await commit(current => {
        const exists = current.pinnedKeys.includes(key);
        nextPinned = !exists;
        const pinnedKeys = exists
          ? current.pinnedKeys.filter(item => item !== key)
          : [key, ...current.pinnedKeys].slice(0, MAX_KEYS);
        return { ...current, pinnedKeys };
      });
      return nextPinned;
    },
    async toggleWorkbench(key) {
      if (!key || key.length > MAX_KEY_CHARS) return false;
      let nextShown = false;
      await commit(current => {
        const exists = current.workbenchKeys.includes(key);
        nextShown = !exists;
        const workbenchKeys = exists
          ? current.workbenchKeys.filter(item => item !== key)
          : [...current.workbenchKeys, key].slice(0, MAX_KEYS);
        return { ...current, workbenchKeys };
      });
      return nextShown;
    },
    async setHomeMode(mode) {
      if (snapshot.homeMode === mode && loaded) return;
      await commit(current => ({ ...current, homeMode: mode }));
    },
    async setWorkbenchBotsCollapsed(collapsed) {
      if (snapshot.workbenchBotsCollapsed === collapsed && loaded) return;
      await commit(current => ({ ...current, workbenchBotsCollapsed: collapsed }));
    },
    async removeKey(key) {
      if (!snapshot.pinnedKeys.includes(key) && !snapshot.workbenchKeys.includes(key)) return;
      await commit(current => ({
        ...current,
        pinnedKeys: current.pinnedKeys.filter(item => item !== key),
        workbenchKeys: current.workbenchKeys.filter(item => item !== key),
      }));
    },
  };
}

/** Per-storage/scope cache so multiple screens share the exact same reactive store instance. */
const storeRegistry = new WeakMap<KeyValueStore, Map<string, BotHomePrefsStore>>();

export function getBotHomePrefsStore(
  storage: KeyValueStore,
  scope: BotHomePrefsScope,
): BotHomePrefsStore {
  const key = botHomePrefsStorageKey(scope);
  let bucket = storeRegistry.get(storage);
  if (!bucket) {
    bucket = new Map();
    storeRegistry.set(storage, bucket);
  }
  let store = bucket.get(key);
  if (!store) {
    store = createBotHomePrefsStore(storage, scope);
    bucket.set(key, store);
  }
  return store;
}
