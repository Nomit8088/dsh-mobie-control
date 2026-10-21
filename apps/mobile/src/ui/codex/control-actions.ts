/** Home input always starts a new thread on the selected computer. */
import type { ConnectionPhase } from "../../contracts/host.ts";
import type { DraftAttachment } from "../../attachments/types.ts";

export interface HomeCommandState {
  phase: ConnectionPhase;
  currentHostId: string | null;
  activeSessionId: string | null;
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
  // Creation and subscription are separate operations. A failed subscription
  // must not send the prompt to a previously open thread or a switched host.
  if (!created || opened.phase.kind !== "ready" || opened.currentHostId !== before.currentHostId ||
      opened.activeSessionId === null || opened.activeSessionId === before.activeSessionId || opened.routeName !== "chat") {
    return "open_failed";
  }
  return await actions.sendChatMessage(trimmed, "queue", attachments) ? "sent" : "send_failed";
}
