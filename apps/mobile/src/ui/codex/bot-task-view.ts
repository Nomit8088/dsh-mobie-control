import { canLookupPendingBind } from "../../store/bot-tasks.ts";
/**
 * Pure-TS view-model helpers for the managed Bot Task Center & Task Detail UI (P4-A).
 * Zero React Native imports so `node --test` verifies every status label, degradation message,
 * evidence attribution, host filter, and summary bar rule directly.
 */
import type {
  BotDshDispatchReceipt,
  BotTaskAction,
  BotTaskBusinessState,
  BotTaskCommandPhase,
  BotTaskCommandView,
  BotTaskEvidenceMessage,
  BotTaskListFilter,
  BotTaskVerificationReason,
  BotTaskView,
} from "@dsh-mobile/protocol";
import { describeTaskRefusal } from "../../store/bot-tasks.ts";
import type {
  BotTaskDegradedReason,
  BotTaskKnownHost,
  BotTaskLocalDraftStatus,
  BotTasksSessionState,
} from "../../store/bot-tasks.ts";
import { botDshTimelineCard, type BotDshTimelineCard } from "../../store/bot-dsh-timeline.ts";
import type { DshHumanInteraction, DshTimelineSummary } from "@dsh-mobile/protocol";

export type BotTaskTone = "online" | "warn" | "danger" | "muted" | "neutral";

export interface BotTaskStatePresentation {
  readonly label: string;
  readonly tone: BotTaskTone;
  readonly active: boolean;
  readonly accessibilityLabel: string;
}

const ACTIVE_STATES: ReadonlySet<BotTaskBusinessState> = new Set([
  "confirming",
  "authorized",
  "binding",
  "queued",
  "running",
  "waiting_answer",
  "waiting_approval",
  "verifying",
  "review_required",
]);

export function isBotTaskActiveState(state: BotTaskBusinessState): boolean {
  return ACTIVE_STATES.has(state);
}

export function describeBotTaskState(state: BotTaskBusinessState, latest?: BotTaskCommandView): BotTaskStatePresentation {
  if (latest?.kind === "bind" && latest.phase === "unknown" && latest.bindRefusal) {
    return { label: "创建前已拒绝", tone: "warn", active: false, accessibilityLabel: "任务状态：创建前已拒绝，未创建会话" };
  }
  if (state === "cancelled" && describeTaskRefusal(latest)) {
    return { label: "未执行", tone: "warn", active: false, accessibilityLabel: "任务状态：未执行" };
  }
  switch (state) {
    case "confirming":
      return { label: "待确认", tone: "warn", active: true, accessibilityLabel: "任务状态：待确认" };
    case "authorized":
      return { label: "已授权", tone: "neutral", active: true, accessibilityLabel: "任务状态：已授权" };
    case "binding":
      return { label: "正在绑定会话", tone: "neutral", active: true, accessibilityLabel: "任务状态：正在绑定会话" };
    case "queued":
      return { label: "已排队", tone: "neutral", active: true, accessibilityLabel: "任务状态：已排队" };
    case "running":
      return { label: "执行中", tone: "online", active: true, accessibilityLabel: "任务状态：执行中" };
    case "waiting_answer":
      return { label: "等待回答", tone: "warn", active: true, accessibilityLabel: "任务状态：等待回答" };
    case "waiting_approval":
      return { label: "等待审批", tone: "warn", active: true, accessibilityLabel: "任务状态：等待审批" };
    case "verifying":
      return { label: "结果待核实", tone: "warn", active: true, accessibilityLabel: "任务状态：结果待核实" };
    case "completed":
      return { label: "已完成", tone: "online", active: false, accessibilityLabel: "任务状态：已完成" };
    case "failed":
      return { label: "已失败", tone: "danger", active: false, accessibilityLabel: "任务状态：已失败" };
    case "cancelled":
      return { label: "已取消", tone: "muted", active: false, accessibilityLabel: "任务状态：已取消" };
    case "review_required":
      return { label: "需重新确认", tone: "warn", active: true, accessibilityLabel: "任务状态：需重新确认" };
    case "detached":
      return { label: "已解除关联", tone: "muted", active: false, accessibilityLabel: "任务状态：已解除关联" };
    case "denied":
      return { label: "已拒绝", tone: "muted", active: false, accessibilityLabel: "任务状态：已拒绝" };
    case "expired":
      return { label: "授权已过期", tone: "muted", active: false, accessibilityLabel: "任务状态：授权已过期" };
  }
}

