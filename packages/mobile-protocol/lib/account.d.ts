export declare const CAP_ACCOUNT_CONTEXT = "account/context/v1";
export declare const ACCOUNT_ACTIONS: readonly ["workspace/read", "workspace/write", "session/read", "session/write", "session/execute", "interaction/respond", "notification/read", "file/read", "file/write", "device/use"];
export type AccountAction = typeof ACCOUNT_ACTIONS[number];
export interface AccountContext {
    version: 1;
    accountId: string;
    displayName: string;
    ownerAccountId: string;
    hostId: string;
    bindingId: string;
    deviceId: string;
    role: "operator";
    scope: "instance";
    policyRevision: number;
    authEpoch: number;
    actions: AccountAction[];
}
export interface AccountOwner {
    accountId: string;
    displayName: string;
    policyRevision: number;
    initializedAt: number;
}
/** Local admin input only; the phone never chooses the instance owner. */
export interface AccountOwnerInitializeArgs {
    hostId: string;
    accountId?: string;
    displayName: string;
    confirm: true;
}
declare const EXPECTED_KEYS: readonly ["hostId", "bindingId", "deviceId", "accountId", "authEpoch"];
type ExpectedAccountContext = Partial<Pick<AccountContext, typeof EXPECTED_KEYS[number]>>;
/** Account IDs encode 16 random bytes as a 22-character base64url identifier. */
export declare function isAccountId(value: unknown): value is string;
/** Validate the authenticated scope and return a detached whitelist projection. */
export declare function parseAccountContext(value: unknown, expected?: ExpectedAccountContext): AccountContext;
export declare function parseAccountOwnerInitializeArgs(value: unknown): AccountOwnerInitializeArgs;
export declare function parseAccountOwner(value: unknown): AccountOwner;
export {};
