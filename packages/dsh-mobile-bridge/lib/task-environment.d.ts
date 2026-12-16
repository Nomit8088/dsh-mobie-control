import { type EnvironmentPlan, type EnvironmentProbe } from '@dsh-mobile/protocol';
import type { EnvironmentChannel } from './platform-environments.ts';
import type { TaskAction } from './task-host.ts';
export interface TaskEnvironment {
    projectId: string;
    versionFamily: string;
    environmentRevision: number;
    policyRevision: number;
    identity: string;
    actions: TaskAction[];
    current(path: string): boolean;
    sessionReady(sessionId: string): Promise<boolean>;
}
export type TaskEnvironments = (accountId: string, workspaceId?: string) => Promise<Map<string, TaskEnvironment>>;
export interface TaskSessionQuery {
    observeSession(id: string, options: {
        signal: AbortSignal;
    }): Promise<Disposable & {
        header: {
            id: string;
            cwd?: string;
        };
        cursor: number;
        projections?: {
            values: {
                workingDirectory?: string | null;
            };
        };
    }>;
}
export interface TaskSessionState {
    state(request: {
        sessionId: string;
    }, signal: AbortSignal): Promise<{
        cursor: number;
        active: boolean;
        running: boolean;
        queue: readonly unknown[] | null;
        pendingInput: readonly unknown[];
    }>;
}
export declare function sessionReady(query: () => TaskSessionQuery | undefined, controller: TaskSessionState): (sessionId: string, path: string) => Promise<boolean>;
/** Publish only after the complete verified P2 sweep and its reports succeed. */
export declare function taskEnvironments(channel: EnvironmentChannel, refresh: (probe: (plan: EnvironmentPlan) => Promise<EnvironmentProbe>) => Promise<void>, file: string, pathFor: (id: string) => string | undefined, readyForSession: ReturnType<typeof sessionReady>): TaskEnvironments;
