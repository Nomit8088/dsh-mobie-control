import {
  BotError, b64urlEncode, base64Decode, parseBotTailnetRoute,
  type BotTransportKind,
} from "@dsh-mobile/protocol";
import type { PinnedSocket, PinnedSocketHandlers } from "../contracts/transport.ts";
import type { BotConnectSessionOptions } from "./bot-connection.ts";

const TAILNET_DIAL_MS = 1_500;
const networkCodes = new Set([
  "ERR_BOT_NETWORK", "ERR_TAILNET_NOT_READY", "ERR_TAILNET_PAUSED",
  "ECONNREFUSED", "ECONNRESET", "ECONNABORTED", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "ENETDOWN", "EAI_AGAIN", "ENOTFOUND", "EPIPE",
]);

/** Older public sockets combine HTTP, TLS and network failures under `network`. */
export function isBotNetworkError(message: string, nativeCode?: string, upgrade?: { httpStatus?: number }): boolean {
  if (upgrade?.httpStatus !== undefined) return false;
  if (nativeCode === "network") {
    const code = /^(?:(?:connect|read|write|getaddrinfo) )?(E[A-Z_]+)\b/.exec(message)?.[1];
    return code ? networkCodes.has(code) : /^(?:timeout|connection (?:reset|refused|timed out)|network is unreachable)$/i.test(message);
  }
  return !!nativeCode && networkCodes.has(nativeCode);
}

type RouteOptions = Pick<BotConnectSessionOptions, "binding" | "tailnetRoute" | "publicTransport" | "pinnedTransport"
  | "generation" | "isCurrent" | "signal" | "onRoute">;

/** Dial one socket at a time. The first WSS open commits the route before bot/offer can be sent. */
export function openBotSocket(options: RouteOptions, handlers: PinnedSocketHandlers): PinnedSocket {
  const { binding, publicTransport, pinnedTransport, generation } = options;
  const alternate = options.tailnetRoute === undefined ? null : parseBotTailnetRoute(options.tailnetRoute, binding);
  if (options.tailnetRoute !== undefined && !alternate) throw new BotError("auth/invalid", "invalid bot tailnet route");
  const pinned = alternate ?? (binding.transport === "tailnet-wss" ? binding : null);
  if (binding.transport === "tailnet-wss" && (!pinnedTransport || !binding.tlsSpkiSha256B64)) {
    throw new BotError("protocol/incompatible", "tailnet-wss bot transport unavailable");
  }

  let active: BotTransportKind | null = null;
  let socket: PinnedSocket | undefined;
  let opened = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const current = () => !options.signal?.aborted && options.isCurrent();
  const close = (code?: number, reason?: string) => {
    active = null;
    clearTimeout(timer);
    const old = socket;
    socket = undefined;
    try { old?.close(opened ? code : 1006, reason); } catch { /* old socket already fenced */ }
  };
  function fallback() {
    if (!alternate || active !== "tailnet-wss" || opened) return;
    // Retire callbacks first. Android cancels a pending upgrade immediately for local code 1006.
    close(1006, "bot-route-retired");
    dial("public-wss", true);
  }
  function dial(kind: BotTransportKind, retried = false) {
    if (!current()) return handlers.onError("bot connection cancelled", "generation-stale");
    active = kind;
    const canFallback = kind === "tailnet-wss" && !!alternate;
    const events: PinnedSocketHandlers = {
      onOpen() {
        if (active !== kind || opened) return;
        clearTimeout(timer);
        if (!current()) return events.onError("bot connection cancelled", "generation-stale");
        opened = true;
        try { options.onRoute?.(kind, retried); } catch { /* diagnostics only */ }
        handlers.onOpen?.();
      },
      onText(text) {
        if (active !== kind) return;
        if (!opened) return events.onError("unexpected frame before bot socket opened", "bot-route-rejected");
        handlers.onText(text);
      },
      onError(message, code, upgrade) {
        if (active !== kind) return;
        const retryable = isBotNetworkError(message, code, upgrade);
        if (canFallback && !opened && retryable) return fallback();
        close(1006, "bot-socket-error");
        // A verified HTTP 503 can start a fresh lease attempt later. Never switch paths for it.
        if (kind === "tailnet-wss" && code === "ERR_BRIDGE_UNAVAILABLE" && upgrade?.httpStatus === 503) {
          return handlers.onError("bot temporarily unavailable", "ERR_BOT_UNAVAILABLE", upgrade);
        }
        if (kind === "tailnet-wss" && !opened && !retryable && code !== "generation-stale" && code !== "ERR_REQUEST_CANCELLED") {
          return handlers.onError("bot tailnet connection rejected", "bot-route-rejected");
        }
        handlers.onError(message, code, upgrade);
      },
      onClose(code, reason) {
        if (active !== kind) return;
        clearTimeout(timer);
        active = null;
        handlers.onClose(code, reason);
      },
    };
    if (canFallback) timer = setTimeout(fallback, TAILNET_DIAL_MS);
    try {
      // Bot pins use standard padded Base64 on the wire, Android uses unpadded Base64url.
      const next = kind === "tailnet-wss"
        ? pinnedTransport!.openSocket(pinned!.socketUrl, b64urlEncode(base64Decode(pinned!.tlsSpkiSha256B64!)), events)
        : publicTransport.openSocket(binding.socketUrl, { generation }, events);
      if (active === kind) socket = next;
      else next.close(1006, "bot-route-retired");
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      events.onError("bot socket open failed", typeof code === "string" ? code : undefined);
    }
  }

  dial(pinned && pinnedTransport ? "tailnet-wss" : "public-wss");
  return {
    send(text) {
      if (!opened || !socket || !active || !current()) throw new BotError("transport/internal", "bot socket is not open");
      socket.send(text);
    },
    close,
    get probeTailnetPath() { return active === "tailnet-wss" && opened ? socket?.probeTailnetPath : undefined; },
  };
}
