import type { PlatformBusinessStore } from "./platform-business.ts";

/** Reopen a cached target only after the current authenticated connection has populated its session directory. */
export async function restoreCachedSelection(
  business: Pick<PlatformBusinessStore, "getSnapshot" | "loadCapabilities" | "listSessions" | "openHistory">,
  sessionId: string,
  current: () => boolean,
): Promise<void> {
  const stillSelected = () => {
    const { sessionId: selected } = business.getSnapshot();
    return current() && (selected === null || selected === sessionId);
  };
  if (!stillSelected()) return;
  if (business.getSnapshot().sessions === null) {
    await business.loadCapabilities();
    if (!stillSelected()) return;
    await business.listSessions();
  }
  if (stillSelected()) await business.openHistory(sessionId, stillSelected);
}
