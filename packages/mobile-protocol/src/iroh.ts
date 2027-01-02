/**
 * Cetus iroh QUIC P2P + 1-RTT channel-bound handshake (`cetus/mobile/v4`),
 * pipelined bootstrap, and in-band lease renewal contracts.
 *
 * Pure data/validators only (zero `node:*` imports) so App, Bridge, Gateway,
 * Bot Runtime, and Mac Computer Daemon share one exact contract.
 */
import {
  isPlatformBase64url,
  parseAccountContextV2,
  parsePlatformSigned,
  platformExact,
  type AccountContextV2,
  type PlatformSigned,
} from "./platform.ts";
import { platformCanonicalJson } from "./platform-sign.ts";
import { PLATFORM_REQUIRED_CAPABILITIES } from "./platform-decisions.ts";
import { platformDataSnapshot } from "./platform-data.ts";

export const IROH_ALPN_MOBILE_V4 = "cetus/mobile/v4" as const;
export const IROH_ALPN_COMPUTER_V1 = "cetus/computer/v1" as const;
export const IROH_ALPN_BOT_DSH_V1 = "cetus/bot-dsh/v1" as const;
export const IROH_CHANNEL_BINDING_LABEL = "cetus/v4/channel-binding" as const;

export const IROH_RELAY_PATH_PREFIX = "/iroh-relay" as const;
export const IROH_QAD_DEFAULT_PORT = 7842 as const;

/** Aligned keepalive / idle / grace / renewal budgets (replaces 75s idle disconnect). */
export const IROH_KEEPALIVE_INTERVAL_MS = 15_000 as const;
export const IROH_IDLE_TIMEOUT_MS = 300_000 as const;
export const IROH_BACKGROUND_GRACE_MS = 90_000 as const;
export const IROH_RENEW_LEAD_MS = 60_000 as const;

export const PLATFORM_IROH_ENDPOINTS_PATH = "/api/v1/iroh/endpoints" as const;
export const PLATFORM_IROH_ALLOW_INTERNAL_PATH = "/internal/iroh/allow" as const;

export interface IrohEndpointDescriptor {
  readonly endpointId: string;
  readonly relayUrl?: string;
  readonly directAddrs?: readonly string[];
}

export interface IrohPathInfo {
  readonly path: "direct" | "relay" | "unknown";
  readonly rttMs?: number;
  readonly remoteAddr?: string;
}

export interface IrohV4BootstrapRequest {
  readonly archivedFilter?: "hide" | "show" | "only";
  readonly includeWorkspaces?: boolean;
  readonly includeSessions?: boolean;
  readonly includePending?: boolean;
  readonly notificationCursor?: { readonly hostBootId: string; readonly seq: number };
  readonly resumeSession?: { readonly sessionId: string; readonly resumeToken?: string };
}

export interface IrohV4HostInfo {
  readonly hostId: string;
  readonly hostBootId: string;
  readonly bridgeVersion: string;
  readonly dshVersion?: string;
  readonly caps: readonly string[];
}

export interface IrohV4BootstrapPayload {
  readonly workspaces?: { readonly items: readonly unknown[]; readonly archivedSessionIds?: readonly string[] } | null;
  readonly sessions?: { readonly items: readonly unknown[] } | null;
  readonly pending?: { readonly items: readonly unknown[] } | null;
  readonly notifications?: { readonly cursor?: unknown; readonly events: readonly unknown[]; readonly reset?: boolean } | null;
  readonly resume?: { readonly sessionId: string; readonly snapshot: unknown } | null;
}

export type IrohV4RejectCode =
  | "protocol/incompatible"
  | "auth/invalid"
  | "auth/expired"
  | "permission/denied"
  | "authority/unavailable";

export type IrohV4ControlFrame =
  | {
      readonly t: "v4/hello";
      readonly authorizationSchemaVersion: 1;
      readonly bindingId: string;
      readonly capabilities: readonly string[];
      readonly lease: PlatformSigned<"business-lease">;
      readonly clientProof: string;
      readonly bootstrap?: IrohV4BootstrapRequest;
    }
  | {
      readonly t: "v4/accepted";
      readonly context: AccountContextV2;
      readonly hostProof: string;
      readonly hostInfo: IrohV4HostInfo;
      readonly expiresAt: number;
      readonly idleTimeoutMs: number;
    }
  | {
      readonly t: "v4/bootstrap";
      readonly payload: IrohV4BootstrapPayload;
    }
  | {
      readonly t: "v4/renew";
      readonly lease: PlatformSigned<"business-lease">;
      readonly clientProof: string;
    }
  | {
      readonly t: "v4/renewed";
      readonly context: AccountContextV2;
      readonly expiresAt: number;
    }
  | {
      readonly t: "v4/rejected";
      readonly code: IrohV4RejectCode;
    };

