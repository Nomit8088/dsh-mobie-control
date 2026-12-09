import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  decideControlAdmission, isPlatformBase64url, isPlatformPassword, isPlatformProfileUsername,
  parseControlOperation, parsePlatformAccountAvatarRequest, parsePlatformAvatarRequest, parsePlatformProfileNameRequest, parsePlatformUser,
  platformCanonicalJson, platformExact, platformInteger, PLATFORM_APP_ABSOLUTE_MS, PLATFORM_APP_ACCESS_MS,
  PLATFORM_REFRESH_RETRY_MS, PLATFORM_WEB_ABSOLUTE_MS, PLATFORM_WEB_IDLE_MS,
  type ControlOperation, type OneTimeCredential, type PlatformAvatar, type PlatformAvatarView, type PlatformProfile, type PlatformUser,
} from '@dsh-mobile/protocol';
import { platformId, PlatformHttpError, requirePlatform, sha256 } from './platform-common.ts';
import type { ControlIntent } from './platform-control.ts';
import type { PlatformStore } from './platform-store.ts';

export { PlatformHttpError as PlatformAuthError } from './platform-common.ts';

export const AUTH_SCHEMA = `
  CREATE TABLE platform_users (
    account_id TEXT PRIMARY KEY NOT NULL,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'user')),
    status TEXT NOT NULL CHECK (status IN ('invited', 'active', 'disabled')),
    account_epoch INTEGER NOT NULL CHECK (account_epoch > 0),
    account_revision INTEGER NOT NULL DEFAULT 1 CHECK (account_revision BETWEEN 1 AND 9007199254740991),
    password_hash TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
    CHECK (status <> 'invited' OR password_hash IS NULL),
    CHECK (status <> 'active' OR password_hash IS NOT NULL)
  ) STRICT;
  CREATE TABLE platform_login_sessions (
    login_session_id TEXT PRIMARY KEY NOT NULL,
    account_id TEXT NOT NULL REFERENCES platform_users(account_id),
    client_type TEXT NOT NULL CHECK (client_type IN ('web', 'app')),
    device_key_fingerprint TEXT,
    access_token_hash TEXT NOT NULL UNIQUE,
    refresh_token_hash TEXT UNIQUE,
    rotation INTEGER NOT NULL CHECK (rotation > 0),
    created_at INTEGER NOT NULL,
    last_active_at INTEGER NOT NULL CHECK (last_active_at >= created_at),
    access_expires_at INTEGER NOT NULL,
    absolute_expires_at INTEGER NOT NULL CHECK (absolute_expires_at >= access_expires_at),
    revoked_at INTEGER,
    CHECK ((client_type = 'app') = (device_key_fingerprint IS NOT NULL)),
    CHECK ((client_type = 'app') = (refresh_token_hash IS NOT NULL))
  ) STRICT;
  CREATE INDEX platform_login_by_account ON platform_login_sessions(account_id, revoked_at);
  CREATE TABLE platform_credentials (
    credential_id TEXT PRIMARY KEY NOT NULL,
    account_id TEXT NOT NULL REFERENCES platform_users(account_id),
    purpose TEXT NOT NULL CHECK (purpose IN ('activate', 'password-reset', 'local-recovery')),
    token_hash TEXT NOT NULL UNIQUE,
    issued_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL CHECK (expires_at > issued_at),
    consumed_at INTEGER,
    invalidated_at INTEGER,
    CHECK (consumed_at IS NULL OR invalidated_at IS NULL)
  ) STRICT;
  CREATE UNIQUE INDEX platform_credential_pending ON platform_credentials(account_id, purpose)
    WHERE consumed_at IS NULL AND invalidated_at IS NULL;
  CREATE TABLE platform_credential_requests (
    actor_id TEXT NOT NULL REFERENCES platform_users(account_id),
    request_id TEXT NOT NULL,
    parameter_hash TEXT NOT NULL,
    credential_id TEXT NOT NULL REFERENCES platform_credentials(credential_id),
    PRIMARY KEY (actor_id, request_id)
  ) STRICT;
`;

/** v20: one optional avatar per account, either a built-in Bot portrait or a small image data URI. */
export const ACCOUNT_AVATAR_SCHEMA = `
  CREATE TABLE IF NOT EXISTS platform_account_avatars (
    account_id TEXT PRIMARY KEY NOT NULL REFERENCES platform_users(account_id),
    kind TEXT NOT NULL CHECK (kind IN ('preset', 'image')),
    value TEXT NOT NULL CHECK (length(value) BETWEEN 1 AND 48000),
    updated_at INTEGER NOT NULL
  ) STRICT;
`;
export const ACCOUNT_AVATAR_TABLES = ['platform_account_avatars'] as const;

export type PlatformAccount = Omit<PlatformUser, 'passwordHash'> & { accountRevision: number };
export type CredentialPurpose = OneTimeCredential['purpose'];
export type CredentialIssue = {
  account: PlatformAccount; credentialId: string; purpose: CredentialPurpose; expiresAt: number;
  token: string | null; replayed: boolean;
};
export type PlatformPrincipal = {
  account: PlatformAccount; loginSessionId: string; clientType: 'web' | 'app';
  deviceKeyFingerprint: string | null; accessExpiresAt: number; absoluteExpiresAt: number; rotation: number;
};
export type WebLogin = { principal: PlatformPrincipal; accessToken: string; refreshToken: null; rotation: number };
export type AppLogin = { principal: PlatformPrincipal; accessToken: string; refreshToken: string; rotation: number };
export type VerifiedPassword = Readonly<{ account: PlatformAccount }>;
export type AccountCreate = { username: string; displayName: string; role: PlatformAccount['role']; requestId: string };
export type AccountPatch = { displayName?: string; role?: PlatformAccount['role']; status?: 'active' | 'disabled' };

