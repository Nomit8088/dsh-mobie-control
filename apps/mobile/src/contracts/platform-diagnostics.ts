import {
  BOT_ERROR_CODES,
  BOT_HANDSHAKE_REJECT_CODES,
  PLATFORM_ERROR_CODES,
} from "@dsh-mobile/protocol";
import type { TailnetPath } from "./tailnet.ts";

export type PlatformConnectStage = "syncTime" | "binding" | "activate" | "ws" | "handshake" | "acceptScope";

export type PlatformProbeOutcome = "pong" | "rpc" | "timeout" | "closed" | "stale" | "cancelled";
export type PlatformCloseReason = "network" | "timeout" | "auth" | "protocol" | "unknown" | "idle" | "released";

export type PlatformConnectionDiagnostic =
  | { path: "mobile/v3 connect" | "mobile/v3 attach"; durationMs: number; stages: Partial<Record<PlatformConnectStage | "acquire", number>>;
      outcome: "connected" | "failed" | "cancelled"; trust?: "reused" | "synced"; code?: string;
      retryAfterMs?: number; authorityRefreshing?: boolean; reusedLease?: boolean; recoveryMs?: number; failures?: number }
  | { path: "mobile/v3 foreground probe" | "bot/v1 probe"; durationMs: number; outcome: PlatformProbeOutcome }
  | { path: "mobile/v3 close" | "bot/v1 close"; durationMs: 0; reason: PlatformCloseReason }
  | { path: "mobile/v3 path" | "bot/v1 path"; durationMs: number; route: TailnetPath["path"] }
  | { path: "mobile/v3 session"; durationMs: number; outcome: "snapshot" | "resumed" | "history" | "failed"; warm: boolean }
  | { path: "bot/v1 connect"; durationMs: number; route: "public-wss" | "tailnet-wss"; fallback?: boolean }
  | { path: "bot/v1 retry"; durationMs: 0; attempt: number; delayMs: number };

export function platformMonotonicNow(): number {
  return globalThis.performance?.now() ?? Date.now();
}

export function platformElapsedMs(started: number): number {
  return Math.max(0, Math.round(platformMonotonicNow() - started));
}

export interface PlatformFailureDiagnostics {
  readonly stage?: PlatformConnectStage;
  readonly retryAfterMs?: number;
  readonly authorityRefreshing?: boolean;
  readonly status?: number;
  readonly code?: string;
  readonly detail?: string;
}

export interface PlatformRequestDiagnostic {
  readonly at: number;
  readonly path: string;
  readonly status?: number;
  readonly code?: string;
  readonly durationMs: number;
  readonly connection?: PlatformConnectionDiagnostic;
}

// Only protocol constants and known native failures can be copied to the clipboard. A free-form
// code may contain the same sensitive values as an exception message or a response body.
const knownCodes: ReadonlySet<string> = new Set([
  ...PLATFORM_ERROR_CODES,
  ...BOT_ERROR_CODES,
  ...BOT_HANDSHAKE_REJECT_CODES,
  "protocol/incompatible",
  "binding-invalid", "connection-unavailable", "stale-generation", "time-untrusted",
  "ERR_INVALID_ARGUMENT", "ERR_URL_NOT_SECURE", "ERR_UNEXPECTED_BINARY_FRAME", "ERR_TLS_PIN_MISMATCH",
  "ERR_SOCKET_CLOSED", "ERR_SOCKET_UNKNOWN", "ERR_SOCKET_SEND_FAILED", "ERR_TRANSPORT", "ERR_REQUEST_CANCELLED",
  "ERR_BRIDGE_ENDPOINT_NOT_FOUND", "ERR_BRIDGE_UNAVAILABLE",
  "ERR_PUBLIC_WSS_POLICY", "ERR_PUBLIC_WSS_REDIRECT", "ERR_PUBLIC_WSS_FRAME_TOO_LARGE",
  "ERR_PUBLIC_WSS_STALE_GENERATION", "ERR_PUBLIC_WSS_BINARY_FRAME",
  "ERR_COMPUTER_INVALID_URL", "ERR_COMPUTER_INSECURE_TRANSPORT", "ERR_COMPUTER_STALE_GENERATION",
  "ERR_TAILNET_PAUSED", "ERR_TAILNET_NOT_READY", "ERR_TAILNET_START", "ERR_NATIVE",
  "ERR_IDENTITY_STORAGE", "ERR_IDENTITY_NOT_INITIALIZED",
  "storage/invalid-key", "storage/read", "storage/write", "storage/delete", "storage/decrypt",
]);

export function safePlatformCode(value: unknown): string | undefined {
  return typeof value === "string" && knownCodes.has(value) ? value : undefined;
}

export function platformExceptionCode(error: unknown): string | undefined {
  return error && typeof error === "object" && "code" in error ? safePlatformCode(error.code) : undefined;
}