/** Timeline-aware task-center detail projection. It keeps host facts separate from command state. */
export function botTaskTimelineView(summary: DshTimelineSummary, interactions: readonly DshHumanInteraction[] = []): BotDshTimelineCard {
  return botDshTimelineCard(summary, interactions);
}

export function describeCommandPhase(phase: BotTaskCommandPhase): { label: string; tone: BotTaskTone } {
  switch (phase) {
    case "unknown":
      return { label: "回执未知（待核实）", tone: "warn" };
    case "bound":
      return { label: "已绑定会话", tone: "neutral" };
    case "accepted":
      return { label: "宿主已受理（未证实完成）", tone: "warn" };
    case "queued":
      return { label: "已在宿主排队", tone: "neutral" };
    case "running":
      return { label: "宿主执行中", tone: "online" };
    case "completed":
      return { label: "宿主已确认完成", tone: "online" };
    case "failed":
      return { label: "宿主已确认失败", tone: "danger" };
    case "cancelled":
      return { label: "宿主已确认取消", tone: "muted" };
  }
}

export function describeVerificationReason(reason?: BotTaskVerificationReason): string | null {
  switch (reason) {
    case "receipt_unknown":
      return "原命令回执缺失或尚未证实，未自动重发；请核对主机状态或前往工作台确认。";
    case "missing_coordinates":
      return "缺少会话或回合坐标，无法自动查证原命令；请前往工作台核对原会话。";
    case "in_flight_check":
      return "存在未结束的发送或查证记录，暂不能直接认定结果；请核对原命令。";
    case "host_offline":
      return "目标电脑当前离线，仅展示节点最后同步的记录。";
    case "write_disabled":
      return "节点未开启受管执行开关，仅展示已授权的节点只读记录。";
    case "execute_unavailable":
      return "当前连接未协商受管执行能力，暂不可触发主机查证；可前往工作台核对。";
    case "context_review_required":
      return "任务原文或允许范围已变更，需要重新确认后再执行。";
    case "grant_expired":
      return "任务授权已过期，不能直接续发或沿用旧许可。";
    default:
      return null;
  }
}

export function formatTaskActionLabel(action: BotTaskAction): string {
  switch (action) {
    case "discuss": return "讨论";
    case "inspect": return "只读分析";
    case "test": return "运行测试";
    case "writeCode": return "修改代码";
    case "publishMR": return "发布合并请求";
  }
}

