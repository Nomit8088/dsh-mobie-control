type Owner = {
    accountId: string;
    botId: string;
    threadId: string;
    nodeId: string;
};
type Version = {
    id: string;
    revision: number;
};
type Action = 'deduplicate' | 'repair' | 'test' | 'continue' | 'redo' | 'copy';
type Condition = 'duplicates' | 'errors' | 'runErrors';
type Run = {
    requestId: string;
    attemptId: string;
    runId: string;
};
export type Proposal = Owner & {
    turnId: string;
    action: 'continue' | 'redo';
    targetId: string;
    revision: number;
    sessionId: string;
    config: string;
    limits: string[];
    expiresAt: number;
    grant: string;
};
export type Request = {
    action: Action | 'proposal' | 'preview' | 'plan' | 'clarify';
    limits: string[];
    label?: string;
    ordinal?: number;
    from?: number;
    question?: string;
    condition?: Condition;
};
type File = Version & {
    conclusion?: string;
};
export type Snapshot = Owner & {
    grant: string;
    allowed: readonly (Action | 'plan' | 'preview')[];
    target?: Version & {
        sessionId: string;
        label: string;
        config: string;
        terminal: boolean;
        run?: Run;
    };
    report?: {
        targetId: string;
        revision: number;
        complete: boolean;
        duplicates?: number;
        errors?: number;
        run?: Run & {
            sessionId: string;
            complete: boolean;
            errors: number;
        };
    } | null;
    proposals?: Proposal[];
    preview?: Version & {
        pending: boolean;
    };
    displayedPlan?: Version[];
    plan?: (Version & {
        accepted: boolean;
    })[];
    displayedFiles?: Version[];
    files?: File[];
};
export type Offer = {
    action: Action;
    targetId: string;
    revision: number;
    config: string;
    sessionId: string;
    text: string;
    limits: string[];
    files?: File[];
    proposal?: Proposal;
    condition?: Condition;
    report?: Snapshot['report'];
};
/** Server-side original business adapter. No RPC, tool, approval decision or execution capability. */
export interface WorkHandoff {
    prepare?(request: Request): Promise<WorkHandoff | undefined>;
    suggest?(label: string): string | undefined;
    running?(label: string): Promise<void>;
    listFiles?(): Promise<boolean>;
    inspect(request: Request): Snapshot | undefined;
    open(kind: 'plan' | 'preview', item: Version): void;
    present(turnId: string, offer: Offer, recheck: () => void): void | Promise<void>;
}
export declare function workRequest(original: string): Request | undefined;
export declare const clarifyContinuation = "\u8981\u7EE7\u7EED\u4FEE\u6539\u54EA\u9879\u5DF2\u5B8C\u6210\u7684\u5DE5\u4F5C\uFF1F\u8BF7\u5728\u539F\u4F1A\u8BDD\u6838\u5BF9\u6743\u9650\u5E76\u9009\u62E9\u8981\u4FEE\u6539\u7684\u7248\u672C\uFF0C\u5C1A\u672A\u6267\u884C\u3002";
export declare function clarifyProposal(reply: string | undefined, previous: string): string;
export declare function handoffWork(request: Request, owner: Owner, turnId: string, text: string, previous: string | undefined, source: WorkHandoff | undefined, now: () => number, priorAnswer?: string): Promise<string>;
export {};
