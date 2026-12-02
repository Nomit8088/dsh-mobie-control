import type { HostNotificationEvent, NotificationOutcome, SessionPage } from "@dsh-mobile/protocol";
import { asRecord } from "../../chat/parse.ts";
import type { ChatViewState } from "../../contracts/chat.ts";
import { codexColors } from "../codex/palette.ts";

export type SessionAvatarConnection = "live" | "connecting" | "disconnected" | "history";
type TurnOutcome = "completed" | "failed" | "stopped";
export type SessionAvatarStatus = Exclude<SessionAvatarConnection, "live"> | TurnOutcome |
  "idle" | "searching" | "thinking" | "processing" | "approval" | "question";

export interface SessionAvatarSignals {
  connection: SessionAvatarConnection;
  pendingApproval?: boolean | undefined;
  pendingQuestion?: boolean | undefined;
  running?: boolean | undefined;
  searching?: boolean | undefined;
  thinking?: boolean | undefined;
  lastOutcome?: TurnOutcome | undefined;
}

export const SESSION_AVATAR_LABELS: Readonly<Record<SessionAvatarStatus, string>> = {
  connecting: "正在同步",
  disconnected: "更新已断开",
  history: "历史记录",
  idle: "空闲",
  searching: "正在检索",
  thinking: "正在思考",
  processing: "正在处理",
  approval: "等待审批",
  question: "等待回答",
  completed: "本轮已完成",
  failed: "本轮失败",
  stopped: "本轮已停止",
};

export function deriveSessionAvatarStatus(signals: SessionAvatarSignals): SessionAvatarStatus {
  if (signals.connection !== "live") return signals.connection;
  if (signals.pendingApproval) return "approval";
  if (signals.pendingQuestion) return "question";
  if (signals.running) {
    if (signals.searching) return "searching";
    if (signals.thinking) return "thinking";
    return "processing";
  }
  return signals.lastOutcome ?? "idle";
}

// The live ring supplements the status label. Use separate ink for light and dark
// headers while reusing the shared warning, failure and completed colors.
export function sessionAvatarRing(status: SessionAvatarStatus, scheme: "light" | "dark") {
  const colors = codexColors(scheme);
  const dark = scheme === "dark";
  switch (status) {
    case "connecting": return dark ? "#8FA8C7" : "#526D90";
    case "disconnected": return dark ? "#94A3B8" : "#64748B";
    case "history": return colors.textFaint;
    case "idle": return colors.textTertiary;
    case "searching": return dark ? "#8C8EFF" : "#4749C1";
    case "thinking": return dark ? "#B28AFF" : "#7538C4";
    case "processing": return dark ? "#63ACFF" : "#1765BA";
    case "approval": return colors.warn;
    case "question": return dark ? "#37D3E7" : "#0E7490";
    case "completed": return colors.online;
    case "failed": return colors.danger;
    case "stopped": return dark ? "#B4A99B" : "#776859";
  }
}

type TranscriptSignals = Pick<SessionAvatarSignals, "connection" | "pendingApproval" | "pendingQuestion"> & {
  chat: ChatViewState | null;
  history: SessionPage | null;
  /** Latest notification for this session, if one has arrived. */
  recentTurn?: HostNotificationEvent | undefined;
  running: boolean;
};

const RETRIEVAL_TOOLS = new Set(["glob", "grep", "read", "read_image", "web_fetch", "web_search"]);
const NOTIFIED_OUTCOMES: Readonly<Record<NotificationOutcome, TurnOutcome | undefined>> = {
  succeeded: "completed",
  failed: "failed",
  error: "failed",
  cancelled: "stopped",
  interrupted: "stopped",
  unknown: undefined,
};

function turnEndOutcome(reason: unknown): TurnOutcome | undefined {
  switch (asRecord(reason)?.kind) {
    case "completed": return "completed";
    case "aborted":
    case "interrupted": return "stopped";
    case "blocked":
    case "max-tokens":
    case "error": return "failed";
  }
}

export function liveSessionAvatarCompletion(chat: ChatViewState | null): string | null {
  const boundary = chat?.turnBoundary;
  if (!chat || !boundary || boundary.running || boundary.seq <= chat.cursor) return null;
  return turnEndOutcome(boundary.reason) === "completed" ? String(boundary.seq) : null;
}

export function sessionAvatarFromChat({ chat, history, recentTurn, running, ...signals }: TranscriptSignals): SessionAvatarStatus {
  if (signals.connection !== "live" || signals.pendingApproval || signals.pendingQuestion) {
    return deriveSessionAvatarStatus(signals);
  }
  const turnBoundary = chat?.turnBoundary;
  if (running) {
    const boundarySeq = turnBoundary?.seq ?? -1;
    const streaming = chat?.streaming;
    const thinking = streaming !== undefined && streaming.startedAfterSeq >= boundarySeq && !streaming.retainedUntilStepEnd &&
      !streaming.text.trim() && Boolean(streaming.reasoningText?.trim());
    const searching = chat?.items.some((item) => item.seq > boundarySeq && item.kind === "tool" && item.status === "running" &&
      RETRIEVAL_TOOLS.has(item.toolName));
    return deriveSessionAvatarStatus({ ...signals, running, searching, thinking });
  }

  const historyBoundary = history?.records.findLast(({ event }) => event.type === "turn/start" || event.type === "turn/end")?.event;
  const latestBoundarySeq = Math.max(turnBoundary?.seq ?? -1, historyBoundary?.seq ?? -1);
  let lastOutcome: TurnOutcome | undefined;
  if (turnBoundary?.running === false && turnBoundary.seq === latestBoundarySeq) {
    lastOutcome = turnEndOutcome(turnBoundary.reason);
  }
  if (lastOutcome === undefined && historyBoundary?.type === "turn/end" && historyBoundary.seq === latestBoundarySeq) {
    lastOutcome = turnEndOutcome(asRecord(historyBoundary.data)?.reason);
  }
  // A durable turn/end can arrive before its notification. A notification from
  // an older turn cannot restore an outcome after a newer turn boundary.
  if (recentTurn && (chat === null || recentTurn.sessionId === chat.sessionId) &&
      (recentTurn.seq > latestBoundarySeq || (recentTurn.seq === latestBoundarySeq && lastOutcome === undefined))) {
    lastOutcome = NOTIFIED_OUTCOMES[recentTurn.outcome];
  }
  return deriveSessionAvatarStatus({ ...signals, lastOutcome });
}
