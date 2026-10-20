/** mobile/v1 error codes and wire error envelopes (docs/protocol.md §4.3). */

export interface WireError {
  code: string;
  message: string;
  retryable: boolean;
  details?: Record<string, unknown>;
  traceId?: string;
}

interface ErrorDefinition {
  retryable: boolean;
  message: string;
}

/** Every code the bridge may emit; keep in sync with protocol.md §4.3. */
export const ERROR_DEFINITIONS: Record<string, ErrorDefinition> = {
  "auth/challenge-expired": { retryable: true, message: "challenge expired" },
  "auth/bad-proof": { retryable: false, message: "signature or identity fields do not verify" },
  "auth/unknown-binding": { retryable: false, message: "unknown binding" },
  "auth/binding-revoked": { retryable: false, message: "binding revoked" },
  "auth/epoch-mismatch": { retryable: false, message: "authorization epoch mismatch" },
  "auth/certificate-expired": { retryable: false, message: "binding certificate expired" },
  "auth/role-forbidden": { retryable: false, message: "role forbids this method" },
  "auth/pairing-code-invalid": { retryable: false, message: "pairing code invalid, expired or already used" },
  "auth/pairing-code-used": { retryable: false, message: "pairing code already claimed by another key" },
  "auth/pairing-rate-limited": { retryable: true, message: "pairing rate limited" },
  "protocol/version-unsupported": { retryable: false, message: "protocol version unsupported" },
  "protocol/bad-frame": { retryable: false, message: "malformed frame" },
  "protocol/unknown-method": { retryable: false, message: "unknown method" },
  "protocol/args-invalid": { retryable: false, message: "invalid arguments" },
  "protocol/unsupported-capability": { retryable: false, message: "required capability unsupported" },
  "protocol/not-authenticated": { retryable: false, message: "not authenticated" },
  "transport/frame-too-large": { retryable: false, message: "frame exceeds limit" },
  "transport/rate-limited": { retryable: true, message: "request rate limited" },
  "transport/backpressure": { retryable: true, message: "outbound buffer overflow" },
  "transport/idle-timeout": { retryable: true, message: "idle timeout" },
  "transport/internal": { retryable: true, message: "transport internal error" },
  "session/not-found": { retryable: false, message: "session not found" },
  "session/agent-busy": { retryable: false, message: "agent is busy" },
  "session/request-id-conflict": { retryable: false, message: "same requestId used with different content" },
  "session/attachment-invalid": { retryable: false, message: "attachment invalid" },
  "session/create-failed": { retryable: false, message: "session creation failed" },
  "session/fork-failed": { retryable: false, message: "session fork failed" },
  "session/rename-failed": { retryable: false, message: "session rename failed" },
  "session/stop-failed": { retryable: false, message: "session stop failed" },
  "session/history-unavailable": { retryable: true, message: "session history unavailable" },
  "session/projection-unsupported": { retryable: false, message: "session projection unsupported" },
  "workspace/not-found": { retryable: false, message: "workspace not found" },
  "workspace/default-unavailable": { retryable: false, message: "configured default workspace is unavailable" },
  "workspace/attach-failed": { retryable: false, message: "session was created but could not join the workspace" },
  "workspace/unavailable": { retryable: false, message: "this host composes no workspace controller" },
  "stream/unknown-subscription": { retryable: false, message: "unknown subscription" },
  "stream/gap": { retryable: true, message: "stream sequence gap" },
  "stream/rebaseline-required": { retryable: true, message: "stream requires rebaseline" },
  "interaction/unknown-pending": { retryable: false, message: "unknown pending interaction" },
  "interaction/conflict": { retryable: false, message: "interaction already settled with a different answer" },
  "interaction/unavailable": { retryable: false, message: "interaction unavailable" },
  "interaction/expired": { retryable: false, message: "interaction expired" },
  "interaction/turn-ended": { retryable: false, message: "owning turn ended" },
  "interaction/revoked": { retryable: false, message: "authorization revoked" },
  "interaction/answer-path-mismatch": { retryable: false, message: "wrong answer path for this interaction" },
  "gateway/host-offline": { retryable: true, message: "target host is offline" },
  "gateway/route-failed": { retryable: true, message: "failed to route to host" },
  "gateway/worker-unauthorized": { retryable: false, message: "worker credential invalid" },
  "gateway/link-rejected": { retryable: false, message: "gateway or bridge rejected link" },
  "gateway/auth-sync-required": { retryable: true, message: "bridge has not completed authorization sync" },
  "gateway/rate-limited": { retryable: true, message: "gateway rate limited" },
  "gateway/upstream-unavailable": { retryable: true, message: "gateway relay link unavailable" },
  "gateway/session-expired": { retryable: false, message: "gateway session token expired" },
  "gateway/session-invalid": { retryable: false, message: "gateway session token invalid" },
  "internal/bridge-error": { retryable: false, message: "bridge internal error" },
  "internal/upstream-error": { retryable: true, message: "upstream DSH call failed" },
  "internal/upstream-timeout": { retryable: true, message: "upstream DSH call timed out" },
  "internal/unsupported-dsh-version": { retryable: false, message: "unsupported DSH version" },
  "internal/not-implemented": { retryable: false, message: "not implemented" },
};

export type ErrorCode = keyof typeof ERROR_DEFINITIONS;

export class BridgeError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;
  readonly traceId?: string;

  constructor(code: string, message?: string, details?: Record<string, unknown>, traceId?: string) {
    const definition = ERROR_DEFINITIONS[code];
    super(message ?? definition?.message ?? code);
    this.name = "BridgeError";
    this.code = code;
    this.retryable = definition?.retryable ?? false;
    this.details = details;
    this.traceId = traceId;
  }

  toWire(): WireError {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      ...(this.details === undefined ? {} : { details: this.details }),
      ...(this.traceId === undefined ? {} : { traceId: this.traceId }),
    };
  }
}

/** Normalize any thrown value into a wire error; unknown failures become internal/bridge-error. */
export function toWireError(error: unknown, code = "internal/bridge-error"): WireError {
  if (error instanceof BridgeError) return error.toWire();
  if (error instanceof Error) return new BridgeError(code, error.message).toWire();
  return new BridgeError(code, String(error)).toWire();
}

/** Errors that end the connection with an error frame followed by bye (protocol.md §4.1). */
export const FATAL_CODES = new Set<string>([
  "protocol/version-unsupported",
  "protocol/bad-frame",
  "protocol/unsupported-capability",
  "protocol/not-authenticated",
  "auth/challenge-expired",
  "auth/bad-proof",
  "auth/unknown-binding",
  "auth/binding-revoked",
  "auth/epoch-mismatch",
  "auth/certificate-expired",
  "auth/role-forbidden",
  "transport/frame-too-large",
  "transport/rate-limited",
  "transport/backpressure",
  "transport/idle-timeout",
]);
