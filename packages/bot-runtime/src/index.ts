import { hkdfSync } from "node:crypto";
import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import {
  BOT_CAP_CTEAM_CONNECTION, BOT_CAP_DISPATCH_CONFIG, BOT_CAP_DSH_DISPATCH, BOT_CAP_GITLAB_CONNECTION, BOT_CAP_OBSIDIAN_CONNECTION,
  BOT_PUSH_EVENT_LIFETIME_MS,
  BotError,
  makeBotPushEventId,
  type BotNodeCapabilitiesReport,
  type BotSigned,
  type PlatformTime,
  type TrustKeyset,
} from "@dsh-mobile/protocol";
import {
  BotAdmissionController,
  nodeSha256Hex,
  type Ed25519KeyPair,
} from "./admission.ts";
import {
  BotBrowserManager,
  type BotBrowserManagerOptions,
} from "./capabilities/browser.ts";
import { BotSandboxFs, type BotSandboxLimits } from "./capabilities/sandbox-fs.ts";
import type { BotBrowserToolsProvider, BotToolMap } from "./capabilities/registry.ts";
import { resolveBotSearchOptions, type BotSearchCapabilityOptions } from "./capabilities/search.ts";
import {
  projectUserBotDescriptor,
  resolveBotBrowserConfig,
  resolveBotComputerConfig,
  resolveBotMemoryConfig,
  resolveBotSkillsConfig,
  dshTaskActions,
  dshTaskQueueEnabled,
  dshTaskWritesEnabled,
  dshTaskFilesEnabled,
  dshTaskFileLimits,
  resolveDshRelayConfig,
  spacesEnabled,
  validateBotRuntimeConfig,
  type BotBrowserConfig,
  type BotRuntimeConfig,
} from "./config.ts";
import { ComputerBridgeServer } from "./computer-bridge.ts";
import { BotDshDispatch, type DshTimelineReadRequest } from "./dsh-dispatch.ts";
import { DispatchConfigService } from "./dispatch-config-service.ts";
import { dispatchNotificationKind } from "./work-follow.ts";
import { createDshTaskCall, createDshTaskExportReader, createDshTaskLookup, createDshTaskPendingReader } from "./dsh-task-call.ts";
import { createTaskFileAuthorityCheck } from "./task-files.ts";
import { DshTailnetRelayServer, openDirectDshSocket, type DshDialer } from "./dsh-transport.ts";
import {
  BotConnectorStatusRegistry,
  type BotConnectorStatusProvider,
} from "./connector-status.ts";
import { ConnectorAccessService } from "./connector-access.ts";
import { MastraEngine, type BotModelResolver, type BotTurnDiagnostics } from "./engine/mastra-engine.ts";
import { BotGoogleConnections, type BotGoogleOptions } from "./google-connections.ts";
import { BotCliConnections, type BotCliOptions } from "./cli-connections.ts";
import { BotMailConnections, type BotMailOptions } from "./mail-connections.ts";
import { BotMcpConnections, type BotMcpOptions } from "./mcp-connections.ts";
import { BotLedger, type SchedulePrepareDecisionEvent } from "./ledger.ts";
import { assertManagedDataDir, openManagedLedger } from "./personal-node.ts";
import { BotModelCatalogManager } from "./model-catalog.ts";
import { BotNotificationPublisher } from "./notifications.ts";
import { BotManagedSkills } from "./managed-skills.ts";
import { BotPlatformSync } from "./platform-sync.ts";
import { LocalReviewClient } from "./local-review/index.ts";
import { LocalReviewAccess } from "./review-access.ts";
import { createUpgradeObserver } from "./upgrade-observation.ts";
import { UpgradeControl } from "./upgrade-control.ts";
import { BOT_RUNTIME_VERSION } from "./types.ts";
import {
  BotSkillManager,
  type BotSkillPlaceholderResolver,
} from "./skills.ts";
import { BotWssServer } from "./transport.ts";
import { BotSpaceRuntime, type SpaceKnowledgePort } from "./space-runtime.ts";
import { BotKnowledgeService, validateKnowledgeConfig, type BotKnowledgeServiceOptions } from "./knowledge-service.ts";
import { BotAppConnections } from "./app-connections.ts";
import { PrivateGitlab } from "./private-gitlab.ts";
import { appConnectorAccessForSession } from "./app-connector-access.ts";
import type { BotAppConnector } from "./app-connection-store.ts";
import type { ConnectorNetworkOptions } from "./connector-http.ts";
import type { BotActorScope, BotCapabilityPack } from "./types.ts";

export * from "./types.ts";
export * from "./ee-guard.ts";
export * from "./egress-proxy.ts";
export * from "./ledger.ts";
export * from "./task-files.ts";
export * from "./config.ts";
export * from "./model-catalog.ts";
export * from "./admission.ts";
export * from "./platform-sync.ts";
export * from "./notifications.ts";
export * from "./timeline-observer.ts";
export * from "./cli-connections.ts";
export * from "./cli-process.ts";
export * from "./cli-store.ts";
export * from "./google-connections.ts";
export * from "./google-api.ts";
export * from "./google-store.ts";
export * from "./mcp-connections.ts";
export * from "./mcp-store.ts";
export * from "./mail-client.ts";
export * from "./mail-connections.ts";
export * from "./mail-store.ts";
export * from "./memory-guard.ts";
export * from "./memory-store.ts";
export * from "./thread-store.ts";
export * from "./space-scope.ts";
export * from "./space-memory.ts";
export * from "./space-migration.ts";
export * from "./space-transfer.ts";
export * from "./space-service.ts";
export * from "./space-runtime.ts";
export * from "./thread-titles.ts";
export * from "./skill-store.ts";
export * from "./skills.ts";
export * from "./managed-skills.ts";
export * from "./connector-status.ts";
export * from "./computer-bridge.ts";
export * from "./capabilities/sandbox-fs.ts";
export * from "./capabilities/search.ts";
export * from "./capabilities/cli.ts";
export * from "./capabilities/mail.ts";
export * from "./capabilities/memory.ts";
export * from "./capabilities/thread-suggest.ts";
export * from "./capabilities/computer.ts";
export { createDeepSeekSearchBackend } from "./capabilities/deepseek-search.ts";
export { createPublicUrlReader, type PublicUrlReader, type PublicUrlResult } from "./capabilities/public-url.ts";
export * from "./capabilities/browser.ts";
export * from "./capabilities/registry.ts";
export * from "./engine/types.ts";
export * from "./engine/prompt-builder.ts";
export * from "./engine/thread-compactor.ts";
export * from "./engine/group-orchestrator.ts";
export * from "./group-store.ts";
export * from "./engine/memory-extractor.ts";
export * from "./engine/mastra-engine.ts";
export * from "./transport.ts";

export interface BotRuntimePlatformSyncOptions {
  readonly enabled?: boolean;
  readonly autoStart?: boolean;
  readonly runtimeVersion?: string;
  readonly pollWaitMs?: number;
  readonly initialRetryMs?: number;
  readonly maxRetryMs?: number;
  readonly trustRefreshIntervalMs?: number;
  readonly gatewayLoopbackUrl?: string;
  readonly getWallClockMs?: () => number;
  readonly getMonotonicMs?: () => number;
  readonly onSyncError?: (error: unknown, phase: string) => void;
  readonly onNotificationError?: (error: unknown) => void;
  readonly notificationRetryDelayMs?: number;
}

