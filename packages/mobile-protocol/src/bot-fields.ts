/** Leaf validators shared by the Bot contracts and their optional extensions. */
import { isPlatformBase64url, platformExact, platformInteger } from "./platform.ts";

export function exact<T>(value: unknown, fields: { [K in keyof T]-?: (value: unknown) => value is T[K] }): value is T {
  return platformExact(value, fields);
}

// Dispatch before validating the action-specific shape, without evaluating a getter.
export function actionOf(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  const field = Object.getOwnPropertyDescriptor(value, "action");
  return field?.enumerable ? field.value : undefined;
}

export const ID_TOKEN_RE = /^[A-Za-z0-9._:-]{1,128}$/;
export const literal = <T extends string | number | boolean>(expected: T) => (value: unknown): value is T => value === expected;
export const bool = (value: unknown): value is boolean => typeof value === "boolean";
export const positiveInt = (value: unknown): value is number => typeof value === "number" && platformInteger(value) && value > 0;
export { positiveInt as revision };
export const attemptId = (value: unknown): value is string => isPlatformBase64url(value, 16);
export type ConnectionAttemptState = "pending" | "connected" | "failed" | "expired" | "cancelled";
export const attemptState = (value: unknown): value is ConnectionAttemptState =>
  value === "pending" || value === "connected" || value === "failed" || value === "expired" || value === "cancelled";
export const connectionState = (value: unknown): value is "connected" | "reauthorize" =>
  value === "connected" || value === "reauthorize";

export const isSha256Hex = (v: unknown): boolean => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
export const isBotReviewerKey = (v: unknown): v is string => typeof v === "string" && /^lr_[0-9a-f]{32}$/.test(v);
export const isBotReviewReference = (v: unknown): v is string => typeof v === "string" && /^local-review\/lr_[0-9a-f]{32}$/.test(v);
// Reserve both the audit namespace and bare keys, including provider-prefixed aliases.
export const isModelId = (v: unknown): boolean =>
  typeof v === "string" && v.length > 0 && v.length <= 160 && !/[\p{Cc}\p{Cs}\s]/u.test(v)
  && !/(?:^|\/)(?:local-review(?:\/|$)|lr_[0-9a-f]{32}(?:$|[/:]))/i.test(v);
