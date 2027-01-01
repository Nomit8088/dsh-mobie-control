import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import {
  BOT_GOOGLE_CALLBACK_PATH,
  BOT_GOOGLE_SERVICES,
  BotError,
  isBotGoogleAuthorizationUrl,
  isPlatformBase64url,
  isPublicPlatformOrigin,
  type BotAuthEpoch,
  type BotConnectorPolicy,
  type BotConnectorTarget,
  type BotGoogleAttemptState,
  type BotGoogleConnection,
  type BotGoogleConnectionRequest,
  type BotGoogleConnectionResponse,
  type BotGoogleService,
} from "@dsh-mobile/protocol";
import type { BotSessionActor } from "./admission.ts";
import {
  type ConnectorAccessAdapter,
  type ConnectorAccessService,
  type ConnectorExecutionSnapshot,
  type ConnectorScene,
} from "./connector-access.ts";
import { newConnectorGeneration } from "./connector-access-store.ts";
import type { SpaceToolGate } from "./engine/space-tools.ts";
import {
  GOOGLE_SCOPE_DRIVE_READONLY,
  GoogleApi,
  GoogleApiError,
  googleGrantedActionsFromScopes,
  googleScopeLabels,
  googleScopesForPolicy,
  type GoogleCalendarEventMeta,
  type GoogleCalendarRange,
  type GoogleDriveFileMeta,
  type GoogleOAuthTokens,
} from "./google-api.ts";
import type { BotGoogleStore, GoogleConnectionRow } from "./google-store.ts";

const ATTEMPT_TTL_MS = 10 * 60_000;
const REFRESH_MARGIN_MS = 30_000;
const MAX_ATTEMPTS = 256;
export const GOOGLE_DEFAULT_TARGET: BotConnectorTarget = { app: "google", instance: "default" };

export interface BotGoogleOptions {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly publicOrigin: string;
  readonly encryptionKey: Uint8Array;
  readonly fetch?: typeof fetch;
}

interface StoredConnection {
  readonly clientId: string;
  readonly generation: string;
  readonly subject: string;
  readonly email: string;
  readonly accountEpoch: number;
  readonly nodeEpoch: number;
  readonly grantedScopes: readonly string[];
  readonly services: readonly BotGoogleService[];
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly accessExpiresAt: number;
}

interface GoogleAttempt {
  readonly id: string;
  readonly owner: string;
  readonly ownerKey: string;
  readonly accountKey: string;
  readonly changeOperationId: string;
  readonly expectedRevision: number;
  readonly stateDigest: string;
  readonly requestedScopes: readonly string[];
  readonly session: BotSessionActor;
  readonly expiresAt: number;
  verifier: string | null;
  status: BotGoogleAttemptState;
  readonly controller: AbortController;
}

export type BotConnectorActor = Pick<BotSessionActor, "nodeId" | "botId" | "accountId"> & {
  readonly authEpoch: Pick<BotAuthEpoch, "account" | "node" | "botGrant">;
};

export interface BotConnectorExecutionOptions {
  readonly signal?: AbortSignal;
  readonly readOnlyOnly?: boolean;
  readonly scene?: ConnectorScene;
  readonly spaceGate?: SpaceToolGate;
  readonly resourceId?: string;
  readonly approvedSnapshot?: ConnectorExecutionSnapshot;
  /** Invoked synchronously right before the single outbound write request to atomically claim `running`. */
  readonly beforeOutbound?: () => void;
}

export type BotGoogleToolRequest =
  | { readonly action: "search"; readonly service: BotGoogleService; readonly query: string }
  | { readonly action: "read"; readonly service: BotGoogleService; readonly id: string }
  | {
      readonly action: "send" | "create_draft";
      readonly service: "gmail";
      readonly to: string;
      readonly subject: string;
      readonly body: string;
      readonly cc?: string;
      readonly bcc?: string;
      readonly threadId?: string;
      readonly inReplyTo?: string;
    }
  | {
      readonly action: "create_event";
      readonly service: "calendar";
      readonly id?: string;
      readonly summary: string;
      readonly start: string;
      readonly end: string;
      readonly timeZone?: string;
      readonly description?: string;
      readonly location?: string;
      readonly attendees?: readonly string[];
      readonly sendUpdates?: "all" | "externalOnly" | "none";
    }
  | {
      readonly action: "update_event";
      readonly service: "calendar";
      readonly id: string;
      readonly ifMatch?: string;
      readonly writeToken?: string;
      readonly summary?: string;
      readonly start?: string;
      readonly end?: string;
      readonly timeZone?: string;
      readonly description?: string;
      readonly location?: string;
      readonly attendees?: readonly string[];
      readonly sendUpdates?: "all" | "externalOnly" | "none";
    }
  | {
      readonly action: "delete_event";
      readonly service: "calendar";
      readonly id: string;
      readonly ifMatch?: string;
      readonly sendUpdates?: "all" | "externalOnly" | "none";
    }
  | {
      readonly action: "create_file";
      readonly service: "drive";
      readonly name: string;
      readonly content: string;
      readonly mimeType?: string;
      readonly parentId?: string;
    }
  | {
      readonly action: "update_file";
      readonly service: "drive";
      readonly id: string;
      readonly content: string;
      readonly mimeType?: string;
    };

