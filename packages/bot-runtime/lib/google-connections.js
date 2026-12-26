import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { BOT_GOOGLE_CALLBACK_PATH, BOT_GOOGLE_SERVICES, BotError, isBotGoogleAuthorizationUrl, isPlatformBase64url, isPublicPlatformOrigin, } from "@dsh-mobile/protocol";
import { GoogleApi, GoogleApiError } from "./google-api.js";
const ATTEMPT_TTL_MS = 10 * 60_000;
const REFRESH_MARGIN_MS = 30_000;
const MAX_ATTEMPTS = 256;
const digest = (value) => createHash("sha256").update(value).digest("base64url");
const orderedServices = (values) => BOT_GOOGLE_SERVICES.filter(service => values.includes(service));
export class BotGoogleConnections {
    options;
    store;
    platformId;
    platformOrigin;
    assertAccess;
    now;
    #api;
    #encryptionKey;
    #attempts = new Map();
    #refreshes = new Map();
    #shutdown = new AbortController();
    constructor(options, store, platformId, platformOrigin, assertAccess, now) {
        this.options = options;
        this.store = store;
        this.platformId = platformId;
        this.platformOrigin = platformOrigin;
        this.assertAccess = assertAccess;
        this.now = now;
        if (!isPublicPlatformOrigin(options.publicOrigin) || options.publicOrigin === platformOrigin || options.encryptionKey.length !== 32) {
            throw new Error("Google requires a separate public Bot HTTPS origin and a 32-byte encryption key");
        }
        this.#encryptionKey = Buffer.from(options.encryptionKey);
        this.#api = new GoogleApi({ clientId: options.clientId, clientSecret: options.clientSecret,
            redirectUri: options.publicOrigin + BOT_GOOGLE_CALLBACK_PATH }, options.fetch);
    }
    get hasActiveWork() { return this.#refreshes.size > 0; }
    close() {
        this.#shutdown.abort();
        for (const attempt of this.#attempts.values())
            attempt.controller.abort();
        this.#attempts.clear();
    }
    accountKey(actor) {
        return JSON.stringify([this.platformId, this.platformOrigin, actor.nodeId, actor.accountId]);
    }
    owner(session) {
        const { authEpoch } = session;
        return JSON.stringify([session.nodeId, session.accountId, session.botId, session.loginSessionId,
            session.registrationId, session.deviceId, session.deviceKeyFingerprint,
            authEpoch.account, authEpoch.node, authEpoch.registration, authEpoch.botGrant]);
    }
    aad(key, revision) {
        return Buffer.from(JSON.stringify(["cetus/google-connection/v1", key, revision]));
    }
    open(key, row) {
        if (row.sealed === null)
            return null;
        try {
            const bytes = Buffer.from(row.sealed, "base64url");
            const decipher = createDecipheriv("aes-256-gcm", this.#encryptionKey, bytes.subarray(0, 12));
            decipher.setAAD(this.aad(key, row.revision));
            decipher.setAuthTag(bytes.subarray(12, 28));
            return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8"));
        }
        catch {
            throw new BotError("authority/unavailable", "Google connection credentials are unavailable");
        }
    }
    save(key, row, record, changed) {
        const revision = row.revision + Number(changed);
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", this.#encryptionKey, iv);
        cipher.setAAD(this.aad(key, revision));
        const encrypted = Buffer.concat([cipher.update(JSON.stringify(record), "utf8"), cipher.final()]);
        this.store.write(key, row, { revision, sealed: Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url") });
    }
    currentEpoch(record, actor) {
        return record.accountEpoch === actor.authEpoch.account && record.nodeEpoch === actor.authEpoch.node;
    }
    usable(record, actor) {
        return this.currentEpoch(record, actor) && record.clientId === this.options.clientId && Boolean(record.refreshToken);
    }
    grantServices(record, actor) {
        if (!this.currentEpoch(record, actor))
            return [];
        const override = record.grants.find(item => item.botId === actor.botId && item.epoch === actor.authEpoch.botGrant);
        if (!override)
            return record.services;
        return record.services.filter(service => override.services.includes(service));
    }
    view(session, key) {
        const row = this.store.get(key);
        const record = this.open(key, row);
        if (!record)
            return null;
        return { email: record.email, revision: row.revision, state: this.usable(record, session) ? "connected" : "reauthorize",
            services: record.services, grantedServices: this.grantServices(record, session) };
    }
    request(session, request) {
        this.assertAccess(session);
        const key = this.accountKey(session);
        switch (request.action) {
            case "view": return { action: request.action, connection: this.view(session, key) };
            case "start": return this.start(session, key, request.services);
            case "status":
            case "cancel": {
                const attempt = this.#attempts.get(request.attemptId);
                if (!attempt || attempt.owner !== this.owner(session) || attempt.expiresAt <= this.now()) {
                    return { action: request.action, state: "expired" };
                }
                if (request.action === "cancel" && attempt.status === "pending")
                    this.endAttempt(attempt, "cancelled");
                return { action: request.action, state: attempt.status };
            }
            case "grant": {
                const row = this.store.get(key);
                const record = this.open(key, row);
                if (!record || row.revision !== request.revision)
                    throw new BotError("google/connection-conflict");
                if (request.services.length > 0 && (!this.usable(record, session) || request.services.some(service => !record.services.includes(service)))) {
                    throw new BotError("permission/denied", "Google authorization is required for those services");
                }
                const grants = record.grants.filter(grant => grant.botId !== session.botId);
                const nextServices = orderedServices(request.services);
                const matchesAll = nextServices.length === record.services.length
                    && record.services.every(service => nextServices.includes(service));
                if (!matchesAll) {
                    grants.push({ botId: session.botId, epoch: session.authEpoch.botGrant, services: nextServices });
                }
                this.save(key, row, { ...record, grants }, true);
                this.#changes.set(JSON.stringify([key, session.botId]), row.revision + 1);
                return { action: request.action, connection: this.view(session, key) };
            }
            case "disconnect": {
                const row = this.store.get(key);
                if (!row.sealed || row.revision !== request.revision)
                    throw new BotError("google/connection-conflict");
                this.store.write(key, row, { revision: row.revision + 1, sealed: null });
                this.#changes.set(key, row.revision + 1);
                for (const attempt of this.#attempts.values()) {
                    if (attempt.accountKey === key && attempt.status === "pending")
                        this.endAttempt(attempt, "cancelled");
                }
                return { action: request.action, connection: null };
            }
        }
    }
    start(session, key, services) {
        const now = this.now();
        const owner = this.owner(session);
        for (const [id, attempt] of this.#attempts) {
            if (attempt.expiresAt <= now || attempt.owner === owner) {
                this.endAttempt(attempt, "cancelled");
                this.#attempts.delete(id);
            }
            else if (attempt.accountKey === key && attempt.status === "pending") {
                throw new BotError("transport/rate-limited", "A Google authorization is already in progress for this account");
            }
        }
        if (this.#attempts.size >= MAX_ATTEMPTS)
            throw new BotError("transport/rate-limited");
        const row = this.store.get(key);
        const record = this.open(key, row);
        const expiresAt = Math.min(now + ATTEMPT_TTL_MS, session.leaseExpiresAt, session.loginAbsoluteExpiresAt);
        if (expiresAt <= now)
            throw new BotError("auth/expired");
        const attemptId = randomBytes(16).toString("base64url");
        const state = randomBytes(32).toString("base64url");
        const verifier = randomBytes(32).toString("base64url");
        const requested = orderedServices([...services, ...(record?.services ?? [])]);
        const authorizationUrl = this.#api.authorizationUrl(state, digest(verifier), requested, record?.email);
        if (!isBotGoogleAuthorizationUrl(authorizationUrl))
            throw new BotError("authority/unavailable");
        this.#attempts.set(attemptId, { session, owner, accountKey: key, stateDigest: digest(state), expectedRevision: row.revision,
            services: requested, expiresAt, verifier, status: "pending", controller: new AbortController() });
        return { action: "start", attemptId, expiresAt, authorizationUrl };
    }
    endAttempt(attempt, state) {
        attempt.status = state;
        attempt.verifier = null;
        attempt.controller.abort();
    }
    checkAttempt(attempt) {
        attempt.controller.signal.throwIfAborted();
        this.assertAccess(attempt.session);
        if (attempt.expiresAt <= this.now())
            throw new BotError("auth/expired");
        if (attempt.expectedRevision !== this.store.get(attempt.accountKey).revision)
            throw new BotError("google/connection-conflict");
    }
    async callback(params) {
        const [state, duplicateState] = params.getAll("state");
        if (duplicateState !== undefined || !isPlatformBase64url(state, 32))
            return false;
        const stateDigest = digest(state);
        const attempt = [...this.#attempts.values()].find(entry => entry.stateDigest === stateDigest);
        if (!attempt?.verifier || attempt.status !== "pending")
            return false;
        const codes = params.getAll("code");
        const errors = params.getAll("error");
        if (errors.length === 1 && codes.length === 0) {
            this.endAttempt(attempt, errors[0] === "access_denied" ? "cancelled" : "failed");
            return false;
        }
        if (errors.length || codes.length !== 1 || !codes[0])
            return false;
        const verifier = attempt.verifier;
        attempt.verifier = null;
        try {
            this.checkAttempt(attempt);
            const tokens = await this.#api.exchange(codes[0], verifier, attempt.controller.signal);
            this.checkAttempt(attempt);
            const identity = await this.#api.identity(tokens.accessToken, attempt.controller.signal);
            this.checkAttempt(attempt);
            const key = attempt.accountKey;
            const row = this.store.get(key);
            const previous = this.open(key, row);
            if (previous && previous.subject !== identity.subject)
                throw new BotError("permission/denied");
            const services = attempt.services.filter(service => tokens.services?.includes(service));
            const sameClient = previous?.clientId === this.options.clientId;
            const refreshToken = tokens.refreshToken ?? (sameClient ? previous.refreshToken : null);
            if (!refreshToken || services.length === 0)
                throw new BotError("permission/denied");
            const { account, node } = attempt.session.authEpoch;
            const grants = previous && this.currentEpoch(previous, attempt.session) && sameClient ? previous.grants : [];
            this.save(key, row, { ...identity, clientId: this.options.clientId, accountEpoch: account, nodeEpoch: node,
                services, grants: this.restrictGrants(grants, services), ...this.tokenFields(tokens, refreshToken) }, true);
            this.#changes.set(key, row.revision + 1);
            this.endAttempt(attempt, "connected");
            return true;
        }
        catch {
            if (attempt.status === "pending")
                this.endAttempt(attempt, "failed");
            return false;
        }
    }
    restrictGrants(grants, permitted) {
        return grants.map(grant => ({ ...grant, services: grant.services.filter(service => permitted.includes(service)) }));
    }
    tokenFields(tokens, refreshToken) {
        return { accessToken: tokens.accessToken, refreshToken, accessExpiresAt: this.now() + tokens.expiresIn * 1000 };
    }
    #changes = new Map();
    turnVersion(actor) {
        const key = this.accountKey(actor);
        return [this.#changes.get(key), this.#changes.get(JSON.stringify([key, actor.botId]))];
    }
    availableServices(session) {
        return this.availableServicesForActor(session, () => this.assertAccess(session));
    }
    availableServicesForActor(actor, assertAccess) {
        assertAccess();
        const key = this.accountKey(actor);
        try {
            const record = this.open(key, this.store.get(key));
            return record && this.usable(record, actor) ? this.grantServices(record, actor) : [];
        }
        catch {
            // A stranded Google credential must not make ordinary chat unavailable.
            return [];
        }
    }
    granted(actor, key, service, expectedRevision) {
        const row = this.store.get(key);
        const record = this.open(key, row);
        if (!record || !this.usable(record, actor) || !this.grantServices(record, actor).includes(service) ||
            (expectedRevision !== undefined && row.revision !== expectedRevision)) {
            throw new BotError("capability/unavailable", "Google access is unavailable for this Bot");
        }
        return { row, record };
    }
    async refresh(key, row, record) {
        try {
            const tokens = await this.#api.refresh(record.refreshToken, this.#shutdown.signal);
            this.#shutdown.signal.throwIfAborted();
            if (this.store.get(key).sealed !== row.sealed)
                return;
            const services = tokens.services === undefined ? record.services : record.services.filter(service => tokens.services?.includes(service));
            const refreshToken = services.length ? tokens.refreshToken ?? record.refreshToken : "";
            this.save(key, row, { ...record, services, grants: this.restrictGrants(record.grants, services),
                ...this.tokenFields(tokens, refreshToken) }, services.length !== record.services.length);
        }
        catch (error) {
            if (!(error instanceof GoogleApiError) || error.code !== "unauthorized")
                throw error;
            if (!this.#shutdown.signal.aborted && this.store.get(key).sealed === row.sealed) {
                this.save(key, row, { ...record, accessToken: "", refreshToken: "", accessExpiresAt: 0 }, true);
            }
        }
    }
    getRefresh(key, row, record) {
        const running = this.#refreshes.get(key);
        if (running)
            return running;
        const refresh = this.refresh(key, row, record).finally(() => this.#refreshes.delete(key));
        this.#refreshes.set(key, refresh);
        return refresh;
    }
    execute(session, request, signal) {
        return this.executeForActor(session, request, () => this.assertAccess(session), { signal });
    }
    async executeForActor(actor, input, assertAccess, options = {}) {
        const request = { ...input };
        if (options.readOnlyOnly && request.action !== "search" && request.action !== "read") {
            throw new BotError("permission/denied", "Only Google search and read are available in scheduled turns");
        }
        const signal = options.signal ?? this.#shutdown.signal;
        const key = this.accountKey(actor);
        const checkGrant = (expectedRevision) => {
            assertAccess();
            return this.granted(actor, key, request.service, expectedRevision);
        };
        const initial = checkGrant();
        const revision = initial.row.revision;
        let { record } = initial;
        signal.throwIfAborted();
        if (record.accessExpiresAt <= this.now() + REFRESH_MARGIN_MS) {
            await this.getRefresh(key, initial.row, record);
            signal.throwIfAborted();
            ({ record } = checkGrant(revision));
        }
        const invoke = () => {
            switch (request.action) {
                case "search": return this.#api.search(record.accessToken, request.service, request.query, signal);
                case "read": return this.#api.read(record.accessToken, request.service, request.id, signal);
                case "send": return this.#api.sendMail(record.accessToken, request, signal);
                case "create_draft": return this.#api.createDraft(record.accessToken, request, signal);
                case "create_event": return this.#api.createCalendarEvent(record.accessToken, request, signal);
                case "update_event": return this.#api.updateCalendarEvent(record.accessToken, request, signal);
                case "delete_event": return this.#api.deleteCalendarEvent(record.accessToken, request.id, signal);
                case "create_file": return this.#api.createDriveFile(record.accessToken, request, signal);
                case "update_file": return this.#api.updateDriveFile(record.accessToken, request, signal);
            }
        };
        let result;
        try {
            result = await invoke();
        }
        catch (error) {
            if (!(error instanceof GoogleApiError) || error.code !== "unauthorized")
                throw error;
            signal.throwIfAborted();
            const current = checkGrant(revision);
            if (current.record.accessToken === record.accessToken)
                await this.getRefresh(key, current.row, current.record);
            signal.throwIfAborted();
            ({ record } = checkGrant(revision));
            result = await invoke();
        }
        signal.throwIfAborted();
        checkGrant(revision);
        return Array.isArray(result) ? result : result ? [result] : [];
    }
}
