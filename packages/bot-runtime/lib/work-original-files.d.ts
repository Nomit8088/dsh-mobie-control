import { type DshOriginalFilesArgs } from '@dsh-mobile/protocol';
import { type StoredIntent } from './dispatch-config-ledger.ts';
type Version = {
    id: string;
    revision: number;
};
export interface OriginalFilesEvidence {
    fileDigest: string;
    digest: string;
    names: string[];
    target: Version;
    displayedFiles: Version[];
    files: (Version & {
        conclusion?: string;
    })[];
    report?: {
        targetId: string;
        revision: number;
        complete: true;
        duplicates: number;
    } | null;
    instruction: string;
}
/** Caller supplies the re-authorized original user dispatch, never coordinates from a model or phone. */
export declare function inspectOriginalFiles(intent: StoredIntent, request: {
    action: string;
    from?: number;
    ordinal?: number;
}, read: (args: DshOriginalFilesArgs) => Promise<unknown>): Promise<OriginalFilesEvidence | undefined>;
export {};
