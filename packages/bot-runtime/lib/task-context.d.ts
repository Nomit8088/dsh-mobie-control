import { z } from "zod";
export declare const taskId: z.ZodString;
export declare const taskAction: z.ZodEnum<{
    discuss: "discuss";
    inspect: "inspect";
    writeCode: "writeCode";
    test: "test";
    publishMR: "publishMR";
}>;
export type TaskAction = z.infer<typeof taskAction>;
export declare const scopeSchema: z.ZodObject<{
    platformId: z.ZodString;
    nodeId: z.ZodString;
    accountId: z.ZodString;
    botId: z.ZodString;
    spaceId: z.ZodString;
    threadId: z.ZodString;
    deviceEpoch: z.ZodNumber;
    deviceId: z.ZodString;
    accountEpoch: z.ZodNumber;
    nodeEpoch: z.ZodNumber;
    botGrantEpoch: z.ZodNumber;
}, z.core.$strict>;
export type TaskScope = z.infer<typeof scopeSchema>;
export declare const filterFields: {
    hostId: z.ZodOptional<z.ZodString>;
    projectId: z.ZodOptional<z.ZodString>;
    versionFamily: z.ZodOptional<z.ZodString>;
    workspaceId: z.ZodOptional<z.ZodString>;
    sessionId: z.ZodOptional<z.ZodString>;
};
export type TaskFilter = Partial<Record<keyof typeof filterFields, string>>;
export declare const candidateSchema: z.ZodObject<{
    hostId: z.ZodString;
    projectId: z.ZodString;
    versionFamily: z.ZodString;
    workspaceId: z.ZodString;
    sessionId: z.ZodOptional<z.ZodString>;
    title: z.ZodString;
    registered: z.ZodBoolean;
    archived: z.ZodBoolean;
    online: z.ZodBoolean;
    environmentRevision: z.ZodNumber;
    catalogRevision: z.ZodNumber;
    grantEpoch: z.ZodNumber;
    policyRevision: z.ZodNumber;
    switchRevision: z.ZodNumber;
    enforceableActions: z.ZodArray<z.ZodEnum<{
        discuss: "discuss";
        inspect: "inspect";
        writeCode: "writeCode";
        test: "test";
        publishMR: "publishMR";
    }>>;
    skillIds: z.ZodArray<z.ZodString>;
    connectorRevisions: z.ZodRecord<z.ZodString, z.ZodNumber>;
    skillDigest: z.ZodOptional<z.ZodString>;
    running: z.ZodOptional<z.ZodBoolean>;
    updatedAt: z.ZodOptional<z.ZodNumber>;
    expiresAt: z.ZodOptional<z.ZodNumber>;
}, z.core.$strip>;
export type TaskCandidate = z.infer<typeof candidateSchema>;
declare const messageSchema: z.ZodObject<{
    messageId: z.ZodString;
    threadId: z.ZodString;
    spaceId: z.ZodString;
    sourceRevision: z.ZodNumber;
    source: z.ZodEnum<{
        human: "human";
        bot: "bot";
        dsh: "dsh";
        external: "external";
    }>;
    text: z.ZodString;
    replyTo: z.ZodOptional<z.ZodString>;
    options: z.ZodOptional<z.ZodArray<z.ZodObject<{
        id: z.ZodString;
        text: z.ZodString;
    }, z.core.$strict>>>;
    selectedIds: z.ZodOptional<z.ZodArray<z.ZodString>>;
    items: z.ZodOptional<z.ZodArray<z.ZodObject<{
        id: z.ZodString;
        text: z.ZodString;
    }, z.core.$strict>>>;
    selectedItemId: z.ZodOptional<z.ZodString>;
    supersedes: z.ZodOptional<z.ZodString>;
    nonAnswer: z.ZodOptional<z.ZodLiteral<"restriction">>;
    deniedActions: z.ZodOptional<z.ZodArray<z.ZodEnum<{
        discuss: "discuss";
        inspect: "inspect";
        writeCode: "writeCode";
        test: "test";
        publishMR: "publishMR";
    }>>>;
    unavailable: z.ZodOptional<z.ZodBoolean>;
}, z.core.$strict>;
export type TaskMessage = z.infer<typeof messageSchema>;
export interface TaskSources {
    /** Synchronous fence for the authenticated private turn, device, bot settings and live policy. */
    assertAccess(): void;
    /** Exact persistent version, already filtered to the authenticated account, bot, thread and space. */
    readMessage(id: string): Promise<TaskMessage | null>;
    /** Synchronously check the full ordered evidence and refreshed target against current sources. Required for dispatch, binding adoption and status. */
    matchesSnapshot?(messages: readonly TaskMessage[], target: Readonly<TaskCandidate>): boolean;
    /** Complete authorized inventory, never just the first page. Empty on missing capability. */
    discover(filter: TaskFilter): Promise<readonly TaskCandidate[]>;
}
export declare const newId: (prefix: string) => string;
export declare const digest: (value: unknown) => string;
export declare function requireTask(ok: unknown, code?: "permission/denied" | "protocol/args-invalid" | "dsh/target-changed" | "turn/request-id-conflict" | "capability/unavailable"): asserts ok;
/** Resolve only durable source coordinates. Never infer a choice from the current display order. */
export declare function readSources(scope: TaskScope, ids: string[], sources: TaskSources): Promise<{
    messages: {
        messageId: string;
        threadId: string;
        spaceId: string;
        sourceRevision: number;
        source: "human" | "bot" | "dsh" | "external";
        text: string;
        replyTo?: string | undefined;
        options?: {
            id: string;
            text: string;
        }[] | undefined;
        selectedIds?: string[] | undefined;
        items?: {
            id: string;
            text: string;
        }[] | undefined;
        selectedItemId?: string | undefined;
        supersedes?: string | undefined;
        nonAnswer?: "restriction" | undefined;
        deniedActions?: ("discuss" | "inspect" | "writeCode" | "test" | "publishMR")[] | undefined;
        unavailable?: boolean | undefined;
    }[];
    refs: {
        textDigest: string;
        messageId: string;
        threadId: string;
        spaceId: string;
        sourceRevision: number;
        source: "human" | "bot" | "dsh" | "external";
        replyTo?: string | undefined;
        options?: {
            id: string;
            text: string;
        }[] | undefined;
        selectedIds?: string[] | undefined;
        items?: {
            id: string;
            text: string;
        }[] | undefined;
        selectedItemId?: string | undefined;
        supersedes?: string | undefined;
        nonAnswer?: "restriction" | undefined;
        deniedActions?: ("discuss" | "inspect" | "writeCode" | "test" | "publishMR")[] | undefined;
        unavailable?: boolean | undefined;
    }[];
    deniedActions: ("discuss" | "inspect" | "writeCode" | "test" | "publishMR")[];
    digest: string;
}>;
export declare function validateReplies(messages: TaskMessage[]): void;
export declare function readEvidence(scope: TaskScope, ids: string[], sources: TaskSources): Promise<{
    messages: {
        messageId: string;
        threadId: string;
        spaceId: string;
        sourceRevision: number;
        source: "human" | "bot" | "dsh" | "external";
        text: string;
        replyTo?: string | undefined;
        options?: {
            id: string;
            text: string;
        }[] | undefined;
        selectedIds?: string[] | undefined;
        items?: {
            id: string;
            text: string;
        }[] | undefined;
        selectedItemId?: string | undefined;
        supersedes?: string | undefined;
        nonAnswer?: "restriction" | undefined;
        deniedActions?: ("discuss" | "inspect" | "writeCode" | "test" | "publishMR")[] | undefined;
        unavailable?: boolean | undefined;
    }[];
    refs: {
        textDigest: string;
        messageId: string;
        threadId: string;
        spaceId: string;
        sourceRevision: number;
        source: "human" | "bot" | "dsh" | "external";
        replyTo?: string | undefined;
        options?: {
            id: string;
            text: string;
        }[] | undefined;
        selectedIds?: string[] | undefined;
        items?: {
            id: string;
            text: string;
        }[] | undefined;
        selectedItemId?: string | undefined;
        supersedes?: string | undefined;
        nonAnswer?: "restriction" | undefined;
        deniedActions?: ("discuss" | "inspect" | "writeCode" | "test" | "publishMR")[] | undefined;
        unavailable?: boolean | undefined;
    }[];
    deniedActions: ("discuss" | "inspect" | "writeCode" | "test" | "publishMR")[];
    digest: string;
}>;
export {};
