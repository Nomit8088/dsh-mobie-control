import { type BotSigned, type PlatformTime, type TrustKeyset } from "@dsh-mobile/protocol";
import { BotAdmissionController, type Ed25519KeyPair } from "./admission.ts";
import { BotBrowserManager, type BotBrowserManagerOptions } from "./capabilities/browser.ts";
import { BotSandboxFs, type BotSandboxLimits } from "./capabilities/sandbox-fs.ts";
import type { BotBrowserToolsProvider, BotToolMap } from "./capabilities/registry.ts";
import { type BotSearchCapabilityOptions } from "./capabilities/search.ts";
import { type BotBrowserConfig, type BotRuntimeConfig } from "./config.ts";
import { ComputerBridgeServer } from "./computer-bridge.ts";
import { type DshTimelineReadRequest } from "./dsh-dispatch.ts";
import { DshTailnetRelayServer, type DshDialer } from "./dsh-transport.ts";
import { BotConnectorStatusRegistry, type BotConnectorStatusProvider } from "./connector-status.ts";
import { MastraEngine, type BotModelResolver, type BotTurnDiagnostics } from "./engine/mastra-engine.ts";
import { type BotGoogleOptions } from "./google-connections.ts";
import { type BotCliOptions } from "./cli-connections.ts";
import { type BotMailOptions } from "./mail-connections.ts";
import { type BotMcpOptions } from "./mcp-connections.ts";
import { BotLedger, type SchedulePrepareDecisionEvent } from "./ledger.ts";
import { BotModelCatalogManager } from "./model-catalog.ts";
import { BotNotificationPublisher } from "./notifications.ts";
import { BotPlatformSync } from "./platform-sync.ts";
import { BotSkillManager, type BotSkillPlaceholderResolver } from "./skills.ts";
import { BotWssServer } from "./transport.ts";
import { BotSpaceRuntime, type SpaceKnowledgePort } from "./space-runtime.ts";
import { type BotKnowledgeServiceOptions } from "./knowledge-service.ts";
import type { ConnectorNetworkOptions } from "./connector-http.ts";
import type { BotActorScope } from "./types.ts";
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
export type BotRuntimeBrowserOptions = Omit<BotBrowserManagerOptions, "nodeId" | "ledger" | "sandbox" | "config"> & {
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
    readonly isSkillConnectorAuthorized?: (connectorId: string, scope: {
        readonly accountId: string;
        readonly botId: string;
    }) => boolean;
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
    readonly onScheduleError?: (event: {
        scheduleId: string;
        phase: string;
        message: string;
    }) => void;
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
    start(): Promise<{
        host: string;
        port: number;
        url: string;
    }>;
    stop(): Promise<void>;
}
/**
 * Reusable assembly entry wiring `BotLedger` (`ledger.sqlite`), `BotSandboxFs`,
 * `BotModelCatalogManager`, `BotBrowserManager` (when enabled), `BotAdmissionController`,
 * `MastraEngine` (`mastra.sqlite`), `BotWssServer` (`/bot/v1`), optional `BotPlatformSync`, and
 * `BotNotificationPublisher` with coordinated startup and graceful shutdown.
 */
export declare function createBotRuntimeServer(options: BotRuntimeServerOptions): RunningBotRuntime;
