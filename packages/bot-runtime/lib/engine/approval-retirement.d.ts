import type { LibSQLStore } from "@mastra/libsql";
type Binding = {
    threadId: string;
    resourceId: string;
    runId: string;
    toolCallId: string;
    argsDigest: string;
};
export type Retirement = Binding & {
    messageId: string;
    created: number[];
};
/** Before SQLite takes ownership no external state may change. Failed preflight stays live. */
export declare function prepareRetirement(storage: LibSQLStore, binding: Binding): Promise<Retirement | undefined>;
/** Odd phases are durable intents, even phases prove absence. An unexplained disappearance is never success. */
export declare function retireApproval(storage: LibSQLStore, b: Retirement, phase: number, save: (phase: number) => void): Promise<void>;
export {};
