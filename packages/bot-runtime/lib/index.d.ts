import type { BotKeyset, BotSigned, PlatformTime } from "@dsh-mobile/protocol";
import { BotAdmissionController, type Ed25519KeyPair } from "./admission.ts";
import { BotBrowserManager, type BotBrowserManagerOptions } from "./capabilities/browser.ts";
import { BotSandboxFs, type BotSandboxLimits } from "./capabilities/sandbox-fs.ts";
import type { BotBrowserToolsProvider, BotToolMap } from "./capabilities/registry.ts";
import type { BotSearchCapabilityOptions } from "./capabilities/search.ts";
import { type BotBrowserConfig, type BotRuntimeConfig } from "./config.ts";
import { MastraEngine, type BotModelResolver } from "./engine/mastra-engine.ts";
import { BotLedger, type SchedulePrepareDecisionEvent } from "./ledger.ts";
import { BotWssServer } from "./transport.ts";
import type { BotActorScope } from "./types.ts";
export * from "./types.ts";
export * from "./ee-guard.ts";
export * from "./egress-proxy.ts";
export * from "./ledger.ts";
export * from "./config.ts";
export * from "./admission.ts";
export * from "./capabilities/sandbox-fs.ts";
export * from "./capabilities/search.ts";
export * from "./capabilities/browser.ts";
export * from "./capabilities/registry.ts";
export * from "./engine/types.ts";
export * from "./engine/mastra-engine.ts";
export * from "./transport.ts";
export type BotRuntimeBrowserOptions = Omit<BotBrowserManagerOptions, "nodeId" | "ledger" | "sandbox" | "config"> & {
    readonly config?: Partial<BotBrowserConfig>;
};
export interface BotRuntimeServerOptions {
    readonly config: BotRuntimeConfig;
    readonly nodeKeyPair: Ed25519KeyPair;
    readonly getTime?: () => PlatformTime;
    readonly getKeyset?: () => BotKeyset | null;
    readonly getSignedPolicy?: () => BotSigned<"bot-policy"> | null;
    readonly ledgerDbPath?: string;
    readonly mastraDbPath?: string;
    readonly sandboxLimits?: Partial<BotSandboxLimits>;
    readonly modelResolver?: BotModelResolver;
    readonly searchByBot?: Readonly<Record<string, BotSearchCapabilityOptions>>;
    readonly defaultSearch?: BotSearchCapabilityOptions;
    readonly browserManager?: BotBrowserManager;
    readonly browser?: BotRuntimeBrowserOptions;
    readonly browserToolsProvider?: BotBrowserToolsProvider;
    readonly extraToolsProvider?: (scope: BotActorScope) => BotToolMap;
    readonly schedulerTickIntervalMs?: number;
    readonly confirmationTtlMs?: number;
    readonly handshakeTimeoutMs?: number;
    readonly idleTimeoutMs?: number;
    readonly accessCheckIntervalMs?: number;
    readonly onSchedulePrepareDecision?: (event: SchedulePrepareDecisionEvent) => void;
    readonly onScheduleFinish?: (event: {
        scheduleId: string;
        outcome: string;
        runId?: string;
    }) => void;
    readonly onScheduleError?: (event: {
        scheduleId: string;
        phase: string;
        message: string;
    }) => void;
}
export interface RunningBotRuntime {
    readonly config: BotRuntimeConfig;
    readonly ledger: BotLedger;
    readonly sandbox: BotSandboxFs;
    readonly browser: BotBrowserManager | null;
    readonly admission: BotAdmissionController;
    readonly engine: MastraEngine;
    readonly server: BotWssServer;
    start(): Promise<{
        host: string;
        port: number;
        url: string;
    }>;
    stop(): Promise<void>;
}
/**
 * Reusable assembly entry wiring `BotLedger` (`ledger.sqlite`), `BotSandboxFs`,
 * `BotBrowserManager` (when enabled), `BotAdmissionController`, `MastraEngine`
 * (`mastra.sqlite`), and `BotWssServer` (`/bot/v1`) with coordinated startup and
 * graceful shutdown (including closing all Chromium contexts and `closeAllConnections()`).
 */
export declare function createBotRuntimeServer(options: BotRuntimeServerOptions): RunningBotRuntime;
