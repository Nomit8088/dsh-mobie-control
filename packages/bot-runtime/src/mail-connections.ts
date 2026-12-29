import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import {
  BOT_MAIL_PROVIDERS,
  BotError,
  type BotConnectorTarget,
  type BotMailConnection,
  type BotMailConnectionContext,
  type BotMailConnectionRequest,
  type BotMailConnectionResponse,
  type BotMailProvider,
} from "@dsh-mobile/protocol";
import type { BotSessionActor } from "./admission.ts";
import type { ConnectorAccessAdapter, ConnectorAccessService, ConnectorScene } from "./connector-access.ts";
import { newConnectorGeneration } from "./connector-access-store.ts";
import type { BotConnectorActor, BotConnectorExecutionOptions } from "./google-connections.ts";
import {
  BotMailClient,
  MAIL_PROVIDER_ENDPOINTS,
  MailClientError,
  type MailFolderInfo,
  type MailMessageDetail,
  type MailMessageSummary,
  type MailSendInput,
  type MailTlsConnector,
} from "./mail-client.ts";
import type { BotMailStore, MailConnectionRow } from "./mail-store.ts";

export interface BotMailOptions {
  readonly encryptionKey: Uint8Array;
  readonly providers?: readonly BotMailProvider[];
  readonly connect?: MailTlsConnector;
  readonly timeoutMs?: number;
}

interface StoredMailAccount {
  readonly provider: BotMailProvider;
  readonly email: string;
  readonly authCode: string;
  readonly generation?: string;
  readonly accountEpoch: number;
  readonly nodeEpoch: number;
  readonly state: "connected" | "reauthorize";
}

interface SealedMailPayload {
  readonly accounts: readonly StoredMailAccount[];
}

export type BotMailToolRequest =
  | { readonly action: "list_folders"; readonly provider: BotMailProvider }
  | { readonly action: "list"; readonly provider: BotMailProvider; readonly folder?: string; readonly unreadOnly?: boolean; readonly limit?: number }
  | { readonly action: "search"; readonly provider: BotMailProvider; readonly query: string; readonly folder?: string; readonly limit?: number }
  | { readonly action: "read"; readonly provider: BotMailProvider; readonly uid: number; readonly folder?: string }
  | ({ readonly action: "send"; readonly provider: BotMailProvider } & MailSendInput)
  | ({ readonly action: "create_draft"; readonly provider: BotMailProvider } & MailSendInput)
  | { readonly action: "mark_read" | "mark_unread"; readonly provider: BotMailProvider; readonly uid: number; readonly folder?: string; readonly expectedUidValidity?: number }
  | { readonly action: "delete"; readonly provider: BotMailProvider; readonly uid: number; readonly folder?: string };

export const BOT_MAIL_READ_ONLY_ACTIONS = ["list_folders", "list", "search", "read"] as const;

export function isBotMailReadOnlyAction(action: BotMailToolRequest["action"]): boolean {
  return BOT_MAIL_READ_ONLY_ACTIONS.some(readOnlyAction => readOnlyAction === action);
}

export type BotMailToolResult =
  | { readonly action: "list_folders"; readonly folders: readonly MailFolderInfo[] }
  | { readonly action: "list" | "search"; readonly messages: readonly MailMessageSummary[] }
  | { readonly action: "read"; readonly message: MailMessageDetail }
  | { readonly action: "send"; readonly accepted: number; readonly to: string; readonly subject: string }
  | { readonly action: "create_draft"; readonly folder: string; readonly subject: string }
  | { readonly action: "mark_read" | "mark_unread" | "delete"; readonly uid: number; readonly ok: true };

export const QQ_MAIL_DEFAULT_TARGET: BotConnectorTarget = { app: "qq", instance: "default" };
// Note: IMAP directory-wide EXPUNGE cannot guarantee single-message delete; delete remains disabled by default until verified exact UIDPLUS/UID EXPUNGE support is confirmed.
const QQ_VERIFIED_ACTIONS = new Set(["list_folders", "list", "search", "read", "create_draft", "mark_read", "mark_unread", "send"]);

export class BotMailConnections {
  readonly #key: Buffer;
  readonly #providers: readonly BotMailProvider[];
  readonly #client: BotMailClient;
  #access: ConnectorAccessService | null = null;

