import type { TaskEnvironment } from './task-environment.ts';
import type { TaskResourceInventory } from './task-resource-adapter.ts';
import type { TaskResourceClaim, TaskResourceClaims, TaskResourceProbe } from './task-resource-claims.ts';
/** Local, authenticated original command coordinates. Never accept a client-supplied proof. */
export interface ExecutionTarget {
    claim: TaskResourceClaim;
    hostId: string;
    commandId: string;
    workspaceId: string;
    sessionId: string;
    mapRevision: number;
    grantEpoch: number;
    policyRevision: number;
    environmentRevision: number;
    environmentIdentity: string;
}
/** Compose with the existing termination probe inside the ledger transaction, including after restart. */
export declare function executionResourceProbe(probe: TaskResourceProbe, inventory: TaskResourceInventory, original: (ownerRunId: string) => ExecutionTarget | undefined): TaskResourceProbe;
interface Boundary {
    target: ExecutionTarget;
    executorIdentity: string;
    readOnly: boolean;
    containsDescendants: boolean;
    active: boolean;
}
/** Establish only an inert boundary. No prompt, tool invocation, user data or process launch. */
export interface TaskIsolationAdapter {
    platform: NodeJS.Platform;
    mode: 'synthetic' | 'native';
    establish(target: ExecutionTarget): Boundary | undefined;
    observe(): Boundary | undefined;
}
export interface ExecutionPreflight {
    target: ExecutionTarget;
    action: string;
    tools: readonly string[];
    fileReferenceIds: readonly string[];
    pendingApproval: boolean;
    pendingQuestion: boolean;
    ledger: Pick<TaskResourceClaims, 'checkStart'>;
    inventory: TaskResourceInventory;
    environment: TaskEnvironment;
    /** Revalidate the principal, host, original request, lease, grant and trusted executor identity. */
    authorized(): {
        target: ExecutionTarget;
        executorIdentity: string;
    } | undefined;
}
export declare function taskIsolationCapability(platform?: NodeJS.Platform): "unsupported" | "unavailable";
type Decision = {
    state: 'unsupported' | 'unavailable' | 'simulated';
    reason: 'platform' | 'adapter' | 'policy' | 'authority' | 'workspace' | 'claim' | 'establishment' | 'lifecycle' | 'simulation';
    enforceableActions: readonly never[];
};
/** Diagnostic only. No native adapter is trusted by this build, including one claiming success. */
export declare function checkTaskExecution(input: ExecutionPreflight, adapter?: TaskIsolationAdapter): Promise<Decision>;
export {};
