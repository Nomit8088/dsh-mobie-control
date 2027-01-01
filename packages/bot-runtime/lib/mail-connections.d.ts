import { type BotConnectorTarget, type BotMailConnectionContext, type BotMailConnectionRequest, type BotMailConnectionResponse, type BotMailProvider } from "@dsh-mobile/protocol";
import type { BotSessionActor } from "./admission.ts";
import type { ConnectorAccessAdapter, ConnectorAccessService, ConnectorScene } from "./connector-access.ts";
import type { BotConnectorActor, BotConnectorExecutionOptions } from "./google-connections.ts";
import { type MailFolderInfo, type MailMessageDetail, type MailMessageSummary, type MailSendInput, type MailTlsConnector } from "./mail-client.ts";
import type { BotMailStore } from "./mail-store.ts";
export interface BotMailOptions {
    readonly encryptionKey: Uint8Array;
    readonly providers?: readonly BotMailProvider[];
    readonly connect?: MailTlsConnector;
    readonly timeoutMs?: number;
}
export type BotMailToolRequest = {
    readonly action: "list_folders";
    readonly provider: BotMailProvider;
} | {
    readonly action: "list";
    readonly provider: BotMailProvider;
    readonly folder?: string;
    readonly unreadOnly?: boolean;
    readonly limit?: number;
} | {
    readonly action: "search";
    readonly provider: BotMailProvider;
    readonly query: string;
    readonly folder?: string;
    readonly limit?: number;
} | {
    readonly action: "read";
    readonly provider: BotMailProvider;
    readonly uid: number;
    readonly folder?: string;
} | ({
    readonly action: "send";
    readonly provider: BotMailProvider;
} & MailSendInput) | ({
    readonly action: "create_draft";
    readonly provider: BotMailProvider;
} & MailSendInput) | {
    readonly action: "mark_read" | "mark_unread";
    readonly provider: BotMailProvider;
    readonly uid: number;
    readonly folder?: string;
    readonly expectedUidValidity?: number;
} | {
    readonly action: "delete";
    readonly provider: BotMailProvider;
    readonly uid: number;
    readonly folder?: string;
};
export declare const BOT_MAIL_READ_ONLY_ACTIONS: readonly ["list_folders", "list", "search", "read"];
export declare function isBotMailReadOnlyAction(action: BotMailToolRequest["action"]): boolean;
export type BotMailToolResult = {
    readonly action: "list_folders";
    readonly folders: readonly MailFolderInfo[];
} | {
    readonly action: "list" | "search";
    readonly messages: readonly MailMessageSummary[];
} | {
    readonly action: "read";
    readonly message: MailMessageDetail;
} | {
    readonly action: "send";
    readonly accepted: number;
    readonly to: string;
    readonly subject: string;
} | {
    readonly action: "create_draft";
    readonly folder: string;
    readonly subject: string;
} | {
    readonly action: "mark_read" | "mark_unread" | "delete";
    readonly uid: number;
    readonly ok: true;
};
export declare const QQ_MAIL_DEFAULT_TARGET: BotConnectorTarget;
export declare class BotMailConnections {
    #private;
    private readonly store;
    private readonly platformId;
    private readonly platformOrigin;
    private readonly assertAccess;
    private readonly now;
    constructor(options: BotMailOptions, store: BotMailStore, platformId: string, platformOrigin: string, assertAccess: (session: BotSessionActor) => void, now: () => number, access?: ConnectorAccessService);
    bindAccess(access: ConnectorAccessService): void;
    createAccessAdapter(): ConnectorAccessAdapter;
    advertised(): BotMailConnectionContext | undefined;
    isConfigured(provider: BotMailProvider): boolean;
    turnVersion(actor: BotConnectorActor): string | number;
    isAvailable(session: BotSessionActor, provider: BotMailProvider, scene?: ConnectorScene): boolean;
    isAvailableForActor(actor: BotConnectorActor, provider: BotMailProvider, assertAccess: () => void, scene?: ConnectorScene): boolean;
    availableActionsForActor(actor: BotConnectorActor, provider: BotMailProvider, assertAccess: () => void, scene?: ConnectorScene): readonly string[];
    resolveSnapshotForActor(actor: BotConnectorActor, provider: BotMailProvider, action: string, assertAccess: () => void, scene?: ConnectorScene): import("./connector-access.ts").ConnectorExecutionSnapshot;
    private isConnected;
    request(session: BotSessionActor, request: BotMailConnectionRequest): Promise<BotMailConnectionResponse>;
    execute(session: BotSessionActor, request: BotMailToolRequest, signal?: AbortSignal): Promise<BotMailToolResult>;
    executeForActor(actor: BotConnectorActor, input: BotMailToolRequest, assertAccess: () => void, options?: BotConnectorExecutionOptions & {
        requireComplete?: boolean;
        expectedUidValidity?: number;
    }): Promise<BotMailToolResult>;
    private connect;
    private test;
    private markReauthorize;
    private ensureProvider;
    private accountKey;
    private aad;
    private seal;
    private open;
    private loadAccounts;
    private saveAccounts;
    private toView;
}
