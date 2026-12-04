import { isPlatformBase64url, platformExact, platformInteger } from "./platform.ts";

export const BOT_CAP_OFFICE_CLI = "bot/v1/office-cli" as const;

export const FEISHU_READ_SERVICES = ["calendar", "docs"] as const;
export const WECOM_READ_SERVICES = ["doc"] as const;
export type FeishuReadService = (typeof FEISHU_READ_SERVICES)[number];
export type WecomReadService = (typeof WECOM_READ_SERVICES)[number];
export type OfficeCliConnector = "feishu" | "wecom";
export type OfficeCliService = FeishuReadService | WecomReadService;
export type BotOfficeCliAttemptState = "pending" | "connected" | "failed" | "expired" | "cancelled";

export interface BotOfficeCliContext {
  readonly feishu?: true;
  readonly wecom?: true;
}

export interface BotOfficeCliConnection {
  readonly connector: OfficeCliConnector;
  readonly label: string;
  readonly revision: number;
  readonly state: "connected" | "reauthorize";
  readonly services: readonly OfficeCliService[];
  readonly grantedServices: readonly OfficeCliService[];
}

export type BotOfficeCliChallenge =
  | { readonly kind: "url"; readonly url: string; readonly qrPngBase64?: string }
  | { readonly kind: "qr"; readonly qrPngBase64: string };

export type BotOfficeCliConnectionRequest =
  | { readonly action: "view"; readonly connector: OfficeCliConnector }
  | { readonly action: "start"; readonly connector: "feishu"; readonly services: readonly FeishuReadService[] }
  | { readonly action: "start"; readonly connector: "wecom"; readonly services: readonly WecomReadService[] }
  | { readonly action: "status" | "cancel"; readonly attemptId: string }
  | { readonly action: "grant"; readonly connector: OfficeCliConnector; readonly revision: number; readonly services: readonly OfficeCliService[] }
  | { readonly action: "disconnect"; readonly connector: OfficeCliConnector; readonly revision: number };

export type BotOfficeCliConnectionResponse =
  | { readonly action: "view" | "grant" | "disconnect"; readonly connection: BotOfficeCliConnection | null }
  | { readonly action: "start"; readonly connector: OfficeCliConnector; readonly attemptId: string; readonly expiresAt: number; readonly challenge: BotOfficeCliChallenge }
  | { readonly action: "status" | "cancel"; readonly state: BotOfficeCliAttemptState };

const FEISHU_HOSTS = new Set(["accounts.feishu.cn", "accounts.larksuite.com", "open.feishu.cn", "open.larksuite.com", "passport.feishu.cn", "passport.larksuite.com"]);

export function isFeishuVerificationUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048 || /[\s\p{Cc}\p{Cs}\\]/u.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.hash && FEISHU_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

export function isOfficeCliQrPng(value: unknown): value is string {
  return typeof value === "string" && value.length >= 32 && value.length <= 90_000
    && value.startsWith("iVBORw0KGgo") && /^[A-Za-z0-9+/]+={0,2}$/u.test(value);
}

export function isBotOfficeCliContext(value: unknown): value is BotOfficeCliContext {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  return keys.length > 0 && keys.length <= 2 && keys.every(key => (key === "feishu" || key === "wecom") && record[key] === true);
}

export function officeCliServices(connector: OfficeCliConnector): readonly OfficeCliService[] {
  return connector === "feishu" ? FEISHU_READ_SERVICES : WECOM_READ_SERVICES;
}

function isConnector(value: unknown): value is OfficeCliConnector {
  return value === "feishu" || value === "wecom";
}

function isServiceFor(connector: OfficeCliConnector, value: unknown): value is OfficeCliService {
  return officeCliServices(connector).some(service => service === value);
}

function servicesFor(connector: OfficeCliConnector, value: unknown, allowEmpty: boolean): value is readonly OfficeCliService[] {
  return Array.isArray(value) && (allowEmpty || value.length > 0) && value.length <= officeCliServices(connector).length
    && value.every(item => isServiceFor(connector, item)) && new Set(value).size === value.length;
}

