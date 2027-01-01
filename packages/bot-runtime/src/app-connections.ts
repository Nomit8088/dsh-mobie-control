import { createHash, randomBytes } from "node:crypto";
import { rename } from "node:fs/promises";
import { vaultStorage } from "./obsidian-vault-fs.ts";
import {
  BOT_SKILL_MAX_CONTENT_BYTES, BotError, isPlatformAccountId,
  type BotCTeamConnection, type BotCTeamConnectionRequest, type BotCTeamConnectionResponse,
  parseBotGitLabConnectionRequest, type BotGitLabConnection, type BotGitLabConnectionRequest, type BotGitLabConnectionResponse,
  type BotGitLabProjectScope,
  type BotObsidianConnection, type BotObsidianConnectionRequest, type BotObsidianConnectionResponse,
} from "@dsh-mobile/protocol";
import type { AppConnectorAccess } from "./app-connector-access.ts";
import type { BotAppConnector, BotAppConnectionStore, ConnectionRecord, ConnectorCleanupTarget } from "./app-connection-store.ts";
import {
  DEFAULT_OBSIDIAN_MAX_FILE_BYTES, DEFAULT_OBSIDIAN_MAX_VAULT_BYTES, DEFAULT_OBSIDIAN_SYNC_INTERVAL_SEC,
  type BotRuntimeConfig,
} from "./config.ts";
import {
  parseConnectorBaseUrl, requestConnectorJson, resolveConnectorDestination, usesIntranetConnectorRoute,
  type ConnectorNetworkOptions, type HttpConnector,
} from "./connector-http.ts";
import type { BotConnectorStatusItem } from "./connector-status.ts";
import { executeCTeamAction, probeCTeamConnection, type BotCTeamAction } from "./cteam-api.ts";
import {
  executeGitLabAction, gitlabIssueSnapshot, gitlabProjectMatches, inspectGitlabIssueNote, isGitLabWriteAction, probeGitLabConnection,
  type BotGitLabAction, type GitLabIssueComment, type GitLabIssueTarget, type GitLabSession,
} from "./gitlab-api.ts";
import { ObsidianVault, ObsidianVaultError } from "./obsidian-vault.ts";
import type { AccountSkillUpsertRecord, BotSkillStore } from "./skill-store.ts";
import { parseSkillMarkdown } from "./skills.ts";
import { BotConnectorApiError, connectorRedactor, jsonObject } from "./rest-api-common.ts";

interface StoredConnection {
  readonly accountEpoch: number;
  readonly nodeEpoch: number;
  readonly token: string;
  readonly generation?: string;
  readonly intranet: boolean;
}

type StoredGitLab = StoredConnection & Pick<BotGitLabConnection, "instanceId" | "baseUrl" | "alias"> & {
  readonly projectScope?: BotGitLabProjectScope | null;
};
type StoredCTeam = StoredConnection & Pick<BotCTeamConnection, "userId"> & { readonly baseUrl: string };
type StoredObsidian = StoredConnection & Pick<BotObsidianConnection, "remoteUrl" | "branch" | "notesSubdir" | "skillsSubdir" | "writePolicy">;
type KnowledgeGitGuard = (scope: { platformId: string; nodeId: string; accountId: string }, remoteUrl: string) => boolean;

type ObsidianRead =
  | { readonly action: "list_tree" | "recent"; readonly prefix?: string; readonly limit?: number }
  | { readonly action: "search"; readonly query: string; readonly prefix?: string; readonly limit?: number }
  | { readonly action: "read"; readonly paths: readonly string[] };

type ObsidianWrite = {
  readonly action: "create_note" | "append_note" | "update_note";
  readonly path: string;
  readonly content: string;
};

const labels = { gitlab: "GitLab", cteam: "CTeam", obsidian: "Obsidian" } as const;
const unavailable = () => new BotError("capability/unavailable");
const disconnected = () => new BotError("connector/not-connected");
const conflict = () => new BotError("connector/conflict");
const obsidianWriteActions = { create_note: "create", append_note: "append", update_note: "replace" } as const;

function rejectBotToggle(action: string): void {
  if (action === "toggle") throw new BotError("capability/unavailable", "Connector permissions apply to the entire account");
}

function viewFlags(entry: StoredConnection, actor: AppConnectorAccess, revision: number) {
  const connected = entry.nodeEpoch === actor.authEpoch.node && entry.accountEpoch === actor.authEpoch.account;
  return {
    revision,
    botEnabled: connected,
    state: connected ? "connected" as const : "reauthorize" as const,
  };
}

function gitlabView(entry: StoredGitLab, actor: AppConnectorAccess, revision: number): BotGitLabConnection {
  return { ...viewFlags(entry, actor, revision), instanceId: entry.instanceId, baseUrl: entry.baseUrl, alias: entry.alias };
}

function obsidianView(entry: StoredObsidian, actor: AppConnectorAccess, revision: number): BotObsidianConnection {
  const { remoteUrl, branch, notesSubdir, skillsSubdir, writePolicy } = entry;
  return { ...viewFlags(entry, actor, revision), remoteUrl, branch, notesSubdir, skillsSubdir, writePolicy };
}

function canonicalBase(raw: string, kind: BotAppConnector): string {
  return parseConnectorBaseUrl(raw, kind).href.replace(/\/+$/u, "");
}

export function repositoryKey(url: string): string {
  const parsed = new URL(canonicalBase(url, "obsidian"));
  const path = parsed.pathname.toLowerCase().replace(/\/{2,}/g, "/").replace(/\.git$/, "");
  return createHash("sha256").update(parsed.origin + path).digest("hex");
}

