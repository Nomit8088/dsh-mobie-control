import { isPlatformBase64url, platformExact, platformInteger } from "./platform.ts";

export const BOT_CAP_GOOGLE_CONNECTION = "bot/v1/google-connection" as const;
export const BOT_GOOGLE_CALLBACK_PATH = "/oauth/google/callback" as const;
export const BOT_GOOGLE_SERVICES = ["gmail", "calendar", "drive"] as const;
export type BotGoogleService = (typeof BOT_GOOGLE_SERVICES)[number];
export type BotGoogleAttemptState = "pending" | "connected" | "failed" | "expired" | "cancelled";

export interface BotGoogleConnection {
  readonly email: string;
  readonly revision: number;
  readonly state: "connected" | "reauthorize";
  readonly services: readonly BotGoogleService[];
  readonly grantedServices: readonly BotGoogleService[];
}

export type BotGoogleConnectionRequest =
  | { readonly action: "view" }
  | { readonly action: "start"; readonly services: readonly BotGoogleService[] }
  | { readonly action: "status" | "cancel"; readonly attemptId: string }
  | { readonly action: "grant"; readonly revision: number; readonly services: readonly BotGoogleService[] }
  | { readonly action: "disconnect"; readonly revision: number };

export type BotGoogleConnectionResponse =
  | { readonly action: "view" | "grant" | "disconnect"; readonly connection: BotGoogleConnection | null }
  | { readonly action: "start"; readonly attemptId: string; readonly authorizationUrl: string; readonly expiresAt: number }
  | { readonly action: "status" | "cancel"; readonly state: BotGoogleAttemptState };

export function isBotGoogleAuthorizationUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048 || /[\s\p{Cc}\p{Cs}\\]/u.test(value)) return false;
  return /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?[^#]+$/u.test(value);
}

export function isBotGoogleService(value: unknown): value is BotGoogleService {
  return BOT_GOOGLE_SERVICES.some(service => service === value);
}

export const isConnectionSearchQuery = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= 200 && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);

const services = (value: unknown): value is readonly BotGoogleService[] =>
  Array.isArray(value) && value.length <= BOT_GOOGLE_SERVICES.length && value.every(isBotGoogleService) && new Set(value).size === value.length;
const revision = (value: unknown): value is number => typeof value === "number" && platformInteger(value) && value > 0;
function exact<T>(value: unknown, fields: { [K in keyof T]-?: (value: unknown) => value is T[K] }): value is T {
  return platformExact(value, fields);
}
const attemptId = (value: unknown): value is string => isPlatformBase64url(value, 16);
const literal = <T extends string>(expected: T) => (value: unknown): value is T => value === expected;
const connection = (value: unknown): value is BotGoogleConnection | null => value === null || (
  exact<BotGoogleConnection>(value, {
    email: (email: unknown): email is string => typeof email === "string" && email.length <= 254 && /^[^\s\p{Cc}]+@[^\s\p{Cc}]+$/u.test(email),
    revision,
    state: (state: unknown): state is BotGoogleConnection["state"] => state === "connected" || state === "reauthorize",
    services,
    grantedServices: services,
  }) && value.grantedServices.every(service => value.services.includes(service))
);
const attemptState = (value: unknown): value is BotGoogleAttemptState =>
  value === "pending" || value === "connected" || value === "failed" || value === "expired" || value === "cancelled";
const actionOf = (value: unknown): unknown => typeof value === "object" && value !== null && "action" in value ? value.action : undefined;

export function parseBotGoogleConnectionRequest(value: unknown): BotGoogleConnectionRequest | null {
  const action = actionOf(value);
  switch (action) {
    case "view": return exact(value, { action: literal(action) }) ? value : null;
    case "start": return exact(value, { action: literal(action), services }) && value.services.length ? value : null;
    case "status":
    case "cancel": return exact(value, { action: literal(action), attemptId }) ? value : null;
    case "grant": return exact(value, { action: literal(action), revision, services }) ? value : null;
    case "disconnect": return exact(value, { action: literal(action), revision }) ? value : null;
    default: return null;
  }
}

export function parseBotGoogleConnectionResponse(value: unknown): BotGoogleConnectionResponse | null {
  const action = actionOf(value);
  switch (action) {
    case "view":
    case "grant":
    case "disconnect": return exact(value, { action: literal(action), connection }) ? value : null;
    case "start": return exact(value, { action: literal(action), attemptId, authorizationUrl: isBotGoogleAuthorizationUrl, expiresAt: revision }) ? value : null;
    case "status":
    case "cancel": return exact(value, { action: literal(action), state: attemptState }) ? value : null;
    default: return null;
  }
}
