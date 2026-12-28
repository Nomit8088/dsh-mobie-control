import { type BotCliConnectionRequest, type BotCliConnectionResponse, type BotCliConnector, type BotCliConnectorsContext } from "@dsh-mobile/protocol";
import type { BotSessionActor } from "./admission.ts";
import type { ConnectorAccessAdapter, ConnectorAccessService, ConnectorScene } from "./connector-access.ts";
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
export interface CliCommandClassification {
    readonly service: string;
    readonly action: string;
    readonly readOnly: boolean;
    readonly resourceId?: string;
}
/**
 * Classifies a validated CLI command into `(service, action, readOnly, resourceId)` using strict fixed templates.
 * Any unrecognized command, raw API bypass, model identity switch, or unverifiable WeCom write is rejected.
 */
export declare function classifyCliCommand(connector: BotCliConnector, args: readonly string[]): CliCommandClassification;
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
    constructor(options: BotCliOptions, store: BotCliStore, sandbox: BotSandboxFs, platformId: string, platformOrigin: string, assertAccess: (session: BotSessionActor) => void, now: () => number, access?: ConnectorAccessService);
    bindAccess(access: ConnectorAccessService): void;
    private grantedActionsForConnector;
    createAccessAdapter(connector: BotCliConnector): ConnectorAccessAdapter;
    get hasActiveWork(): boolean;
    close(): void;
    advertised(): BotCliConnectorsContext | undefined;
    isConfigured(connector: BotCliConnector): boolean;
    turnVersion(session: BotSessionActor, connector: BotCliConnector): (number | undefined)[];
    isEnabledForBot(session: BotSessionActor, connector: BotCliConnector, scene?: ConnectorScene): boolean;
    request(session: BotSessionActor, request: BotCliConnectionRequest): Promise<BotCliConnectionResponse>;
    availableActionsForSession(session: BotSessionActor, connector: BotCliConnector, service: string, scene?: ConnectorScene): readonly string[];
    resolveSnapshotForSession(session: BotSessionActor, connector: BotCliConnector, service: string, action: string, resourceId?: string, scene?: ConnectorScene): import("./connector-access.ts").ConnectorExecutionSnapshot;
    execute(session: BotSessionActor, connector: BotCliConnector, args: readonly string[], signal: AbortSignal, options?: {
        readonly readOnlyOnly?: boolean;
        readonly scene?: ConnectorScene;
        readonly approvedSnapshot?: import("./connector-access.ts").ConnectorExecutionSnapshot;
        readonly beforeOutbound?: () => void;
    }): Promise<CliExecResult>;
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
    private disconnectInternal;
    private persistAfterAttempt;
    private persistConnected;
    private githubLabel;
    private feishuAuthStatus;
    private track;
    private finish;
    private accountKeyForActor;
    private stagingDir;
    private promoteStagingDir;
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
