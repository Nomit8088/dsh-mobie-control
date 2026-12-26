import type { BotHomePrefsState, BotHomePrefsStore } from "../../store/bot-home-prefs.ts";
import { botMovedToast, folderIdForBot, folderNameErrorLabel, MAX_BOT_FOLDERS } from "../../store/bot-folders.ts";

export interface BotFolderChoice {
  readonly id: string;
  readonly name: string;
}

/** Second page of the Bot long-press menu. Omitted when folder prefs cannot be written. */
export interface BotFolderMoveAction {
  readonly folders: readonly BotFolderChoice[];
  readonly currentFolderId: string | null;
  readonly limitReached: boolean;
  onMove: (folderId: string | null) => void;
  onCreate: (name: string) => void;
}

export function botFolderMoveAction(
  prefs: BotHomePrefsState,
  prefsStore: BotHomePrefsStore | null,
  target: { readonly key: string } | null,
  close: () => void,
  onToast?: (message: string, tone?: "info" | "success" | "warn" | "error") => void,
): BotFolderMoveAction | undefined {
  if (!prefsStore || !target) return undefined;
  const key = target.key;
  return {
    folders: prefs.folders.map(folder => ({ id: folder.id, name: folder.name })),
    currentFolderId: folderIdForBot(prefs.folders, key),
    limitReached: prefs.folders.length >= MAX_BOT_FOLDERS,
    onMove(folderId) {
      const current = folderIdForBot(prefs.folders, key);
      const name = folderId === null ? null : prefs.folders.find(folder => folder.id === folderId)?.name ?? null;
      close();
      if (current === folderId) return;
      void prefsStore.moveBot(key, folderId).then(moved => {
        if (moved) onToast?.(botMovedToast(name), "info");
      }, () => onToast?.("无法移动 Bot，请重试", "error"));
    },
    onCreate(name) {
      close();
      void prefsStore.createFolder(name, key).then(result => {
        onToast?.(result.ok ? botMovedToast(name) : folderNameErrorLabel(result.error), result.ok ? "info" : "warn");
      }, () => {
        onToast?.("无法创建分组，请重试", "error");
      });
    },
  };
}
