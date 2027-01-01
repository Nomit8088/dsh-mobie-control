import type { BotDispatchReceiptMilestone } from "@dsh-mobile/protocol";

// Plain history can outlive the host grant or lose its metadata on older clients.
export const dispatchReceiptText: Readonly<Record<BotDispatchReceiptMilestone, string>> = {
  succeeded: "电脑本轮执行成功，整项任务及文件交付仍待核实。",
  turn_end: "电脑本轮已结束，执行结果和文件交付仍待核实。",
  needs_user: "电脑任务等待你的操作，请在工作台处理审批或提问。",
  failed: "电脑本轮执行失败，请在工作台查看原会话。",
  interrupted: "电脑本轮已中断，请在工作台确认进度。",
  cancelled: "电脑已受理，本轮已取消。",
};

export function isDispatchMilestone(value: string): value is BotDispatchReceiptMilestone {
  return Object.hasOwn(dispatchReceiptText, value);
}

export function projectDispatchReceiptText(role: string, id: string | undefined, text: string): string {
  if (role !== "assistant" || !id) return text;
  const milestone = /^drec:[^:]+:([^:]+)$/u.exec(id)?.[1];
  return milestone && isDispatchMilestone(milestone) ? dispatchReceiptText[milestone] : text;
}
