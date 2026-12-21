import { type EnvironmentSetupDelivery, type SetupApproval, type SetupHostState, type SetupJournalReport, type SetupReason, type SetupStepReceipt, type SetupToolName } from '@dsh-mobile/protocol';
/** Host facts behind a preview, as the executor needs them. Produced by the read-only preview. */
export interface SetupLocalFacts {
    rootPath: string;
    targetPath: string;
    venvPath: string;
    toolsPath: string;
    targetState: 'absent' | 'empty' | 'existing-repo' | 'non-empty' | 'indirect';
    tools: Partial<Record<SetupToolName, {
        path: string;
        source: 'host' | 'staged';
        version: string;
        sha256: string;
    }>>;
    interpreter?: {
        path: string;
        sha256: string;
        version: string;
        arch: string;
    };
    remote?: string;
    previewDigest: string;
    /** Identity of a pre-existing target directory as the preview saw it. */
    targetIdentity?: {
        dev: string;
        ino: string;
        birthtimeNs: string;
    };
    rootIdentity?: string;
    toolsDirExists?: boolean;
}
/** A directory this run created (`dir`), or the content it put into a pre-existing empty directory (`contents`). */
export interface SetupCreatedResource {
    path: string;
    kind: 'dir' | 'contents';
    dev: string;
    ino: string;
    birthtimeNs: string;
    /** Bounded tree summary at the end of the creating (or last modifying) step; `unbounded` above the limit. */
    tree: string;
    state: 'present' | 'removed' | 'kept';
}
export interface SetupJournalStep extends SetupStepReceipt {
    phase?: 'intent' | 'applied';
    resources: SetupCreatedResource[];
    /** A directory about to be created exclusively; adopted on recovery only if it exists and is still empty. */
    pending?: string[];
    /** Local only, survives an interrupted owner-authorized login attempt. */
    loginRequired?: boolean;
}
/** Approval binding. Policy revision is deliberately absent: routine policy renewal does not void an approval. */
export interface SetupJournalBinding {
    accountId: string;
    hostId: string;
    hostEpoch: number;
    grantEpoch: number;
    environmentRevision: number;
}
export interface SetupJournal {
    version: 1;
    runId: string;
    approvalId: string;
    recipeDigest: string;
    previewDigest: string;
    configDigest: string;
    binding: SetupJournalBinding;
    journalSeq: number;
    state: SetupHostState;
    reason?: SetupReason;
    updatedAt: number;
    rollbackTo?: 'rolled-back' | 'cancelled';
    /** Highest owner resume count consumed; a waiting run retries only for a larger one. */
    resumes?: number;
    /** Last writer, including after a normal lock release. Never projected to a receipt. */
    writer?: SetupLockOwner;
    /** Unsigned inputs for deriving the original resource set after restart. No execution envelope. */
    verification?: Pick<EnvironmentSetupDelivery, 'config' | 'request'> & {
        approval: SetupApproval;
    };
    local: SetupLocalFacts;
    /** Tool pins after the tools step: host paths or the copies this run staged. */
    resolved: Partial<Record<SetupToolName, {
        path: string;
        sha256: string;
    }>>;
    steps: SetupJournalStep[];
}
export declare const SETUP_TREE_LIMIT = 100000;
export declare function setupJournalPath(dir: string, runId: string): string;
/** Increments journalSeq, then temp file → fsync → rename → fsync directory. */
export declare function commitSetupJournal(dir: string, journal: SetupJournal): Promise<void>;
export declare function isSetupLocalFacts(l: unknown): l is SetupLocalFacts;
export declare function isSetupJournal(j: unknown): j is SetupJournal;
/** `null` when there is no journal; `corrupt` for anything unreadable, truncated or malformed. */
export declare function readSetupJournal(dir: string, runId: string): Promise<SetupJournal | null | 'corrupt'>;
/** Protocol fields only: no paths, identities, digests or tool versions. */
export declare function toJournalReport(j: SetupJournal): SetupJournalReport;
/** A report for a run that was refused before anything, including its journal, was written. */
export declare function syntheticSetupReport(state: SetupHostState, reason: SetupReason | undefined, at: number, first?: SetupStepReceipt['state'], rest?: SetupStepReceipt['state']): SetupJournalReport;
/** Total regular-file bytes a tree summary may read; above it the answer is `unbounded` (never provable). */
export declare const SETUP_TREE_BYTES_LIMIT: number;
/**
 * Relative path, type, size, mtime, ctime, inode and content fingerprint of every entry; directories carry
 * their inode and links their target. Hashing content makes an equal-length, same-mtime rewrite visible;
 * ctime and inode expose a replacement that kept the name. Never follows links.
 */
export declare function setupTreeDigest(root: string, exclude?: readonly string[], rollback?: 'dir' | 'contents'): Promise<string>;
export declare function setupIdentity(path: string): Promise<{
    dev: string;
    ino: string;
    birthtimeNs: string;
}>;
export interface SetupLockOwner {
    pid: number;
    generation: number;
    token: string;
}
/** Local positive evidence only. Production preview has no cross-process journal root. */
export declare function hasLocalSetupLock(): boolean;
/**
 * Generation lock holding `pid:token`. Returns null while another live owner holds it. Calls in one process
 * are serialized; across processes a dead owner's generation is superseded by an O_EXCL creator, never
 * renamed or deleted by a taker.
 */
export declare function lockSetupRun(dir: string, runId: string): Promise<(() => Promise<void>) | null>;
export declare function isSetupRunSealed(dir: string, runId: string): Promise<boolean>;
/** Every generation matters: even a lower owner could still have live descendants. */
export declare function setupLockSnapshot(dir: string, runId: string, underLock?: boolean): Promise<{
    owners: SetupLockOwner[];
    seal: string | undefined;
}>;
/** Called only inside the run lock, after the owner and all local evidence have been rechecked. */
export declare function appendSetupSeal(dir: string, runId: string, digest: string): Promise<void>;