export type BotRuntimeBrowserOptions = Omit<
  BotBrowserManagerOptions,
  "nodeId" | "ledger" | "sandbox" | "config"
> & {
  readonly config?: Partial<BotBrowserConfig>;
};

export interface BotRuntimeServerOptions {
  readonly reviewConfigPath?: string;
  readonly upgradeGateFile?: string;
  readonly onServing?: (catalog: BotModelCatalogManager) => () => void;
  readonly config: BotRuntimeConfig;
  readonly nodeKeyPair: Ed25519KeyPair;
  readonly getTime?: () => PlatformTime;
  readonly getKeyset?: () => TrustKeyset | null;
  readonly getSignedPolicy?: () => BotSigned<"bot-policy"> | null;
  readonly ledgerDbPath?: string;
  readonly mastraDbPath?: string;
  readonly sandboxLimits?: Partial<BotSandboxLimits>;
  readonly modelResolver?: BotModelResolver;
  readonly modelCatalog?: BotModelCatalogManager;
  readonly modelCatalogFetch?: typeof fetch;
  readonly searchByBot?: Readonly<Record<string, BotSearchCapabilityOptions>>;
  readonly defaultSearch?: BotSearchCapabilityOptions;
  readonly google?: BotGoogleOptions;
  readonly cli?: BotCliOptions;
  readonly mcp?: BotMcpOptions;
  readonly mail?: BotMailOptions;
  readonly connectorEncryptionKey?: Uint8Array;
  readonly connectorNetwork?: Pick<ConnectorNetworkOptions, "resolve" | "dial">;
  readonly browserManager?: BotBrowserManager;
  readonly browser?: BotRuntimeBrowserOptions;
  readonly browserToolsProvider?: BotBrowserToolsProvider;
  readonly computerBridge?: ComputerBridgeServer;
  readonly dshDialer?: DshDialer;
  /** Optional purely synchronous cached host reachability check passed through to BotWssServer (never dials Tailnet). */
  readonly isHostOnline?: (hostId: string) => boolean | undefined;
  /** Optional Phase 2 extension hook: additional live connector status providers for Prompt Layer 4. */
  readonly connectorStatusProviders?: readonly BotConnectorStatusProvider[];
  /** Optional Phase 2 extension hook: logical path placeholder resolver for read-only Skills (e.g. `{{VAULT_ROOT}}`). */
  readonly skillPlaceholderResolver?: BotSkillPlaceholderResolver;
  /** Optional Phase 2 extension hook: custom connector authorization filter for read-only Skills. */
  readonly isSkillConnectorAuthorized?: (connectorId: string, scope: { readonly accountId: string; readonly botId: string }) => boolean;
  readonly extraToolsProvider?: (scope: BotActorScope) => BotToolMap;
  readonly schedulerTickIntervalMs?: number;
  readonly confirmationTtlMs?: number;
  readonly handshakeTimeoutMs?: number;
  readonly idleTimeoutMs?: number;
  readonly accessCheckIntervalMs?: number;
  readonly platformSync?: BotRuntimePlatformSyncOptions;
  readonly onTurnDiagnostics?: (event: BotTurnDiagnostics) => void;
  readonly onSchedulePrepareDecision?: (event: SchedulePrepareDecisionEvent) => void;
  readonly onScheduleFinish?: (event: {
    scheduleId: string;
    outcome: string;
    runId?: string;
    botId?: string;
    accountId?: string;
    threadId?: string;
    at?: number;
  }) => void;
  readonly onScheduleError?: (event: { scheduleId: string; phase: string; message: string }) => void;
  /**
   * P6 knowledge service override (a structural test double). By default the node builds
   * `BotKnowledgeService` from `config.spaces.knowledge` when that section is enabled.
   */
  readonly spaceKnowledge?: SpaceKnowledgePort;
  /** Trusted fixture injection for the built-in knowledge service (dedicated Notion upstream, Git runner, DNS). */
  readonly knowledgeService?: Pick<BotKnowledgeServiceOptions, "notionUpstream" | "gitRunner" | "network" | "env" | "log">;
  /** Authoritative Runtime projection check. Defaults to BotLedger's durable Timeline projection registry. */
  readonly timelineProjection?: (session: import("./admission.ts").BotSessionActor, request: DshTimelineReadRequest) => boolean;
}

export interface RunningBotRuntime {
  readonly config: BotRuntimeConfig;
  readonly ledger: BotLedger;
  readonly sandbox: BotSandboxFs;
  readonly modelCatalog: BotModelCatalogManager;
  readonly browser: BotBrowserManager | null;
  readonly computerBridge: ComputerBridgeServer | null;
  readonly dshRelay: DshTailnetRelayServer | null;
  readonly skills: BotSkillManager;
  readonly connectorStatusRegistry: BotConnectorStatusRegistry;
  readonly admission: BotAdmissionController;
  readonly engine: MastraEngine;
  readonly server: BotWssServer;
  readonly platformSync: BotPlatformSync | null;
  readonly notifications: BotNotificationPublisher | null;
  /** P6/P7 space runtime; `null` unless `config.spaces.enabled`. */
  readonly spaces: BotSpaceRuntime | null;
  start(): Promise<{ host: string; port: number; url: string }>;
  stop(): Promise<void>;
}

/**
 * Reusable assembly entry wiring `BotLedger` (`ledger.sqlite`), `BotSandboxFs`,
 * `BotModelCatalogManager`, `BotBrowserManager` (when enabled), `BotAdmissionController`,
 * `MastraEngine` (`mastra.sqlite`), `BotWssServer` (`/bot/v1`), optional `BotPlatformSync`, and
 * `BotNotificationPublisher` with coordinated startup and graceful shutdown.
 */
