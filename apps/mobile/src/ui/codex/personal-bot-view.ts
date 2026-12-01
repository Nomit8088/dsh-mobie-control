import type { BotPersonalItem } from "@dsh-mobile/protocol";
import type { PlatformAccountFailure } from "../../agent/platform-account.ts";

export const personalBotStateLabel: Record<BotPersonalItem["state"], string> = {
  preparing: "正在准备",
  ready: "已就绪",
  failed: "准备失败",
  disabled: "已停用",
  deleting: "正在删除",
  deleted: "已删除",
};

export function personalBotError(failure: PlatformAccountFailure): string {
  switch (failure.code) {
    case "bot/personal-limit": return "个人 Bot 名额已用完，刷新后可查看当前名额。";
    case "bot/personal-unavailable": return "个人 Bot 服务暂时不可用，请稍后重试。";
    case "revision/conflict": return "Bot 设置已更新，请读取最新设置后再提交。";
    case "operation/conflict": return "平台无法继续这次操作，请刷新 Bot 状态。";
    case "device/not-approved": return "手机登记尚未获批或已失效。";
    case "permission/denied": return "当前账号没有此操作的权限。";
  }
  switch (failure.error) {
    case "storage": return "暂时无法保存本机操作记录，请重试。";
    case "invalid-input": return "请检查名称和头像后重试。";
    case "unauthorized": return "登录已失效，请重新登录。";
    case "network": case "timeout": case "invalid-response": return "暂时无法确认平台结果，请检查网络后重试。";
    default: return "操作暂未完成，请刷新状态后重试。";
  }
}
