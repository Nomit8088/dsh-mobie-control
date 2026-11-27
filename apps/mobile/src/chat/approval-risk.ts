export type ApprovalRiskLevel = "low" | "high";

export const MAX_REJECTION_REASON_CHARS = 1000;

export const REJECTION_REASON_PRESETS = [
  "请先不要修改文件",
  "请换一种更安全的方案",
  "请先说明原因再执行",
] as const;

const READ_ONLY_TOOLS = new Set([
  "read",
  "read_file",
  "readfile",
  "view_file",
  "list_dir",
  "list_directory",
  "ls",
  "glob",
  "find",
  "find_files",
  "grep",
  "grep_search",
  "ripgrep",
  "search",
  "search_files",
  "web_search",
  "fetch",
  "web_fetch",
  "stat",
  "file_info",
  "inspect",
  "get_diagnostics",
]);

const SHELL_TOOLS = new Set([
  "bash",
  "shell",
  "exec",
  "run_command",
  "terminal",
  "powershell",
  "cmd",
  "command",
]);

const SHELL_UNSAFE_META_RE = /&&|\|\||[;|><`\r\n]|\$\(/;

const SAFE_GIT_SUBCOMMANDS = new Set([
  "status",
  "diff",
  "log",
  "show",
  "rev-parse",
  "ls-files",
]);

const SAFE_GIT_BRANCH_FLAGS = new Set([
  "-a",
  "--all",
  "-r",
  "--remotes",
  "-v",
  "-vv",
  "--verbose",
  "--list",
  "--show-current",
]);

const SAFE_READ_COMMANDS = new Set([
  "ls",
  "pwd",
  "cat",
  "head",
  "tail",
  "wc",
  "which",
  "rg",
  "grep",
]);

const FIND_UNSAFE_FLAGS = new Set([
  "-delete",
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-fprint",
  "-fprintf",
  "-fls",
]);

const SAFE_PNPM_SCRIPTS = new Set([
  "test",
  "typecheck",
  "lint",
  "docs:check",
]);

function isSafeCommand(commandText: string): boolean {
  const trimmed = commandText.trim();
  if (!trimmed || SHELL_UNSAFE_META_RE.test(trimmed)) return false;
  const parts = trimmed.split(/\s+/);
  const bin = parts[0]?.toLowerCase() ?? "";
  if (parts.some((arg) => arg === "-e" || arg === "--eval")) return false;

  if (bin === "git") {
    const sub = parts[1]?.toLowerCase();
    if (!sub) return false;
    if (SAFE_GIT_SUBCOMMANDS.has(sub)) {
      return !parts.slice(2).some((arg) => arg.startsWith("--output"));
    }
    if (sub === "branch") {
      return parts.slice(2).every((arg) => SAFE_GIT_BRANCH_FLAGS.has(arg));
    }
    return false;
  }

  if (SAFE_READ_COMMANDS.has(bin)) return true;

  if (bin === "find") {
    return !parts.slice(1).some((arg) => FIND_UNSAFE_FLAGS.has(arg.toLowerCase()));
  }

  if (bin === "pnpm") {
    const script = parts[1] ?? "";
    return SAFE_PNPM_SCRIPTS.has(script) || /^(?:test|typecheck):[a-z0-9-]+$/i.test(script);
  }

  if (bin === "npm") return parts[1] === "test";
  if (bin === "pytest") return true;
  if (bin === "cargo") return parts[1] === "test" || parts[1] === "check";
  if (bin === "go") return parts[1] === "test";
  if (bin === "tsc") return parts.includes("--noEmit");

  return false;
}

/**
 * Classify an approval card into `"low"` (read-only / safe check) or `"high"`
 * (mutations, diffs, shell chaining, or unknown tools) using a fail-closed policy.
 */
export function classifyApprovalRisk(input: {
  toolName: string;
  commandText?: string | undefined;
  diffText?: string | undefined;
  reason?: string | undefined;
  displayReason?: string | undefined;
}): ApprovalRiskLevel {
  if (input.diffText?.trim()) return "high";
  const tool = input.toolName.trim().toLowerCase();
  if (!tool) return "high";
  if (READ_ONLY_TOOLS.has(tool)) {
    if (input.commandText?.trim() && SHELL_UNSAFE_META_RE.test(input.commandText)) return "high";
    return "low";
  }
  if (SHELL_TOOLS.has(tool)) {
    return input.commandText && isSafeCommand(input.commandText) ? "low" : "high";
  }
  return "high";
}

/** Format a follow-up prompt sent after rejecting an approval request with user feedback. */
export function formatRejectionFollowUp(toolName: string, reason: string): string {
  const cleanTool = toolName.replace(/[\u0000-\u001f\u007f]/g, " ").trim() || "当前工具";
  const cleanReason = reason
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ")
    .replace(/\n+/g, " ")
    .trim()
    .slice(0, MAX_REJECTION_REASON_CHARS);
  return `已拒绝工具「${cleanTool}」的审批请求。原因：${cleanReason}`;
}