  constructor(
    options: BotMailOptions,
    private readonly store: BotMailStore,
    private readonly platformId: string,
    private readonly platformOrigin: string,
    private readonly assertAccess: (session: BotSessionActor) => void,
    private readonly now: () => number,
    access?: ConnectorAccessService,
  ) {
    if (options.encryptionKey.byteLength !== 32) {
      throw new Error("Mail connections require a 32-byte encryption key");
    }
    this.#key = Buffer.from(options.encryptionKey);
    const providers = options.providers?.length ? [...new Set(options.providers)] : [...BOT_MAIL_PROVIDERS];
    this.#providers = providers;
    this.#client = new BotMailClient({ connect: options.connect, timeoutMs: options.timeoutMs });
    if (access) this.bindAccess(access);
  }

  bindAccess(access: ConnectorAccessService): void {
    this.#access = access;
    access.registerAdapter(this.createAccessAdapter());
  }

  createAccessAdapter(): ConnectorAccessAdapter {
    return {
      app: "qq",
      listTargets: () => (this.isConfigured("qq") ? [QQ_MAIL_DEFAULT_TARGET] : []),
      getSlotStatus: (actor, target) => {
        if (target.app !== "qq" || target.instance !== "default" || !this.isConfigured("qq")) return null;
        const loaded = this.loadAccounts(this.accountKey(actor));
        const entry = loaded.accounts.find(item => item.provider === "qq");
        if (!entry) {
          return {
            target,
            configured: true,
            connection: "disconnected",
            upstream: { state: "unknown", labels: [] },
            grantedActionsByService: new Map(),
          };
        }
        const connected = this.isConnected(entry, actor) && Boolean(entry.generation);
        return {
          target,
          configured: true,
          connection: connected ? "connected" : "reauthorize",
          ...(entry.generation ? { generation: entry.generation } : {}),
          accountLabel: entry.email,
          upstream: {
            state: connected ? "partial" : "unknown",
            labels: connected ? ["IMAP/SMTP 授权码（本地按动作收窄）"] : [],
          },
          grantedActionsByService: connected ? new Map([["mail", QQ_VERIFIED_ACTIONS]]) : new Map(),
        };
      },
      checkAuthRequirement: (actor, _target, policy, _activePolicies, email) => {
        if (policy.actions.length === 0) return { requiresAuth: false, upstreamAdded: [] };
        const loaded = this.loadAccounts(this.accountKey(actor));
        const entry = loaded.accounts.find(item => item.provider === "qq");
        const connected = Boolean(entry && this.isConnected(entry, actor) && entry.generation);
        if (!connected) {
          return { requiresAuth: true, upstreamAdded: ["QQ 邮箱 IMAP/SMTP 授权码验证"] };
        }
        if (email && normalizeEmail(email) !== entry!.email) {
          return { requiresAuth: true, upstreamAdded: ["更换 QQ 邮箱账号验证"] };
        }
        return { requiresAuth: false, upstreamAdded: [] };
      },
      disconnectSlot: (session) => {
        const key = this.accountKey(session);
        const loaded = this.loadAccounts(key);
        const remaining = loaded.accounts.filter(item => item.provider !== "qq");
        if (remaining.length !== loaded.accounts.length) {
          this.saveAccounts(key, loaded.row, remaining, loaded.row.revision + 1);
        }
      },
    };
  }

