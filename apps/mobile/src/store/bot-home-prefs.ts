/**
 * Pure-TS account-scoped local UI preferences for Bots & dual-mode Home.
 *
 * Isolation & security invariants:
 *  - Strictly keyed by SHA-256(`[platformOrigin, accountId]`) so switching accounts
 *    or platforms never leaks pinned/workbench Bot preferences.
 *  - Stores opaque `"${nodeId}:${botId}"` keys (plus `group:` / `shared:` group pin keys in
 *    `pinnedKeys`) and local UI choices, including appearance, Bot folder names and the
 *    assistant message IDs of used or dismissed topic suggestions. Never
 *    stores messages, prompts, credentials, or tokens.
 *  - Consumers MUST intersect `pinnedKeys` / `workbenchKeys` / folder membership with
 *    the live authorized Bot directory; revoked or deleted Bots vanish automatically
 *    without trusting stale local keys. Folder names stay until the user deletes them.
 *  - Zero React Native imports so `node --test` exercises every path directly.
 */
import { isBotPersonalAvatar, utf8 } from "@dsh-mobile/protocol";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { KeyValueStore } from "../contracts/storage.ts";
import { isBotAvatarAccessory, type BotAppearancePreference } from "../theme/bot-appearance.ts";
import {
  addBotFolder,
  createBotFolderId,
  deleteBotFolder,
  EMPTY_BOT_FOLDERS,
  moveBotFolder,
  moveBotToFolder,
  parseBotFolderState,
  removeBotKeyFromFolders,
  renameBotFolder,
  setBotFolderCollapsed,
  setUngroupedCollapsed,
  type BotFolder,
  type BotFolderState,
  type FolderMutation,
  type FolderNameError,
} from "./bot-folders.ts";

type BotAppearanceEntry = BotAppearancePreference & { readonly key: string };

export type DualHomeMode = "workbench" | "bots";

export interface BotHomePrefsScope {
  readonly platformOrigin: string;
  readonly accountId: string;
}

export interface BotHomePrefsState {
  readonly pinnedKeys: readonly string[];
  readonly workbenchKeys: readonly string[];
  readonly inlineComputerKeys: readonly string[];
  readonly homeMode: DualHomeMode;
  readonly workbenchBotsCollapsed: boolean;
  readonly folders: readonly BotFolder[];
  /** Collapse state for the residual bucket. Ignored until the account has a folder. */
  readonly ungroupedCollapsed: boolean;
  readonly appearances: readonly BotAppearanceEntry[];
  /** Topic-switch suggestions used or dismissed, as `botThreadSuggestionKey` entries, newest first. */
  readonly dismissedThreadSuggestions: readonly string[];
}

const MAX_APPEARANCES = 256;
const MAX_DISMISSED_SUGGESTIONS = 200;
const MAX_SUGGESTION_KEY_CHARS = 640;
const VERSION = 1;
const MAX_KEYS = 64;
const MAX_KEY_CHARS = 256;
/** Room for pin lists plus local folders. Oversize still falls back to defaults, so this stays generous. */
const MAX_RECORD_CHARS = 32_768;

export const DEFAULT_BOT_HOME_PREFS: BotHomePrefsState = Object.freeze({
  pinnedKeys: Object.freeze([]),
  workbenchKeys: Object.freeze([]),
  inlineComputerKeys: Object.freeze([]),
  homeMode: "workbench",
  workbenchBotsCollapsed: false,
  folders: EMPTY_BOT_FOLDERS.folders,
  ungroupedCollapsed: false,
  appearances: Object.freeze([]),
  dismissedThreadSuggestions: Object.freeze([]),
});

export function botAppearancePreference(state: BotHomePrefsState, key: string): BotAppearancePreference | undefined {
  return state.appearances.find(item => item.key === key);
}

export function botPrefKey(nodeId: string, botId: string): string {
  return `${nodeId}:${botId}`;
}

/**
 * Pin key for a group chat, stored in the same `pinnedKeys` list so Bots and groups share one pin order.
 * Bot keys always begin with a `bn_` node id, so the `group:` / `shared:` prefixes cannot collide with them,
 * and Bot-only consumers (folders, Workbench) simply find no matching Bot row for these keys.
 */
