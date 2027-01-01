/** Optional private work lookup. Identity and source coordinates never come from query arguments. */
import { type BotContextV1 } from "./bot-contracts.ts";
import { type BotWorkPendingEntry } from './work-pending.ts';
export declare const BOT_CAP_WORK_LOOKUP = "bot/v1/work-lookup";
export declare const BOT_CAP_WORK_ENTRY = "bot/v1/work-entry";
export type BotWorkEntry = BotWorkPendingEntry | {
    kind: 'plan';
    threadId: string;
    goalId: string;
    itemId: string;
    revision: number;
} | {
    kind: 'session';
    hostId: string;
    sessionId: string;
};
export type BotWorkEntryArgs = {
    schemaVersion: 1;
    threadId: string;
    viewRef: string;
    entryRef: string;
};
export type BotWorkEntryResult = {
    schemaVersion: 1;
    entry: BotWorkEntry;
};
export declare const BOT_WORK_READ = "bot_work_read";
export declare const BOT_WORK_PAGE_BYTES: number;
declare const kinds: readonly ["blocker", "errors", "changes", "pending", "artifact", "content", "readiness", "recap"];
type Kind = typeof kinds[number];
type Scope = "current" | "visible";
type Period = {
    basis: "assigned" | "activity" | "finished";
} & ({
    day: string;
} | {
    fromDay: string;
    untilDay: string;
});
export interface BotWorkQuery {
    need: "status" | Kind;
    scope?: Scope;
    hint?: string;
    period?: Period;
    cursor?: string;
}
export type BotWorkReadArgs = BotWorkQuery & {
    targetRef?: string;
};
export type BotWorkContext = {
    timeZone: string;
} & ({
    viewRef?: never;
    ordinal?: never;
} | {
    viewRef: string;
    ordinal?: number;
});
type Origin = {
    schemaVersion: 1;
    requestId: string;
    threadId: string;
};
export type BotWorkLookupArgs = Origin & BotWorkContext & {
    query: BotWorkQuery;
};
export interface BotWorkItem {
    ref: string;
    label?: string;
    observedAt: number;
    evidence: string[];
    run?: "accepted" | "running" | "ended" | "failed" | "cancelled" | "interrupted" | "unknown";
    goal?: "complete" | "incomplete" | "unverified";
    artifact?: "declared" | "readable" | "unverified";
    facts?: {
        kind: Kind;
        text: string;
        evidence: string[];
    }[];
}
type Coverage = "complete" | "partial" | "unknown";
type Result<T> = {
    coverage: Coverage;
} & ({
    outcome: "found";
    items: T[];
    count?: number;
    nextCursor?: string;
} | {
    outcome: "choose";
    items: (T & {
        label: string;
    })[];
} | {
    outcome: "choose";
    prompt: string;
} | {
    outcome: "unavailable";
});
export type BotWorkReadResult = Result<BotWorkItem> | {
    outcome: "shown_in_app";
};
export type BotWorkVisibleResult = Result<BotWorkItem & {
    entryRef?: string;
}>;
export type BotWorkView = Origin & {
    seq: number;
    phase: "partial" | "final";
    viewRef: string;
} & BotWorkVisibleResult;
export type BotWorkViewFrame = {
    t: "bot/work/view";
} & (BotWorkView | (Origin & {
    seq: number;
    phase: "clear";
}));
export type BotWorkLookupResult = BotWorkView | {
    schemaVersion: 1;
    requestId: string;
    outcome: "needs_context";
};
/** Use with a validated accepted context and this connection's actual offer, before checking live grants. */
export declare function acceptsBotWork(offered: readonly string[], ctx: BotContextV1, scope?: Scope): boolean;
/** Local snapshots only. The authenticated owner supplies the live scope, never the RPC or model. */
export interface BotWorkAccess {
    context: BotContextV1;
    offered: readonly string[];
    threadId: string;
    connectionId: string;
    loginSessionId: string;
    spaceId: string | null;
    grantRevision: number;
    generation: number;
    allowed: boolean;
    scene: "managed-private" | "other";
}
export declare function checkBotWorkAccess(start: BotWorkAccess, live: BotWorkAccess | null, scope: Scope, now: number): "ok" | "offline" | "expired" | "permission/denied" | "capability/unavailable";
export declare function isBotWorkThread(v: unknown): v is string;
export declare function parseBotWorkReadArgs(raw: unknown): BotWorkReadArgs | null;
export declare function parseBotWorkContext(raw: unknown): BotWorkContext | null;
export declare function parseBotWorkLookupArgs(raw: unknown): BotWorkLookupArgs | null;
export declare function parseBotWorkEntryArgs(raw: unknown): BotWorkEntryArgs | null;
export declare function parseBotWorkEntryResult(raw: unknown): BotWorkEntryResult | null;
export declare function parseBotWorkReadResult(raw: unknown): BotWorkReadResult | null;
export declare function parseBotWorkVisibleResult(raw: unknown): BotWorkVisibleResult | null;
export declare function parseBotWorkLookupResult(raw: unknown): BotWorkLookupResult | null;
export declare function parseBotWorkViewFrame(raw: unknown): BotWorkViewFrame | null;
export {};
