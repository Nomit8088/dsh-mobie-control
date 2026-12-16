import { type BotTaskInputAttachmentWire } from "@dsh-mobile/protocol";
import type { TaskInputCommandAssociation, TaskInputStagingBinding } from "./task-input-staging.js";
type Query = Pick<TaskInputCommandAssociation, "taskId" | "commandId" | "requestId" | "bindingRevision">;
export declare const fingerprint: (value: unknown) => string;
export declare function scopeKey(b: TaskInputStagingBinding): string;
export declare function durableScope(b: TaskInputStagingBinding): boolean;
export interface InputEvidence {
    readonly evidence: "pending" | "associated";
    readonly recordedAt: number;
    readonly associatedAt: number | null;
    readonly cleanup: "held" | "blocked" | "released";
    readonly referenceId: string;
    readonly attachmentRef: string;
    readonly bytes: number;
    readonly digest: string;
}
export declare const attachmentKey: (a: BotTaskInputAttachmentWire) => string;
/** One exclusive directory owner. No hot receipt cache. Released final rows form the immutable archive. */
export declare class InputReceipts {
    private readonly pending;
    private readonly completed;
    private readonly db;
    private readonly instance;
    constructor(directory: string, pending: number, completed: number);
    close(): void;
    checkCapacity(slots: number): void;
    occupied(part: string): boolean;
    lookup(b: TaskInputStagingBinding, q: Query): (InputEvidence & {
        metadata: string;
    })[];
    reserve(b: TaskInputStagingBinding, q: Query, attachments: readonly BotTaskInputAttachmentWire[], parts: string[], now: number): void;
    associate(b: TaskInputStagingBinding, q: Query, now: number): void;
    cleanup(part: string, success: boolean): void;
    recovered(): void;
    revoke(accountId?: string): void;
}
export {};
