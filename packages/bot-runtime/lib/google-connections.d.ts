import { type BotAuthEpoch, type BotConnectorTarget, type BotGoogleConnectionRequest, type BotGoogleConnectionResponse, type BotGoogleService } from "@dsh-mobile/protocol";
import type { BotSessionActor } from "./admission.ts";
import { type ConnectorAccessAdapter, type ConnectorAccessService, type ConnectorExecutionSnapshot, type ConnectorScene } from "./connector-access.ts";
import type { SpaceToolGate } from "./engine/space-tools.ts";
import { type GoogleCalendarEventMeta, type GoogleCalendarRange, type GoogleDriveFileMeta } from "./google-api.ts";
import type { BotGoogleStore } from "./google-store.ts";
export declare const GOOGLE_DEFAULT_TARGET: BotConnectorTarget;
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
    readonly scene?: ConnectorScene;
    readonly spaceGate?: SpaceToolGate;
    readonly resourceId?: string;
    readonly approvedSnapshot?: ConnectorExecutionSnapshot;
    /** Invoked synchronously right before the single outbound write request to atomically claim `running`. */
    readonly beforeOutbound?: () => void;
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
    readonly id?: string;
    readonly summary: string;
    readonly start: string;
    readonly end: string;
    readonly timeZone?: string;
    readonly description?: string;
    readonly location?: string;
    readonly attendees?: readonly string[];
    readonly sendUpdates?: "all" | "externalOnly" | "none";
} | {
    readonly action: "update_event";
    readonly service: "calendar";
    readonly id: string;
    readonly ifMatch?: string;
    readonly writeToken?: string;
    readonly summary?: string;
    readonly start?: string;
    readonly end?: string;
    readonly timeZone?: string;
    readonly description?: string;
    readonly location?: string;
    readonly attendees?: readonly string[];
    readonly sendUpdates?: "all" | "externalOnly" | "none";
} | {
    readonly action: "delete_event";
    readonly service: "calendar";
    readonly id: string;
    readonly ifMatch?: string;
    readonly sendUpdates?: "all" | "externalOnly" | "none";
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
    constructor(options: BotGoogleOptions, store: BotGoogleStore, platformId: string, platformOrigin: string, assertAccess: (session: BotSessionActor) => void, now: () => number, access?: ConnectorAccessService);
    bindAccess(access: ConnectorAccessService): void;
    private requireAccess;
    get hasActiveWork(): boolean;
    close(): void;
    private accountKey;
    private owner;
    private aad;
    private open;
    private save;
    private currentEpoch;
    private usable;
    createAccessAdapter(): ConnectorAccessAdapter;
    private view;
    request(session: BotSessionActor, request: BotGoogleConnectionRequest): BotGoogleConnectionResponse;
    private start;
    private endAttempt;
    private checkAttempt;
    callback(params: URLSearchParams): Promise<boolean>;
    private tokenFields;
    turnVersion(actor: BotConnectorActor): string[] | number[];
    serviceTurnVersion(actor: BotConnectorActor, service: BotGoogleService): string;
    availableServices(session: BotSessionActor, scene?: ConnectorScene, spaceGate?: SpaceToolGate): readonly BotGoogleService[];
    availableServicesForActor(actor: BotConnectorActor, assertAccess: () => void, scene?: ConnectorScene, spaceGate?: SpaceToolGate): readonly BotGoogleService[];
    availableActionsForActor(actor: BotConnectorActor, service: BotGoogleService, assertAccess: () => void, scene?: ConnectorScene, spaceGate?: SpaceToolGate): readonly string[];
    resolveSnapshotForActor(actor: BotConnectorActor, service: BotGoogleService, action: string, assertAccess: () => void, resourceId?: string, scene?: ConnectorScene, spaceGate?: SpaceToolGate, candidateResourceIds?: readonly string[]): ConnectorExecutionSnapshot;
    private refresh;
    private getRefresh;
    /** Pure-read metadata inspection used for approval previews & post-write reconciliation. */
    inspectCalendarEvent(actor: BotConnectorActor, eventId: string, assertAccess: () => void, options?: Pick<BotConnectorExecutionOptions, "signal" | "spaceGate" | "approvedSnapshot">): Promise<GoogleCalendarEventMeta | null>;
    /** Pure-read Drive metadata inspection for resource scope enforcement & update version checks. */
    inspectDriveFile(actor: BotConnectorActor, fileId: string, assertAccess: () => void, options?: Pick<BotConnectorExecutionOptions, "signal" | "spaceGate">): Promise<GoogleDriveFileMeta | null>;
    execute(session: BotSessionActor, request: BotGoogleToolRequest, signal: AbortSignal): Promise<import("./google-api.ts").GoogleItem[]>;
    executeForActor(actor: BotConnectorActor, input: BotGoogleToolRequest, assertAccess: () => void, options?: BotConnectorExecutionOptions & {
        range?: GoogleCalendarRange;
        requireComplete?: boolean;
    }): Promise<import("./google-api.ts").GoogleItem[]>;
}
