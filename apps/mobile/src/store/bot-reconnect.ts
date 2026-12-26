import { BotError, type BotTransportKind } from "@dsh-mobile/protocol";
import type { PlatformAccountFailure } from "../agent/platform-account-wire.ts";
import { platformElapsedMs, platformMonotonicNow } from "../contracts/platform-diagnostics.ts";
import { BotNetworkError, type BotConnectSessionOptions } from "../transport/bot-connection.ts";

export const BOT_RECONNECT_DELAYS_MS = [1_000, 3_000, 8_000, 15_000, 30_000] as const;
/** Briefly accepting then dropping the socket must not reset the retry budget. */
export const BOT_STABLE_CONNECTION_MS = 30_000;

export type BotConnectionEvent =
  | { kind: "connected"; route: BotTransportKind; fallback?: boolean; durationMs: number }
  | { kind: "probe"; outcome: "pong" | "rpc" | "timeout" | "cancelled"; durationMs: number }
  | { kind: "retry"; attempt: number; delayMs: number }
  | { kind: "closed"; reason: "network" | "timeout" | "auth" | "protocol" | "unknown" };

type Observer = ((event: BotConnectionEvent) => void) | undefined;

export function emitBotConnectionEvent(observer: Observer, event: BotConnectionEvent): void {
  try { observer?.(event); } catch { /* observers must not change connection state */ }
}

/** Track the committed transport, never the URL, peer, account or chat. */
export function observeBotDial(observer: Observer, current: () => boolean) {
  const started = platformMonotonicNow();
  let selected: { route: BotTransportKind; fallback: boolean } | undefined;
  const hooks: Pick<BotConnectSessionOptions, "onRoute" | "onProbe"> = {
    onRoute: (route, fallback = false) => { selected = { route, fallback }; },
    onProbe: (outcome, durationMs) => {
      if (current()) emitBotConnectionEvent(observer, { kind: "probe", outcome, durationMs });
    },
  };
  return { hooks, connected() {
    if (selected && current()) emitBotConnectionEvent(observer, { kind: "connected", ...selected, durationMs: platformElapsedMs(started) });
  } };
}

/** Limit automatic reconnects to local transport failures and explicit temporary unavailability. */
export function botDialError(failure: PlatformAccountFailure, stage: "time" | "lease"): BotError {
  const message = failure.code ?? failure.error;
  if (stage === "lease" && (failure.status === 403 || failure.code === "permission/denied" || failure.code === "device/not-approved")) {
    return new BotError("permission/denied", message);
  }
  if (failure.recoverable && failure.status === undefined && (failure.error === "network" || failure.error === "timeout")
    && (!failure.code || failure.code === failure.error)) return new BotNetworkError(failure.error, message);
  if (failure.recoverable && failure.error === "server" && (failure.status === 502 || failure.status === 503 || failure.status === 504)
    && (!failure.code || failure.code === "authority/unavailable")) return new BotNetworkError("unavailable", message);
  return new BotError(failure.error === "invalid-response" ? "protocol/bad-frame" : "authority/unavailable", message);
}

export function botCloseReason(error: unknown): Extract<BotConnectionEvent, { kind: "closed" }>["reason"] {
  if (error instanceof BotNetworkError) return error.kind === "timeout" ? "timeout" : "network";
  if (error instanceof BotError) {
    if (error.code.startsWith("auth") || error.code === "permission/denied") return "auth";
    if (error.code.startsWith("protocol/") || error.code === "transport/frame-too-large") return "protocol";
  }
  return "unknown";
}
