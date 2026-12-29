import { type WorkspaceArchiveItem, type WorkspaceArchiveReceipt, type WorkspaceManagementMethodArgsMap, type WorkspaceOperationStatus } from "@dsh-mobile/protocol";
export type WorkspaceAction = WorkspaceOperationStatus["action"] | "archive";
export interface WorkspaceOperation {
    key: string;
    workspaceId: string;
    action: WorkspaceAction;
    digest: string;
    expected: string;
    outcome: string | null;
}
/** The key already contains the full authenticated scope. Never persist a title, path, grant or confirmation body. */
export declare class WorkspaceOperations {
    private readonly db;
    private readonly running;
    constructor(dir: string);
    close(): void;
    lookup(key: string): WorkspaceOperation | undefined;
    pending(workspaceId: string): boolean;
    /** Commit the complete original plan before touching the host. An interrupted batch is never resumed. */
    begin(op: WorkspaceOperation, items?: WorkspaceArchiveItem[]): void;
    finish(key: string): void;
    isRunning(key: string): boolean;
    record(key: string, status: WorkspaceOperationStatus): void;
    recordItem(key: string, item: WorkspaceArchiveItem, from: "unknown" | "remaining"): void;
    authorizedItems(key: string, canRead: (id: string) => boolean): string[];
    page(key: string, args: WorkspaceManagementMethodArgsMap["workspace/archive/status"], budget: number): WorkspaceArchiveReceipt;
}
