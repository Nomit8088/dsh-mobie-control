export type ViewerMode = "html" | "markdown" | "code" | "image" | "pdf" | "spreadsheet";

export interface ViewerResource {
  base64: string;
  mime: string;
}

/** The nonce authenticates root-viewer messages; it is never given to an HTML iframe. */
export interface ViewerInput {
  mode: ViewerMode;
  name: string;
  nonce: string;
  content?: string;
  base64?: string;
  resources?: Record<string, ViewerResource>;
  interactive?: boolean;
  textOnly?: boolean;
  dark?: boolean;
}

export const VIEWER_LIMITS = {
  resourceBytes: 4 * 1024 * 1024,
  totalBytes: 32 * 1024 * 1024,
  resources: 64,
  pathChars: 2048,
  spreadsheetBytes: 16 * 1024 * 1024,
  spreadsheetCells: 250_000,
  pdfPagePixels: 16_777_216,
} as const;

/** Decode URL paths once, then admit only direct relative document dependencies. */
export function normalizeResourcePath(value: string): string | null {
  if (value.length === 0 || value.length > VIEWER_LIMITS.pathChars || /%2f|%5c/i.test(value)) return null;
  let path: string;
  try { path = decodeURIComponent(value.split(/[?#]/, 1)[0] ?? ""); } catch { return null; }
  if (!path || /^[\s/\\]|^[a-z][a-z\d+.-]*:/i.test(path) || /[%?#\\\u0000-\u001f\u007f]/.test(path)) return null;
  const segments = path.split("/");
  if (segments.some((segment) => segment === ".." || segment.includes(":"))) return null;
  path = segments.filter((segment) => segment !== "." && segment !== "").join("/");
  return path && path.length <= VIEWER_LIMITS.pathChars ? path : null;
}

export function viewerNeedsResourceDiscovery(input: ViewerInput): boolean {
  return input.resources === undefined && (input.mode === "markdown" || input.mode === "html" && !input.textOnly && input.interactive === true);
}

export type ViewerMessage =
  | { type: "resource-list"; nonce: string; paths: string[] }
  | { type: "error"; nonce: string; message: string };

/** Validate the root nonce AND every path before the App may issue an RPC. */
export function parseViewerMessage(raw: string, expectedNonce: string): ViewerMessage | null {
  if (!expectedNonce || raw.length > 256 * 1024) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    const message = value as Record<string, unknown>;
    if (message.nonce !== expectedNonce) return null;
    if (message.type === "error" && typeof message.message === "string" && message.message.length <= 2000) {
      return { type: "error", nonce: expectedNonce, message: message.message };
    }
    if (message.type !== "resource-list" || !Array.isArray(message.paths) || message.paths.length > VIEWER_LIMITS.resources) return null;
    const paths: string[] = [];
    for (const path of message.paths) {
      if (typeof path !== "string" || normalizeResourcePath(path) !== path) return null;
      if (!paths.includes(path)) paths.push(path);
    }
    return { type: "resource-list", nonce: expectedNonce, paths };
  } catch { return null; }
}

export function decodedBase64Bytes(value: string): number {
  // Avoid a repeated-group regexp: V8 can exhaust its stack on multi-megabyte input.
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  if (value.length % 4 !== 0) throw new Error("文件编码无效");
  const end = value.length - padding;
  for (let index = 0; index < end; index += 1) {
    const char = value.charCodeAt(index);
    if (!(char >= 65 && char <= 90 || char >= 97 && char <= 122 || char >= 48 && char <= 57 || char === 43 || char === 47)) throw new Error("文件编码无效");
  }
  return value.length / 4 * 3 - padding;
}

/** Validate size budgets before JSON serialization or browser allocation. */
export function validateViewerInput(input: ViewerInput): void {
  if (!["html", "markdown", "code", "image", "pdf", "spreadsheet"].includes(input.mode)) throw new Error("不支持的预览模式");
  if (typeof input.name !== "string" || typeof input.nonce !== "string" || input.nonce.length < 16 || input.nonce.length > 128) throw new Error("预览标识无效");
  let total = new TextEncoder().encode(input.content ?? "").byteLength;
  if (input.base64 !== undefined) total += decodedBase64Bytes(input.base64);
  const entries = Object.entries(input.resources ?? {});
  if (entries.length > VIEWER_LIMITS.resources) throw new Error("关联资源超过 64 个");
  for (const [path, resource] of entries) {
    if (normalizeResourcePath(path) !== path) throw new Error("关联资源路径无效");
    const bytes = decodedBase64Bytes(resource.base64);
    if (bytes > VIEWER_LIMITS.resourceBytes) throw new Error("单个关联资源超过 4 MiB");
    if (!/^[a-z\d.+-]+\/[a-z\d.+-]+$/i.test(resource.mime)) throw new Error("关联资源类型无效");
    total += bytes;
  }
  if (total > VIEWER_LIMITS.totalBytes) throw new Error("预览内容超过 32 MiB");
  if (input.mode === "spreadsheet" && (input.base64 === undefined ? total : decodedBase64Bytes(input.base64)) > VIEWER_LIMITS.spreadsheetBytes) throw new Error("表格文件超过 16 MiB");
}

/** JSON in an inline script must not be able to terminate its containing element. */
export function inlineJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}