/** Standard iroh EndpointId: 32-byte Ed25519 public key encoded as 64 lowercase hex chars. */
export function isIrohEndpointId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

/** Valid custom relay URL: https:// (or loopback http:// for local tests), no creds/query/hash. */
export function isIrohRelayUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 512) return false;
  try {
    const parsed = new URL(value);
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
    if (parsed.protocol === "https:") return true;
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function isIrohDirectAddr(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 128) return false;
  // IPv4:port or [IPv6]:port
  if (/^\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}$/.test(value)) {
    const [ip, portStr] = value.split(":");
    const port = Number(portStr);
    return port >= 1 && port <= 65535 && ip.split(".").every((o) => Number(o) <= 255);
  }
  if (/^\[[0-9a-fA-F:]+\]:\d{1,5}$/.test(value)) {
    const port = Number(value.slice(value.lastIndexOf(":") + 1));
    return port >= 1 && port <= 65535;
  }
  return false;
}

export function parseIrohEndpointDescriptor(value: unknown): IrohEndpointDescriptor | null {
  try {
    const snap = platformDataSnapshot(value);
    if (!snap || typeof snap !== "object" || Array.isArray(snap)) return null;
    const rec = snap as Record<string, unknown>;
    const allowedKeys = new Set(["endpointId", "relayUrl", "directAddrs"]);
    for (const key of Object.keys(rec)) {
      if (!allowedKeys.has(key)) return null;
    }
    if (!isIrohEndpointId(rec.endpointId)) return null;
    let relayUrl: string | undefined;
    if (rec.relayUrl !== undefined) {
      if (!isIrohRelayUrl(rec.relayUrl)) return null;
      relayUrl = rec.relayUrl;
    }
    let directAddrs: string[] | undefined;
    if (rec.directAddrs !== undefined) {
      if (!Array.isArray(rec.directAddrs) || rec.directAddrs.length > 16) return null;
      if (!rec.directAddrs.every(isIrohDirectAddr)) return null;
      directAddrs = [...rec.directAddrs];
    }
    return {
      endpointId: rec.endpointId,
      ...(relayUrl !== undefined && { relayUrl }),
      ...(directAddrs !== undefined && { directAddrs }),
    };
  } catch {
    return null;
  }
}

export function deriveDefaultIrohRelayUrl(platformOrigin: string): string {
  const trimmed = platformOrigin.replace(/\/+$/, "");
  return `${trimmed}${IROH_RELAY_PATH_PREFIX}`;
}

export interface IrohV4ClientProofParams {
  readonly platformId: string;
  readonly origin: string;
  readonly hostId: string;
  readonly deviceId: string;
  readonly bindingId: string;
  readonly leaseId: string;
  readonly tlsBinding: string;
  readonly capabilities: readonly string[];
}

export function irohV4ClientProofInput(params: IrohV4ClientProofParams): string {
  return `cetus/mobile/v4/client\n${platformCanonicalJson({
    bindingId: params.bindingId,
    capabilities: [...params.capabilities],
    deviceId: params.deviceId,
    hostId: params.hostId,
    leaseId: params.leaseId,
    origin: params.origin,
    platformId: params.platformId,
    tlsBinding: params.tlsBinding,
  })}`;
}

export interface IrohV4HostProofParams {
  readonly platformId: string;
  readonly origin: string;
  readonly hostId: string;
  readonly deviceId: string;
  readonly bindingId: string;
  readonly leaseId: string;
  readonly tlsBinding: string;
  readonly policyRevision: number;
}

export function irohV4HostProofInput(params: IrohV4HostProofParams): string {
  return `cetus/mobile/v4/host\n${platformCanonicalJson({
    bindingId: params.bindingId,
    deviceId: params.deviceId,
    hostId: params.hostId,
    leaseId: params.leaseId,
    origin: params.origin,
    platformId: params.platformId,
    policyRevision: params.policyRevision,
    tlsBinding: params.tlsBinding,
  })}`;
}

