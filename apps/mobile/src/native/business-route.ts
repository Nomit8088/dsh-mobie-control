import { isTailnetHost } from "@dsh-mobile/protocol";
import { TransportError } from "../contracts/transport.ts";

/** Pairing and business frames always use the app's embedded tailnet route.
 * The native router fails closed when that network is stopped or unavailable.
 * APK delivery has its own pinned native channel and does not call this guard.
 */
export function assertBusinessRoute(value: string, kind: "request" | "socket"): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new TransportError("电脑地址无效，请重新配对", false); }
  const path = kind === "socket" ? "/mobile/v2" : "/mobile/v2/pair/claim";
  if (url.protocol !== (kind === "socket" ? "wss:" : "https:") || !isTailnetHost(url.hostname)
    || url.pathname !== path || url.username || url.password || url.search || url.hash) {
    throw new TransportError("电脑业务仅允许通过内嵌 Tailscale 连接，请重新配对", false);
  }
  return url;
}
