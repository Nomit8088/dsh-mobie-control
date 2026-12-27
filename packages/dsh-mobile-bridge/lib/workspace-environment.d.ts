import type { WorkspaceRegistryLike } from "./workspaces.ts";
export interface LocalEnvironment {
    readonly workspaceId?: string;
    readonly environmentId?: string;
    readonly hostId: "local";
    readonly path: string;
    readonly identity: string;
}
export interface EnvironmentHost {
    get(name: string): unknown;
}
/** A stored environment resource is already a physical directory. Never follow a replacement link. */
export declare function directoryIdentity(path: string): string | undefined;
/** The default environment determines the start of a new Session, never the location of an existing one. */
export declare function localWorkspaceEnvironment(registry: WorkspaceRegistryLike | undefined, workspaceId: string): LocalEnvironment | undefined;
/** Host-only projections have no wire value. Read their registered state at the same cut as the directory. */
export declare function localSessionEnvironment(registry: WorkspaceRegistryLike | undefined, sessionId: string, source: unknown, host: EnvironmentHost | undefined): LocalEnvironment | undefined;
export declare function captureSessionEnvironment(registry: WorkspaceRegistryLike | undefined, sessionId: string, host: EnvironmentHost | undefined): Promise<LocalEnvironment>;
/** Recheck the final synchronous gate. Reacquire cold observations across asynchronous work. */
export declare function environmentCurrent(registry: WorkspaceRegistryLike | undefined, sessionId: string, expected: LocalEnvironment, host: EnvironmentHost | undefined): boolean;
/** Only for a chain already authorized by the subagent catalog, from the root's child to the recipient. */
export declare function captureSubagentEnvironment(host: EnvironmentHost, rootId: string, children: readonly string[]): Promise<() => boolean>;