export function botGroupPinKey(target: { readonly nodeId: string; readonly groupId: string; readonly shared?: boolean | undefined }): string {
  return `${target.shared ? "shared" : "group"}:${target.nodeId}:${target.groupId}`;
}

/** Entry for a used or dismissed topic-switch suggestion: the Bot key plus the assistant message ID. */
export function botThreadSuggestionKey(botKey: string, messageId: string): string {
  return `${botKey}:${messageId}`;
}

export function botHomePrefsStorageKey(scope: BotHomePrefsScope): string {
  const fields = [scope.platformOrigin, scope.accountId];
  if (fields.some(f => typeof f !== "string" || !f || f.length > 512 || /[\p{Cc}\p{Cs}]/u.test(f))) {
    throw new Error("Invalid bot home preferences scope");
  }
  return `dsh-mobile.bot-home-prefs.v1.${bytesToHex(sha256(utf8(JSON.stringify(fields))))}`;
}

function validBotKey(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_KEY_CHARS && !/[\p{Cc}\p{Cs}]/u.test(value);
}

function isGroupKey(key: string): boolean {
  return key.startsWith("group:") || key.startsWith("shared:");
}

function sanitizeKeyList(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    if (!validBotKey(entry) || seen.has(entry)) continue;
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
    const folders = parseBotFolderState(rec);
    return {
      pinnedKeys: sanitizeKeyList(rec.pinnedKeys),
      workbenchKeys: sanitizeKeyList(rec.workbenchKeys).filter(key => !isGroupKey(key)),
      inlineComputerKeys: sanitizeKeyList(rec.inlineComputerKeys).filter(key => !isGroupKey(key)),
      homeMode,
      workbenchBotsCollapsed: rec.workbenchBotsCollapsed === true,
      folders: folders.folders,
      ungroupedCollapsed: folders.ungroupedCollapsed,
      appearances: DEFAULT_BOT_HOME_PREFS.appearances,
      dismissedThreadSuggestions: DEFAULT_BOT_HOME_PREFS.dismissedThreadSuggestions,
    };
  } catch {
    return DEFAULT_BOT_HOME_PREFS;
  }
}

function folderSlice(state: BotHomePrefsState): BotFolderState {
  return { folders: state.folders, ungroupedCollapsed: state.ungroupedCollapsed };
}

function applyFolderSlice(state: BotHomePrefsState, next: BotFolderState): BotHomePrefsState {
  if (next.folders === state.folders && next.ungroupedCollapsed === state.ungroupedCollapsed) return state;
  return { ...state, folders: next.folders, ungroupedCollapsed: next.ungroupedCollapsed };
}

function serializeBotHomePrefs(state: BotHomePrefsState): string {
  return JSON.stringify({
    version: VERSION,
    pinnedKeys: state.pinnedKeys,
    workbenchKeys: state.workbenchKeys,
    inlineComputerKeys: state.inlineComputerKeys,
    homeMode: state.homeMode,
    workbenchBotsCollapsed: state.workbenchBotsCollapsed,
    folders: state.folders,
    ungroupedCollapsed: state.ungroupedCollapsed,
  });
}

function validSuggestionKey(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_SUGGESTION_KEY_CHARS && !/[\p{Cc}\p{Cs}]/u.test(value);
}

function parseDismissedSuggestions(raw: string | null): readonly string[] {
  if (!raw || raw.length > MAX_DISMISSED_SUGGESTIONS * (MAX_SUGGESTION_KEY_CHARS + 4)) return [];
  try {
    const entries: unknown = JSON.parse(raw);
    if (!Array.isArray(entries)) return [];
    return [...new Set(entries.filter(validSuggestionKey))].slice(0, MAX_DISMISSED_SUGGESTIONS);
  } catch {
    return [];
  }
}