const digest = (value: string) => createHash("sha256").update(value).digest("base64url");
const isReadAction = (action: BotGoogleToolRequest["action"]) => action === "search" || action === "read";

export class BotGoogleConnections {
  readonly #api: GoogleApi;
  readonly #encryptionKey: Buffer;
  readonly #attempts = new Map<string, GoogleAttempt>();
  readonly #refreshes = new Map<string, Promise<void>>();
  readonly #shutdown = new AbortController();
  #access: ConnectorAccessService | null = null;

  constructor(
    private readonly options: BotGoogleOptions,
    private readonly store: BotGoogleStore,
    private readonly platformId: string,
    private readonly platformOrigin: string,
    private readonly assertAccess: (session: BotSessionActor) => void,
    private readonly now: () => number,
    access?: ConnectorAccessService,
  ) {
    if (!isPublicPlatformOrigin(options.publicOrigin) || options.publicOrigin === platformOrigin || options.encryptionKey.length !== 32) {
      throw new Error("Google requires a separate public Bot HTTPS origin and a 32-byte encryption key");
    }
    this.#encryptionKey = Buffer.from(options.encryptionKey);
    this.#api = new GoogleApi({
      clientId: options.clientId,
      clientSecret: options.clientSecret,
      redirectUri: options.publicOrigin + BOT_GOOGLE_CALLBACK_PATH,
    }, options.fetch);
    if (access) this.bindAccess(access);
  }

  bindAccess(access: ConnectorAccessService): void {
    this.#access = access;
    access.registerAdapter(this.createAccessAdapter());
  }

  private requireAccess(): ConnectorAccessService {
    if (!this.#access) throw new BotError("capability/unavailable", "connector access service is not bound");
    return this.#access;
  }

  get hasActiveWork() { return this.#refreshes.size > 0; }

  close(): void {
    this.#shutdown.abort();
    for (const attempt of this.#attempts.values()) attempt.controller.abort();
    this.#attempts.clear();
  }

  private accountKey(actor: Pick<BotConnectorActor, "nodeId" | "accountId">): string {
    return JSON.stringify([this.platformId, this.platformOrigin, actor.nodeId, actor.accountId]);
  }

  private owner(session: BotSessionActor): string {
    const { authEpoch } = session;
    return JSON.stringify([session.nodeId, session.accountId, session.botId, session.loginSessionId,
      session.registrationId, session.deviceId, session.deviceKeyFingerprint,
      authEpoch.account, authEpoch.node, authEpoch.registration, authEpoch.botGrant]);
  }

  private aad(key: string, revision: number): Buffer {
    return Buffer.from(JSON.stringify(["cetus/google-connection/v1", key, revision]));
  }

  private open(key: string, row: GoogleConnectionRow): StoredConnection | null {
    if (row.sealed === null) return null;
    try {
      const bytes = Buffer.from(row.sealed, "base64url");
      const decipher = createDecipheriv("aes-256-gcm", this.#encryptionKey, bytes.subarray(0, 12));
      decipher.setAAD(this.aad(key, row.revision));
      decipher.setAuthTag(bytes.subarray(12, 28));
      const parsed = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8"));
      return parsed as StoredConnection;
    } catch {
      throw new BotError("authority/unavailable", "Google connection credentials are unavailable");
    }
  }

  private save(key: string, row: GoogleConnectionRow, record: StoredConnection, changed: boolean): void {
    const revision = row.revision + Number(changed);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#encryptionKey, iv);
    cipher.setAAD(this.aad(key, revision));
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(record), "utf8"), cipher.final()]);
    this.store.write(key, row, { revision, sealed: Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url") });
  }

  private currentEpoch(record: StoredConnection, actor: Pick<BotConnectorActor, "authEpoch">): boolean {
    return record.accountEpoch === actor.authEpoch.account && record.nodeEpoch === actor.authEpoch.node;
  }

  private usable(record: StoredConnection, actor: Pick<BotConnectorActor, "authEpoch">): boolean {
    return this.currentEpoch(record, actor)
      && record.clientId === this.options.clientId
      && Boolean(record.refreshToken)
      && typeof record.generation === "string"
      && /^[0-9a-f]{32}$/.test(record.generation)
      && Array.isArray(record.grantedScopes);
  }

  createAccessAdapter(): ConnectorAccessAdapter {
    return {
      app: "google",
      listTargets: () => [GOOGLE_DEFAULT_TARGET],
      getSlotStatus: (actor, target) => {
        if (target.app !== "google" || target.instance !== "default") return null;
        const key = this.accountKey(actor);
        let record: StoredConnection | null;
        try {
          record = this.open(key, this.store.get(key));
        } catch {
          return {
            target,
            configured: true,
            connection: "reauthorize",
            upstream: { state: "unknown", labels: [] },
            grantedActionsByService: new Map(),
          };
        }
        if (!record) {
          return {
            target,
            configured: true,
            connection: "disconnected",
            upstream: { state: "unknown", labels: [] },
            grantedActionsByService: new Map(),
          };
        }
        if (!this.usable(record, actor)) {
          return {
            target,
            configured: true,
            connection: "reauthorize",
            accountLabel: record.email,
            upstream: { state: "unknown", labels: [] },
            grantedActionsByService: new Map(),
          };
        }
        const actionsMap = googleGrantedActionsFromScopes(record.grantedScopes);
        return {
          target,
          configured: true,
          connection: "connected",
          generation: record.generation,
          accountLabel: record.email,
          upstream: {
            state: "verified",
            labels: googleScopeLabels(record.grantedScopes),
          },
          grantedActionsByService: actionsMap,
        };
      },
      checkAuthRequirement: (actor, _target, policy, _activePolicies) => {
        const neededScopes = googleScopesForPolicy(policy);
        if (neededScopes.length === 0) return { requiresAuth: false, upstreamAdded: [] };
        const key = this.accountKey(actor);
        let record: StoredConnection | null = null;
        try {
          record = this.open(key, this.store.get(key));
        } catch {
          record = null;
        }
        if (!record || !this.usable(record, actor)) {
          return { requiresAuth: true, upstreamAdded: googleScopeLabels(neededScopes) };
        }
        const grantedActions = googleGrantedActionsFromScopes(record.grantedScopes).get(policy.service as BotGoogleService) ?? new Set<string>();
        const hasScopes = policy.actions.every(action => grantedActions.has(action));
        // Drive full-account read requires explicit drive.readonly or full drive scope.
        const driveAccountOk = policy.service !== "drive"
          || policy.resource.kind !== "account"
          || (!policy.actions.includes("search") && !policy.actions.includes("read"))
          || record.grantedScopes.includes(GOOGLE_SCOPE_DRIVE_READONLY)
          || record.grantedScopes.includes("https://www.googleapis.com/auth/drive");
        if (hasScopes && driveAccountOk) {
          return { requiresAuth: false, upstreamAdded: [] };
        }
        const existingScopes = new Set(record.grantedScopes);
        const added = neededScopes.filter(scope => !existingScopes.has(scope));
        return {
          requiresAuth: true,
          upstreamAdded: googleScopeLabels(added.length ? added : neededScopes),
        };
      },
      disconnectSlot: (session) => {
        const key = this.accountKey(session);
        const row = this.store.get(key);
        if (row.sealed !== null) {
          this.store.write(key, row, { revision: row.revision + 1, sealed: null });
        }
        for (const attempt of this.#attempts.values()) {
          if (attempt.accountKey === key && attempt.status === "pending") {
            this.endAttempt(attempt, "cancelled");
          }
        }
      },
      cancelAuthAttempt: (attemptId) => {
        const attempt = this.#attempts.get(attemptId);
        if (attempt && attempt.status === "pending") {
          this.endAttempt(attempt, "cancelled");
        }
      },
    };
  }

  private view(session: BotSessionActor, key: string): BotGoogleConnection | null {
    const row = this.store.get(key);
    const record = this.open(key, row);
    if (!record) return null;
    const access = this.#access;
    const activeServices: BotGoogleService[] = [];
    const grantedForBot: BotGoogleService[] = [];
    if (access && this.usable(record, session)) {
      const activePolicies = access.getActivePoliciesForSlot(session, GOOGLE_DEFAULT_TARGET);
      for (const svc of BOT_GOOGLE_SERVICES) {
        if ((activePolicies.get(svc)?.actions.length ?? 0) > 0) {
          activeServices.push(svc);
        }
        const res = access.resolve({
          actor: session,
          target: GOOGLE_DEFAULT_TARGET,
          service: svc,
          scene: "private",
        });
        if (res.allowed) grantedForBot.push(svc);
      }
    }
    const settingsRevision = access
      ? access.store.currentRevision(access.slotKey(session, GOOGLE_DEFAULT_TARGET))
      : Math.max(1, row.revision);
    return {
      email: record.email,
      revision: settingsRevision,
      state: this.usable(record, session) ? "connected" : "reauthorize",
      services: activeServices,
      grantedServices: grantedForBot.filter(s => activeServices.includes(s)),
    };
  }

  request(session: BotSessionActor, request: BotGoogleConnectionRequest): BotGoogleConnectionResponse {
    this.assertAccess(session);
    const key = this.accountKey(session);
    switch (request.action) {
      case "view":
        return { action: "view", connection: this.view(session, key) };
      case "start":
        return this.start(session, key, request.changeOperationId);
      case "status":
      case "cancel": {
        const attempt = this.#attempts.get(request.attemptId);
        if (!attempt || attempt.owner !== this.owner(session) || attempt.expiresAt <= this.now()) {
          return { action: request.action, state: "expired" };
        }
        if (request.action === "cancel" && attempt.status === "pending") {
          this.endAttempt(attempt, "cancelled");
          this.#access?.failAuthOperation(attempt.ownerKey, attempt.changeOperationId, "cancelled");
        }
        return { action: request.action, state: attempt.status };
      }
    }
  }

  private start(session: BotSessionActor, key: string, changeOperationId: string): BotGoogleConnectionResponse {
    const access = this.requireAccess();
    const now = this.now();
    const owner = this.owner(session);
    for (const [id, attempt] of this.#attempts) {
      if (attempt.expiresAt <= now || attempt.owner === owner) {
        if (attempt.status === "pending") {
          this.endAttempt(attempt, "cancelled");
          access.failAuthOperation(attempt.ownerKey, attempt.changeOperationId, "cancelled");
        }
        this.#attempts.delete(id);
      } else if (attempt.accountKey === key && attempt.status === "pending") {
        throw new BotError("transport/rate-limited", "A Google authorization is already in progress for this account");
      }
    }
    if (this.#attempts.size >= MAX_ATTEMPTS) throw new BotError("transport/rate-limited");

    const attemptId = randomBytes(16).toString("base64url");
    const draft = access.claimAuthOperation(session, changeOperationId, GOOGLE_DEFAULT_TARGET, attemptId);

    const row = this.store.get(key);
    let record: StoredConnection | null = null;
    try {
      record = this.open(key, row);
    } catch {
      record = null;
    }

    // Minimal scope set: ONLY retained active Cetus policies + the requested draft policy.
    // Unselected services (e.g. Gmail/Drive when selecting Calendar) are NEVER added.
    const activePolicies = access.getActivePoliciesForSlot(session, GOOGLE_DEFAULT_TARGET);
    const mergedPolicies = new Map<string, BotConnectorPolicy>(activePolicies);
    mergedPolicies.set(draft.policy.service, draft.policy);
    const requestedScopes = [...new Set([...mergedPolicies.values()].flatMap(googleScopesForPolicy))];
    if (requestedScopes.length === 0) {
      access.failAuthOperation(draft.ownerKey, changeOperationId, "failed", "protocol/args-invalid");
      throw new BotError("protocol/args-invalid", "No OAuth scopes required for empty policy");
    }

    const expiresAt = Math.min(draft.expiresAt, now + ATTEMPT_TTL_MS, session.leaseExpiresAt, session.loginAbsoluteExpiresAt);
    if (expiresAt <= now) {
      access.failAuthOperation(draft.ownerKey, changeOperationId, "expired");
      throw new BotError("auth/expired");
    }
    const state = randomBytes(32).toString("base64url");
    const verifier = randomBytes(32).toString("base64url");
    const authorizationUrl = this.#api.authorizationUrl(state, digest(verifier), requestedScopes, record?.email);
    if (!isBotGoogleAuthorizationUrl(authorizationUrl)) {
      access.failAuthOperation(draft.ownerKey, changeOperationId, "failed", "authority/unavailable");
      throw new BotError("authority/unavailable");
    }
    this.#attempts.set(attemptId, {
      id: attemptId,
      session,
      owner,
      ownerKey: draft.ownerKey,
      accountKey: key,
      changeOperationId,
      expectedRevision: row.revision,
      stateDigest: digest(state),
      requestedScopes,
      expiresAt,
      verifier,
      status: "pending",
      controller: new AbortController(),
    });
    return { action: "start", attemptId, expiresAt, authorizationUrl };
  }

  private endAttempt(attempt: GoogleAttempt, state: BotGoogleAttemptState): void {
    attempt.status = state;
    attempt.verifier = null;
    attempt.controller.abort();
  }

  private checkAttempt(attempt: GoogleAttempt): void {
    attempt.controller.signal.throwIfAborted();
    this.assertAccess(attempt.session);
    if (attempt.expiresAt <= this.now()) throw new BotError("auth/expired");
    if (attempt.expectedRevision !== this.store.get(attempt.accountKey).revision) {
      throw new BotError("google/connection-conflict");
    }
  }

  async callback(params: URLSearchParams): Promise<boolean> {
    const access = this.requireAccess();
    const [state, duplicateState] = params.getAll("state");
    if (duplicateState !== undefined || !isPlatformBase64url(state, 32)) return false;
    const stateDigest = digest(state);
    const attempt = [...this.#attempts.values()].find(entry => entry.stateDigest === stateDigest);
    if (!attempt?.verifier || attempt.status !== "pending") return false;
    const codes = params.getAll("code");
    const errors = params.getAll("error");
    if (errors.length === 1 && codes.length === 0) {
      const nextState = errors[0] === "access_denied" ? "cancelled" : "failed";
      this.endAttempt(attempt, nextState);
      access.failAuthOperation(attempt.ownerKey, attempt.changeOperationId, nextState);
      return false;
    }
    if (errors.length || codes.length !== 1 || !codes[0]) return false;
    const verifier = attempt.verifier;
    attempt.verifier = null;
    try {
      this.checkAttempt(attempt);
      const tokens = await this.#api.exchange(codes[0], verifier, attempt.controller.signal);
      this.checkAttempt(attempt);
      const identity = await this.#api.identity(tokens.accessToken, attempt.controller.signal);
      this.checkAttempt(attempt);

      // First-time / auth callback MUST return explicit scope evidence.
      if (!tokens.scopes || tokens.scopes.length === 0) {
        throw new BotError("permission/denied", "Google did not return verified OAuth scopes");
      }

      const key = attempt.accountKey;
      const row = this.store.get(key);
      let previous: StoredConnection | null = null;
      try {
        previous = this.open(key, row);
      } catch {
        previous = null;
      }
      // Same email with different Google subject cannot silently replace an active connection.
      if (previous && previous.subject !== identity.subject) {
        throw new BotError("permission/denied", "Google account subject mismatch");
      }
      const sameClientAndSubject = previous?.clientId === this.options.clientId && previous?.subject === identity.subject;
      const refreshToken = tokens.refreshToken ?? (sameClientAndSubject ? previous!.refreshToken : null);
      if (!refreshToken) {
        throw new BotError("permission/denied", "Google refresh token unavailable");
      }

      const grantedActionsByService = googleGrantedActionsFromScopes(tokens.scopes);
      const existingSlot = access.store.getSlot(access.slotKey(attempt.session, GOOGLE_DEFAULT_TARGET));
      const keepGeneration = Boolean(previous && this.usable(previous, attempt.session) && existingSlot && previous.generation === existingSlot.generation);
      const nextGeneration = keepGeneration ? previous!.generation : newConnectorGeneration();

      const committed = access.completeAuthOperation({
        ownerKey: attempt.ownerKey,
        accountId: attempt.session.accountId,
        nodeId: attempt.session.nodeId,
        operationId: attempt.changeOperationId,
        target: GOOGLE_DEFAULT_TARGET,
        grantedActionsByService,
        newGeneration: nextGeneration,
        shrinkMissingRetained: true,
      });

      const { account, node } = attempt.session.authEpoch;
      const services = BOT_GOOGLE_SERVICES.filter(svc => (grantedActionsByService.get(svc)?.size ?? 0) > 0);
      this.save(key, row, {
        ...identity,
        clientId: this.options.clientId,
        generation: committed.generation,
        accountEpoch: account,
        nodeEpoch: node,
        grantedScopes: tokens.scopes,
        services,
        ...this.tokenFields(tokens, refreshToken),
      }, true);
      this.endAttempt(attempt, "connected");
      return true;
    } catch (error) {
      const code = error instanceof BotError ? error.code : undefined;
      if (attempt.status === "pending") this.endAttempt(attempt, "failed");
      access.failAuthOperation(attempt.ownerKey, attempt.changeOperationId, "failed", code);
      return false;
    }
  }

  private tokenFields(tokens: GoogleOAuthTokens, refreshToken: string) {
    return { accessToken: tokens.accessToken, refreshToken, accessExpiresAt: this.now() + tokens.expiresIn * 1000 };
  }

  turnVersion(actor: BotConnectorActor) {
    const access = this.#access;
    if (!access) return [this.store.get(this.accountKey(actor)).revision];
    return BOT_GOOGLE_SERVICES.map(svc => access.serviceDependencyVersion(actor, GOOGLE_DEFAULT_TARGET, svc));
  }

  serviceTurnVersion(actor: BotConnectorActor, service: BotGoogleService): string {
    const access = this.#access;
    if (!access) return String(this.store.get(this.accountKey(actor)).revision);
    return access.serviceDependencyVersion(actor, GOOGLE_DEFAULT_TARGET, service);
  }

  availableServices(session: BotSessionActor, scene: ConnectorScene = "private", spaceGate?: SpaceToolGate): readonly BotGoogleService[] {
    return this.availableServicesForActor(session, () => this.assertAccess(session), scene, spaceGate);
  }

  availableServicesForActor(
    actor: BotConnectorActor,
    assertAccess: () => void,
    scene: ConnectorScene = "private",
    spaceGate?: SpaceToolGate,
  ): readonly BotGoogleService[] {
    assertAccess();
    const access = this.#access;
    if (!access) return [];
    const out: BotGoogleService[] = [];
    for (const service of BOT_GOOGLE_SERVICES) {
      const res = access.resolve({ actor, target: GOOGLE_DEFAULT_TARGET, service, scene, spaceGate });
      if (res.allowed) out.push(service);
    }
    return out;
  }

  availableActionsForActor(
    actor: BotConnectorActor,
    service: BotGoogleService,
    assertAccess: () => void,
    scene: ConnectorScene = "private",
    spaceGate?: SpaceToolGate,
  ): readonly string[] {
    assertAccess();
    const access = this.#access;
    if (!access) return [];
    const res = access.resolve({ actor, target: GOOGLE_DEFAULT_TARGET, service, scene, spaceGate });
    return res.allowed ? res.effectiveActions : [];
  }

  resolveSnapshotForActor(
    actor: BotConnectorActor,
    service: BotGoogleService,
    action: string,
    assertAccess: () => void,
    resourceId?: string,
    scene: ConnectorScene = "private",
    spaceGate?: SpaceToolGate,
    candidateResourceIds?: readonly string[],
  ) {
    assertAccess();
    const access = this.requireAccess();
    const candidates = candidateResourceIds?.length ? candidateResourceIds : [resourceId];
    let lastReason = "unavailable";
    for (const candidate of candidates) {
      const res = access.resolve({
        actor,
        target: GOOGLE_DEFAULT_TARGET,
        service,
        action,
        resourceId: candidate,
        scene,
        spaceGate,
      });
      if (res.allowed) return res.snapshot;
      lastReason = res.reason;
    }
    throw new BotError("permission/denied", `Google ${service} ${action} is not permitted (${lastReason})`);
  }

  private async refresh(
    actor: Pick<BotConnectorActor, "nodeId" | "accountId">,
    key: string,
    row: GoogleConnectionRow,
    record: StoredConnection,
  ): Promise<void> {
    try {
      const tokens = await this.#api.refresh(record.refreshToken, this.#shutdown.signal);
      this.#shutdown.signal.throwIfAborted();
      if (this.store.get(key).sealed !== row.sealed) return;
      // Preserve prior scopes only when refresh omitted scope on the same refresh chain.
      const nextScopes = tokens.scopes !== undefined ? tokens.scopes : record.grantedScopes;
      const actionsMap = googleGrantedActionsFromScopes(nextScopes);
      const services = BOT_GOOGLE_SERVICES.filter(svc => (actionsMap.get(svc)?.size ?? 0) > 0);
      const refreshToken = services.length ? tokens.refreshToken ?? record.refreshToken : "";
      const scopesChanged = tokens.scopes !== undefined
        && JSON.stringify([...nextScopes].sort()) !== JSON.stringify([...record.grantedScopes].sort());
      this.save(key, row, {
        ...record,
        grantedScopes: nextScopes,
        services,
        ...this.tokenFields(tokens, refreshToken),
      }, scopesChanged || !refreshToken);
      if (tokens.scopes !== undefined && this.#access) {
        // Upstream narrowed scopes immediately shrink local policies; broader upstream scopes never widen local policies!
        this.#access.handleUpstreamScopeShrink(actor, GOOGLE_DEFAULT_TARGET, actionsMap);
      }
    } catch (error) {
      if (!(error instanceof GoogleApiError) || error.code !== "unauthorized") throw error;
      if (!this.#shutdown.signal.aborted && this.store.get(key).sealed === row.sealed) {
        this.save(key, row, { ...record, accessToken: "", refreshToken: "", accessExpiresAt: 0 }, true);
      }
    }
  }

  private getRefresh(
    actor: Pick<BotConnectorActor, "nodeId" | "accountId">,
    key: string,
    row: GoogleConnectionRow,
    record: StoredConnection,
  ): Promise<void> {
    const running = this.#refreshes.get(key);
    if (running) return running;
    const refresh = this.refresh(actor, key, row, record).finally(() => this.#refreshes.delete(key));
    this.#refreshes.set(key, refresh);
    return refresh;
  }

  /** Pure-read metadata inspection used for approval previews & post-write reconciliation. */
  async inspectCalendarEvent(
    actor: BotConnectorActor,
    eventId: string,
    assertAccess: () => void,
    options: Pick<BotConnectorExecutionOptions, "signal" | "spaceGate" | "approvedSnapshot"> = {},
  ): Promise<GoogleCalendarEventMeta | null> {
    const signal = options.signal ?? this.#shutdown.signal;
    const access = this.requireAccess();
    const key = this.accountKey(actor);
    const verify = () => {
      assertAccess();
      if (options.approvedSnapshot) {
        if (!access.matchesSnapshot(actor, options.approvedSnapshot, "read", "primary", options.spaceGate)
            && !access.matchesSnapshot(actor, options.approvedSnapshot, "update_event", "primary", options.spaceGate)
            && !access.matchesSnapshot(actor, options.approvedSnapshot, "create_event", "primary", options.spaceGate)
            && !access.matchesSnapshot(actor, options.approvedSnapshot, "delete_event", "primary", options.spaceGate)) {
          throw new BotError("capability/unavailable", "Google Calendar authorization changed");
        }
      } else {
        const res = access.resolve({
          actor,
          target: GOOGLE_DEFAULT_TARGET,
          service: "calendar",
          action: "read",
          resourceId: "primary",
          scene: "private",
          spaceGate: options.spaceGate,
        });
        if (!res.allowed) throw new BotError("capability/unavailable", "Google Calendar read is unavailable");
      }
      const row = this.store.get(key);
      const record = this.open(key, row);
      if (!record || !this.usable(record, actor)) throw new BotError("capability/unavailable");
      return { row, record };
    };
    let { row, record } = verify();
    signal.throwIfAborted();
    if (record.accessExpiresAt <= this.now() + REFRESH_MARGIN_MS) {
      await this.getRefresh(actor, key, row, record);
      signal.throwIfAborted();
      ({ row, record } = verify());
    }
    let meta: GoogleCalendarEventMeta | null;
    try {
      meta = await this.#api.readCalendarEventMeta(record.accessToken, eventId, signal);
    } catch (error) {
      if (!(error instanceof GoogleApiError) || error.code !== "unauthorized") throw error;
      signal.throwIfAborted();
      const current = verify();
      if (current.record.accessToken === record.accessToken) await this.getRefresh(actor, key, current.row, current.record);
      signal.throwIfAborted();
      ({ record } = verify());
      meta = await this.#api.readCalendarEventMeta(record.accessToken, eventId, signal);
    }
    signal.throwIfAborted();
    verify();
    return meta;
  }

  /** Pure-read Drive metadata inspection for resource scope enforcement & update version checks. */
  async inspectDriveFile(
    actor: BotConnectorActor,
    fileId: string,
    assertAccess: () => void,
    options: Pick<BotConnectorExecutionOptions, "signal" | "spaceGate"> = {},
  ): Promise<GoogleDriveFileMeta | null> {
    const signal = options.signal ?? this.#shutdown.signal;
    const access = this.requireAccess();
    const key = this.accountKey(actor);
    const verify = () => {
      assertAccess();
      const res = access.resolve({
        actor,
        target: GOOGLE_DEFAULT_TARGET,
        service: "drive",
        action: "read",
        scene: "private",
        spaceGate: options.spaceGate,
      });
      if (!res.allowed) throw new BotError("capability/unavailable", "Google Drive read is unavailable");
      const row = this.store.get(key);
      const record = this.open(key, row);
      if (!record || !this.usable(record, actor)) throw new BotError("capability/unavailable");
      return { row, record, policy: res.policy };
    };
    let { row, record, policy } = verify();
    signal.throwIfAborted();
    if (record.accessExpiresAt <= this.now() + REFRESH_MARGIN_MS) {
      await this.getRefresh(actor, key, row, record);
      signal.throwIfAborted();
      ({ row, record, policy } = verify());
    }
    const meta = await this.#api.readDriveFileMeta(record.accessToken, fileId, signal);
    signal.throwIfAborted();
    verify();
    if (meta && policy.resource.kind === "selected") {
      const allowed = new Set(policy.resource.ids);
      const inScope = allowed.has(meta.id) || meta.parents.some(p => allowed.has(p));
      if (!inScope) throw new BotError("permission/denied", "Drive file is outside selected resource scope");
    }
    return meta;
  }

  execute(session: BotSessionActor, request: BotGoogleToolRequest, signal: AbortSignal) {
    return this.executeForActor(session, request, () => this.assertAccess(session), { signal, scene: "private" });
  }

  async executeForActor(
    actor: BotConnectorActor,
    input: BotGoogleToolRequest,
    assertAccess: () => void,
    options: BotConnectorExecutionOptions & { range?: GoogleCalendarRange; requireComplete?: boolean } = {},
  ) {
    const request = { ...input };
    const readOnly = isReadAction(request.action);
    const scene: ConnectorScene = options.scene ?? (options.readOnlyOnly ? "schedule" : "private");
    if (options.readOnlyOnly && !readOnly) {
      throw new BotError("permission/denied", "Only Google search and read are available in read-only mode");
    }
    // P0 #3: Google Drive API v3 files.update lacks atomic If-Match / version locking; keep update_file disabled.
    if (request.service === "drive" && request.action === "update_file") {
      throw new BotError("capability/unavailable", "Google Drive API v3 不支持原子版本锁，已禁用覆盖更新动作以防并发覆盖");
    }
    if (!readOnly && !options.approvedSnapshot) {
      throw new BotError("permission/denied", "Google write actions require a verified single-use approval snapshot");
    }

    const access = this.requireAccess();
    const signal = options.signal ?? this.#shutdown.signal;
    const key = this.accountKey(actor);
    const resourceId = request.service === "calendar"
      ? (options.resourceId ?? "primary")
      : options.resourceId;

    const checkGrant = () => {
      assertAccess();
      if (options.approvedSnapshot) {
        if (!access.matchesSnapshot(actor, options.approvedSnapshot, request.action, resourceId, options.spaceGate)) {
          throw new BotError("capability/unavailable", "Google authorization snapshot is no longer valid");
        }
      }
      const resolved = access.resolve({
        actor,
        target: GOOGLE_DEFAULT_TARGET,
        service: request.service,
        action: request.action,
        resourceId,
        scene,
        spaceGate: options.spaceGate,
      });
      if (!resolved.allowed) {
        throw new BotError("capability/unavailable", `Google ${request.service} ${request.action} is unavailable (${resolved.reason})`);
      }
      const row = this.store.get(key);
      const record = this.open(key, row);
      if (!record || !this.usable(record, actor)) {
        throw new BotError("capability/unavailable", "Google access is unavailable for this Bot");
      }
      return { row, record, resolved };
    };

    let { row, record, resolved } = checkGrant();
    const initialSnapshot = options.approvedSnapshot ?? resolved.snapshot;

    // P0 #1: For Drive with selected resource scope, enforce ID/parentId scope on search, read, and create_file!
    const driveAllowedIds = request.service === "drive" && resolved.policy.resource.kind === "selected"
      ? resolved.policy.resource.ids
      : undefined;
    if (driveAllowedIds !== undefined) {
      if (driveAllowedIds.length === 0) {
        throw new BotError("permission/denied", "Drive selected resource scope is empty");
      }
      const allowedIds = new Set(driveAllowedIds);
      if (request.action === "read") {
        const meta = await this.inspectDriveFile(actor, request.id, assertAccess, { signal, spaceGate: options.spaceGate });
        if (!meta || meta.trashed || (!allowedIds.has(meta.id) && !meta.parents.some(p => allowedIds.has(p)))) {
          throw new BotError("permission/denied", "Drive file is outside allowed resource scope");
        }
      } else if (request.action === "create_file") {
        if (!request.parentId || !allowedIds.has(request.parentId)) {
          throw new BotError("permission/denied", "Drive parent folder is outside allowed resource scope");
        }
      }
    }

    signal.throwIfAborted();
    if (record.accessExpiresAt <= this.now() + REFRESH_MARGIN_MS) {
      await this.getRefresh(actor, key, row, record);
      signal.throwIfAborted();
      ({ row, record } = checkGrant());
      if (!access.matchesSnapshot(actor, initialSnapshot, request.action, resourceId, options.spaceGate)) {
        throw new BotError("capability/unavailable", "Google authorization changed during token refresh");
      }
    }

    const invoke = () => {
      switch (request.action) {
        case "search": return this.#api.search(
          record.accessToken,
          request.service,
          request.query,
          signal,
          { driveAllowedIds, range: options.range, requireComplete: options.requireComplete, checkAccess: checkGrant },
        );
        case "read": return this.#api.read(
          record.accessToken,
          request.service,
          request.id,
          signal,
          { driveAllowedIds, requireBody: options.requireComplete },
        );
        case "send": return this.#api.sendMail(record.accessToken, request, signal);
        case "create_draft": return this.#api.createDraft(record.accessToken, request, signal);
        case "create_event": return this.#api.createCalendarEvent(record.accessToken, request, signal);
        case "update_event": return this.#api.updateCalendarEvent(record.accessToken, request, signal);
        case "delete_event": return this.#api.deleteCalendarEvent(record.accessToken, request.id, signal, {
          ifMatch: request.ifMatch,
          sendUpdates: request.sendUpdates,
        });
        case "create_file": return this.#api.createDriveFile(record.accessToken, request, signal);
      }
    };

    // For write actions: synchronously re-verify authorization AND atomically claim outbound send right!
    if (!readOnly) {
      signal.throwIfAborted();
      ({ record } = checkGrant());
      if (!access.matchesSnapshot(actor, initialSnapshot, request.action, resourceId, options.spaceGate)) {
        throw new BotError("capability/unavailable", "Google authorization changed before outbound write");
      }
      options.beforeOutbound?.();
    }

    let result;
    try {
      result = await invoke();
    } catch (error) {
      // NEVER retry writes on 401! Only read actions may refresh and retry once.
      if (!readOnly || !(error instanceof GoogleApiError) || error.code !== "unauthorized") throw error;
      signal.throwIfAborted();
      const current = checkGrant();
      if (current.record.accessToken === record.accessToken) await this.getRefresh(actor, key, current.row, current.record);
      signal.throwIfAborted();
      ({ record } = checkGrant());
      if (!access.matchesSnapshot(actor, initialSnapshot, request.action, resourceId, options.spaceGate)) {
        throw new BotError("capability/unavailable", "Google authorization changed during retry refresh");
      }
      result = await invoke();
    }

    signal.throwIfAborted();
    // Re-check authorization before delivering any protected content back to caller!
    if (!access.matchesSnapshot(actor, initialSnapshot, request.action, resourceId, options.spaceGate)) {
      throw new BotError("capability/unavailable", "Google authorization revoked before result delivery");
    }
    checkGrant();
    return Array.isArray(result) ? result : result ? [result] : [];
  }
}
