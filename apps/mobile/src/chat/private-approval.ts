import { BOT_CAP_PRIVATE_LEGACY_LIVE, type BotContextV1, type BotPendingConfirmation, type BotPrivateCard, type BotPrivateCardResult } from "@dsh-mobile/protocol";
import { isBotDshWriteTool } from "../store/bot-dsh-view.ts";
import { supportsBotPrivateApproval } from "../transport/bot-connection.ts";
import type { ActiveBotSessionSnapshot, BotConfirmationEntry } from "../store/bot-store.ts";

export const BOT_REJECTION_LIMIT = 512;

export function usesLiveConfirmation(context: BotContextV1, confirmation: BotPendingConfirmation) {
  return !supportsBotPrivateApproval(context) || isBotDshWriteTool(confirmation.toolName)
    || (confirmation.legacyLive === true && context.negotiatedCaps.includes(BOT_CAP_PRIVATE_LEGACY_LIVE));
}

export function approvalStatus(card: BotPrivateCard) {
  const decision = {
    pending: "等待确认", approved: card.grantScope === "turn" ? "已允许本回合" : card.allowTurnGrant && !card.grantScope ? "已允许" : "已允许一次",
    declined: "已拒绝", expired: "已过期", cancelled: "已取消", revoked: "已撤销",
  }[card.decision];
  const execution = {
    not_started: "尚未开始", waiting: "等待开始", running: "正在执行", succeeded: "执行成功", failed: "执行失败",
    not_executed: card.reasonCode === "target_changed" ? "未执行，目标已变化"
      : card.reasonCode === "revalidation_failed" ? "未执行，权限或目标复核失败" : "未执行", unknown: "执行结果待核实",
  }[card.execution];
  return { decision, execution };
}

type Session = ActiveBotSessionSnapshot | null | undefined;

export function approvalThread(active: Session) {
  return active?.context && !active.revokedReason && !active.offlineReadOnly && active.connectionState === "connected"
    ? active.activeThreadId ?? active.context.threadId : undefined;
}

export function currentApproval(active: Session, confirmId: string) {
  const threadId = approvalThread(active);
  return threadId ? active?.privateCards?.find(card => card.confirmId === confirmId && card.source.threadId === threadId) : undefined;
}

/** Never let an older live snapshot resurrect a card already settled in the ledger. */
export function pendingApprovalIds(active: Session, legacy: readonly BotConfirmationEntry[], now = Date.now()): string[] {
  const threadId = approvalThread(active);
  if (!threadId || !active) return [];
  const serverTime = now + (active.privateServerOffset ?? 0);
  const entries = new Map<string, number>();
  for (const { confirmation, routeChanged } of legacy) {
    if (!routeChanged && confirmation.expiresAt > serverTime) entries.set(confirmation.confirmId, confirmation.createdAt);
  }
  for (const card of active.privateCards ?? []) {
    if (card.source.threadId === threadId && card.decision === "pending" && card.expiresAt > serverTime) {
      entries.set(card.confirmId, card.updatedAt);
    } else entries.delete(card.confirmId);
  }
  for (const id of active.privateChecking ?? []) entries.delete(id);
  return [...entries.keys()].sort((a, b) => entries.get(a)! - entries.get(b)!);
}

export function sameApproval(card: BotPrivateCard, other: BotPrivateCard | undefined) {
  return !!other && card.confirmId === other.confirmId && card.revision === other.revision && card.turnId === other.turnId
    && card.toolCallId === other.toolCallId && card.argsDigest === other.argsDigest && card.source.threadId === other.source.threadId
    && card.source.spaceId === other.source.spaceId && card.source.contextId === other.source.contextId
    && card.source.requestId === other.source.requestId && card.source.sourceMessageId === other.source.sourceMessageId
    && card.source.sourceRevision === other.source.sourceRevision && card.decision === other.decision;
}

export function approvalOptions(active: Session, detail: Pick<BotPrivateCardResult, "card" | "complete" | "details">, now = Date.now()) {
  const { card } = detail;
  const live = active?.pendingConfirmations.find(entry => entry.confirmation.confirmId === card.confirmId);
  const canReject = card.decision === "pending" && card.expiresAt > now + (active?.privateServerOffset ?? 0)
    && !active?.privateChecking?.includes(card.confirmId) && !live?.submitting && sameApproval(card, currentApproval(active, card.confirmId));
  const canApprove = canReject && card.mode !== "dispatch" && !live?.routeChanged && detail.complete
    && [card.target, card.impact, card.risk].every(value => value.trim().length > 0)
    && detail.details.length > 0;
  const grant = live?.confirmation;
  const canGrantTurn = canApprove && card.mode === "live" && card.allowTurnGrant && !card.needsSecondCheck
    && grant?.toolName === "bot_computer_exec" && grant.allowTurnGrant === true && grant.turnId === card.turnId
    && grant.toolCallId === card.toolCallId && grant.argsDigest === card.argsDigest;
  return { canReject, canApprove, canGrantTurn };
}
