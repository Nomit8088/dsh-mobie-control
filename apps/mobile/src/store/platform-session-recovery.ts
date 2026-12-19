import type { PlatformBusinessStore } from "./platform-business.ts";

export type SessionRecoveryTarget = { hostId: string; sessionId: string; bindingId: string; loginSessionId: string };

/** Keep an offline edit only for the same selection object and registration, even after a reconnect. */
export function recoveryDraftText(target: SessionRecoveryTarget | null | false, epoch: number | undefined,
  draft: { target: SessionRecoveryTarget; epoch?: number; text: string } | null): string {
  return target && draft?.target === target && draft.epoch === epoch ? draft.text : "";
}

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
