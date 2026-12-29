/** Each method has its own capability. Only the authorized exclusive connection may negotiate these. */
export declare const WORKSPACE_MANAGEMENT_METHODS: readonly ["workspace/management/get", "workspace/reorder", "workspace/rename/checked", "workspace/remove/checked", "workspace/operation/status", "workspace/archive/preview", "workspace/archive/commit", "workspace/archive/status"];
export type WorkspaceManagementMethod = typeof WORKSPACE_MANAGEMENT_METHODS[number];
export declare function isWorkspaceManagementMethod(value: unknown): value is WorkspaceManagementMethod;
export declare const WORKSPACE_PROTECTION_REASONS: readonly ["access", "active", "pending", "unknown", "worktree", "pinned"];
export type WorkspaceProtectionReason = typeof WORKSPACE_PROTECTION_REASONS[number];
export declare const WORKSPACE_RECEIPT_PAGE_LIMIT = 50;
interface WorkspaceTarget {
    workspaceId: string;
}
interface WorkspaceOperation extends WorkspaceTarget {
    operationId: string;
}
export interface WorkspaceManagementMethodArgsMap {
    "workspace/management/get": WorkspaceTarget;
    "workspace/reorder": WorkspaceOperation & {
        orderRevision: string;
        beforeWorkspaceId?: string;
    };
    "workspace/rename/checked": WorkspaceOperation & {
        revision: string;
        title: string;
    };
    "workspace/remove/checked": WorkspaceOperation & {
        revision: string;
    };
    "workspace/operation/status": WorkspaceOperation;
    "workspace/archive/preview": WorkspaceTarget & {
        includePinned: boolean;
    };
    "workspace/archive/commit": WorkspaceOperation & {
        previewId: string;
        revision: string;
        includePinned: boolean;
    };
    "workspace/archive/status": WorkspaceOperation & {
        cursor?: string;
        limit?: number;
    };
}
export interface WorkspaceManagementValue extends WorkspaceTarget {
    title: string;
    workspaceIds: string[];
    revision: string;
    orderRevision: string;
    actions: {
        reorder: boolean;
        rename: boolean;
        remove: boolean;
        preview: boolean;
        archive: boolean;
    };
    removeImpact: {
        complete: boolean;
        total: number;
        unarchived: number;
        blockedBy: WorkspaceProtectionReason[];
    };
}
export interface WorkspaceArchivePreview extends WorkspaceTarget {
    includePinned: boolean;
    revision: string;
    complete: boolean;
    unarchived: number;
    eligible: number;
    skippedByReason: Partial<Record<WorkspaceProtectionReason, number>>;
    previewId?: string;
    expiresAt?: number;
}
export interface WorkspaceArchiveReceipt extends WorkspaceOperation {
    state: "accepted" | "running" | "needs_check" | "partial" | "completed";
    unarchivedAtPreview: number;
    counts: {
        archived: number;
        skipped: number;
        failed: number;
        unknown: number;
        remaining: number;
    };
    items: WorkspaceArchiveItem[];
    nextCursor?: string;
}
export interface WorkspaceArchiveItem {
    sessionId: string;
    result: keyof WorkspaceArchiveReceipt["counts"];
    reason?: WorkspaceProtectionReason | "changed" | "receipt_missing" | "failed" | "revoked";
}
type WorkspaceChange = WorkspaceOperation & {
    state: "completed";
} & ({
    action: "reorder";
    workspaceIds: string[];
    orderRevision: string;
} | {
    action: "rename";
    revision: string;
} | {
    action: "remove";
    removed: true;
});
export type WorkspaceOperationStatus = WorkspaceChange | (WorkspaceOperation & {
    action: WorkspaceChange["action"];
    state: "unknown" | "failed" | "running";
});
export interface WorkspaceManagementMethodValueMap {
    "workspace/management/get": WorkspaceManagementValue;
    "workspace/reorder": Extract<WorkspaceChange, {
        action: "reorder";
    }>;
    "workspace/rename/checked": Extract<WorkspaceChange, {
        action: "rename";
    }>;
    "workspace/remove/checked": Extract<WorkspaceChange, {
        action: "remove";
    }>;
    "workspace/operation/status": WorkspaceOperationStatus;
    "workspace/archive/preview": WorkspaceArchivePreview;
    "workspace/archive/commit": WorkspaceArchiveReceipt;
    "workspace/archive/status": WorkspaceArchiveReceipt;
}
export declare function isWorkspaceDisplayName(value: unknown): value is string;
export declare function isWorkspaceOperationId(value: unknown): value is string;
export declare function parseWorkspaceManagementArgs<M extends WorkspaceManagementMethod>(method: M, raw: unknown): WorkspaceManagementMethodArgsMap[M];
/** Supply the original request at the consumer boundary to reject replies for another target, intent or page. */
export declare function parseWorkspaceManagementValue<M extends WorkspaceManagementMethod>(method: M, raw: unknown, args?: WorkspaceManagementMethodArgsMap[M]): WorkspaceManagementMethodValueMap[M];
export {};
