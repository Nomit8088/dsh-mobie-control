/**
 * Entrypoint and lifecycle coordinator for @dsh-mobile/mac-computer-daemon.
 * Manages CetusComputerHelper.app, Tailscale TLS+SPKI stream server,
 * loopback reverse WebSocket bridge to bot-runtime, control state machine,
 * exec runner, audit logger, optional caffeinate keep-awake, and graceful teardown.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { BrowserManager } from "./browser-manager.ts";
import { spawn, type ChildProcess } from "node:child_process";
import { pathToFileURL } from "node:url";
import { AuditLogger } from "./audit.ts";
import {
  ensureAuthTokenFile,
  loadDaemonConfigFromFile,
  resolveDaemonConfig,
  type DaemonConfig,
  type DaemonConfigInput,
} from "./config.ts";
import { ControlStateMachine } from "./control-state.ts";
import { ExecRunner } from "./exec-runner.ts";
import { HelperClient, SensitiveAppPolicy, type HelperRpcClient } from "./helper-client.ts";
import { ReverseBridgeClient } from "./reverse-bridge.ts";
import { StreamServer } from "./stream-server.ts";
import { IrohStreamServer } from "./iroh-stream-server.ts";
import { loadOrGenerateTlsMaterial } from "./tls.ts";
import type { TlsMaterial } from "./types.ts";

export * from "./types.ts";
export * from "./audit.ts";
export * from "./tls.ts";
export * from "./config.ts";
export * from "./control-state.ts";
export * from "./exec-runner.ts";
export * from "./helper-client.ts";
export * from "./host-profile.ts";
export * from "./stream-server.ts";
export * from "./reverse-bridge.ts";

export interface CreateDaemonOptions {
  readonly config: DaemonConfig;
  readonly helper?: HelperRpcClient;
  readonly allowTestLoopbackStream?: boolean;
  readonly startHelper?: boolean;
  readonly startBridge?: boolean;
}

export class MacComputerDaemon {
  readonly config: DaemonConfig;
  readonly audit: AuditLogger;
  readonly sensitiveAppPolicy: SensitiveAppPolicy;
  readonly controlState: ControlStateMachine;
  readonly execRunner: ExecRunner;
  readonly helper: HelperRpcClient;

  private readonly browser?: BrowserManager;
  private tlsMaterial: TlsMaterial | null = null;
  private streamServerImpl: StreamServer | null = null;
  private irohStreamServerImpl: IrohStreamServer | null = null;
  private reverseBridgeImpl: ReverseBridgeClient | null = null;
  private caffeinateProc: ChildProcess | null = null;
  private readonly allowTestLoopbackStream: boolean;
  private readonly shouldStartHelper: boolean;
  private readonly shouldStartBridge: boolean;
  private started = false;

  constructor(options: CreateDaemonOptions) {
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
          void this.helper.releaseModifiers().catch(() => {});
        }
      },
    });
  }

  get tls(): TlsMaterial | null {
    return this.tlsMaterial;
  }

  get streamServer(): StreamServer | null {
    return this.streamServerImpl;
  }

  get reverseBridge(): ReverseBridgeClient | null {
    return this.reverseBridgeImpl;
  }

  async start(): Promise<{
    tailnetUrl: string;
    spkiFingerprint: string;
    tlsSpkiSha256B64: string;
    port: number;
  }> {
    if (this.started) {
      return {
        tailnetUrl: this.streamServerImpl!.tailnetUrl,
        spkiFingerprint: this.tlsMaterial!.spkiFingerprint,
        tlsSpkiSha256B64: this.tlsMaterial!.tlsSpkiSha256B64,
        port: this.streamServerImpl!.port,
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
      } catch {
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

  async stop(): Promise<void> {
    this.started = false;
    this.audit.log({ event: "daemon.stopping", outcome: "info" });

    if (this.reverseBridgeImpl) {
      await this.reverseBridgeImpl.stop();
      this.reverseBridgeImpl = null;
    }

    this.controlState.dispose();
    this.execRunner.abortAll("daemon-shutdown");

    if (this.irohStreamServerImpl) {
      await this.irohStreamServerImpl.stop().catch(() => {});
      this.irohStreamServerImpl = null;
    }
    if (this.streamServerImpl) {
      await this.streamServerImpl.stop();
      this.streamServerImpl = null;
    }

    if (this.helper.isConnected) {
      try {
        await this.helper.releaseModifiers();
      } catch {
        // Ignore.
      }
    }
    await this.browser?.close();
    await this.helper.stop();

    if (this.caffeinateProc) {
      try {
        this.caffeinateProc.kill("SIGTERM");
      } catch {
        // Ignore.
      }
      this.caffeinateProc = null;
    }

    await this.audit.flush();
  }

  private startCaffeinate(): void {
    try {
      this.caffeinateProc = spawn("/usr/bin/caffeinate", ["-di", "-w", String(process.pid)], {
        stdio: "ignore",
        detached: false,
      });
      this.caffeinateProc.unref?.();
    } catch {
      this.caffeinateProc = null;
    }
  }
}

export async function createDaemon(
  input: DaemonConfigInput | DaemonConfig,
  overrides: Omit<CreateDaemonOptions, "config"> = {},
): Promise<MacComputerDaemon> {
  const config = "blockedAppRules" in input && "authToken" in input && typeof input.streamBindHost === "string"
    ? (input as DaemonConfig)
    : await resolveDaemonConfig(input as DaemonConfigInput);
  return new MacComputerDaemon({ config, ...overrides });
}

async function mainCli(): Promise<void> {
  const args = process.argv.slice(2);
  let configFile: string | undefined;
  let initToken = false;
  let printSpki = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--config" && i + 1 < args.length) {
      configFile = args[++i];
    } else if (arg === "--init-token") {
      initToken = true;
    } else if (arg === "--print-spki") {
      printSpki = true;
    }
  }

  if (initToken) {
    const tokenPath = process.env.CETUS_COMPUTER_AUTH_TOKEN_FILE
      ?? `${process.env.CETUS_COMPUTER_DATA_DIR ?? `${process.env.HOME ?? ""}/.cetus-computer-daemon`}/auth.token`;
    await ensureAuthTokenFile(tokenPath);
    process.stdout.write(`Auth token ready at ${tokenPath}\n`);
    if (!printSpki && !configFile) return;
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
    process.stdout.write(
      JSON.stringify(
        {
          streamBindHost: config.streamBindHost,
          streamPort: config.streamPort,
          spkiFingerprint: tls.spkiFingerprint,
          tlsSpkiSha256B64: tls.tlsSpkiSha256B64,
        },
        null,
        2,
      ) + "\n",
    );
    return;
  }

  const daemon = new MacComputerDaemon({ config });
  let stopping = false;
  const shutdown = async (sig: string) => {
    if (stopping) return;
    stopping = true;
    process.stderr.write(`[mac-computer-daemon] received ${sig}, shutting down cleanly...\n`);
    try {
      await daemon.stop();
    } finally {
      process.exit(0);
    }
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  const started = await daemon.start();
  process.stdout.write(
    `[mac-computer-daemon] ready url=${started.tailnetUrl} spki=${started.spkiFingerprint} spkiB64=${started.tlsSpkiSha256B64}\n`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  mainCli().catch((err) => {
    process.stderr.write(`[mac-computer-daemon] fatal: ${(err as Error).message}\n`);
    process.exit(1);
  });
}
