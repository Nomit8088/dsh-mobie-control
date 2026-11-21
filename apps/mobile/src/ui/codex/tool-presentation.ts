import type { ChatToolItem } from "../../contracts/chat.ts";
import { clampText } from "../../store/logic.ts";

const ARGUMENT_KEYS = ["command", "file_path", "filePath", "path", "pattern", "query", "action", "url"];

export function summarizeToolArgs(argsText?: string): string {
  const value = argsText?.trim() ?? "";
  if (value === "") return "";
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed === "object" && parsed !== null) {
      const args = parsed as Record<string, unknown>;
      for (const key of ARGUMENT_KEYS) {
        const argument = args[key];
        if (typeof argument === "string" && argument.trim()) {
          return `${key}: ${clampText(argument.replace(/\s+/g, " ").trim(), 50)}`;
        }
      }
    }
  } catch {
    // Tool arguments may also arrive as plain text.
  }
  return clampText(value.split(/\r?\n/, 1)[0] ?? "", 50);
}

export function toolGroupSummary(items: readonly ChatToolItem[]) {
  const running = items.filter((item) => item.status === "running").length;
  const errors = items.filter((item) => item.status === "error").length;
  const done = items.length - running - errors;
  const names = [...new Set(items.map((item) => item.toolName || "工具"))].join(" · ");
  const statuses = [
    ...(running > 0 ? [`${running} 项执行中`] : []),
    ...(errors > 0 ? [`${errors} 项失败`] : []),
    ...(done > 0 ? [`${done} 项完成`] : []),
  ];
  return { running, errors, done, names, status: statuses.join(" · ") };
}
