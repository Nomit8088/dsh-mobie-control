/**
 * P4-D presentation helpers for task deliverable snapshots (pure TS, no React Native).
 * Labels describe node-held snapshots honestly; nothing here implies node-side queueing.
 */
import type {
  BotTaskExportIneligibleReason,
  BotTaskFileReason,
  BotTaskFileState,
  BotTaskFileView,
} from "@dsh-mobile/protocol";
import type { BotTaskTone } from "./bot-task-view.ts";

export interface BotTaskFileStatePresentation {
  readonly label: string;
  readonly tone: BotTaskTone;
  readonly readable: boolean;
}

/** Explicit badge for every snapshot state. Only `ready` is readable. */
export function describeTaskFileState(state: BotTaskFileState): BotTaskFileStatePresentation {
  switch (state) {
    case "pending": return { label: "等待复制", tone: "warn", readable: false };
    case "copying": return { label: "复制中", tone: "warn", readable: false };
    case "ready": return { label: "可阅读", tone: "online", readable: true };
    case "conflict": return { label: "版本冲突", tone: "danger", readable: false };
    case "failed": return { label: "复制失败", tone: "danger", readable: false };
    case "expired": return { label: "已过期", tone: "muted", readable: false };
    case "revoked": return { label: "已撤销", tone: "danger", readable: false };
  }
}

export function describeTaskFileReason(reason: BotTaskFileReason | undefined): string | null {
  switch (reason) {
    case "source_changed": return "复制期间源文件已变化，未生成该版本";
    case "digest_mismatch": return "内容校验不一致，已丢弃本次复制";
    case "quota_exceeded": return "节点快照额度不足";
    case "too_large": return "超过快照大小上限";
    case "host_offline": return "原电脑离线，复制未完成";
    case "copy_failed": return "复制失败，未产生可用内容";
    case "revoked": return "访问权限已撤销，不可再读取";
    case "expired": return "已超过保留期限";
    default: return null;
  }
}

export function describeTaskExportIneligible(reason: BotTaskExportIneligibleReason | undefined): string {
  switch (reason) {
    case "out_of_workspace": return "不在任务工作区内，不能生成快照";
    case "unknown_workspace": return "工作区归属未知，不能生成快照";
    case "too_large": return "超过快照大小上限（16 MB），可前往原工作台查看";
    case "type_denied": return "该文件类型不允许生成快照";
    case "absent": return "源文件不存在或无法确定版本";
    default: return "当前不能生成快照";
  }
}

export interface TaskFileActionGate {
  readonly preview: boolean;
  readonly save: boolean;
  readonly pin: boolean;
  readonly remove: boolean;
  readonly reason: string | null;
}

/**
 * Which actions a file card offers. Reading works while the source computer is offline (bytes are node-held);
 * while the phone is offline only an already cached phone copy can be opened.
 */
export function taskFileActionGate(
  file: BotTaskFileView,
  input: { readonly connected: boolean; readonly localCopy: boolean; readonly busy: boolean },
): TaskFileActionGate {
  const readable = file.state === "ready" && file.digest !== undefined;
  const canRead = readable && !input.busy && (input.connected || input.localCopy);
  const reason = !readable
    ? null
    : !input.connected && !input.localCopy
      ? "当前离线，本机没有缓存副本"
      : null;
  return {
    preview: canRead,
    save: canRead,
    pin: input.connected && !input.busy && file.state !== "revoked",
    remove: input.connected && !input.busy,
    reason,
  };
}
