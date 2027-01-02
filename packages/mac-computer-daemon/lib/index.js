/**
 * Entrypoint and lifecycle coordinator for @dsh-mobile/mac-computer-daemon.
 * Manages CetusComputerHelper.app, Tailscale TLS+SPKI stream server,
 * loopback reverse WebSocket bridge to bot-runtime, control state machine,
 * exec runner, audit logger, optional caffeinate keep-awake, and graceful teardown.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { BrowserManager } from "./browser-manager.js";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { AuditLogger } from "./audit.js";
import { ensureAuthTokenFile, loadDaemonConfigFromFile, resolveDaemonConfig, } from "./config.js";
import { ControlStateMachine } from "./control-state.js";
import { ExecRunner } from "./exec-runner.js";
import { HelperClient, SensitiveAppPolicy } from "./helper-client.js";
import { ReverseBridgeClient } from "./reverse-bridge.js";
import { StreamServer } from "./stream-server.js";
import { IrohStreamServer } from "./iroh-stream-server.js";
import { loadOrGenerateTlsMaterial } from "./tls.js";
export * from "./types.js";
export * from "./audit.js";
export * from "./tls.js";
export * from "./config.js";
export * from "./control-state.js";
export * from "./exec-runner.js";
export * from "./helper-client.js";
export * from "./host-profile.js";
export * from "./stream-server.js";
export * from "./reverse-bridge.js";
export class MacComputerDaemon {
    config;
    audit;
    sensitiveAppPolicy;
    controlState;
    execRunner;
    helper;
    browser;
    tlsMaterial = null;
    streamServerImpl = null;
    irohStreamServerImpl = null;
    reverseBridgeImpl = null;
    caffeinateProc = null;
    allowTestLoopbackStream;
    shouldStartHelper;
    shouldStartBridge;
    started = false;
    constructor(options) {
        this.config = options.config;
        this.allowTestLoopbackStream = options.allowTestLoopbackStream ?? false;
        this.shouldStartHelper = options.startHelper ?? true;
        this.shouldStartBridge = options.startBridge ?? true;
        if (existsSync("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")) {
            this.browser = new BrowserManager({
                rootDir: join(this.config.dataDir, "browsers"),
                width: this.config.display.botWidth,
                height: this.config.display.botHeight,
            });
        }
        this.audit = new AuditLogger({
            filePath: this.config.auditLogPath,
            secrets: [this.config.authToken],
        });
        this.sensitiveAppPolicy = new SensitiveAppPolicy(this.config.blockedAppRules);
        this.execRunner = new ExecRunner({
            defaultTimeoutMs: this.config.exec.defaultTimeoutMs,
            maxTimeoutMs: this.config.exec.maxTimeoutMs,
            maxOutputBytes: this.config.exec.maxOutputBytes,
            protectedPaths: [
                this.config.dataDir,
                this.config.authTokenFile,
                this.config.tlsKeyPath,
            ],
            audit: this.audit,
            extraSecrets: () => [this.config.authToken],
        });
        this.helper = options.helper ?? new HelperClient({
            helperAppPath: this.config.helperAppPath,
            socketPath: this.config.socketPath,
            primaryWidth: this.config.display.primaryWidth,
            primaryHeight: this.config.display.primaryHeight,
            botWidth: this.config.display.botWidth,
            botHeight: this.config.display.botHeight,
        });
        this.controlState = new ControlStateMachine({
            hidYieldSeconds: this.config.control.hidYieldSeconds,
            hidWaitTimeoutMs: this.config.control.hidWaitTimeoutMs,
            ticketTtlMs: this.config.control.ticketTtlMs,
            bridgeDisconnectGraceMs: this.config.control.bridgeDisconnectGraceMs,
            onEmergencyCleanup: (reason) => {
                this.execRunner.abortAll(reason);
                if (this.helper.isConnected) {
                    void this.helper.releaseModifiers().catch(() => { });
                }
            },
        });
    }
    get tls() {
        return this.tlsMaterial;
    }
    get streamServer() {
        return this.streamServerImpl;
    }
    get reverseBridge() {
        return this.reverseBridgeImpl;
    }
    async start() {
        if (this.started) {
            return {
                tailnetUrl: this.streamServerImpl.tailnetUrl,
                spkiFingerprint: this.tlsMaterial.spkiFingerprint,
                tlsSpkiSha256B64: this.tlsMaterial.tlsSpkiSha256B64,
                port: this.streamServerImpl.port,
            };
        }
        this.tlsMaterial = await loadOrGenerateTlsMaterial({
            certPath: this.config.tlsCertPath,
            keyPath: this.config.tlsKeyPath,
            metaPath: this.config.tlsMetaPath,
            tailnetAddresses: [this.config.streamBindHost],
        });
        if (this.config.preventSleep) {
            this.startCaffeinate();
        }
        if (this.shouldStartHelper) {
            await this.helper.start();
        }
        this.streamServerImpl = new StreamServer({
            bindHost: this.config.streamBindHost,
            port: this.config.streamPort,
            tls: this.tlsMaterial,
            controlState: this.controlState,
            helper: this.helper,
            browser: this.browser,
            displayWidth: this.config.display.botWidth,
            displayHeight: this.config.display.botHeight,
            watchFps: this.config.stream.watchFps,
            watchQuality: this.config.stream.watchQuality,
            takeoverFps: this.config.stream.takeoverFps,
            takeoverQuality: this.config.stream.takeoverQuality,
            maxFrameBytes: this.config.stream.maxFrameBytes,
            authTimeoutMs: this.config.stream.authTimeoutMs,
            audit: this.audit,
            allowTestLoopback: this.allowTestLoopbackStream,
        });
        const bound = await this.streamServerImpl.start();
        if (process.env.CETUS_IROH_DISABLED !== "1") {
            try {
                this.irohStreamServerImpl = new IrohStreamServer({
                    stateDir: join(this.config.dataDir, "iroh"),
                    ...(process.env.CETUS_IROH_RELAY_URL ? { relayUrl: process.env.CETUS_IROH_RELAY_URL } : {}),
                    controlState: this.controlState,
                    helper: this.helper,
                    displayWidth: this.config.display.botWidth,
                    displayHeight: this.config.display.botHeight,
                    watchFps: this.config.stream.watchFps,
                    watchQuality: this.config.stream.watchQuality,
                    takeoverFps: this.config.stream.takeoverFps,
                    takeoverQuality: this.config.stream.takeoverQuality,
                    authTimeoutMs: this.config.stream.authTimeoutMs,
                    audit: this.audit,
                });
                await this.irohStreamServerImpl.start();
            }
            catch {
                this.irohStreamServerImpl = null;
            }
        }
        this.reverseBridgeImpl = new ReverseBridgeClient({
            url: this.config.reverseBridgeUrl,
            authToken: this.config.authToken,
            execEnabled: this.config.execEnabled,
            displayWidth: this.config.display.botWidth,
            displayHeight: this.config.display.botHeight,
            controlState: this.controlState,
            helper: this.helper,
            browser: this.browser,
            sensitiveAppPolicy: this.sensitiveAppPolicy,
            execRunner: this.execRunner,
            irohStreamDescriptor: () => this.irohStreamServerImpl?.descriptor() ?? null,
            streamServer: this.streamServerImpl,
            tls: this.tlsMaterial,
            audit: this.audit,
        });
        if (this.shouldStartBridge) {
            this.reverseBridgeImpl.start();
        }
        this.started = true;
        this.audit.log({
            event: "daemon.started",
            outcome: "ok",
            summary: `mac-computer-daemon started on ${bound.tailnetUrl}`,
            details: {
                reverseBridgeUrl: this.config.reverseBridgeUrl,
                spkiFingerprint: this.tlsMaterial.spkiFingerprint,
            },
        });
        return {
            tailnetUrl: bound.tailnetUrl,
            spkiFingerprint: this.tlsMaterial.spkiFingerprint,
            tlsSpkiSha256B64: this.tlsMaterial.tlsSpkiSha256B64,
            port: bound.port,
        };
    }
    async stop() {
        this.started = false;
        this.audit.log({ event: "daemon.stopping", outcome: "info" });
        if (this.reverseBridgeImpl) {
            await this.reverseBridgeImpl.stop();
            this.reverseBridgeImpl = null;
        }
        this.controlState.dispose();
        this.execRunner.abortAll("daemon-shutdown");
        if (this.irohStreamServerImpl) {
            await this.irohStreamServerImpl.stop().catch(() => { });
            this.irohStreamServerImpl = null;
        }
        if (this.streamServerImpl) {
            await this.streamServerImpl.stop();
            this.streamServerImpl = null;
        }
        if (this.helper.isConnected) {
            try {
                await this.helper.releaseModifiers();
            }
            catch {
                // Ignore.
            }
        }
        await this.browser?.close();
        await this.helper.stop();
        if (this.caffeinateProc) {
            try {
                this.caffeinateProc.kill("SIGTERM");
            }
            catch {
                // Ignore.
            }
            this.caffeinateProc = null;
        }
        await this.audit.flush();
    }
    startCaffeinate() {
        try {
            this.caffeinateProc = spawn("/usr/bin/caffeinate", ["-di", "-w", String(process.pid)], {
                stdio: "ignore",
                detached: false,
            });
            this.caffeinateProc.unref?.();
        }
        catch {
            this.caffeinateProc = null;
        }
    }
}
export async function createDaemon(input, overrides = {}) {
    const config = "blockedAppRules" in input && "authToken" in input && typeof input.streamBindHost === "string"
        ? input
        : await resolveDaemonConfig(input);
    return new MacComputerDaemon({ config, ...overrides });
}
async function mainCli() {
    const args = process.argv.slice(2);
    let configFile;
    let initToken = false;
    let printSpki = false;
    for (let i = 0; i < args.length; i += 1) {
        const arg = args[i];
        if (arg === "--config" && i + 1 < args.length) {
            configFile = args[++i];
        }
        else if (arg === "--init-token") {
            initToken = true;
        }
        else if (arg === "--print-spki") {
            printSpki = true;
        }
    }
    if (initToken) {
        const tokenPath = process.env.CETUS_COMPUTER_AUTH_TOKEN_FILE
            ?? `${process.env.CETUS_COMPUTER_DATA_DIR ?? `${process.env.HOME ?? ""}/.cetus-computer-daemon`}/auth.token`;
        await ensureAuthTokenFile(tokenPath);
        process.stdout.write(`Auth token ready at ${tokenPath}\n`);
        if (!printSpki && !configFile)
            return;
    }
    const config = configFile
        ? await loadDaemonConfigFromFile(configFile)
        : await resolveDaemonConfig();
    if (printSpki) {
        const tls = await loadOrGenerateTlsMaterial({
            certPath: config.tlsCertPath,
            keyPath: config.tlsKeyPath,
            metaPath: config.tlsMetaPath,
            tailnetAddresses: [config.streamBindHost],
        });
        process.stdout.write(JSON.stringify({
            streamBindHost: config.streamBindHost,
            streamPort: config.streamPort,
            spkiFingerprint: tls.spkiFingerprint,
            tlsSpkiSha256B64: tls.tlsSpkiSha256B64,
        }, null, 2) + "\n");
        return;
    }
    const daemon = new MacComputerDaemon({ config });
    let stopping = false;
    const shutdown = async (sig) => {
        if (stopping)
            return;
        stopping = true;
        process.stderr.write(`[mac-computer-daemon] received ${sig}, shutting down cleanly...\n`);
        try {
            await daemon.stop();
        }
        finally {
            process.exit(0);
        }
    };
    process.on("SIGINT", () => void shutdown("SIGINT"));
    process.on("SIGTERM", () => void shutdown("SIGTERM"));
    const started = await daemon.start();
    process.stdout.write(`[mac-computer-daemon] ready url=${started.tailnetUrl} spki=${started.spkiFingerprint} spkiB64=${started.tlsSpkiSha256B64}\n`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    mainCli().catch((err) => {
        process.stderr.write(`[mac-computer-daemon] fatal: ${err.message}\n`);
        process.exit(1);
    });
}
