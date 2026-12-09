import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { decideControlAdmission, isPlatformBase64url, isPlatformPassword, isPlatformProfileUsername, parseControlOperation, parsePlatformAccountAvatarRequest, parsePlatformAvatarRequest, parsePlatformProfileNameRequest, parsePlatformUser, platformCanonicalJson, platformExact, platformInteger, PLATFORM_APP_ABSOLUTE_MS, PLATFORM_APP_ACCESS_MS, PLATFORM_REFRESH_RETRY_MS, PLATFORM_WEB_ABSOLUTE_MS, PLATFORM_WEB_IDLE_MS, } from '@dsh-mobile/protocol';
import { platformId, PlatformHttpError, requirePlatform, sha256 } from "./platform-common.js";
export { PlatformHttpError as PlatformAuthError } from "./platform-common.js";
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
export const ACCOUNT_AVATAR_TABLES = ['platform_account_avatars'];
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
function secret() { return randomBytes(32).toString('base64url'); }
function digestToken(token) {
    return isPlatformBase64url(token, 32) ? sha256(token) : null;
}
function base64(value) { return value.toString('base64').replace(/=+$/, ''); }
function parsePasswordHash(hash) {
    const fields = hash.slice(PHC_PREFIX.length).split('$');
    const salt = Buffer.from(fields[0] ?? '', 'base64');
    const tag = Buffer.from(fields[1] ?? '', 'base64');
    if (!hash.startsWith(PHC_PREFIX) || salt.length !== 16 || tag.length !== 32
        || `${PHC_PREFIX}${base64(salt)}$${base64(tag)}` !== hash)
        throw new Error('Invalid stored platform password hash');
    return { salt, tag };
}
function accountView(user) {
    return {
        schemaVersion: 1, accountId: user.account_id, username: user.username, displayName: user.display_name,
        role: user.role, status: user.status, accountEpoch: user.account_epoch, accountRevision: user.account_revision,
        createdAt: user.created_at, updatedAt: user.updated_at,
    };
}
function profileView(account) {
    const { accountEpoch, ...profile } = account;
    return profile;
}
function principalView(user, session) {
    return {
        account: accountView(user), loginSessionId: session.login_session_id, clientType: session.client_type,
        deviceKeyFingerprint: session.device_key_fingerprint, accessExpiresAt: session.access_expires_at,
        absoluteExpiresAt: session.absolute_expires_at, rotation: session.rotation,
    };
}
export class PlatformAuth {
    passwords = new WeakMap();
    refreshRetries = new Map();
    refreshExpiryTimer;
    hashesInFlight = 0;
    store;
    revoke;
    accountChanged;
    displayNameChanged;
    constructor(store, revoke, accountChanged, displayNameChanged = () => { }) {
        this.store = store;
        this.revoke = revoke;
        this.accountChanged = accountChanged;
        this.displayNameChanged = displayNameChanged;
    }
    bootstrap(username, displayName = username) {
        return this.store.transaction(now => {
            requirePlatform(!this.store.db.prepare('SELECT 1 FROM platform_users LIMIT 1').get(), 'operation/conflict');
            const user = this.insertUser(username, displayName, 'admin', now);
            return this.issue(user, 'activate', now, LOCAL_ACTOR, 'account.bootstrap');
        });
    }
    localRecovery(username) {
        return this.store.transaction(now => {
            const user = this.findUserByName(username);
            requirePlatform(user?.role === 'admin' && user.status !== 'disabled', 'resource/not-found');
            return this.issue(user, user.status === 'invited' ? 'activate' : 'local-recovery', now, LOCAL_ACTOR, 'account.local-recovery');
        });
    }
    createAccount(actor, input) {
        return this.store.transaction(now => {
            this.assertAdmin(actor, now);
            const replay = this.replayIssue(actor.account.accountId, input.requestId, ['create', input.username, input.displayName, input.role]);
            if (replay.issue)
                return replay.issue;
            const user = this.insertUser(input.username, input.displayName, input.role, now);
            const issue = this.issue(user, 'activate', now, actor.account.accountId, 'account.create');
            this.recordIssue(actor.account.accountId, input.requestId, replay.hash, issue.credentialId);
            return issue;
        });
    }
    reinvite(actor, accountId, requestId) {
        return this.adminIssue(actor, accountId, requestId, 'activate');
    }
    resetPassword(actor, accountId, requestId) {
        return this.adminIssue(actor, accountId, requestId, 'password-reset');
    }
    async completeCredential(token, password, source, purpose) {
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
    async authenticate(username, password, source) {
        const name = isPlatformProfileUsername(username) ? username : null;
        this.rateLimit('login', source, name, 30, 8);
        requirePlatform(isPlatformPassword(password), 'auth/invalid');
        const user = name ? this.findUserByName(name) : undefined;
        const storedHash = user?.status === 'active' ? user.password_hash : null;
        const matches = await this.passwordMatches(password, storedHash);
        requirePlatform(matches && user && storedHash, 'auth/invalid');
        const ticket = { account: accountView(user) };
        this.passwords.set(ticket, { accountId: user.account_id, epoch: user.account_epoch, hash: storedHash });
        return ticket;
    }
    openWeb(verified) {
        return this.store.transaction(now => {
            const login = this.open(verified, now, null, null);
            return { ...login, refreshToken: null };
        });
    }
    openApp(verified, deviceKeyFingerprint) {
        requirePlatform(typeof deviceKeyFingerprint === 'string' && CHECK_DIGEST.test(deviceKeyFingerprint));
        return this.store.transaction(now => {
            const refreshToken = secret();
            const login = this.open(verified, now, deviceKeyFingerprint, refreshToken);
            return { ...login, refreshToken };
        });
    }
    webPrincipal(token, touch = true) {
        return this.store.transaction(now => {
            const session = this.sessionByToken(token, 'access_token_hash');
            if (!session || session.client_type !== 'web')
                return null;
            const user = this.liveUser(session, now, true);
            if (!user)
                return null;
            if (touch && session.last_active_at < now) {
                session.last_active_at = now;
                session.access_expires_at = Math.min(now + PLATFORM_WEB_IDLE_MS, session.absolute_expires_at);
                this.store.db.prepare('UPDATE platform_login_sessions SET last_active_at = ?, access_expires_at = ? WHERE login_session_id = ?')
                    .run(now, session.access_expires_at, session.login_session_id);
            }
            return principalView(user, session);
        });
    }
    appAccessPrincipal(token, deviceKeyFingerprint) {
        return this.store.transaction(now => {
            const session = this.sessionByToken(token, 'access_token_hash');
            if (!session || !this.appKeyMatches(session, deviceKeyFingerprint))
                return null;
            const user = this.liveUser(session, now, true);
            return user ? principalView(user, session) : null;
        });
    }
    /** Lookup only. Lead verifies device proof and atomically consumes its fresh challenge before returning any tokens. */
    appRefreshPrincipal(token, deviceKeyFingerprint) {
        const digest = digestToken(token);
        if (!digest)
            return null;
        return this.store.transaction(now => {
            const session = this.currentRefresh(digest) ?? this.retrySession(digest, now)?.session;
            if (!session || !this.appKeyMatches(session, deviceKeyFingerprint))
                return null;
            const user = this.liveUser(session, now, false);
            return user ? principalView(user, session) : null;
        });
    }
    /** Execute synchronously inside the transaction that consumes a fresh device-proof challenge. */
    refreshApp(token, deviceKeyFingerprint, requestId, bodyDigest) {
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
    logout(principal) {
        this.store.transaction(now => {
            this.currentActor(principal, now);
            this.revokeSession(principal.loginSessionId, principal.account.accountId, now);
            this.store.audit(now, 'login.logout', principal.account.accountId, principal.loginSessionId);
        });
    }
    selfProfile(principal) {
        return this.store.transaction(now => profileView(accountView(this.currentActor(principal, now))));
    }
    changeDisplayName(principal, input) {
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
    readAvatar(principal, input, canView) {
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
    changeAvatar(principal, input) {
        const request = parsePlatformAvatarRequest(input);
        requirePlatform(request);
        return this.store.transaction(now => {
            const user = this.currentActor(principal, now);
            const { avatar } = request;
            if (avatar === null) {
                this.store.db.prepare('DELETE FROM platform_account_avatars WHERE account_id = ?').run(user.account_id);
            }
            else {
                this.store.db.prepare(`INSERT INTO platform_account_avatars (account_id, kind, value, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(account_id) DO UPDATE SET kind = excluded.kind, value = excluded.value, updated_at = excluded.updated_at`)
                    .run(user.account_id, avatar.kind, avatar.kind === 'preset' ? avatar.preset : avatar.dataUri, now);
            }
            this.store.audit(now, 'account.avatar', user.account_id, user.account_id, JSON.stringify({ kind: avatar?.kind ?? null }));
            return this.avatarView(user.account_id);
        });
    }
    avatarView(accountId) {
        const row = this.store.db.prepare('SELECT kind, value, updated_at FROM platform_account_avatars WHERE account_id = ?')
            .get(accountId);
        if (!row)
            return { schemaVersion: 1, accountId, avatar: null, updatedAt: null };
        const avatar = (row.kind === 'preset' ? { kind: 'preset', preset: row.value } : { kind: 'image', dataUri: row.value });
        return { schemaVersion: 1, accountId, avatar, updatedAt: row.updated_at };
    }
    /** Step-up for dangerous admin actions: re-verify the signed-in account's current password. */
    async confirmPassword(principal, password, source) {
        this.rateLimit('password-confirm', source, principal.account.accountId, 30, 5);
        if (!isPlatformPassword(password))
            throw new PlatformHttpError('auth/invalid');
        const user = this.store.transaction(now => this.currentActor(principal, now));
        if (!await this.passwordMatches(password, user.password_hash)) {
            this.store.transaction(now => this.store.audit(now, 'account.password-confirm-failed', principal.account.accountId, principal.account.accountId));
            throw new PlatformHttpError('auth/invalid');
        }
    }
    async changePassword(principal, currentPassword, newPassword, source) {
        this.rateLimit('password-change', source, principal.account.accountId, 30, 8);
        requirePlatform(isPlatformPassword(newPassword));
        // App distinguishes a rejected current password from a request that lost its authenticated session.
        const invalidPassword = () => new PlatformHttpError('auth/invalid', principal.clientType === 'app' ? 403 : 401);
        if (!isPlatformPassword(currentPassword))
            throw invalidPassword();
        const initial = this.store.transaction(now => this.currentActor(principal, now));
        if (!await this.passwordMatches(currentPassword, initial.password_hash))
            throw invalidPassword();
        const hash = await this.hashPassword(newPassword);
        this.store.transaction(now => {
            const user = this.currentActor(principal, now);
            requirePlatform(user.password_hash === initial.password_hash, 'auth/invalid');
            this.replacePassword(user, hash, now, user.account_id, 'account.password-change');
        });
    }
    submitUserOperation(actor, input) {
        return this.store.transaction(now => {
            this.assertAdmin(actor, now);
            // Snapshot the intent before deriving any fields. The Phase A parser then validates
            // the operation and its exact variant payload as a single object.
            let intent;
            try {
                intent = JSON.parse(platformCanonicalJson(input));
            }
            catch {
                throw new PlatformHttpError('request/invalid');
            }
            requirePlatform(platformExact(intent, {
                operationId: value => typeof value === 'string', type: value => typeof value === 'string',
                expectedRevision: platformInteger, payload: () => true,
            }));
            const { operationId, type, expectedRevision, payload } = intent;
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
                .get(operationId);
            if (prior) {
                const existing = parseControlOperation(JSON.parse(prior.body));
                requirePlatform(existing, 'authority/unavailable');
                requirePlatform(prior.host_id === null && decideControlAdmission(existing, operation, expectedRevision).ok, 'operation/conflict');
                return existing;
            }
            const user = this.findUser(operation.payload.accountId);
            requirePlatform(user, 'resource/not-found');
            requirePlatform(user.account_revision === expectedRevision, 'revision/conflict');
            let patch;
            switch (operation.type) {
                case 'user.profile.set':
                    patch = { displayName: operation.payload.displayName };
                    break;
                case 'user.role.set':
                    patch = { role: operation.payload.role };
                    break;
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
    changeAccount(actor, accountId, patch) {
        return this.store.transaction(now => {
            this.assertAdmin(actor, now);
            const user = this.findUser(accountId);
            requirePlatform(user, 'resource/not-found');
            return this.applyAccountPatch(actor, user, patch, now);
        });
    }
    applyAccountPatch(actor, user, patch, now, revision, parentOperationId) {
        const accountId = user.account_id;
        const role = patch.role ?? user.role;
        const displayName = patch.displayName ?? user.display_name;
        requirePlatform(patch.status === undefined || patch.status === 'active' || patch.status === 'disabled');
        requirePlatform(user.status !== 'invited' || patch.status !== 'active', 'operation/conflict');
        const status = patch.status === 'active' && user.password_hash === null ? 'invited' : patch.status ?? user.status;
        const policyChanged = role !== user.role || status !== user.status;
        if (revision === undefined && !policyChanged && displayName === user.display_name)
            return accountView(user);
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
            if (status === 'disabled')
                this.invalidateCredentials(accountId, now);
            this.revokeAll(accountId, now, parentOperationId);
            this.accountChanged(accountId, now, parentOperationId);
        }
        else if (displayName !== user.display_name) {
            this.displayNameChanged(accountId, now);
        }
        this.store.audit(now, 'account.update', actor.account.accountId, accountId, JSON.stringify({ role, status }));
        return accountView(next);
    }
    listAccounts(actor) {
        return this.store.transaction(now => {
            this.assertAdmin(actor, now);
            return this.store.db.prepare('SELECT * FROM platform_users ORDER BY username').all().map(accountView);
        });
    }
    findUser(accountId) {
        return this.store.db.prepare('SELECT * FROM platform_users WHERE account_id = ?').get(accountId);
    }
    findUserByName(username) {
        return this.store.db.prepare('SELECT * FROM platform_users WHERE username = ?').get(username);
    }
    validateUser(user) {
        const { accountRevision, ...account } = accountView(user);
        requirePlatform(platformInteger(accountRevision) && accountRevision > 0, 'authority/unavailable');
        requirePlatform(parsePlatformUser({ ...account, passwordHash: user.password_hash }));
    }
    insertUser(username, displayName, role, now) {
        const user = {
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
    issue(user, purpose, now, actor, event) {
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
    adminIssue(actor, accountId, requestId, purpose) {
        return this.store.transaction(now => {
            this.assertAdmin(actor, now);
            const actorId = actor.account.accountId;
            const replay = this.replayIssue(actorId, requestId, [purpose, accountId]);
            if (replay.issue)
                return replay.issue;
            const user = this.findUser(accountId);
            requirePlatform(user, 'resource/not-found');
            requirePlatform(purpose === 'activate' ? user.status === 'invited' : user.status === 'active', 'operation/conflict');
            const issue = this.issue(user, purpose, now, actorId, purpose === 'activate' ? 'account.reinvite' : 'account.reset');
            this.recordIssue(actorId, requestId, replay.hash, issue.credentialId);
            return issue;
        });
    }
    replayIssue(actorId, requestId, parameters) {
        requirePlatform(typeof requestId === 'string' && REQUEST_ID.test(requestId));
        const hash = sha256(JSON.stringify(parameters));
        const prior = this.store.db.prepare(`SELECT c.*, r.parameter_hash FROM platform_credential_requests r
      JOIN platform_credentials c ON c.credential_id = r.credential_id
      WHERE r.actor_id = ? AND r.request_id = ?`).get(actorId, requestId);
        if (!prior)
            return { hash };
        requirePlatform(prior.parameter_hash === hash, 'operation/conflict');
        const user = this.findUser(prior.account_id);
        if (!user)
            throw new Error('Missing platform credential account');
        return { hash, issue: { account: accountView(user), credentialId: prior.credential_id, purpose: prior.purpose,
                expiresAt: prior.expires_at, token: null, replayed: true } };
    }
    recordIssue(actorId, requestId, hash, credentialId) {
        this.store.db.prepare(`INSERT INTO platform_credential_requests (actor_id, request_id, parameter_hash, credential_id)
      VALUES (?, ?, ?, ?)`).run(actorId, requestId, hash, credentialId);
    }
    availableCredential(digest, now, purpose) {
        const credential = this.store.db.prepare(`SELECT * FROM platform_credentials WHERE token_hash = ?
      AND consumed_at IS NULL AND invalidated_at IS NULL AND expires_at > ?`).get(digest, now);
        requirePlatform(credential, 'auth/invalid');
        if (purpose !== undefined) {
            requirePlatform(typeof purpose === 'string' ? credential.purpose === purpose : purpose.includes(credential.purpose), 'auth/invalid');
        }
        const user = this.findUser(credential.account_id);
        requirePlatform(user && (credential.purpose === 'activate' ? user.status === 'invited'
            : user.status === 'active' && (credential.purpose !== 'local-recovery' || user.role === 'admin')), 'auth/invalid');
        return { user, credential };
    }
    invalidateCredentials(accountId, now) {
        this.store.db.prepare(`UPDATE platform_credentials SET invalidated_at = ? WHERE account_id = ?
      AND consumed_at IS NULL AND invalidated_at IS NULL`).run(now, accountId);
    }
    replacePassword(user, hash, now, actor, event) {
        const next = { ...user, password_hash: hash, status: 'active', account_epoch: user.account_epoch + 1,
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
    open(verified, now, fingerprint, refreshToken) {
        const expected = this.passwords.get(verified);
        requirePlatform(expected, 'auth/invalid');
        const user = this.findUser(expected.accountId);
        requirePlatform(user?.status === 'active' && user.password_hash === expected.hash
            && user.account_epoch === expected.epoch, 'auth/invalid');
        this.passwords.delete(verified);
        const accessToken = secret();
        const isApp = fingerprint !== null;
        const session = {
            login_session_id: platformId('ls_'), account_id: user.account_id, client_type: isApp ? 'app' : 'web',
            device_key_fingerprint: fingerprint, access_token_hash: sha256(accessToken),
            refresh_token_hash: refreshToken === null ? null : sha256(refreshToken), rotation: 1, created_at: now, last_active_at: now,
            access_expires_at: now + (isApp ? PLATFORM_APP_ACCESS_MS : PLATFORM_WEB_IDLE_MS),
            absolute_expires_at: now + (isApp ? PLATFORM_APP_ABSOLUTE_MS : PLATFORM_WEB_ABSOLUTE_MS), revoked_at: null,
        };
        this.store.db.prepare(`INSERT INTO platform_login_sessions (login_session_id, account_id, client_type,
      device_key_fingerprint, access_token_hash, refresh_token_hash, rotation, created_at, last_active_at,
      access_expires_at, absolute_expires_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`)
            .run(session.login_session_id, session.account_id, session.client_type, fingerprint, session.access_token_hash, session.refresh_token_hash, now, now, session.access_expires_at, session.absolute_expires_at);
        this.store.audit(now, `login.${session.client_type}.open`, user.account_id, session.login_session_id);
        return { principal: principalView(user, session), accessToken, rotation: session.rotation };
    }
    sessionById(id) {
        return this.store.db.prepare('SELECT * FROM platform_login_sessions WHERE login_session_id = ?').get(id);
    }
    sessionByToken(token, field) {
        const digest = digestToken(token);
        return digest ? this.store.db.prepare(`SELECT * FROM platform_login_sessions WHERE ${field} = ?`).get(digest) : undefined;
    }
    currentRefresh(digest) {
        return this.store.db.prepare(`SELECT * FROM platform_login_sessions WHERE client_type = 'app' AND refresh_token_hash = ?`)
            .get(digest);
    }
    appKeyMatches(session, fingerprint) {
        return session.client_type === 'app' && session.device_key_fingerprint !== null
            && (fingerprint === undefined || fingerprint === session.device_key_fingerprint);
    }
    liveUser(session, now, checkAccess) {
        if (session.revoked_at !== null || now >= session.absolute_expires_at || (checkAccess && now >= session.access_expires_at))
            return undefined;
        const user = this.findUser(session.account_id);
        return user?.status === 'active' ? user : undefined;
    }
    currentActor(principal, now) {
        const session = this.sessionById(principal.loginSessionId);
        requirePlatform(session && session.account_id === principal.account.accountId && session.client_type === principal.clientType
            && session.device_key_fingerprint === principal.deviceKeyFingerprint && session.rotation === principal.rotation, 'auth/invalid');
        const user = this.liveUser(session, now, true);
        requirePlatform(user && user.account_epoch === principal.account.accountEpoch, 'auth/invalid');
        return user;
    }
    assertAdmin(actor, now) {
        const user = this.currentActor(actor, now);
        requirePlatform(user.role === 'admin' && actor.clientType === 'web', 'permission/denied');
    }
    revokeSession(id, accountId, now, parentOperationId) {
        const result = this.store.db.prepare('UPDATE platform_login_sessions SET revoked_at = ? WHERE login_session_id = ? AND revoked_at IS NULL')
            .run(now, id);
        if (result.changes > 0)
            this.revoke(id, accountId, now, parentOperationId);
    }
    revokeAll(accountId, now, parentOperationId) {
        const sessions = this.store.db.prepare(`SELECT login_session_id FROM platform_login_sessions
      WHERE account_id = ? AND revoked_at IS NULL AND absolute_expires_at > ?`).all(accountId, now);
        for (const session of sessions)
            this.revokeSession(session.login_session_id, accountId, now, parentOperationId);
    }
    retrySession(digest, now) {
        const retry = this.refreshRetries.get(digest);
        if (!retry)
            return undefined;
        if (retry.expiresAt <= now || retry.monotonicDeadline <= performance.now()) {
            this.refreshRetries.delete(digest);
            return undefined;
        }
        const session = this.sessionById(retry.sessionId);
        // The cache can observe an uncommitted response. Both replacement digests fence rollback and a later rotation.
        if (!session || session.client_type !== 'app' || session.account_id !== retry.accountId
            || session.device_key_fingerprint !== retry.fingerprint || session.rotation !== retry.reply.rotation
            || session.access_token_hash !== retry.accessHash || session.refresh_token_hash !== retry.refreshHash)
            return undefined;
        return { retry, session };
    }
    rememberRetry(digest, retry, now) {
        for (const [key, item] of this.refreshRetries) {
            if (item.expiresAt <= now)
                this.refreshRetries.delete(key);
        }
        if (this.refreshRetries.size >= MAX_REFRESH_REPLIES) {
            const oldest = this.refreshRetries.keys().next().value;
            if (oldest !== undefined)
                this.refreshRetries.delete(oldest);
        }
        this.refreshRetries.set(digest, retry);
        if (!this.refreshExpiryTimer)
            this.expireRetries();
    }
    expireRetries() {
        // Keep the wall-clock validity check in retrySession; this timer clears idle memory even if the wall clock moves.
        const now = performance.now();
        let next = Infinity;
        for (const [key, item] of this.refreshRetries) {
            if (item.monotonicDeadline <= now)
                this.refreshRetries.delete(key);
            else
                next = Math.min(next, item.monotonicDeadline);
        }
        if (Number.isFinite(next)) {
            this.refreshExpiryTimer = setTimeout(() => {
                this.refreshExpiryTimer = undefined;
                this.expireRetries();
            }, Math.ceil(next - now)).unref();
        }
    }
    rateLimit(kind, source, subject, sourceLimit, subjectLimit) {
        // Commit attempt consumption before the authentication transaction so failures count.
        const bucket = (scope, value) => `auth:${kind}:${scope}:${sha256(value)}`;
        this.store.rate(bucket('source', source), sourceLimit, ATTEMPT_WINDOW_MS);
        if (subject !== null)
            this.store.rate(bucket('subject', subject), subjectLimit, ATTEMPT_WINDOW_MS);
    }
    async derive(password, salt) {
        if (this.hashesInFlight >= MAX_HASHES_IN_FLIGHT)
            throw new PlatformHttpError('rate/limited');
        const message = Buffer.from(password, 'utf8');
        this.hashesInFlight += 1;
        try {
            return await new Promise((resolve, reject) => argon2('argon2id', {
                message, nonce: salt, memory: 65_536, passes: 3, parallelism: 1, tagLength: 32,
            }, (error, derived) => error ? reject(error) : resolve(derived)));
        }
        finally {
            message.fill(0);
            this.hashesInFlight -= 1;
        }
    }
    async hashPassword(password) {
        const salt = randomBytes(16);
        const tag = await this.derive(password, salt);
        try {
            return `${PHC_PREFIX}${base64(salt)}$${base64(tag)}`;
        }
        finally {
            tag.fill(0);
        }
    }
    async passwordMatches(password, hash) {
        const { salt, tag } = hash === null ? { salt: DUMMY_SALT, tag: DUMMY_TAG } : parsePasswordHash(hash);
        const derived = await this.derive(password, salt);
        try {
            return timingSafeEqual(derived, tag) && hash !== null;
        }
        finally {
            derived.fill(0);
        }
    }
}
