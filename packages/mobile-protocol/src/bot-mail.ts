import { platformExact, platformInteger } from "./platform.ts";

export const BOT_CAP_MAIL_CONNECTION = "bot/v1/mail-connection" as const;

export const BOT_MAIL_PROVIDERS = ["qq"] as const;
export type BotMailProvider = (typeof BOT_MAIL_PROVIDERS)[number];

export interface BotMailConnectionContext {
  readonly providers: readonly BotMailProvider[];
}

export interface BotMailConnection {
  readonly provider: BotMailProvider;
  readonly email: string;
  readonly revision: number;
  readonly state: "connected" | "reauthorize";
}

export type BotMailConnectionRequest =
  | { readonly action: "list" }
  | { readonly action: "view"; readonly provider: BotMailProvider }
  | {
      readonly action: "connect";
      readonly provider: BotMailProvider;
      readonly email: string;
      readonly authCode: string;
    }
  | { readonly action: "test"; readonly provider: BotMailProvider }
  | { readonly action: "disconnect"; readonly provider: BotMailProvider; readonly revision: number };

export type BotMailConnectionResponse =
  | { readonly action: "list"; readonly connections: readonly BotMailConnection[] }
  | {
      readonly action: "view" | "connect" | "test" | "disconnect";
      readonly connection: BotMailConnection | null;
    };

export function isBotMailProvider(value: unknown): value is BotMailProvider {
  return value === "qq";
}

export function isBotMailAddress(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 3 || value.length > 254) return false;
  if (value.trim() !== value || /[\s\p{Cc}\p{Cf}\p{Cs}]/u.test(value)) return false;
  const at = value.indexOf("@");
  if (at <= 0 || at !== value.lastIndexOf("@") || at === value.length - 1) return false;
  const domain = value.slice(at + 1);
  return domain.includes(".") && !domain.startsWith(".") && !domain.endsWith(".");
}

export function isBotMailAuthCode(value: unknown): value is string {
  return typeof value === "string" && value.length >= 4 && value.length <= 256 && /^[\x21-\x7e]+$/u.test(value);
}

export function isBotMailConnectionContext(value: unknown): value is BotMailConnectionContext {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  return platformExact(value, {
    providers: (items): items is readonly BotMailProvider[] =>
      Array.isArray(items)
      && items.length > 0
      && items.length <= BOT_MAIL_PROVIDERS.length
      && items.every(isBotMailProvider)
      && new Set(items).size === items.length,
  });
}

const revision = (value: unknown): value is number =>
  typeof value === "number" && platformInteger(value) && value > 0;
const literal = <T extends string>(expected: T) => (value: unknown): value is T => value === expected;
const stateOk = (value: unknown): value is BotMailConnection["state"] =>
  value === "connected" || value === "reauthorize";

function exact<T>(value: unknown, fields: { [K in keyof T]-?: (value: unknown) => value is T[K] }): value is T {
  return platformExact(value, fields);
}

function isConnection(value: unknown): value is BotMailConnection {
  return exact<BotMailConnection>(value, {
    provider: isBotMailProvider,
    email: isBotMailAddress,
    revision,
    state: stateOk,
  });
}

function isNullableConnection(value: unknown): value is BotMailConnection | null {
  return value === null || isConnection(value);
}

function actionOf(value: unknown): unknown {
  return typeof value === "object" && value !== null && "action" in value ? value.action : undefined;
}

export function parseBotMailConnectionRequest(value: unknown): BotMailConnectionRequest | null {
  const action = actionOf(value);
  switch (action) {
    case "list":
      return exact(value, { action: literal(action) }) ? value : null;
    case "view":
    case "test":
      return exact(value, { action: literal(action), provider: isBotMailProvider }) ? value : null;
    case "connect":
      return exact(value, {
        action: literal(action),
        provider: isBotMailProvider,
        email: isBotMailAddress,
        authCode: isBotMailAuthCode,
      }) ? value : null;
    case "disconnect":
      return exact(value, {
        action: literal(action),
        provider: isBotMailProvider,
        revision,
      }) ? value : null;
    default:
      return null;
  }
}

export function parseBotMailConnectionResponse(value: unknown): BotMailConnectionResponse | null {
  const action = actionOf(value);
  switch (action) {
    case "list": {
      if (!exact(value, {
        action: literal(action),
        connections: (items): items is readonly BotMailConnection[] =>
          Array.isArray(items) && items.length <= BOT_MAIL_PROVIDERS.length && items.every(isConnection),
      })) return null;
      const seen = new Set<BotMailProvider>();
      for (const item of value.connections) {
        if (seen.has(item.provider)) return null;
        seen.add(item.provider);
      }
      return value;
    }
    case "view":
    case "connect":
    case "test":
    case "disconnect":
      return exact(value, { action: literal(action), connection: isNullableConnection }) ? value : null;
    default:
      return null;
  }
}
