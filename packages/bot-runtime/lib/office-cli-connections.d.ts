import { type BotOfficeCliConnectionRequest, type BotOfficeCliConnectionResponse, type BotOfficeCliContext, type OfficeCliConnector, type OfficeCliService } from "@dsh-mobile/protocol";
import type { BotAuthenticatedSession } from "./admission.ts";
import type { BotSandboxFs } from "./capabilities/sandbox-fs.ts";
import { type OfficeCliChild, type OfficeCliSpawnSpec } from "./office-cli-process.ts";
import { BotOfficeCliStore } from "./office-cli-store.ts";
export interface BotOfficeCliFeishuOptions {
    readonly bin: string;
    readonly appId: string;
    readonly appSecret: string;
}
export interface BotOfficeCliOptions {
    readonly feishu?: BotOfficeCliFeishuOptions;
    readonly wecom?: {
        readonly bin: string;
    };
    readonly spawn?: (spec: OfficeCliSpawnSpec) => OfficeCliChild;
}
export interface OfficeCliReadRequest {
    readonly connector: OfficeCliConnector;
    readonly service: OfficeCliService;
    readonly query?: string;
}
interface OfficeCliReadItem {
    readonly title: string;
    readonly url?: string;
    readonly excerpt: string;
}
export declare class BotOfficeCliConnections {
    #private;
    private readonly options;
    private readonly store;
    private readonly sandbox;
    private readonly assertAccess;
    private readonly now;
    constructor(options: BotOfficeCliOptions, store: BotOfficeCliStore, sandbox: BotSandboxFs, assertAccess: (session: BotAuthenticatedSession) => void, now: () => number);
    close(): void;
    advertised(): BotOfficeCliContext | undefined;
    granted(session: BotAuthenticatedSession, connector: OfficeCliConnector): readonly OfficeCliService[];
    request(session: BotAuthenticatedSession, request: BotOfficeCliConnectionRequest): Promise<BotOfficeCliConnectionResponse>;
    execute(session: BotAuthenticatedSession, request: OfficeCliReadRequest, signal: AbortSignal): Promise<readonly OfficeCliReadItem[]>;
    private view;
    private start;
    private startFeishu;
    private startWecom;
    private settle;
    private grant;
    private disconnect;
    private persist;
    private feishuLabel;
    private track;
    private finish;
    private authDir;
    private background;
    private run;
    private qr;
    private readQr;
    private bin;
    private env;
    private limit;
    private key;
    private owner;
}
export {};
