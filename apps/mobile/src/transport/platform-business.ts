import { CLOSE_CODES, PLATFORM_BUSINESS_PATH, PLATFORM_HANDSHAKE_TIMEOUT_MS, checkPlatformTime, platformCanonicalJson } from "@dsh-mobile/protocol";
import {
  createPlatformBusinessHandshakeClient,
  PlatformHandshakeClientError,
  type PlatformBusinessHandshakeDeps,
  type PlatformResponseOutcome,
} from "../contracts/platform-handshake.ts";
import { platformExceptionCode, safePlatformCode, type PlatformCloseReason } from "../contracts/platform-diagnostics.ts";
import type { PinnedSocket, PinnedTransport } from "../contracts/transport.ts";
import { assertBusinessRoute } from "../native/business-route.ts";

type Accepted = Extract<PlatformResponseOutcome, { kind: "accepted" }>;

/** Only a rejected upgrade proves that this socket never sent the lease offer. */
export class BridgeUpgradeUnavailable extends Error {
  readonly code = "ERR_BRIDGE_UNAVAILABLE";
  readonly retryAfterMs: number;
  readonly authorityRefreshing: boolean;

  constructor(retryAfterMs?: number, refreshing?: boolean) {
    super("ERR_BRIDGE_UNAVAILABLE");
    this.retryAfterMs = typeof retryAfterMs === "number" && Number.isInteger(retryAfterMs)
      && retryAfterMs >= 1_000 && retryAfterMs <= 300_000 ? retryAfterMs : 5_000;
    this.authorityRefreshing = refreshing === true;
  }
}

export interface PlatformBusinessConnectOptions {
  transport: PinnedTransport;
  url: string;
  expectedSpkiB64: string;
  handshake: PlatformBusinessHandshakeDeps;
  signal: AbortSignal;
  onSocketOpen?: () => void;
  onText: (text: string) => void;
  onClosed: (reason: PlatformCloseReason) => void;
}

function closeReason(code: string | number | undefined): PlatformCloseReason {
  switch (code) {
    case CLOSE_CODES.idleTimeout: return "idle";
    case CLOSE_CODES.revoked:
    case CLOSE_CODES.authFailed:
    case CLOSE_CODES.authTimeout:
    case "auth/expired":
    case "authority/unavailable": return "auth";
    case CLOSE_CODES.versionUnsupported:
    case CLOSE_CODES.frameTooLarge:
    case 1002: case 1003: case 1007: case 1009:
    case "ERR_UNEXPECTED_BINARY_FRAME": return "protocol";
    case 1006:
    case "ERR_TRANSPORT":
    case "ERR_SOCKET_SEND_FAILED":
    case "ERR_TAILNET_NOT_READY": return "network";
    default: return "unknown";
  }
}

/** Open the pinned business path. Callers abort this socket when its scope retires. */
export function connectPlatformBusiness(options: PlatformBusinessConnectOptions): Promise<Accepted & { socket: PinnedSocket }> {
  const url = assertBusinessRoute(options.url, "socket");
  if (url.pathname !== PLATFORM_BUSINESS_PATH) throw new PlatformHandshakeClientError("protocol/incompatible");
  const client = createPlatformBusinessHandshakeClient(options.handshake);
  return new Promise((resolve, reject) => {
    let raw: PinnedSocket | undefined;
    let validUntil = 0;
    let state: "connecting" | "offered" | "signing" | "hello" | "ready" | "closed" = "connecting";
    const timer = setTimeout(() => stop(new PlatformHandshakeClientError("auth/expired")), PLATFORM_HANDSHAKE_TIMEOUT_MS);
    const abort = () => stop(new PlatformHandshakeClientError("authority/unavailable"), options.signal.aborted ? "released" : "auth");
    function stop(error: unknown, reason = closeReason(platformExceptionCode(error)), closePeer = true) {
      if (state === "closed") return;
      const wasReady = state === "ready";
      state = "closed";
      clearTimeout(timer);
      options.signal.removeEventListener("abort", abort);
      if (closePeer) {
        try { raw?.close(1000, "platform scope closed"); } catch { /* Local fence already closed. */ }
      }
      if (wasReady) options.onClosed(reason);
      else reject(error);
    }
    const current = () => !options.signal.aborted && options.handshake.isCurrent();
    function requireCurrentBusiness() {
      if (!current()) throw new PlatformHandshakeClientError("authority/unavailable");
      const time = options.handshake.time();
      if (!checkPlatformTime(time).ok) throw new PlatformHandshakeClientError("authority/unavailable");
      if (time.now >= validUntil) throw new PlatformHandshakeClientError("auth/expired");
    }
    const handle = async (text: string) => {
      if (state === "closed") return;
      if (!current()) return abort();
      if (state === "ready") {
        requireCurrentBusiness();
        return options.onText(text);
      }
      try {
        const frame: unknown = JSON.parse(text);
        if (state === "offered") {
          state = "signing";
          const step = await client.handleChallenge(frame);
          if (!current()) return abort();
          if (state !== "signing") return;
          if (step.kind === "rejected") throw new PlatformHandshakeClientError(step.code);
          state = "hello";
          raw?.send(platformCanonicalJson(step.frame));
          return;
        }
        if (state !== "hello") throw new PlatformHandshakeClientError("protocol/incompatible");
        const outcome = client.handleResponse(frame);
        if (outcome.kind === "rejected") throw new PlatformHandshakeClientError(outcome.code);
        validUntil = Math.min(outcome.lease.expiresAt, outcome.context.policyExpiresAt);
        requireCurrentBusiness();
        state = "ready";
        clearTimeout(timer);
        resolve({ ...outcome, socket: {
          ...(raw?.probeTailnetPath && { probeTailnetPath: raw.probeTailnetPath }),
          send(message) {
            if (state !== "ready") throw new PlatformHandshakeClientError("authority/unavailable");
            try {
              requireCurrentBusiness();
              raw?.send(message);
            } catch (error) {
              stop(error);
              throw error;
            }
          },
          close() { stop(new PlatformHandshakeClientError("authority/unavailable"), "released"); },
        } });
      } catch (error) {
        stop(error);
      }
    };
    options.signal.addEventListener("abort", abort, { once: true });
    if (!current()) return abort();
    try {
      raw = options.transport.openSocket(url.href, options.expectedSpkiB64, {
        // Deferral also supports adapters whose open callback is synchronous.
        onOpen: () => queueMicrotask(() => {
          if (state !== "connecting") return;
          if (!current()) return abort();
          try {
            options.onSocketOpen?.();
            const offer = client.offer();
            state = "offered";
            raw?.send(platformCanonicalJson(offer));
          } catch (error) { stop(error); }
        }),
        onText: (text) => { void handle(text).catch(stop); },
        onError: (_message, nativeCode, upgrade) => {
          const code = safePlatformCode(nativeCode) ?? "authority/unavailable";
          if (state === "connecting" && code === "ERR_BRIDGE_UNAVAILABLE" && upgrade?.httpStatus === 503) {
            return stop(new BridgeUpgradeUnavailable(upgrade.retryAfterMs, upgrade.authorityRefreshing));
          }
          stop(Object.assign(new Error(code), { code }), closeReason(nativeCode));
        },
        onClose: code => stop(new PlatformHandshakeClientError("authority/unavailable"), closeReason(code), false),
      });
      if (!current()) abort();
    } catch (error) { stop(error); }
  });
}
