import { TaskJournal, type BindChannel, type BindProof, type TaskCommand, type TaskReceipt } from '@dsh-mobile/protocol/task-journal';
export type TaskAction = 'discuss' | 'inspect' | 'test' | 'writeCode' | 'publishMR';
export interface SkillIdentity {
    skillId: string;
    source: string;
    version: string;
    packageDigest: string;
    providerId: string;
    dependencyDigest: string;
    deliveryRevision: number;
    grantEpoch: number;
    entry: string;
}
export interface ExecutionPolicy {
    sessionId: string;
    requestId: string;
    grantId: string;
    scopeDigest: string;
    actions: readonly TaskAction[];
    denied: readonly TaskAction[];
    skills: readonly SkillIdentity[];
}
/** An adapter must attach the capability to the actual inbox object before scheduling it.
 * No adapter exists for ordinary controller.prompt: it cannot carry authenticated origin. */
export declare class TaskOrigin {
    private readonly bound;
    private readonly policy;
    private readonly recheck;
    constructor(policy: ExecutionPolicy, recheck: () => void);
    attach(inbox: object): void;
    private check;
    beforeExpansion(session: string, items: readonly object[], resolved: SkillIdentity): void;
    beforeEffect(session: string, items: readonly object[], action: TaskAction): void;
    child(session: string, items: readonly object[], actions: readonly TaskAction[]): TaskOrigin;
}
export interface HostCommandAdapter {
    authorize(command: TaskCommand, payload: unknown, actor?: Readonly<Record<string, unknown>>): void;
    bind(command: TaskCommand, requestId: string, payload: unknown, decide?: (outcome: 'busy' | 'unverified' | 'creating') => boolean): Promise<string | null>;
    canRefuse?(command: TaskCommand, requestId: string): boolean | Promise<boolean>;
    submit(command: TaskCommand, requestId: string, payload: unknown, recheck: () => void): Promise<{
        accepted: true;
        sessionId: string;
    } | {
        accepted: false;
        receipt: TaskReceipt;
    }>;
    evidence(command: TaskCommand, requestId: string): Promise<TaskReceipt | undefined>;
}
export declare class HostCommands<C extends BindChannel | undefined = undefined> {
    private readonly channel?;
    private readonly journal;
    private readonly host;
    constructor(journal: TaskJournal, host: HostCommandAdapter, channel?: C);
    run(command: TaskCommand, payload: unknown, statusOnly?: boolean, actor?: Readonly<Record<string, unknown>>): Promise<TaskReceipt | null | (C extends BindChannel ? BindProof : never)>;
}
import { type ContextManifest, type ContextPart } from '@dsh-mobile/protocol/task-journal';
/** One short-lived buffer per authorized manifest. No unverified bytes reach the adapter. */
export declare class HostContext {
    private readonly chunks;
    private readonly manifest;
    private readonly authorize;
    private readonly timer;
    private closed;
    constructor(manifest: ContextManifest, authorize: () => void, ttlMs: number);
    close(): void;
    put(part: ContextPart): {
        received: number;
        verified: boolean;
    };
    read(): unknown;
}
