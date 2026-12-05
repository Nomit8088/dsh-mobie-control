import { isPlatformBase64url, platformExact, platformInteger } from "./platform.ts";

export const BOT_CAP_CLI_CONNECTORS = "bot/v1/cli-connectors" as const;

export const BOT_CLI_CONNECTORS = ["github", "feishu", "wecom"] as const;
export type BotCliConnector = (typeof BOT_CLI_CONNECTORS)[number];
export type BotCliAttemptState = "pending" | "connected" | "failed" | "expired" | "cancelled";

export interface BotCliConnectorsContext {
  readonly github?: true;
  readonly feishu?: true;
  readonly wecom?: true;
}

export interface BotCliConnection {
  readonly connector: BotCliConnector;
  readonly label: string;
  readonly revision: number;
  readonly state: "connected" | "reauthorize";
  readonly enabledForBot: boolean;
}

export type BotCliChallenge =
  | { readonly kind: "device_code"; readonly userCode: string; readonly verificationUrl: string }
  | { readonly kind: "url"; readonly url: string; readonly qrPngBase64?: string }
  | { readonly kind: "qr"; readonly qrPngBase64: string };

export type BotCliConnectionRequest =
  | { readonly action: "list" }
  | { readonly action: "view"; readonly connector: BotCliConnector }
  | { readonly action: "start"; readonly connector: BotCliConnector }
  | { readonly action: "token"; readonly connector: "github"; readonly token: string }
  | { readonly action: "status" | "cancel"; readonly attemptId: string }
  | { readonly action: "toggle"; readonly connector: BotCliConnector; readonly revision: number; readonly enabled: boolean }
  | { readonly action: "disconnect"; readonly connector: BotCliConnector; readonly revision: number };

export type BotCliConnectionResponse =
  | { readonly action: "list"; readonly connections: readonly BotCliConnection[] }
  | { readonly action: "view" | "token" | "toggle" | "disconnect"; readonly connection: BotCliConnection | null }
  | { readonly action: "start"; readonly connector: BotCliConnector; readonly attemptId: string; readonly expiresAt: number; readonly challenge: BotCliChallenge }
  | { readonly action: "status" | "cancel"; readonly state: BotCliAttemptState };

const FEISHU_HOSTS = new Set([
  "accounts.feishu.cn",
  "accounts.larksuite.com",
  "open.feishu.cn",
  "open.larksuite.com",
  "passport.feishu.cn",
  "passport.larksuite.com",
]);

export function isBotCliConnector(value: unknown): value is BotCliConnector {
  return value === "github" || value === "feishu" || value === "wecom";
}

export function isGitHubDeviceVerificationUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 512 || /[\s\p{Cc}\p{Cs}\\]/u.test(value)) return false;
  try {
    const url = new URL(value);
    return url.origin === "https://github.com" && url.pathname === "/login/device"
      && !url.username && !url.password && !url.hash && url.href === value;
  } catch {
    return false;
  }
}

export function isGitHubDeviceUserCode(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9]{3,8}-[A-Za-z0-9]{3,8}$/u.test(value);
}

export function isFeishuVerificationUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048 || /[\s\p{Cc}\p{Cs}\\]/u.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.hash && FEISHU_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

export function isCliQrPng(value: unknown): value is string {
  return typeof value === "string" && value.length >= 32 && value.length <= 90_000
    && value.startsWith("iVBORw0KGgo") && /^[A-Za-z0-9+/]+={0,2}$/u.test(value);
}

export function isBotCliConnectorsContext(value: unknown): value is BotCliConnectorsContext {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  return keys.length > 0 && keys.length <= BOT_CLI_CONNECTORS.length
    && keys.every(key => isBotCliConnector(key) && record[key] === true);
}

const revision = (value: unknown): value is number => typeof value === "number" && platformInteger(value) && value > 0;
const attemptId = (value: unknown): value is string => isPlatformBase64url(value, 16);
const literal = <T extends string>(expected: T) => (value: unknown): value is T => value === expected;
const bool = (value: unknown): value is boolean => typeof value === "boolean";
const labelOk = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 80
  && value.trim() === value && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
