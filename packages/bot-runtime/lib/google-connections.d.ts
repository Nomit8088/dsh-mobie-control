import { type BotAuthEpoch, type BotGoogleConnectionRequest, type BotGoogleConnectionResponse, type BotGoogleService } from "@dsh-mobile/protocol";
import type { BotSessionActor } from "./admission.ts";
import type { BotGoogleStore } from "./google-store.ts";
export interface BotGoogleOptions {
    readonly clientId: string;
    readonly clientSecret: string;
    readonly publicOrigin: string;
    readonly encryptionKey: Uint8Array;
    readonly fetch?: typeof fetch;
}
export type BotConnectorActor = Pick<BotSessionActor, "nodeId" | "botId" | "accountId"> & {
    readonly authEpoch: Pick<BotAuthEpoch, "account" | "node" | "botGrant">;
};
export interface BotConnectorExecutionOptions {
    readonly signal?: AbortSignal;
    readonly readOnlyOnly?: boolean;
}
export type BotGoogleToolRequest = {
    readonly action: "search";
    readonly service: BotGoogleService;
    readonly query: string;
} | {
    readonly action: "read";
    readonly service: BotGoogleService;
    readonly id: string;
} | {
    readonly action: "send" | "create_draft";
    readonly service: "gmail";
    readonly to: string;
    readonly subject: string;
    readonly body: string;
    readonly cc?: string;
    readonly bcc?: string;
    readonly threadId?: string;
    readonly inReplyTo?: string;
} | {
    readonly action: "create_event";
    readonly service: "calendar";
    readonly summary: string;
    readonly start: string;
    readonly end: string;
    readonly description?: string;
    readonly location?: string;
    readonly attendees?: readonly string[];
} | {
    readonly action: "update_event";
    readonly service: "calendar";
    readonly id: string;
    readonly summary?: string;
    readonly start?: string;
    readonly end?: string;
    readonly description?: string;
    readonly location?: string;
} | {
    readonly action: "delete_event";
    readonly service: "calendar";
    readonly id: string;
} | {
    readonly action: "create_file";
    readonly service: "drive";
    readonly name: string;
    readonly content: string;
    readonly mimeType?: string;
    readonly parentId?: string;
} | {
    readonly action: "update_file";
    readonly service: "drive";
    readonly id: string;
    readonly content: string;
    readonly mimeType?: string;
};
export declare class BotGoogleConnections {
    #private;
    private readonly options;
    private readonly store;
    private readonly platformId;
    private readonly platformOrigin;
    private readonly assertAccess;
    private readonly now;
    constructor(options: BotGoogleOptions, store: BotGoogleStore, platformId: string, platformOrigin: string, assertAccess: (session: BotSessionActor) => void, now: () => number);
    get hasActiveWork(): boolean;
    close(): void;
    private accountKey;
    private owner;
    private aad;
    private open;
    private save;
    private currentEpoch;
    private usable;
    private grantServices;
    private view;
    request(session: BotSessionActor, request: BotGoogleConnectionRequest): BotGoogleConnectionResponse;
    private start;
    private endAttempt;
    private checkAttempt;
    callback(params: URLSearchParams): Promise<boolean>;
    private restrictGrants;
    private tokenFields;
    turnVersion(actor: BotConnectorActor): (number | undefined)[];
    availableServices(session: BotSessionActor): readonly BotGoogleService[];
    availableServicesForActor(actor: BotConnectorActor, assertAccess: () => void): readonly BotGoogleService[];
    private granted;
    private refresh;
    private getRefresh;
    execute(session: BotSessionActor, request: BotGoogleToolRequest, signal: AbortSignal): Promise<import("./google-api.ts").GoogleItem[]>;
    executeForActor(actor: BotConnectorActor, input: BotGoogleToolRequest, assertAccess: () => void, options?: BotConnectorExecutionOptions): Promise<import("./google-api.ts").GoogleItem[]>;
}
