export type ObsidianVaultErrorCode = "aborted" | "already-exists" | "git-failed" | "git-unavailable" | "invalid-remote" | "invalid-path" | "invalid-note" | "not-connected" | "not-found" | "quota-exceeded" | "unsafe-vault" | "storage-failed" | "offline" | "authentication-failed";
export declare class ObsidianVaultError extends Error {
    readonly code: ObsidianVaultErrorCode;
    constructor(code: ObsidianVaultErrorCode);
}
/** Supplied by the service after the repository URL and IP pass its network policy. */
export interface ObsidianGitRemote {
    readonly url: string;
    readonly pinnedIp: string;
    readonly branch: string;
    /** Full Authorization value, such as `Basic …` or `Bearer …`. */
    readonly authorization?: string;
}
export declare function checkObsidianAbort(signal?: AbortSignal): void;
export declare function validateObsidianRemote(remote: ObsidianGitRemote): ObsidianGitRemote;
export interface ObsidianGitResult {
    readonly code: number;
    readonly stdout: Buffer;
}
export interface ObsidianGitProcess {
    readonly bin: string;
    readonly args: readonly string[];
    readonly cwd: string;
    readonly env: NodeJS.ProcessEnv;
    readonly signal?: AbortSignal;
}
/** Trusted injection for local smart HTTPS Git fixtures. */
export type ObsidianGitRunner = (command: ObsidianGitProcess) => Promise<ObsidianGitResult>;
export type ObsidianGitWorkerReply = ObsidianGitResult | "git-failed" | "git-unavailable" | "offline" | "authentication-failed";
export declare function classifyGitFailure(args: readonly string[], stderr: string): "offline" | "authentication-failed" | undefined;
export declare function hasObsidianGitWorker(): boolean;
export declare function runObsidianGitProcess(command: ObsidianGitProcess): Promise<ObsidianGitResult>;
export declare class ObsidianGit {
    #private;
    constructor(bin: string, runner: ObsidianGitRunner);
    run(cwd: string, args: readonly string[], signal?: AbortSignal, remote?: ObsidianGitRemote): Promise<ObsidianGitResult>;
    require(cwd: string, args: readonly string[], signal?: AbortSignal, remote?: ObsidianGitRemote): Promise<Buffer>;
}
