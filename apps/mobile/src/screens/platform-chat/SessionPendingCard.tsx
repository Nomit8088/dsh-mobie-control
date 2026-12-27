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
import { AlertCircleIcon, ClockIcon, SuccessIcon } from "../../ui/codex/icons.tsx";
import { BusyIndicator } from "../../ui/codex/Motion.tsx";
import { text } from "../../ui/codex/Primitives.tsx";
import { QuestionRequestCard } from "../../ui/codex/QuestionRequestCard.tsx";
import { metrics, useCodexColors, useCodexFonts } from "../../ui/codex/tokens.ts";
import { isTurnRunning } from "./helpers.ts";
import type { Pending, RunAction } from "./types.ts";

const settlementLabels = {
  submitting: "提交中", submitted: "待确认", queued: "已排队", settled: "已确认", external: "他端已处理",
  conflict: "状态冲突", expired: "已过期", revoked: "已撤销", "closed-unconfirmed": "待核实", failed: "提交失败",
};

export function pendingTone(status: PendingSettlementRecord["status"] | undefined) {
  if (status === "settled") return "success";
  return status === "submitted" || status === "submitting" || status === "queued" || status === "external" ? "info" : "warn";
}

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
        return kind === "approval" ? "审批已排队，等待电脑确认" : "答复已进入电脑端后续队列，等待结算";
      case "submitted":
      case "submitting":
        return "已提交，等待电脑端结算确认";
    }
  }
  if (result.settleState === "settled") {
    return kind === "approval" ? "审批已由电脑端确认" : "答复已由电脑端确认";
  }
  if (result.settleState === "queued") {
    return kind === "approval" ? "审批已排队，等待电脑确认" : "答复已进入电脑端后续队列，等待结算";
  }
  return "已提交，等待电脑端结算确认";
}

export function SessionPendingCard({ item, business, sessionId, run, pendingApproval, setPendingApproval, canRejectWithReason = false }: {
  item: Pending;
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
  const cardAnswerable = item.answerable && !nonAnswerable;
  const checkPending = () => {
    const snap = business.getSnapshot();
    const hasPending = snap.pending.some((row) => row.sessionId === item.sessionId && pendingKey(row) === itemKey);
    if (!hasPending && snap.pendingSettlements[itemKey] === undefined) {
      throw new PlatformBusinessRpcError("permission/denied");
    }
  };
  const status = currentSettlement?.status;
  const statusLabel = status && settlementLabels[status];
  const ink = status === "settled" ? colors.online : status === "external" ? colors.textSecondary :
    inFlight || status === "closed-unconfirmed" ? colors.warn : colors.danger;
  const Icon = status === "settled" ? SuccessIcon : inFlight || status === "external" ? ClockIcon : AlertCircleIcon;
  // Keep the card mounted so a settlement update cannot reset a typed answer or rejection reason.
  const receipt = currentSettlement && <View style={{ flexDirection: "row", alignItems: "center", gap: metrics.space.sm }}>
    {status === "submitting" ? <BusyIndicator size="small" color={ink} /> : <Icon size={17} color={ink} />}
    <Text accessibilityLiveRegion="polite" style={text(fonts.small, { color: ink, flex: 1 })}>{currentSettlement.detail}</Text>
  </View>;
  if (item.kind === "question") {
    return (
      <QuestionRequestCard
        pendingId={item.pendingId}
        phase={item.phase}
        questions={item.questions as QuestionItem[]}
        answerable={cardAnswerable}
        statusLabel={statusLabel}
        busy={inFlight}
        onAnswer={(answers) => run(async () => {
          checkPending();
          const result = await business.respondPending(sessionId, item.pendingId, { kind: "question", answers });
          return pendingRespondToast("question", result, business.getSnapshot().pendingSettlements[itemKey]);
        }, "未能提交答复")}
      >{receipt}</QuestionRequestCard>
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
          return { message: "审批已拒绝，但说明未能发送，请检查会话后手动补充", tone: "warn" };
        }
      }
      return { message: "审批已拒绝，但说明未能发送，请检查会话后手动补充", tone: "warn" };
    }
  }, "未能提交审批");
  return (
    <ApprovalRequestCard toolName={item.toolName} displayReason={item.displayReason} reason={item.reason}
      commandText={item.commandText} diffText={item.diffText} answerable={cardAnswerable} busy={inFlight} statusLabel={statusLabel}
      confirming={pendingApproval === item} onConfirmChange={(confirming) => setPendingApproval(confirming ? item : null)}
      canRejectWithReason={canRejectWithReason} onRespond={respond} onRejectWithReason={rejectWithReason}>{receipt}</ApprovalRequestCard>
  );
}