export class BotAppConnections {
  readonly #scope: string;
  readonly #key: Buffer;
  readonly #network: ConnectorNetworkOptions;
  readonly #vault?: ObsidianVault;
  readonly #lastSync = new Map<string, number>();
  readonly #queues = new Map<string, Promise<unknown>>();
  readonly #running = new Set<{ actor: AppConnectorAccess; kind: BotAppConnector; intranet: boolean; controller: AbortController; repository?: string }>();
  #knowledgeGitGuard?: KnowledgeGitGuard;
  #closed = false;

  constructor(
    private readonly config: BotRuntimeConfig,
    private readonly store: BotAppConnectionStore,
    private readonly skills: BotSkillStore,
    private readonly maxPrivateSkills: number,
    key: Uint8Array,
    network?: Pick<ConnectorNetworkOptions, "resolve" | "dial"> & { readonly obsidianVault?: ObsidianVault },
  ) {
    if (key.byteLength !== 32) throw new Error("App connectors require a 32-byte encryption key");
    this.#key = Buffer.from(key);
    this.#scope = JSON.stringify([config.platformId, config.platformOrigin, config.nodeId]);
    this.#network = {
      resolve: network?.resolve,
      dial: network?.dial,
      allowlist: config.intranetHostAllowlist ?? [],
      excludedHosts: [config.platformOrigin, config.publicEndpoint].flatMap(value => value ? [new URL(value).hostname] : []),
    };
    if (config.obsidian?.enabled) {
      this.#vault = network?.obsidianVault ?? new ObsidianVault({ dataDir: config.dataDir, gitBin: config.obsidian.gitBinaryPath,
        maxVaultBytes: config.obsidian.maxVaultBytes ?? DEFAULT_OBSIDIAN_MAX_VAULT_BYTES,
        maxNoteBytes: config.obsidian.maxFileBytes ?? DEFAULT_OBSIDIAN_MAX_FILE_BYTES });
    }
  }

  configured(kind: BotAppConnector): boolean {
    switch (kind) {
      case "gitlab": return this.config.gitlab?.enabled === true;
      case "cteam": return this.config.cteam?.enabled === true && Boolean(this.config.cteam.openApi);
      case "obsidian": return this.#vault !== undefined;
    }
  }

  private check(actor: AppConnectorAccess, kind: BotAppConnector, intranet = false) {
    if (this.#closed || !this.configured(kind) || (actor.negotiated && !actor.negotiated.includes(kind)) ||
        !isPlatformAccountId(actor.accountId) || actor.nodeId !== this.config.nodeId) throw unavailable();
    const permissions = actor.permissions();
    if (!permissions.connectors || (kind === "cteam" && permissions.enterpriseConnectors !== true)) throw unavailable();
    const cleanups = this.store.pendingCleanups(actor.accountId);
    if (cleanups.some(item => item.target === "all" || (kind === "cteam" && item.target === "enterprise") ||
        (kind === "obsidian" && item.target === "vault"))) throw unavailable();
    const intranetAllowed = permissions.intranetConnectors === true && !cleanups.some(item => item.target === "intranet");
    if (intranet && !intranetAllowed) throw new BotError("connector/target-blocked");
    return { intranetAllowed };
  }

  private load<T>(kind: BotAppConnector, actor: AppConnectorAccess): ConnectionRecord<T> {
    return this.store.read(kind, actor.accountId, this.#scope, this.#key);
  }

  private save<T>(kind: BotAppConnector, actor: AppConnectorAccess, expected: number, record: T | null): number {
    return this.store.write(kind, actor.accountId, this.#scope, this.#key, expected, record);
  }

  private isIntranet(kind: BotAppConnector, entry: StoredGitLab | StoredCTeam | StoredObsidian): boolean {
    return entry.intranet || usesIntranetConnectorRoute("remoteUrl" in entry ? entry.remoteUrl : entry.baseUrl, kind, this.#network);
  }

  private available(kind: BotAppConnector, entry: StoredGitLab | StoredCTeam | StoredObsidian,
    actor: AppConnectorAccess, revision: number, intranetAllowed: boolean) {
    return (!this.isIntranet(kind, entry) || intranetAllowed) && viewFlags(entry, actor, revision).botEnabled;
  }

  private stamp(actor: AppConnectorAccess, token: string, intranet: boolean): StoredConnection {
    return { token, intranet, generation: randomBytes(16).toString("hex"), accountEpoch: actor.authEpoch.account,
      nodeEpoch: actor.authEpoch.node };
  }

  private run<T>(actor: AppConnectorAccess, kind: BotAppConnector, intranet: boolean, outer: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>, remoteUrl?: string): Promise<T> {
    this.check(actor, kind, intranet);
    const repository = remoteUrl && repositoryKey(remoteUrl);
    if (repository && this.store.protectedRepository(repository)) throw disconnected();
    const controller = new AbortController();
    const deadline = AbortSignal.timeout(kind === "obsidian" ? 110_000 : 25_000);
    const signal = AbortSignal.any(outer ? [outer, controller.signal, deadline] : [controller.signal, deadline]);
    const item = { actor, kind, intranet, controller, repository };
    this.#running.add(item);
    const enforce = () => {
      try {
        this.check(actor, kind, intranet);
        if (repository && this.store.protectedRepository(repository)) throw disconnected();
      } catch (error) { controller.abort(error); }
    };
    const timer = setInterval(enforce, 250);
    timer.unref();
    return (async () => {
      try {
        signal.throwIfAborted();
        const result = await run(signal);
        enforce();
        signal.throwIfAborted();
        return result;
      } catch (error) {
        if (deadline.aborted && !outer?.aborted && !controller.signal.aborted) {
          throw new BotError(kind === "obsidian" ? "obsidian/sync-failed" : "connector/connect-failed");
        }
        signal.throwIfAborted();
        if (error instanceof ObsidianVaultError) {
          switch (error.code) {
            case "invalid-path": case "invalid-note": case "unsafe-vault":
              throw new BotError("obsidian/unsafe-path", error.message);
            case "quota-exceeded": throw new BotError("obsidian/quota-exceeded");
            case "not-connected": throw disconnected();
            case "already-exists": throw conflict();
            case "not-found": throw new BotError("obsidian/unsafe-path", error.message);
            case "invalid-remote": throw new BotError("connector/target-blocked");
            case "aborted": throw new BotError("turn/cancelled");
            default: throw new BotError("obsidian/sync-failed", error.message);
          }
        }
        if (error instanceof BotConnectorApiError) {
          if (error.code === "invalid-input") throw new BotError("protocol/args-invalid");
          if (error.code === "unavailable") throw unavailable();
          if (error.code === "approval-required") throw new BotError("permission/denied");
          if (error.code === "cancelled") throw new BotError("turn/cancelled");
          throw new BotError("connector/connect-failed");
        }
        throw error;
      } finally {
        clearInterval(timer);
        this.#running.delete(item);
      }
    })();
  }

  private request(actor: AppConnectorAccess, kind: HttpConnector, baseUrl: string, intranet: boolean,
    isCurrent?: () => boolean, beforeDial?: () => void) {
    const access = () => {
      if (isCurrent && !isCurrent()) throw conflict();
      return this.check(actor, kind, intranet);
    };
    return (input: Parameters<typeof requestConnectorJson>[0]["input"], signal: AbortSignal) =>
      requestConnectorJson({ baseUrl, kind, network: this.#network, input, signal, access, beforeDial });
  }

  private requireRevision<T>(kind: BotAppConnector, actor: AppConnectorAccess, revision: number) {
    if (this.load<T>(kind, actor).revision !== revision) throw conflict();
  }

  async gitlab(actor: AppConnectorAccess, args: BotGitLabConnectionRequest, outer?: AbortSignal): Promise<BotGitLabConnectionResponse> {
    const { intranetAllowed } = this.check(actor, "gitlab");
    rejectBotToggle(args.action);
    const { revision, value } = this.load<readonly StoredGitLab[]>("gitlab", actor);
    const entries = value ?? [];
    const visible = entries.filter(entry => !this.isIntranet("gitlab", entry) || intranetAllowed);
    if (args.action === "list") return { action: "list", connections: visible.map(entry => gitlabView(entry, actor, revision)) };
    if (args.action === "connect") {
      const baseUrl = canonicalBase(args.baseUrl, "gitlab");
      const intranet = usesIntranetConnectorRoute(baseUrl, "gitlab", this.#network);
      this.check(actor, "gitlab", intranet);
      const existing = visible.find(entry => entry.baseUrl === baseUrl);
      if (!existing && entries.length >= (this.config.gitlab?.maxInstancesPerAccount ?? 4)) throw new BotError("connector/limit-exceeded");
      return this.run(actor, "gitlab", intranet, outer, async signal => {
        await probeGitLabConnection({ request: this.request(actor, "gitlab", baseUrl, intranet), token: args.accessToken, signal });
        signal.throwIfAborted();
        this.check(actor, "gitlab", intranet);
        const next: StoredGitLab = { ...this.stamp(actor, args.accessToken, intranet), baseUrl,
          instanceId: existing?.instanceId ?? randomBytes(16).toString("hex"), alias: args.alias ?? existing?.alias ?? null };
        const nextRevision = this.save("gitlab", actor, revision, [...entries.filter(entry => entry !== existing), next]);
        return { action: "connect", connection: gitlabView(next, actor, nextRevision) };
      });
    }
    const entry = visible.find(item => item.instanceId === args.instanceId);
    if (args.action === "view") return { action: "view", connection: entry ? gitlabView(entry, actor, revision) : null };
    if (!entry) throw disconnected();
    if (args.action === "get_project_scope" || args.action === "set_project_scope") {
      if (!actor.negotiated?.includes("gitlab") || !viewFlags(entry, actor, revision).botEnabled) throw disconnected();
      const { instanceId } = entry;
      if (args.action === "get_project_scope") return { action: args.action, instanceId, revision, scope: entry.projectScope ?? null };
      if (revision !== args.revision) throw conflict();
      const parsed = parseBotGitLabConnectionRequest(structuredClone(args));
      if (parsed?.action !== "set_project_scope") throw new BotError("protocol/args-invalid");
      const { scope } = parsed;
      const signal = outer ?? new AbortController().signal;
      const check = () => {
        signal.throwIfAborted();
        this.check(actor, "gitlab", this.isIntranet("gitlab", entry));
      };
      if (scope && !await this.verifyGitlabProject(actor, instanceId, revision, signal, check, scope.projectId, scope.path)) throw conflict();
      check();
      const next = { ...entry, projectScope: scope, generation: randomBytes(16).toString("hex") };
      const nextRevision = this.save("gitlab", actor, revision, entries.map(item => item === entry ? next : item));
      return { action: args.action, instanceId, revision: nextRevision, scope };
    }
    if (args.action === "test") {
      if (viewFlags(entry, actor, revision).state !== "connected") throw disconnected();
      const intranet = this.isIntranet("gitlab", entry);
      return this.run(actor, "gitlab", intranet, outer, async signal => {
        await probeGitLabConnection({ request: this.request(actor, "gitlab", entry.baseUrl, intranet), token: entry.token, signal });
        this.requireRevision("gitlab", actor, revision);
        return { action: "test", connection: gitlabView(entry, actor, revision) };
      });
    }
    if (args.action !== "disconnect" || revision !== args.revision) throw conflict();
    const remaining = entries.filter(item => item !== entry);
    this.save("gitlab", actor, revision, remaining.length ? remaining : null);
    return { action: "disconnect", connection: null };
  }

  async cteam(actor: AppConnectorAccess, args: BotCTeamConnectionRequest, outer?: AbortSignal): Promise<BotCTeamConnectionResponse> {
    this.check(actor, "cteam");
    rejectBotToggle(args.action);
    const config = this.config.cteam!;
    const baseUrl = canonicalBase(config.baseUrl, "cteam");
    const contract = config.openApi!;
    const intranet = usesIntranetConnectorRoute(baseUrl, "cteam", this.#network);
    this.check(actor, "cteam", intranet);
    const { revision, value } = this.load<StoredCTeam>("cteam", actor);
    const entry = value?.baseUrl === baseUrl ? value : null;
    const view = (item: StoredCTeam, rev: number): BotCTeamConnection => ({ ...viewFlags(item, actor, rev), userId: item.userId });
    if (args.action === "view") return { action: "view", connection: entry ? view(entry, revision) : null };
    if (args.action === "connect" || args.action === "test") {
      const credentials = args.action === "connect" ? { token: args.accessToken, userId: args.userId } : entry;
      if (!credentials || (args.action === "test" && entry && viewFlags(entry, actor, revision).state !== "connected")) throw disconnected();
      return this.run(actor, "cteam", intranet, outer, async signal => {
        await probeCTeamConnection({ request: this.request(actor, "cteam", baseUrl, intranet), contract, ...credentials, signal });
        this.requireRevision("cteam", actor, revision);
        signal.throwIfAborted();
        this.check(actor, "cteam", intranet);
        if (args.action === "test" && entry) return { action: "test", connection: view(entry, revision) };
        const next: StoredCTeam = { ...this.stamp(actor, credentials.token, intranet), baseUrl, userId: credentials.userId };
        const nextRevision = this.save("cteam", actor, revision, next);
        return { action: "connect", connection: view(next, nextRevision) };
      });
    }
    if (args.action !== "disconnect" || revision !== args.revision) throw conflict();
    this.save("cteam", actor, revision, null);
    return { action: "disconnect", connection: null };
  }

  listGitlabForTools(actor: AppConnectorAccess) {
    const { intranetAllowed } = this.check(actor, "gitlab");
    const { revision, value } = this.load<readonly StoredGitLab[]>("gitlab", actor);
    return { revision, instances: (value ?? []).filter(item => this.available("gitlab", item, actor, revision, intranetAllowed)).map(item => ({
      instanceId: item.instanceId, alias: item.alias, host: parseConnectorBaseUrl(item.baseUrl, "gitlab").hostname,
    })) };
  }

  /** Local disambiguation only. A named but unavailable instance must not route to another one. */
  gitlabNamesForSelection(actor: AppConnectorAccess) {
    this.check(actor, "gitlab");
    const { value } = this.load<readonly StoredGitLab[]>("gitlab", actor);
    return (value ?? []).map(({ instanceId, alias }) => ({ instanceId, alias }));
  }

  gitlabReadScope(actor: AppConnectorAccess, instanceId: string, revision: number): BotGitLabProjectScope | undefined {
    if (!actor.negotiated?.includes("gitlab")) return;
    const { intranetAllowed } = this.check(actor, "gitlab");
    const data = this.load<readonly StoredGitLab[]>("gitlab", actor);
    if (data.revision !== revision) return;
    const entry = data.value?.find(item => item.instanceId === instanceId);
    if (entry?.projectScope && this.available("gitlab", entry, actor, revision, intranetAllowed)) return entry.projectScope;
  }

  /** Resolve a pasted issue link locally against a unique authorized base, including its port and subpath. */
  resolveGitlabIssueLink(actor: AppConnectorAccess, projectUrl: string) {
    if (!actor.negotiated?.includes("gitlab")) return;
    const { intranetAllowed } = this.check(actor, "gitlab");
    const { revision, value } = this.load<readonly StoredGitLab[]>("gitlab", actor);
    const matches = (value ?? []).filter(item => projectUrl.startsWith(`${item.baseUrl}/`)
      && this.available("gitlab", item, actor, revision, intranetAllowed));
    if (matches.length !== 1) return;
    const { instanceId, baseUrl } = matches[0]!;
    return { instanceId, revision, projectId: projectUrl.slice(baseUrl.length + 1) };
  }

  /** Scope evidence reads and writes to one authorized instance. No credential or raw response escapes. */
  private gitlabSession(actor: AppConnectorAccess, instanceId: string, revision: number, signal: AbortSignal, assertAccess: () => void) {
    if (!actor.negotiated?.includes("gitlab")) throw unavailable();
    const { intranetAllowed } = this.check(actor, "gitlab");
    const data = this.load<readonly StoredGitLab[]>("gitlab", actor);
    const entry = data.value?.find(item => item.instanceId === instanceId);
    if (!entry || data.revision !== revision || !this.available("gitlab", entry, actor, revision, intranetAllowed)) throw conflict();
    const intranet = this.isIntranet("gitlab", entry);
    const current = () => {
      assertAccess();
      this.requireRevision("gitlab", actor, revision);
      return true;
    };
    const run = <T>(work: (session: GitLabSession) => Promise<T>, beforeDial?: () => void) =>
      this.run(actor, "gitlab", intranet, signal, async operationSignal => {
        const request = this.request(actor, "gitlab", entry.baseUrl, intranet, current, beforeDial);
        const result = await work({ request, token: entry.token, signal: operationSignal });
        current();
        return result;
      });
    return run;
  }

  verifyGitlabProject(actor: AppConnectorAccess, instanceId: string, revision: number, signal: AbortSignal,
    assertAccess: () => void, id: number, path: string) {
    const run = this.gitlabSession(actor, instanceId, revision, signal, assertAccess);
    return run(session => gitlabProjectMatches(session, id, path));
  }

  /** Internal readers may only fetch this immutable project ID or its approved open defect list. */
  readScopedGitlab<T>(actor: AppConnectorAccess, instanceId: string, revision: number, signal: AbortSignal,
    assertAccess: () => void, work: (session: GitLabSession, scope: BotGitLabProjectScope) => Promise<T>) {
    assertAccess();
    const scope = this.gitlabReadScope(actor, instanceId, revision);
    if (!scope) throw new BotError("permission/denied");
    const run = this.gitlabSession(actor, instanceId, revision, signal, assertAccess);
    const path = ["api", "v4", "projects", String(scope.projectId)];
    return run(session => work({ ...session, request: async input => {
      const { segments, query } = input;
      if (input.method && input.method !== "GET" || input.body !== undefined || !path.every((part, i) => part === segments[i])) throw unavailable();
      const headers = { "PRIVATE-TOKEN": session.token };
      if (segments.length === 4 && !query) {
        const row = jsonObject(await session.request({ segments: path, headers }, session.signal));
        if (row.id !== scope.projectId || row.path_with_namespace !== scope.path) throw conflict();
        return row;
      }
      if (segments.length !== 5 || segments[4] !== "issues" || !scope.bugLabel || !query || Object.keys(query).length !== 5
        || query.scope !== "all" || query.page !== 1 || query.per_page !== 100 || query.state !== "opened" || query.labels !== scope.bugLabel) throw unavailable();
      return session.request({ segments: [...path, "issues"], headers, query: { ...query }, onPage: input.onPage }, session.signal);
    } }, Object.freeze(scope)));
  }

  gitlabComments(actor: AppConnectorAccess, instanceId: string, revision: number, signal: AbortSignal, assertAccess: () => void) {
    const run = this.gitlabSession(actor, instanceId, revision, signal, assertAccess);
    return {
      snapshot: (action: GitLabIssueComment, requireCommentAccess = false) =>
        run(session => gitlabIssueSnapshot(session, action, requireCommentAccess)),
      post: (target: GitLabIssueTarget, body: string, consume: () => void) => run(async session => {
        if (typeof consume !== "function") throw new BotError("permission/denied");
        const result = await executeGitLabAction({ ...session, approved: true,
          action: { action: "comment_issue", instanceId, projectId: target.projectId, iid: target.iid, body } });
        return result.items[0]?.id;
      }, consume),
      inspect: (target: GitLabIssueTarget, noteId: number, digest: string) =>
        run(session => inspectGitlabIssueNote(session, target, noteId, digest)),
    };
  }

  async useGitlab(actor: AppConnectorAccess, action: BotGitLabAction, signal: AbortSignal, approval?: { revision: number }) {
    const snapshot = this.listGitlabForTools(actor);
    const writing = isGitLabWriteAction(action);
    if (writing && (!approval || snapshot.revision !== approval.revision)) throw conflict();
    const target = action.instanceId ? snapshot.instances.find(entry => entry.instanceId === action.instanceId)
      : snapshot.instances.length === 1 ? snapshot.instances[0] : undefined;
    if (!target) throw new BotError("connector/not-connected", "select an enabled GitLab instance");
    const entry = this.load<readonly StoredGitLab[]>("gitlab", actor).value?.find(item => item.instanceId === target.instanceId);
    if (!entry) throw disconnected();
    const intranet = this.isIntranet("gitlab", entry);
    return this.run(actor, "gitlab", intranet, signal, async operationSignal => {
      const result = await executeGitLabAction({
        request: this.request(actor, "gitlab", entry.baseUrl, intranet, () => this.load("gitlab", actor).revision === snapshot.revision),
        origin: intranet ? undefined : new URL(entry.baseUrl).origin,
        action, token: entry.token, signal: operationSignal, approved: writing && Boolean(approval),
      });
      this.requireRevision("gitlab", actor, snapshot.revision);
      return result;
    });
  }

  async useCteam(actor: AppConnectorAccess, action: BotCTeamAction, signal: AbortSignal) {
    const { intranetAllowed } = this.check(actor, "cteam");
    const { revision, value } = this.load<StoredCTeam>("cteam", actor);
    if (!value || value.baseUrl !== canonicalBase(this.config.cteam!.baseUrl, "cteam") || !this.available("cteam", value, actor, revision, intranetAllowed)) throw disconnected();
    const intranet = this.isIntranet("cteam", value);
    return this.run(actor, "cteam", intranet, signal, async operationSignal => {
      const result = await executeCTeamAction({
        contract: this.config.cteam!.openApi,
        request: this.request(actor, "cteam", value.baseUrl, intranet, () => this.load("cteam", actor).revision === revision),
        action, token: value.token, userId: value.userId, signal: operationSignal,
      });
      this.requireRevision("cteam", actor, revision);
      return result;
    });
  }

  setKnowledgeGitGuard(guard: KnowledgeGitGuard): void {
    this.#knowledgeGitGuard = guard;
  }

  /** An owner-supplied URL must never evict a legacy checkout, including an unfinished first clone. */
  assertKnowledgeGitAvailable(remoteUrl: string, accountId: string): void {
    const repository = repositoryKey(remoteUrl);
    const { value } = this.store.read<StoredObsidian>("obsidian", accountId, this.#scope, this.#key);
    if (this.store.protectedRepository(repository) || (value && repositoryKey(value.remoteUrl) === repository)
        || [...this.#running].some(item => item.actor.accountId === accountId && item.repository === repository)) {
      throw new BotError("permission/denied", "knowledge/conflict");
    }
  }

  /** Only an operator-configured repository can quarantine a legacy connection. */
  async protectKnowledgeGit(remoteUrl: string, ownerAccountId?: string): Promise<void> {
    if (ownerAccountId !== undefined) return this.assertKnowledgeGitAvailable(remoteUrl, ownerAccountId);
    const repository = repositoryKey(remoteUrl);
    this.store.protectRepository(repository);
    const accounts = new Set(this.store.obsidianAccounts());
    for (const item of this.#running) {
      if (item.repository !== repository) continue;
      accounts.add(item.actor.accountId);
      item.controller.abort(disconnected());
    }
    await Promise.all([...accounts].map(accountId => this.serialized(accountId, async () => {
      const { value } = this.store.read<StoredObsidian>("obsidian", accountId, this.#scope, this.#key);
      if (!value || repositoryKey(value.remoteUrl) === repository) await this.quarantineVault(accountId);
    })));
  }

  private async quarantineVault(accountId: string): Promise<boolean> {
    const { value, revision } = this.store.read<StoredObsidian>("obsidian", accountId, this.#scope, this.#key);
    // A disconnect can clear the sealed row before durable cleanup runs. Such a copy has no provable owner URL.
    if (value ? !this.store.protectedRepository(repositoryKey(value.remoteUrl)) : !this.store.hasProtectedRepositories()) return false;
    const paths = await vaultStorage(this.config.dataDir, accountId, false);
    if (!value && !paths) return false;
    // Move the entire container, including any interrupted stage or backup, without running recovery.
    if (paths) await rename(paths.container, `${paths.container}-quarantine-${revision}`);
    this.#lastSync.delete(accountId);
    this.skills.syncObsidianSkills(accountId, [], this.maxPrivateSkills);
    if (value) {
      const { token: _token, ...metadata } = value;
      this.store.archiveObsidian(accountId, this.#scope, this.#key, revision, metadata);
    }
    return true;
  }

  private serialized<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
    const after = this.#queues.get(accountId);
    const next = (after ?? Promise.resolve()).catch(() => {}).then(fn);
    this.#queues.set(accountId, next);
    return next.finally(() => {
      if (this.#queues.get(accountId) === next) this.#queues.delete(accountId);
    });
  }

  private async gitRemote(actor: AppConnectorAccess, entry: StoredObsidian, signal: AbortSignal) {
    const route = await resolveConnectorDestination(entry.remoteUrl, "obsidian", this.check(actor, "obsidian", this.isIntranet("obsidian", entry)).intranetAllowed,
      this.#network, AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
    this.check(actor, "obsidian", route.intranet);
    if (this.store.protectedRepository(repositoryKey(entry.remoteUrl))) throw disconnected();
    signal.throwIfAborted();
    return { url: entry.remoteUrl, pinnedIp: route.pinnedIp, branch: entry.branch,
      authorization: `Basic ${Buffer.from(`oauth2:${entry.token}`, "utf8").toString("base64")}` };
  }

  private async syncSkills(actor: AppConnectorAccess, entry: StoredObsidian, signal: AbortSignal) {
    const incoming: Omit<AccountSkillUpsertRecord, "source">[] = [];
    const seen = new Set<string>();
    if (entry.skillsSubdir) {
      const paths = await this.#vault!.listSkillFiles(actor.accountId, entry.skillsSubdir, signal);
      for (const item of paths) {
        signal.throwIfAborted();
        if (item.kind !== "file" || !/\.md$/iu.test(item.path) || item.sizeBytes > BOT_SKILL_MAX_CONTENT_BYTES) continue;
        let parsed;
        try { parsed = parseSkillMarkdown(connectorRedactor(entry.token)((await this.#vault!.read(actor.accountId, item.path, signal)).content)); }
        catch (error) {
          if ((error instanceof BotError && error.code === "skill/invalid") ||
              (error instanceof ObsidianVaultError && error.code === "invalid-note")) continue;
          throw error;
        }
        if (seen.has(parsed.slug)) continue;
        seen.add(parsed.slug);
        incoming.push({ slug: parsed.slug, name: parsed.name, description: parsed.description,
          tags: parsed.tags, requiredConnectors: parsed.requiredConnectors, version: parsed.version, content: parsed.rawContent });
      }
    }
    this.check(actor, "obsidian", this.isIntranet("obsidian", entry));
    signal.throwIfAborted();
    this.skills.syncObsidianSkills(actor.accountId, incoming, this.maxPrivateSkills);
  }

  private async refreshVault(actor: AppConnectorAccess, entry: StoredObsidian, signal: AbortSignal, force = false) {
    const interval = (this.config.obsidian!.syncIntervalSec ?? DEFAULT_OBSIDIAN_SYNC_INTERVAL_SEC) * 1_000;
    const syncedAt = this.#lastSync.get(actor.accountId);
    if (!force && syncedAt !== undefined && Date.now() - syncedAt < interval) return { status: "unchanged" as const };
    const remote = await this.gitRemote(actor, entry, signal);
    const receipt = await this.#vault!.sync(actor.accountId, remote, signal);
    if (receipt.status === "synced" || receipt.status === "unchanged") {
      await this.syncSkills(actor, entry, signal);
      this.#lastSync.set(actor.accountId, Date.now());
    }
    return receipt;
  }

  async obsidian(actor: AppConnectorAccess, args: BotObsidianConnectionRequest, outer?: AbortSignal): Promise<BotObsidianConnectionResponse> {
    this.check(actor, "obsidian");
    rejectBotToggle(args.action);
    const { revision, value } = this.load<StoredObsidian>("obsidian", actor);
    const protectedVault = value && this.store.protectedRepository(repositoryKey(value.remoteUrl));
    if (args.action === "view") {
      const visible = value && !protectedVault && (!this.isIntranet("obsidian", value) || this.check(actor, "obsidian").intranetAllowed);
      return { action: "view", connection: visible ? obsidianView(value, actor, revision) : null };
    }
    if (protectedVault) throw disconnected();
    const remoteUrl = args.action === "connect" ? canonicalBase(args.remoteUrl, "obsidian") : value?.remoteUrl;
    if (args.action === "connect" && this.#knowledgeGitGuard?.({
      platformId: this.config.platformId, nodeId: this.config.nodeId, accountId: actor.accountId,
    }, remoteUrl!)) throw conflict();
    const intranet = remoteUrl ? usesIntranetConnectorRoute(remoteUrl, "obsidian", this.#network) || value?.intranet === true : false;
    if (args.action === "disconnect") {
      return this.serialized(actor.accountId, async () => {
        outer?.throwIfAborted();
        this.check(actor, "obsidian", intranet);
        if (!value) throw disconnected();
        if (revision !== args.revision) throw conflict();
        if (this.store.protectedRepository(repositoryKey(value.remoteUrl))) throw disconnected();
        this.store.disconnectObsidian(actor.accountId, revision);
        try { await this.eraseVault(actor.accountId); } catch { throw new BotError("obsidian/sync-failed"); }
        this.store.finishCleanup(actor.accountId, "vault");
        return { action: "disconnect", connection: null };
      });
    }
    return this.run(actor, "obsidian", intranet, outer, signal => this.serialized(actor.accountId, async () => {
      signal.throwIfAborted();
      this.check(actor, "obsidian", intranet);
      this.requireRevision("obsidian", actor, revision);
      if (args.action === "connect") {
        if (value && (value.remoteUrl !== remoteUrl || value.branch !== args.branch)) {
          throw new BotError("connector/conflict", "disconnect the existing vault before changing its repository or branch");
        }
        const entry: StoredObsidian = {
          ...this.stamp(actor, args.accessToken, intranet), remoteUrl: remoteUrl!, branch: args.branch,
          notesSubdir: args.notesSubdir ?? null, skillsSubdir: args.skillsSubdir ?? null,
          writePolicy: args.writePolicy ?? value?.writePolicy ?? "always_ask",
        };
        if (entry.skillsSubdir && entry.notesSubdir && (entry.notesSubdir === entry.skillsSubdir || entry.notesSubdir.startsWith(`${entry.skillsSubdir}/`))) {
          throw new BotError("obsidian/unsafe-path");
        }
        if (!value) await this.quarantineVault(actor.accountId);
        try {
          const remote = await this.gitRemote(actor, entry, signal);
          await this.#vault!.test(actor.accountId, remote, signal);
          const receipt = await this.#vault!.clone(actor.accountId, remote, signal);
          if (receipt.status === "conflict" && !value) throw new BotError("obsidian/sync-failed");
          this.check(actor, "obsidian", intranet);
          signal.throwIfAborted();
          if (receipt.status === "synced") {
            await this.syncSkills(actor, entry, signal);
            this.#lastSync.set(actor.accountId, Date.now());
          } else if (receipt.status === "unchanged") {
            await this.refreshVault(actor, entry, signal, true);
          }
          this.check(actor, "obsidian", intranet);
          signal.throwIfAborted();
          const next = this.save("obsidian", actor, revision, entry);
          return { action: "connect", connection: obsidianView(entry, actor, next) };
        } catch (error) {
          if (!value && !this.store.protectedRepository(repositoryKey(entry.remoteUrl)) && this.load("obsidian", actor).revision === revision) {
            this.store.queueCleanup(actor.accountId, "vault");
            try {
              await this.eraseVault(actor.accountId);
              this.store.finishCleanup(actor.accountId, "vault");
            } catch { /* Durable cleanup remains queued. */ }
          }
          throw error;
        }
      }
      if (!value) throw disconnected();
      if (args.action === "test" || args.action === "sync") {
        if (viewFlags(value, actor, revision).state !== "connected") throw disconnected();
        if (args.action === "test") {
          await this.#vault!.test(actor.accountId, await this.gitRemote(actor, value, signal), signal);
          return { action: "test", connection: obsidianView(value, actor, revision) };
        }
        let receipt = await this.refreshVault(actor, value, signal, true);
        if (receipt.status === "conflict" && receipt.reason === "pending-local") {
          const pushed = await this.#vault!.push(actor.accountId, await this.gitRemote(actor, value, signal), signal);
          receipt = pushed.status === "pushed" ? await this.refreshVault(actor, value, signal, true) : pushed;
        }
        const status = receipt.status === "conflict" || receipt.status === "pending" ? "conflict"
          : receipt.status === "unchanged" ? "unchanged" : "synced";
        return { action: "sync", connection: obsidianView(value, actor, revision), status };
      }
      if (args.action !== "update_policy" || revision !== args.revision) throw conflict();
      const next = { ...value, generation: randomBytes(16).toString("hex"), writePolicy: args.writePolicy };
      const nextRevision = this.save("obsidian", actor, revision, next);
      return { action: args.action, connection: obsidianView(next, actor, nextRevision) };
    }), remoteUrl);
  }

  obsidianForTools(actor: AppConnectorAccess) {
    const { intranetAllowed } = this.check(actor, "obsidian");
    const { revision, value } = this.load<StoredObsidian>("obsidian", actor);
    return value && !this.store.protectedRepository(repositoryKey(value.remoteUrl)) && this.available("obsidian", value, actor, revision, intranetAllowed) ? { revision, value } : null;
  }

  async readVault(actor: AppConnectorAccess, args: ObsidianRead, signal: AbortSignal, expectedRevision: number) {
    const current = this.obsidianForTools(actor);
    if (!current || current.revision !== expectedRevision) throw disconnected();
    const { value, revision } = current;
    return this.run(actor, "obsidian", this.isIntranet("obsidian", value), signal, operationSignal => this.serialized(actor.accountId, async () => {
      operationSignal.throwIfAborted();
      this.requireRevision("obsidian", actor, revision);
      const sync = await this.refreshVault(actor, value, operationSignal);
      const vault = this.#vault!;
      const account = actor.accountId;
      const redact = connectorRedactor(value.token);
      switch (args.action) {
        case "list_tree": return { entries: await vault.list(account, { prefix: args.prefix, limit: args.limit ?? 40 }, operationSignal), sync: sync.status };
        case "recent": return { entries: await vault.recent(account, { prefix: args.prefix, limit: args.limit ?? 20 }, operationSignal), sync: sync.status };
        case "search": {
          const entries = await vault.search(account, args.query, { prefix: args.prefix, limit: args.limit ?? 20 }, operationSignal);
          return { entries: entries.map(entry => ({ ...entry, snippet: redact(entry.snippet) })), sync: sync.status };
        }
        case "read": {
          const notes = [];
          let remaining = 24 * 1024;
          for (const path of args.paths) {
            const note = await vault.read(account, path, operationSignal);
            const bytes = Buffer.from(redact(note.content), "utf8");
            const content = new TextDecoder().decode(bytes.subarray(0, remaining), { stream: bytes.length > remaining });
            notes.push({ ...note, content, truncated: bytes.length > remaining });
            remaining = Math.max(0, remaining - bytes.length);
          }
          return { notes, sync: sync.status };
        }
      }
    }), value.remoteUrl);
  }

  async writeVault(actor: AppConnectorAccess, args: ObsidianWrite, revision: number, approvalRequired: boolean, signal: AbortSignal) {
    const current = this.obsidianForTools(actor);
    if (!current) throw disconnected();
    const { value } = current;
    if (revision !== current.revision || (value.writePolicy === "always_ask") !== approvalRequired) throw conflict();
    return this.run(actor, "obsidian", this.isIntranet("obsidian", value), signal, operationSignal => this.serialized(actor.accountId, async () => {
      operationSignal.throwIfAborted();
      this.requireRevision("obsidian", actor, revision);
      const sync = await this.refreshVault(actor, value, operationSignal, true);
      if (sync.status === "conflict" || sync.status === "pending") return sync;
      const remote = await this.gitRemote(actor, value, operationSignal);
      this.requireRevision("obsidian", actor, revision);
      return this.#vault!.writeNote(actor.accountId, remote, {
        action: obsidianWriteActions[args.action], path: args.path, content: args.content,
        notesSubdir: value.notesSubdir ?? undefined, skillsSubdir: value.skillsSubdir ?? undefined,
      }, operationSignal);
    }), value.remoteUrl);
  }

  turnVersion(actor: AppConnectorAccess, kinds: readonly BotAppConnector[] = ["gitlab", "cteam", "obsidian"]): string {
    return JSON.stringify([actor.nodeId, actor.accountId, actor.botId, actor.authEpoch, kinds.map(kind => {
      const entries = this.connectionState(actor, kind);
      return entries?.length ? [kind, entries.map(entry => ["instanceId" in entry ? entry.instanceId : kind,
        entry.generation])] : null;
    })]);
  }

  private connectionState(actor: AppConnectorAccess, kind: BotAppConnector) {
    try {
      const { intranetAllowed } = this.check(actor, kind);
      const data = this.load<readonly StoredGitLab[] | StoredCTeam | StoredObsidian>(kind, actor);
      const entries = Array.isArray(data.value) ? data.value as readonly StoredGitLab[] : data.value ? [data.value as StoredCTeam | StoredObsidian] : [];
      if (kind === "cteam" && data.value && (data.value as StoredCTeam).baseUrl !== canonicalBase(this.config.cteam!.baseUrl, "cteam")) {
        return [];
      }
      return entries.filter(entry => (!("remoteUrl" in entry) || !this.store.protectedRepository(repositoryKey(entry.remoteUrl))) &&
        this.available(kind, entry, actor, data.revision, intranetAllowed));
    } catch {
      return undefined;
    }
  }

  status(actor: AppConnectorAccess, kind: BotAppConnector): BotConnectorStatusItem | undefined {
    const state = this.connectionState(actor, kind);
    if (!state) return undefined;
    return { id: kind, label: labels[kind], status: state.length ? "connected" : "available_unconnected" };
  }

  private async eraseVault(accountId: string) {
    this.#lastSync.delete(accountId);
    this.skills.syncObsidianSkills(accountId, [], this.maxPrivateSkills);
    await (this.#vault ?? new ObsidianVault({ dataDir: this.config.dataDir })).remove(accountId);
  }

  async drainCleanups() {
    await Promise.all(this.store.pendingCleanups().map(async ({ account_id, target }) => {
      await this.revoke(account_id, target);
      this.store.finishCleanup(account_id, target);
    }));
  }

  async revoke(accountId: string, target: ConnectorCleanupTarget) {
    if (!isPlatformAccountId(accountId)) return;
    for (const item of this.#running) {
      if (item.actor.accountId !== accountId) continue;
      if (target === "all" || (target === "enterprise" && item.kind === "cteam") || (target === "intranet" && item.intranet) ||
          (target === "vault" && item.kind === "obsidian")) {
        item.controller.abort(new BotError("permission/denied"));
      }
    }
    if (target === "all" || target === "enterprise") this.store.clear("cteam", accountId);
    if (target === "enterprise") return;
    if (target === "all") this.store.clear("gitlab", accountId);
    if (target === "intranet") {
      const vault = this.store.read<StoredObsidian>("obsidian", accountId, this.#scope, this.#key).value;
      if (!vault || !this.isIntranet("obsidian", vault)) return;
    }
    await this.serialized(accountId, async () => {
      if (this.store.isArchivedObsidian(accountId) || await this.quarantineVault(accountId)) return;
      await this.eraseVault(accountId);
      this.store.clear("obsidian", accountId);
    });
  }

  get hasActiveWork() { return this.#running.size > 0 || this.#queues.size > 0; }

  async close() {
    this.#closed = true;
    for (const item of this.#running) item.controller.abort(new BotError("turn/cancelled"));
    await Promise.allSettled(this.#queues.values());
  }
}