const revision = (value: unknown): value is number => typeof value === "number" && platformInteger(value) && value > 0;
const attemptId = (value: unknown): value is string => isPlatformBase64url(value, 16);
const literal = <T extends string>(expected: T) => (value: unknown): value is T => value === expected;
const labelOk = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 80
  && value.trim() === value && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);

function exact<T>(value: unknown, fields: { [K in keyof T]-?: (value: unknown) => value is T[K] }): value is T {
  return platformExact(value, fields);
}

function connection(value: unknown): value is BotOfficeCliConnection | null {
  if (value === null) return true;
  if (!exact<Omit<BotOfficeCliConnection, "services" | "grantedServices"> & { services: unknown; grantedServices: unknown }>(value, {
    connector: isConnector,
    label: labelOk,
    revision,
    state: (state): state is BotOfficeCliConnection["state"] => state === "connected" || state === "reauthorize",
    services: (services): services is unknown => Array.isArray(services),
    grantedServices: (services): services is unknown => Array.isArray(services),
  })) return false;
  const services = value.services;
  const granted = value.grantedServices;
  if (!servicesFor(value.connector, services, true) || !servicesFor(value.connector, granted, true)) return false;
  return granted.every(service => services.includes(service));
}

function challengeFor(connector: OfficeCliConnector, value: unknown): value is BotOfficeCliChallenge {
  if (typeof value !== "object" || value === null) return false;
  const kind = "kind" in value ? value.kind : undefined;
  if (connector === "wecom") {
    return exact(value, { kind: literal("qr"), qrPngBase64: isOfficeCliQrPng });
  }
  if (kind !== "url") return false;
  const fields = { kind: literal("url"), url: isFeishuVerificationUrl };
  if (exact(value, fields)) return true;
  return exact(value, { ...fields, qrPngBase64: isOfficeCliQrPng });
}

const attemptState = (value: unknown): value is BotOfficeCliAttemptState =>
  value === "pending" || value === "connected" || value === "failed" || value === "expired" || value === "cancelled";

function actionOf(value: unknown): unknown {
  return typeof value === "object" && value !== null && "action" in value ? value.action : undefined;
}

export function parseBotOfficeCliConnectionRequest(value: unknown): BotOfficeCliConnectionRequest | null {
  const action = actionOf(value);
  switch (action) {
    case "view": return exact(value, { action: literal(action), connector: isConnector }) ? value : null;
    case "start": {
      if (!exact<{ action: "start"; connector: OfficeCliConnector; services: unknown }>(value, {
        action: literal(action), connector: isConnector, services: (services): services is unknown => Array.isArray(services),
      }) || !servicesFor(value.connector, value.services, false)) return null;
      return value as BotOfficeCliConnectionRequest;
    }
    case "status":
    case "cancel": return exact(value, { action: literal(action), attemptId }) ? value : null;
    case "grant": {
      if (!exact<{ action: "grant"; connector: OfficeCliConnector; revision: number; services: unknown }>(value, {
        action: literal(action), connector: isConnector, revision, services: (services): services is unknown => Array.isArray(services),
      }) || !servicesFor(value.connector, value.services, true)) return null;
      return value as BotOfficeCliConnectionRequest;
    }
    case "disconnect": return exact(value, { action: literal(action), connector: isConnector, revision }) ? value : null;
    default: return null;
  }
}

export function parseBotOfficeCliConnectionResponse(value: unknown): BotOfficeCliConnectionResponse | null {
  const action = actionOf(value);
  switch (action) {
    case "view":
    case "grant":
    case "disconnect": return exact(value, { action: literal(action), connection }) ? value : null;
    case "start": {
      if (!exact<{ action: "start"; connector: OfficeCliConnector; attemptId: string; expiresAt: number; challenge: unknown }>(value, {
        action: literal(action), connector: isConnector, attemptId, expiresAt: revision, challenge: (item): item is unknown => item !== null,
      }) || !challengeFor(value.connector, value.challenge)) return null;
      return value as BotOfficeCliConnectionResponse;
    }
    case "status":
    case "cancel": return exact(value, { action: literal(action), state: attemptState }) ? value : null;
    default: return null;
  }
}
