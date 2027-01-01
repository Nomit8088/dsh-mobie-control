import { type BotWorkAccess, type BotWorkReadArgs } from "@dsh-mobile/protocol";
import type { BotActorScope } from "../types.ts";
import type { BotSendTurnInput } from "./types.ts";
import { type WorkTurn } from "../work-query.ts";
import { reads, type ConnectService, type ReadPreferences, type ServiceGrant } from "./read-services.ts";
import { type TurnTrace } from './turn-trace.ts';
export declare const DISCOVER = "bot_discover_capabilities";
type WorkGrant = {
    hostId: string;
    grantEpoch: number;
    actions: readonly string[];
};
type Snapshot = {
    access: BotWorkAccess;
    modelId: string;
    toolCalls: boolean;
    revision: number;
    /** Resolve against the original instruction before filtering grants. [] means no matching source. */
    only: readonly string[] | null;
    exclude: readonly string[];
    allowBusiness: boolean;
    work?: WorkGrant;
    workHosts?: readonly WorkGrant[];
    services: readonly ServiceGrant[];
};
/** Injected on a single authenticated turn. */
export interface ReadTrial {
    workTurn?: WorkTurn;
    /** Local source names (including unavailable choices) are selectors, never authority. */
    sources?: readonly Pick<ServiceGrant, 'serverId' | 'service' | 'label' | 'qualifier' | 'aliases'>[];
    commit?: () => void;
    watchGrants?: (check: () => void) => () => void;
    snapshot: (original: string) => Snapshot | null;
    readWork?: (requestId: string, hostId: string, query: BotWorkReadArgs, signal: AbortSignal) => Promise<unknown>;
    readService?: (serverId: string, action: typeof reads[number], query: string, signal: AbortSignal) => Promise<unknown>;
    connectService?: ConnectService;
    /** Trusted local resolution. Null blocks a missing dependency. Never accept these fields from the model. */
    planService?: (grant: ServiceGrant, action: typeof reads[number], query: string, prior: readonly {
        serverId: string;
        service?: string;
        action: string;
        text: string;
    }[]) => {
        version: string;
        freshness: string;
        concurrency?: 1 | 2;
        resource?: string;
        historical?: boolean;
    } | null;
    singleCall?: boolean;
}
export declare function permitsRead(original: string, instruction?: string): boolean;
export declare function readDirectory(adapter: ReadTrial, input: BotSendTurnInput, scope: BotActorScope, model: string, hosts: readonly {
    hostId: string;
    grantEpoch: number;
}[], signal: AbortSignal, now: () => number, reuse?: {
    cache: ReadPreferences;
    scope: string;
    check: () => void;
}, trace?: TurnTrace): {
    tools: {
        [x: string]: import("@mastra/core/tools").Tool<any, any, any, any, any, any, unknown>;
    };
    services: boolean;
    advance: () => {
        [x: string]: import("@mastra/core/tools").Tool<any, any, any, any, any, any, unknown>;
    };
    counts: {
        discoveries: number;
        businessCalls: number;
        inspections: number;
        serviceSources: number;
        serviceReads: number;
        serviceHistory: number;
        serviceEmpty: number;
        serviceFailures: number;
        serviceTimeouts: number;
        serviceMerged: number;
        serviceReused: number;
        serviceOpened: number;
        serviceClosed: number;
    };
    check: () => void;
    historyKey: readonly [string, number, number, number, readonly WorkGrant[], ("content" | "pending" | "status" | "blocker" | "errors" | "changes" | "artifact" | "readiness" | "recap")[], {
        actions: ("search" | "read")[];
        serverId: string;
        revision: number;
        authorizationVersion: string;
        label: string;
        qualifier: string;
        service?: string;
        definitionRevision?: number;
        aliases?: readonly string[];
        usage?: string;
    }[], any[] | null, any[]];
    settle(): Promise<void>;
    commit(): void;
    readonly serviceAnswer: boolean;
    label: (id: string) => "工作查询" | "服务查询" | "日历查询" | "邮件查询" | "文件查询" | "网页查询" | "电脑查询" | "业务查询" | "业务操作" | "电脑操作" | undefined;
    progressEvents: {
        toolName: string;
        toolCallId: string;
        at: number;
        phase: "started" | "completed" | "failed";
    }[];
    beginRead: (toolName: string, callId?: string) => (failed: boolean, hidden?: boolean) => void;
    readonly lostGrant: boolean;
    readonly done: boolean;
    idle(): string[];
    budget(bytes: number, verify: () => void): void;
    isWorkExcerpt(text: string): boolean;
    answer(draft: string | undefined, requireEvidence?: boolean): string;
    close(): Promise<void> | undefined;
} | undefined;
export {};
