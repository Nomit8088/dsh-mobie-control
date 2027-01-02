import { AuditLogger } from "./audit.ts";
import { type DaemonConfig, type DaemonConfigInput } from "./config.ts";
import { ControlStateMachine } from "./control-state.ts";
import { ExecRunner } from "./exec-runner.ts";
import { SensitiveAppPolicy, type HelperRpcClient } from "./helper-client.ts";
import { ReverseBridgeClient } from "./reverse-bridge.ts";
import { StreamServer } from "./stream-server.ts";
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
export declare class MacComputerDaemon {
    readonly config: DaemonConfig;
    readonly audit: AuditLogger;
    readonly sensitiveAppPolicy: SensitiveAppPolicy;
    readonly controlState: ControlStateMachine;
    readonly execRunner: ExecRunner;
    readonly helper: HelperRpcClient;
    private readonly browser?;
    private tlsMaterial;
    private streamServerImpl;
    private irohStreamServerImpl;
    private reverseBridgeImpl;
    private caffeinateProc;
    private readonly allowTestLoopbackStream;
    private readonly shouldStartHelper;
    private readonly shouldStartBridge;
    private started;
    constructor(options: CreateDaemonOptions);
    get tls(): TlsMaterial | null;
    get streamServer(): StreamServer | null;
    get reverseBridge(): ReverseBridgeClient | null;
    start(): Promise<{
        tailnetUrl: string;
        spkiFingerprint: string;
        tlsSpkiSha256B64: string;
        port: number;
    }>;
    stop(): Promise<void>;
    private startCaffeinate;
}
export declare function createDaemon(input: DaemonConfigInput | DaemonConfig, overrides?: Omit<CreateDaemonOptions, "config">): Promise<MacComputerDaemon>;
