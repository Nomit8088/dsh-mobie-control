import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { BotError, type BotSigned, type PlatformTime, type TrustKeyset } from "@dsh-mobile/protocol";
import {
  BotAdmissionController,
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
  getPersonalBotTemplate,
  projectBotDescriptor,
  resolveBotBrowserConfig,
  validateBotRuntimeConfig,
  type BotBrowserConfig,
  type BotRuntimeConfig,
} from "./config.ts";
import { MastraEngine, type BotModelResolver } from "./engine/mastra-engine.ts";
import { BotGoogleConnections, type BotGoogleOptions } from "./google-connections.ts";
import { BotLedger, type SchedulePrepareDecisionEvent } from "./ledger.ts";
import { BotNotificationPublisher } from "./notifications.ts";
import { BotPlatformSync } from "./platform-sync.ts";
import { BotWssServer } from "./transport.ts";
import type { BotActorScope } from "./types.ts";

export * from "./types.ts";
export * from "./ee-guard.ts";
export * from "./egress-proxy.ts";
export * from "./ledger.ts";
export * from "./config.ts";
export * from "./admission.ts";
export * from "./platform-sync.ts";
export * from "./notifications.ts";
export * from "./capabilities/sandbox-fs.ts";
export * from "./capabilities/search.ts";
export { createDeepSeekSearchBackend } from "./capabilities/deepseek-search.ts";
export { createPublicUrlReader, type PublicUrlReader, type PublicUrlResult } from "./capabilities/public-url.ts";
export * from "./capabilities/browser.ts";
export * from "./capabilities/registry.ts";
export * from "./engine/types.ts";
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
  readonly config: BotRuntimeConfig;
  readonly nodeKeyPair: Ed25519KeyPair;
  readonly getTime?: () => PlatformTime;
  readonly getKeyset?: () => TrustKeyset | null;
  readonly getSignedPolicy?: () => BotSigned<"bot-policy"> | null;
  readonly ledgerDbPath?: string;
  readonly mastraDbPath?: string;
  readonly sandboxLimits?: Partial<BotSandboxLimits>;
  readonly modelResolver?: BotModelResolver;
  readonly searchByBot?: Readonly<Record<string, BotSearchCapabilityOptions>>;
  readonly defaultSearch?: BotSearchCapabilityOptions;
  readonly google?: BotGoogleOptions;
  readonly browserManager?: BotBrowserManager;
  readonly browser?: BotRuntimeBrowserOptions;
  readonly browserToolsProvider?: BotBrowserToolsProvider;
  readonly extraToolsProvider?: (scope: BotActorScope) => BotToolMap;
  readonly schedulerTickIntervalMs?: number;
  readonly confirmationTtlMs?: number;
  readonly handshakeTimeoutMs?: number;
  readonly idleTimeoutMs?: number;
  readonly accessCheckIntervalMs?: number;
  readonly platformSync?: BotRuntimePlatformSyncOptions;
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
}

export interface RunningBotRuntime {
  readonly config: BotRuntimeConfig;
  readonly ledger: BotLedger;
  readonly sandbox: BotSandboxFs;
  readonly browser: BotBrowserManager | null;
  readonly admission: BotAdmissionController;
  readonly engine: MastraEngine;
  readonly server: BotWssServer;
  readonly platformSync: BotPlatformSync | null;
  readonly notifications: BotNotificationPublisher | null;
  start(): Promise<{ host: string; port: number; url: string }>;
  stop(): Promise<void>;
}

/**
 * Reusable assembly entry wiring `BotLedger` (`ledger.sqlite`), `BotSandboxFs`,
 * `BotBrowserManager` (when enabled), `BotAdmissionController`, `MastraEngine`
 * (`mastra.sqlite`), `BotWssServer` (`/bot/v1`), optional `BotPlatformSync`, and
 * `BotNotificationPublisher` with coordinated startup and graceful shutdown.
 */
