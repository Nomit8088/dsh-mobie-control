import type { EnvironmentCheckName, EnvironmentConfig, EnvironmentProbe } from '@dsh-mobile/protocol';
type Check = EnvironmentProbe['checks'][number];
type Tool = 'git' | 'poetry' | 'uv' | 'task' | 'glab';
type Project = {
    root: string;
    repoKey: string;
    version: string;
    runtime: EnvironmentConfig['instance']['runtime'];
    workspaceIdentity?: string;
    python?: string;
    pythonVersion?: string;
    pythonArch?: string;
    pythonSha256?: string;
    worktreeRoot?: string;
    envFiles?: string[];
    dependencyPaths?: string[];
};
type Root = {
    path: string;
    identity: string;
};
export interface EnvironmentProbeOptions {
    roots: Record<string, Root>;
    projects: Record<string, Project>;
    pathFor: (workspaceId: string) => string | undefined;
    /** Local only. Capture metadata locations after confinement and before the second Git read. */
    watchGit?: (directory: string, branch: string) => void;
    now?: () => number;
    platform?: NodeJS.Platform;
    arch?: string;
    tools?: Partial<Record<Tool, string>>;
    /** Trusted, in-process observations only. Never sourced from JSON, task text or a repository. */
    check?: (name: EnvironmentCheckName, config: EnvironmentConfig) => Promise<Check['state']>;
}
export type EnvironmentLocalMapping = Pick<EnvironmentProbeOptions, 'roots' | 'projects'>;
/** Copy a bounded set of local keys. In particular, never expand services, commands or variables. */
export declare function parseEnvironmentMapping(value: unknown): EnvironmentLocalMapping | null;
/** Local enrollment only. The caller must not repin on a missing or replaced volume. */
export declare function environmentRootIdentity(path: string): Promise<string>;
export declare function environmentRepoKey(remote: string): string;
/** Reads a signed, already authorized target. No path in the signed plan can add a local root. */
export declare function probeEnvironment(config: EnvironmentConfig, options: EnvironmentProbeOptions): Promise<EnvironmentProbe>;
export {};
