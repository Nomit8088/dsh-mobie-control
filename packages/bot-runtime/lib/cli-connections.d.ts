import { type BotCliConnectionRequest, type BotCliConnectionResponse, type BotCliConnector, type BotCliConnectorsContext } from "@dsh-mobile/protocol";
import type { BotSessionActor } from "./admission.ts";
import type { BotSandboxFs } from "./capabilities/sandbox-fs.ts";
import { type CliChild, type CliSpawnSpec } from "./cli-process.ts";
import { BotCliStore } from "./cli-store.ts";
export interface BotCliFeishuOptions {
    readonly bin: string;
    readonly appId?: string;
    readonly appSecret?: string;
    readonly scopes?: string;
}
export interface BotCliOptions {
    readonly github?: {
        readonly bin: string;
    };
    readonly feishu?: BotCliFeishuOptions;
    readonly wecom?: {
        readonly bin: string;
    };
    readonly spawn?: (spec: CliSpawnSpec) => CliChild;
}
export interface CliExecResult {
    readonly exitCode: number;
    readonly stdout: string;
    readonly stderr: string;
    readonly truncated: boolean;
    readonly urls: readonly string[];
}
export declare function validateCliArgs(connector: BotCliConnector, args: readonly string[]): void;
export declare class BotCliConnections {
    #private;
    private readonly options;
    private readonly store;
    private readonly sandbox;
    private readonly platformId;
    private readonly platformOrigin;
    private readonly assertAccess;
    private readonly now;
    constructor(options: BotCliOptions, store: BotCliStore, sandbox: BotSandboxFs, platformId: string, platformOrigin: string, assertAccess: (session: BotSessionActor) => void, now: () => number);
    get hasActiveWork(): boolean;
    close(): void;
    advertised(): BotCliConnectorsContext | undefined;
    isConfigured(connector: BotCliConnector): boolean;
    turnVersion(session: BotSessionActor, connector: BotCliConnector): (number | undefined)[];
    isEnabledForBot(session: BotSessionActor, connector: BotCliConnector): boolean;
    request(session: BotSessionActor, request: BotCliConnectionRequest): Promise<BotCliConnectionResponse>;
    execute(session: BotSessionActor, connector: BotCliConnector, args: readonly string[], signal: AbortSignal): Promise<CliExecResult>;
    private isDisabledForBot;
    private view;
    private start;
    private startGitHub;
    private loginWithToken;
    private startFeishu;
    private startFeishuInit;
    private startWecom;
    private settle;
    private settledState;
    private toggle;
    private disconnect;
    private persistAfterAttempt;
    private persistConnected;
    private githubLabel;
    private feishuAuthStatus;
    private track;
    private finish;
    private authDir;
    private qrDir;
    private background;
    private run;
    private qr;
    private readQr;
    private bin;
    private env;
    private redact;
    private limit;
    private accountKey;
    private owner;
}
