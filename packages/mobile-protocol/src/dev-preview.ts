import { BridgeError } from "./errors.ts";

export const CAP_DEV_PREVIEW = "dev-preview/v1" as const;

export const DEV_PREVIEW_PATH_PREFIX = "/mobile/v3/dev-preview/" as const;
export const DEV_PREVIEW_TOKEN_HEADER = "x-cetus-preview-token" as const;

export const DEV_PREVIEW_LIMITS = {
  minPort: 1024,
  maxPort: 65535,
  maxPathChars: 2048,
  maxRequestBodyBytes: 4 * 1024 * 1024,
  maxResponseBodyBytes: 16 * 1024 * 1024,
  maxConcurrentHttpPerSession: 16,
  maxConcurrentHttpGlobal: 32,
  maxConcurrentWsPerSession: 4,
  maxConcurrentWsGlobal: 8,
  maxSessionsPerConnection: 2,
  maxSessionsGlobal: 4,
  sessionTtlMs: 10 * 60_000,
  sessionIdleTimeoutMs: 5 * 60_000,
  renewAfterMs: 4 * 60_000,
  upstreamConnectTimeoutMs: 5_000,
  upstreamHeaderTimeoutMs: 15_000,
  upstreamRequestTimeoutMs: 30_000,
  wsIdleTimeoutMs: 120_000,
  maxCandidates: 32,
  maxAllowedRanges: 32,
} as const;

export interface DevPreviewPortRange {
  min: number;
  max: number;
}

export interface DevPreviewPortCandidate {
  port: number;
  host: "127.0.0.1" | "::1";
  status?: number;
  server?: string;
}

export interface DevPreviewPortsArgs {
  sessionId: string;
}

export interface DevPreviewPortsValue {
  candidates: DevPreviewPortCandidate[];
  allowedRanges: DevPreviewPortRange[];
}

export interface DevPreviewOpenArgs {
  sessionId: string;
  port: number;
  path?: string;
}

export interface DevPreviewOpenValue {
  previewId: string;
  token: string;
  port: number;
  initialPath: string;
  expiresAt: number;
  renewAfterMs: number;
}

export interface DevPreviewRenewArgs {
  previewId: string;
}

export interface DevPreviewRenewValue {
  previewId: string;
  expiresAt: number;
  renewAfterMs: number;
}

export interface DevPreviewCloseArgs {
  previewId: string;
}

export interface DevPreviewCloseValue {
  closed: boolean;
}

export interface DevPreviewMethodArgsMap {
  "dev-preview/ports": DevPreviewPortsArgs;
  "dev-preview/open": DevPreviewOpenArgs;
  "dev-preview/renew": DevPreviewRenewArgs;
  "dev-preview/close": DevPreviewCloseArgs;
}

export interface DevPreviewMethodValueMap {
  "dev-preview/ports": DevPreviewPortsValue;
  "dev-preview/open": DevPreviewOpenValue;
  "dev-preview/renew": DevPreviewRenewValue;
  "dev-preview/close": DevPreviewCloseValue;
}

const PREVIEW_ID_PATTERN = /^dp_[A-Za-z0-9_-]{16,64}$/;
const PREVIEW_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

function asRecord(input: unknown): Record<string, unknown> | undefined {
  return input !== null && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : undefined;
}

function isSessionId(input: unknown): input is string {
  return typeof input === "string" && input.length > 0 && input.length <= 256 && !/[\u0000-\u001f\u007f]/u.test(input);
}

export function isValidDevPreviewPort(port: unknown): port is number {
  return typeof port === "number" && Number.isSafeInteger(port) && port >= DEV_PREVIEW_LIMITS.minPort && port <= DEV_PREVIEW_LIMITS.maxPort;
}

export function isValidDevPreviewId(value: unknown): value is string {
  return typeof value === "string" && PREVIEW_ID_PATTERN.test(value);
}

