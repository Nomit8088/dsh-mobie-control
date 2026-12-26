import type { PlatformBusinessStore } from "./platform-business.ts";
import type { SessionReader } from "./platform-recent.ts";

export type SessionRecoveryTarget = { hostId: string; sessionId: string; bindingId: string; loginSessionId: string };

/** Ignore the mirror unless the user actually edited while offline. An acknowledged
 * send can clear the stored draft while the cached screen is still visible. */
export function resumedEdit(reader: SessionReader | undefined, loaded: string) {
  const edit = reader?.draft;
  if (!edit || edit.saved === edit.text || edit.text === loaded) return undefined;
  return { text: edit.text, conflict: edit.saved !== loaded };
}

export function readingTarget(reader: SessionReader, rows: readonly { key: string }[]) {
  if (reader.offset <= 0 || !rows.length) return undefined;
  const index = reader.anchor ? rows.findIndex(row => row.key === reader.anchor) : -1;
  if (index >= 0 && rows[0]?.key !== reader.newest) return { index };
  return { offset: reader.offset };
}

/** Keep an offline edit only for the same selection object and registration, even after a reconnect. */
export function recoveryDraftText(target: SessionRecoveryTarget | null | false, epoch: number | undefined,
  draft: { target: SessionRecoveryTarget; epoch?: number; text: string } | null): string {
  return target && draft?.target === target && draft.epoch === epoch ? draft.text : "";
}

/** Reopen a cached target only after the current authenticated connection has populated its session directory. */
export async function restoreCachedSelection(
  business: Pick<PlatformBusinessStore, "getSnapshot" | "loadCapabilities" | "listSessions" | "openHistory" | "refreshPending" | "subscribeNotifications">,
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
    if (!stillSelected()) return;
    // This path skips the home panel. Recover pending cards and reminders without holding up the transcript.
    void business.refreshPending().catch(() => {});
    void business.subscribeNotifications().catch(() => {});
  }
  if (stillSelected()) await business.openHistory(sessionId, stillSelected);
}
