/** Shared account action constants and identifier validation. */

export const ACCOUNT_ACTIONS = Object.freeze([
  "workspace/read",
  "workspace/write",
  "session/read",
  "session/write",
  "session/execute",
  "interaction/respond",
  "notification/read",
  "file/read",
  "file/write",
  "device/use",
] as const);
export type AccountAction = typeof ACCOUNT_ACTIONS[number];

/** Account IDs encode 16 random bytes as a 22-character base64url identifier. */
export function isAccountId(value: unknown): value is string {
  return typeof value === "string" && /^acc_[A-Za-z0-9_-]{22}$/.test(value);
}