export function isValidDevPreviewToken(value: unknown): value is string {
  return typeof value === "string" && PREVIEW_TOKEN_PATTERN.test(value);
}

/**
 * Validates and normalizes an initial preview path (e.g. `"/"`, `"/login?next=1"`).
 * Rejects scheme/authority prefixes (`//evil`, `http://...`), backslashes, fragments,
 * control characters, and `..` path traversal segments.
 */
export function normalizeDevPreviewPath(raw: unknown): string {
  if (raw === undefined) return "/";
  if (typeof raw !== "string") throw new BridgeError("protocol/args-invalid", "preview path must be a string");
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "/";
  if (
    trimmed.length > DEV_PREVIEW_LIMITS.maxPathChars ||
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    trimmed.includes("#") ||
    /[\u0000-\u001f\u007f\s]/u.test(trimmed)
  ) {
    throw new BridgeError("protocol/args-invalid", "invalid preview path");
  }
  const qIndex = trimmed.indexOf("?");
  const pathname = qIndex >= 0 ? trimmed.slice(0, qIndex) : trimmed;
  if (pathname.includes("//")) {
    throw new BridgeError("protocol/args-invalid", "invalid preview path");
  }
  for (const segment of pathname.split("/")) {
    if (segment === "..") {
      throw new BridgeError("protocol/args-invalid", "preview path must not traverse");
    }
    try {
      const decoded = decodeURIComponent(segment);
      if (decoded === ".." || decoded.includes("/") || decoded.includes("\\") || /[\u0000-\u001f\u007f]/u.test(decoded)) {
        throw new BridgeError("protocol/args-invalid", "invalid encoded preview path");
      }
    } catch (error) {
      if (error instanceof BridgeError) throw error;
      throw new BridgeError("protocol/args-invalid", "malformed percent encoding in preview path");
    }
  }
  return trimmed;
}

export function parseDevPreviewPortsArgs(input: unknown): DevPreviewPortsArgs {
  const value = asRecord(input);
  if (!value || Object.keys(value).some((key) => key !== "sessionId") || !isSessionId(value.sessionId)) {
    throw new BridgeError("protocol/args-invalid", "invalid dev-preview/ports args");
  }
  return { sessionId: value.sessionId };
}

export function parseDevPreviewPortsValue(input: unknown): DevPreviewPortsValue {
  const value = asRecord(input);
  const invalid = () => new BridgeError("protocol/bad-frame", "invalid dev-preview/ports value");
  if (
    !value ||
    !Array.isArray(value.candidates) ||
    value.candidates.length > DEV_PREVIEW_LIMITS.maxCandidates ||
    !Array.isArray(value.allowedRanges) ||
    value.allowedRanges.length > DEV_PREVIEW_LIMITS.maxAllowedRanges
  ) {
    throw invalid();
  }
  const seenPorts = new Set<number>();
  const candidates = value.candidates.map((entry): DevPreviewPortCandidate => {
    const row = asRecord(entry);
    if (
      !row ||
      !isValidDevPreviewPort(row.port) ||
      seenPorts.has(row.port) ||
      (row.host !== "127.0.0.1" && row.host !== "::1") ||
      (row.status !== undefined && (typeof row.status !== "number" || !Number.isSafeInteger(row.status) || row.status < 100 || row.status > 599)) ||
      (row.server !== undefined && (typeof row.server !== "string" || row.server.length === 0 || row.server.length > 128 || /[\u0000-\u001f\u007f]/u.test(row.server)))
    ) {
      throw invalid();
    }
    seenPorts.add(row.port);
    return {
      port: row.port,
      host: row.host,
      ...(row.status === undefined ? {} : { status: row.status }),
      ...(row.server === undefined ? {} : { server: row.server }),
    };
  });
  const allowedRanges = value.allowedRanges.map((entry): DevPreviewPortRange => {
    const row = asRecord(entry);
    if (!row || !isValidDevPreviewPort(row.min) || !isValidDevPreviewPort(row.max) || row.min > row.max) {
      throw invalid();
    }
    return { min: row.min, max: row.max };
  });
  return { candidates, allowedRanges };
}

