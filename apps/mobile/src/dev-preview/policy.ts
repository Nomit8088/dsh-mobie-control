import {
  DEV_PREVIEW_LIMITS,
  isValidDevPreviewPort,
  normalizeDevPreviewPath,
} from "@dsh-mobile/protocol";

const PREVIEW_AUTH_PATH = "/__cetus_preview_auth";

/**
 * Derives the pinned Bridge HTTPS origin (`https://<tailnet-host>:<port>`) from a
 * verified `wss://<tailnet-host>:<port>/mobile/v3` business socket URL.
 */
export function bridgeOriginFromSocketUrl(socketUrl: string): string {
  const parsed = new URL(socketUrl);
  if (parsed.protocol !== "wss:") {
    throw new Error("bridge socket URL must use wss://");
  }
  return `https://${parsed.host}`;
}

/**
 * Strict WebView top-level navigation allowlist: only permits navigations within
 * the exact per-session local loopback origin (`http://127.0.0.1:<port>`).
 * Rejects external hosts, other localhost ports, `file://`, `content://`,
 * `intent://`, `javascript:`, `data:`, and malformed URLs.
 */
export function isAllowedDevPreviewNavigation(rawUrl: string, localOrigin: string): boolean {
  if (typeof rawUrl !== "string" || typeof localOrigin !== "string") return false;
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) return false;
  try {
    const expected = new URL(localOrigin);
    if (expected.protocol !== "http:" || expected.hostname !== "127.0.0.1" || !expected.port) {
      return false;
    }
    const candidate = new URL(trimmed);
    if (candidate.protocol !== "http:") return false;
    if (candidate.origin !== expected.origin) return false;
    if (candidate.username !== "" || candidate.password !== "") return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Formats the current preview URL as a clean host-relative path (`/login?tab=1`)
 * without exposing the ephemeral local proxy port or bootstrap auth route.
 */
export function extractPreviewDisplayPath(rawUrl: string, localOrigin: string): string {
  if (!isAllowedDevPreviewNavigation(rawUrl, localOrigin)) return "/";
  try {
    const parsed = new URL(rawUrl);
    if (parsed.pathname === PREVIEW_AUTH_PATH) {
      const next = parsed.searchParams.get("next");
      if (next && next.startsWith("/") && !next.startsWith("//")) return next;
      return "/";
    }
    return `${parsed.pathname || "/"}${parsed.search}`;
  } catch {
    return "/";
  }
}

/**
 * Validates manual port + path input from the user before calling `dev-preview/open`.
 */
export function parseManualDevPreviewInput(
  portInput: string,
  pathInput: string,
): { ok: true; port: number; path: string } | { ok: false; error: string } {
  const portTrimmed = portInput.trim();
  if (!/^\d{4,5}$/.test(portTrimmed)) {
    return { ok: false, error: `请输入 ${DEV_PREVIEW_LIMITS.minPort}–${DEV_PREVIEW_LIMITS.maxPort} 之间的有效端口号` };
  }
  const port = Number.parseInt(portTrimmed, 10);
  if (!isValidDevPreviewPort(port)) {
    return { ok: false, error: `端口需在 ${DEV_PREVIEW_LIMITS.minPort}–${DEV_PREVIEW_LIMITS.maxPort} 范围内` };
  }
  const rawPath = pathInput.trim();
  const candidatePath = rawPath.length === 0 ? "/" : rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
  try {
    const normalized = normalizeDevPreviewPath(candidatePath);
    return { ok: true, port, path: normalized };
  } catch {
    return { ok: false, error: "路径格式无效，请输入以 / 开头的相对路径（如 / 或 /login）" };
  }
}

/**
 * Builds the non-intrusive draft text inserted when attaching a dev-preview screenshot.
 * Never auto-sends; preserves user's existing draft text and enforces `draftLimit`.
 */
export function buildScreenshotDraftPrompt(
  existingText: string,
  context: { port: number; path: string },
  draftLimit: number,
): { text: string; truncated: boolean } {
  const safePath = context.path.startsWith("/") ? context.path : "/";
  const label = `:${context.port}${safePath}`;
  if (existingText.trim().length === 0) {
    const base = `这是当前预览页面截图（${label}）：`;
    if (base.length <= draftLimit) return { text: base, truncated: false };
    return { text: base.slice(0, draftLimit), truncated: true };
  }
  const suffix = `\n\n[预览页面截图 ${label}]`;
  if (existingText.length + suffix.length <= draftLimit) {
    return { text: existingText + suffix, truncated: false };
  }
  return { text: existingText, truncated: true };
}

export interface NativeDevPreviewSupport {
  proxySupported: boolean;
  screenshotSupported: boolean;
}

/** Pure capability check for older APKs missing native dev-preview or screenshot methods. */
export function detectNativeDevPreviewSupport(native: Record<string, unknown> | null | undefined): NativeDevPreviewSupport {
  return {
    proxySupported: typeof native?.devPreviewStart === "function" && typeof native?.devPreviewStop === "function",
    screenshotSupported: typeof native?.captureDevPreviewScreenshot === "function",
  };
}