type UserRow = {
  account_id: string; username: string; display_name: string; role: PlatformUser['role']; status: PlatformUser['status'];
  account_epoch: number; account_revision: number; password_hash: string | null; created_at: number; updated_at: number;
};
type SessionRow = {
  login_session_id: string; account_id: string; client_type: PlatformPrincipal['clientType'];
  device_key_fingerprint: string | null; access_token_hash: string; refresh_token_hash: string | null;
  rotation: number; created_at: number; last_active_at: number; access_expires_at: number;
  absolute_expires_at: number; revoked_at: number | null;
};
type CredentialRow = {
  credential_id: string; account_id: string; purpose: CredentialPurpose; expires_at: number;
  consumed_at: number | null; invalidated_at: number | null;
};
type RefreshRetry = {
  requestId: string; bodyDigest: string; expiresAt: number; monotonicDeadline: number; sessionId: string; accountId: string;
  fingerprint: string; reply: AppLogin; accessHash: string; refreshHash: string;
};
const CHECK_DIGEST = /^[a-f0-9]{64}$/;
const REQUEST_ID = /^[a-zA-Z0-9._:-]{1,128}$/;
const PHC_PREFIX = '$argon2id$v=19$m=65536,t=3,p=1$';
const DUMMY_SALT = randomBytes(16);
const DUMMY_TAG = randomBytes(32);
const MAX_HASHES_IN_FLIGHT = 2;
const ATTEMPT_WINDOW_MS = 5 * 60_000;
const MAX_REFRESH_REPLIES = 512;
const INITIAL_PAYLOAD_HASH = '0'.repeat(64);
const LOCAL_ACTOR = 'local';

function secret(): string { return randomBytes(32).toString('base64url'); }

function digestToken(token: string): string | null {
  return isPlatformBase64url(token, 32) ? sha256(token) : null;
}

function base64(value: Buffer): string { return value.toString('base64').replace(/=+$/, ''); }

function parsePasswordHash(hash: string): { salt: Buffer; tag: Buffer } {
  const fields = hash.slice(PHC_PREFIX.length).split('$');
  const salt = Buffer.from(fields[0] ?? '', 'base64');
  const tag = Buffer.from(fields[1] ?? '', 'base64');
  if (!hash.startsWith(PHC_PREFIX) || salt.length !== 16 || tag.length !== 32
    || `${PHC_PREFIX}${base64(salt)}$${base64(tag)}` !== hash) throw new Error('Invalid stored platform password hash');
  return { salt, tag };
}

function accountView(user: UserRow): PlatformAccount {
  return {
    schemaVersion: 1, accountId: user.account_id, username: user.username, displayName: user.display_name,
    role: user.role, status: user.status, accountEpoch: user.account_epoch, accountRevision: user.account_revision,
    createdAt: user.created_at, updatedAt: user.updated_at,
  };
}

function profileView(account: PlatformAccount): PlatformProfile {
  const { accountEpoch, ...profile } = account;
  return profile;
}

function principalView(user: UserRow, session: SessionRow): PlatformPrincipal {
  return {
    account: accountView(user), loginSessionId: session.login_session_id, clientType: session.client_type,
    deviceKeyFingerprint: session.device_key_fingerprint, accessExpiresAt: session.access_expires_at,
    absoluteExpiresAt: session.absolute_expires_at, rotation: session.rotation,
  };
}

export class PlatformAuth {
  private readonly passwords = new WeakMap<VerifiedPassword, { accountId: string; epoch: number; hash: string }>();
  private readonly refreshRetries = new Map<string, RefreshRetry>();
  private refreshExpiryTimer: ReturnType<typeof setTimeout> | undefined;
  private hashesInFlight = 0;
  private readonly store: PlatformStore;
  private readonly revoke: (loginSessionId: string, accountId: string, now: number, parentOperationId?: string) => void;
  private readonly accountChanged: (accountId: string, now: number, parentOperationId?: string) => void;
  private readonly displayNameChanged: (accountId: string, now: number) => void;

  constructor(
    store: PlatformStore,
    revoke: (loginSessionId: string, accountId: string, now: number, parentOperationId?: string) => void,
    accountChanged: (accountId: string, now: number, parentOperationId?: string) => void,
    displayNameChanged: (accountId: string, now: number) => void = () => {},
  ) {
    this.store = store;
    this.revoke = revoke;
    this.accountChanged = accountChanged;
    this.displayNameChanged = displayNameChanged;
  }

  bootstrap(username: string, displayName = username): CredentialIssue {
    return this.store.transaction(now => {
      requirePlatform(!this.store.db.prepare('SELECT 1 FROM platform_users LIMIT 1').get(), 'operation/conflict');
      const user = this.insertUser(username, displayName, 'admin', now);
      return this.issue(user, 'activate', now, LOCAL_ACTOR, 'account.bootstrap');
    });
  }

  localRecovery(username: string): CredentialIssue {
    return this.store.transaction(now => {
      const user = this.findUserByName(username);
      requirePlatform(user?.role === 'admin' && user.status !== 'disabled', 'resource/not-found');
      return this.issue(user, user.status === 'invited' ? 'activate' : 'local-recovery', now, LOCAL_ACTOR, 'account.local-recovery');
    });
  }

