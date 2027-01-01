import { BOT_CAP_PRIVATE_LEGACY_LIVE, type BotContextV1, type BotPendingConfirmation, type BotPrivateCard,
  type BotPrivateCardResult, type BotPrivateStep } from "@dsh-mobile/protocol";
import { isBotDshWriteTool } from "../store/bot-dsh-view.ts";
import { supportsBotPrivateApproval } from "../transport/bot-connection.ts";
import type { ActiveBotSessionSnapshot, BotConfirmationEntry } from "../store/bot-store.ts";
import { latestApprovals } from "./bot-reply-records.ts";
export { latestApprovals };

export const BOT_REJECTION_LIMIT = 512;

const reviewReasons = {
  low_risk: "已核对为低风险浏览操作", uncertain: "无法确定操作影响", ineligible: "不符合自动审批条件",
  unauthorized: "缺少授权", unsupported: "此操作不支持自动审批", timeout: "审核超时", cancelled: "审核已取消",
  invalid_output: "审核结果无效", unavailable: "审核服务不可用", manual: "要求逐项确认", stale: "目标或页面已变化",
  sensitive: "涉及敏感操作", out_of_scope: "超出本次授权范围", insufficient_evidence: "缺少可核实的现场信息", revoked: "授权已撤销",
};

export const reviewRouteLabels = {
  node: "跟随节点默认（本地独立审核）", current: "复用当前 Bot 模型", selected: "指定已授权模型",
};

export function reviewBasis(card: BotPrivateCard) {
  const review = card.review;
  if (!review) return undefined;
  const source = { ai: "智能审批", trust: "任务授权", rule: "规则审批", human: review.route ? "转人工确认" : "人工确认" }[review.source];
  const shadow = review.stage === "shadow" ? `${review.suggestion === "allow" ? "建议允许" : review.suggestion === "manual" ? "建议人工确认" : "仅评估"}，未自动放行` : "";
  const action = review.kind && { paginate: "翻页", filter: "筛选", query: "查询" }[review.kind];
  // Legacy receipts contain the actual model, but cannot prove how it was chosen.
  return [source, review.route && reviewRouteLabels[review.route], action, reviewReasons[review.reason], shadow].filter(Boolean).join(" · ");
}

export function automaticApproval(card: BotPrivateCard) {
  return card.decision === "approved" && !!card.review && card.review.stage !== "shadow" && card.review.source !== "human";
}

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
    not_started: "尚未开始", waiting: "等待开始", running: "正在执行", succeeded: "执行成功",
    failed: card.reasonCode === "connector/conflict" ? "执行失败，目标已被外部修改" : "执行失败",
    not_executed: card.reasonCode === "target_changed" ? "未执行，目标已变化"
      : card.reasonCode === "revalidation_failed" ? "未执行，权限或目标复核失败"
      : card.reasonCode === "pre_outbound_aborted" ? "未执行，发送前已中止"
      : card.reasonCode === "interrupted_before_outbound" ? "未执行，重启前未发出" : "未执行",
    unknown: "执行结果待核实",
  }[card.execution];
  return { decision: automaticApproval(card) ? "已自动批准" : decision, execution };
}

export function approvalWarning(card: BotPrivateCard) {
  const { decision, execution } = approvalStatus(card);
  if (card.execution === "failed" || card.execution === "unknown") return execution;
  if (card.decision !== "pending" && card.decision !== "approved") return decision;
  return card.execution === "not_executed" ? execution : undefined;
}