export function formatTaskSyncTime(timestampMs: number | null | undefined): string {
  if (typeof timestampMs !== "number" || !Number.isFinite(timestampMs) || timestampMs <= 0) {
    return "尚未同步";
  }
  const date = new Date(timestampMs);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export interface BotTaskSummaryBarView {
  readonly visible: boolean;
  readonly label: string;
  readonly detail: string;
  readonly tone: BotTaskTone;
  readonly accessibilityLabel: string;
}

/**
 * Main chat entry bar above transcript (design 05):
 * - Hidden when revoked, unknown Bot turn occupies single-slot banner, unsupported without cached tasks,
 *   or 0 active tasks (task center entry remains available in the `⋯` menu).
 */
export function botTaskSummaryBarView(
  tasks: BotTasksSessionState | undefined,
  options: { revoked: boolean; hasUnknownTurn: boolean },
): BotTaskSummaryBarView {
  if (!tasks || options.revoked || options.hasUnknownTurn) {
    return { visible: false, label: "", detail: "", tone: "muted", accessibilityLabel: "" };
  }
  const sourceItems = (tasks.hostFilter !== null || tasks.stateFilter !== "all")
    ? tasks.summaryItems
    : tasks.items;
  const active = sourceItems.filter(item => isBotTaskActiveState(item.state));
  if (active.length === 0) {
    return { visible: false, label: "", detail: "", tone: "muted", accessibilityLabel: "" };
  }
  const runningCount = active.filter(item => item.state === "running" || item.state === "queued" || item.state === "binding").length;
  const waitingCount = active.filter(item => item.state === "waiting_answer" || item.state === "waiting_approval").length;
  const verifyingCount = active.filter(item => item.needsVerification || item.state === "verifying").length;
  const parts: string[] = [];
  if (runningCount > 0) parts.push(`${runningCount} 执行中`);
  if (waitingCount > 0) parts.push(`${waitingCount} 待处理`);
  if (verifyingCount > 0) parts.push(`${verifyingCount} 待核实`);
  if (parts.length === 0) parts.push(`${active.length} 项进行中`);
  const label = parts.join(" · ");
  const detail = tasks.degradedReason === "offline"
    ? `离线快照 · ${formatTaskSyncTime(tasks.syncedAt)}`
    : tasks.degradedReason === "write_disabled"
      ? "只读模式"
      : "任务中心";
  const tone: BotTaskTone = verifyingCount > 0 || waitingCount > 0 ? "warn" : runningCount > 0 ? "online" : "neutral";
  return {
    visible: true,
    label,
    detail,
    tone,
    accessibilityLabel: `打开任务中心，${label}，${detail}`,
  };
}

export interface BotTaskDegradedBannerView {
  readonly title: string;
  readonly body: string;
  readonly tone: BotTaskTone;
}

export function describeTaskDegradedBanner(
  reason: BotTaskDegradedReason,
  syncedAt: number | null,
): BotTaskDegradedBannerView | null {
  switch (reason) {
    case "none":
      return null;
    case "write_disabled":
      return {
        title: "节点只读模式",
        body: "当前节点未开启受管执行，仅展示已授权的节点记录与原文依据；如需确认主机实时进展，请前往原工作台。",
        tone: "neutral",
      };
    case "old_node":
      return {
        title: "当前节点暂不支持任务中心视图",
        body: "已自动降级，不会发送不受支持的任务查询请求。你仍可通过对话中的调度回执前往原工作台查看会话。",
        tone: "warn",
      };
    case "offline":
      return {
        title: "Bot 节点离线 · 本机加密只读快照",
        body: syncedAt
          ? `当前离线 · 仅显示只读快照（最后同步 ${formatTaskSyncTime(syncedAt)}）。重连后仅安全刷新状态，不会自动发送或重试命令，也不会在节点代为排队。`
          : "当前离线 · 仅显示只读快照。无法连接 Bot 节点，请重连后安全刷新任务列表；不会自动发送或重试命令。",
        tone: "warn",
      };
    case "revoked":
      return {
        title: "权限已撤销",
        body: "受控任务正文与操作已隐藏。如需继续使用，请重新确认授权。",
        tone: "danger",
      };
    case "no_permission":
      return {
        title: "未开通受管任务权限",
        body: "当前 Bot 尚未满足本人空间与 DSH 调度授权条件，仅保留普通聊天。",
        tone: "muted",
      };
  }
}

/**
 * Distinct host-offline banner shown when the Bot node itself IS online,
 * while the specific target computer (`task.target.hostOnline === false`) is offline.
 */
export function describeTaskHostOfflineBanner(
  task: BotTaskView,
  connected: boolean,
): BotTaskDegradedBannerView | null {
  if (!connected || task.target.hostOnline !== false) return null;
  return {
    title: "目标电脑离线 · Bot 节点在线",
    body: "仅展示节点已同步记录；待电脑重新上线后再核实或处理，不会自动改派其他电脑。",
    tone: "warn",
  };
}

export function describeLocalDraftStatus(status: BotTaskLocalDraftStatus): { label: string; tone: BotTaskTone } {
  switch (status) {
    case "local_draft":
      return { label: "本机草稿", tone: "neutral" };
    case "reverify_required":
      return { label: "重连待核验", tone: "warn" };
    case "stale_target":
      return { label: "目标已变更", tone: "danger" };
  }
}

export interface BotTaskHostFilterOption {
  readonly hostId: string | null;
  readonly label: string;
}

export function extractTaskHostFilters(
  items: readonly BotTaskView[],
  knownHosts: readonly BotTaskKnownHost[] = [],
  activeHostFilter: string | null = null,
): readonly BotTaskHostFilterOption[] {
  const seen = new Map<string, string>();
  for (const host of knownHosts) {
    if (!seen.has(host.hostId)) {
      seen.set(host.hostId, host.label.trim() || host.hostId);
    }
  }
  for (const item of items) {
    seen.set(item.target.hostId, item.target.hostName?.trim() || item.target.hostId);
  }
  if (activeHostFilter && !seen.has(activeHostFilter)) {
    seen.set(activeHostFilter, activeHostFilter);
  }
  return [
    { hostId: null, label: "全部电脑" },
    ...[...seen.entries()].map(([hostId, label]) => ({ hostId, label })),
  ];
}

export const BOT_TASK_STATE_FILTER_OPTIONS: readonly { readonly value: BotTaskListFilter; readonly label: string }[] = [
  { value: "all", label: "全部" },
  { value: "active", label: "进行中" },
  { value: "verifying", label: "待核实" },
  { value: "completed", label: "已完成" },
  { value: "failed", label: "已失败" },
];

export interface BotTaskEvidencePresentation {
  readonly badge: string;
  readonly tone: BotTaskTone;
  readonly subtitle: string;
  readonly isSummaryOnly: boolean;
}

export function describeEvidenceMessage(message: BotTaskEvidenceMessage, index: number): BotTaskEvidencePresentation {
  const rev = `版本 v${message.sourceRevision}`;
  const order = `#${index + 1}`;
  switch (message.source) {
    case "human":
      return {
        badge: "本人原文",
        tone: "online",
        subtitle: `${order} · ${rev}${message.replyTo ? ` · 回复 ${message.replyTo}` : ""}${message.supersedes ? ` · 纠正 ${message.supersedes}` : ""}`,
        isSummaryOnly: false,
      };
    case "dsh":
      return {
        badge: "DSH 原文",
        tone: "neutral",
        subtitle: `${order} · ${rev}${message.replyTo ? ` · 关联 ${message.replyTo}` : ""}`,
        isSummaryOnly: false,
      };
    case "bot":
      return {
        badge: "Bot 摘要 / 参考",
        tone: "warn",
        subtitle: `${order} · ${rev} · 仅供参考，不替代原会话正文`,
        isSummaryOnly: true,
      };
    case "external":
      return {
        badge: "外部上下文引用",
        tone: "muted",
        subtitle: `${order} · ${rev}`,
        isSummaryOnly: false,
      };
  }
}

/** Build a verified `BotDshDispatchReceipt` to jump to the original workbench session, only when `sessionId` exists. */
export function buildTaskWorkbenchReceipt(task: BotTaskView): BotDshDispatchReceipt | null {
  if (!task.target.sessionId) return null;
  return {
    hostId: task.target.hostId,
    hostName: task.target.hostName?.trim() || task.target.hostId,
    workspaceName: task.title || task.target.workspaceId,
    sessionId: task.target.sessionId,
  };
}

/** Check whether a command has all coordinates required for explicit `bot/task/status` reconciliation. */
export function canExplicitlyReconcileCommand(
  task: BotTaskView,
  command: BotTaskCommandView | undefined,
  options: { executeSupported: boolean; connected: boolean; offlineReadOnly: boolean; revoked: boolean },
): { allowed: boolean; reason?: string } {
  if (options.revoked) return { allowed: false, reason: "权限已撤销" };
  if (options.offlineReadOnly || !options.connected) return { allowed: false, reason: "当前离线，重连后方可核对主机状态" };
  if (task.target.hostOnline === false) return { allowed: false, reason: "目标电脑当前离线，无法查证主机状态" };
  if (command?.kind === "bind" && command.bindRefusal) {
    return { allowed: false, reason: "宿主已确认创建前拒绝，未创建会话，无需重复查证" };
  }
  if (options.executeSupported && canLookupPendingBind(task,command)) return { allowed: true };
  if (!options.executeSupported || !task.canExecute) {
    return { allowed: false, reason: "节点未开启受管执行能力，请前往原工作台核对会话" };
  }
  if (!command || !command.commandId || !command.requestId) {
    return { allowed: false, reason: "缺少原命令坐标，无法发起查证，请前往工作台核对" };
  }
  if (task.latestCommand && (command.commandId !== task.latestCommand.commandId || command.requestId !== task.latestCommand.requestId)) {
    return { allowed: false, reason: "该历史命令已被后续命令替代，请核对最新命令" };
  }
  if (command.kind === "bind" && command.phase === "bound" && !command.needsVerification) {
    return { allowed: false, reason: "会话绑定已确认，无需重复查证" };
  }
  if (command.phase === "completed" || command.phase === "failed" || command.phase === "cancelled") {
    return { allowed: false, reason: "该命令已由宿主确认终态" };
  }
  if (!task.canReconcileStatus) {
    return { allowed: false, reason: "当前任务状态不支持主动查证，请前往工作台核对" };
  }
  return { allowed: true };
}