  createAccount(actor: PlatformPrincipal, input: AccountCreate): CredentialIssue {
    return this.store.transaction(now => {
      this.assertAdmin(actor, now);
      const replay = this.replayIssue(actor.account.accountId, input.requestId,
        ['create', input.username, input.displayName, input.role]);
      if (replay.issue) return replay.issue;
      const user = this.insertUser(input.username, input.displayName, input.role, now);
      const issue = this.issue(user, 'activate', now, actor.account.accountId, 'account.create');
      this.recordIssue(actor.account.accountId, input.requestId, replay.hash, issue.credentialId);
      return issue;
    });
  }

  reinvite(actor: PlatformPrincipal, accountId: string, requestId: string): CredentialIssue {
    return this.adminIssue(actor, accountId, requestId, 'activate');
  }

  resetPassword(actor: PlatformPrincipal, accountId: string, requestId: string): CredentialIssue {
    return this.adminIssue(actor, accountId, requestId, 'password-reset');
  }

  async completeCredential(
    token: string, password: string, source: string, purpose?: CredentialPurpose | readonly CredentialPurpose[],
  ): Promise<PlatformAccount> {
    const digest = digestToken(token);
    this.rateLimit('credential', source, digest, 30, 5);
    requirePlatform(isPlatformPassword(password));
    requirePlatform(digest, 'auth/invalid');
    this.store.transaction(now => this.availableCredential(digest, now, purpose));
    const hash = await this.hashPassword(password);
    return this.store.transaction(now => {
      const { user, credential } = this.availableCredential(digest, now, purpose);
      this.store.db.prepare('UPDATE platform_credentials SET consumed_at = ? WHERE credential_id = ?')
        .run(now, credential.credential_id);
      const actor = credential.purpose === 'local-recovery' ? LOCAL_ACTOR : user.account_id;
      return this.replacePassword(user, hash, now, actor, `credential.${credential.purpose}.consumed`);
    });
  }

  async authenticate(username: string, password: string, source: string): Promise<VerifiedPassword> {
    const name = isPlatformProfileUsername(username) ? username : null;
    this.rateLimit('login', source, name, 30, 8);
    requirePlatform(isPlatformPassword(password), 'auth/invalid');
    const user = name ? this.findUserByName(name) : undefined;
    const storedHash = user?.status === 'active' ? user.password_hash : null;
    const matches = await this.passwordMatches(password, storedHash);
    requirePlatform(matches && user && storedHash, 'auth/invalid');
    const ticket: VerifiedPassword = { account: accountView(user) };
    this.passwords.set(ticket, { accountId: user.account_id, epoch: user.account_epoch, hash: storedHash });
    return ticket;
  }

  openWeb(verified: VerifiedPassword): WebLogin {
    return this.store.transaction(now => {
      const login = this.open(verified, now, null, null);
      return { ...login, refreshToken: null };
    });
  }

  openApp(verified: VerifiedPassword, deviceKeyFingerprint: string): AppLogin {
    requirePlatform(typeof deviceKeyFingerprint === 'string' && CHECK_DIGEST.test(deviceKeyFingerprint));
    return this.store.transaction(now => {
      const refreshToken = secret();
      const login = this.open(verified, now, deviceKeyFingerprint, refreshToken);
      return { ...login, refreshToken };
    });
  }

  webPrincipal(token: string, touch = true): PlatformPrincipal | null {
    return this.store.transaction(now => {
      const session = this.sessionByToken(token, 'access_token_hash');
      if (!session || session.client_type !== 'web') return null;
      const user = this.liveUser(session, now, true);
      if (!user) return null;
      if (touch && session.last_active_at < now) {
        session.last_active_at = now;
        session.access_expires_at = Math.min(now + PLATFORM_WEB_IDLE_MS, session.absolute_expires_at);
        this.store.db.prepare('UPDATE platform_login_sessions SET last_active_at = ?, access_expires_at = ? WHERE login_session_id = ?')
          .run(now, session.access_expires_at, session.login_session_id);
      }
      return principalView(user, session);
    });
  }

  appAccessPrincipal(token: string, deviceKeyFingerprint?: string): PlatformPrincipal | null {
    return this.store.transaction(now => {
      const session = this.sessionByToken(token, 'access_token_hash');
      if (!session || !this.appKeyMatches(session, deviceKeyFingerprint)) return null;
      const user = this.liveUser(session, now, true);
      return user ? principalView(user, session) : null;
    });
  }

  /** Lookup only. Lead verifies device proof and atomically consumes its fresh challenge before returning any tokens. */
  appRefreshPrincipal(token: string, deviceKeyFingerprint?: string): PlatformPrincipal | null {
    const digest = digestToken(token);
    if (!digest) return null;
    return this.store.transaction(now => {
      const session = this.currentRefresh(digest) ?? this.retrySession(digest, now)?.session;
      if (!session || !this.appKeyMatches(session, deviceKeyFingerprint)) return null;
      const user = this.liveUser(session, now, false);
      return user ? principalView(user, session) : null;
    });
  }

