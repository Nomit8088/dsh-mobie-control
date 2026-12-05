import { isPlatformBase64url, platformExact, platformInteger } from "./platform.ts";

export const BOT_CAP_MCP_CONNECTIONS = "bot/v1/mcp-connections" as const;
export const BOT_MCP_OAUTH_CALLBACK_PATH = "/oauth/mcp/callback" as const;
export const BOT_MCP_CLIENT_METADATA_PATH = "/oauth/mcp/client-metadata.json" as const;
export const BOT_MCP_MAX_SERVERS = 16;
export const BOT_MCP_MAX_HEADERS = 16;
export const BOT_MCP_MAX_TOOL_NAMES = 64;

export const BOT_MCP_AUTH_MODES = ["none", "bearer", "headers", "oauth"] as const;
export type BotMcpAuthMode = (typeof BOT_MCP_AUTH_MODES)[number];
export type BotMcpConnectionState = "ready" | "needs_auth" | "reauthorize" | "error";
export type BotMcpAttemptState = "pending" | "connected" | "failed" | "expired" | "cancelled";

export interface BotMcpConnectionsContext {
  readonly enabled: true;
  readonly oauthEnabled: boolean;
  readonly maxServers: number;
}

export interface BotMcpHeaderEntry {
  readonly name: string;
  readonly value: string;
}

export interface BotMcpServer {
  readonly serverId: string;
  readonly name: string;
  readonly url: string;
  readonly authMode: BotMcpAuthMode;
  readonly revision: number;
  readonly state: BotMcpConnectionState;
  readonly enabledForBot: boolean;
  readonly toolCount: number | null;
  readonly toolNames?: readonly string[];
  readonly lastError?: string;
  readonly hasOAuthClientConfig?: boolean;
  readonly headerNames?: readonly string[];
}

export interface BotMcpServerMutationFields {
  readonly name: string;
  readonly url: string;
  readonly authMode: BotMcpAuthMode;
  readonly bearerToken?: string;
  readonly headers?: readonly BotMcpHeaderEntry[];
  readonly oauthClientId?: string;
  readonly oauthClientSecret?: string;
  readonly oauthScope?: string;
}

export type BotMcpConnectionRequest =
  | { readonly action: "list" }
  | ({ readonly action: "create" } & BotMcpServerMutationFields)
  | ({
      readonly action: "update";
      readonly serverId: string;
      readonly revision: number;
    } & Partial<BotMcpServerMutationFields>)
  | { readonly action: "oauth_start"; readonly serverId: string; readonly revision: number }
  | { readonly action: "oauth_status" | "oauth_cancel"; readonly attemptId: string }
  | { readonly action: "test"; readonly serverId: string }
  | { readonly action: "toggle"; readonly serverId: string; readonly revision: number; readonly enabled: boolean }
  | { readonly action: "delete"; readonly serverId: string; readonly revision: number };

export type BotMcpConnectionResponse =
  | { readonly action: "list"; readonly servers: readonly BotMcpServer[] }
  | { readonly action: "create" | "update" | "test" | "toggle"; readonly server: BotMcpServer }
  | { readonly action: "delete"; readonly serverId: string }
  | {
      readonly action: "oauth_start";
      readonly serverId: string;
      readonly attemptId: string;
      readonly authorizationUrl: string;
      readonly expiresAt: number;
    }
  | { readonly action: "oauth_status" | "oauth_cancel"; readonly state: BotMcpAttemptState };

const FORBIDDEN_HEADER_NAMES = new Set(["host", "connection", "content-length", "transfer-encoding", "upgrade", "te"]);

export function isBotMcpServerId(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("mcp_") && isPlatformBase64url(value.slice(4), 16);
}

export function isBotMcpAuthMode(value: unknown): value is BotMcpAuthMode {
  return value === "none" || value === "bearer" || value === "headers" || value === "oauth";
}

export function isBotMcpServerUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 10 || value.length > 2048 || /[\s\p{Cc}\p{Cs}\\]/u.test(value)) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return false;
    if (url.username !== "" || url.password !== "" || url.hash !== "") return false;
    const host = url.hostname.toLowerCase();
    if (!host || host === "localhost" || host.endsWith(".localhost")) return false;
    return true;
  } catch {
    return false;
  }
}

export function isBotMcpAuthorizationUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 10 || value.length > 4096 || /[\s\p{Cc}\p{Cs}\\]/u.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.username === "" && url.password === "" && url.hash === "";
  } catch {
    return false;
  }
}

export function isBotMcpConnectionsContext(value: unknown): value is BotMcpConnectionsContext {
  return platformExact(value, {
    enabled: (item): item is true => item === true,
    oauthEnabled: (item): item is boolean => typeof item === "boolean",
    maxServers: (item): item is number => typeof item === "number" && platformInteger(item) && item > 0 && item <= BOT_MCP_MAX_SERVERS,
  });
}

const revision = (value: unknown): value is number => typeof value === "number" && platformInteger(value) && value > 0;
const attemptId = (value: unknown): value is string => isPlatformBase64url(value, 16);
const literal = <T extends string>(expected: T) => (value: unknown): value is T => value === expected;
const bool = (value: unknown): value is boolean => typeof value === "boolean";
const nameOk = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0
  && value.trim() === value && [...value].length <= 64 && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
const secretOk = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 4096
  && !/[\r\n\0]/u.test(value);
const scopeOk = (value: unknown): value is string => typeof value === "string" && value.length <= 1024
  && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
const headerNameOk = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 128
  && /^[A-Za-z0-9-]+$/u.test(value) && !FORBIDDEN_HEADER_NAMES.has(value.toLowerCase());
const headerValueOk = (value: unknown): value is string => typeof value === "string" && value.length <= 4096
  && !/[\r\n\0]/u.test(value);
const toolNameOk = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 128
  && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
const lastErrorOk = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 300
  && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
const stateOk = (value: unknown): value is BotMcpConnectionState =>
  value === "ready" || value === "needs_auth" || value === "reauthorize" || value === "error";
const attemptState = (value: unknown): value is BotMcpAttemptState =>
  value === "pending" || value === "connected" || value === "failed" || value === "expired" || value === "cancelled";

function isHeaderEntry(value: unknown): value is BotMcpHeaderEntry {
  return platformExact(value, { name: headerNameOk, value: headerValueOk });
}

function isHeadersList(value: unknown): value is readonly BotMcpHeaderEntry[] {
  if (!Array.isArray(value) || value.length > BOT_MCP_MAX_HEADERS) return false;
  const seen = new Set<string>();
  for (const item of value) {
    if (!isHeaderEntry(item)) return false;
    const lower = item.name.toLowerCase();
    if (seen.has(lower)) return false;
    seen.add(lower);
  }
  return true;
}

function isServer(value: unknown): value is BotMcpServer {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const { toolNames, lastError, hasOAuthClientConfig, headerNames, ...rest } = record;
  if (!platformExact(rest, {
    serverId: isBotMcpServerId,
    name: nameOk,
    url: isBotMcpServerUrl,
    authMode: isBotMcpAuthMode,
    revision,
    state: stateOk,
    enabledForBot: bool,
    toolCount: (item): item is number | null => item === null || (typeof item === "number" && platformInteger(item) && item >= 0 && item <= 1024),
  })) return false;
  if (Object.hasOwn(record, "toolNames") && (!Array.isArray(toolNames) || toolNames.length > BOT_MCP_MAX_TOOL_NAMES || !toolNames.every(toolNameOk))) {
    return false;
  }
  if (Object.hasOwn(record, "lastError") && !lastErrorOk(lastError)) return false;
  if (Object.hasOwn(record, "hasOAuthClientConfig") && typeof hasOAuthClientConfig !== "boolean") return false;
  if (Object.hasOwn(record, "headerNames") && (!Array.isArray(headerNames) || headerNames.length > BOT_MCP_MAX_HEADERS || !headerNames.every(headerNameOk))) {
    return false;
  }
  return true;
}

function checkMutationOptionals(record: Record<string, unknown>, allowedKeys: ReadonlySet<string>): boolean {
  for (const key of Object.keys(record)) {
    if (!allowedKeys.has(key)) return false;
  }
  if (record.bearerToken !== undefined && !secretOk(record.bearerToken)) return false;
  if (record.headers !== undefined && !isHeadersList(record.headers)) return false;
  if (record.oauthClientId !== undefined && !secretOk(record.oauthClientId)) return false;
  if (record.oauthClientSecret !== undefined && !secretOk(record.oauthClientSecret)) return false;
  if (record.oauthScope !== undefined && !scopeOk(record.oauthScope)) return false;
  return true;
}

