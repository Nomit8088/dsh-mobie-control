import type { DshObserveRecord } from './bot-dsh.ts';
/** This contract covers creation and immediate readback only. No present, download or live file access. */
export declare function parseTextCreation(text: string): {
    workspace: string;
    instruction: string;
    name: string;
    line: string;
} | undefined;
export interface DshWorkSettlement {
    kind: 'text-created-and-checked';
    writeSeq: number;
    readSeq: number;
    proof: string;
}
export declare function isDshWorkSettlement(value: unknown): value is DshWorkSettlement;
/** Correlate two durable successful tool receipts inside the authenticated observation, without disclosing text or paths. */
export declare function textCreationProof(record: DshObserveRecord, instructionDigest: string, writeSeq: number, readSeq: number, digest: (value: string) => string): DshWorkSettlement;
