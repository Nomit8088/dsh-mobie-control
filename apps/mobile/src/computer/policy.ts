/**
 * Pure-TS policies, binary video header parser, and RN <-> WebView message contracts
 * for Admin Mac Computer Control (`bot/v1/computer`). Zero React Native imports so
 * `node --test` verifies every invariant directly.
 */
import { isBotComputerStateMode, parseMacBrowserAction, type BotComputerStateMode } from "@dsh-mobile/protocol";
import { normalizeBrowserInput, parseBrowserStatus, type BrowserInput, type BrowserStatus, type WatchSource } from "./browser.ts";

export const BOT_COMPUTER_AUTH_PATH = "/__cetus_computer_auth" as const;
export const BOT_COMPUTER_LOCAL_STREAM_PATH = "/stream" as const;
export const BOT_COMPUTER_VIDEO_FRAME_TYPE = 0x01 as const;
export const BOT_COMPUTER_VIDEO_HEADER_BYTES = 17 as const;
export const BOT_COMPUTER_MAX_FRAME_BYTES = 1_572_864 as const;

export const BOT_COMPUTER_STREAM_CLOSE_CODES = {
  AUTH_TIMEOUT_OR_INVALID: 4001,
  AUTH_FAILED: 4003,
  REVOKED: 4008,
  REPLACED: 4009,
} as const;

export type BotComputerInputMode = "trackpad" | "direct";

export interface NativeBotComputerSupport {
  readonly streamProxySupported: boolean;
  readonly snapshotSupported: boolean;
}

/** Pure capability probe for older APKs missing native bot-computer stream proxy methods. */
export function detectNativeBotComputerSupport(
  native: Record<string, unknown> | null | undefined,
): NativeBotComputerSupport {
  const streamProxySupported =
    typeof native?.botComputerStreamStart === "function" &&
    typeof native?.botComputerStreamStop === "function" &&
    typeof native?.botComputerStreamStopAll === "function";
  return {
    streamProxySupported,
    snapshotSupported:
      streamProxySupported &&
      typeof native?.botComputerSnapshotStart === "function" &&
      typeof native?.botComputerSnapshotPoll === "function",
  };
}

/**
 * Strict WebView top-level navigation allowlist: permits ONLY the exact per-session
 * loopback origin (`http://127.0.0.1:<port>`) and only `/` or `/__cetus_computer_auth`.
 * Rejects external hosts, other localhost ports, `localhost`, `https://`, `file://`,
 * `content://`, `intent://`, `javascript:`, `data:`, `about:blank`, and userinfo.
 */
export function isAllowedBotComputerNavigation(rawUrl: string, localOrigin: string): boolean {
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
    return candidate.pathname === "/" || candidate.pathname === BOT_COMPUTER_AUTH_PATH;
  } catch {
    return false;
  }
}

export interface DecodedBotComputerVideoHeader {
  readonly seq: number;
  readonly timestampMs: number;
  readonly width: number;
  readonly height: number;
  readonly jpegOffset: number;
  readonly jpegLength: number;
}

/**
 * Parses the 17-byte big-endian binary video frame header emitted by
 * `packages/mac-computer-daemon/src/stream-server.ts`:
 *   [1B type=0x01][4B seq uint32BE][8B tsMs float64BE][2B w uint16BE][2B h uint16BE][JPEG]
 */
export function decodeBotComputerVideoHeader(bytes: Uint8Array): DecodedBotComputerVideoHeader | null {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength <= BOT_COMPUTER_VIDEO_HEADER_BYTES) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const frameType = view.getUint8(0);
  if (frameType !== BOT_COMPUTER_VIDEO_FRAME_TYPE) return null;
  const seq = view.getUint32(1, false);
  const timestampMs = view.getFloat64(5, false);
  const width = view.getUint16(13, false);
  const height = view.getUint16(15, false);
  const jpegLength = bytes.byteLength - BOT_COMPUTER_VIDEO_HEADER_BYTES;
  if (
    !Number.isFinite(timestampMs) ||
    timestampMs < 0 ||
    width <= 0 ||
    height <= 0 ||
    width > 16_384 ||
    height > 16_384 ||
    jpegLength <= 0 ||
    jpegLength > BOT_COMPUTER_MAX_FRAME_BYTES
  ) {
    return null;
  }
  return {
    seq,
    timestampMs,
    width,
    height,
    jpegOffset: BOT_COMPUTER_VIDEO_HEADER_BYTES,
    jpegLength,
  };
}

