export type FileIconKind =
  | "markdown"
  | "html"
  | "code"
  | "sheet"
  | "doc"
  | "ppt"
  | "pdf"
  | "image"
  | "audio"
  | "video"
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
  "jsonc",
  "yaml",
  "yml",
  "toml",
  "css",
  "scss",
  "less",
  "sql",
  "rs",
  "go",
  "kt",
  "kts",
  "java",
  "c",
  "cpp",
  "h",
  "hpp",
  "cs",
  "rb",
  "php",
  "swift",
  "xml",
]);

const SHEET_EXTENSIONS = new Set(["csv", "tsv", "xls", "xlsx", "ods"]);
const DOC_EXTENSIONS = new Set(["doc", "docx", "rtf", "odt", "pages"]);
const PPT_EXTENSIONS = new Set(["ppt", "pptx", "odp", "key"]);
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "ico", "heic", "avif", "tif", "tiff"]);
const AUDIO_EXTENSIONS = new Set(["mp3", "wav", "m4a", "ogg", "opus", "aac", "flac", "wma"]);
const VIDEO_EXTENSIONS = new Set(["mp4", "mov", "avi", "mkv", "webm", "m4v", "flv", "wmv"]);
const LOG_EXTENSIONS = new Set(["log", "txt", "env", "ini", "cfg", "conf"]);
const ARCHIVE_EXTENSIONS = new Set(["zip", "tar", "gz", "tgz", "7z", "rar", "bz2", "xz"]);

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
  if (DOC_EXTENSIONS.has(normalized)) {
    return { kind: "doc", badge: "DOC" };
  }
  if (PPT_EXTENSIONS.has(normalized)) {
    return { kind: "ppt", badge: "PPT" };
  }
  if (normalized === "pdf") {
    return { kind: "pdf", badge: "PDF" };
  }
  if (IMAGE_EXTENSIONS.has(normalized)) {
    return { kind: "image", badge: "IMG" };
  }
  if (AUDIO_EXTENSIONS.has(normalized)) {
    return { kind: "audio", badge: "AUD" };
  }
  if (VIDEO_EXTENSIONS.has(normalized)) {
    return { kind: "video", badge: "VID" };
  }
  if (LOG_EXTENSIONS.has(normalized)) {
    return { kind: "log", badge: "" };
  }
  if (ARCHIVE_EXTENSIONS.has(normalized)) {
    return { kind: "archive", badge: "ZIP" };
  }
  return { kind: "file", badge: "" };
}

const FILE_KIND_LABELS: Record<FileIconKind, string> = {
  markdown: "Markdown",
  html: "HTML",
  code: "代码",
  sheet: "表格",
  doc: "Word",
  ppt: "PPT",
  pdf: "PDF",
  image: "图片",
  audio: "音频",
  video: "视频",
  log: "文本",
  archive: "压缩包",
  file: "文件",
};

const CODE_MIME_TYPES = new Set([
  "application/json",
  "application/xml",
  "text/xml",
  "application/javascript",
  "text/javascript",
  "text/css",
  "text/x-python",
  "application/x-sh",
  "application/x-yaml",
  "text/yaml",
  "application/sql",
]);

const ARCHIVE_MIME_TYPES = new Set([
  "application/zip",
  "application/x-zip-compressed",
  "application/gzip",
  "application/x-gzip",
  "application/x-tar",
  "application/x-7z-compressed",
  "application/vnd.rar",
  "application/x-rar-compressed",
]);

function classifyMimeType(mimeType?: string): { kind: FileIconKind; badge: string } | null {
  if (!mimeType) return null;
  const mime = mimeType.split(";")[0]!.trim().toLowerCase();
  if (!mime) return null;
  if (mime.startsWith("image/")) return { kind: "image", badge: "IMG" };
  if (mime.startsWith("audio/")) return { kind: "audio", badge: "AUD" };
  if (mime.startsWith("video/")) return { kind: "video", badge: "VID" };
  if (mime === "application/pdf") return { kind: "pdf", badge: "PDF" };
  if (mime === "text/markdown" || mime === "text/x-markdown") return { kind: "markdown", badge: "MD" };
  if (mime === "text/html" || mime === "application/xhtml+xml") return { kind: "html", badge: "HTML" };
  if (
    mime === "text/csv" ||
    mime === "text/tab-separated-values" ||
    mime === "application/vnd.ms-excel" ||
    mime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
    mime === "application/vnd.oasis.opendocument.spreadsheet"
  ) {
    return { kind: "sheet", badge: "XLS" };
  }
  if (
    mime === "application/msword" ||
    mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    mime === "application/rtf" ||
    mime === "application/vnd.oasis.opendocument.text"
  ) {
    return { kind: "doc", badge: "DOC" };
  }
  if (
    mime === "application/vnd.ms-powerpoint" ||
    mime === "application/vnd.openxmlformats-officedocument.presentationml.presentation" ||
    mime === "application/vnd.oasis.opendocument.presentation"
  ) {
    return { kind: "ppt", badge: "PPT" };
  }
  if (CODE_MIME_TYPES.has(mime)) return { kind: "code", badge: "</>" };
  if (ARCHIVE_MIME_TYPES.has(mime)) return { kind: "archive", badge: "ZIP" };
  if (mime === "text/plain") return { kind: "log", badge: "TXT" };
  return null;
}

/**
 * Rich attachment classifier with extension -> MIME -> explicit kind fallback.
 * Preserves {@link classifyFileIcon} semantics for deliverables and diff trees.
 */
export function classifyAttachmentIcon(input: {
  name: string;
  ext?: string | undefined;
  mimeType?: string | undefined;
  kind?: "image" | "file" | undefined;
}): { kind: FileIconKind; badge: string; label: string } {
  const byExt = classifyFileIcon(input.name, input.ext);
  const ext = extractExtension(input.name, input.ext);
  if (byExt.kind !== "file") {
    if (byExt.kind === "log") {
      if (ext === "log") return { kind: "log", badge: "LOG", label: "日志" };
      if (ext === "txt") return { kind: "log", badge: "TXT", label: "文本" };
      return { kind: "log", badge: "TXT", label: "配置" };
    }
    return { ...byExt, label: FILE_KIND_LABELS[byExt.kind] };
  }
  const byMime = classifyMimeType(input.mimeType);
  if (byMime) {
    return { ...byMime, label: FILE_KIND_LABELS[byMime.kind] };
  }
  if (input.kind === "image") {
    return { kind: "image", badge: "IMG", label: "图片" };
  }
  return { kind: "file", badge: "", label: "文件" };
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
