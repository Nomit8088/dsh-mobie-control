import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { CONNECTION_BOT_LIMIT, CONNECTION_GRANT_LIMIT, CONNECTION_RESOURCE_LIMIT, CONNECTION_SEARCH_LIMIT, isGitHubAppInstallationUrl, isPlatformBase64url, } from '@dsh-mobile/protocol';
import { PlatformHttpError, platformId, requirePlatform, sha256 } from "./platform-common.js";
import { GitHubConnectorError } from "./github-connector.js";
const ATTEMPT_LIFETIME_MS = 10 * 60_000;
const ATTEMPT_RETENTION_MS = 15 * 60_000;
const REFRESH_MARGIN_MS = 30_000;
const REFRESH_CLAIM_MS = 45_000;
const repositoryId = (repository) => `${repository.installationId}:${repository.id}`;
const botKey = ({ nodeId, botId }) => `${nodeId}:${botId}`;
function providerFailure(error) {
    if (error instanceof GitHubConnectorError) {
        if (error.code === 'rate-limited' || error.code === 'limit-exceeded')
            return new PlatformHttpError('rate/limited');
        if (error.code === 'forbidden' || error.code === 'not-found')
            return new PlatformHttpError('permission/denied');
    }
    return new PlatformHttpError('authority/unavailable');
}
export class PlatformConnections {
    #key;
    #provider;
    #installationUrl;
    store;
    control;
    bots;
    #inFlight = 0;
    constructor(store, control, bots, options) {
        if (options && options.encryptionKey.byteLength !== 32)
            throw new Error('connector encryption key must be 32 bytes');
        const installationUrl = options?.appSlug === undefined ? null : `https://github.com/apps/${options.appSlug}/installations/new`;
        if (installationUrl !== null && !isGitHubAppInstallationUrl(installationUrl))
            throw new Error('invalid GitHub App slug');
        this.#installationUrl = installationUrl;
        this.store = store;
        this.control = control;
        this.bots = bots;
        this.#key = options ? Buffer.from(options.encryptionKey) : null;
        this.#provider = options?.provider ?? null;
    }
    get enabled() { return this.#provider !== null; }
    provider() {
        requirePlatform(this.#provider, 'authority/unavailable');
        return this.#provider;
    }
    associatedData(accountId, id) {
        return Buffer.from(JSON.stringify(['cetus/connector/github/v1', this.store.issuer, accountId, id]));
    }
    encrypt(accountId, id, plaintext) {
        requirePlatform(this.#key, 'authority/unavailable');
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', this.#key, iv);
        cipher.setAAD(this.associatedData(accountId, id));
        const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
        return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url');
    }
    decrypt(accountId, id, sealed) {
        requirePlatform(this.#key, 'authority/unavailable');
        try {
            const buffer = Buffer.from(sealed, 'base64url');
            const decipher = createDecipheriv('aes-256-gcm', this.#key, buffer.subarray(0, 12));
            decipher.setAAD(this.associatedData(accountId, id));
            decipher.setAuthTag(buffer.subarray(12, 28));
            return Buffer.concat([decipher.update(buffer.subarray(28)), decipher.final()]).toString('utf8');
        }
        catch {
            throw new PlatformHttpError('authority/unavailable');
        }
    }
    connection(accountId, connectionId) {
        return (connectionId === undefined
            ? this.store.db.prepare("SELECT * FROM platform_connections WHERE account_id=? AND connector_id='github'").get(accountId)
            : this.store.db.prepare('SELECT * FROM platform_connections WHERE account_id=? AND connection_id=?').get(accountId, connectionId));
    }
    getConnection(accountId, connectionId) {
        const row = this.connection(accountId, connectionId);
        requirePlatform(row, 'resource/not-found');
        return row;
    }
    visibleBots(accountId, now) {
        if (!this.bots.accountHasConnectorPermission(accountId))
            return [];
        return this.bots.appBots(accountId, now).bots;
    }
    view(row, now, bots = this.visibleBots(row.account_id, now)) {
        const epochs = new Map(bots.map(item => [botKey({ nodeId: item.nodeId, botId: item.bot.botId }), item.grantEpoch]));
        const grants = this.store.db.prepare(`SELECT node_id, bot_id, bot_grant_epoch, resource_ids
      FROM platform_connection_grants WHERE account_id=? AND connection_id=? ORDER BY node_id, bot_id`)
            .all(row.account_id, row.connection_id);
        return {
            connectorId: 'github', connectionId: row.connection_id, label: row.label, revision: row.revision,
            state: row.reauthorize === 1 || row.refresh_expires_at <= now ? 'reauthorize' : 'connected',
            grants: grants.flatMap(grant => {
                const bot = { nodeId: grant.node_id, botId: grant.bot_id };
                return epochs.get(botKey(bot)) === grant.bot_grant_epoch
                    ? [{ ...bot, resourceIds: JSON.parse(grant.resource_ids) }] : [];
            }),
        };
    }
    liveIdentity(identity, now) {
        const account = this.store.db.prepare(`SELECT u.account_epoch FROM platform_login_sessions AS s
      JOIN platform_users AS u ON u.account_id=s.account_id JOIN platform_login_devices AS d ON d.login_session_id=s.login_session_id
      WHERE s.login_session_id=? AND s.account_id=? AND s.client_type='app' AND s.revoked_at IS NULL AND s.absolute_expires_at>?
        AND s.device_key_fingerprint=? AND d.device_id=? AND d.key_fingerprint=? AND u.status='active'`)
            .get(identity.loginId, identity.accountId, now, identity.keyFingerprint, identity.deviceId, identity.keyFingerprint);
        requirePlatform(typeof account?.account_epoch === 'number', 'auth/invalid');
        const phone = this.control.overlayPhone(identity.accountId, identity.registrationId);
        requirePlatform(phone && phone.deviceId === identity.deviceId && phone.deviceKeyFingerprint === identity.keyFingerprint
            && phone.approval === 'approved' && phone.status === 'enabled', 'device/not-approved');
        return { ...identity, accountEpoch: account.account_epoch, registrationEpoch: phone.registrationEpoch };
    }
    recheck(identity, now) {
        const current = this.liveIdentity(identity, now);
        requirePlatform(current.accountEpoch === identity.accountEpoch && current.registrationEpoch === identity.registrationEpoch, 'auth/invalid');
    }
    start(identity, now) {
        const provider = this.provider();
        const connection = this.connection(identity.accountId);
        const attemptId = platformId('cat_');
        const state = randomBytes(32).toString('base64url');
        const verifier = randomBytes(32).toString('base64url');
        const codeChallenge = createHash('sha256').update(verifier).digest('base64url');
        const authorizationUrl = provider.authorizeUrl({ state, codeChallenge }).href;
        const expiresAt = now + ATTEMPT_LIFETIME_MS;
        this.store.db.prepare('DELETE FROM platform_connection_attempts WHERE expires_at <= ?').run(now - ATTEMPT_RETENTION_MS);
        this.store.db.prepare(`UPDATE platform_connection_attempts SET status='failed', verifier=NULL
      WHERE account_id=? AND status IN ('pending','exchanging')`).run(identity.accountId);
        this.store.db.prepare(`INSERT INTO platform_connection_attempts
      (attempt_id,state_digest,account_id,account_epoch,login_id,device_id,key_fingerprint,registration_id,registration_epoch,
       expected_connection_id,expected_revision,verifier,expires_at,status)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'pending')`).run(attemptId, sha256(state), identity.accountId, identity.accountEpoch, identity.loginId, identity.deviceId, identity.keyFingerprint, identity.registrationId, identity.registrationEpoch, connection?.connection_id ?? null, connection?.revision ?? null, this.encrypt(identity.accountId, attemptId, verifier), expiresAt);
        return { action: 'start', attemptId, authorizationUrl, expiresAt };
    }
    status(identity, attemptId, now) {
        const row = this.store.db.prepare(`SELECT * FROM platform_connection_attempts
      WHERE attempt_id=? AND account_id=? AND account_epoch=? AND login_id=? AND device_id=? AND key_fingerprint=?
        AND registration_id=? AND registration_epoch=?`).get(attemptId, identity.accountId, identity.accountEpoch, identity.loginId, identity.deviceId, identity.keyFingerprint, identity.registrationId, identity.registrationEpoch);
        requirePlatform(row, 'resource/not-found');
        if (row.status === 'connected' && row.result_connection_id && this.connection(identity.accountId, row.result_connection_id)) {
            return { action: 'status', state: 'connected', connectionId: row.result_connection_id };
        }
        const state = row.expires_at <= now ? 'expired' : row.status === 'failed' || row.status === 'connected' ? 'failed' : 'pending';
        return { action: 'status', state, connectionId: null };
    }
    async handle(identity, request) {
        const current = this.store.transaction(now => this.liveIdentity(identity, now));
        if (request.action === 'resources' || (request.action === 'grant' && request.resourceIds.length > 0)) {
            return this.withProvider(async () => this.resourcesOrGrant(current, request));
        }
        return this.store.transaction(now => {
            this.recheck(current, now);
            switch (request.action) {
                case 'list': {
                    const row = this.connection(current.accountId);
                    const bots = this.visibleBots(current.accountId, now);
                    return { action: 'list', enabledConnectors: this.enabled ? ['github'] : [], connections: row ? [this.view(row, now, bots)] : [],
                        bots: bots.slice(0, CONNECTION_BOT_LIMIT).map(item => ({ nodeId: item.nodeId, botId: item.bot.botId, displayName: item.bot.displayName })) };
                }
                case 'start': return this.start(current, now);
                case 'installation': return { action: 'installation', installationUrl: this.#installationUrl };
                case 'status': return this.status(current, request.attemptId, now);
                case 'grant': return this.saveGrant(current, request, now);
                case 'disconnect': {
                    const row = this.getConnection(current.accountId, request.connectionId);
                    requirePlatform(row.revision === request.revision, 'revision/conflict');
                    this.store.db.prepare('DELETE FROM platform_connections WHERE account_id=? AND connection_id=?').run(current.accountId, request.connectionId);
                    this.store.db.prepare(`UPDATE platform_connection_attempts SET status='failed', verifier=NULL
            WHERE account_id=? AND status IN ('pending','exchanging')`).run(current.accountId);
                    this.store.audit(now, 'connector.disconnect', current.accountId, request.connectionId);
                    return { action: 'disconnect', connectionId: request.connectionId };
                }
            }
        });
    }
    saveGrant(identity, request, now) {
        const row = this.getConnection(identity.accountId, request.connectionId);
        requirePlatform(row.revision === request.revision, 'revision/conflict');
        if (request.resourceIds.length) {
            const visible = this.visibleBots(identity.accountId, now);
            const bot = visible.find(item => item.nodeId === request.nodeId && item.bot.botId === request.botId);
            requirePlatform(bot, 'permission/denied');
            // Stale grants for revoked platform Bot access must never consume the account's grant quota permanently.
            const visibleEpochs = new Map(visible.map(item => [botKey({ nodeId: item.nodeId, botId: item.bot.botId }), item.grantEpoch]));
            const saved = this.store.db.prepare(`SELECT node_id, bot_id, bot_grant_epoch FROM platform_connection_grants
        WHERE account_id=? AND connection_id=?`).all(identity.accountId, request.connectionId);
            const remove = this.store.db.prepare('DELETE FROM platform_connection_grants WHERE account_id=? AND connection_id=? AND node_id=? AND bot_id=?');
            const active = saved.filter(grant => {
                if (visibleEpochs.get(botKey({ nodeId: grant.node_id, botId: grant.bot_id })) === grant.bot_grant_epoch)
                    return true;
                remove.run(identity.accountId, request.connectionId, grant.node_id, grant.bot_id);
                return false;
            });
            requirePlatform(active.length < CONNECTION_GRANT_LIMIT || active.some(grant => grant.node_id === request.nodeId && grant.bot_id === request.botId), 'rate/limited');
            this.store.db.prepare(`INSERT INTO platform_connection_grants VALUES (?,?,?,?,?,?)
        ON CONFLICT(account_id,connection_id,node_id,bot_id) DO UPDATE SET bot_grant_epoch=excluded.bot_grant_epoch,resource_ids=excluded.resource_ids`)
                .run(identity.accountId, request.connectionId, request.nodeId, request.botId, bot.grantEpoch, JSON.stringify(request.resourceIds));
        }
        else {
            this.store.db.prepare('DELETE FROM platform_connection_grants WHERE account_id=? AND connection_id=? AND node_id=? AND bot_id=?')
                .run(identity.accountId, request.connectionId, request.nodeId, request.botId);
        }
        this.store.db.prepare('UPDATE platform_connections SET revision=revision+1 WHERE account_id=? AND connection_id=?').run(identity.accountId, row.connection_id);
        this.store.audit(now, request.resourceIds.length ? 'connector.bot-grant' : 'connector.bot-revoke', identity.accountId, row.connection_id);
        return { action: 'grant', connection: this.view(this.getConnection(identity.accountId, row.connection_id), now) };
    }
    async resourcesOrGrant(identity, request) {
        const row = this.store.transaction(now => {
            this.recheck(identity, now);
            const row = this.getConnection(identity.accountId, request.connectionId);
            if (request.action === 'grant')
                requirePlatform(row.revision === request.revision, 'revision/conflict');
            return row;
        });
        const { repositories } = await this.repositories(row, now => this.recheck(identity, now));
        return this.store.transaction(now => {
            this.recheck(identity, now);
            this.assertRevision(row);
            if (request.action === 'grant') {
                const allowed = new Set(repositories.map(repositoryId));
                requirePlatform(request.resourceIds.every(id => allowed.has(id)), 'permission/denied');
                return this.saveGrant(identity, request, now);
            }
            return { action: 'resources', connectionId: row.connection_id, revision: row.revision,
                resources: repositories.map(repository => ({ id: repositoryId(repository), label: repository.fullName })) };
        });
    }
    assertRevision(row) {
        const current = this.getConnection(row.account_id, row.connection_id);
        requirePlatform(current.revision === row.revision && current.reauthorize === 0, 'revision/conflict');
    }
    reauthorize(row, credential) {
        this.store.transaction(() => {
            this.store.db.prepare(`UPDATE platform_connections SET reauthorize=1,revision=revision+1,refresh_claim=NULL,refresh_claim_until=NULL
        WHERE account_id=? AND connection_id=? AND credential=? AND reauthorize=0`).run(row.account_id, row.connection_id, credential);
        });
    }
    async accessToken(row, authorize) {
        const state = this.store.transaction(now => {
            authorize(now);
            this.assertRevision(row);
            const latest = this.getConnection(row.account_id, row.connection_id);
            requirePlatform(latest.refresh_expires_at > now, 'permission/denied');
            const tokens = JSON.parse(this.decrypt(row.account_id, row.connection_id, latest.credential));
            if (latest.access_expires_at > now + REFRESH_MARGIN_MS)
                return { latest, tokens, claim: null };
            requirePlatform(!latest.refresh_claim_until || latest.refresh_claim_until <= now, 'authority/unavailable');
            const claim = platformId('refresh_');
            this.store.db.prepare('UPDATE platform_connections SET refresh_claim=?,refresh_claim_until=? WHERE account_id=? AND connection_id=?')
                .run(claim, now + REFRESH_CLAIM_MS, row.account_id, row.connection_id);
            return { latest, tokens, claim };
        });
        if (!state.claim)
            return { token: state.tokens.accessToken, credential: state.latest.credential };
        try {
            this.store.transaction(now => { authorize(now); this.assertRevision(row); });
            const tokens = await this.provider().refreshToken(state.tokens.refreshToken);
            const credential = this.encrypt(row.account_id, row.connection_id, JSON.stringify(tokens));
            // Preserve a valid rotated token if only a grant changed mid-flight. A disconnected or reauthorized row never receives it.
            this.store.transaction(() => {
                const result = this.store.db.prepare(`UPDATE platform_connections SET credential=?,access_expires_at=?,refresh_expires_at=?,
          refresh_claim=NULL,refresh_claim_until=NULL WHERE account_id=? AND connection_id=? AND refresh_claim=? AND credential=?`)
                    .run(credential, tokens.expiresAt, tokens.refreshExpiresAt, row.account_id, row.connection_id, state.claim, state.latest.credential);
                requirePlatform(result.changes === 1, 'revision/conflict');
            });
            return { token: tokens.accessToken, credential };
        }
        catch (error) {
            if (error instanceof GitHubConnectorError && error.code === 'unauthorized')
                this.reauthorize(row, state.latest.credential);
            this.store.transaction(() => {
                this.store.db.prepare('UPDATE platform_connections SET refresh_claim=NULL,refresh_claim_until=NULL WHERE account_id=? AND connection_id=? AND refresh_claim=?')
                    .run(row.account_id, row.connection_id, state.claim);
            });
            throw error instanceof PlatformHttpError ? error : providerFailure(error);
        }
    }
    async repositories(row, authorize) {
        const provider = this.provider();
        const { token, credential } = await this.accessToken(row, authorize);
        this.store.transaction(now => { authorize(now); this.assertRevision(row); });
        try {
            const repositories = await provider.listRepositories(token);
            requirePlatform(repositories.length <= CONNECTION_RESOURCE_LIMIT, 'rate/limited');
            return { repositories, token, credential };
        }
        catch (error) {
            if (error instanceof GitHubConnectorError && error.code === 'unauthorized')
                this.reauthorize(row, credential);
            throw error instanceof PlatformHttpError ? error : providerFailure(error);
        }
    }
    withinAttempt(row, now) {
        requirePlatform(row.expires_at > now, 'auth/expired');
        this.recheck({ accountId: row.account_id, loginId: row.login_id, deviceId: row.device_id, keyFingerprint: row.key_fingerprint,
            registrationId: row.registration_id, accountEpoch: row.account_epoch, registrationEpoch: row.registration_epoch }, now);
        const current = this.connection(row.account_id);
        requirePlatform((current?.connection_id ?? null) === row.expected_connection_id && (current?.revision ?? null) === row.expected_revision, 'revision/conflict');
    }
    recheckExchange(row, now) {
        this.withinAttempt(row, now);
        const active = this.store.db.prepare('SELECT status FROM platform_connection_attempts WHERE attempt_id=?').get(row.attempt_id);
        requirePlatform(active?.status === 'exchanging', 'revision/conflict');
    }
    async complete(state, code) {
        if (!isPlatformBase64url(state, 32) || (code !== null && !/^[A-Za-z0-9_-]{1,512}$/.test(code)))
            return false;
        return this.withProvider(async () => {
            const claimed = this.store.transaction(now => {
                const row = this.store.db.prepare('SELECT * FROM platform_connection_attempts WHERE state_digest=?').get(sha256(state));
                if (!row || row.status !== 'pending' || !row.verifier)
                    return null;
                try {
                    this.withinAttempt(row, now);
                }
                catch (error) {
                    if (!(error instanceof PlatformHttpError))
                        throw error;
                    this.failAttempt(row.attempt_id);
                    return null;
                }
                if (!code) {
                    this.failAttempt(row.attempt_id);
                    return null;
                }
                const codeVerifier = this.decrypt(row.account_id, row.attempt_id, row.verifier);
                this.store.db.prepare("UPDATE platform_connection_attempts SET status='exchanging',verifier=NULL WHERE attempt_id=?").run(row.attempt_id);
                return { row, code, codeVerifier };
            });
            if (!claimed)
                return false;
            const { row } = claimed;
            try {
                const provider = this.provider();
                const tokens = await provider.exchangeCode({ code: claimed.code, codeVerifier: claimed.codeVerifier });
                this.store.transaction(now => this.recheckExchange(row, now));
                const user = await provider.getUser(tokens.accessToken);
                return this.store.transaction(now => {
                    this.recheckExchange(row, now);
                    const previous = this.connection(row.account_id);
                    requirePlatform(!previous || previous.external_id === user.id, 'revision/conflict');
                    const connectionId = previous?.connection_id ?? platformId('conn_');
                    const credential = this.encrypt(row.account_id, connectionId, JSON.stringify(tokens));
                    if (previous) {
                        this.store.db.prepare(`UPDATE platform_connections SET label=?,credential=?,access_expires_at=?,refresh_expires_at=?,
              reauthorize=0,refresh_claim=NULL,refresh_claim_until=NULL,revision=revision+1 WHERE account_id=? AND connection_id=?`)
                            .run(user.login, credential, tokens.expiresAt, tokens.refreshExpiresAt, row.account_id, connectionId);
                    }
                    else {
                        this.store.db.prepare(`INSERT INTO platform_connections (account_id,connection_id,connector_id,external_id,label,revision,
              credential,access_expires_at,refresh_expires_at) VALUES (?,?,'github',?,?,1,?,?,?)`)
                            .run(row.account_id, connectionId, user.id, user.login, credential, tokens.expiresAt, tokens.refreshExpiresAt);
                    }
                    this.store.db.prepare("UPDATE platform_connection_attempts SET status='connected',result_connection_id=? WHERE attempt_id=?")
                        .run(connectionId, row.attempt_id);
                    this.store.audit(now, 'connector.connect', row.account_id, connectionId);
                    return true;
                });
            }
            catch {
                this.store.transaction(() => this.failAttempt(row.attempt_id));
                return false;
            }
        });
    }
    failAttempt(id) {
        this.store.db.prepare("UPDATE platform_connection_attempts SET status='failed',verifier=NULL WHERE attempt_id=? AND status IN ('pending','exchanging')").run(id);
    }
    async search(lease, query, authorize) {
        this.provider();
        return this.withProvider(async () => {
            const snapshot = this.store.transaction(now => {
                authorize(now);
                const row = this.connection(lease.accountId);
                if (!row || row.reauthorize || row.refresh_expires_at <= now)
                    return null;
                const grant = this.store.db.prepare(`SELECT resource_ids FROM platform_connection_grants
          WHERE account_id=? AND connection_id=? AND node_id=? AND bot_id=? AND bot_grant_epoch=?`)
                    .get(lease.accountId, row.connection_id, lease.nodeId, lease.botId, lease.authEpoch.botGrant);
                return grant ? { row, granted: new Set(JSON.parse(grant.resource_ids)) } : null;
            });
            if (!snapshot)
                return { items: [] };
            const { row, granted } = snapshot;
            const { repositories, token, credential } = await this.repositories(row, authorize);
            const allowed = repositories.filter(repository => granted.has(repositoryId(repository)));
            const items = [];
            try {
                for (let offset = 0; offset < allowed.length && items.length < CONNECTION_SEARCH_LIMIT; offset += 4) {
                    this.store.transaction(now => { authorize(now); this.assertRevision(row); });
                    const results = await Promise.allSettled(allowed.slice(offset, offset + 4)
                        .map(repository => this.provider().listRepositoryItems(token, repository, query, CONNECTION_SEARCH_LIMIT)));
                    for (const result of results) {
                        if (result.status === 'rejected')
                            throw result.reason;
                        items.push(...result.value);
                    }
                }
                this.store.transaction(now => { authorize(now); this.assertRevision(row); });
                return { items: items.slice(0, CONNECTION_SEARCH_LIMIT) };
            }
            catch (error) {
                if (error instanceof GitHubConnectorError && error.code === 'unauthorized')
                    this.reauthorize(row, credential);
                throw error instanceof PlatformHttpError ? error : providerFailure(error);
            }
        });
    }
    async withProvider(operation) {
        requirePlatform(this.#inFlight < 8, 'rate/limited');
        ++this.#inFlight;
        try {
            return await operation();
        }
        finally {
            --this.#inFlight;
        }
    }
}