/** Count execution once per tool call. Its individual approval decisions stay independently addressable. */
export function approvalProgress(cards: readonly BotPrivateCard[], steps: readonly BotPrivateStep[],
  totalSteps: number, checking: readonly string[] = []) {
  const byCall = new Map<string, { step?: BotPrivateStep; cards: BotPrivateCard[] }>();
  for (const step of steps) byCall.set(step.toolCallId, { step, cards: [] });
  for (const card of cards) {
    const call = byCall.get(card.toolCallId);
    if (call) call.cards.push(card);
    else byCall.set(card.toolCallId, { cards: [card] });
  }
  const calls = [...byCall.values()];
  const total = Math.max(calls.length, totalSteps);
  const completed = calls.filter(({ step, cards }) => cards.length ? cards.every(card => card.execution === "succeeded")
    : step?.state === "succeeded").length;
  const auto = cards.filter(automaticApproval).length;
  // A mixed-version projection can omit the reviewer entirely while retaining the decision.
  const human = cards.filter(card => (card.decision === "approved" && card.review?.source === "human") || card.decision === "declined").length;
  const running = cards.find(c => c.decision === "approved" && ["running", "waiting", "not_started"].includes(c.execution));
  const uncertain = cards.find(c => c.execution === "unknown" || checking.includes(c.confirmId));
  const problem = uncertain ?? cards.find(c => c.execution === "failed") ?? cards.find(approvalWarning);
  const issue = problem ? checking.includes(problem.confirmId) ? "决定待核实" : approvalWarning(problem)
    : calls.some(c => !c.cards.length && c.step?.state === "failed") ? "执行失败"
    : calls.some(c => !c.cards.length && c.step?.state === "unknown") ? "执行结果待核实"
    : calls.some(c => !c.cards.length && c.step?.state === "stopped") ? "已停止" : undefined;
  return { calls, total, completed, auto, human, running, uncertain, issue, problem };
}

type Session = ActiveBotSessionSnapshot | null | undefined;

export function approvalThread(active: Session) {
  return active?.context && !active.revokedReason && !active.offlineReadOnly && active.connectionState === "connected"
    ? active.activeThreadId ?? active.context.threadId : undefined;
}

export function currentApproval(active: Session, confirmId: string) {
  const threadId = approvalThread(active);
  if (!threadId) return undefined;
  let selected: BotPrivateCard | undefined;
  for (const card of active?.privateCards ?? []) {
    if (card.confirmId === confirmId && card.source.threadId === threadId && (!selected || selected.revision < card.revision)) selected = card;
  }
  return selected;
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
  for (const card of latestApprovals(active.privateCards ?? [], threadId).values()) {
    if (card.decision === "pending" && card.expiresAt > serverTime) {
      entries.set(card.confirmId, card.updatedAt);
    } else entries.delete(card.confirmId);
  }
  for (const id of active.privateChecking ?? []) entries.delete(id);
  return [...entries.keys()].sort((a, b) => entries.get(a)! - entries.get(b)!);
}

export function sameApproval(card: BotPrivateCard, other: BotPrivateCard | undefined) {
  return !!other && card.confirmId === other.confirmId && card.revision === other.revision && card.turnId === other.turnId
    && card.toolCallId === other.toolCallId && card.argsDigest === other.argsDigest && card.source.threadId === other.source.threadId
    && card.mode === other.mode && card.execution === other.execution && card.expiresAt === other.expiresAt
    && card.title === other.title && card.target === other.target && card.impact === other.impact && card.risk === other.risk
    && card.allowTurnGrant === other.allowTurnGrant && card.needsSecondCheck === other.needsSecondCheck
    && card.source.sourceKind === other.source.sourceKind && card.source.turnId === other.source.turnId
    && card.source.spaceId === other.source.spaceId && card.source.contextId === other.source.contextId
    && card.review?.route === other.review?.route && card.review?.reviewModelId === other.review?.reviewModelId
    && card.review?.reason === other.review?.reason && card.review?.source === other.review?.source
    && card.review?.stage === other.review?.stage && card.review?.suggestion === other.review?.suggestion
    && card.review?.hostId === other.review?.hostId && card.review?.tabId === other.review?.tabId
    && card.review?.scopeId === other.review?.scopeId && card.review?.targetHash === other.review?.targetHash
    && card.review?.projectHash === other.review?.projectHash && card.review?.origin === other.review?.origin
    && card.source.requestId === other.source.requestId && card.source.sourceMessageId === other.source.sourceMessageId
    && card.source.sourceRevision === other.source.sourceRevision && card.decision === other.decision;
}

