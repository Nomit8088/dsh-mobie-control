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

const SHEET_EXTENSIONS = new Set(["csv", "tsv", "xls", "xlsx", "ods", "numbers"]);
const DOC_EXTENSIONS = new Set(["doc", "docx", "rtf", "odt", "pages"]);
const PPT_EXTENSIONS = new Set(["ppt", "pptx", "odp", "key"]);
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "ico", "heic", "avif", "tif", "tiff"]);
const AUDIO_EXTENSIONS = new Set(["mp3", "wav", "m4a", "ogg", "opus", "aac", "flac", "wma"]);
const VIDEO_EXTENSIONS = new Set(["mp4", "mov", "avi", "mkv", "webm", "m4v", "flv", "wmv"]);
const LOG_EXTENSIONS = new Set(["log", "txt", "env", "ini", "cfg", "conf"]);
const ARCHIVE_EXTENSIONS = new Set(["zip", "tar", "gz", "tgz", "7z", "rar", "bz2", "xz", "zst", "tar.gz", "tar.bz2", "tar.xz", "tar.zst"]);

function extractExtension(nameOrPath: string, explicitExt?: string): string {
  const ext = explicitExt?.trim().replace(/^\.+/, "").toLowerCase();
  const normalized = nameOrPath.trim().toLowerCase();
  const compound = /\.(tar\.(?:gz|bz2|xz|zst))$/.exec(normalized)?.[1];
  if (compound && (!ext || compound.endsWith(`.${ext}`))) return compound;
  if (ext) return ext;
  const slash = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
  const base = slash >= 0 ? normalized.slice(slash + 1) : normalized;
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1);
}

export function classifyFileIcon(nameOrPath: string, ext?: string): { kind: FileIconKind; badge: string } {
  const normalized = extractExtension(nameOrPath, ext);
  if (normalized === "md" || normalized === "mdx" || normalized === "markdown") {
    return { kind: "markdown", badge: normalized.toUpperCase() };
  }
  if (normalized === "html" || normalized === "htm") {
    return { kind: "html", badge: normalized.toUpperCase() };
  }
  if (CODE_EXTENSIONS.has(normalized)) {
    return { kind: "code", badge: "</>" };
  }
  if (SHEET_EXTENSIONS.has(normalized)) {
    return { kind: "sheet", badge: normalized.toUpperCase() };
  }
  if (DOC_EXTENSIONS.has(normalized)) {
    return { kind: "doc", badge: normalized.toUpperCase() };
  }
  if (PPT_EXTENSIONS.has(normalized)) {
    return { kind: "ppt", badge: normalized.toUpperCase() };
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
    return { kind: "archive", badge: normalized.toUpperCase() };
  }
  return { kind: "file", badge: "" };
}

const FILE_KIND_LABELS: Record<FileIconKind, string> = {
  markdown: "Markdown",
  html: "HTML",
  code: "代码",
  sheet: "表格",
  doc: "文档",
  ppt: "演示文稿",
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

const MIME_EXTENSIONS = new Map([
  ["text/csv", "csv"], ["text/tab-separated-values", "tsv"],
  ["application/vnd.ms-excel", "xls"], ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx"],
  ["application/vnd.oasis.opendocument.spreadsheet", "ods"], ["application/vnd.apple.numbers", "numbers"],
  ["application/msword", "doc"], ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "docx"],
  ["application/rtf", "rtf"], ["application/vnd.oasis.opendocument.text", "odt"], ["application/vnd.apple.pages", "pages"],
  ["application/vnd.ms-powerpoint", "ppt"], ["application/vnd.openxmlformats-officedocument.presentationml.presentation", "pptx"],
  ["application/vnd.oasis.opendocument.presentation", "odp"], ["application/vnd.apple.keynote", "key"],
  ["application/zip", "zip"], ["application/x-zip-compressed", "zip"], ["application/x-7z-compressed", "7z"],
  ["application/gzip", "gz"], ["application/x-gzip", "gz"], ["application/x-tar", "tar"],
  ["application/vnd.rar", "rar"], ["application/x-rar-compressed", "rar"],
  ["application/x-bzip2", "bz2"], ["application/x-xz", "xz"], ["application/zstd", "zst"],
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
  const ext = MIME_EXTENSIONS.get(mime);
  if (ext) return classifyFileIcon("", ext);
  if (CODE_MIME_TYPES.has(mime)) return { kind: "code", badge: "</>" };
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
      return { kind: "log", badge: ext.toUpperCase(), label: "配置" };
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