export function clampDisplayCoord(
  x: number,
  y: number,
  width: number,
  height: number,
): { readonly x: number; readonly y: number } {
  const safeW = Number.isFinite(width) && width > 0 ? width : 1280;
  const safeH = Number.isFinite(height) && height > 0 ? height : 800;
  const cx = Number.isFinite(x) ? Math.max(0, Math.min(safeW, Math.round(x))) : 0;
  const cy = Number.isFinite(y) ? Math.max(0, Math.min(safeH, Math.round(y))) : 0;
  return { x: cx, y: cy };
}

export type ViewerInboundMessage =
  | { readonly t: "viewer/connecting" }
  | { readonly t: "viewer/blank" }
  | { readonly t: "viewer/zoom"; readonly zoom: number }
  | { readonly t: "viewer/painted"; readonly source: WatchSource }
  | { readonly t: "viewer/source"; readonly source: WatchSource }
  | { readonly t: "viewer/browser"; readonly status: BrowserStatus }
  | { readonly t: "viewer/browserError"; readonly error: string }
  | {
      readonly t: "viewer/ready";
      readonly browserReady?: true;
      readonly width: number;
      readonly height: number;
      readonly mode: BotComputerStateMode;
      readonly fps: number;
    }
  | { readonly t: "viewer/state"; readonly mode: BotComputerStateMode; readonly fps?: number }
  | {
      readonly t: "viewer/stats";
      readonly fps: number;
      readonly frameSeq: number;
      readonly width: number;
      readonly height: number;
      readonly zoom: number;
    }
  | { readonly t: "viewer/revoked"; readonly reason?: string; readonly code?: number }
  | { readonly t: "viewer/closed"; readonly code: number; readonly reason: string }
  | { readonly t: "viewer/error"; readonly code?: string; readonly message: string };

function isSafeString(value: unknown, maxLen: number): value is string {
  return typeof value === "string" && value.length <= maxLen;
}

function isFinitePositive(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= max;
}

function isFiniteNonNeg(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max;
}

/** Strictly parses WebView -> RN postMessage payloads; drops malformed or unknown shapes. */
export function parseViewerInboundMessage(raw: string): ViewerInboundMessage | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 1_048_576) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const msg = parsed as Record<string, unknown>;

  if (msg.t !== "viewer/browser" && raw.length > 8_192) return null;
  switch (msg.t) {
    case "viewer/blank":
      return { t: msg.t };
    case "viewer/zoom":
      return isFinitePositive(msg.zoom, 4) && msg.zoom >= 1 ? { t: msg.t, zoom: msg.zoom } : null;
    case "viewer/painted":
    case "viewer/source":
      return msg.source === "browser" || msg.source === "desktop" ? { t: msg.t, source: msg.source } : null;
    case "viewer/browser": {
      const status = parseBrowserStatus(msg.status);
      return status ? { t: msg.t, status } : null;
    }
    case "viewer/browserError":
      return isSafeString(msg.error, 512) && msg.error ? { t: msg.t, error: msg.error } : null;
    case "viewer/connecting":
      return { t: "viewer/connecting" };
    case "viewer/ready":
      if (
        !isFinitePositive(msg.width, 16_384) ||
        !isFinitePositive(msg.height, 16_384) ||
        !isBotComputerStateMode(msg.mode) ||
        !isFinitePositive(msg.fps, 120)
      ) {
        return null;
      }
      return {
        t: "viewer/ready",
        ...(msg.browserReady === true ? { browserReady: true as const } : {}),
        width: Math.round(msg.width),
        height: Math.round(msg.height),
        mode: msg.mode,
        fps: Math.round(msg.fps),
      };
    case "viewer/state":
      if (!isBotComputerStateMode(msg.mode)) return null;
      if (msg.fps !== undefined && !isFinitePositive(msg.fps, 120)) return null;
      return {
        t: "viewer/state",
        mode: msg.mode,
        ...(msg.fps !== undefined ? { fps: Math.round(msg.fps) } : {}),
      };
    case "viewer/stats":
      if (
        !isFiniteNonNeg(msg.fps, 120) ||
        !isFiniteNonNeg(msg.frameSeq, 0xffffffff) ||
        !isFinitePositive(msg.width, 16_384) ||
        !isFinitePositive(msg.height, 16_384) ||
        !isFinitePositive(msg.zoom, 10)
      ) {
        return null;
      }
      return {
        t: "viewer/stats",
        fps: Math.round(msg.fps * 10) / 10,
        frameSeq: Math.trunc(msg.frameSeq),
        width: Math.round(msg.width),
        height: Math.round(msg.height),
        zoom: Math.round(msg.zoom * 100) / 100,
      };
    case "viewer/revoked":
      if (msg.reason !== undefined && !isSafeString(msg.reason, 256)) return null;
      if (msg.code !== undefined && (!Number.isInteger(msg.code) || (msg.code as number) < 1000 || (msg.code as number) > 4999)) {
        return null;
      }
      return {
        t: "viewer/revoked",
        ...(msg.reason !== undefined ? { reason: msg.reason } : {}),
        ...(msg.code !== undefined ? { code: msg.code as number } : {}),
      };
    case "viewer/closed":
      if (typeof msg.code !== "number" || !Number.isInteger(msg.code) || msg.code < 0 || msg.code > 4999) return null;
      if (!isSafeString(msg.reason, 256)) return null;
      return {
        t: "viewer/closed",
        code: msg.code,
        reason: msg.reason,
      };
    case "viewer/error":
      if (msg.code !== undefined && !isSafeString(msg.code, 128)) return null;
      if (!isSafeString(msg.message, 512) || msg.message.length === 0) return null;
      return {
        t: "viewer/error",
        ...(msg.code !== undefined ? { code: msg.code } : {}),
        message: msg.message,
      };
    default:
      return null;
  }
}