function parseBotAppearances(raw: string | null): readonly BotAppearanceEntry[] {
  if (!raw || raw.length > MAX_APPEARANCES * (MAX_KEY_CHARS * 2 + 80)) return [];
  try {
    const entries: unknown = JSON.parse(raw);
    if (!Array.isArray(entries)) return [];
    const unique = new Map<string, BotAppearanceEntry>();
    for (const entry of entries) {
      if (!entry || typeof entry !== "object" || !validBotKey(entry.key) || unique.has(entry.key)) continue;
      const avatar = isBotPersonalAvatar(entry.avatar) ? entry.avatar : null;
      const accessory = isBotAvatarAccessory(entry.accessory) ? entry.accessory : null;
      if (!avatar && !accessory) continue;
      unique.set(entry.key, { key: entry.key, avatar, accessory });
      if (unique.size === MAX_APPEARANCES) break;
    }
    return [...unique.values()];
  } catch {
    return [];
  }
}

export interface BotHomePrefsStore {
  subscribe(listener: () => void): () => void;
  getSnapshot(): BotHomePrefsState;
  load(): Promise<BotHomePrefsState>;
  togglePinned(key: string, pinned?: boolean): Promise<boolean>;
  toggleWorkbench(key: string, shown?: boolean): Promise<boolean>;
  setInlineComputer(key: string, enabled: boolean): Promise<void>;
  setHomeMode(mode: DualHomeMode): Promise<void>;
  setWorkbenchBotsCollapsed(collapsed: boolean): Promise<void>;
  createFolder(name: string, initialKey?: string): Promise<{ ok: true; id: string } | { ok: false; error: FolderNameError }>;
  moveBot(key: string, folderId: string | null): Promise<boolean>;
  renameFolder(id: string, name: string): Promise<{ ok: true } | { ok: false; error: FolderNameError }>;
  deleteFolder(id: string): Promise<void>;
  moveFolder(id: string, direction: -1 | 1): Promise<void>;
  setFolderCollapsed(id: string, collapsed: boolean): Promise<void>;
  setUngroupedCollapsed(collapsed: boolean): Promise<void>;
  setAppearance(key: string, preference: BotAppearancePreference): Promise<void>;
  /** Remembers a used or dismissed topic-switch suggestion so it stays hidden after restarts. */
  dismissThreadSuggestion(key: string): Promise<void>;
  /** Undoes `dismissThreadSuggestion`, e.g. when opening the suggested topic failed. */
  restoreThreadSuggestion(key: string): Promise<void>;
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
  const appearanceKey = `${storageKey}.appearance`;
  const suggestionKey = `${storageKey}.thread-suggestions`;
  const listeners = new Set<() => void>();
  let snapshot: BotHomePrefsState = DEFAULT_BOT_HOME_PREFS;
  let loaded = false;
  let prefsLoad: Promise<void> | undefined;
  let queue: Promise<void> = Promise.resolve();
  let appearanceLoaded = false;
  let appearanceLoad: Promise<void> | undefined;
  let suggestionsLoaded = false;
  let suggestionsLoad: Promise<void> | undefined;

