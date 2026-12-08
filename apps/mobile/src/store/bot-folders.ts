/**
 * Local Bot folders for the Bots home list.
 *
 * Folders are presentation only: one Bot key belongs to at most one folder,
 * "未分组" is the absence of a membership, and nothing here is sent to Gateway.
 * Callers still intersect keys with the live directory. A missing Bot is hidden,
 * not deleted, until `removeBotKeyFromFolders` runs for a real revoke or delete.
 */
export const MAX_BOT_FOLDERS = 32;
export const MAX_BOT_FOLDER_NAME = 24;
export const UNGROUPED_FOLDER_LABEL = "未分组";

const MAX_KEY_CHARS = 256;
const CONTROL = /[\p{Cc}\p{Cs}]/u;
const FOLDER_ID = /^fld_[0-9a-f]{16}$/;

export interface BotFolder {
  readonly id: string;
  readonly name: string;
  readonly botKeys: readonly string[];
  readonly collapsed: boolean;
}

export interface BotFolderState {
  readonly folders: readonly BotFolder[];
  readonly ungroupedCollapsed: boolean;
}

export const EMPTY_BOT_FOLDERS: BotFolderState = Object.freeze({
  folders: Object.freeze([]),
  ungroupedCollapsed: false,
});

export type FolderNameError = "empty" | "too-long" | "reserved" | "duplicate" | "invalid" | "limit";

export type FolderMutation =
  | { readonly ok: true; readonly state: BotFolderState; readonly folderId: string }
  | { readonly ok: false; readonly error: FolderNameError };

export function folderNameErrorLabel(error: FolderNameError): string {
  switch (error) {
    case "empty":
      return "请输入分组名称";
    case "too-long":
      return "名称最多 24 个字";
    case "reserved":
      return "不能使用「未分组」";
    case "duplicate":
      return "已有同名分组";
    case "invalid":
      return "名称含有无法使用的字符";
    case "limit":
      return "分组已满";
  }
}

export function botMovedToast(folderName: string | null): string {
  return folderName === null ? "已移出分组" : `已移动到「${folderName}」`;
}

export function normalizeFolderName(raw: string): string {
  return raw.trim();
}

export function isBotFolderKey(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_KEY_CHARS && !CONTROL.test(value);
}

/** `name` may include surrounding whitespace; the check uses the trimmed form. */
export function folderNameIssue(
  raw: string,
  folders: readonly { readonly id?: string; readonly name: string }[],
  exceptId?: string,
): FolderNameError | null {
  const name = normalizeFolderName(raw);
  if (!name) return "empty";
  if (CONTROL.test(name)) return "invalid";
  if ([...name].length > MAX_BOT_FOLDER_NAME) return "too-long";
  if (name === UNGROUPED_FOLDER_LABEL) return "reserved";
  if (folders.some(folder => folder.name === name && folder.id !== exceptId)) return "duplicate";
  return null;
}

export function createBotFolderId(folders: readonly BotFolder[]): string {
  // IDs only need to be unique within this account's local folder list.
  let sequence = Date.now();
  let id: string;
  do {
    id = `fld_${sequence.toString(16).padStart(16, "0")}`;
    sequence += 1;
  } while (folders.some(folder => folder.id === id));
  return id;
}

export function folderIdForBot(folders: readonly BotFolder[], key: string): string | null {
  return folders.find(folder => folder.botKeys.includes(key))?.id ?? null;
}

function withoutKey(folders: readonly BotFolder[], key: string): readonly BotFolder[] {
  let changed = false;
  const next = folders.map(folder => {
    if (!folder.botKeys.includes(key)) return folder;
    changed = true;
    return { ...folder, botKeys: folder.botKeys.filter(item => item !== key) };
  });
  return changed ? next : folders;
}

function sanitizeBotKeys(raw: unknown, claimed: Set<string>): string[] {
  if (!Array.isArray(raw)) return [];
  const keys: string[] = [];
  for (const entry of raw) {
    if (!isBotFolderKey(entry) || claimed.has(entry)) continue;
    claimed.add(entry);
    keys.push(entry);
  }
  return keys;
}

export function parseBotFolderState(record: Record<string, unknown>): BotFolderState {
  const claimed = new Set<string>();
  const seenIds = new Set<string>();
  const folders: BotFolder[] = [];
  if (Array.isArray(record.folders)) {
    for (const entry of record.folders) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const raw = entry as Record<string, unknown>;
      if (typeof raw.id !== "string" || !FOLDER_ID.test(raw.id) || seenIds.has(raw.id)) continue;
      if (typeof raw.name !== "string") continue;
      const name = normalizeFolderName(raw.name);
      if (folderNameIssue(name, folders) !== null) continue;
      seenIds.add(raw.id);
      folders.push({
        id: raw.id,
        name,
        botKeys: sanitizeBotKeys(raw.botKeys, claimed),
        collapsed: raw.collapsed === true,
      });
      if (folders.length >= MAX_BOT_FOLDERS) break;
    }
  }
  return {
    folders,
    ungroupedCollapsed: record.ungroupedCollapsed === true,
  };
}

