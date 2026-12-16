/**
 * Pure-TS presentation for P5 node-held follow-ups (`bot/task/queue/*`). Zero React Native imports so
 * `node --test` verifies every label, reason text and button rule directly.
 *
 * - `submitted` items take their progress from the task command view for `commandId`; nothing is inferred.
 * - Terminal items (已撤回 / 已过期 / submitted) never get a button.
 * - Text is the user's own message as held by this phone; node responses carry no message text.
 */
import type { BotTaskCommandView, BotTaskQueueItemView, BotTaskQueueReason } from "@dsh-mobile/protocol";
import {
  TASK_QUEUE_REASON_TEXT,
  TASK_QUEUE_SUBMIT_UNSUPPORTED_TEXT,
  taskQueueItemEditable,
  taskQueueItemSubmittable,
  taskQueueItemWithdrawable,
} from "../../store/bot-task-queue.ts";
import { describeTaskRefusal } from "../../store/bot-tasks.ts";
import { describeCommandPhase, type BotTaskTone } from "./bot-task-view.ts";

export interface TaskQueueItemPresentation {
  readonly label: string;
  readonly tone: BotTaskTone;
  readonly reason: string | null;
  readonly terminal: boolean;
  readonly accessibilityLabel: string;
}

export const TASK_QUEUE_LOCAL_DRAFT_LABEL = "手机草稿";
export const TASK_QUEUE_LOCAL_DRAFT_DETAIL = "只保存在这部手机，尚未发送到节点。";
export const TASK_QUEUE_SECTION_HINT = "暂存的跟进保存在 Bot 节点，不会自动发送；可提交时由你确认后才交给目标电脑。";
export const TASK_QUEUE_TEXT_UNAVAILABLE = "（内容只在发送它的手机上显示）";

export function describeTaskQueueReason(reason: BotTaskQueueReason | undefined, item?: BotTaskQueueItemView): string | null {
  if (!reason) return null;
  if (reason === "verify-original" && item?.original) {
    const refusal = describeTaskRefusal(item.original);
    if (refusal) return `前一条命令${refusal}请撤回这条跟进。`;
    return `前一条命令的结果待核实（原命令：${describeCommandPhase(item.original.phase).label}），核实前不会提交。`;
  }
  return TASK_QUEUE_REASON_TEXT[reason] ?? null;
}

function commandFor(
  commandId: string | undefined,
  commands: readonly BotTaskCommandView[],
  latest: BotTaskCommandView | undefined,
): BotTaskCommandView | null {
  if (!commandId) return null;
  return commands.find(command => command.commandId === commandId)
    ?? (latest?.commandId === commandId ? latest : null);
}

function present(label: string, tone: BotTaskTone, reason: string | null, terminal: boolean): TaskQueueItemPresentation {
  return { label, tone, reason, terminal, accessibilityLabel: `暂存项状态：${label}${reason ? `，${reason}` : ""}` };
}

export function describeTaskQueueItem(
  item: BotTaskQueueItemView,
  commands: readonly BotTaskCommandView[],
  latest?: BotTaskCommandView,
): TaskQueueItemPresentation {
  switch (item.state) {
    case "staged":
    case "claimed": {
      const reason = describeTaskQueueReason(item.reason, item);
      if (item.reason === "stop-undelivered") return present("未送达停止", "warn", reason, false);
      if (item.state === "claimed") {
        return present("已领取", "neutral", item.reason === "confirm"
          ? "节点已领取这一项；提交中断时可再次提交，不会重复执行。"
          : reason, false);
      }
      const tone: BotTaskTone = item.reason === "revoked" || item.reason === "context-changed" ? "danger"
        : item.reason === "confirm" ? "online" : "warn";
      return present("节点暂存", tone, reason, false);
    }
    case "withdrawn":
      return present("已撤回", "muted", null, true);
    case "expired":
      return present("已过期", "muted", "暂存期限已过，这一项不会再提交。", true);
    case "submitted": {
      const command = commandFor(item.commandId, commands, latest);
      if (!command) return present("结果待核实", "warn", "已交给任务，暂未同步到对应命令；刷新任务后核对。", true);
      const refusal = describeTaskRefusal(command);
      if (refusal) return present("未执行", "warn", refusal, true);
      switch (command.phase) {
        case "completed": return present("已完成", "online", null, true);
        case "failed": return present("已失败", "danger", null, true);
        case "cancelled": return present("已取消", "muted", null, true);
        default: break;
      }
      if (command.needsVerification || command.phase === "unknown") {
        return present("结果待核实", "warn", "宿主回执缺失或未证实，未自动重发；可在命令记录里核实。", true);
      }
      if (command.phase === "running") return present("运行中", "online", null, true);
      return present("宿主已受理", "neutral", "宿主已受理，尚未开始运行。", true);
    }
  }
}

export interface TaskQueueItemActions {
  readonly edit: boolean;
  readonly withdraw: boolean;
  readonly submit: boolean;
  readonly review: boolean;
  /** Why 提交 is not offered for a `confirm` item. */
  readonly note: string | null;
}

const NO_ACTIONS: TaskQueueItemActions = { edit: false, withdraw: false, submit: false, review: false, note: null };

export function taskQueueItemActions(
  item: BotTaskQueueItemView,
  options: {
    readonly connected: boolean;
    readonly supported: boolean;
    readonly submitSupported: boolean;
    readonly stale: boolean;
    readonly reviewed: boolean;
  },
): TaskQueueItemActions {
  if (item.state !== "staged" && item.state !== "claimed") return NO_ACTIONS;
  if (!options.connected || !options.supported) return NO_ACTIONS;
  if (options.stale && !options.reviewed) {
    return { ...NO_ACTIONS, review: true, note: "已重新连接，请先复核这一项。" };
  }
  const submittable = taskQueueItemSubmittable(item);
  return {
    edit: taskQueueItemEditable(item),
    withdraw: taskQueueItemWithdrawable(item),
    submit: submittable && options.submitSupported,
    review: true,
    note: submittable && !options.submitSupported ? TASK_QUEUE_SUBMIT_UNSUPPORTED_TEXT : null,
  };
}

/** One-line preview of the user's own text. */
export function taskQueuePreviewText(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}
