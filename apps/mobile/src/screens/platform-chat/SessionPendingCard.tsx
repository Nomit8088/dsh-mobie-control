import type { QuestionItem } from "@dsh-mobile/protocol";
import { PlatformBusinessRpcError } from "../../protocol/platform-client.ts";
import type { PlatformBusinessStore } from "../../store/platform-business.ts";
import { ApprovalRequestCard } from "../../ui/codex/ApprovalRequestCard.tsx";
import { QuestionRequestCard } from "../../ui/codex/QuestionRequestCard.tsx";
import type { Pending, RunAction } from "./types.ts";

export function SessionPendingCard({ item, busy, business, sessionId, run, pendingApproval, setPendingApproval }: {
  item: Pending;
  busy: boolean;
  business: PlatformBusinessStore;
  sessionId: string;
  run: RunAction;
  pendingApproval: Pending | null;
  setPendingApproval: (item: Pending | null) => void;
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
  return <ApprovalRequestCard toolName={item.toolName} displayReason={item.displayReason} reason={item.reason}
    commandText={item.commandText} diffText={item.diffText} answerable={item.answerable} busy={busy}
    confirming={pendingApproval === item} onConfirmChange={(confirming) => setPendingApproval(confirming ? item : null)}
    onRespond={respond} />;
}
