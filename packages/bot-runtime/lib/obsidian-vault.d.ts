import { type ObsidianGitRemote, type ObsidianGitRunner } from "./obsidian-git.ts";
export { ObsidianVaultError } from "./obsidian-git.ts";
export type { ObsidianGitRemote, ObsidianGitRunner, ObsidianVaultErrorCode } from "./obsidian-git.ts";
export declare const DEFAULT_VAULT_BYTES: number;
export declare const DEFAULT_NOTE_BYTES: number;
export interface ObsidianVaultOptions {
    readonly dataDir: string;
    readonly maxVaultBytes?: number;
    readonly maxNoteBytes?: number;
    readonly gitBin?: string;
    /** Trusted fixture injection only. */
    readonly gitRunner?: ObsidianGitRunner;
    readonly check?: () => void;
}
export interface ObsidianVaultEntry {
    readonly path: string;
    readonly kind: "directory" | "file";
    readonly sizeBytes: number;
    readonly modifiedAt: number;
}
export interface ObsidianVaultListOptions {
    /** Optional vault-relative directory. */
    readonly prefix?: string;
    readonly limit?: number;
}
export interface ObsidianVaultNote extends Omit<ObsidianVaultEntry, "kind"> {
    readonly content: string;
}
export interface ObsidianVaultSearchResult {
    readonly path: string;
    readonly line: number;
    readonly snippet: string;
}
export interface ObsidianVaultWrite {
    readonly action: "create" | "replace" | "append";
    readonly path: string;
    readonly content: string;
    readonly notesSubdir?: string | null;
    readonly skillsSubdir?: string | null;
}
export type ObsidianVaultReceipt = {
    readonly status: "synced" | "pushed" | "unchanged";
    readonly commit: string;
    readonly path?: string;
} | {
    readonly status: "pending";
    readonly reason: "push-unconfirmed";
    readonly commit: string;
    readonly path?: string;
} | {
    readonly status: "conflict";
    readonly reason: "local-changes" | "pending-local" | "diverged" | "remote-changed";
    readonly commit: string;
    /** Vault-relative snapshot of the retained local edit. */
    readonly conflictPath?: string;
    /** Readable snapshot of the remote note when both versions were available. */
    readonly remotePath?: string;
};
/** Local engine. The owning service serializes operations per account and owns authorization. */
export declare class ObsidianVault {
    #private;
    constructor(options: ObsidianVaultOptions);
    test(accountId: string, remote: ObsidianGitRemote, signal?: AbortSignal): Promise<{
        status: "reachable";
    }>;
    remoteHead(accountId: string, remote: ObsidianGitRemote, signal?: AbortSignal): Promise<string>;
    clone(accountId: string, remote: ObsidianGitRemote, signal?: AbortSignal): Promise<ObsidianVaultReceipt>;
    sync(accountId: string, remote: ObsidianGitRemote, signal?: AbortSignal): Promise<ObsidianVaultReceipt>;
    /** Never reconcile unpublished edits, even if the remote happens to contain them. */
    syncReadOnly(accountId: string, remote: ObsidianGitRemote, signal?: AbortSignal): Promise<ObsidianVaultReceipt>;
    /** Assert the checkout is clean and published, and return the commit that it is at. */
    requirePublished(accountId: string, remote: ObsidianGitRemote, signal?: AbortSignal): Promise<string>;
    push(accountId: string, remote: ObsidianGitRemote, signal?: AbortSignal): Promise<ObsidianVaultReceipt>;
    writeNote(accountId: string, remote: ObsidianGitRemote, request: ObsidianVaultWrite, signal?: AbortSignal): Promise<ObsidianVaultReceipt>;
    list(accountId: string, options?: ObsidianVaultListOptions, signal?: AbortSignal): Promise<ObsidianVaultEntry[]>;
    listDirectory(accountId: string, prefix?: string, signal?: AbortSignal): Promise<ObsidianVaultEntry[]>;
    listSkillFiles(accountId: string, prefix: string, signal?: AbortSignal): Promise<ObsidianVaultEntry[]>;
    recent(accountId: string, options?: ObsidianVaultListOptions, signal?: AbortSignal): Promise<ObsidianVaultEntry[]>;
    read(accountId: string, path: string, signal?: AbortSignal): Promise<ObsidianVaultNote>;
    search(accountId: string, query: string, options?: ObsidianVaultListOptions, signal?: AbortSignal, matchPath?: boolean): Promise<ObsidianVaultSearchResult[]>;
    remove(accountId: string): Promise<void>;
}