export interface IrohV4RenewProofParams {
  readonly platformId: string;
  readonly origin: string;
  readonly hostId: string;
  readonly deviceId: string;
  readonly bindingId: string;
  readonly leaseId: string;
  readonly tlsBinding: string;
}

export function irohV4RenewProofInput(params: IrohV4RenewProofParams): string {
  return `cetus/mobile/v4/renew\n${platformCanonicalJson({
    bindingId: params.bindingId,
    deviceId: params.deviceId,
    hostId: params.hostId,
    leaseId: params.leaseId,
    origin: params.origin,
    platformId: params.platformId,
    tlsBinding: params.tlsBinding,
  })}`;
}

const isCapString = (v: unknown): v is string =>
  typeof v === "string" && /^[a-z][a-z0-9/-]{0,127}$/.test(v);

function parseCapabilities(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length > 128) return null;
  const out: string[] = [];
  for (const item of raw) {
    if (!isCapString(item)) return null;
    out.push(item);
  }
  if (new Set(out).size !== out.length) return null;
  return out;
}

function parseBootstrapRequest(raw: unknown): IrohV4BootstrapRequest | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const allowed = new Set([
    "archivedFilter",
    "includeWorkspaces",
    "includeSessions",
    "includePending",
    "notificationCursor",
    "resumeSession",
  ]);
  for (const k of Object.keys(rec)) {
    if (!allowed.has(k)) return null;
  }
  if (rec.archivedFilter !== undefined && !["hide", "show", "only"].includes(String(rec.archivedFilter))) return null;
  if (rec.includeWorkspaces !== undefined && typeof rec.includeWorkspaces !== "boolean") return null;
  if (rec.includeSessions !== undefined && typeof rec.includeSessions !== "boolean") return null;
  if (rec.includePending !== undefined && typeof rec.includePending !== "boolean") return null;
  if (rec.notificationCursor !== undefined) {
    if (
      !platformExact(rec.notificationCursor, {
        hostBootId: (v) => typeof v === "string" && v.length > 0 && v.length <= 128,
        seq: (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0,
      })
    ) {
      return null;
    }
  }
  if (rec.resumeSession !== undefined) {
    const rs = rec.resumeSession as Record<string, unknown>;
    if (!rs || typeof rs !== "object" || Array.isArray(rs)) return null;
    for (const k of Object.keys(rs)) {
      if (k !== "sessionId" && k !== "resumeToken") return null;
    }
    if (typeof rs.sessionId !== "string" || rs.sessionId.length === 0 || rs.sessionId.length > 512) return null;
    if (rs.resumeToken !== undefined && (typeof rs.resumeToken !== "string" || rs.resumeToken.length > 256)) return null;
  }
  return rec as IrohV4BootstrapRequest;
}

