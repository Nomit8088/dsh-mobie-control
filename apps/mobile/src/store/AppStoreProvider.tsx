/**
 * React provider + hooks for the app store. The store itself is React-free
 * (zustand/vanilla) so it can run under `node --test`; this file is the thin
 * React binding used by App.tsx and the screens.
 */
import { createContext, useContext, useEffect, type ReactNode } from "react";
import { useStore } from "zustand";

import type { AppStore, AppStoreApi } from "./store.ts";

const AppStoreContext = createContext<AppStoreApi | null>(null);

export interface AppStoreProviderProps {
  store: AppStoreApi;
  /** Starts optional update recovery on mount and disposes the store on unmount. Defaults to true. */
  autoInit?: boolean;
  children: ReactNode;
}

export function AppStoreProvider({ store, autoInit = true, children }: AppStoreProviderProps) {
  useEffect(() => {
    if (!autoInit) return undefined;
    void store.getState().initializeUpdates();
    return () => {
      store.getState().dispose();
    };
  }, [store, autoInit]);
  return <AppStoreContext.Provider value={store}>{children}</AppStoreContext.Provider>;
}

export function useAppStoreApi(): AppStoreApi {
  const store = useContext(AppStoreContext);
  if (store === null) throw new Error("useAppStoreApi() requires <AppStoreProvider>");
  return store;
}

export function useAppStore<T>(selector: (state: AppStore) => T): T {
  const store = useAppStoreApi();
  return useStore(store, selector);
}
