/** DSH-style renderer choice. Filename suffix selects a viewer; bytes still have to pass its parser. */
export type PreviewMode = "markdown" | "html" | "code" | "text" | "image" | "pdf" | "spreadsheet" | "office" | "download";

const IMAGES = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "svg"]);
const CODE = new Set(["js", "mjs", "cjs", "jsx", "ts", "tsx", "json", "jsonc", "py", "java", "kt", "kts", "go", "rs", "c", "h", "cpp", "hpp", "cs", "rb", "php", "swift", "sh", "bash", "ps1", "sql", "css", "scss", "less", "xml", "yaml", "yml", "toml", "ini", "conf", "dockerfile"]);
const BINARY = new Set(["zip", "gz", "tar", "7z", "rar", "tgz", "bz2", "xz", "zst", "exe", "dll", "apk", "aab", "jar", "mp3", "wav", "m4a", "ogg", "opus", "aac", "flac", "wma", "mp4", "mov", "avi", "mkv", "webm", "m4v", "flv", "wmv", "db", "sqlite", "woff", "woff2", "ttf", "otf", "psd", "heic", "avif", "tiff", "tif", "odt", "ods", "odp", "pages", "numbers", "key"]);

export function suffixOf(name: string): string {
  const base = name.replace(/\\/g, "/").split("/").pop()!.toLowerCase();
  return base.includes(".") ? base.slice(base.lastIndexOf(".") + 1) : base;
}

export function previewMode(name: string, kind?: string): PreviewMode {
  const ext = suffixOf(name);
  if (ext === "md" || ext === "markdown") return "markdown";
  if (ext === "html" || ext === "htm") return "html";
  if (IMAGES.has(ext)) return "image";
  if (ext === "pdf") return "pdf";
  if (["xlsx", "xls", "csv", "tsv"].includes(ext)) return "spreadsheet";
  if (["doc", "docx", "ppt", "pptx"].includes(ext)) return "office";
  if (BINARY.has(ext) || kind === "binary") return "download";
  return CODE.has(ext) ? "code" : "text";
}

export function canShowSource(name: string, kind?: string): boolean {
  return kind === "text" && !["office", "pdf", "download"].includes(previewMode(name, kind)) && (!IMAGES.has(suffixOf(name)) || suffixOf(name) === "svg");
}

/** Complete rich documents have a bounded allocation; oversized originals remain downloadable. */
export function renderByteLimit(mode: PreviewMode): number {
  return (mode === "spreadsheet" ? 16 : mode === "image" || mode === "pdf" ? 32 : 8) * 1024 * 1024;
}

export function resourceMime(name: string): string {
  const ext = suffixOf(name);
  return ({ js: "text/javascript", css: "text/css", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp", ico: "image/x-icon", svg: "image/svg+xml" } as Record<string, string>)[ext] ?? "application/octet-stream";
}

export function shouldStartPreviewNavigation(request: { url: string; isTopFrame?: boolean }): boolean {
  if (request.url === "https://preview.invalid/" || request.url === "about:blank") return true;
  return request.isTopFrame === false && (request.url === "about:srcdoc" || request.url.startsWith("blob:https://preview.invalid/") || request.url.startsWith("blob:null/"));
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/** Hermes does not need Buffer or btoa to deliver bytes to the isolated viewer. */
export function encodeBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let start = 0; start < bytes.length; start += 12_288) {
    let part = "";
    const end = Math.min(bytes.length, start + 12_288);
    for (let i = start; i < end; i += 3) {
      const a = bytes[i]!;
      const b = bytes[i + 1];
      const c = bytes[i + 2];
      part += ALPHABET[a >> 2]! + ALPHABET[((a & 3) << 4) | ((b ?? 0) >> 4)]! + (b === undefined ? "=" : ALPHABET[((b & 15) << 2) | ((c ?? 0) >> 6)]!) + (c === undefined ? "=" : ALPHABET[c & 63]!);
    }
    parts.push(part);
  }
  return parts.join("");
}