export function parseIrohV4ControlFrame(value: unknown): IrohV4ControlFrame | null {
  try {
    const snap = platformDataSnapshot(value);
    if (!snap || typeof snap !== "object" || Array.isArray(snap)) return null;
    const rec = snap as Record<string, unknown>;
    switch (rec.t) {
      case "v4/hello": {
        const keys = new Set(Object.keys(rec));
        for (const req of ["t", "authorizationSchemaVersion", "bindingId", "capabilities", "lease", "clientProof"]) {
          if (!keys.has(req)) return null;
        }
        for (const k of keys) {
          if (
            !["t", "authorizationSchemaVersion", "bindingId", "capabilities", "lease", "clientProof", "bootstrap"].includes(k)
          ) {
            return null;
          }
        }
        if (rec.authorizationSchemaVersion !== 1) return null;
        if (typeof rec.bindingId !== "string" || !/^b_[0-9a-f]{32}$/.test(rec.bindingId)) return null;
        if (!isPlatformBase64url(rec.clientProof, 64)) return null;
        const capabilities = parseCapabilities(rec.capabilities);
        if (!capabilities || !PLATFORM_REQUIRED_CAPABILITIES.every((c) => capabilities.includes(c))) return null;
        const lease = parsePlatformSigned(rec.lease);
        if (!lease || lease.purpose !== "business-lease") return null;
        let bootstrap: IrohV4BootstrapRequest | undefined;
        if (rec.bootstrap !== undefined) {
          const parsed = parseBootstrapRequest(rec.bootstrap);
          if (!parsed) return null;
          bootstrap = parsed;
        }
        return {
          t: "v4/hello",
          authorizationSchemaVersion: 1,
          bindingId: rec.bindingId,
          capabilities,
          lease,
          clientProof: rec.clientProof,
          ...(bootstrap !== undefined && { bootstrap }),
        };
      }
      case "v4/accepted": {
        if (
          !platformExact(rec, {
            t: (v) => v === "v4/accepted",
            context: () => true,
            hostProof: (v) => isPlatformBase64url(v, 64),
            hostInfo: () => true,
            expiresAt: (v) => typeof v === "number" && Number.isSafeInteger(v) && v > 0,
            idleTimeoutMs: (v) => typeof v === "number" && Number.isSafeInteger(v) && v >= 5_000 && v <= 3_600_000,
          })
        ) {
          return null;
        }
        const context = parseAccountContextV2(rec.context);
        if (!context) return null;
        const hi = rec.hostInfo as Record<string, unknown>;
        if (!hi || typeof hi !== "object" || Array.isArray(hi)) return null;
        for (const k of Object.keys(hi)) {
          if (!["hostId", "hostBootId", "bridgeVersion", "dshVersion", "caps"].includes(k)) return null;
        }
        const caps = parseCapabilities(hi.caps);
        if (
          typeof hi.hostId !== "string" ||
          !hi.hostId ||
          typeof hi.hostBootId !== "string" ||
          !hi.hostBootId ||
          typeof hi.bridgeVersion !== "string" ||
          !hi.bridgeVersion ||
          (hi.dshVersion !== undefined && typeof hi.dshVersion !== "string") ||
          !caps
        ) {
          return null;
        }
        return {
          t: "v4/accepted",
          context,
          hostProof: rec.hostProof as string,
          hostInfo: {
            hostId: hi.hostId,
            hostBootId: hi.hostBootId,
            bridgeVersion: hi.bridgeVersion,
            ...(hi.dshVersion !== undefined && { dshVersion: hi.dshVersion as string }),
            caps,
          },
          expiresAt: rec.expiresAt as number,
          idleTimeoutMs: rec.idleTimeoutMs as number,
        };
      }
      case "v4/bootstrap": {
        if (!platformExact(rec, { t: (v) => v === "v4/bootstrap", payload: (v) => Boolean(v && typeof v === "object" && !Array.isArray(v)) })) {
          return null;
        }
        return { t: "v4/bootstrap", payload: rec.payload as IrohV4BootstrapPayload };
      }
      case "v4/renew": {
        if (
          !platformExact(rec, {
            t: (v) => v === "v4/renew",
            lease: () => true,
            clientProof: (v) => isPlatformBase64url(v, 64),
          })
        ) {
          return null;
        }
        const lease = parsePlatformSigned(rec.lease);
        if (!lease || lease.purpose !== "business-lease") return null;
        return { t: "v4/renew", lease, clientProof: rec.clientProof as string };
      }
      case "v4/renewed": {
        if (
          !platformExact(rec, {
            t: (v) => v === "v4/renewed",
            context: () => true,
            expiresAt: (v) => typeof v === "number" && Number.isSafeInteger(v) && v > 0,
          })
        ) {
          return null;
        }
        const context = parseAccountContextV2(rec.context);
        if (!context) return null;
        return { t: "v4/renewed", context, expiresAt: rec.expiresAt as number };
      }
      case "v4/rejected": {
        const codes: readonly IrohV4RejectCode[] = [
          "protocol/incompatible",
          "auth/invalid",
          "auth/expired",
          "permission/denied",
          "authority/unavailable",
        ];
        if (!platformExact(rec, { t: (v) => v === "v4/rejected", code: (v) => codes.includes(v as IrohV4RejectCode) })) {
          return null;
        }
        return { t: "v4/rejected", code: rec.code as IrohV4RejectCode };
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/** Calculate recommended in-band lease renewal delay (at 75% lifetime or leadMs before expiry). */
export function computeLeaseRenewalDelayMs(now: number, issuedAt: number, expiresAt: number, leadMs = IROH_RENEW_LEAD_MS): number {
  const remaining = expiresAt - now;
  if (remaining <= 0) return 0;
  const lifetime = Math.max(0, expiresAt - issuedAt);
  const targetAt = Math.min(expiresAt - leadMs, issuedAt + Math.floor(lifetime * 0.75));
  return Math.max(5_000, targetAt - now);
}