export function approvalService(card: BotPrivateCard, tool?: string) {
  if (tool === "bot_google_gmail_write" || card.title.includes("Gmail")) return { name: "Gmail", icon: "gmail" } as const;
  if (tool === "bot_mail_write" || card.title.includes("QQ 邮箱")) return { name: "QQ 邮箱", icon: "qq-mail" } as const;
  if (tool === "bot_google_calendar_write" || card.title.includes("主日历")) return { name: "Google 日历", icon: "google-calendar" } as const;
  if (tool === "bot_google_drive_write" || card.title.includes("Google Drive")) return { name: "Google Drive", icon: "google-drive" } as const;
  if (tool === "bot_gitlab_write" || card.title.includes("GitLab")) return { name: "GitLab", icon: "gitlab" } as const;
  if (tool?.startsWith("bot_computer_") || card.review?.hostId) return { name: card.review?.hostId ?? card.target, computer: true } as const;
  return { name: "" } as const;
}

export function approvalFields(detail: BotPrivateCardResult, compact: boolean, tool?: string) {
  const { card, details } = detail;
  const labels: Record<string, string> = { 正文全文: "正文", 评论全文: "评论", 修改前时间: "原时间", 修改后时间: "新时间",
    修改后说明: "说明", 参会人: "受邀人", 父目录ID: "位置", body: "评论", projectId: "项目", instanceId: "实例", title: "标题", action: "操作",
    description: "说明", cwd: "工作区", command: "命令", args: "参数", bin: "程序", sourceBranch: "源分支", targetBranch: "目标分支" };
  const merge = details.some(d => d.label === "action" && d.value.includes("merge_request"));
  labels.iid = merge ? "合并请求" : "议题";
  const rows = details.filter(d => !(d.label === "对象" && d.value === card.target || d.label === "风险" && d.value === card.risk
    || d.label === "影响" && d.value === card.impact));
  const service = approvalService(card, tool);
  const showTarget = !rows.some(row => row.value === card.target && ["收件人", "工作区", "cwd", "项目", "位置"].includes(row.label))
    && (!compact || !(service.icon || service.computer && service.name === card.target) || card.mode === "detached" || !rows.length);
  if (showTarget) rows.unshift({ label: "对象", value: card.target });
  return rows.map(({ label, value }) => ({ label: Object.hasOwn(labels, label) ? labels[label]! : label, value,
    collapsible: card.needsSecondCheck && ["正文全文", "修改后说明", "说明", "内容", "变更文件", "command", "args", "description",
      "版本标记", "预分配日程ID", "日程ID", "目标日历", "动作"].includes(label) }));
}

export function approvalOptions(active: Session, detail: Pick<BotPrivateCardResult, "card" | "complete" | "details">, now = Date.now()) {
  const { card } = detail;
  const live = active?.pendingConfirmations.find(entry => entry.confirmation.confirmId === card.confirmId);
  const controlled = (live?.confirmation.toolName?.startsWith("bot_computer_") || !!card.review?.hostId)
    && ["human_takeover", "yielding", "estop"].includes(active?.computerStateMode ?? "");
  const canReject = card.decision === "pending" && card.expiresAt > now + (active?.privateServerOffset ?? 0)
    && !controlled && !active?.privateChecking?.includes(card.confirmId) && !live?.submitting && sameApproval(card, currentApproval(active, card.confirmId));
  const canApprove = canReject && card.mode !== "dispatch" && !live?.routeChanged && detail.complete
    && [card.target, card.impact, card.risk].every(value => value.trim().length > 0)
    && detail.details.length > 0;
  const grant = live?.confirmation;
  const canGrantTurn = canApprove && card.mode === "live" && card.allowTurnGrant && !card.needsSecondCheck
    && grant?.toolName === "bot_computer_exec" && grant.allowTurnGrant === true && grant.turnId === card.turnId
    && grant.toolCallId === card.toolCallId && grant.argsDigest === card.argsDigest;
  return { canReject, canApprove, canGrantTurn };
}
