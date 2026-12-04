export interface OfficeCliSpawnSpec {
    readonly bin: string;
    readonly args: readonly string[];
    readonly cwd: string;
    readonly env: NodeJS.ProcessEnv;
    readonly signal?: AbortSignal;
}
export interface OfficeCliChild {
    readonly done: Promise<{
        code: number;
        stdout: string;
    }>;
    kill(): void;
}
/** Spawn a pinned CLI with no shell. Stderr is discarded. Oversized stdout kills the process. */
export declare function spawnOfficeCli(spec: OfficeCliSpawnSpec): OfficeCliChild;