  /** Execute synchronously inside the transaction that consumes a fresh device-proof challenge. */
  refreshApp(token: string, deviceKeyFingerprint: string, requestId: string, bodyDigest: string): AppLogin {
    requirePlatform(typeof requestId === 'string' && REQUEST_ID.test(requestId)
      && typeof bodyDigest === 'string' && CHECK_DIGEST.test(bodyDigest));
    const digest = digestToken(token);
    requirePlatform(digest && typeof deviceKeyFingerprint === 'string' && CHECK_DIGEST.test(deviceKeyFingerprint), 'auth/invalid');
    return this.store.transaction(now => {
      const session = this.currentRefresh(digest);
      if (!session) {
        const previous = this.retrySession(digest, now);
        requirePlatform(previous && previous.retry.fingerprint === deviceKeyFingerprint, 'auth/invalid');
        const user = this.liveUser(previous.session, now, false);
        requirePlatform(user?.account_epoch === previous.retry.reply.principal.account.accountEpoch, 'auth/invalid');
        requirePlatform(previous.retry.requestId === requestId && previous.retry.bodyDigest === bodyDigest, 'operation/conflict');
        return structuredClone(previous.retry.reply);
      }
      requirePlatform(this.appKeyMatches(session, deviceKeyFingerprint), 'auth/invalid');
      const user = this.liveUser(session, now, false);
      requirePlatform(user, 'auth/invalid');
      const accessToken = secret();
      const refreshToken = secret();
      session.rotation += 1;
      session.last_active_at = now;
      session.access_expires_at = Math.min(now + PLATFORM_APP_ACCESS_MS, session.absolute_expires_at);
      session.access_token_hash = sha256(accessToken);
      session.refresh_token_hash = sha256(refreshToken);
      this.store.db.prepare(`UPDATE platform_login_sessions SET access_token_hash = ?, refresh_token_hash = ?,
        rotation = ?, last_active_at = ?, access_expires_at = ? WHERE login_session_id = ?`)
        .run(session.access_token_hash, session.refresh_token_hash, session.rotation, now, session.access_expires_at, session.login_session_id);
      this.store.audit(now, 'login.refresh', session.account_id, session.login_session_id);
      const reply = { principal: principalView(user, session), accessToken, refreshToken, rotation: session.rotation };
      const expiresAt = Math.min(now + PLATFORM_REFRESH_RETRY_MS, session.absolute_expires_at);
      this.rememberRetry(digest, {
        requestId, bodyDigest, expiresAt, monotonicDeadline: performance.now() + expiresAt - now,
        sessionId: session.login_session_id, accountId: session.account_id, fingerprint: deviceKeyFingerprint,
        reply: structuredClone(reply), accessHash: session.access_token_hash, refreshHash: session.refresh_token_hash,
      }, now);
      return reply;
    });
  }

  logout(principal: PlatformPrincipal): void {
    this.store.transaction(now => {
      this.currentActor(principal, now);
      this.revokeSession(principal.loginSessionId, principal.account.accountId, now);
      this.store.audit(now, 'login.logout', principal.account.accountId, principal.loginSessionId);
    });
  }

  selfProfile(principal: PlatformPrincipal): PlatformProfile {
    return this.store.transaction(now => profileView(accountView(this.currentActor(principal, now))));
  }

  changeDisplayName(principal: PlatformPrincipal, input: unknown): PlatformProfile {
    const patch = parsePlatformProfileNameRequest(input);
    requirePlatform(patch);
    return this.store.transaction(now => {
      const user = this.currentActor(principal, now);
      return profileView(this.applyAccountPatch(principal, user, patch, now));
    });
  }

  /**
   * Reads one account avatar. Other accounts are visible only when `canView` confirms a shared relationship;
   * every other case answers `resource/not-found` so account IDs cannot be probed.
   */
  readAvatar(principal: PlatformPrincipal, input: unknown, canView: (viewerId: string, accountId: string) => boolean): PlatformAvatarView {
    const request = parsePlatformAccountAvatarRequest(input);
    requirePlatform(request);
    return this.store.transaction(now => {
      const viewer = this.currentActor(principal, now);
      if (request.accountId !== viewer.account_id) {
        const target = this.findUser(request.accountId);
        requirePlatform(target?.status === 'active' && canView(viewer.account_id, target.account_id), 'resource/not-found');
      }
      return this.avatarView(request.accountId);
    });
  }

  changeAvatar(principal: PlatformPrincipal, input: unknown): PlatformAvatarView {
    const request = parsePlatformAvatarRequest(input);
    requirePlatform(request);
    return this.store.transaction(now => {
      const user = this.currentActor(principal, now);
      const { avatar } = request;
      if (avatar === null) {
        this.store.db.prepare('DELETE FROM platform_account_avatars WHERE account_id = ?').run(user.account_id);
      } else {
        this.store.db.prepare(`INSERT INTO platform_account_avatars (account_id, kind, value, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(account_id) DO UPDATE SET kind = excluded.kind, value = excluded.value, updated_at = excluded.updated_at`)
          .run(user.account_id, avatar.kind, avatar.kind === 'preset' ? avatar.preset : avatar.dataUri, now);
      }
      this.store.audit(now, 'account.avatar', user.account_id, user.account_id, JSON.stringify({ kind: avatar?.kind ?? null }));
      return this.avatarView(user.account_id);
    });
  }

  private avatarView(accountId: string): PlatformAvatarView {
    const row = this.store.db.prepare('SELECT kind, value, updated_at FROM platform_account_avatars WHERE account_id = ?')
      .get(accountId) as { kind: PlatformAvatar['kind']; value: string; updated_at: number } | undefined;
    if (!row) return { schemaVersion: 1, accountId, avatar: null, updatedAt: null };
    const avatar = (row.kind === 'preset' ? { kind: 'preset', preset: row.value } : { kind: 'image', dataUri: row.value }) as PlatformAvatar;
    return { schemaVersion: 1, accountId, avatar, updatedAt: row.updated_at };
  }

