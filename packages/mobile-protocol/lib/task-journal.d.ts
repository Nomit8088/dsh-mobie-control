import type { TaskRefusal } from './bot-tasks.ts';
import type { DatabaseSync } from 'node:sqlite';
export interface CommandKey {
    platformId: string;
    accountId: string;
    nodeId: string;
    botId: string;
    spaceId: string;
    hostId: string;
    taskId: string;
    commandId: string;
}
export interface TaskCommand extends CommandKey {
    kind: 'bind' | 'message';
    revision: number;
    payloadDigest: string;
}
export interface TaskReceipt {
    requestId: string;
    phase: 'unknown' | 'bound' | 'accepted' | 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
    refusal?: TaskRefusal;
    refusalDigest?: string;
    sessionId?: string;
    turnId?: string;
    sourceSeq?: number;
}
export declare const taskHash: (value: unknown) => string;
export declare function taskRefusal(c: TaskCommand, requestId: string, sessionId: string, sourceSeq: number, refusal: TaskRefusal): {
    refusalDigest: string;
    requestId: string;
    sessionId: string;
    phase: "cancelled";
    sourceSeq: number;
    refusal: TaskRefusal;
};
export declare function isTaskCommand(value: unknown): value is TaskCommand;
export declare function isTaskReceipt(command: TaskCommand, value: unknown): value is TaskReceipt;
export interface BindRefusalContext {
    command: TaskCommand;
    original: Pick<TaskCommand, 'taskId' | 'commandId'> & {
        requestId: string;
    };
    targetDigest: string;
    payload: {
        scope: Partial<CommandKey>;
        target: Record<string, unknown>;
        actions: readonly string[];
        grantId: string;
        contextId: string;
        contextDigest: string;
        expiresAt: number;
    };
    hostVersion?: 'task.bindRefusal/v1';
    nodeVersion?: 'task.bindRefusal/v1';
}
/** Host only, from a durable pending -> refused decision mutually exclusive with entering create. */
export declare function bindRefusalProof(ctx: BindRefusalContext, decision: {
    taskId: string;
    commandId: string;
    requestId: string;
    payloadDigest: string;
    targetDigest: string;
    stage: 'refused-before-create';
    sourceSeq: number;
    refusal: TaskRefusal;
}): {
    refusalDigest: string;
    taskId: string;
    commandId: string;
    requestId: string;
    sessionId: string;
    targetDigest: string;
    payloadDigest: string;
    phase: "cancelled";
    stage: "refused-before-create";
    sourceSeq: number;
    refusal: TaskRefusal;
} | null;
/** Compare authenticated replies with the original intent and all prior terminal observations.
 * The digest binds fields, it cannot attest to host behavior or authorize a retry. */
export declare function verifyBindRefusal(ctx: BindRefusalContext, reply: unknown, prior: readonly unknown[]): "unknown" | "refused";
export declare const BIND_REFUSAL_VERSION = "task.bindRefusal/v1";
export interface BindChannel {
    readonly authenticated: true;
    readonly hostVersion: typeof BIND_REFUSAL_VERSION;
    readonly nodeVersion: typeof BIND_REFUSAL_VERSION;
}
export declare function negotiatedBind(channel?: BindChannel): channel is BindChannel;
declare function makeProof(c: TaskCommand, requestId: string, targetDigest: string, sourceSeq: number, refusal: TaskRefusal): {
    refusalDigest: string;
    taskId: string;
    commandId: string;
    requestId: string;
    sessionId: string;
    targetDigest: string;
    payloadDigest: string;
    phase: "cancelled";
    stage: "refused-before-create";
    sourceSeq: number;
    refusal: TaskRefusal;
};
export type BindProof = ReturnType<typeof makeProof>;
/** Wire integrity only. The consumer must also verify the local intent and prior decisions. */
export declare function isBindCandidate(c: TaskCommand, value: unknown, channel?: BindChannel): value is BindProof;
type BindIntent = {
    channel: BindChannel;
    payload: unknown;
    side: 'host' | 'node';
};
/** Only digests and immutable coordinates survive. The host never needs to reload a lease or message. */
declare class BindDecisions {
    private readonly fresh;
    private readonly db;
    constructor(db: DatabaseSync);
    pending(c: TaskCommand, id: string, intent: BindIntent): void;
    private read;
    private change;
    decide(c: TaskCommand, id: string, outcome: TaskRefusal | 'creating'): outcome is "creating";
    proof(c: TaskCommand, id: string, channel?: BindChannel): BindProof | null;
    observe(c: TaskCommand, id: string, payload: unknown, channel: BindChannel | undefined, reply: unknown): {
        refusalDigest: string;
        taskId: string;
        commandId: string;
        requestId: string;
        sessionId: string;
        targetDigest: string;
        payloadDigest: string;
        phase: "cancelled";
        stage: "refused-before-create";
        sourceSeq: number;
        refusal: TaskRefusal;
    } | undefined;
    beforeBound(c: TaskCommand, id: string): void;
}
/** A newly inserted intent is the only token to attempt an external effect. A crash consumes it too. */
export declare class TaskJournal {
    readonly bindDecisions: BindDecisions;
    private readonly db;
    constructor(db: DatabaseSync);
    private readRow;
    status(c: TaskCommand): TaskReceipt | undefined;
    begin(c: TaskCommand, check?: () => void, bind?: BindIntent): {
        fresh: boolean;
        receipt: TaskReceipt;
    };
    record(c: TaskCommand, next: TaskReceipt): TaskReceipt;
}
/** Bytes in one context part before base64url encoding. */
export declare const TASK_CONTEXT_PART_BYTES: number;
/** platformCanonicalJson refuses values above PLATFORM_MAX_SIGNED_BYTES, so no task payload can be larger.
 * Node splitting, host buffers and Bridge quotas all derive from this one limit. */
export declare const TASK_CONTEXT_MAX_BYTES = 1048576;
export declare const TASK_CONTEXT_MAX_PARTS: number;
export interface ContextManifest {
    taskId: string;
    contextId: string;
    digest: string;
    partCount: number;
}
export interface ContextPart extends ContextManifest {
    partIndex: number;
    partDigest: string;
    data: string;
}
/** The digest covers the exact canonical payload (including scope and evidence digest). */
export declare function contextParts(taskId: string, contextId: string, payload: unknown): {
    manifest: {
        taskId: string;
        contextId: string;
        digest: string;
        partCount: number;
    };
    parts: {
        partIndex: number;
        partDigest: string;
        data: string;
        taskId: string;
        contextId: string;
        digest: string;
        partCount: number;
    }[];
};
export {};