export function createBotRuntimeServer(options: BotRuntimeServerOptions): RunningBotRuntime {
  const control = options.upgradeGateFile === undefined ? undefined : new UpgradeControl(options.upgradeGateFile);
  const canStartWork = () => control?.serving ?? true;
  const config = validateBotRuntimeConfig(options.config);
  assertManagedDataDir(config.dataDir);
  if (options.ledgerDbPath && options.ledgerDbPath !== ":memory:") assertManagedDataDir(dirname(options.ledgerDbPath));
  const dshEnabled = config.dshDispatch?.enabled === true && options.platformSync?.enabled === true;
  // P7 spaces and P6 knowledge: off unless the node config opts in.
  const spacesOn = spacesEnabled(config);
  const knowledgeConfig = spacesOn ? validateKnowledgeConfig(config.spaces?.knowledge) : undefined;
  let knowledgeDb: DatabaseSync | null = null;
  const relayConfig = dshEnabled ? resolveDshRelayConfig(config) : null;
  const dshRelay = relayConfig ? new DshTailnetRelayServer(relayConfig) : null;
  mkdirSync(config.dataDir, { recursive: true });

  let getTimeRef: (() => PlatformTime) | null = null;
  const ledger = openManagedLedger(config.dataDir, () => new BotLedger(options.ledgerDbPath ?? join(config.dataDir, "ledger.sqlite"), {
    now: () => (getTimeRef ? getTimeRef().now : Date.now()),
  }), options.ledgerDbPath);
  const sandbox = new BotSandboxFs(config.dataDir, options.sandboxLimits);

  let platformSyncRef: BotPlatformSync | null = null;
  const syncEnabled = options.platformSync?.enabled === true;
  const getTime =
    options.getTime ??
    (syncEnabled
      ? () =>
          platformSyncRef
            ? platformSyncRef.getTrustedTime()
            : { now: Date.now(), lastTrustedNow: ledger.getTrustedClockHighWater(), trusted: false }
      : () => {
          const now = Date.now();
          return { now, lastTrustedNow: ledger.getTrustedClockHighWater(), trusted: true };
        });
  getTimeRef = getTime;

  const resolvedBrowserConfig = resolveBotBrowserConfig(config);
  const effectiveBrowserConfig: BotBrowserConfig = options.browser?.config
    ? { ...resolvedBrowserConfig, ...options.browser.config }
    : resolvedBrowserConfig;
  const browser =
    options.browserManager ??
    (effectiveBrowserConfig.enabled
      ? new BotBrowserManager({
          nodeId: config.nodeId,
          config: effectiveBrowserConfig,
          ledger,
          sandbox,
          resolve: options.browser?.resolve,
          connect: options.browser?.connect,
          now: options.browser?.now ?? (() => getTime().now),
          turnBrowserBudgetMs: options.browser?.turnBrowserBudgetMs,
          rateLimitWindowMs: options.browser?.rateLimitWindowMs,
        })
      : null);

  const resolvedComputerConfig = resolveBotComputerConfig(config);
  const computerBridge =
    options.computerBridge ??
    (resolvedComputerConfig
      ? new ComputerBridgeServer({
          canStartWork,
          config: resolvedComputerConfig,
          ledger,
          nodeId: config.nodeId,
          now: () => getTime().now,
        })
      : null);

  const modelCatalog =
    options.modelCatalog ??
    new BotModelCatalogManager({
      config,
      fetch: options.modelCatalogFetch,
      onChanged: () => {
        platformSyncRef?.triggerCatalogReport();
      },
      onError: (providerId, error) => {
        options.platformSync?.onSyncError?.(error, `model-discovery:${providerId}`);
      },
    });

  const skillsConfig = resolveBotSkillsConfig(config);
  const needsConnectorKey = config.gitlab?.enabled || (config.cteam?.enabled && config.cteam.openApi) || config.obsidian?.enabled;
  if (needsConnectorKey && !options.connectorEncryptionKey) {
    throw new Error("Configured app connectors require the node connector encryption key");
  }
  const appConnections = options.connectorEncryptionKey
    ? new BotAppConnections(config, ledger.appConnections, ledger.skills, skillsConfig.maxPrivatePerAccount,
      options.connectorEncryptionKey, options.connectorNetwork)
    : undefined;
  const privateGitlab = config.privateChat?.detachedGitlab && appConnections?.configured("gitlab") && options.connectorEncryptionKey
    ? new PrivateGitlab(appConnections, new Uint8Array(hkdfSync("sha256", options.connectorEncryptionKey,
      "cetus-private-approval", "gitlab-comment/v1", 32))) : undefined;
  const appKinds = ["gitlab", "cteam", "obsidian"] as const;
  const configuredAppConnectors = new Set<string>(appKinds.filter(kind => appConnections?.configured(kind)));
  const isAppConnector = (id: string): id is BotAppConnector => appKinds.some(kind => kind === id);

  const getNodeCapabilities = (): BotNodeCapabilitiesReport => {
    const web = resolveBotSearchOptions(undefined, options.searchByBot, options.defaultSearch);
    return {
      webSearch: Boolean(web?.backend),
      webRead: Boolean(web?.fetchReader),
      browser: Boolean(browser && browser.config.enabled),
      schedules: true,
      googleConnector: Boolean(options.google),
      ...(configuredAppConnectors.has("gitlab") ? { gitlabConnector: true } : {}),
      ...(configuredAppConnectors.has("cteam") ? { cteamConnector: true } : {}),
      ...(configuredAppConnectors.has("obsidian") ? { obsidianConnector: true } : {}),
      ...(computerBridge ? { computer: true } : {}),
      ...(dshEnabled ? { dshDispatch: true } : {}),
      ...(spacesOn ? { spaces: true } : {}),
      ...(builtKnowledge?.enabled ? { knowledgeHub: true } : {}),
      multiUserGroups: true,
      ...(options.reviewConfigPath ? { localReview: true } : {}),
    };
  };

  let serverRef: BotWssServer | null = null;
  let notificationsRef: BotNotificationPublisher | null = null;

  const managedSkillsEnabled = syncEnabled && !!skillsConfig.managedSpaces?.length;
  // P4-D: node-held task deliverable snapshots. Off unless `dshDispatch.taskFiles === true` (independent of taskWrites).
  const dshTaskFiles = dshEnabled && dshTaskFilesEnabled(config);
  const configuredSkillConnectors = new Set<string>(configuredAppConnectors);
  if (options.google) configuredSkillConnectors.add("google");
  if (options.cli?.github) configuredSkillConnectors.add("github");
  if (options.cli?.feishu) configuredSkillConnectors.add("feishu");
  if (options.cli?.wecom) configuredSkillConnectors.add("wecom");
  if (options.mail) {
    const mailProviders = options.mail.providers ?? ["qq"];
    if (mailProviders.length > 0) {
      configuredSkillConnectors.add("mail");
      for (const provider of mailProviders) configuredSkillConnectors.add(provider);
    }
  }
  if (options.mcp) configuredSkillConnectors.add("mcp");

  let builtKnowledge: BotKnowledgeService | undefined;
  if (spacesOn && !options.spaceKnowledge && knowledgeConfig?.enabled === true) {
    if (!options.connectorEncryptionKey) throw new Error("Node knowledge requires the node connector encryption key");
    // A dedicated sub-key and database file keep knowledge credentials apart from other connectors.
    const key = new Uint8Array(hkdfSync("sha256", options.connectorEncryptionKey, "cetus-node-knowledge", "notion-credentials/v1", 32));
    knowledgeDb = new DatabaseSync(join(config.dataDir, "knowledge.sqlite"));
    knowledgeDb.exec("PRAGMA journal_mode = WAL;");
    builtKnowledge = new BotKnowledgeService({
      db: knowledgeDb,
      key,
      dataDir: config.dataDir,
      config: knowledgeConfig,
      legacy: {
        protectKnowledgeGit: (url, accountId) => appConnections?.protectKnowledgeGit(url, accountId) ?? Promise.resolve(),
        assertKnowledgeGitAvailable: (url, accountId) => appConnections?.assertKnowledgeGitAvailable(url, accountId),
      },
      network: {
        ...(config.intranetHostAllowlist ? { allowlist: config.intranetHostAllowlist } : {}),
        excludedHosts: [config.platformOrigin, config.publicEndpoint].flatMap(url => url ? [new URL(url).hostname] : []),
        ...(options.connectorNetwork?.resolve ? { resolve: options.connectorNetwork.resolve } : {}),
      },
      now: () => getTime().now,
      transferRecords: ledger.spaceTransfers,
      ...options.knowledgeService,
    });
    appConnections?.setKnowledgeGitGuard((scope, url) => builtKnowledge!.hasGitTarget(scope, url));
  }
  const spaceKnowledge: SpaceKnowledgePort | undefined = spacesOn ? options.spaceKnowledge ?? builtKnowledge : undefined;
  const admission = new BotAdmissionController({
    config,
    nodeKeyPair: options.nodeKeyPair,
    ledger,
    modelCatalog,
    getNodeCapabilities,
    getTime,
    getKeyset: options.getKeyset,
    getSignedPolicy: options.getSignedPolicy,
    allowedAttachmentMimeTypes: options.sandboxLimits?.allowedMimeTypes,
    getPublicWebReadiness: bot => {
      const web = resolveBotSearchOptions(bot.botId, options.searchByBot, options.defaultSearch);
      return { search: Boolean(web?.backend), read: Boolean(web?.fetchReader) };
    },
    managedSkillsEnabled,
    taskFilesEnabled: dshTaskFiles,
    spacesEnabled: spacesOn,
    knowledgeEnabled: Boolean(spaceKnowledge),
    getSkillContext: (scope, authEpoch, caps) => {
      const negotiated = appKinds.filter(kind => caps.includes({
        gitlab: BOT_CAP_GITLAB_CONNECTION, cteam: BOT_CAP_CTEAM_CONNECTION, obsidian: BOT_CAP_OBSIDIAN_CONNECTION,
      }[kind]));
      const actor = { ...scope, authEpoch, negotiated, permissions: () => scope.permissions };
      const counts = skills.getContextCounts({
        accountId: scope.accountId,
        botId: scope.botId,
        permissions: scope.permissions,
        configuredConnectors: configuredSkillConnectors,
        isConnectorAuthorized: id => {
          if (id === "dsh") return caps.includes(BOT_CAP_DSH_DISPATCH) && ledger.getDshDispatchSettings(scope.botId, scope.accountId).enabled
            && (ledger.getSignedPolicy()?.payload.accountPolicies.find(policy => policy.accountId === scope.accountId)?.dshHosts?.length ?? 0) > 0;
          if (isAppConnector(id)) return appConnections?.status(actor, id)?.status === "connected";
          return options.isSkillConnectorAuthorized?.(id, scope) ?? configuredSkillConnectors.has(id);
        },
      });
      return {
        maxPrivateSkills: skills.maxPrivatePerAccount,
        publicCount: counts.publicCount,
        privateCount: counts.privateCount,
      };
    },
    getActiveTurnSnapshot: (botId, accountId) =>
      serverRef ? serverRef.getActiveTurnSnapshot(botId, accountId) : null,
  });

  const reviewClient = options.reviewConfigPath ? new LocalReviewClient({
    nodeId: config.nodeId, configPath: options.reviewConfigPath,
    chatModelIds: () => modelCatalog.chatModelIds(), onChange: () => platformSyncRef?.triggerReviewReport(),
  }) : undefined;
  const localReview = new LocalReviewAccess(admission, policy => platformSyncRef?.reviewControlCurrent(policy) === true, reviewClient);

  const skills: BotSkillManager = new BotSkillManager({
    store: ledger.skills,
    managed: managedSkillsEnabled ? new BotManagedSkills(admission, ledger.skills, () => platformSyncRef?.managedSkills() ?? [],
      () => platformSyncRef?.removedManagedSkills() ?? [], {
        inventory: () => platformSyncRef?.skillInventory() ?? { state: "unknown", items: [] },
        // Same assignment the DSH dispatch tools use: the account's DSH computers while this Bot's dispatch switch is on.
        hosts: (accountId, botId) => {
          const access = admission.checkAccountBotAccess(botId, accountId);
          if (!access.allowed || access.accountPolicy.permissions.dshDispatch !== true
              || !ledger.getDshDispatchSettings(botId, accountId).enabled) return [];
          return access.accountPolicy.dshHosts ?? [];
        },
      }) : undefined,
    publicDir: skillsConfig.publicDir,
    maxPrivatePerAccount: skillsConfig.maxPrivatePerAccount,
    placeholderResolver: scope => ({
      VAULT_ROOT: "vault:/",
      ...options.skillPlaceholderResolver?.(scope),
    }),
    now: () => getTime().now,
  });

  const assertConnectorsAccess = (session: import("./admission.ts").BotSessionActor) => {
    const access = admission.checkRuntimeAccess(session);
    if (!access.allowed) throw new BotError(access.code);
    const accountPolicy = admission.getAccountPolicy(access.policy, session.accountId);
    if (!session.scope.permissions.connectors || !accountPolicy?.permissions.connectors) {
      throw new BotError("capability/unavailable", "Connectors are unavailable for this account");
    }
    return accountPolicy.permissions;
  };

  const connectorPolicyKey = options.google?.encryptionKey
    ?? options.mail?.encryptionKey
    ?? options.mcp?.encryptionKey
    ?? new Uint8Array(hkdfSync(
      "sha256",
      options.nodeKeyPair.privateKey.export({ format: "der", type: "pkcs8" }),
      Buffer.from(config.nodeId, "utf8"),
      Buffer.from("cetus/connector-access-policy/v1", "utf8"),
      32,
    ));
  ledger.connectorAccess.setEncryptionKey(connectorPolicyKey);

  const connectorAccess = new ConnectorAccessService({
    store: ledger.connectorAccess,
    platformId: config.platformId,
    platformOrigin: config.platformOrigin,
    now: () => getTime().now,
    assertSessionAccess: assertConnectorsAccess,
    listEligibleBots: (accountId, _nodeId) => {
      const fresh = admission.loadFreshPolicy();
      if (!fresh.ok) return [];
      const personalById = new Map(ledger.listPersonalBotDefinitions().map(def => [def.botId, def]));
      const seen = new Set<string>();
      const out: { botId: string; displayName: string }[] = [];
      for (const grant of fresh.policy.grants) {
        if (grant.accountId !== accountId || grant.status !== "enabled" || seen.has(grant.botId)) continue;
        if (!admission.checkAccountBotAccess(grant.botId, accountId).allowed) continue;
        seen.add(grant.botId);
        const personal = personalById.get(grant.botId);
        const displayName = personal?.displayName?.trim()
          || admission.getBotConfig(grant.botId)?.displayName?.trim()
          || grant.botId;
        out.push({ botId: grant.botId, displayName });
      }
      return out;
    },
    isBotEligible: (accountId, botId) => admission.checkAccountBotAccess(botId, accountId).allowed,
    countPendingCards: ({ accountId, nodeId, target, service, botId }) =>
      ledger.privateRecords.countPendingConnectorCards({ accountId, nodeId, target, service, botId, now: getTime().now }),
    countKnownSchedules: ({ accountId, botId }) => {
      const fresh = admission.loadFreshPolicy();
      const botIds = botId
        ? [botId]
        : fresh.ok
          ? [...new Set(fresh.policy.grants.filter(g => g.accountId === accountId && g.status === "enabled").map(g => g.botId))]
          : [];
      let active = 0;
      for (const id of botIds) {
        active += ledger.listSchedulesForUser(id, accountId).filter(s => s.status === "active").length;
      }
      return { count: active, morePossible: active > 0 };
    },
    onRevoked: ({ accountId, target, service, botId }) => {
      ledger.privateRecords.revokePendingByConnector(accountId, target, { service, botId }, getTime().now);
      engineRef?.invalidateScheduledConnectorRuns(new Set([accountId]));
    },
    onChanged: (accountId, nodeId, frame) => {
      serverRef?.broadcastConnectorChanged(accountId, nodeId, frame);
    },
  });
  connectorAccess.expireInFlightOnStartup();

  const google = options.google && new BotGoogleConnections(
    options.google, ledger.google, config.platformId, config.platformOrigin, assertConnectorsAccess, () => getTime().now, connectorAccess,
  );

  const cli = options.cli && new BotCliConnections(
    options.cli, ledger.cli, sandbox, config.platformId, config.platformOrigin, assertConnectorsAccess, () => getTime().now, connectorAccess,
  );

  const mcp = options.mcp && new BotMcpConnections(
    { ...options.mcp, readOnlyTools: config.p2?.mcp?.readOnlyTools ?? options.mcp.readOnlyTools,
      writeTools: config.p2?.mcp?.writeTools ?? options.mcp.writeTools },
    ledger.mcp, config.platformId, config.platformOrigin, assertConnectorsAccess, () => getTime().now, connectorAccess,
  );

  const mail = options.mail && new BotMailConnections(
    options.mail, ledger.mail, config.platformId, config.platformOrigin, assertConnectorsAccess, () => getTime().now, connectorAccess,
  );

  const taskFiles = dshTaskFiles
    ? ledger.enableTaskFiles({
      dataDir: config.dataDir,
      ...dshTaskFileLimits(config),
      now: () => getTime().now,
      authority: createTaskFileAuthorityCheck({ admission, ledger }),
    })
    : undefined;

  const dshDialer: DshDialer = options.dshDialer ?? (dshRelay ? dshRelay.dial.bind(dshRelay) : openDirectDshSocket);
  const dshTaskWrites = dshEnabled && dshTaskWritesEnabled(config);
  const dshDispatch = dshEnabled ? new BotDshDispatch({ admission, ledger, nodeKeyPair: options.nodeKeyPair,
    canDispatch: canStartWork,
    dial: dshDialer,
    taskSync: () => platformSyncRef,
    taskWrites: dshTaskWrites,
    ...(dshTaskWrites ? { taskActions: dshTaskActions(config) } : {}),
     ...(taskFiles ? { onEnforcePolicy: () => { taskFiles.enforce(); } } : {}),
     timelineProjection: options.timelineProjection ?? ((_session, request) => ledger.isTimelineProjectionRegistered(request)),
     issueLease: (body, signal) => {
      if (!platformSyncRef) throw new BotError("dsh/unavailable");
      return platformSyncRef.issueDshLease(body, signal);
    },
     issueConfigLeasePair: (body, signal) => {
      if (!platformSyncRef) throw new BotError("dsh/unavailable");
      return platformSyncRef.issueDshConfigLeasePair(body, signal);
    },
  }) : undefined;

  if (dshDispatch) ledger.personal.attach(dshDispatch);
  let engineRef: MastraEngine | null = null;
  const accountDispatchConfigEnabled = (accountId: string) => admission.privateChatEnabled(accountId, BOT_CAP_DISPATCH_CONFIG);
  const dispatchConfig = dshDispatch && config.privateChat?.dispatchConfig === true
    ? new DispatchConfigService({
        ledger,
        dsh: dshDispatch,
        canStartWork,
        admission,
        now: () => getTime().now,
        accountDispatchConfigEnabled,
        readUserMessage: (scope, turnId, userMessageId) =>
          engineRef?.readDispatchOriginMessage(scope, turnId, userMessageId) ?? null,
        readPendingDispatch: (session, threadId, confirmId) =>
          ledger.coord.getPendingDispatchForConfig({
            nodeId: session.nodeId,
            botId: session.botId,
            accountId: session.accountId,
            threadId,
          }, confirmId, getTime().now),
        settlePendingDispatch: (confirmId, outcome, now) => {
          ledger.coord.settlePendingDispatchForConfig(confirmId, outcome, now);
        },
        onTaskChanged: intent => {
          serverRef?.broadcastDispatchTaskChanged(intent);
        },
        onDispatchPreview: notice => {
          serverRef?.broadcastDispatchPreview(notice);
        },
        onReceiptMilestone: async ({ session, intent, messageId, text, at }) => {
          if (!admission.checkAccountBotAccess(session.botId, session.accountId).allowed) return false;
          if (!engineRef) return false;
          return engineRef.appendDispatchReceiptMessage(
            { botId: session.botId, accountId: session.accountId, threadId: intent.topic.threadId },
            {
              messageId,
              text,
              createdAt: at,
              ...(intent.topic.spaceId ? { spaceId: intent.topic.spaceId } : {}),
              ...(intent.topic.contextId ? { contextId: intent.topic.contextId } : {}),
            },
          );
        },
        onDispatchNotification: async ({ session, intent, milestone, at }) => {
          if (!notificationsRef) return;
          const access = admission.checkAccountBotAccess(session.botId, session.accountId);
          if (!access.allowed) return;
          const kind = dispatchNotificationKind(milestone);
          const eventId = makeBotPushEventId(
            config.nodeId,
            session.botId,
            kind,
            intent.topic.threadId,
            `dispatch:${intent.attemptId}:${milestone}`,
            nodeSha256Hex,
          );
          await notificationsRef.publishTaskOnce({
            botId: session.botId,
            accountId: session.accountId,
            threadId: intent.topic.threadId,
            kind,
            eventId,
            occurredAt: at,
            expiresAt: at + BOT_PUSH_EVENT_LIFETIME_MS,
            policyRevision: access.policy.policyRevision,
            reauthorize: () => admission.checkAccountBotAccess(session.botId, session.accountId).allowed,
          });
        },
      })
    : undefined;
  const spaceRuntime = spacesOn ? new BotSpaceRuntime({
    admission,
    ledger,
    ...(spaceKnowledge ? { knowledge: spaceKnowledge } : {}),
    // Unknown storage state fails closed: a topic whose Mastra rows cannot be checked is not bindable.
    topicHasMessages: (botId, accountId, threadId) => engineRef?.hasThreadMessages(botId, accountId, threadId) ?? true,
    onPolicyChange: () => engineRef?.enforceSpaceGrants(),
    now: () => getTime().now,
  }) : null;

  const engine = new MastraEngine({
    localReview,
    canStartWork,
    config,
    ledger,
    ...(spaceRuntime ? {
      spaces: {
        router: spaceRuntime.router,
        // Only the transport's actor routes a turn; sessions without `bot/v1/spaces` stay unrouted.
        actor: (_scope, _threadId, input) => input?.spaceActor,
        scheduleActor: owner => spaceRuntime.scheduleActor(owner),
        knowledgeTools: (route, toolOptions) => spaceRuntime.knowledgeTools(route, toolOptions),
        purge: async (botId, accountId) => { await spaceKnowledge?.purge?.(botId, accountId); },
      },
    } : {}),
    sandbox,
    admission,
    modelCatalog,
    browserManager: browser ?? undefined,
    computerBridge: computerBridge ?? undefined,
    skillManager: skills,
    appConnections,
    connectorAccess,
    privateGitlab,
    dshDispatch,
    listEnvironments: (session, filter, signal) => {
      if (!platformSyncRef) throw new BotError("capability/unavailable");
      return platformSyncRef.listEnvironments(session, filter, signal);
    },
    scheduledGoogle: google,
    scheduledMail: mail,
    configuredSkillConnectors,
    mastraDbPath: options.mastraDbPath,
    modelResolver: options.modelResolver,
    searchByBot: options.searchByBot,
    defaultSearch: options.defaultSearch,
    browserToolsProvider: options.browserToolsProvider,
    extraToolsProvider: options.extraToolsProvider,
    schedulerTickIntervalMs: options.schedulerTickIntervalMs,
    confirmationTtlMs: options.confirmationTtlMs,
    now: () => getTime().now,
    onTurnDiagnostics: options.onTurnDiagnostics,
    onSchedulePrepareDecision: options.onSchedulePrepareDecision,
    onScheduleFinish: evt => {
      if (evt.botId && evt.accountId && evt.threadId && evt.outcome !== "skipped") {
        notificationsRef?.notifyScheduleFired({
          botId: evt.botId,
          accountId: evt.accountId,
          threadId: evt.threadId,
          scheduleId: evt.scheduleId,
          runId: evt.runId,
          at: evt.at,
        });
      }
      options.onScheduleFinish?.(evt);
    },
    onScheduleError: options.onScheduleError,
  });
  engineRef = engine;

  const connectorStatusRegistry = new BotConnectorStatusRegistry({
    google,
    cli,
    mail,
    mcp,
  });
  if (appConnections) connectorStatusRegistry.registerProvider(({ session }) => {
    const actor = appConnectorAccessForSession(admission, session);
    return appKinds.flatMap(kind => {
      const item = appConnections.status(actor, kind);
      return item ? [item] : [];
    });
  });
  if (dshDispatch) connectorStatusRegistry.registerDshProvider(({ session }) => {
    const { enabled, count } = dshDispatch.status(session);
    return [{ id: "dsh", label: "DSH development hosts", status: count === 0 ? "available_unconnected" : enabled ? "connected" : "disabled_for_bot",
      detail: `${count} explicitly granted. Check list_hosts for reachability.` }];
  });
  for (const provider of options.connectorStatusProviders ?? []) {
    connectorStatusRegistry.registerProvider(provider);
  }

  const server = new BotWssServer({
    localReview,
    canStartWork,
    privateGitlab,
    privateChat: config.privateChat,
    admission,
    connectorAccess,
    google,
    cli,
    mcp,
    mail,
    appConnections,
    dshDispatch,
    ...(dispatchConfig ? { dispatchConfig, accountDispatchConfigEnabled } : {}),
    dshTaskWrites: dshTaskWrites && Boolean(dshDispatch),
    dshTaskQueue: dshEnabled && dshTaskQueueEnabled(config) && Boolean(dshDispatch),
    // Default to the cached `list_hosts` probe (never dials; undefined while unknown).
    ...(dshDispatch ? {
      isHostOnline: options.isHostOnline
        ? (hostId: string) => options.isHostOnline!(hostId)
        : (hostId: string, session: import("./admission.ts").BotSessionActor) => dshDispatch.cachedHostOnline(session, hostId),
    } : {}),
    ...(dshDispatch && taskFiles ? {
      taskFiles,
      createTaskExportReader: ({ session, scope, authorize, signal }: Parameters<NonNullable<import("./transport.ts").BotWssServerOptions["createTaskExportReader"]>>[0]) => {
        if (!platformSyncRef) throw new BotError("dsh/unavailable");
        return createDshTaskExportReader({
          sync: platformSyncRef,
          nodeKeyPair: options.nodeKeyPair,
          dial: dshDialer,
          scope,
          authorize,
          signal,
          resolveGrantEpoch: hostId => dshDispatch.grantEpochForHost(session, hostId),
        });
      },
    } : {}),
    ...(dshDispatch ? {
      createTaskPendingReader: ({ session, scope, authorize, signal }: Parameters<NonNullable<import("./transport.ts").BotWssServerOptions["createTaskPendingReader"]>>[0]) => {
        if (!platformSyncRef) return async () => null;
        return createDshTaskPendingReader({
          sync: platformSyncRef,
          nodeKeyPair: options.nodeKeyPair,
          dial: dshDialer,
          scope,
          authorize,
          signal,
          resolveGrantEpoch: hostId => dshDispatch.grantEpochForHost(session, hostId),
          trackOperation: dshDispatch.trackTaskOperation.bind(dshDispatch),
        });
      },
    } : {}),
    ...(dshTaskWrites && dshDispatch ? {
      createTaskCall: ({ session, scope, authorize, signal }: Parameters<NonNullable<import("./transport.ts").BotWssServerOptions["createTaskCall"]>>[0]) => {
        if (!platformSyncRef) throw new BotError("dsh/unavailable");
        return createDshTaskCall({
          canDispatch: canStartWork,
          sync: platformSyncRef,
          nodeKeyPair: options.nodeKeyPair,
          dial: dshDialer,
          scope,
          authorize,
          signal,
          verifyHostGrant: (hostId, grantEpoch) => {
            const current = dshDispatch.grantEpochForHost(session, hostId);
            if (current === undefined) throw new BotError("permission/denied");
            if (current !== grantEpoch) throw new BotError("dsh/target-changed");
          },
          trackOperation: dshDispatch.trackTaskOperation.bind(dshDispatch),
        });
      },
      createTaskLookup: ({ session, scope, authorize, signal }: Parameters<NonNullable<import("./transport.ts").BotWssServerOptions["createTaskLookup"]>>[0]) => {
        if (!platformSyncRef) throw new BotError("dsh/unavailable");
        return createDshTaskLookup({
          sync: platformSyncRef,
          nodeKeyPair: options.nodeKeyPair,
          dial: dshDialer,
          scope,
          authorize,
          signal,
          resolveGrantEpoch: hostId => dshDispatch.grantEpochForHost(session, hostId),
          trackOperation: dshDispatch.trackTaskOperation.bind(dshDispatch),
        });
      },
    } : {}),
    computer: computerBridge ?? undefined,
    ...(spaceRuntime ? { spaces: spaceRuntime } : {}),
    skills,
    connectorStatusRegistry,
    groupMemoryConfig: resolveBotMemoryConfig(config),
    isSkillConnectorAuthorized: (id, session) => {
      if (id === "dsh") return dshDispatch?.usable(session) === true;
      if (isAppConnector(id)) return Boolean(appConnections?.status(appConnectorAccessForSession(admission, session), id)?.status === "connected");
      return options.isSkillConnectorAuthorized?.(id, session) ?? configuredSkillConnectors.has(id);
    },
    engine,
    ledger,
    sandbox,
    host: config.listenHost ?? "127.0.0.1",
    port: config.listenPort ?? 0,
    handshakeTimeoutMs: options.handshakeTimeoutMs,
    idleTimeoutMs: options.idleTimeoutMs,
    accessCheckIntervalMs: options.accessCheckIntervalMs,
    now: () => getTime().now,
    coordPublisher: () => notificationsRef ?? undefined,
    onTurnTerminal: evt => {
      if (evt.status === "completed" || evt.status === "failed" || evt.status === "incomplete") {
        notificationsRef?.notifyTurnEnded({
          botId: evt.botId,
          accountId: evt.accountId,
          threadId: evt.threadId,
          turnId: evt.turnId,
          at: evt.at,
          online: evt.hasActiveConnection,
        });
      }
    },
    onConfirmRequest: evt => {
      notificationsRef?.notifyConfirmRequest({
        botId: evt.botId,
        accountId: evt.accountId,
        threadId: evt.threadId,
        turnId: evt.turnId,
        confirmId: evt.confirmId,
        expiresAt: evt.expiresAt,
        at: evt.at,
        online: evt.hasActiveConnection,
      });
    },
    onConfirmClosed: evt => {
      notificationsRef?.revokeConfirmNotification({
        botId: evt.botId,
        accountId: evt.accountId,
        threadId: evt.threadId,
        confirmId: evt.confirmId,
        at: evt.at,
      });
    },
    onGroupMessageCreated: evt => {
      // D1: in shared collaboration groups, human messages notify members (mentions get bot/group-mention,
      // and bot/group-message carries mentionedAccountIds so Gateway avoids double-delivering).
      if (evt.groupKind !== "shared") return;
      if (evt.mentionedAccountIds.length > 0) {
        notificationsRef?.notifyGroupMention({
          groupId: evt.groupId,
          groupKind: "shared",
          stableKey: `msg:${evt.messageId}`,
          senderAccountId: evt.senderAccountId,
          mentionedAccountIds: evt.mentionedAccountIds,
          onlineAccountIds: evt.onlineAccountIds,
          at: evt.at,
        });
      }
      notificationsRef?.notifyGroupMessage({
        groupId: evt.groupId,
        groupKind: "shared",
        stableKey: `msg:${evt.messageId}`,
        senderAccountId: evt.senderAccountId,
        mentionedAccountIds: evt.mentionedAccountIds,
        onlineAccountIds: evt.onlineAccountIds,
        at: evt.at,
      });
    },
    onGroupChainTerminal: evt => {
      // D1: only personal groups notify on Bot chain terminal; shared group Bot replies stay quiet.
      if (evt.groupKind !== "personal") return;
      if (evt.status === "completed" || evt.status === "failed" || evt.status === "partial") {
        notificationsRef?.notifyGroupMessage({
          groupId: evt.groupId,
          groupKind: "personal",
          stableKey: `chain:${evt.chainId}`,
          ownerAccountId: evt.ownerAccountId,
          onlineAccountIds: evt.onlineAccountIds,
          at: evt.at,
        });
      }
    },
    onGroupConfirmRequest: evt => {
      notificationsRef?.notifyGroupConfirmRequest({
        groupId: evt.groupId,
        ownerAccountId: evt.ownerAccountId,
        confirmId: evt.confirmId,
        expiresAt: evt.expiresAt,
        onlineAccountIds: evt.onlineAccountIds,
        at: evt.at,
      });
    },
    onGroupConfirmClosed: evt => {
      notificationsRef?.revokeGroupConfirmNotification({
        groupId: evt.groupId,
        confirmId: evt.confirmId,
        at: evt.at,
      });
    },
  });
  serverRef = server;

  const unsubscribeComputerBridgeEngine = computerBridge
    ? computerBridge.onStateChange(frame => {
        const ownerId = computerBridge.ownerAccountId;
        if (!frame.daemonOnline || frame.controlMode === "estop") {
          engine.onComputerEstop(
            ownerId,
            frame.reason ?? (frame.daemonOnline ? "daemon emergency stop" : "daemon disconnected"),
          );
        } else if (frame.controlMode === "human_takeover") {
          engine.onComputerTakeover(ownerId);
        }
      })
    : null;

  const observe = createUpgradeObserver({ engine, server, ledger, browser, computerBridge }, getNodeCapabilities(), control && {
    backgroundBusy: () => !!(notificationsRef?.hasPending || platformSyncRef?.hasBackgroundWork || taskFiles?.hasActiveWork
      || builtKnowledge?.hasActiveWork || appConnections?.hasActiveWork || cli?.hasActiveWork || google?.hasActiveWork || mcp?.hasActiveWork),
    checkKnowledgeSchema() {
      knowledgeDb?.prepare("SELECT connection_id,revision,sealed FROM knowledge_connections LIMIT 0").get();
      knowledgeDb?.prepare("SELECT flow_id,session_hash,binding_revision FROM knowledge_oauth_flows LIMIT 0").get();
      knowledgeDb?.prepare("SELECT storage_key,binding_key,status FROM knowledge_replicas LIMIT 0").get();
      knowledgeDb?.prepare("SELECT library_id,revision,sealed FROM knowledge_catalog LIMIT 0").get();
      knowledgeDb?.prepare("SELECT preview_id,scope,state FROM knowledge_receipts LIMIT 0").get();
      knowledgeDb?.prepare("SELECT scope,at,state FROM knowledge_events LIMIT 0").get();
    },
  });
  if (syncEnabled) {
    const syncOpts = options.platformSync!;
    const platformSync = new BotPlatformSync({
      config,
      nodeKeyPair: options.nodeKeyPair,
      ledger,
      admission,
      modelCatalog,
      getNodeCapabilities,
      getUpgradeObservation: observe,
      getReviewStatus: reviewClient ? (nodeEpoch, sampledAt) => {
        const stage = config.privateChat?.approval ? config.privateChat.autoReview ?? "shadow" : false;
        return reviewClient.status(nodeEpoch, sampledAt, stage);
      } : undefined,
      runtimeVersion: control ? BOT_RUNTIME_VERSION : syncOpts.runtimeVersion,
      pollWaitMs: syncOpts.pollWaitMs,
      initialRetryMs: syncOpts.initialRetryMs,
      maxRetryMs: syncOpts.maxRetryMs,
      trustRefreshIntervalMs: syncOpts.trustRefreshIntervalMs,
      gatewayLoopbackUrl: syncOpts.gatewayLoopbackUrl,
      getWallClockMs: syncOpts.getWallClockMs,
      getMonotonicMs: syncOpts.getMonotonicMs,
      onSyncError: syncOpts.onSyncError,
      onPersonalDefinition: async definition => {
        if (definition.deleted) {
          await server.drainPersonalUser(definition.botId, definition.ownerAccountId);
          await engine.deletePersonalBot(definition);
          return null;
        }
        engine.loadPersonalBot(definition);
        const fresh = admission.loadFreshPolicy();
        const accountPolicy = fresh.ok ? admission.getAccountPolicy(fresh.policy, definition.ownerAccountId) : undefined;
        const nodeCaps = getNodeCapabilities();
        const caps: BotCapabilityPack[] = ["core"];
        if (accountPolicy?.permissions.search) caps.push("search");
        if (accountPolicy?.permissions.browser && nodeCaps.browser) caps.push("browser");
        const allowed = (accountPolicy?.allowedModels ?? []).filter(m => modelCatalog.hasModel(m));
        return projectUserBotDescriptor(definition, allowed, caps);
      },
      onPolicyApplied: async diff => {
        dshDispatch?.enforcePolicy();
        server.invalidateConnectorContexts(new Set(diff.dshDispatchDisabledAccounts));
        const connectorRevocations = new Set([
          ...diff.connectorsDisabledAccounts,
          ...diff.enterpriseConnectorsDisabledAccounts,
          ...diff.intranetConnectorsDisabledAccounts,
        ]);
        server.invalidateConnectorContexts(connectorRevocations);
        engine.invalidateScheduledConnectorRuns(connectorRevocations);
        await server.enforcePolicyNow();
        // P6/P7: re-derive space policies (cache cleared) and let the knowledge service unload revoked libraries.
        await spaceRuntime?.applyPolicy().catch(error => syncOpts.onSyncError?.(error, "space-policy"));
        const cleanup = appConnections?.drainCleanups().catch(error => syncOpts.onSyncError?.(error, "connector-cleanup"));
        for (const revoked of diff.revokedUserBots) {
          await engine.suspendAllForUser(revoked.botId, revoked.accountId);
        }
        for (const accountId of diff.revokedAccounts) {
          await engine.suspendAllForAccount(accountId);
        }
        for (const accountId of diff.schedulesDisabledAccounts) {
          await engine.suspendSchedulesForAccount(accountId);
        }
        if (computerBridge) {
          const ownerId = computerBridge.ownerAccountId;
          if (diff.revokedAccounts.includes(ownerId) || diff.computerDisabledAccounts.includes(ownerId)) {
            computerBridge.revokeAllForAccount(ownerId, "computer_permission_revoked");
            engine.onComputerEstop(ownerId, "computer permission revoked");
          } else {
            for (const reg of diff.revokedRegistrations) {
              if (reg.accountId !== ownerId) continue;
              computerBridge.revokeSubject({ ...reg, authEpoch: reg.previousAuthEpoch },
                reg.authEpoch ? "epoch_mismatch" : "registration_revoked");
            }
          }
          for (const loginSessionId of diff.revokedLoginSessions) {
            computerBridge.revokeLoginSession(loginSessionId, ownerId, "login_revoked");
          }
        }
        await cleanup;
      },
      onLoginRevoked: async revocation => {
        dshDispatch?.enforcePolicy();
        // Single login revocation affects ONLY connections using that loginSessionId;
        // account-level schedules MUST remain intact!
        if (computerBridge && revocation.accountId === computerBridge.ownerAccountId) {
          computerBridge.revokeLoginSession(revocation.loginSessionId, revocation.accountId, "login_revoked");
        }
        await server.enforcePolicyNow();
        await spaceRuntime?.applyPolicy().catch(error => syncOpts.onSyncError?.(error, "space-policy"));
      },
    });
    platformSyncRef = platformSync;
    ledger.setOnUsageChanged(() => {
      platformSync.scheduleUsageReport();
    });
    notificationsRef = new BotNotificationPublisher({
      nodeId: config.nodeId,
      admission,
      publishEvent: (req, signal) => platformSync.publishPushEvent(req, signal),
      publishGroupEvent: (req, signal) => platformSync.publishGroupPushEvent(req, signal),
      taskPushCapabilities: (req, signal) => platformSync.taskPushCapabilities(req, signal),
      now: () => getTime().now,
      retryDelayMs: syncOpts.notificationRetryDelayMs,
      onError: err => syncOpts.onNotificationError?.(err),
    });
  }

  let stopPolling: (() => void) | undefined;
  let shutdown: Promise<void> | undefined;
  async function activate() {
    await appConnections?.drainCleanups().catch(error => options.platformSync?.onSyncError?.(error, "connector-cleanup"));
    await modelCatalog.start().catch(err => options.platformSync?.onSyncError?.(err, "model-discovery"));
    if (control) await engine.startWorkers();
    else await engine.start();
    await computerBridge?.listen();
    await dshRelay?.listen();
    taskFiles?.enforce();
    taskFiles?.prune();
    await taskFiles?.cleanupBlobs().catch(() => {});
    await spaceRuntime?.applyPolicy().catch(error => options.platformSync?.onSyncError?.(error, "space-policy"));
    if (!control) await server.listen();
    reviewClient?.start();
    if (options.platformSync?.autoStart !== false) platformSyncRef?.start();
    if (dshDispatch) ledger.personal.start(canStartWork);
    stopPolling = options.onServing?.(modelCatalog);
  }

  async function stopBusiness() {
    reviewClient?.stop();
    stopPolling?.();
    unsubscribeComputerBridgeEngine?.();
    await dispatchConfig?.close();
    if (control) await server.close();
    await ledger.personal.close();
    dshDispatch?.close();
    await dshRelay?.close();
    modelCatalog.stop();
    await platformSyncRef?.stop();
    await notificationsRef?.stop();
    google?.close();
    cli?.close();
    mcp?.close();
    connectorAccess.close();
    if (!control) await server.close();
    await spaceRuntime?.close();
    knowledgeDb?.close();
    await taskFiles?.close();
    await appConnections?.close();
    await computerBridge?.close().catch(error => { if (control) throw error; });
    await engine.stop(!!control);
    await browser?.closeAll().catch(error => { if (control) throw error; });
    ledger.close();
  }

  const quiesce = () => shutdown ??= stopBusiness();
  return {
    config,
    ledger,
    sandbox,
    modelCatalog,
    browser,
    computerBridge,
    dshRelay,
    skills,
    connectorStatusRegistry,
    admission,
    engine,
    server,
    platformSync: platformSyncRef,
    notifications: notificationsRef,
    spaces: spaceRuntime,
    async start() {
      if (!control) {
        await activate();
        return { host: server.host, port: server.port, url: server.url };
      }
      await engine.start(true);
      const listening = await server.listen();
      await control.start({ activate, quiesce, sample() {
        const policy = admission.loadFreshPolicy();
        return { ...observe(), nodeId: config.nodeId, version: BOT_RUNTIME_VERSION,
          authEpoch: policy.ok ? policy.policy.nodeEpoch : platformSyncRef?.registeredEpoch ?? null,
          reported: platformSyncRef?.observationReported ?? false };
      } });
      return listening;
    },
    async stop() {
      control?.close();
      await quiesce();
    },
  };
}