const tokenOk = (value: unknown): value is string => typeof value === "string" && value.length >= 10 && value.length <= 512
  && /^[\x21-\x7e]+$/u.test(value);

function exact<T>(value: unknown, fields: { [K in keyof T]-?: (value: unknown) => value is T[K] }): value is T {
  return platformExact(value, fields);
}

function connection(value: unknown): value is BotCliConnection {
  return exact<BotCliConnection>(value, {
    connector: isBotCliConnector,
    label: labelOk,
    revision,
    state: (state): state is BotCliConnection["state"] => state === "connected" || state === "reauthorize",
    enabledForBot: bool,
  });
}

function nullableConnection(value: unknown): value is BotCliConnection | null {
  return value === null || connection(value);
}

function challengeFor(connector: BotCliConnector, value: unknown): value is BotCliChallenge {
  if (typeof value !== "object" || value === null) return false;
  if (connector === "github") {
    return exact(value, {
      kind: literal("device_code"),
      userCode: isGitHubDeviceUserCode,
      verificationUrl: isGitHubDeviceVerificationUrl,
    });
  }
  if (connector === "wecom") {
    return exact(value, { kind: literal("qr"), qrPngBase64: isCliQrPng });
  }
  const fields = { kind: literal("url"), url: isFeishuVerificationUrl };
  if (exact(value, fields)) return true;
  return exact(value, { ...fields, qrPngBase64: isCliQrPng });
}

const attemptState = (value: unknown): value is BotCliAttemptState =>
  value === "pending" || value === "connected" || value === "failed" || value === "expired" || value === "cancelled";

function actionOf(value: unknown): unknown {
  return typeof value === "object" && value !== null && "action" in value ? value.action : undefined;
}

export function parseBotCliConnectionRequest(value: unknown): BotCliConnectionRequest | null {
  const action = actionOf(value);
  switch (action) {
    case "list": return exact(value, { action: literal(action) }) ? value : null;
    case "view":
    case "start": return exact(value, { action: literal(action), connector: isBotCliConnector }) ? value : null;
    case "token": return exact(value, { action: literal(action), connector: literal("github"), token: tokenOk }) ? value : null;
    case "status":
    case "cancel": return exact(value, { action: literal(action), attemptId }) ? value : null;
    case "toggle": return exact(value, { action: literal(action), connector: isBotCliConnector, revision, enabled: bool }) ? value : null;
    case "disconnect": return exact(value, { action: literal(action), connector: isBotCliConnector, revision }) ? value : null;
    default: return null;
  }
}

export function parseBotCliConnectionResponse(value: unknown): BotCliConnectionResponse | null {
  const action = actionOf(value);
  switch (action) {
    case "list":
      return exact<{ action: "list"; connections: readonly BotCliConnection[] }>(value, {
        action: literal(action),
        connections: (items): items is readonly BotCliConnection[] =>
          Array.isArray(items) && items.length <= BOT_CLI_CONNECTORS.length && items.every(connection)
          && new Set(items.map(item => item.connector)).size === items.length,
      }) ? value : null;
    case "view":
    case "token":
    case "toggle":
    case "disconnect":
      return exact(value, { action: literal(action), connection: nullableConnection }) ? value : null;
    case "start":
      if (!exact<{ action: "start"; connector: BotCliConnector; attemptId: string; expiresAt: number; challenge: unknown }>(value, {
        action: literal(action),
        connector: isBotCliConnector,
        attemptId,
        expiresAt: revision,
        challenge: (item): item is unknown => item !== null,
      }) || !challengeFor(value.connector, value.challenge)) return null;
      return value as BotCliConnectionResponse;
    case "status":
    case "cancel":
      return exact(value, { action: literal(action), state: attemptState }) ? value : null;
    default:
      return null;
  }
}