export type ViewerOutboundCommand =
  | { readonly t: "source"; readonly source: WatchSource }
  | { readonly t: "browser"; readonly input: BrowserInput }
  | { readonly t: "setControlMode"; readonly mode: BotComputerStateMode }
  | { readonly t: "setInputLocked"; readonly locked: boolean }
  | { readonly t: "setInputMode"; readonly inputMode: BotComputerInputMode }
  | { readonly t: "resetView" }
  | { readonly t: "setFps"; readonly fps: number }
  | {
      readonly t: "sendKey";
      readonly action: "key_press" | "hotkey" | "type";
      readonly key?: string;
      readonly modifiers?: readonly string[];
      readonly text?: string;
      readonly mode?: "auto" | "unicode" | "clipboard";
    };

const VALID_KEY_NAME_RE = /^[A-Za-z0-9_ -]{1,32}$/;
const ALLOWED_MODIFIERS = new Set(["cmd", "ctrl", "alt", "shift"]);

/** Validates and encodes an RN -> WebView command into a safe JS snippet for `injectJavaScript`. */
export function buildViewerCommandScript(cmd: ViewerOutboundCommand): string | null {
  let normalized: ViewerOutboundCommand;
  switch (cmd.t) {
    case "source":
      if (cmd.source !== "desktop" && cmd.source !== "browser") return null;
      normalized = { t: cmd.t, source: cmd.source };
      break;
    case "browser": {
      const input = normalizeBrowserInput(cmd.input);
      if (!input || !parseMacBrowserAction(input, "phone")) return null;
      normalized = { t: cmd.t, input };
      break;
    }
    case "setControlMode":
      if (!isBotComputerStateMode(cmd.mode)) return null;
      normalized = { t: "setControlMode", mode: cmd.mode };
      break;
    case "setInputLocked":
      if (typeof cmd.locked !== "boolean") return null;
      normalized = { t: cmd.t, locked: cmd.locked };
      break;
    case "setInputMode":
      if (cmd.inputMode !== "trackpad" && cmd.inputMode !== "direct") return null;
      normalized = { t: "setInputMode", inputMode: cmd.inputMode };
      break;
    case "resetView":
      normalized = { t: "resetView" };
      break;
    case "setFps":
      if (!Number.isFinite(cmd.fps) || cmd.fps < 1 || cmd.fps > 30) return null;
      normalized = { t: "setFps", fps: Math.round(cmd.fps) };
      break;
    case "sendKey": {
      if (cmd.action === "type") {
        if (typeof cmd.text !== "string" || cmd.text.length === 0 || cmd.text.length > 4_000) return null;
        const mode = cmd.mode === "unicode" || cmd.mode === "clipboard" ? cmd.mode : "auto";
        normalized = { t: "sendKey", action: "type", text: cmd.text, mode };
      } else if (cmd.action === "key_press") {
        if (typeof cmd.key !== "string" || !VALID_KEY_NAME_RE.test(cmd.key)) return null;
        normalized = { t: "sendKey", action: "key_press", key: cmd.key };
      } else if (cmd.action === "hotkey") {
        if (typeof cmd.key !== "string" || !VALID_KEY_NAME_RE.test(cmd.key)) return null;
        const mods = (cmd.modifiers ?? []).filter(m => ALLOWED_MODIFIERS.has(m));
        if (mods.length === 0 || mods.length > 4) return null;
        normalized = { t: "sendKey", action: "hotkey", key: cmd.key, modifiers: mods };
      } else {
        return null;
      }
      break;
    }
    default:
      return null;
  }

  // Escape U+2028/U+2029 so JSON is always valid inside JS scripts.
  const payloadJson = JSON.stringify(normalized).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  return `window.__cetusComputerReceive&&window.__cetusComputerReceive(${payloadJson});true;`;
}