  /** Step-up for dangerous admin actions: re-verify the signed-in account's current password. */
  async confirmPassword(principal: PlatformPrincipal, password: string, source: string): Promise<void> {
    this.rateLimit('password-confirm', source, principal.account.accountId, 30, 5);
    if (!isPlatformPassword(password)) throw new PlatformHttpError('auth/invalid');
    const user = this.store.transaction(now => this.currentActor(principal, now));
    if (!await this.passwordMatches(password, user.password_hash)) {
      this.store.transaction(now => this.store.audit(now, 'account.password-confirm-failed', principal.account.accountId, principal.account.accountId));
      throw new PlatformHttpError('auth/invalid');
    }
  }

  async changePassword(principal: PlatformPrincipal, currentPassword: string, newPassword: string, source: string): Promise<void> {
    this.rateLimit('password-change', source, principal.account.accountId, 30, 8);
    requirePlatform(isPlatformPassword(newPassword));
    // App distinguishes a rejected current password from a request that lost its authenticated session.
    const invalidPassword = () => new PlatformHttpError('auth/invalid', principal.clientType === 'app' ? 403 : 401);
    if (!isPlatformPassword(currentPassword)) throw invalidPassword();
    const initial = this.store.transaction(now => this.currentActor(principal, now));
    if (!await this.passwordMatches(currentPassword, initial.password_hash)) throw invalidPassword();
    const hash = await this.hashPassword(newPassword);
    this.store.transaction(now => {
      const user = this.currentActor(principal, now);
      requirePlatform(user.password_hash === initial.password_hash, 'auth/invalid');
      this.replacePassword(user, hash, now, user.account_id, 'account.password-change');
    });
  }

  submitUserOperation(actor: PlatformPrincipal, input: ControlIntent): ControlOperation {
    return this.store.transaction(now => {
      this.assertAdmin(actor, now);
      // Snapshot the intent before deriving any fields. The Phase A parser then validates
      // the operation and its exact variant payload as a single object.
      let intent: unknown;
      try { intent = JSON.parse(platformCanonicalJson(input)); }
      catch { throw new PlatformHttpError('request/invalid'); }
      requirePlatform(platformExact(intent, {
        operationId: value => typeof value === 'string', type: value => typeof value === 'string',
        expectedRevision: platformInteger, payload: () => true,
      }));
      const { operationId, type, expectedRevision, payload } = intent as ControlIntent;
      const desiredRevision = expectedRevision + 1;
      const operation = parseControlOperation({
        schemaVersion: 1, operationId, type, payload, status: 'applied', requestedBy: actor.account.accountId,
        requestedAt: now, updatedAt: now, expectedRevision, desiredRevision, resultRevision: desiredRevision,
        controlCursor: 0, payloadHash: INITIAL_PAYLOAD_HASH, lastReconciledAt: null, error: null,
      });
      requirePlatform(operation && (operation.type === 'user.profile.set' || operation.type === 'user.status.set'
        || operation.type === 'user.role.set'));
      operation.payloadHash = sha256(platformCanonicalJson({ type: operation.type, payload: operation.payload, expectedRevision }));
      const prior = this.store.db.prepare('SELECT host_id, body FROM platform_control_operations WHERE operation_id = ?')
        .get(operationId) as { host_id: string | null; body: string } | undefined;
      if (prior) {
        const existing = parseControlOperation(JSON.parse(prior.body));
        requirePlatform(existing, 'authority/unavailable');
        requirePlatform(prior.host_id === null && decideControlAdmission(existing, operation, expectedRevision).ok, 'operation/conflict');
        return existing;
      }
      const user = this.findUser(operation.payload.accountId);
      requirePlatform(user, 'resource/not-found');
      requirePlatform(user.account_revision === expectedRevision, 'revision/conflict');
      let patch: AccountPatch;
      switch (operation.type) {
        case 'user.profile.set': patch = { displayName: operation.payload.displayName }; break;
        case 'user.role.set': patch = { role: operation.payload.role }; break;
        case 'user.status.set':
          requirePlatform(operation.payload.status !== 'active' || user.password_hash !== null, 'operation/conflict');
          patch = { status: operation.payload.status };
          break;
      }
      this.store.db.prepare(`INSERT INTO platform_control_operations (operation_id, host_id, body, delivery_tracking)
        VALUES (?, NULL, ?, 1)`).run(operationId, platformCanonicalJson(operation));
      this.applyAccountPatch(actor, user, patch, now, desiredRevision, operationId);
      this.store.audit(now, 'control.submit', operation.requestedBy, user.account_id, operationId);
      return operation;
    });
  }

  changeAccount(actor: PlatformPrincipal, accountId: string, patch: AccountPatch): PlatformAccount {
    return this.store.transaction(now => {
      this.assertAdmin(actor, now);
      const user = this.findUser(accountId);
      requirePlatform(user, 'resource/not-found');
      return this.applyAccountPatch(actor, user, patch, now);
    });
  }

