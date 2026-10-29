/** Home input always starts a new thread on the selected computer. */
import type { ConnectionPhase } from "../../contracts/host.ts";
import type { DraftAttachment } from "../../attachments/types.ts";

export interface HomeCommandState {
  phase: ConnectionPhase;
  currentHostId: string | null;
  activeSessionId: string | null;
  localDraft?: { id: string; hostId: string } | null;
  creatingSession: boolean;
  sending: boolean;
  routeName: string;
}

export interface HomeCommandActions {
  getState(): HomeCommandState;
  createSession(): Promise<boolean>;
  /** The optional third argument keeps older two-argument call sites compiling. */
  sendChatMessage(message: string, mode: "queue", attachments?: readonly DraftAttachment[]): Promise<boolean>;
}

export type HomeCommandResult = "empty" | "busy" | "offline" | "open_failed" | "send_failed" | "sent";

export async function sendNewThreadCommand(
  message: string,
  actions: HomeCommandActions,
  attachments: readonly DraftAttachment[] = [],
): Promise<HomeCommandResult> {
  const trimmed = message.trim();
  // Attachments-only is a valid prompt: DSH accepts an image/file with no text.
  if (trimmed.length === 0 && attachments.length === 0) return "empty";
  const before = actions.getState();
  if (before.creatingSession || before.sending) return "busy";
  if (before.phase.kind !== "ready" || before.currentHostId === null) return "offline";

  const created = await actions.createSession();
  const opened = actions.getState();
  // A new local draft has no host Session yet. Validate its identity before
  // handing the prompt to the store, which creates the Session on first send.
  // Keep the live-session path for clients that still open a Session eagerly.
  const newDraft = opened.routeName === "draft" && opened.localDraft != null &&
    opened.localDraft.hostId === before.currentHostId && opened.localDraft.id !== before.localDraft?.id;
  const newSession = opened.routeName === "chat" && opened.activeSessionId !== null &&
    opened.activeSessionId !== before.activeSessionId;
  if (!created || opened.phase.kind !== "ready" || opened.currentHostId !== before.currentHostId ||
      opened.phase.generation !== before.phase.generation || (!newDraft && !newSession)) {
    return "open_failed";
  }
  return await actions.sendChatMessage(trimmed, "queue", attachments) ? "sent" : "send_failed";
}
