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
]);
/** Account IDs encode 16 random bytes as a 22-character base64url identifier. */
export function isAccountId(value) {
    return typeof value === "string" && /^acc_[A-Za-z0-9_-]{22}$/.test(value);
}
