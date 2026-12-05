export interface CliSpawnSpec {
    readonly bin: string;
    readonly args: readonly string[];
    readonly cwd: string;
    readonly env: NodeJS.ProcessEnv;
    readonly stdinText?: string;
    readonly signal?: AbortSignal;
    readonly onOutput?: (chunk: string, stream: "stdout" | "stderr") => void;
}
export interface CliChildResult {
    readonly code: number;
    readonly stdout: string;
    readonly stderr: string;
    readonly truncated: boolean;
}
export interface CliChild {
    readonly done: Promise<CliChildResult>;
    kill(): void;
}
/** Spawn a pinned CLI binary with `shell: false`. Captures bounded stdout and stderr. */
export declare function spawnCli(spec: CliSpawnSpec): CliChild;
