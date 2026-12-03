import { type BotGoogleConnectionRequest, type BotGoogleConnectionResponse, type BotGoogleService } from "@dsh-mobile/protocol";
import type { BotAuthenticatedSession } from "./admission.ts";
import type { BotGoogleStore } from "./google-store.ts";
export interface BotGoogleOptions {
    readonly clientId: string;
    readonly clientSecret: string;
    readonly publicOrigin: string;
    readonly encryptionKey: Uint8Array;
    readonly fetch?: typeof fetch;
}
export type BotGoogleToolRequest = {
    readonly service: BotGoogleService;
} & ({
    readonly action: "search";
    readonly query: string;
} | {
    readonly action: "read";
    readonly id: string;
});
export declare class BotGoogleConnections {
    #private;
    private readonly options;
    private readonly store;
    private readonly platformId;
    private readonly platformOrigin;
    private readonly assertAccess;
    private readonly now;
    constructor(options: BotGoogleOptions, store: BotGoogleStore, platformId: string, platformOrigin: string, assertAccess: (session: BotAuthenticatedSession) => void, now: () => number);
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
    request(session: BotAuthenticatedSession, request: BotGoogleConnectionRequest): BotGoogleConnectionResponse;
    private start;
    private endAttempt;
    private checkAttempt;
    callback(params: URLSearchParams): Promise<boolean>;
    private restrictGrants;
    private tokenFields;
    availableServices(session: BotAuthenticatedSession): readonly BotGoogleService[];
    private granted;
    private refresh;
    private getRefresh;
    execute(session: BotAuthenticatedSession, request: BotGoogleToolRequest, signal: AbortSignal): Promise<import("./google-api.ts").GoogleItem[]>;
}
