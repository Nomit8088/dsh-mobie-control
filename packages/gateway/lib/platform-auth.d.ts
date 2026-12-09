import { type ControlOperation, type OneTimeCredential, type PlatformAvatarView, type PlatformProfile, type PlatformUser } from '@dsh-mobile/protocol';
import type { ControlIntent } from './platform-control.ts';
import type { PlatformStore } from './platform-store.ts';
export { PlatformHttpError as PlatformAuthError } from './platform-common.ts';
export declare const AUTH_SCHEMA = "\n  CREATE TABLE platform_users (\n    account_id TEXT PRIMARY KEY NOT NULL,\n    username TEXT NOT NULL UNIQUE,\n    display_name TEXT NOT NULL,\n    role TEXT NOT NULL CHECK (role IN ('admin', 'user')),\n    status TEXT NOT NULL CHECK (status IN ('invited', 'active', 'disabled')),\n    account_epoch INTEGER NOT NULL CHECK (account_epoch > 0),\n    account_revision INTEGER NOT NULL DEFAULT 1 CHECK (account_revision BETWEEN 1 AND 9007199254740991),\n    password_hash TEXT,\n    created_at INTEGER NOT NULL,\n    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),\n    CHECK (status <> 'invited' OR password_hash IS NULL),\n    CHECK (status <> 'active' OR password_hash IS NOT NULL)\n  ) STRICT;\n  CREATE TABLE platform_login_sessions (\n    login_session_id TEXT PRIMARY KEY NOT NULL,\n    account_id TEXT NOT NULL REFERENCES platform_users(account_id),\n    client_type TEXT NOT NULL CHECK (client_type IN ('web', 'app')),\n    device_key_fingerprint TEXT,\n    access_token_hash TEXT NOT NULL UNIQUE,\n    refresh_token_hash TEXT UNIQUE,\n    rotation INTEGER NOT NULL CHECK (rotation > 0),\n    created_at INTEGER NOT NULL,\n    last_active_at INTEGER NOT NULL CHECK (last_active_at >= created_at),\n    access_expires_at INTEGER NOT NULL,\n    absolute_expires_at INTEGER NOT NULL CHECK (absolute_expires_at >= access_expires_at),\n    revoked_at INTEGER,\n    CHECK ((client_type = 'app') = (device_key_fingerprint IS NOT NULL)),\n    CHECK ((client_type = 'app') = (refresh_token_hash IS NOT NULL))\n  ) STRICT;\n  CREATE INDEX platform_login_by_account ON platform_login_sessions(account_id, revoked_at);\n  CREATE TABLE platform_credentials (\n    credential_id TEXT PRIMARY KEY NOT NULL,\n    account_id TEXT NOT NULL REFERENCES platform_users(account_id),\n    purpose TEXT NOT NULL CHECK (purpose IN ('activate', 'password-reset', 'local-recovery')),\n    token_hash TEXT NOT NULL UNIQUE,\n    issued_at INTEGER NOT NULL,\n    expires_at INTEGER NOT NULL CHECK (expires_at > issued_at),\n    consumed_at INTEGER,\n    invalidated_at INTEGER,\n    CHECK (consumed_at IS NULL OR invalidated_at IS NULL)\n  ) STRICT;\n  CREATE UNIQUE INDEX platform_credential_pending ON platform_credentials(account_id, purpose)\n    WHERE consumed_at IS NULL AND invalidated_at IS NULL;\n  CREATE TABLE platform_credential_requests (\n    actor_id TEXT NOT NULL REFERENCES platform_users(account_id),\n    request_id TEXT NOT NULL,\n    parameter_hash TEXT NOT NULL,\n    credential_id TEXT NOT NULL REFERENCES platform_credentials(credential_id),\n    PRIMARY KEY (actor_id, request_id)\n  ) STRICT;\n";
/** v20: one optional avatar per account, either a built-in Bot portrait or a small image data URI. */
export declare const ACCOUNT_AVATAR_SCHEMA = "\n  CREATE TABLE IF NOT EXISTS platform_account_avatars (\n    account_id TEXT PRIMARY KEY NOT NULL REFERENCES platform_users(account_id),\n    kind TEXT NOT NULL CHECK (kind IN ('preset', 'image')),\n    value TEXT NOT NULL CHECK (length(value) BETWEEN 1 AND 48000),\n    updated_at INTEGER NOT NULL\n  ) STRICT;\n";
export declare const ACCOUNT_AVATAR_TABLES: readonly ["platform_account_avatars"];
export type PlatformAccount = Omit<PlatformUser, 'passwordHash'> & {
    accountRevision: number;
};
export type CredentialPurpose = OneTimeCredential['purpose'];
export type CredentialIssue = {
    account: PlatformAccount;
    credentialId: string;
    purpose: CredentialPurpose;
    expiresAt: number;
    token: string | null;
    replayed: boolean;
};
export type PlatformPrincipal = {
    account: PlatformAccount;
    loginSessionId: string;
    clientType: 'web' | 'app';
    deviceKeyFingerprint: string | null;
    accessExpiresAt: number;
    absoluteExpiresAt: number;
    rotation: number;
};
export type WebLogin = {
    principal: PlatformPrincipal;
    accessToken: string;
    refreshToken: null;
    rotation: number;
};
export type AppLogin = {
    principal: PlatformPrincipal;
    accessToken: string;
    refreshToken: string;
    rotation: number;
};
export type VerifiedPassword = Readonly<{
    account: PlatformAccount;
}>;
export type AccountCreate = {
    username: string;
    displayName: string;
    role: PlatformAccount['role'];
    requestId: string;
};
export type AccountPatch = {
    displayName?: string;
    role?: PlatformAccount['role'];
    status?: 'active' | 'disabled';
};
export declare class PlatformAuth {
    private readonly passwords;
    private readonly refreshRetries;
    private refreshExpiryTimer;
    private hashesInFlight;
    private readonly store;
    private readonly revoke;
    private readonly accountChanged;
    private readonly displayNameChanged;
    constructor(store: PlatformStore, revoke: (loginSessionId: string, accountId: string, now: number, parentOperationId?: string) => void, accountChanged: (accountId: string, now: number, parentOperationId?: string) => void, displayNameChanged?: (accountId: string, now: number) => void);
    bootstrap(username: string, displayName?: string): CredentialIssue;
    localRecovery(username: string): CredentialIssue;
    createAccount(actor: PlatformPrincipal, input: AccountCreate): CredentialIssue;
    reinvite(actor: PlatformPrincipal, accountId: string, requestId: string): CredentialIssue;
    resetPassword(actor: PlatformPrincipal, accountId: string, requestId: string): CredentialIssue;
    completeCredential(token: string, password: string, source: string, purpose?: CredentialPurpose | readonly CredentialPurpose[]): Promise<PlatformAccount>;
    authenticate(username: string, password: string, source: string): Promise<VerifiedPassword>;
    openWeb(verified: VerifiedPassword): WebLogin;
    openApp(verified: VerifiedPassword, deviceKeyFingerprint: string): AppLogin;
    webPrincipal(token: string, touch?: boolean): PlatformPrincipal | null;
    appAccessPrincipal(token: string, deviceKeyFingerprint?: string): PlatformPrincipal | null;
    /** Lookup only. Lead verifies device proof and atomically consumes its fresh challenge before returning any tokens. */
    appRefreshPrincipal(token: string, deviceKeyFingerprint?: string): PlatformPrincipal | null;
    /** Execute synchronously inside the transaction that consumes a fresh device-proof challenge. */
    refreshApp(token: string, deviceKeyFingerprint: string, requestId: string, bodyDigest: string): AppLogin;
    logout(principal: PlatformPrincipal): void;
    selfProfile(principal: PlatformPrincipal): PlatformProfile;
    changeDisplayName(principal: PlatformPrincipal, input: unknown): PlatformProfile;
    /**
     * Reads one account avatar. Other accounts are visible only when `canView` confirms a shared relationship;
     * every other case answers `resource/not-found` so account IDs cannot be probed.
     */
    readAvatar(principal: PlatformPrincipal, input: unknown, canView: (viewerId: string, accountId: string) => boolean): PlatformAvatarView;
    changeAvatar(principal: PlatformPrincipal, input: unknown): PlatformAvatarView;
    private avatarView;
    /** Step-up for dangerous admin actions: re-verify the signed-in account's current password. */
    confirmPassword(principal: PlatformPrincipal, password: string, source: string): Promise<void>;
    changePassword(principal: PlatformPrincipal, currentPassword: string, newPassword: string, source: string): Promise<void>;
    submitUserOperation(actor: PlatformPrincipal, input: ControlIntent): ControlOperation;
    changeAccount(actor: PlatformPrincipal, accountId: string, patch: AccountPatch): PlatformAccount;
    private applyAccountPatch;
    listAccounts(actor: PlatformPrincipal): PlatformAccount[];
    private findUser;
    private findUserByName;
    private validateUser;
    private insertUser;
    private issue;
    private adminIssue;
    private replayIssue;
    private recordIssue;
    private availableCredential;
    private invalidateCredentials;
    private replacePassword;
    private open;
    private sessionById;
    private sessionByToken;
    private currentRefresh;
    private appKeyMatches;
    private liveUser;
    private currentActor;
    private assertAdmin;
    private revokeSession;
    private revokeAll;
    private retrySession;
    private rememberRetry;
    private expireRetries;
    private rateLimit;
    private derive;
    private hashPassword;
    private passwordMatches;
}