  private applyAccountPatch(actor: PlatformPrincipal, user: UserRow, patch: AccountPatch, now: number,
    revision?: number, parentOperationId?: string): PlatformAccount {
    const accountId = user.account_id;
    const role = patch.role ?? user.role;
    const displayName = patch.displayName ?? user.display_name;
    requirePlatform(patch.status === undefined || patch.status === 'active' || patch.status === 'disabled');
    requirePlatform(user.status !== 'invited' || patch.status !== 'active', 'operation/conflict');
    const status = patch.status === 'active' && user.password_hash === null ? 'invited' : patch.status ?? user.status;
    const policyChanged = role !== user.role || status !== user.status;
    if (revision === undefined && !policyChanged && displayName === user.display_name) return accountView(user);
    const next = { ...user, display_name: displayName, role, status, account_revision: revision ?? user.account_revision + 1,
      account_epoch: user.account_epoch + Number(policyChanged), updated_at: now };
    this.validateUser(next);
    if (user.role === 'admin' && user.status === 'active' && (role !== 'admin' || status !== 'active')) {
      requirePlatform(this.store.db.prepare(`SELECT 1 FROM platform_users
        WHERE role = 'admin' AND status = 'active' AND account_id <> ? LIMIT 1`).get(accountId), 'account/last-admin');
    }
    this.store.db.prepare(`UPDATE platform_users SET display_name = ?, role = ?, status = ?,
      account_epoch = ?, account_revision = ?, updated_at = ? WHERE account_id = ?`)
      .run(displayName, role, status, next.account_epoch, next.account_revision, now, accountId);
    if (policyChanged) {
      if (status === 'disabled') this.invalidateCredentials(accountId, now);
      this.revokeAll(accountId, now, parentOperationId);
      this.accountChanged(accountId, now, parentOperationId);
    } else if (displayName !== user.display_name) {
      this.displayNameChanged(accountId, now);
    }
    this.store.audit(now, 'account.update', actor.account.accountId, accountId, JSON.stringify({ role, status }));
    return accountView(next);
  }

  listAccounts(actor: PlatformPrincipal): PlatformAccount[] {
    return this.store.transaction(now => {
      this.assertAdmin(actor, now);
      return (this.store.db.prepare('SELECT * FROM platform_users ORDER BY username').all() as UserRow[]).map(accountView);
    });
  }

  private findUser(accountId: string): UserRow | undefined {
    return this.store.db.prepare('SELECT * FROM platform_users WHERE account_id = ?').get(accountId) as UserRow | undefined;
  }

  private findUserByName(username: string): UserRow | undefined {
    return this.store.db.prepare('SELECT * FROM platform_users WHERE username = ?').get(username) as UserRow | undefined;
  }

  private validateUser(user: UserRow): void {
    const { accountRevision, ...account } = accountView(user);
    requirePlatform(platformInteger(accountRevision) && accountRevision > 0, 'authority/unavailable');
    requirePlatform(parsePlatformUser({ ...account, passwordHash: user.password_hash }));
  }

  private insertUser(username: string, displayName: string, role: PlatformUser['role'], now: number): UserRow {
    const user: UserRow = {
      account_id: platformId('acc_'), username, display_name: displayName, role, status: 'invited',
      account_epoch: 1, account_revision: 1, password_hash: null, created_at: now, updated_at: now,
    };
    this.validateUser(user);
    requirePlatform(!this.findUserByName(username), 'operation/conflict');
    this.store.db.prepare(`INSERT INTO platform_users
      (account_id, username, display_name, role, status, account_epoch, password_hash, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'invited', 1, NULL, ?, ?)`).run(user.account_id, username, displayName, role, now, now);
    return user;
  }

