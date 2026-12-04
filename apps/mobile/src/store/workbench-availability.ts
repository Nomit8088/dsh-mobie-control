import type { PlatformAccountClient } from "../agent/platform-account.ts";
import { shouldActivateWorkbenchOverlay } from "../agent/platform-admission-policy.ts";
import type { PlatformBusinessStore } from "./platform-business.ts";
import { allowsCachedHost, instanceAvailability, type PlatformComputers } from "./platform-computers.ts";
import type { PlatformRecentSessions } from "./platform-recent.ts";

interface WorkbenchSources {
  account: Pick<PlatformAccountClient, "getAuthorizedSession" | "getScope" | "subscribeSession">;
  computers: Pick<PlatformComputers, "getSnapshot" | "subscribe">;
  recent: Pick<PlatformRecentSessions, "hasCachedHost" | "subscribe">;
  business: Pick<PlatformBusinessStore, "subscribe">;
}

export interface WorkbenchAvailability {
  getSnapshot(): boolean;
  subscribe(listener: () => void): () => void;
}

/** Shared by the home switcher, Bot shortcuts and on-demand workbench networking. */
export function createWorkbenchAvailability({ account, computers, recent, business }: WorkbenchSources): WorkbenchAvailability {
  const getSnapshot = () => {
    const session = account.getAuthorizedSession();
    if (session === null) return false;
    const { accountId } = session;
    const { rows } = computers.getSnapshot();
    const allowsLocalHost = (hostId: string) => rows === null
      || rows.some(row => row.hostId === hostId && allowsCachedHost(row, accountId));
    const scope = account.getScope();
    return shouldActivateWorkbenchOverlay({
      authorizedHostCount: rows?.filter(row => instanceAvailability(row, accountId).connect).length ?? 0,
      cachedHostCount: recent.hasCachedHost(session, allowsLocalHost) ? 1 : 0,
      hasActiveScope: scope?.accountId === accountId && allowsLocalHost(scope.hostId),
    });
  };
  const subscribe = (listener: () => void) => {
    let available = getSnapshot();
    const check = () => {
      const next = getSnapshot();
      if (available === next) return;
      available = next;
      listener();
    };
    const cleanup = [account.subscribeSession(check), computers.subscribe(check), recent.subscribe(check), business.subscribe(check)];
    return () => { for (const unsubscribe of cleanup) unsubscribe(); };
  };
  return { getSnapshot, subscribe };
}
