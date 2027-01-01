import { type DshConfigInspectFile } from './bot-dispatch-config.ts';
/** A query identifies the original dispatch. Only the host resolves its declarations. */
export interface DshOriginalFilesArgs {
    schemaVersion: 1;
    dispatchId: string;
    attemptId: string;
    sendRequestId: string;
    sessionId: string;
    runId: string;
    revision: number;
    instructionDigest: string;
    purpose: 'list' | 'duplicates' | 'records' | 'conclusion';
}
export interface DshOriginalFilesReply {
    request: DshOriginalFilesArgs;
    files: (DshConfigInspectFile & {
        version: string;
        bytes: number;
        sha256: string;
    })[];
    result: {
        kind: 'list';
    } | {
        kind: 'duplicates';
        rows: number;
        duplicates: number;
    } | {
        kind: 'records';
        scope: 'presented';
        count: 0;
    } | {
        kind: 'conclusion';
        digest: string;
    };
}
export declare function parseDshOriginalFilesArgs(value: unknown): DshOriginalFilesArgs | null;
export declare function isOriginalFileName(x: unknown): x is string;
export declare function parseDshOriginalFilesReply(value: unknown): DshOriginalFilesReply | null;
