import type { QuestionItem } from "@dsh-mobile/protocol";
import { formatRejectionFollowUp } from "../../chat/approval-risk.ts";
import { PlatformBusinessRpcError } from "../../protocol/platform-client.ts";
import type { PlatformBusinessStore } from "../../store/platform-business.ts";
import { ApprovalRequestCard } from "../../ui/codex/ApprovalRequestCard.tsx";
import { QuestionRequestCard } from "../../ui/codex/QuestionRequestCard.tsx";
import { isTurnRunning } from "./helpers.ts";
import type { Pending, RunAction } from "./types.ts";

export function SessionPendingCard({ item, busy, business, sessionId, run, pendingApproval, setPendingApproval, canRejectWithReason = false }: {
  item: Pending;
  busy: boolean;
  business: PlatformBusinessStore;
  sessionId: string;
  run: RunAction;
  pendingApproval: Pending | null;
  setPendingApproval: (item: Pending | null) => void;
  canRejectWithReason?: boolean | undefined;
}) {
  const checkPending = () => {
    if (!business.getSnapshot().pending.includes(item)) throw new PlatformBusinessRpcError("permission/denied");
  };
  if (item.kind === "question") {
    return <QuestionRequestCard
      pendingId={item.pendingId}
      phase={item.phase}
      questions={item.questions as QuestionItem[]}
      answerable={item.answerable}
      busy={busy}
      onAnswer={(answers) => run(async () => {
        checkPending();
        await business.respondPending(sessionId, item.pendingId, { kind: "question", answers });
        return "答复已提交";
      }, "未能提交答复")}
    />;
  }
  const respond = (value: "allowed-once" | "rejected") => run(async () => {
    checkPending();
    await business.respondPending(sessionId, item.pendingId, { kind: "approval", value });
    setPendingApproval(null);
    return "审批已提交";
  }, "未能提交审批");
  const rejectWithReason = (reasonText: string) => run(async () => {
    checkPending();
    await business.respondPending(sessionId, item.pendingId, { kind: "approval", value: "rejected" });
    setPendingApproval(null);
    const followUp = formatRejectionFollowUp(item.toolName, reasonText);
    const preferSteer = isTurnRunning(business.getSnapshot(), sessionId);
    try {
      await business.sendMessage(followUp, preferSteer ? "steer" : "queue", { clearDraft: false });
      return "已拒绝审批并发送说明";
    } catch (error) {
      if (preferSteer && error instanceof PlatformBusinessRpcError && error.code === "session/steer-unavailable") {
        try {
          await business.sendMessage(followUp, "queue", { clearDraft: false });
          return "已拒绝审批并发送说明";
        } catch {
          return "审批已拒绝，但说明未能发送，请检查会话后手动补充";
        }
      }
      return "审批已拒绝，但说明未能发送，请检查会话后手动补充";
    }
  }, "未能提交审批");
  return <ApprovalRequestCard toolName={item.toolName} displayReason={item.displayReason} reason={item.reason}
    commandText={item.commandText} diffText={item.diffText} answerable={item.answerable} busy={busy}
    confirming={pendingApproval === item} onConfirmChange={(confirming) => setPendingApproval(confirming ? item : null)}
    canRejectWithReason={canRejectWithReason} onRespond={respond} onRejectWithReason={rejectWithReason} />;
}
