import { type KnowledgeHostRequest } from "@dsh-mobile/protocol";
import type { KnowledgeRepository } from "./types.ts";
export declare class KnowledgeConflict extends Error {
}
export declare class StaleKnowledgeRef extends KnowledgeConflict {
}
type Change = Extract<KnowledgeHostRequest, {
    ref: string;
}>;
/** Dedicated clone only. Neither arbitrary refs, Git options nor working directories come from the peer. */
export declare class KnowledgeGit {
    private readonly binary;
    private readonly repo;
    private readonly ref;
    private readonly check;
    private readonly signal;
    constructor(repo: KnowledgeRepository, authorize: () => void);
    private run;
    private text;
    verify(): Promise<void>;
    local(): Promise<{
        commit: string;
        dirty: boolean;
    }>;
    remote(): Promise<string>;
    /** Missing remote objects cannot prove divergence. Status never fetches to fill a gap. */
    hasUnpublished(local: string, remote: string): Promise<boolean>;
    private checkPath;
    content(change: Change): Promise<Buffer<ArrayBuffer>>;
    /** Construct exactly one descendant without touching the user's index or staging any working-tree edits. */
    candidate(change: Change, bytes: Buffer, dataDir: string): Promise<string>;
    publish(base: string, commit: string): Promise<void>;
    fastForward(base: string, target: string, fetch: boolean): Promise<void>;
}
export {};
