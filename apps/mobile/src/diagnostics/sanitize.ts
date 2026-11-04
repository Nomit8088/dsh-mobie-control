import {
  DIAGNOSTIC_CATEGORIES, DIAGNOSTIC_CODES, DIAGNOSTIC_PHASES, DIAGNOSTIC_RESULT_CODES, DIAGNOSTIC_STAGES,
  DIAGNOSTIC_TRANSPORTS, DIAGNOSTIC_FALLBACK_REASONS,
  type DiagnosticAppFacts, type DiagnosticConnectionFacts, type DiagnosticControlFacts, type DiagnosticEvent,
  type DiagnosticNotificationFacts, type DiagnosticSystemFacts,
} from "../contracts/diagnostics.ts";

/** Read only data properties. Accessors, inherited fields and toJSON are never invoked. */
export function own(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  try { const descriptor = Object.getOwnPropertyDescriptor(value, key); return descriptor && "value" in descriptor ? descriptor.value : undefined; }
  catch { return undefined; }
}
export function integer(value: unknown, max = 1_000_000): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max ? value : undefined;
}
function bool(value: unknown): boolean | undefined { return typeof value === "boolean" ? value : undefined; }
function member<T extends string>(value: unknown, values: readonly T[]): T | undefined {
  return typeof value === "string" && (values as readonly string[]).includes(value) ? value as T : undefined;
}
function project(value: unknown, rules: Record<string, (candidate: unknown) => unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, rule] of Object.entries(rules)) {
    const field = rule(own(value, key));
    if (field !== undefined) result[key] = field;
  }
  return result;
}
const count = (v: unknown) => integer(v);
const phase = (v: unknown) => member(v, DIAGNOSTIC_PHASES);
export function sanitizeApp(value: unknown): DiagnosticAppFacts {
  return project(value, {
    version: v => typeof v === "string" && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v) ? v : undefined,
    buildVersionCode: v => integer(v, 2_100_000_000), platform: v => member(v, ["android"]),
  });
}
const networkRules = {
  transport: (v: unknown) => member(v, DIAGNOSTIC_TRANSPORTS),
  fallbackReason: (v: unknown) => member(v, DIAGNOSTIC_FALLBACK_REASONS),
  connectDurationMs: (v: unknown) => integer(v, 86_400_000),
  roundTripMs: (v: unknown) => integer(v, 86_400_000),
};
export function sanitizeConnection(value: unknown): DiagnosticConnectionFacts {
  return project(value, { ...networkRules, phase, generation: v => integer(v, Number.MAX_SAFE_INTEGER), pairedCount: count, readyCount: count, pendingCount: count });
}
export function sanitizeSystem(value: unknown): DiagnosticSystemFacts {
  return project(value, {
    apiLevel: v => integer(v, 1000), buildVersionCode: v => integer(v, 2_100_000_000),
    manufacturer: v => member(v, ["xiaomi", "samsung", "google", "oppo", "vivo", "huawei", "honor", "oneplus", "motorola", "sony", "other"]),
    lowRamDevice: bool, powerSaveMode: bool, deviceLocked: bool, backgroundRestricted: bool, batteryOptimizationIgnored: bool,
    networkAvailable: bool, networkBlocked: bool,
  });
}
export function sanitizeNotifications(value: unknown): DiagnosticNotificationFacts {
  return project(value, {
    supported: bool, permissionGranted: bool, backgroundRunning: bool, backgroundRestricted: bool, batteryOptimizationIgnored: bool,
    enabledHostCount: count, connectedHostCount: count, suspendedHostCount: count, enabledChannelCount: count, disabledChannelCount: count,
  });
}
export function sanitizeControl(value: unknown): DiagnosticControlFacts {
  return project(value, {
    supported: bool, accessibilityEnabled: bool, screenshotSupported: bool,
    sourceCount: count, taskCount: count, activeTaskCount: count, pendingRequestCount: count, resourceCount: count, operationCount: count,
  });
}
export function sanitizeEvent(value: unknown, sequence: number, elapsedMs: number): DiagnosticEvent | undefined {
  const category = member(own(value, "category"), DIAGNOSTIC_CATEGORIES);
  const code = member(own(value, "code"), DIAGNOSTIC_CODES);
  if (!category || !code) return undefined;
  return {
    sequence, elapsedMs, category, code,
    ...project(value, {
      ...networkRules,
      scope: v => member(v, ["primary", "background", "local", "remote"]),
      stage: v => member(v, DIAGNOSTIC_STAGES), phase,
      resultCode: v => member(v, DIAGNOSTIC_RESULT_CODES),
      dispatchState: v => member(v, ["not_started", "unknown"]), effect: v => member(v, ["executed", "not_started", "unknown"]),
      verification: v => member(v, ["passed", "failed", "not_checked"]), outcome: v => member(v, ["success", "failure"]),
      durationMs: v => integer(v, 86_400_000), queueCount: count, inFlight: count, count,
      generation: v => integer(v, Number.MAX_SAFE_INTEGER),
    }),
  };
}
/** The final bundle is ASCII-only by construction; count exactly without RN TextEncoder. */
export function utf8Bytes(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    if (unit < 0x80) bytes++;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff && i + 1 < value.length && value.charCodeAt(i + 1) >= 0xdc00 && value.charCodeAt(i + 1) <= 0xdfff) { bytes += 4; i++; }
    else bytes += 3;
  }
  return bytes;
}
