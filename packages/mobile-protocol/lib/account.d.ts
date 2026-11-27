/** Shared account action constants and identifier validation. */
export declare const ACCOUNT_ACTIONS: readonly ["workspace/read", "workspace/write", "session/read", "session/write", "session/execute", "interaction/respond", "notification/read", "file/read", "file/write", "device/use"];
export type AccountAction = typeof ACCOUNT_ACTIONS[number];
/** Account IDs encode 16 random bytes as a 22-character base64url identifier. */
export declare function isAccountId(value: unknown): value is string;
