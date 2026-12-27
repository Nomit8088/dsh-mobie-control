import { type ArchivedFilter, type MethodArgsMap, type MethodValueMap, type SessionSummary } from "@dsh-mobile/protocol";
import type { SessionListScope } from "./sessions.ts";
type SearchPage = MethodValueMap["session/search"];
type SearchRequest = MethodArgsMap["session/search"];
type SearchScope = SessionListScope & {
    fullAccess?: boolean;
};
type SearchFrame = {
    type: "matches";
    items: readonly {
        sessionId: string;
    }[];
} | {
    type: "done";
    hasMore: boolean;
    complete: boolean;
    available?: boolean;
};
declare const ARCHIVED: {
    readonly hide: "exclude";
    readonly show: "include";
    readonly only: "only";
};
export interface SessionSearchController {
    searchStream?(request: {
        query: string;
        archived: typeof ARCHIVED[ArchivedFilter];
        seen?: string[];
        continuation?: boolean;
    }, signal: AbortSignal): AsyncIterable<SearchFrame>;
}
export interface ScopedSessionSearch {
    capabilities(): {
        enabled: boolean;
    };
    stream(request: {
        query: string;
        includeSessionIds: string[];
        excludeSessionIds?: string[];
        origins: [null, "rewind"];
        requireCwd: true;
    }, options: {
        signal: AbortSignal;
        continuation: boolean;
    }): AsyncIterable<SearchFrame>;
}
/** RC1 search is stateless. Only a Bridge token can resume a particular authorized search. */
export declare class SessionSearch {
    private readonly cursors;
    private readonly pending;
    private readonly controller;
    private readonly resolveProvider;
    private readonly now;
    private readonly visible;
    constructor(controller: SessionSearchController, resolveProvider: (() => ScopedSessionSearch | undefined) | undefined, now: () => number, visible: (mode: ArchivedFilter, scope?: SessionListScope) => Promise<Map<string, SessionSummary>>);
    private provider;
    get available(): boolean;
    get scopedAvailable(): boolean;
    retire(connectionId?: string, sessionId?: string, keepCursors?: boolean): void;
    search(args: SearchRequest, scope: SearchScope | undefined, timeoutMs: number, budget: number): Promise<SearchPage>;
}
export {};
