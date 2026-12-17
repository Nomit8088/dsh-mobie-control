/** Local supervisor only. birth identifies the process object, never just its PID or a rounded ps timestamp. */
export interface TaskProcessIdentity {
    pid: number;
    birth: string;
    boot: string;
    boundary: string;
}
export interface TaskProcessObservation {
    challenge: string;
    claimId: string;
    identity: TaskProcessIdentity;
    root: 'alive' | 'exited' | 'unknown';
    descendants: number;
    pending: number;
    sealed: boolean;
    complete: boolean;
    timedOut: boolean;
}
/** Must independently read a retained handle and its closed membership domain. No production provider exists. */
export type TaskProcessObserver = (claimId: string, challenge: string) => TaskProcessObservation | undefined;
export declare function validProcessIdentity(value: TaskProcessIdentity): boolean;
export declare function observeProcessTree(observer: TaskProcessObserver | undefined, claimId: string, identity: TaskProcessIdentity): "unknown" | "executing" | "residual" | "releasable";
/** Diagnostic projection only. A Job Object does not enforce filesystem or credential isolation. */
export interface WindowsJobSnapshot {
    claimId: string;
    identity: TaskProcessIdentity;
    creationTime: string;
    assignedBeforeResume: boolean;
    limitFlags: number;
    waitResult: number;
    activeProcesses: number;
    querySucceeded: boolean;
    admissionsClosed: boolean;
    pending: number;
    timedOut: boolean;
}
export declare function diagnoseWindowsJob(claimId: string, identity: TaskProcessIdentity, snapshot: WindowsJobSnapshot): {
    readonly state: "unknown";
    readonly enforceableActions: readonly [];
} | {
    readonly state: "residual" | "empty";
    readonly enforceableActions: readonly [];
};
