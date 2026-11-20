/** Local diagnostic data. No store/native result is ever serialized wholesale. */

/** Observed facts for the current business connection; absent measurements stay unknown. */
export interface ConnectionDiagnostics {
  transport?: "tailnet";
  /** Local dial start through authenticated hello. */
  connectDurationMs?: number;
  /** Application heartbeat round trip; includes peer scheduling, not a network-only ping. */
  roundTripMs?: number;
}

export const DIAGNOSTIC_SCHEMA_VERSION = 2 as const;
export const DIAGNOSTIC_TRANSPORTS = ["tailnet"] as const;
export const DIAGNOSTIC_MAX_BYTES = 128 * 1024;
export const DIAGNOSTIC_EVENT_LIMIT = 200;
export const DIAGNOSTIC_CATEGORIES = ["connection", "rpc", "control", "notification", "lifecycle", "diagnostics"] as const;
export const DIAGNOSTIC_CODES = ["phase", "closed", "resync", "settled", "operation", "permission", "background", "start", "stop", "collect", "export", "network"] as const;
export const DIAGNOSTIC_STAGES = ["admission", "queued", "preparing", "dispatching", "awaiting-response", "verification", "complete", "foreground", "background"] as const;
export const DIAGNOSTIC_PHASES = ["offline", "connecting", "authenticating", "recovering", "ready", "suspended", "revoked", "failed", "created", "waiting_permission", "authorized", "dispatched", "completed", "cancelled", "unknown", "running", "stopped", "waiting_authorization", "waiting_system_permission", "waiting_unlock", "waiting_confirmation", "waiting_continuation", "paused_user", "succeeded", "expired", "accepted", "waiting", "settled"] as const;
export const DIAGNOSTIC_RESULT_CODES = ["ok", "timeout", "cancelled", "queue_full", "not_ready", "closed", "invalid", "remote_error", "unavailable", "failed"] as const;
export interface DiagnosticEvent extends ConnectionDiagnostics {
  sequence: number;
  elapsedMs: number;
  category: typeof DIAGNOSTIC_CATEGORIES[number];
  code: typeof DIAGNOSTIC_CODES[number];
  scope?: "primary" | "background" | "local" | "remote";
  stage?: typeof DIAGNOSTIC_STAGES[number];
  phase?: typeof DIAGNOSTIC_PHASES[number];
  resultCode?: typeof DIAGNOSTIC_RESULT_CODES[number];
  dispatchState?: "not_started" | "unknown";
  effect?: "executed" | "not_started" | "unknown";
  verification?: "passed" | "failed" | "not_checked";
  outcome?: "success" | "failure";
  durationMs?: number;
  queueCount?: number;
  inFlight?: number;
  count?: number;
  generation?: number;
}
export interface DiagnosticAppFacts { version?: string; buildVersionCode?: number; platform?: "android"; }
export interface DiagnosticConnectionFacts extends ConnectionDiagnostics {
  phase?: typeof DIAGNOSTIC_PHASES[number]; generation?: number;
  pairedCount?: number; readyCount?: number; pendingCount?: number;
}
export interface DiagnosticSystemFacts {
  apiLevel?: number; buildVersionCode?: number;
  manufacturer?: "xiaomi" | "samsung" | "google" | "oppo" | "vivo" | "huawei" | "honor" | "oneplus" | "motorola" | "sony" | "other";
  lowRamDevice?: boolean; powerSaveMode?: boolean; deviceLocked?: boolean;
  backgroundRestricted?: boolean; batteryOptimizationIgnored?: boolean;
  /** Missing callback/API/permission is unknown, never inferred as false. */
  networkAvailable?: boolean; networkBlocked?: boolean;
}
export interface DiagnosticNotificationFacts {
  supported?: boolean; permissionGranted?: boolean; backgroundRunning?: boolean;
  backgroundRestricted?: boolean; batteryOptimizationIgnored?: boolean;
  enabledHostCount?: number; connectedHostCount?: number; suspendedHostCount?: number;
  enabledChannelCount?: number; disabledChannelCount?: number;
}
export interface DiagnosticControlFacts {
  supported?: boolean; accessibilityEnabled?: boolean; screenshotSupported?: boolean;
  sourceCount?: number; taskCount?: number; activeTaskCount?: number;
  pendingRequestCount?: number; resourceCount?: number; operationCount?: number;
}
export type DiagnosticSource = "runtime" | "system" | "notifications" | "control";
export type DiagnosticSourceStatus = "available" | "unavailable" | "timeout" | "error" | "invalid";
export interface DiagnosticBundle {
  schemaVersion: typeof DIAGNOSTIC_SCHEMA_VERSION;
  /** Relative process time only; no device clock, boot identifier or resource identifiers. */
  elapsedMs: number;
  sources: Record<DiagnosticSource, DiagnosticSourceStatus>;
  facts: { app: DiagnosticAppFacts; connection: DiagnosticConnectionFacts; system: DiagnosticSystemFacts; notifications: DiagnosticNotificationFacts; control: DiagnosticControlFacts };
  events: DiagnosticEvent[];
  droppedEvents: number;
}
export interface DiagnosticsSummary {
  bytes: number; eventCount: number; droppedEvents: number;
  availableSources: number; totalSources: number; degradedSources: number;
  /** Sanitized collection-time snapshot for the preview, never a live connection promise. */
  connection?: Readonly<DiagnosticConnectionFacts>;
  network?: Readonly<Pick<DiagnosticSystemFacts, "networkAvailable" | "networkBlocked">>;
}
export interface DiagnosticsPreview { readonly json: string; readonly summary: Readonly<DiagnosticsSummary>; }
export interface DiagnosticsAvailability { supported: boolean; reason: "ready" | "unavailable" | "timeout" | "error"; }
export interface DiagnosticsExportResult { status: "saved" | "cancelled" | "unavailable" | "error"; }
export interface DiagnosticsNativeBridge {
  /** Optional native bridge must affirm schema version and support; old APKs degrade. */
  prepare(): Promise<unknown>;
  /** User-paced ACTION_CREATE_DOCUMENT. Never accepts a path or returns a URI. */
  export(json: string): Promise<unknown>;
}
export interface DiagnosticsRuntimeOptions {
  /** Explicit runtime projection: { app: DiagnosticAppFacts, connection: DiagnosticConnectionFacts }. */
  getFacts?: () => unknown | Promise<unknown>;
  /** Each reader returns that source's flat fact object, never a full store snapshot. */
  readSources?: Partial<Record<Exclude<DiagnosticSource, "runtime">, () => unknown | Promise<unknown>>>;
  native?: DiagnosticsNativeBridge;
  sourceTimeoutMs?: number;
  eventCapacity?: number;
  now?: () => number;
}
export interface DiagnosticsRuntime {
  /** Revalidates fixed enums; arbitrary fields/text are discarded, invalid required enums reject. */
  record(event: unknown): boolean;
  collect(): Promise<DiagnosticsPreview>;
  availability(): Promise<DiagnosticsAvailability>;
  /** Only an authentic preview created by this instance may be exported. */
  export(preview: DiagnosticsPreview): Promise<DiagnosticsExportResult>;
  clearEvents(): void;
  dispose(): void;
}
