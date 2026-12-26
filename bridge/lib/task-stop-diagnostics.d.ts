import type { DatabaseSync } from "node:sqlite";
/** Local host diagnostics only. No body, grant, path or session log is copied. */
export declare function installStopDiagnostics(db: DatabaseSync): void;
/** Called inside the tombstone transaction so a crash before inspecting the driver stays unknown. */
export declare function rememberStop(db: DatabaseSync, hostId: string, sessionId: string, cause: string, at: number, managed: boolean): void;
export declare function stopDiagnostics(db: DatabaseSync): {
    possiblyRunning: boolean;
    descendantsUnknown: boolean;
    releaseReady: boolean;
    released: boolean;
    commandId: string;
    requestId: string;
    taskId: string;
    hostId: string;
    sessionId: string;
    cause: string;
    firstAt: number;
    lastAt: number;
    attempts: number;
}[];