  const emit = () => {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // Keep listeners isolated.
      }
    }
  };

  function loadPreferences(): Promise<void> {
    prefsLoad ??= storage.get(storageKey).then(raw => {
      snapshot = {
        ...parseBotHomePrefs(raw),
        appearances: snapshot.appearances,
        dismissedThreadSuggestions: snapshot.dismissedThreadSuggestions,
      };
      loaded = true;
      emit();
    }).finally(() => { prefsLoad = undefined; });
    return prefsLoad;
  }

  function commit(updater: (current: BotHomePrefsState) => BotHomePrefsState): Promise<void> {
    // Compute against the last successful write so a failed edit cannot leak into a later one.
    const write = queue.then(async () => {
      if (!loaded) await loadPreferences();
      const next = updater(snapshot);
      if (next === snapshot) return;
      const persisted = serializeBotHomePrefs(next);
      if (persisted.length > MAX_RECORD_CHARS) throw new Error("Bot home preferences too large");
      await storage.set(storageKey, persisted);
      snapshot = { ...next, appearances: snapshot.appearances, dismissedThreadSuggestions: snapshot.dismissedThreadSuggestions };
      emit();
    });
    queue = write.catch(() => {});
    return write;
  }

  async function updateFolder(mutate: (current: BotFolderState) => FolderMutation): Promise<FolderMutation> {
    let result: FolderMutation;
    await commit(current => {
      result = mutate(folderSlice(current));
      return result.ok ? applyFolderSlice(current, result.state) : current;
    });
    return result!;
  }

  function loadAppearances(): Promise<void> {
    if (appearanceLoaded) return Promise.resolve();
    appearanceLoad ??= storage.get(appearanceKey).then(raw => {
      appearanceLoaded = true;
      snapshot = { ...snapshot, appearances: parseBotAppearances(raw) };
      emit();
    }).finally(() => { appearanceLoad = undefined; });
    return appearanceLoad;
  }

  function setAppearance(key: string, { avatar, accessory }: BotAppearancePreference): Promise<void> {
    if (!validBotKey(key) || (avatar !== null && !isBotPersonalAvatar(avatar)) ||
        (accessory !== null && !isBotAvatarAccessory(accessory))) {
      return Promise.reject(new Error("Invalid Bot appearance"));
    }
    const write = queue.then(async () => {
      await loadAppearances();
      const previous = botAppearancePreference(snapshot, key);
      if ((previous?.avatar ?? null) === avatar && (previous?.accessory ?? null) === accessory) return;
      const remaining = snapshot.appearances.filter(item => item.key !== key);
      const appearances = avatar || accessory ? [{ key, avatar, accessory }, ...remaining].slice(0, MAX_APPEARANCES) : remaining;
      await storage.set(appearanceKey, JSON.stringify(appearances));
      snapshot = { ...snapshot, appearances };
      emit();
    });
    queue = write.catch(() => {});
    return write;
  }

  function loadSuggestions(): Promise<void> {
    if (suggestionsLoaded) return Promise.resolve();
    suggestionsLoad ??= storage.get(suggestionKey).then(raw => {
      suggestionsLoaded = true;
      // Keep entries recorded before the read finished.
      const merged = [...new Set([...snapshot.dismissedThreadSuggestions, ...parseDismissedSuggestions(raw)])];
      snapshot = { ...snapshot, dismissedThreadSuggestions: merged.slice(0, MAX_DISMISSED_SUGGESTIONS) };
      emit();
    }).finally(() => { suggestionsLoad = undefined; });
    return suggestionsLoad;
  }

  function updateSuggestions(update: (current: readonly string[]) => readonly string[]): Promise<void> {
    // Update the snapshot first so the button hides immediately; storage follows in order.
    const next = update(snapshot.dismissedThreadSuggestions);
    if (next === snapshot.dismissedThreadSuggestions) return queue;
    snapshot = { ...snapshot, dismissedThreadSuggestions: next };
    emit();
    const write = queue.then(async () => {
      await loadSuggestions();
      await storage.set(suggestionKey, JSON.stringify(snapshot.dismissedThreadSuggestions));
    });
    queue = write.catch(() => {});
    return write;
  }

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
      const appearance = loadAppearances().catch(() => {});
      const suggestions = loadSuggestions().catch(() => {});
      await queue;
      if (!loaded) await loadPreferences().catch(() => {});
      await appearance;
      await suggestions;
      return snapshot;
    },
    async togglePinned(key, pinned) {
      if (!validBotKey(key)) throw new Error("Invalid pin key");
      let nextPinned = false;
      await commit(current => {
        const exists = current.pinnedKeys.includes(key);
        nextPinned = pinned ?? !exists;
        if (nextPinned === exists) return current;
        if (nextPinned && current.pinnedKeys.length >= MAX_KEYS) throw new RangeError("Pin limit");
        const pinnedKeys = exists
          ? current.pinnedKeys.filter(item => item !== key)
          : [key, ...current.pinnedKeys];
        const next = { ...current, pinnedKeys };
        if (nextPinned || isGroupKey(key) || !current.folders.length) return next;
        const folder = current.folders.find(item => item.botKeys.includes(key));
        return applyFolderSlice(next, folder ? setBotFolderCollapsed(current, folder.id, false) : setUngroupedCollapsed(current, false));
      });
      return nextPinned;
    },
    async toggleWorkbench(key, shown) {
      if (!validBotKey(key) || isGroupKey(key)) throw new Error("Invalid workbench Bot key");
      let nextShown = false;
      await commit(current => {
        const exists = current.workbenchKeys.includes(key);
        nextShown = shown ?? !exists;
        if (nextShown === exists) return current;
        if (nextShown && current.workbenchKeys.length >= MAX_KEYS) throw new RangeError("Workbench Bot limit");
        const workbenchKeys = exists
          ? current.workbenchKeys.filter(item => item !== key)
          : [...current.workbenchKeys, key];
        return { ...current, workbenchKeys, workbenchBotsCollapsed: !nextShown && current.workbenchBotsCollapsed };
      });
      return nextShown;
    },
    async setInlineComputer(key, enabled) {
      if (!validBotKey(key) || isGroupKey(key)) throw new Error("Invalid computer Bot key");
      await commit(current => {
        const keys = current.inlineComputerKeys;
        if (keys.includes(key) === enabled) return current;
        if (enabled && keys.length >= MAX_KEYS) throw new RangeError("Computer preview preference limit");
        return { ...current, inlineComputerKeys: enabled ? [...keys, key] : keys.filter(k => k !== key) };
      });
    },
    async setHomeMode(mode) {
      await commit(current => current.homeMode === mode ? current : { ...current, homeMode: mode }).catch(() => {});
    },
    async setWorkbenchBotsCollapsed(collapsed) {
      await commit(current => current.workbenchBotsCollapsed === collapsed ? current : { ...current, workbenchBotsCollapsed: collapsed });
    },
    async createFolder(name, initialKey) {
      const next = await updateFolder(current => addBotFolder(current, name, initialKey, createBotFolderId(current.folders)));
      return next.ok ? { ok: true, id: next.folderId } : next;
    },
    async moveBot(key, folderId) {
      let moved = false;
      await commit(current => {
        const next = applyFolderSlice(current, moveBotToFolder(folderSlice(current), key, folderId));
        moved = next !== current;
        return next;
      });
      return moved;
    },
    async renameFolder(id, name) {
      const next = await updateFolder(current => renameBotFolder(current, id, name));
      return next.ok ? { ok: true } : next;
    },
    async deleteFolder(id) {
      await commit(current => applyFolderSlice(current, deleteBotFolder(folderSlice(current), id)));
    },
    async moveFolder(id, direction) {
      await commit(current => applyFolderSlice(current, moveBotFolder(folderSlice(current), id, direction)));
    },
    async setFolderCollapsed(id, collapsed) {
      await commit(current => applyFolderSlice(current, setBotFolderCollapsed(folderSlice(current), id, collapsed)));
    },
    async setUngroupedCollapsed(collapsed) {
      await commit(current => applyFolderSlice(current, setUngroupedCollapsed(folderSlice(current), collapsed)));
    },
    setAppearance,
    dismissThreadSuggestion(key) {
      if (!validSuggestionKey(key)) return Promise.reject(new Error("Invalid topic suggestion key"));
      return updateSuggestions(current => current.includes(key) ? current
        : [key, ...current].slice(0, MAX_DISMISSED_SUGGESTIONS));
    },
    restoreThreadSuggestion(key) {
      return updateSuggestions(current => current.includes(key) ? current.filter(item => item !== key) : current);
    },
    async removeKey(key) {
      const clearAppearance = setAppearance(key, { avatar: null, accessory: null }).catch(() => {});
      const prefix = `${key}:`;
      const clearSuggestions = updateSuggestions(current => current.some(item => item.startsWith(prefix))
        ? current.filter(item => !item.startsWith(prefix)) : current).catch(() => {});
      await commit(current => {
        if (!current.pinnedKeys.includes(key) && !current.workbenchKeys.includes(key) && !current.inlineComputerKeys.includes(key)
          && !current.folders.some(folder => folder.botKeys.includes(key))) return current;
        return applyFolderSlice({
          ...current,
          pinnedKeys: current.pinnedKeys.filter(item => item !== key),
          workbenchKeys: current.workbenchKeys.filter(item => item !== key),
          inlineComputerKeys: current.inlineComputerKeys.filter(item => item !== key),
        }, removeBotKeyFromFolders(folderSlice(current), key));
      }).catch(() => {});
      await clearAppearance;
      await clearSuggestions;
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
