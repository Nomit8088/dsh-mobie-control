export type ActionStatus = "waiting" | "running" | "opened" | "succeeded" | "failed" | "cancelled" | "unknown";

type ToolOutcome =
  | { status: "opened" | "succeeded"; text: string; payload: unknown }
  | { status: "waiting" | "running" | "failed" | "cancelled" | "unknown"; text: string };

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function isControlOperationInFlight(value: unknown): boolean {
  const phase = record(value)?.phase;
  return phase === "accepted" || phase === "ready" || phase === "dispatched";
}

/** Interpret the safe result released by the task owner, including legacy skill replies. */
export function projectToolOutcome(name: string, value: unknown): ToolOutcome {
  const reply = record(value) ?? {};
  const { effect, error, phase, state, verification } = reply;
  const errorInfo = record(error);
  const code = typeof error === "string" ? error : typeof errorInfo?.code === "string" ? errorInfo.code : undefined;
  const message = typeof errorInfo?.message === "string" ? errorInfo.message : code;

  if (effect === "unknown" || code === "device/result-unknown") {
    return { status: "unknown", text: "操作结果未确认，请先核验目标状态，不要直接重试" };
  }
  if (phase === "waiting" || state === "pending" || state === "superseded" || state === "paused_user"
    || (typeof state === "string" && state.startsWith("waiting_") && phase === undefined)) {
    return { status: "waiting", text: "等待手机授权或用户操作；当前任务仍有效" };
  }
  if (isControlOperationInFlight(value)) {
    return { status: "running", text: "操作尚未结算，请等待结果" };
  }
  if (code === "device/user-rejected" || code === "device/cancelled" || state === "cancelled" || state === "denied") {
    return { status: "cancelled", text: code === "device/user-rejected" || state === "denied" ? "已拒绝本次操作" : "操作已取消" };
  }
  if (verification === "failed") return { status: "failed", text: "操作未通过结果核验，请检查目标状态" };
  if (reply.ok === false || effect === "not_started" || error !== undefined || state === "expired") {
    return { status: "failed", text: message ?? (state === "expired" ? "授权请求已过期" : "操作未完成，请检查权限或目标应用") };
  }
  if (phase !== undefined && (phase !== "settled" || effect !== "executed")) {
    return { status: "unknown", text: "无法确认操作结果" };
  }

  const payload = reply.result ?? value;
  const data = record(payload) ?? {};
  if (data.opened === true) {
    const text = name === "calendar.insert" ? "已打开日历编辑页，请在日历中确认保存"
      : name === "sms.draft" ? "已打开短信草稿，请在短信应用中确认发送" : "已打开目标页面";
    return { status: "opened", text, payload };
  }
  if (data.opened === false) return { status: "failed", text: "无法打开目标应用，请检查是否已安装" };

  const items = [payload, data.items, data.entries, data.events, data.roots].find(Array.isArray);
  if (items) {
    const lines = items.slice(0, 10).map((item: unknown) => {
      const row = record(item);
      return row ? String(row.displayName ?? row.name ?? row.title ?? row.path ?? "项目") : String(item);
    });
    return { status: "succeeded", text: `找到 ${items.length} 项` + (lines.length ? "\n" + lines.join("\n") : ""), payload };
  }
  if (typeof data.written === "number") return { status: "succeeded", text: `已写入 ${data.written} 字节`, payload };
  if (typeof data.data === "string") {
    return { status: "succeeded", text: "已读取文件片段" + (data.eof ? "，已到文件末尾" : "，可继续读取"), payload };
  }
  if (phase === "settled" && reply.contentAvailable === false) {
    return { status: "succeeded", text: "操作已执行，暂无可显示的结果", payload };
  }
  return { status: "succeeded", text: "操作完成", payload };
}
