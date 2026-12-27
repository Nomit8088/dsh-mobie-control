import { type ObsidianGitRemote } from "./obsidian-git.ts";
import { type ObsidianVaultListOptions, type ObsidianVaultOptions } from "./obsidian-vault.ts";
export interface KnowledgeGitOptions extends ObsidianVaultOptions {
    /** Trusted node binding, scoped to the account, Bot, space, library and connection. */
    readonly storageKey: string;
    readonly remote: ObsidianGitRemote;
    readonly notesSubdir?: string;
}
export declare function getKnowledgeGitRoot(options: KnowledgeGitOptions): string;
/** Internal provider only. The node owns authorization, destination pinning and freshness. */
export declare class KnowledgeGit {
    #private;
    forgetCredential(): void;
    constructor(options: KnowledgeGitOptions);
    remoteHead(signal: AbortSignal): Promise<string>;
    sync(signal?: AbortSignal): Promise<{
        status: "conflict";
        reason: "local-changes" | "pending-local" | "diverged";
        commit: string;
    } | {
        status: "synced" | "unchanged";
        commit: string;
        reason?: undefined;
    }>;
    /** Current published commit. Read-only: never fetches or changes the checkout. */
    currentCommit(signal?: AbortSignal): Promise<string>;
    read(path: string, signal?: AbortSignal): Promise<import("./obsidian-vault.ts").ObsidianVaultNote>;
    list(options?: ObsidianVaultListOptions, signal?: AbortSignal): Promise<import("./obsidian-vault.ts").ObsidianVaultEntry[]>;
    directory(prefix?: string, signal?: AbortSignal): Promise<import("./obsidian-vault.ts").ObsidianVaultEntry[]>;
    search(query: string, options?: ObsidianVaultListOptions, signal?: AbortSignal): Promise<import("./obsidian-vault.ts").ObsidianVaultSearchResult[]>;
    cleanup(signal?: AbortSignal): Promise<void>;
}
