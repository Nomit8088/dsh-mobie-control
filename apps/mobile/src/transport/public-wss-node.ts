/**
 * Node `ws` adapter implementing `PublicWssTransport` for `pnpm test:app` and local
 * protocol/E2E verification (zero React Native dependencies).
 */
import WebSocket, { type RawData } from "ws";
import { BOT_DEFAULT_LIMITS, parseBotSocketUrl, utf8 } from "@dsh-mobile/protocol";
import {
  platformGenerationMatches,
  type PlatformTransportGeneration,
} from "../contracts/platform-transport.ts";
import { assertAppEventsWssRoute } from "../native/business-route.ts";
import {
  TransportError,
  type PublicWssOpenOptions,
  type PublicWssSocket,
  type PublicWssSocketHandlers,
  type PublicWssTransport,
} from "../contracts/transport.ts";

export interface NodePublicWssTransportOptions {
  /** Returns the current live platform generation; stale sockets are fenced and closed. */
  readonly getGeneration?: () => PlatformTransportGeneration;
  /** Optional URL resolver for loopback test harnesses (maps canonical `wss://.../bot/v1` to `ws://127.0.0.1:<port>/bot/v1`). */
  readonly resolveTestUrl?: (canonicalUrl: string) => string;
  /** Allow direct `ws://127.0.0.1:<port>/bot/v1` in isolated unit tests. Defaults to false. */
  readonly allowLoopback?: boolean;
  readonly maxFrameBytes?: number;
}

const LOOPBACK_BOT_URL_RE = /^ws:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/bot\/v1$/;
const LOOPBACK_APP_EVENTS_URL_RE = /^ws:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/api\/v1\/app\/events$/;

function decodeRawText(raw: RawData): string {
  if (typeof raw === "string") return raw;
  if (Buffer.isBuffer(raw)) return raw.toString("utf8");
  if (Array.isArray(raw)) return Buffer.concat(raw).toString("utf8");
  return Buffer.from(raw).toString("utf8");
}

export function createNodePublicWssTransport(
  options: NodePublicWssTransportOptions = {},
): PublicWssTransport & { enforceGeneration(): void } {
  const maxFrameBytes = options.maxFrameBytes ?? BOT_DEFAULT_LIMITS.maxFrameBytes;
  const active = new Set<{
    ws: WebSocket;
    generation: PlatformTransportGeneration;
    close: (code?: number, reason?: string) => void;
  }>();

  const isGenerationCurrent = (gen: PlatformTransportGeneration): boolean =>
    options.getGeneration ? platformGenerationMatches(gen, options.getGeneration()) : true;

  return {
    kind: "node",

    openSocket(
      url: string,
      openOptions: PublicWssOpenOptions,
      handlers: PublicWssSocketHandlers,
    ): PublicWssSocket {
      if (!isGenerationCurrent(openOptions.generation)) {
        throw new TransportError("generation-stale", false);
      }
      let routeValid = false;
      if (openOptions.platformOrigin !== undefined) {
        const loopbackEventsOk = options.allowLoopback === true && LOOPBACK_APP_EVENTS_URL_RE.test(url);
        if (loopbackEventsOk) {
          routeValid = true;
        } else {
          try {
            assertAppEventsWssRoute(url, openOptions.platformOrigin);
            routeValid = true;
          } catch {
            routeValid = false;
          }
        }
      } else {
        const canonical = parseBotSocketUrl(url, "public-wss");
        const loopbackOk = options.allowLoopback === true && LOOPBACK_BOT_URL_RE.test(url);
        routeValid = canonical !== null || loopbackOk;
      }
      if (!routeValid) {
        throw new TransportError("invalid-url", false);
      }
      const dialUrl = options.resolveTestUrl ? options.resolveTestUrl(url) : url;
      const ws = new WebSocket(dialUrl, {
        followRedirects: false,
        maxPayload: maxFrameBytes + 1024,
        ...(openOptions.headers ? { headers: { ...openOptions.headers } } : {}),
      });

      let closed = false;
      let closeRequested = false;

      const finishClose = (code: number, reason: string) => {
        if (closed) return;
        closed = true;
        active.delete(entry);
        handlers.onClose(code, reason);
      };

      const close = (code = 1000, reason = "") => {
        if (closeRequested) return;
        closeRequested = true;
        try {
          if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.close(code, reason.slice(0, 120));
          }
        } catch {
          try { ws.terminate(); } catch { /* ignore */ }
        }
        finishClose(code, reason);
      };

      const entry = { ws, generation: openOptions.generation, close };
      active.add(entry);

      ws.on("open", () => {
        if (closed || closeRequested) return;
        if (!isGenerationCurrent(openOptions.generation)) {
          close(1000, "generation-stale");
          return;
        }
        handlers.onOpen?.();
      });

      ws.on("message", (data: RawData, isBinary: boolean) => {
        if (closed || closeRequested) return;
        if (!isGenerationCurrent(openOptions.generation)) {
          close(1000, "generation-stale");
          return;
        }
        if (isBinary) {
          handlers.onError("bot/v1 does not accept binary frames", "unexpected-binary");
          close(1003, "binary frames unsupported");
          return;
        }
        const text = decodeRawText(data);
        if (utf8(text).length > maxFrameBytes) {
          handlers.onError("bot frame exceeds maximum byte limit", "frame-too-large");
          close(1009, "frame too large");
          return;
        }
        handlers.onText(text);
      });

      ws.on("unexpected-response", (_req, res) => {
        if (closed || closeRequested) return;
        const status = res.statusCode ?? 0;
        const code = status >= 300 && status < 400 ? "redirect" : "network";
        handlers.onError(`unexpected HTTP ${status}`, code);
        finishClose(1006, code);
      });

      ws.on("error", (err: Error) => {
        if (closed || closeRequested) return;
        handlers.onError(err.message || "public wss error", "network");
        finishClose(1006, "connection-failed");
      });

      ws.on("close", (code: number, reason: Buffer) => {
        finishClose(code || 1006, reason.toString("utf8"));
      });

      return {
        send(text: string): void {
          if (closed || closeRequested) return;
          if (!isGenerationCurrent(openOptions.generation)) {
            close(1000, "generation-stale");
            throw new TransportError("generation-stale", false);
          }
          if (utf8(text).length > maxFrameBytes) {
            throw new TransportError("frame-too-large", false);
          }
          if (ws.readyState !== WebSocket.OPEN) {
            throw new TransportError("socket not open", true);
          }
          ws.send(text);
        },
        close,
      };
    },

    enforceGeneration(): void {
      for (const entry of [...active]) {
        if (!isGenerationCurrent(entry.generation)) {
          entry.close(1000, "generation-stale");
        }
      }
    },

    closeAll(): void {
      for (const entry of [...active]) {
        entry.close(1000, "transport-cancelled");
      }
    },
  };
}
