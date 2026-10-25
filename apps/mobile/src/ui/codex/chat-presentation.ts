import type { ChatItem, ChatToolItem } from "../../contracts/chat.ts";

export type CompactionStats = NonNullable<Extract<ChatItem, { kind: "notice" }>["compaction"]>;

/** Only host-supplied statistics are displayed; missing values stay unspecified. */
export function compactionLabel(stats: CompactionStats): string {
  const records = stats.recordCount === undefined ? "上下文已压缩" : `已压缩 ${String(stats.recordCount)} 条历史记录`;
  const tokens = stats.tokenCount === undefined ? "" : `（约 ${String(stats.tokenCount)} tokens）`;
  return `compact · ${records}${tokens}`;
}

/** Keep errors and in-flight work visible even while a tool run is collapsed. */
export function toolGroupSummary(items: readonly ChatToolItem[]) {
  const running = items.filter((item) => item.status === "running").length;
  const errors = items.filter((item) => item.status === "error").length;
  const done = items.length - running - errors;
  const names = [...new Set(items.map((item) => item.toolName || "工具"))].join(" · ");
  const statuses = [
    ...(running > 0 ? [`${String(running)} 项执行中`] : []),
    ...(errors > 0 ? [`${String(errors)} 项失败`] : []),
    ...(done > 0 ? [`${String(done)} 项完成`] : []),
  ];
  return { running, errors, done, names, status: statuses.join(" · ") };
}
