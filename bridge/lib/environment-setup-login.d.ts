export interface SetupLoginScope {
    accountId: string;
    hostId: string;
    hostEpoch: number;
    grantEpoch: number;
    runId: string;
    approvalId: string;
    recipeDigest: string;
    previewDigest: string;
    resume: number;
    stepId: 'repository' | 'dependencies';
    purpose: 'git' | 'uv' | 'poetry';
    source: string;
    toolDigest: string;
    commandDigest: string;
}
/** In-process host service only. Authenticate a fresh local owner gesture, never a wire identity.
 * Only attest immutable pinned helpers which consume stdin before spawning children and never forward it.
 * use performs the exact scoped access locally. Neither operation returns credentials. */
export interface SetupLoginProvider {
    supports(purpose: SetupLoginScope['purpose'], toolDigest: string): boolean;
    /** The host must guarantee substitution is impossible through launch and no descendants
     * can outlive the helper, including on cancellation or SIGKILL. Otherwise return false. */
    immutableHelper(path: string, digest: string): boolean;
    login(scope: Readonly<SetupLoginScope>, signal: AbortSignal): Promise<{
        role: 'owner';
        accountId: string;
        hostId: string;
    } | null>;
    use(scope: Readonly<SetupLoginScope>, signal: AbortSignal): Promise<boolean>;
}
export interface SetupLoginOptions {
    provider: SetupLoginProvider;
    indexUrl?: string;
    ttlMs?: number;
}
export interface SetupLoginGuard {
    live(): Promise<boolean>;
    signal?: AbortSignal;
}
export declare function setupCommandDigest(file: string, args: string[], cwd: string, toolDigest: string): string;
/** One reservation per run. Nothing is serialized to disk, argv, environment or reports. */
export declare class SetupLoginBroker {
    #private;
    constructor(options: SetupLoginOptions);
    get indexUrl(): string | undefined;
    immutableHelper(path: string, digest: string): boolean;
    revoke(runId: string): void;
    ready(scope: SetupLoginScope): boolean;
    begin(input: SetupLoginScope, guard: SetupLoginGuard): Promise<boolean>;
    run(scope: SetupLoginScope, guard: SetupLoginGuard, launch: (input: string, signal: AbortSignal) => Promise<boolean>): Promise<boolean>;
}
