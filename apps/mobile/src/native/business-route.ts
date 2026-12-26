import {
  APP_EVENT_STREAM_PATH,
  isTailnetHost,
  parseBotSocketUrl,
  parsePublicPlatformOrigin,
  PLATFORM_BUSINESS_PATH,
} from "@dsh-mobile/protocol";
import { TransportError } from "../contracts/transport.ts";

/** Business WebSocket frames always use the app's embedded tailnet `/mobile/v3` route.
 * The native router fails closed when that network is stopped or unavailable.
 * APK delivery has its own pinned native channel and does not call this guard.
 */
export function assertBusinessRoute(value: string, kind: "socket" = "socket"): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new TransportError("电脑地址无效，请重新配对", false); }
  const rawPath = /^[a-z]+:\/\/[^/\\?#]+(\/[^\\?#]*)$/i.exec(value)?.[1];
  if (kind !== "socket" || url.protocol !== "wss:" || !isTailnetHost(url.hostname)
    || rawPath !== url.pathname || url.pathname !== PLATFORM_BUSINESS_PATH
    || url.username || url.password || url.search || url.hash) {
    throw new TransportError("电脑业务仅允许通过内嵌 Tailscale 连接，请重新配对", false);
  }
  return url;
}

/** Validate a tailnet-only HTTPS request URL for pinned native requests. */
export function assertTailnetRequestUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new TransportError("电脑地址无效，请重新配对", false); }
  if (url.protocol !== "https:" || !isTailnetHost(url.hostname)
    || url.username || url.password || url.search || url.hash) {
    throw new TransportError("电脑业务仅允许通过内嵌 Tailscale 连接，请重新配对", false);
  }
  return url;
}

/** Validate a public-DNS `/bot/v1` WSS URL (no IP, no `.ts.net`, no userinfo/query/fragment). */
export function assertBotPublicWssRoute(value: string): string {
  const parsed = parseBotSocketUrl(value, "public-wss");
  if (parsed === null) {
    throw new TransportError("Bot 节点公网地址无效，仅允许规范的 wss://<公网域名>/bot/v1", false);
  }
  return parsed;
}

/** Validate a Tailnet `/bot/v1` WSS URL for pinned Tailnet bot nodes. */
export function assertBotTailnetRoute(value: string): string {
  const parsed = parseBotSocketUrl(value, "tailnet-wss");
  if (parsed === null) {
    throw new TransportError("Bot 节点 Tailnet 地址无效", false);
  }
  return parsed;
}

const APP_EVENTS_WSS_RE = /^wss:\/\/([a-z0-9.-]+)(?::([1-9][0-9]{0,4}))?\/api\/v1\/app\/events$/;

/**
 * Validate a public-DNS `/api/v1/app/events` WSS URL strictly locked to `platformOrigin`.
 * Rejects plaintext, IP, `.ts.net`, reserved suffixes, `:443`, userinfo/query/fragment,
 * any other path, and any host/port mismatch against `platformOrigin`.
 */
export function assertAppEventsWssRoute(value: string, platformOrigin: string): string {
  const normalizedOrigin = parsePublicPlatformOrigin(platformOrigin);
  if (normalizedOrigin === null || typeof value !== "string" || value.length === 0 || value.length > 512) {
    throw new TransportError("平台事件流地址无效", false);
  }
  if (/[\s\u0000-\u001f\u007f@?#\\]/.test(value)) {
    throw new TransportError("平台事件流地址不允许包含查询参数、用户信息或控制字符", false);
  }
  const match = APP_EVENTS_WSS_RE.exec(value);
  if (!match) {
    throw new TransportError("平台事件流仅允许规范的 wss://<平台域名>/api/v1/app/events", false);
  }
  const portRaw = match[2];
  if (portRaw !== undefined) {
    const port = Number(portRaw);
    if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 443) {
      throw new TransportError("平台事件流端口无效", false);
    }
  }
  // Reuse the protocol's public-DNS validator by probing `/bot/v1` with the same authority.
  const authority = portRaw === undefined ? match[1]! : `${match[1]!}:${portRaw}`;
  if (parseBotSocketUrl(`wss://${authority}/bot/v1`, "public-wss") === null) {
    throw new TransportError("平台事件流仅允许公网 DNS 域名", false);
  }
  let targetUrl: URL;
  let originUrl: URL;
  try {
    targetUrl = new URL(value);
    originUrl = new URL(normalizedOrigin);
  } catch {
    throw new TransportError("平台事件流地址无效", false);
  }
  if (
    targetUrl.protocol !== "wss:" ||
    targetUrl.pathname !== APP_EVENT_STREAM_PATH ||
    targetUrl.host !== originUrl.host ||
    targetUrl.username ||
    targetUrl.password ||
    targetUrl.search ||
    targetUrl.hash
  ) {
    throw new TransportError("平台事件流地址与已配置平台 origin 不匹配", false);
  }
  return value;
}