export function createBotRuntimeServer(options: BotRuntimeServerOptions): RunningBotRuntime {
  const config = validateBotRuntimeConfig(options.config);
  mkdirSync(config.dataDir, { recursive: true });

  const ledger = new BotLedger(options.ledgerDbPath ?? join(config.dataDir, "ledger.sqlite"));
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

  let serverRef: BotWssServer | null = null;
  let notificationsRef: BotNotificationPublisher | null = null;

  const admission = new BotAdmissionController({
    config,
    nodeKeyPair: options.nodeKeyPair,
    ledger,
    getTime,
    getKeyset: options.getKeyset,
    getSignedPolicy: options.getSignedPolicy,
    allowedAttachmentMimeTypes: options.sandboxLimits?.allowedMimeTypes,
    getPublicWebReadiness: bot => {
      const searchId = bot.personalOwnerAccountId ? getPersonalBotTemplate(config)?.botId : bot.botId;
      const web = resolveBotSearchOptions(searchId, options.searchByBot, options.defaultSearch);
      return { search: Boolean(web?.backend), read: Boolean(web?.fetchReader) };
    },
    getActiveTurnSnapshot: (botId, accountId) =>
      serverRef ? serverRef.getActiveTurnSnapshot(botId, accountId) : null,
  });

  const engine = new MastraEngine({
    config,
    ledger,
    sandbox,
    admission,
    browserManager: browser ?? undefined,
    mastraDbPath: options.mastraDbPath,
    modelResolver: options.modelResolver,
    searchByBot: options.searchByBot,
    defaultSearch: options.defaultSearch,
    browserToolsProvider: options.browserToolsProvider,
    extraToolsProvider: options.extraToolsProvider,
    schedulerTickIntervalMs: options.schedulerTickIntervalMs,
    confirmationTtlMs: options.confirmationTtlMs,
    now: () => getTime().now,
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

  const google = options.google && new BotGoogleConnections(options.google, ledger.google, config.platformId,
    config.platformOrigin, session => {
      const access = admission.checkRuntimeAccess(session);
      if (!access.allowed) throw new BotError(access.code);
      if (!session.scope.capabilityPacks.includes("search") ||
          access.policy.bots.find(bot => bot.botId === session.botId)?.capabilityPacks?.includes("search") === false) {
        throw new BotError("capability/unavailable", "Google is unavailable for this Bot");
      }
    }, () => getTime().now);

  const server = new BotWssServer({
    admission,
    google,
    engine,
    ledger,
    sandbox,
    host: config.listenHost ?? "127.0.0.1",
    port: config.listenPort ?? 0,
    handshakeTimeoutMs: options.handshakeTimeoutMs,
    idleTimeoutMs: options.idleTimeoutMs,
    accessCheckIntervalMs: options.accessCheckIntervalMs,
    now: () => getTime().now,
    searchGitHubConnections: syncEnabled ? (request, signal) => platformSyncRef!.searchGitHubConnections(request, signal) : undefined,
    onTurnTerminal: evt => {
      if (evt.status === "completed" || evt.status === "failed" || evt.status === "incomplete") {
        notificationsRef?.notifyTurnEnded({
          botId: evt.botId,
          accountId: evt.accountId,
          threadId: evt.threadId,
          turnId: evt.turnId,
          at: evt.at,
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
  });
  serverRef = server;

  if (syncEnabled) {
    const syncOpts = options.platformSync!;
    const platformSync = new BotPlatformSync({
      config,
      nodeKeyPair: options.nodeKeyPair,
      ledger,
      admission,
      runtimeVersion: syncOpts.runtimeVersion,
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
        return projectBotDescriptor(engine.loadPersonalBot(definition));
      },
      onPolicyApplied: async diff => {
        for (const revoked of diff.revokedUserBots) {
          await engine.suspendAllForUser(revoked.botId, revoked.accountId);
        }
        await server.enforcePolicyNow();
      },
      onLoginRevoked: async () => {
        // Single login revocation affects ONLY connections using that loginSessionId;
        // account-level schedules MUST remain intact!
        await server.enforcePolicyNow();
      },
    });
    platformSyncRef = platformSync;
    notificationsRef = new BotNotificationPublisher({
      nodeId: config.nodeId,
      admission,
      publishEvent: (req, signal) => platformSync.publishPushEvent(req, signal),
      now: () => getTime().now,
      retryDelayMs: syncOpts.notificationRetryDelayMs,
      onError: err => syncOpts.onNotificationError?.(err),
    });
  }

  return {
    config,
    ledger,
    sandbox,
    browser,
    admission,
    engine,
    server,
    platformSync: platformSyncRef,
    notifications: notificationsRef,
    async start() {
      await engine.start();
      const listening = await server.listen();
      if (platformSyncRef && options.platformSync?.autoStart !== false) {
        platformSyncRef.start();
      }
      return listening;
    },
    async stop() {
      if (platformSyncRef) {
        await platformSyncRef.stop();
      }
      if (notificationsRef) {
        await notificationsRef.stop();
      }
      google?.close();
      await server.close();
      await engine.stop();
      if (browser) {
        await browser.closeAll().catch(() => {});
      }
      ledger.close();
    },
  };
}