export function parseDevPreviewOpenArgs(input: unknown): DevPreviewOpenArgs {
  const value = asRecord(input);
  if (
    !value ||
    Object.keys(value).some((key) => key !== "sessionId" && key !== "port" && key !== "path") ||
    !isSessionId(value.sessionId) ||
    !isValidDevPreviewPort(value.port)
  ) {
    throw new BridgeError("protocol/args-invalid", "invalid dev-preview/open args");
  }
  const path = value.path === undefined ? undefined : normalizeDevPreviewPath(value.path);
  return {
    sessionId: value.sessionId,
    port: value.port,
    ...(path === undefined ? {} : { path }),
  };
}

export function parseDevPreviewOpenValue(input: unknown): DevPreviewOpenValue {
  const value = asRecord(input);
  const invalid = () => new BridgeError("protocol/bad-frame", "invalid dev-preview/open value");
  if (
    !value ||
    !isValidDevPreviewId(value.previewId) ||
    !isValidDevPreviewToken(value.token) ||
    !isValidDevPreviewPort(value.port) ||
    typeof value.initialPath !== "string" ||
    typeof value.expiresAt !== "number" ||
    !Number.isSafeInteger(value.expiresAt) ||
    value.expiresAt <= 0 ||
    typeof value.renewAfterMs !== "number" ||
    !Number.isSafeInteger(value.renewAfterMs) ||
    value.renewAfterMs <= 0
  ) {
    throw invalid();
  }
  let initialPath: string;
  try {
    initialPath = normalizeDevPreviewPath(value.initialPath);
  } catch {
    throw invalid();
  }
  return {
    previewId: value.previewId,
    token: value.token,
    port: value.port,
    initialPath,
    expiresAt: value.expiresAt,
    renewAfterMs: value.renewAfterMs,
  };
}

export function parseDevPreviewRenewArgs(input: unknown): DevPreviewRenewArgs {
  const value = asRecord(input);
  if (!value || Object.keys(value).some((key) => key !== "previewId") || !isValidDevPreviewId(value.previewId)) {
    throw new BridgeError("protocol/args-invalid", "invalid dev-preview/renew args");
  }
  return { previewId: value.previewId };
}

export function parseDevPreviewRenewValue(input: unknown): DevPreviewRenewValue {
  const value = asRecord(input);
  const invalid = () => new BridgeError("protocol/bad-frame", "invalid dev-preview/renew value");
  if (
    !value ||
    !isValidDevPreviewId(value.previewId) ||
    typeof value.expiresAt !== "number" ||
    !Number.isSafeInteger(value.expiresAt) ||
    value.expiresAt <= 0 ||
    typeof value.renewAfterMs !== "number" ||
    !Number.isSafeInteger(value.renewAfterMs) ||
    value.renewAfterMs <= 0
  ) {
    throw invalid();
  }
  return {
    previewId: value.previewId,
    expiresAt: value.expiresAt,
    renewAfterMs: value.renewAfterMs,
  };
}

export function parseDevPreviewCloseArgs(input: unknown): DevPreviewCloseArgs {
  const value = asRecord(input);
  if (!value || Object.keys(value).some((key) => key !== "previewId") || !isValidDevPreviewId(value.previewId)) {
    throw new BridgeError("protocol/args-invalid", "invalid dev-preview/close args");
  }
  return { previewId: value.previewId };
}

export function parseDevPreviewCloseValue(input: unknown): DevPreviewCloseValue {
  const value = asRecord(input);
  if (!value || typeof value.closed !== "boolean") {
    throw new BridgeError("protocol/bad-frame", "invalid dev-preview/close value");
  }
  return { closed: value.closed };
}
