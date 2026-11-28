import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { BotAdmissionController, } from "./admission.js";
import { BotSandboxFs } from "./capabilities/sandbox-fs.js";
import { validateBotRuntimeConfig } from "./config.js";
import { MastraEngine } from "./engine/mastra-engine.js";
import { BotLedger } from "./ledger.js";
import { BotWssServer } from "./transport.js";
export * from "./types.js";
export * from "./ee-guard.js";
export * from "./egress-proxy.js";
export * from "./ledger.js";
export * from "./config.js";
export * from "./admission.js";
export * from "./capabilities/sandbox-fs.js";
export * from "./capabilities/search.js";
export * from "./capabilities/registry.js";
export * from "./engine/types.js";
export * from "./engine/mastra-engine.js";
export * from "./transport.js";
/**
 * Reusable assembly entry wiring `BotLedger` (`ledger.sqlite`), `BotSandboxFs`,
 * `BotAdmissionController`, `MastraEngine` (`mastra.sqlite`), and `BotWssServer` (`/bot/v1`)
 * with coordinated startup and graceful shutdown (including `closeAllConnections()`).
 */
export function createBotRuntimeServer(options) {
    const config = validateBotRuntimeConfig(options.config);
    mkdirSync(config.dataDir, { recursive: true });
    const ledger = new BotLedger(options.ledgerDbPath ?? join(config.dataDir, "ledger.sqlite"));
    const sandbox = new BotSandboxFs(config.dataDir, options.sandboxLimits);
    const getTime = options.getTime ??
        (() => {
            const now = Date.now();
            return { now, lastTrustedNow: ledger.getTrustedClockHighWater(), trusted: true };
        });
    let serverRef = null;
    const admission = new BotAdmissionController({
        config,
        nodeKeyPair: options.nodeKeyPair,
        ledger,
        getTime,
        getKeyset: options.getKeyset,
        getSignedPolicy: options.getSignedPolicy,
        getActiveTurnSnapshot: (botId, accountId) => serverRef ? serverRef.getActiveTurnSnapshot(botId, accountId) : null,
    });
    const engine = new MastraEngine({
        config,
        ledger,
        sandbox,
        admission,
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
        onScheduleFinish: options.onScheduleFinish,
        onScheduleError: options.onScheduleError,
    });
    const server = new BotWssServer({
        admission,
        engine,
        ledger,
        sandbox,
        host: config.listenHost ?? "127.0.0.1",
        port: config.listenPort ?? 0,
        handshakeTimeoutMs: options.handshakeTimeoutMs,
        idleTimeoutMs: options.idleTimeoutMs,
        accessCheckIntervalMs: options.accessCheckIntervalMs,
        now: () => getTime().now,
    });
    serverRef = server;
    return {
        config,
        ledger,
        sandbox,
        admission,
        engine,
        server,
        async start() {
            await engine.start();
            return server.listen();
        },
        async stop() {
            await server.close();
            await engine.stop();
            ledger.close();
        },
    };
}