const CREATE_KEYS = new Set(["action", "name", "url", "authMode", "bearerToken", "headers", "oauthClientId", "oauthClientSecret", "oauthScope"]);
const UPDATE_KEYS = new Set(["action", "serverId", "revision", "name", "url", "authMode", "bearerToken", "headers", "oauthClientId", "oauthClientSecret", "oauthScope"]);

function actionOf(value: unknown): unknown {
  return typeof value === "object" && value !== null && "action" in value ? value.action : undefined;
}

export function parseBotMcpConnectionRequest(value: unknown): BotMcpConnectionRequest | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const action = actionOf(value);
  switch (action) {
    case "list":
      return platformExact(value, { action: literal(action) }) ? (value as BotMcpConnectionRequest) : null;
    case "create":
      if (!checkMutationOptionals(record, CREATE_KEYS)) return null;
      if (!nameOk(record.name) || !isBotMcpServerUrl(record.url) || !isBotMcpAuthMode(record.authMode)) return null;
      if (record.authMode === "bearer" && record.bearerToken === undefined) return null;
      if (record.authMode === "headers" && (!Array.isArray(record.headers) || record.headers.length === 0)) return null;
      return value as BotMcpConnectionRequest;
    case "update":
      if (!checkMutationOptionals(record, UPDATE_KEYS)) return null;
      if (!isBotMcpServerId(record.serverId) || !revision(record.revision)) return null;
      if (record.name !== undefined && !nameOk(record.name)) return null;
      if (record.url !== undefined && !isBotMcpServerUrl(record.url)) return null;
      if (record.authMode !== undefined && !isBotMcpAuthMode(record.authMode)) return null;
      return value as BotMcpConnectionRequest;
    case "oauth_start":
      return platformExact(value, { action: literal(action), serverId: isBotMcpServerId, revision }) ? (value as BotMcpConnectionRequest) : null;
    case "oauth_status":
    case "oauth_cancel":
      return platformExact(value, { action: literal(action), attemptId }) ? (value as BotMcpConnectionRequest) : null;
    case "test":
      return platformExact(value, { action: literal(action), serverId: isBotMcpServerId }) ? (value as BotMcpConnectionRequest) : null;
    case "toggle":
      return platformExact(value, { action: literal(action), serverId: isBotMcpServerId, revision, enabled: bool })
        ? (value as BotMcpConnectionRequest)
        : null;
    case "delete":
      return platformExact(value, { action: literal(action), serverId: isBotMcpServerId, revision }) ? (value as BotMcpConnectionRequest) : null;
    default:
      return null;
  }
}

export function parseBotMcpConnectionResponse(value: unknown): BotMcpConnectionResponse | null {
  const action = actionOf(value);
  switch (action) {
    case "list":
      return platformExact(value, {
        action: literal(action),
        servers: (items): items is readonly BotMcpServer[] =>
          Array.isArray(items) && items.length <= BOT_MCP_MAX_SERVERS && items.every(isServer)
          && new Set(items.map(item => item.serverId)).size === items.length,
      }) ? (value as BotMcpConnectionResponse) : null;
    case "create":
    case "update":
    case "test":
    case "toggle":
      return platformExact(value, { action: literal(action), server: isServer }) ? (value as BotMcpConnectionResponse) : null;
    case "delete":
      return platformExact(value, { action: literal(action), serverId: isBotMcpServerId }) ? (value as BotMcpConnectionResponse) : null;
    case "oauth_start":
      return platformExact(value, {
        action: literal(action),
        serverId: isBotMcpServerId,
        attemptId,
        authorizationUrl: isBotMcpAuthorizationUrl,
        expiresAt: revision,
      }) ? (value as BotMcpConnectionResponse) : null;
    case "oauth_status":
    case "oauth_cancel":
      return platformExact(value, { action: literal(action), state: attemptState }) ? (value as BotMcpConnectionResponse) : null;
    default:
      return null;
  }
}
