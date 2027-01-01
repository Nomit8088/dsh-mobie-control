import { type BotWorkContext, type BotWorkLookupArgs, type BotWorkLookupResult, type BotWorkReadArgs, type BotWorkReadResult, type BotWorkViewFrame } from '@dsh-mobile/protocol';
import { WorkReader, type Grants, type WorkRevision, type WorkSource, type WorkValidity } from './work-read.ts';
import type { ReadTrial } from './engine/read-directory.ts';
export declare const WORK_RECHECK = "\u6B64\u524D\u7684\u5DE5\u4F5C\u67E5\u8BC1\u9700\u8981\u91CD\u65B0\u6838\u5BF9\u539F\u8BB0\u5F55\u548C\u7248\u672C\u3002";
export declare function requiresWorkEvidence(original: string, context?: BotWorkContext): boolean;
/** The return text is constructed only from this turn's private proof table. */
export declare class WorkTurn {
    private readonly turn;
    readonly context?: BotWorkContext | undefined;
    private readonly instruction;
    private readonly focus?;
    private readonly restricted;
    private result?;
    private openedFile;
    private need;
    private readonly verified;
    private readonly seen;
    private readonly periods;
    private readonly pending;
    private tail?;
    private forRequester?;
    checkRecipient(previous: string): void;
    constructor(turn: ReturnType<WorkReader['begin']>, context?: BotWorkContext | undefined, instruction?: string, focus?: ((revision: WorkRevision, valid: WorkValidity) => void) | undefined, restricted?: boolean);
    get queue(): import("./engine/read-queue.ts").ReadQueue;
    configure(size: number, check: () => void): void;
    read(query: BotWorkReadArgs, signal: AbortSignal, started?: () => void): Promise<BotWorkReadResult | {
        readonly outcome: "unavailable";
        readonly coverage: "unknown";
    }>;
    private lookup;
    quick(signal: AbortSignal, started?: () => void): Promise<boolean>;
    answer(): string;
    proof(recovery?: boolean): WorkValidity | undefined;
    end(): void;
}
/** Owned by one authenticated socket and one active topic. No view is put in the turn event buffer. */
export declare class WorkConnection {
    readonly threadId: string;
    private readonly live;
    private readonly send;
    private readonly requests;
    readonly original?: import("./work-original.ts").OriginalWork | undefined;
    private readonly reader;
    private readonly answers;
    private readonly visible;
    private first?;
    private last?;
    private focus?;
    private needsSelection;
    constructor(threadId: string, live: () => Grants | null, sources: WorkSource[], now: () => number, send: (frame: BotWorkViewFrame) => boolean, requests?: Map<string, string>, original?: import("./work-original.ts").OriginalWork | undefined);
    private clear;
    close(): void;
    remember(messageId: string, text: string, turn: WorkTurn): void;
    restore(messageId: string): string;
    check(refresh?: boolean): boolean;
    used(id: string): boolean;
    entry(viewRef: string, entryRef: string, signal: AbortSignal): import("@dsh-mobile/protocol").BotWorkEntry | Promise<{
        kind: "dispatch";
        threadId: string;
        confirmId: string;
        revision: number;
    } | {
        kind: "preview";
        threadId: string;
        previewId: string;
        revision: number;
        originRef: string;
        originRevision: number;
    } | {
        kind: "workbench";
        hostId: string;
        sessionId: string;
        interactionKey: string;
    } | {
        kind: "plan";
        threadId: string;
        goalId: string;
        itemId: string;
        revision: number;
    } | {
        kind: "session";
        hostId: string;
        sessionId: string;
    }>;
    lookup(args: BotWorkLookupArgs, signal: AbortSignal, reply: (r: BotWorkLookupResult) => boolean): Promise<void>;
    trial(requestId: string, text: string, modelId: string, context?: BotWorkContext, services?: () => readonly import('./engine/read-services.ts').ServiceGrant[]): ReadTrial;
}