export function addBotFolder(
  state: BotFolderState,
  rawName: string,
  initialKey: string | undefined,
  id: string,
): FolderMutation {
  if (state.folders.length >= MAX_BOT_FOLDERS) return { ok: false, error: "limit" };
  const issue = folderNameIssue(rawName, state.folders);
  if (issue) return { ok: false, error: issue };
  if (!FOLDER_ID.test(id) || state.folders.some(folder => folder.id === id)) return { ok: false, error: "invalid" };
  const name = normalizeFolderName(rawName);
  const key = initialKey !== undefined && isBotFolderKey(initialKey) ? initialKey : undefined;
  const base = key ? withoutKey(state.folders, key) : state.folders;
  const folder: BotFolder = { id, name, botKeys: key ? [key] : [], collapsed: false };
  return { ok: true, folderId: id, state: { ...state, folders: [...base, folder] } };
}

export function renameBotFolder(state: BotFolderState, id: string, rawName: string): FolderMutation {
  const folder = state.folders.find(item => item.id === id);
  if (!folder) return { ok: false, error: "invalid" };
  const name = normalizeFolderName(rawName);
  if (name === folder.name) return { ok: true, state, folderId: id };
  const issue = folderNameIssue(name, state.folders, id);
  if (issue) return { ok: false, error: issue };
  return {
    ok: true,
    folderId: id,
    state: {
      ...state,
      folders: state.folders.map(item => item.id === id ? { ...item, name } : item),
    },
  };
}

export function deleteBotFolder(state: BotFolderState, id: string): BotFolderState {
  if (!state.folders.some(folder => folder.id === id)) return state;
  return { ...state, folders: state.folders.filter(folder => folder.id !== id) };
}

export function moveBotToFolder(state: BotFolderState, key: string, folderId: string | null): BotFolderState {
  if (!isBotFolderKey(key)) return state;
  if (folderId !== null && !state.folders.some(folder => folder.id === folderId)) return state;
  if (folderIdForBot(state.folders, key) === folderId) return state;
  const stripped = withoutKey(state.folders, key);
  if (folderId === null) return { ...state, folders: stripped };
  return {
    ...state,
    folders: stripped.map(folder => folder.id === folderId ? { ...folder, botKeys: [...folder.botKeys, key] } : folder),
  };
}

export function moveBotFolder(state: BotFolderState, id: string, direction: -1 | 1): BotFolderState {
  const index = state.folders.findIndex(folder => folder.id === id);
  const nextIndex = index + direction;
  if (index < 0 || nextIndex < 0 || nextIndex >= state.folders.length) return state;
  const folders = state.folders.slice();
  const [item] = folders.splice(index, 1);
  folders.splice(nextIndex, 0, item!);
  return { ...state, folders };
}

export function setBotFolderCollapsed(state: BotFolderState, id: string, collapsed: boolean): BotFolderState {
  const folder = state.folders.find(item => item.id === id);
  if (!folder || folder.collapsed === collapsed) return state;
  return {
    ...state,
    folders: state.folders.map(item => item.id === id ? { ...item, collapsed } : item),
  };
}

export function setUngroupedCollapsed(state: BotFolderState, collapsed: boolean): BotFolderState {
  if (state.ungroupedCollapsed === collapsed) return state;
  return { ...state, ungroupedCollapsed: collapsed };
}

export function removeBotKeyFromFolders(state: BotFolderState, key: string): BotFolderState {
  const folders = withoutKey(state.folders, key);
  return folders === state.folders ? state : { ...state, folders };
}

export interface ProjectedFolder<T> {
  readonly folder: BotFolder;
  /** Live members that are not currently in the pin stage. */
  readonly rows: readonly T[];
  /** Live members hidden because they are pinned. */
  readonly pinnedHidden: number;
}

export interface ProjectedBotFolders<T> {
  readonly mode: "typed" | "folders";
  readonly pinned: readonly T[];
  readonly folders: readonly ProjectedFolder<T>[];
  /** Directory order, excluding pinned rows and rows claimed by a folder. */
  readonly ungrouped: readonly T[];
}

export function projectBotFolders<T extends { readonly key: string }>(
  rows: readonly T[],
  pinnedKeys: readonly string[],
  folders: readonly BotFolder[],
): ProjectedBotFolders<T> {
  const rowByKey = new Map(rows.map(row => [row.key, row]));
  const pinned: T[] = [];
  const pinnedSet = new Set<string>();
  for (const key of pinnedKeys) {
    const row = rowByKey.get(key);
    if (!row || pinnedSet.has(key)) continue;
    pinnedSet.add(key);
    pinned.push(row);
  }
  const claimed = new Set<string>();
  const projected = folders.map(folder => {
    const visible: T[] = [];
    let pinnedHidden = 0;
    for (const key of folder.botKeys) {
      const row = rowByKey.get(key);
      if (!row || claimed.has(key)) continue;
      claimed.add(key);
      if (pinnedSet.has(key)) pinnedHidden += 1;
      else visible.push(row);
    }
    return { folder, rows: visible, pinnedHidden };
  });
  return {
    mode: folders.length > 0 ? "folders" : "typed",
    pinned,
    folders: projected,
    ungrouped: rows.filter(row => !pinnedSet.has(row.key) && !claimed.has(row.key)),
  };
}