  private issue(user: UserRow, purpose: CredentialPurpose, now: number, actor: string, event: string): CredentialIssue {
    this.store.db.prepare(`UPDATE platform_credentials SET invalidated_at = ? WHERE account_id = ? AND purpose = ?
      AND consumed_at IS NULL AND invalidated_at IS NULL`).run(now, user.account_id, purpose);
    const credentialId = platformId('cred_');
    const token = secret();
    const expiresAt = now + (purpose === 'activate' ? 86_400_000 : 1_800_000);
    this.store.db.prepare(`INSERT INTO platform_credentials (credential_id, account_id, purpose, token_hash, issued_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(credentialId, user.account_id, purpose, sha256(token), now, expiresAt);
    this.store.audit(now, event, actor, user.account_id, JSON.stringify({ credentialId, purpose }));
    return { account: accountView(user), credentialId, purpose, expiresAt, token, replayed: false };
  }

  private adminIssue(actor: PlatformPrincipal, accountId: string, requestId: string, purpose: 'activate' | 'password-reset'): CredentialIssue {
    return this.store.transaction(now => {
      this.assertAdmin(actor, now);
      const actorId = actor.account.accountId;
      const replay = this.replayIssue(actorId, requestId, [purpose, accountId]);
      if (replay.issue) return replay.issue;
      const user = this.findUser(accountId);
      requirePlatform(user, 'resource/not-found');
      requirePlatform(purpose === 'activate' ? user.status === 'invited' : user.status === 'active', 'operation/conflict');
      const issue = this.issue(user, purpose, now, actorId, purpose === 'activate' ? 'account.reinvite' : 'account.reset');
      this.recordIssue(actorId, requestId, replay.hash, issue.credentialId);
      return issue;
    });
  }

  private replayIssue(actorId: string, requestId: string, parameters: readonly string[]): { hash: string; issue?: CredentialIssue } {
    requirePlatform(typeof requestId === 'string' && REQUEST_ID.test(requestId));
    const hash = sha256(JSON.stringify(parameters));
    const prior = this.store.db.prepare(`SELECT c.*, r.parameter_hash FROM platform_credential_requests r
      JOIN platform_credentials c ON c.credential_id = r.credential_id
      WHERE r.actor_id = ? AND r.request_id = ?`).get(actorId, requestId) as (CredentialRow & { parameter_hash: string }) | undefined;
    if (!prior) return { hash };
    requirePlatform(prior.parameter_hash === hash, 'operation/conflict');
    const user = this.findUser(prior.account_id);
    if (!user) throw new Error('Missing platform credential account');
    return { hash, issue: { account: accountView(user), credentialId: prior.credential_id, purpose: prior.purpose,
      expiresAt: prior.expires_at, token: null, replayed: true } };
  }

  private recordIssue(actorId: string, requestId: string, hash: string, credentialId: string): void {
    this.store.db.prepare(`INSERT INTO platform_credential_requests (actor_id, request_id, parameter_hash, credential_id)
      VALUES (?, ?, ?, ?)`).run(actorId, requestId, hash, credentialId);
  }

  private availableCredential(digest: string, now: number, purpose?: CredentialPurpose | readonly CredentialPurpose[]): {
    user: UserRow; credential: CredentialRow;
  } {
    const credential = this.store.db.prepare(`SELECT * FROM platform_credentials WHERE token_hash = ?
      AND consumed_at IS NULL AND invalidated_at IS NULL AND expires_at > ?`).get(digest, now) as CredentialRow | undefined;
    requirePlatform(credential, 'auth/invalid');
    if (purpose !== undefined) {
      requirePlatform(typeof purpose === 'string' ? credential.purpose === purpose : purpose.includes(credential.purpose), 'auth/invalid');
    }
    const user = this.findUser(credential.account_id);
    requirePlatform(user && (credential.purpose === 'activate' ? user.status === 'invited'
      : user.status === 'active' && (credential.purpose !== 'local-recovery' || user.role === 'admin')), 'auth/invalid');
    return { user, credential };
  }

  private invalidateCredentials(accountId: string, now: number): void {
    this.store.db.prepare(`UPDATE platform_credentials SET invalidated_at = ? WHERE account_id = ?
      AND consumed_at IS NULL AND invalidated_at IS NULL`).run(now, accountId);
  }

  private replacePassword(user: UserRow, hash: string, now: number, actor: string, event: string): PlatformAccount {
    const next: UserRow = { ...user, password_hash: hash, status: 'active', account_epoch: user.account_epoch + 1,
      account_revision: user.account_revision + 1, updated_at: now };
    this.validateUser(next);
    this.store.db.prepare(`UPDATE platform_users SET password_hash = ?, status = 'active', account_epoch = ?, account_revision = ?, updated_at = ?
      WHERE account_id = ?`).run(hash, next.account_epoch, next.account_revision, now, user.account_id);
    this.invalidateCredentials(user.account_id, now);
    this.revokeAll(user.account_id, now);
    this.accountChanged(user.account_id, now);
    this.store.audit(now, event, actor, user.account_id);
    return accountView(next);
  }

  private open(verified: VerifiedPassword, now: number, fingerprint: string | null, refreshToken: string | null): Omit<WebLogin, 'refreshToken'> {
    const expected = this.passwords.get(verified);
    requirePlatform(expected, 'auth/invalid');
    const user = this.findUser(expected.accountId);
    requirePlatform(user?.status === 'active' && user.password_hash === expected.hash
      && user.account_epoch === expected.epoch, 'auth/invalid');
    this.passwords.delete(verified);
    const accessToken = secret();
    const isApp = fingerprint !== null;
    const session: SessionRow = {
      login_session_id: platformId('ls_'), account_id: user.account_id, client_type: isApp ? 'app' : 'web',
      device_key_fingerprint: fingerprint, access_token_hash: sha256(accessToken),
      refresh_token_hash: refreshToken === null ? null : sha256(refreshToken), rotation: 1, created_at: now, last_active_at: now,
      access_expires_at: now + (isApp ? PLATFORM_APP_ACCESS_MS : PLATFORM_WEB_IDLE_MS),
      absolute_expires_at: now + (isApp ? PLATFORM_APP_ABSOLUTE_MS : PLATFORM_WEB_ABSOLUTE_MS), revoked_at: null,
    };
    this.store.db.prepare(`INSERT INTO platform_login_sessions (login_session_id, account_id, client_type,
      device_key_fingerprint, access_token_hash, refresh_token_hash, rotation, created_at, last_active_at,
      access_expires_at, absolute_expires_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`)
      .run(session.login_session_id, session.account_id, session.client_type, fingerprint, session.access_token_hash,
        session.refresh_token_hash, now, now, session.access_expires_at, session.absolute_expires_at);
    this.store.audit(now, `login.${session.client_type}.open`, user.account_id, session.login_session_id);
    return { principal: principalView(user, session), accessToken, rotation: session.rotation };
  }

  private sessionById(id: string): SessionRow | undefined {
    return this.store.db.prepare('SELECT * FROM platform_login_sessions WHERE login_session_id = ?').get(id) as SessionRow | undefined;
  }

  private sessionByToken(token: string, field: 'access_token_hash'): SessionRow | undefined {
    const digest = digestToken(token);
    return digest ? this.store.db.prepare(`SELECT * FROM platform_login_sessions WHERE ${field} = ?`).get(digest) as SessionRow | undefined : undefined;
  }

  private currentRefresh(digest: string): SessionRow | undefined {
    return this.store.db.prepare(`SELECT * FROM platform_login_sessions WHERE client_type = 'app' AND refresh_token_hash = ?`)
      .get(digest) as SessionRow | undefined;
  }

  private appKeyMatches(session: SessionRow, fingerprint: string | undefined): boolean {
    return session.client_type === 'app' && session.device_key_fingerprint !== null
      && (fingerprint === undefined || fingerprint === session.device_key_fingerprint);
  }

  private liveUser(session: SessionRow, now: number, checkAccess: boolean): UserRow | undefined {
    if (session.revoked_at !== null || now >= session.absolute_expires_at || (checkAccess && now >= session.access_expires_at)) return undefined;
    const user = this.findUser(session.account_id);
    return user?.status === 'active' ? user : undefined;
  }

  private currentActor(principal: PlatformPrincipal, now: number): UserRow {
    const session = this.sessionById(principal.loginSessionId);
    requirePlatform(session && session.account_id === principal.account.accountId && session.client_type === principal.clientType
      && session.device_key_fingerprint === principal.deviceKeyFingerprint && session.rotation === principal.rotation, 'auth/invalid');
    const user = this.liveUser(session, now, true);
    requirePlatform(user && user.account_epoch === principal.account.accountEpoch, 'auth/invalid');
    return user;
  }

  private assertAdmin(actor: PlatformPrincipal, now: number): void {
    const user = this.currentActor(actor, now);
    requirePlatform(user.role === 'admin' && actor.clientType === 'web', 'permission/denied');
  }

  private revokeSession(id: string, accountId: string, now: number, parentOperationId?: string): void {
    const result = this.store.db.prepare('UPDATE platform_login_sessions SET revoked_at = ? WHERE login_session_id = ? AND revoked_at IS NULL')
      .run(now, id);
    if (result.changes > 0) this.revoke(id, accountId, now, parentOperationId);
  }

  private revokeAll(accountId: string, now: number, parentOperationId?: string): void {
    const sessions = this.store.db.prepare(`SELECT login_session_id FROM platform_login_sessions
      WHERE account_id = ? AND revoked_at IS NULL AND absolute_expires_at > ?`).all(accountId, now) as { login_session_id: string }[];
    for (const session of sessions) this.revokeSession(session.login_session_id, accountId, now, parentOperationId);
  }

  private retrySession(digest: string, now: number): { retry: RefreshRetry; session: SessionRow } | undefined {
    const retry = this.refreshRetries.get(digest);
    if (!retry) return undefined;
    if (retry.expiresAt <= now || retry.monotonicDeadline <= performance.now()) {
      this.refreshRetries.delete(digest);
      return undefined;
    }
    const session = this.sessionById(retry.sessionId);
    // The cache can observe an uncommitted response. Both replacement digests fence rollback and a later rotation.
    if (!session || session.client_type !== 'app' || session.account_id !== retry.accountId
      || session.device_key_fingerprint !== retry.fingerprint || session.rotation !== retry.reply.rotation
      || session.access_token_hash !== retry.accessHash || session.refresh_token_hash !== retry.refreshHash) return undefined;
    return { retry, session };
  }

  private rememberRetry(digest: string, retry: RefreshRetry, now: number): void {
    for (const [key, item] of this.refreshRetries) {
      if (item.expiresAt <= now) this.refreshRetries.delete(key);
    }
    if (this.refreshRetries.size >= MAX_REFRESH_REPLIES) {
      const oldest = this.refreshRetries.keys().next().value;
      if (oldest !== undefined) this.refreshRetries.delete(oldest);
    }
    this.refreshRetries.set(digest, retry);
    if (!this.refreshExpiryTimer) this.expireRetries();
  }

  private expireRetries(): void {
    // Keep the wall-clock validity check in retrySession; this timer clears idle memory even if the wall clock moves.
    const now = performance.now();
    let next = Infinity;
    for (const [key, item] of this.refreshRetries) {
      if (item.monotonicDeadline <= now) this.refreshRetries.delete(key);
      else next = Math.min(next, item.monotonicDeadline);
    }
    if (Number.isFinite(next)) {
      this.refreshExpiryTimer = setTimeout(() => {
        this.refreshExpiryTimer = undefined;
        this.expireRetries();
      }, Math.ceil(next - now)).unref();
    }
  }

  private rateLimit(kind: string, source: string, subject: string | null, sourceLimit: number, subjectLimit: number): void {
    // Commit attempt consumption before the authentication transaction so failures count.
    const bucket = (scope: 'source' | 'subject', value: string) => `auth:${kind}:${scope}:${sha256(value)}`;
    this.store.rate(bucket('source', source), sourceLimit, ATTEMPT_WINDOW_MS);
    if (subject !== null) this.store.rate(bucket('subject', subject), subjectLimit, ATTEMPT_WINDOW_MS);
  }

  private async derive(password: string, salt: Buffer): Promise<Buffer> {
    if (this.hashesInFlight >= MAX_HASHES_IN_FLIGHT) throw new PlatformHttpError('rate/limited');
    const message = Buffer.from(password, 'utf8');
    this.hashesInFlight += 1;
    try {
      return await new Promise<Buffer>((resolve, reject) => argon2('argon2id', {
        message, nonce: salt, memory: 65_536, passes: 3, parallelism: 1, tagLength: 32,
      }, (error, derived) => error ? reject(error) : resolve(derived)));
    } finally {
      message.fill(0);
      this.hashesInFlight -= 1;
    }
  }

  private async hashPassword(password: string): Promise<string> {
    const salt = randomBytes(16);
    const tag = await this.derive(password, salt);
    try { return `${PHC_PREFIX}${base64(salt)}$${base64(tag)}`; }
    finally { tag.fill(0); }
  }

  private async passwordMatches(password: string, hash: string | null): Promise<boolean> {
    const { salt, tag } = hash === null ? { salt: DUMMY_SALT, tag: DUMMY_TAG } : parsePasswordHash(hash);
    const derived = await this.derive(password, salt);
    try { return timingSafeEqual(derived, tag) && hash !== null; }
    finally { derived.fill(0); }
  }
}