export interface BotComputerQuickKey {
  readonly id: string;
  readonly label: string;
  readonly accessibilityLabel: string;
  readonly command: Extract<ViewerOutboundCommand, { readonly t: "sendKey" }>;
}

/** Standard macOS quick shortcut bar aligned with CetusComputerHelper.app key codes. */
export const BOT_COMPUTER_QUICK_KEYS: readonly BotComputerQuickKey[] = [
  { id: "esc", label: "Esc", accessibilityLabel: "发送 Esc 键", command: { t: "sendKey", action: "key_press", key: "escape" } },
  { id: "tab", label: "Tab", accessibilityLabel: "发送 Tab 键", command: { t: "sendKey", action: "key_press", key: "tab" } },
  { id: "enter", label: "Enter", accessibilityLabel: "发送回车键", command: { t: "sendKey", action: "key_press", key: "enter" } },
  { id: "backspace", label: "⌫", accessibilityLabel: "发送退格键", command: { t: "sendKey", action: "key_press", key: "backspace" } },
  { id: "cmd_c", label: "⌘C", accessibilityLabel: "发送 Command+C 复制", command: { t: "sendKey", action: "hotkey", key: "c", modifiers: ["cmd"] } },
  { id: "cmd_v", label: "⌘V", accessibilityLabel: "发送 Command+V 粘贴", command: { t: "sendKey", action: "hotkey", key: "v", modifiers: ["cmd"] } },
  { id: "cmd_space", label: "⌘Space", accessibilityLabel: "发送 Command+Space 聚焦搜索", command: { t: "sendKey", action: "hotkey", key: "space", modifiers: ["cmd"] } },
  { id: "cmd_a", label: "⌘A", accessibilityLabel: "发送 Command+A 全选", command: { t: "sendKey", action: "hotkey", key: "a", modifiers: ["cmd"] } },
] as const;

export interface ComputerStreamCloseNotice {
  readonly revoked: boolean;
  readonly authFailed: boolean;
  readonly canRetry: boolean;
  readonly title: string;
  readonly detail: string;
}

export function describeComputerStreamClose(code: number, reason?: string): ComputerStreamCloseNotice {
  if (code === BOT_COMPUTER_STREAM_CLOSE_CODES.REVOKED) {
    return {
      revoked: true,
      authFailed: false,
      canRetry: false,
      title: "控制权限或会话已收回",
      detail: reason?.trim()
        ? `画面流已因退权断开（${reason.trim()}），请返回聊天页核对权限状态。`
        : "电脑控制权限已撤销或会话代次失效，画面流已立即断开。",
    };
  }
  if (code === BOT_COMPUTER_STREAM_CLOSE_CODES.AUTH_FAILED) {
    return {
      revoked: false,
      authFailed: true,
      canRetry: true,
      title: "画面流鉴权未通过",
      detail:
        reason === "tls-pin-mismatch"
          ? "Mac 宿主机 TLS 证书指纹（SPKI）校验未通过，已拒绝连接。"
          : "一次性流票据无效或已过期，请点击重新连接获取新票据。",
    };
  }
  if (code === BOT_COMPUTER_STREAM_CLOSE_CODES.AUTH_TIMEOUT_OR_INVALID) {
    return {
      revoked: false,
      authFailed: true,
      canRetry: true,
      title: "画面流握手超时",
      detail: "未能及时完成与 Mac 宿主机的连接握手，请检查 Tailnet 网络后重试。",
    };
  }
  if (code === BOT_COMPUTER_STREAM_CLOSE_CODES.REPLACED) {
    return {
      revoked: false,
      authFailed: false,
      canRetry: true,
      title: "画面会话已被新连接接替",
      detail: "当前会话已被新的屏幕连接取代，如需继续观看请重新连接。",
    };
  }
  if (code === 1001) {
    return {
      revoked: false,
      authFailed: false,
      canRetry: true,
      title: "Mac 画面服务已暂停",
      detail: "宿主机流服务端正在关闭或重启，稍后可点击重新连接。",
    };
  }
  return {
    revoked: false,
    authFailed: false,
    canRetry: true,
    title: "画面流连接已断开",
    detail: `与 Mac 宿主机的直连画面流中断（状态码 ${code}），请确认 Tailnet 在线后重新连接。`,
  };
}
