export type FileIconKind =
  | "markdown"
  | "html"
  | "code"
  | "sheet"
  | "pdf"
  | "image"
  | "log"
  | "archive"
  | "file";

export type ToolIconKind = "file" | "terminal" | "search" | "web" | "agent" | "tool";

const CODE_EXTENSIONS = new Set([
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "py",
  "sh",
  "bash",
  "zsh",
  "ps1",
  "cmd",
  "bat",
  "json",
  "yaml",
  "yml",
  "toml",
  "css",
  "scss",
  "sql",
  "rs",
  "go",
  "kt",
  "java",
  "c",
  "cpp",
  "h",
  "hpp",
  "xml",
]);

const SHEET_EXTENSIONS = new Set(["csv", "tsv", "xls", "xlsx"]);
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "ico", "heic"]);
const LOG_EXTENSIONS = new Set(["log", "txt", "env", "ini", "cfg", "conf"]);
const ARCHIVE_EXTENSIONS = new Set(["zip", "tar", "gz", "tgz", "7z", "rar"]);

function extractExtension(nameOrPath: string, explicitExt?: string): string {
  if (explicitExt !== undefined && explicitExt.trim() !== "") {
    return explicitExt.trim().replace(/^\.+/, "").toLowerCase();
  }
  const normalized = nameOrPath.trim();
  const slash = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
  const base = slash >= 0 ? normalized.slice(slash + 1) : normalized;
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

export function classifyFileIcon(nameOrPath: string, ext?: string): { kind: FileIconKind; badge: string } {
  const normalized = extractExtension(nameOrPath, ext);
  if (normalized === "md" || normalized === "mdx" || normalized === "markdown") {
    return { kind: "markdown", badge: "MD" };
  }
  if (normalized === "html" || normalized === "htm") {
    return { kind: "html", badge: "HTML" };
  }
  if (CODE_EXTENSIONS.has(normalized)) {
    return { kind: "code", badge: "</>" };
  }
  if (SHEET_EXTENSIONS.has(normalized)) {
    return { kind: "sheet", badge: "XLS" };
  }
  if (normalized === "pdf") {
    return { kind: "pdf", badge: "PDF" };
  }
  if (IMAGE_EXTENSIONS.has(normalized)) {
    return { kind: "image", badge: "IMG" };
  }
  if (LOG_EXTENSIONS.has(normalized)) {
    return { kind: "log", badge: "" };
  }
  if (ARCHIVE_EXTENSIONS.has(normalized)) {
    return { kind: "archive", badge: "ZIP" };
  }
  return { kind: "file", badge: "" };
}

export function classifyToolKind(toolName?: string): ToolIconKind {
  const lower = (toolName ?? "").toLowerCase();
  if (!lower) return "tool";
  if (/(?:bash|shell|exec|command|terminal|run_command|job)/.test(lower)) return "terminal";
  if (/(?:grep|search|find|glob|ripgrep|list_dir|\bls\b)/.test(lower)) return "search";
  if (/(?:web|http|fetch|browser|url)/.test(lower)) return "web";
  if (/(?:agent|subagent|task|delegate|spawn)/.test(lower)) return "agent";
  if (/(?:read|write|edit|patch|file|diff|present|apply|create|delete)/.test(lower)) return "file";
  return "tool";
}
