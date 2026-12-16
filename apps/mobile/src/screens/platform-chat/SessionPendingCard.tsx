import { Text, View } from "react-native";
import type { QuestionItem, RespondValue } from "@dsh-mobile/protocol";
import { formatRejectionFollowUp } from "../../chat/approval-risk.ts";
import { PlatformBusinessRpcError } from "../../protocol/platform-client.ts";
import {
  isNonAnswerableSettlement,
  pendingKey,
  type PendingSettlementRecord,
  type PlatformBusinessStore,
} from "../../store/platform-business.ts";
import { ApprovalRequestCard } from "../../ui/codex/ApprovalRequestCard.tsx";
import { text } from "../../ui/codex/Primitives.tsx";
import { QuestionRequestCard } from "../../ui/codex/QuestionRequestCard.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../../ui/codex/tokens.ts";
import { isTurnRunning } from "./helpers.ts";
import type { Pending, RunAction } from "./types.ts";

export function pendingRespondToast(
  kind: "approval" | "question",
  result: RespondValue,
  settlement?: PendingSettlementRecord,
): string {
  if (settlement) {
    switch (settlement.status) {
      case "external":
        return "已在其他端（如电脑端）处理";
      case "expired":
      case "revoked":
      case "failed":
      case "closed-unconfirmed":
      case "conflict":
        return settlement.detail;
      case "settled":
        return kind === "approval" ? "审批已由电脑端确认" : "答复已由电脑端确认";
      case "queued":
        return "答复已进入电脑端后续队列，等待结算";
      case "submitted":
      case "submitting":
        break;
    }
  }
  if (result.settleState === "settled") {
    return kind === "approval" ? "审批已由电脑端确认" : "答复已由电脑端确认";
  }
  if (result.settleState === "queued") {
    return "答复已进入电脑端后续队列，等待结算";
  }
  return "已提交，等待电脑端结算确认";
}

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
  const colors = useCodexColors();
  const fonts = useCodexFonts();
  const itemKey = pendingKey(item);
  const currentSettlement = business.getSnapshot().pendingSettlements[itemKey];
  const inFlight = currentSettlement?.status === "submitting"
    || currentSettlement?.status === "submitted"
    || currentSettlement?.status === "queued";
  const nonAnswerable = currentSettlement !== undefined && isNonAnswerableSettlement(currentSettlement.status);
  const cardBusy = busy || inFlight;
  const cardAnswerable = item.answerable && !nonAnswerable;
  const checkPending = () => {
    const snap = business.getSnapshot();
    const hasPending = snap.pending.some((row) => row.sessionId === item.sessionId && pendingKey(row) === itemKey);
    if (!hasPending && snap.pendingSettlements[itemKey] === undefined) {
      throw new PlatformBusinessRpcError("permission/denied");
    }
  };
  const wrapWithStatus = (card: ReturnType<typeof QuestionRequestCard>) => {
    if (!currentSettlement?.detail) return card;
    const statusColor =
      currentSettlement.status === "conflict"
      || currentSettlement.status === "expired"
      || currentSettlement.status === "revoked"
      || currentSettlement.status === "failed"
        ? colors.danger
        : currentSettlement.status === "settled" || currentSettlement.status === "external"
          ? colors.online
          : colors.warn;
    return (
      <View style={{ gap: metrics.space.xs }}>
        {card}
        <Text accessibilityLiveRegion="polite" style={text(fonts.tiny, { color: statusColor })}>
          {currentSettlement.detail}
        </Text>
      </View>
    );
  };
  if (item.kind === "question") {
    return wrapWithStatus(
      <QuestionRequestCard
        pendingId={item.pendingId}
        phase={item.phase}
        questions={item.questions as QuestionItem[]}
        answerable={cardAnswerable}
        busy={cardBusy}
        onAnswer={(answers) => run(async () => {
          checkPending();
          const result = await business.respondPending(sessionId, item.pendingId, { kind: "question", answers });
          return pendingRespondToast("question", result, business.getSnapshot().pendingSettlements[itemKey]);
        }, "未能提交答复")}
      />,
    );
  }
  const respond = (value: "allowed-once" | "rejected") => run(async () => {
    checkPending();
    const result = await business.respondPending(sessionId, item.pendingId, { kind: "approval", value });
    setPendingApproval(null);
    return pendingRespondToast("approval", result, business.getSnapshot().pendingSettlements[itemKey]);
  }, "未能提交审批");
  const rejectWithReason = (reasonText: string) => run(async () => {
    checkPending();
    const result = await business.respondPending(sessionId, item.pendingId, { kind: "approval", value: "rejected" });
    setPendingApproval(null);
    const settlement = business.getSnapshot().pendingSettlements[itemKey];
    const baseToast = pendingRespondToast("approval", result, settlement);
    const confirmedRejected = result.settleState === "settled"
      && settlement?.status !== "external"
      && (settlement === undefined || settlement.status === "settled");
    if (!confirmedRejected) {
      if (settlement && settlement.status !== "submitted" && settlement.status !== "queued" && settlement.status !== "submitting") {
        return baseToast;
      }
      return `${baseToast}，待确认拒绝后再补充说明`;
    }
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
  return wrapWithStatus(
    <ApprovalRequestCard toolName={item.toolName} displayReason={item.displayReason} reason={item.reason}
      commandText={item.commandText} diffText={item.diffText} answerable={cardAnswerable} busy={cardBusy}
      confirming={pendingApproval === item} onConfirmChange={(confirming) => setPendingApproval(confirming ? item : null)}
      canRejectWithReason={canRejectWithReason} onRespond={respond} onRejectWithReason={rejectWithReason} />,
  );
}
