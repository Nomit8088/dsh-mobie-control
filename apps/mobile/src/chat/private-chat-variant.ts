import type { KeyValueStore } from "../contracts/storage.ts";

// Expo inlines these exact property accesses. Invalid explicit values fail closed.
const allowed = (flag: string | undefined) => flag === undefined || flag === "1";
export const WORK_LOOKUP = allowed(process.env.EXPO_PUBLIC_CETUS_WORK_LOOKUP);
export const TOOL_TRACE = allowed(process.env.EXPO_PUBLIC_CETUS_TOOL_TRACE);
export const privateChatBuild = {
  chat: allowed(process.env.EXPO_PUBLIC_CETUS_PRIVATE_CHAT_V2),
  actions: allowed(process.env.EXPO_PUBLIC_CETUS_REPLY_ACTIONS),
  dispatch: allowed(process.env.EXPO_PUBLIC_CETUS_DISPATCH_CONFIG),
};
type Preferences = typeof privateChatBuild;
const defaults = { chat: true, actions: true, dispatch: true };
const key = "bot-private-chat-v1";
let storage: Pick<KeyValueStore, "get" | "set">;
let snapshot = { saved: defaults, busy: false, error: "" };
const listeners = new Set<() => void>();
export const getPrivateChatSettings = () => snapshot;
export function subscribePrivateChatSettings(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
function publish(next: typeof snapshot) {
  snapshot = next;
  for (const fn of listeners) fn();
}

export function effectivePrivateChat(saved: Preferences) {
  const chat = privateChatBuild.chat && saved.chat;
  const actions = chat && privateChatBuild.actions && saved.actions;
  return { chat, actions, dispatch: actions && privateChatBuild.dispatch && saved.dispatch };
}

// A running process keeps the same UI, draft handling and negotiated capabilities.
export let PRIVATE_CHAT_V2 = privateChatBuild.chat;
export let REPLY_ACTIONS = PRIVATE_CHAT_V2 && privateChatBuild.actions;
export let DISPATCH_CONFIG = REPLY_ACTIONS && privateChatBuild.dispatch;

export async function initPrivateChatSettings(store: typeof storage) {
  storage = store;
  let saved = defaults;
  let error = "";
  try {
    const raw = await store.get(key);
    if (raw !== null) {
      const value = JSON.parse(raw);
      if (typeof value?.chat !== "boolean" || typeof value.actions !== "boolean" || typeof value.dispatch !== "boolean") {
        throw new Error("Invalid private chat preferences");
      }
      saved = { chat: value.chat, actions: value.actions, dispatch: value.dispatch };
    }
  } catch {
    saved = { chat: false, actions: false, dispatch: false };
    error = "未能读取偏好，本次已关闭。请重新设置或重启后重试。";
  }
  ({ chat: PRIVATE_CHAT_V2, actions: REPLY_ACTIONS, dispatch: DISPATCH_CONFIG } = effectivePrivateChat(saved));
  publish({ saved, busy: false, error });
}

export async function savePrivateChatSetting(name: keyof Preferences, enabled: boolean) {
  if (snapshot.busy || !privateChatBuild[name]) return;
  const saved = { ...snapshot.saved, [name]: enabled };
  publish({ ...snapshot, busy: true });
  try {
    await storage.set(key, JSON.stringify(saved));
  } catch {
    publish({ ...snapshot, busy: false, error: "保存失败，请重试。" });
    return;
  }
  publish({ saved, busy: false, error: "" });
}
