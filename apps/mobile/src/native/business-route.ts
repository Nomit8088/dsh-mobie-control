import { isTailnetHost, parseBotSocketUrl, PLATFORM_BUSINESS_PATH } from "@dsh-mobile/protocol";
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