  advertised(): BotMailConnectionContext | undefined {
    if (this.#providers.length === 0) return undefined;
    return { providers: [...this.#providers] };
  }

  isConfigured(provider: BotMailProvider): boolean {
    return this.#providers.includes(provider);
  }

  turnVersion(actor: BotConnectorActor) {
    if (this.#access) return this.#access.serviceDependencyVersion(actor, QQ_MAIL_DEFAULT_TARGET, "mail");
    return this.store.get(this.accountKey(actor)).revision;
  }

  isAvailable(session: BotSessionActor, provider: BotMailProvider, scene: ConnectorScene = "private"): boolean {
    return this.isAvailableForActor(session, provider, () => this.assertAccess(session), scene);
  }

  isAvailableForActor(
    actor: BotConnectorActor,
    provider: BotMailProvider,
    assertAccess: () => void,
    scene: ConnectorScene = "private",
  ): boolean {
    assertAccess();
    if (!this.isConfigured(provider)) return false;
    if (this.#access) {
      return this.#access.resolve({ actor, target: QQ_MAIL_DEFAULT_TARGET, service: "mail", scene }).allowed;
    }
    const loaded = this.loadAccounts(this.accountKey(actor));
    return loaded.accounts.some(entry => entry.provider === provider && this.isConnected(entry, actor));
  }

  availableActionsForActor(
    actor: BotConnectorActor,
    provider: BotMailProvider,
    assertAccess: () => void,
    scene: ConnectorScene = "private",
  ): readonly string[] {
    assertAccess();
    if (!this.isConfigured(provider) || !this.#access) return [];
    const res = this.#access.resolve({ actor, target: QQ_MAIL_DEFAULT_TARGET, service: "mail", scene });
    return res.allowed ? res.effectiveActions : [];
  }

  resolveSnapshotForActor(
    actor: BotConnectorActor,
    provider: BotMailProvider,
    action: string,
    assertAccess: () => void,
    scene: ConnectorScene = "private",
  ) {
    assertAccess();
    if (!this.isConfigured(provider) || !this.#access) throw new BotError("capability/unavailable");
    const res = this.#access.resolve({ actor, target: QQ_MAIL_DEFAULT_TARGET, service: "mail", action, scene });
    if (!res.allowed) throw new BotError("permission/denied", `QQ Mail ${action} is unavailable (${res.reason})`);
    return res.snapshot;
  }

  private isConnected(entry: StoredMailAccount, actor: BotConnectorActor): boolean {
    return entry.state === "connected" && entry.accountEpoch === actor.authEpoch.account && entry.nodeEpoch === actor.authEpoch.node;
  }

  async request(session: BotSessionActor, request: BotMailConnectionRequest): Promise<BotMailConnectionResponse> {
    this.assertAccess(session);
    const key = this.accountKey(session);
    switch (request.action) {
      case "list": {
        const loaded = this.loadAccounts(key);
        const connections = loaded.accounts
          .filter(item => this.isConfigured(item.provider))
          .map(item => this.toView(item, loaded.row.revision, session));
        return { action: "list", connections };
      }
      case "view": {
        this.ensureProvider(request.provider);
        const loaded = this.loadAccounts(key);
        const found = loaded.accounts.find(item => item.provider === request.provider);
        return { action: "view", connection: found ? this.toView(found, loaded.row.revision, session) : null };
      }
      case "connect":
        return this.connect(session, key, request.provider, request.email, request.authCode, request.changeOperationId);
      case "test":
        return this.test(session, key, request.provider);
    }
  }

  execute(session: BotSessionActor, request: BotMailToolRequest, signal?: AbortSignal): Promise<BotMailToolResult> {
    return this.executeForActor(session, request, () => this.assertAccess(session), { signal });
  }

  async executeForActor(
    actor: BotConnectorActor,
    input: BotMailToolRequest,
    assertAccess: () => void,
    options: BotConnectorExecutionOptions = {},
  ): Promise<BotMailToolResult> {
    const request = { ...input };
    if (options.readOnlyOnly && !isBotMailReadOnlyAction(request.action)) {
      throw new BotError("permission/denied", "Only QQ Mail list, search and read are available in scheduled turns");
    }
    if (request.action === "delete") {
      throw new BotError("capability/unavailable", "QQ Mail single-message delete is disabled until exact UID deletion is verified");
    }
    assertAccess();
    const { signal } = options;
    if (signal?.aborted) throw new BotError("turn/cancelled");
    this.ensureProvider(request.provider);
    const scene: ConnectorScene = options.scene ?? (options.readOnlyOnly ? "schedule" : "private");
    let selectedFolders: readonly string[] | undefined;
    if (this.#access) {
      if (!isBotMailReadOnlyAction(request.action) && !options.approvedSnapshot) {
        throw new BotError("permission/denied", "QQ Mail write actions require a verified single-use approval snapshot");
      }
      if (options.approvedSnapshot && !this.#access.matchesSnapshot(actor, options.approvedSnapshot, request.action, options.resourceId, options.spaceGate)) {
        throw new BotError("capability/unavailable", "QQ Mail authorization snapshot is no longer valid");
      }
      const effectiveFolder = "folder" in request && request.folder ? request.folder : "INBOX";
      const resourceIdForCheck = options.resourceId
        ?? (request.action === "list_folders" || request.action === "send" || request.action === "create_draft"
          ? undefined
          : effectiveFolder);
      const resolved = this.#access.resolve({
        actor,
        target: QQ_MAIL_DEFAULT_TARGET,
        service: "mail",
        action: request.action,
        resourceId: resourceIdForCheck,
        scene,
        spaceGate: options.spaceGate,
      });
      if (!resolved.allowed) {
        throw new BotError("capability/unavailable", `QQ Mail ${request.action} is unavailable (${resolved.reason})`);
      }
      if (resolved.policy.resource.kind === "selected") {
        selectedFolders = resolved.policy.resource.ids;
        if (selectedFolders.length === 0) {
          throw new BotError("permission/denied", "QQ Mail selected folder scope is empty");
        }
        if (resourceIdForCheck !== undefined && !selectedFolders.includes(resourceIdForCheck)) {
          throw new BotError("permission/denied", `QQ Mail folder "${resourceIdForCheck}" is outside selected scope`);
        }
      }
    }
    const key = this.accountKey(actor);
    const loaded = this.loadAccounts(key);
    const entry = loaded.accounts.find(item => item.provider === request.provider);
    if (!entry || !this.isConnected(entry, actor)) {
      throw new BotError("capability/unavailable", "QQ 邮箱尚未连接或需要重新验证");
    }

    const checkCurrent = () => {
      if (signal?.aborted) throw new BotError("turn/cancelled");
      assertAccess();
      if (this.store.get(key).revision !== loaded.row.revision) {
        throw new BotError("capability/unavailable", "QQ 邮箱连接已变更");
      }
      if (this.#access && options.approvedSnapshot && !this.#access.matchesSnapshot(actor, options.approvedSnapshot, request.action, options.resourceId, options.spaceGate)) {
        throw new BotError("capability/unavailable", "QQ 邮箱权限已变更");
      }
    };
    const claimBeforeOutbound = () => {
      checkCurrent();
      options.beforeOutbound?.();
    };
    const creds = { provider: entry.provider, email: entry.email, authCode: entry.authCode };
    const invoke = async (): Promise<BotMailToolResult> => {
      switch (request.action) {
        case "list_folders": {
          const folders = await this.#client.listFolders(creds, signal);
          return {
            action: "list_folders",
            folders: selectedFolders ? folders.filter(f => selectedFolders.includes(f.name)) : folders,
          };
        }
        case "list":
          return {
            action: "list",
            messages: await this.#client.listMessages(creds, {
              folder: request.folder,
              unreadOnly: request.unreadOnly,
              limit: request.limit,
            }, signal),
          };
        case "search":
          return {
            action: "search",
            messages: await this.#client.searchMessages(creds, {
              query: request.query,
              folder: request.folder,
              limit: request.limit,
            }, signal),
          };
        case "read":
          return {
            action: "read",
            message: await this.#client.readMessage(creds, { uid: request.uid, folder: request.folder }, signal),
          };
        case "send": {
          const sent = await this.#client.sendMessage(creds, request, signal, claimBeforeOutbound);
          return { action: "send", accepted: sent.accepted, to: request.to, subject: request.subject };
        }
        case "create_draft": {
          const draft = await this.#client.createDraft(creds, request, signal, claimBeforeOutbound);
          return { action: "create_draft", folder: draft.folder, subject: request.subject };
        }
        case "mark_read":
          await this.#client.setSeenFlag(
            creds,
            { uid: request.uid, folder: request.folder, seen: true, expectedUidValidity: request.expectedUidValidity },
            signal,
            claimBeforeOutbound,
          );
          return { action: "mark_read", uid: request.uid, ok: true };
        case "mark_unread":
          await this.#client.setSeenFlag(
            creds,
            { uid: request.uid, folder: request.folder, seen: false, expectedUidValidity: request.expectedUidValidity },
            signal,
            claimBeforeOutbound,
          );
          return { action: "mark_unread", uid: request.uid, ok: true };
      }
    };
    let result: BotMailToolResult;
    try {
      result = await invoke();
    } catch (error) {
      if (error instanceof MailClientError && error.code === "cancelled") throw new BotError("turn/cancelled");
      checkCurrent();
      if (!(error instanceof MailClientError)) throw error;
      if (error.code === "auth-failed") {
        this.markReauthorize(key, request.provider, loaded.row.revision);
        throw new BotError("capability/unavailable", "QQ 邮箱授权码已失效，请在连接应用中重新验证");
      }
      if (error.code === "invalid-input") throw new BotError("protocol/args-invalid", error.message);
      throw new BotError("mail/connect-failed", error.message);
    }
    checkCurrent();
    return result;
  }

  private async connect(
    session: BotSessionActor,
    key: string,
    provider: BotMailProvider,
    rawEmail: string,
    authCode: string,
    changeOperationId: string,
  ): Promise<BotMailConnectionResponse> {
    this.ensureProvider(provider);
    if (!this.#access) throw new BotError("capability/unavailable", "connector access service is not bound");
    const email = normalizeEmail(rawEmail);
    const ep = MAIL_PROVIDER_ENDPOINTS[provider];
    const domain = email.split("@")[1] ?? "";
    if (ep.allowedDomains && !ep.allowedDomains.includes(domain)) {
      throw new BotError("protocol/args-invalid", "请填写有效的 QQ 邮箱地址（@qq.com、@foxmail.com 或 @vip.qq.com）");
    }

    const draft = this.#access.claimAuthOperation(session, changeOperationId, QQ_MAIL_DEFAULT_TARGET);
    if (draft.email && normalizeEmail(draft.email) !== email) {
      this.#access.failAuthOperation(draft.ownerKey, changeOperationId, "failed", "connector/conflict");
      throw new BotError("connector/conflict", "输入的邮箱地址与预览确认不一致");
    }

    try {
      await this.#client.verifyCredentials({ provider, email, authCode });
    } catch (error) {
      const code = error instanceof MailClientError && error.code === "auth-failed" ? "mail/auth-failed" : "mail/connect-failed";
      this.#access.failAuthOperation(draft.ownerKey, changeOperationId, "failed", code);
      if (error instanceof MailClientError) {
        if (error.code === "auth-failed") throw new BotError("mail/auth-failed", error.message);
        throw new BotError("mail/connect-failed", error.message);
      }
      throw new BotError("mail/connect-failed", "无法连接到 QQ 邮箱服务器，请稍后重试");
    }

    // Re-check live access after async network verification.
    this.assertAccess(session);
    const loaded = this.loadAccounts(key);
    const committed = this.#access.completeAuthOperation({
      ownerKey: draft.ownerKey,
      accountId: session.accountId,
      nodeId: session.nodeId,
      operationId: changeOperationId,
      target: QQ_MAIL_DEFAULT_TARGET,
      grantedActionsByService: new Map([["mail", QQ_VERIFIED_ACTIONS]]),
      newGeneration: newConnectorGeneration(),
    });
    const nextEntry: StoredMailAccount = {
      provider,
      email,
      authCode,
      generation: committed.generation,
      accountEpoch: session.authEpoch.account,
      nodeEpoch: session.authEpoch.node,
      state: "connected",
    };
    const nextAccounts = [...loaded.accounts.filter(item => item.provider !== provider), nextEntry];
    const nextRevision = loaded.row.revision + 1;
    this.saveAccounts(key, loaded.row, nextAccounts, nextRevision);
    void this.now();
    return { action: "connect", connection: this.toView(nextEntry, committed.revision, session) };
  }

  private async test(
    session: BotSessionActor,
    key: string,
    provider: BotMailProvider,
  ): Promise<BotMailConnectionResponse> {
    this.ensureProvider(provider);
    const loaded = this.loadAccounts(key);
    const found = loaded.accounts.find(item => item.provider === provider);
    if (!found) return { action: "test", connection: null };

    try {
      await this.#client.verifyCredentials({ provider: found.provider, email: found.email, authCode: found.authCode });
      this.assertAccess(session);
      // `test` only verifies credentials and MUST NOT revive revoked/reauthorize authorization!
      const rev = this.#access
        ? this.#access.store.currentRevision(this.#access.slotKey(session, QQ_MAIL_DEFAULT_TARGET))
        : loaded.row.revision;
      return { action: "test", connection: this.toView(found, rev, session) };
    } catch (error) {
      if (error instanceof MailClientError && error.code === "auth-failed") {
        this.markReauthorize(key, provider);
        throw new BotError("mail/auth-failed", error.message);
      }
      if (error instanceof MailClientError) {
        throw new BotError("mail/connect-failed", error.message);
      }
      throw error;
    }
  }

  private markReauthorize(key: string, provider: BotMailProvider, expectedRevision?: number): void {
    try {
      const loaded = this.loadAccounts(key);
      if (expectedRevision !== undefined && loaded.row.revision !== expectedRevision) return;
      const found = loaded.accounts.find(item => item.provider === provider);
      if (!found || found.state === "reauthorize") return;
      const updated: StoredMailAccount = { ...found, state: "reauthorize" };
      this.saveAccounts(
        key,
        loaded.row,
        loaded.accounts.map(item => item.provider === provider ? updated : item),
        loaded.row.revision + 1,
      );
    } catch { /* best-effort */ }
  }

  private ensureProvider(provider: BotMailProvider): void {
    if (!this.isConfigured(provider)) {
      throw new BotError("capability/unavailable", `Mail provider "${provider}" is not enabled on this node`);
    }
  }

  private accountKey(actor: BotConnectorActor): string {
    return JSON.stringify([this.platformId, this.platformOrigin, actor.nodeId, actor.accountId]);
  }

  private aad(key: string, revision: number): Buffer {
    return Buffer.from(JSON.stringify(["cetus/mail-connection/v1", key, revision]));
  }

  private seal(key: string, revision: number, payload: SealedMailPayload): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key, iv);
    cipher.setAAD(this.aad(key, revision));
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
  }

  private open(key: string, row: MailConnectionRow): SealedMailPayload {
    if (!row.sealed) return { accounts: [] };
    const [ivStr, tagStr, dataStr] = row.sealed.split(".");
    if (!ivStr || !tagStr || !dataStr) return { accounts: [] };
    try {
      const decipher = createDecipheriv("aes-256-gcm", this.#key, Buffer.from(ivStr, "base64url"));
      decipher.setAAD(this.aad(key, row.revision));
      decipher.setAuthTag(Buffer.from(tagStr, "base64url"));
      const raw = Buffer.concat([decipher.update(Buffer.from(dataStr, "base64url")), decipher.final()]).toString("utf8");
      const parsed = JSON.parse(raw) as Partial<SealedMailPayload>;
      if (!Array.isArray(parsed.accounts)) return { accounts: [] };
      return { accounts: parsed.accounts };
    } catch {
      return { accounts: [] };
    }
  }

  private loadAccounts(key: string): { row: MailConnectionRow; accounts: readonly StoredMailAccount[] } {
    const row = this.store.get(key);
    return { row, accounts: this.open(key, row).accounts };
  }

  private saveAccounts(
    key: string,
    expected: MailConnectionRow,
    accounts: readonly StoredMailAccount[],
    nextRevision: number,
  ): void {
    const sealed = accounts.length === 0 ? null : this.seal(key, nextRevision, { accounts });
    this.store.write(key, expected, { revision: nextRevision, sealed });
  }

  private toView(entry: StoredMailAccount, revision: number, session: BotSessionActor): BotMailConnection {
    const staleEpoch = entry.accountEpoch !== session.authEpoch.account || entry.nodeEpoch !== session.authEpoch.node;
    return {
      provider: entry.provider,
      email: entry.email,
      revision,
      state: staleEpoch ? "reauthorize" : entry.state,
    };
  }
}

function normalizeEmail(raw: string): string {
  const trimmed = raw.trim();
  const at = trimmed.lastIndexOf("@");
  if (at <= 0) return trimmed;
  return `${trimmed.slice(0, at)}@${trimmed.slice(at + 1).toLowerCase()}`;
}
