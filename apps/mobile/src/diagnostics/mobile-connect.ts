import type { DiagnosticConnectionFacts } from "../contracts/diagnostics.ts";
import type { PlatformRequestDiagnostic } from "../contracts/platform-diagnostics.ts";

/** Project the latest mobile/v3 dial into the diagnostic export. No error text or identifiers. */
export function mobileConnectSnapshot(timeline: readonly PlatformRequestDiagnostic[]): DiagnosticConnectionFacts {
  const connection = [...timeline].reverse().find((row) => row.connection?.path === "mobile/v3 connect")?.connection;
  if (connection?.path !== "mobile/v3 connect") return {};
  const duration = Math.max(0, Math.round(connection.durationMs));
  return {
    transport: "tailnet",
    phase: connection.outcome === "connected" ? "ready" : connection.outcome === "cancelled" ? "cancelled" : "failed",
    ...(Number.isSafeInteger(duration) ? { connectDurationMs: duration } : {}),
  };
}
