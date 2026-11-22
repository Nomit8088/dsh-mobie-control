import { PLATFORM_ERROR_CODES } from "@dsh-mobile/protocol";

export type PlatformConnectStage = "syncTime" | "binding" | "activate" | "ws" | "acceptScope";

export interface PlatformFailureDiagnostics {
  readonly stage?: PlatformConnectStage;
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
}

// Only protocol constants and known native failures can be copied to the clipboard. A free-form
// code may contain the same sensitive values as an exception message or a response body.
const knownCodes: ReadonlySet<string> = new Set([
  ...PLATFORM_ERROR_CODES, "protocol/incompatible",
  "ERR_INVALID_ARGUMENT", "ERR_URL_NOT_SECURE", "ERR_UNEXPECTED_BINARY_FRAME", "ERR_TLS_PIN_MISMATCH",
  "ERR_SOCKET_CLOSED", "ERR_SOCKET_UNKNOWN", "ERR_SOCKET_SEND_FAILED", "ERR_TRANSPORT", "ERR_REQUEST_CANCELLED",
  "ERR_BRIDGE_ENDPOINT_NOT_FOUND", "ERR_BRIDGE_UNAVAILABLE",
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
