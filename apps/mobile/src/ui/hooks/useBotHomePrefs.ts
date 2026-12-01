import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { KeyValueStore } from "../../contracts/storage.ts";
import {
  DEFAULT_BOT_HOME_PREFS,
  getBotHomePrefsStore,
  type BotHomePrefsScope,
  type BotHomePrefsState,
  type BotHomePrefsStore,
} from "../../store/bot-home-prefs.ts";

const noopSubscribe = () => () => {};
const defaultSnapshot = (): BotHomePrefsState => DEFAULT_BOT_HOME_PREFS;

/** React hook binding an account-scoped `BotHomePrefsStore` to `useSyncExternalStore`. */
export function useBotHomePrefs(
  storage: KeyValueStore | undefined,
  scope: BotHomePrefsScope | null,
): { store: BotHomePrefsStore | null; prefs: BotHomePrefsState } {
  const store = useMemo(() => {
    if (!storage || !scope) return null;
    try {
      return getBotHomePrefsStore(storage, scope);
    } catch {
      return null;
    }
  }, [storage, scope?.platformOrigin, scope?.accountId]);

  useEffect(() => {
    if (store) void store.load();
  }, [store]);

  const prefs = useSyncExternalStore(
    store?.subscribe ?? noopSubscribe,
    store?.getSnapshot ?? defaultSnapshot,
  );

  return { store, prefs };
}
