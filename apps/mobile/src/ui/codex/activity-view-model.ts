/** Presentation only: resident subagent activity must never imply successful completion. */
import type { SessionJob, SessionSubagent } from "@dsh-mobile/protocol";
import type { ActivityEntry } from "./SessionActivity.tsx";

export function subagentEntry(agent: SessionSubagent): ActivityEntry {
  const unavailable = !agent.historyAvailable
    ? agent.mode === "external" ? "此子代理由外部服务运行，电脑端未提供对话记录。"
      : agent.diagnostic === "corrupt" ? "此子代理记录异常，暂时无法读取对话。"
        : "电脑端暂未提供此子代理的对话记录。" : undefined;
  return {
    id: agent.id,
    title: agent.label?.trim() || "子代理",
    status: agent.activity === "running" ? "运行中" : agent.activity === "inactive" ? "当前空闲" : "状态未知",
    running: agent.activity === "running",
    meta: `${agent.depth > 1 ? `${agent.depth} 级委派 · ` : ""}${agent.mode === "continuable" ? "可继续对话" : agent.mode === "one-shot" ? "单次任务" : agent.mode === "external" ? "外部代理" : "子代理"}${agent.hasChildren ? " · 有下级代理" : ""}`,
    unavailable,
  };
}

export function jobEntry(job: SessionJob): ActivityEntry {
  const labels: Record<SessionJob["status"], string> = {
    running: "运行中", stopping: "停止中", completed: "已完成", killed: "已停止", failed: "失败",
  };
  const start = new Date(job.startedAt);
  return {
    id: job.id,
    title: job.label?.trim() || "后台任务",
    status: labels[job.status] ?? "状态未知",
    running: job.status === "running" || job.status === "stopping",
    failed: job.status === "failed",
    description: job.progress || job.detail,
    meta: `${job.kind} · ${Number.isFinite(start.getTime()) ? start.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "时间未知"}`,
  };
}

export function jobOutputNote(value: { lossy: boolean; truncated: boolean } | null, supported: boolean): string | undefined {
  if (!supported) return "这台电脑暂不支持读取任务输出。";
  const notes = [];
  if (value?.lossy) notes.push("部分早期输出已超出保留范围");
  if (value?.truncated) notes.push("还有后续输出，正在继续读取");
  return notes.length > 0 ? notes.join("；") + "。" : undefined;
}
