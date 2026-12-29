import { type WorkspaceArchivePreview, type WorkspaceManagementMethod, type WorkspaceManagementValue, type WorkspaceOperationStatus } from "@dsh-mobile/protocol";
import { type WorkspaceAction } from "./workspace-operations.ts";
type Change = {
    workspaceId: string;
    requestId: string;
} & ({
    action: "reorder";
    beforeWorkspaceId?: string;
} | {
    action: "rename";
    title: string;
} | {
    action: "remove";
} | {
    action: "archive";
    sessionId: string;
    includePinned: boolean;
});
interface Receipt {
    requestId: string;
    state: "committed" | "changed" | "failed" | "unknown";
    workspaceIds?: string[];
}
/** Optional in-process contract. Stock RC1 has none of these guarantees. No fallback to unconditional controller verbs.
 * The provider owns the durable registry queue and all activity, pending and worktree admission gates. It must run
 * check inside that boundary, abort on throw, and durably associate the result with requestId. Archive never stops
 * work or reclaims a checkout. Remove only unregisters the workspace and its default environment.
 */
export interface CheckedWorkspaceManagementV1 {
    actions: readonly WorkspaceAction[];
    inspect(workspaceId: string): {
        complete: boolean;
        members: readonly {
            sessionId: string;
            revision: string;
            active: boolean;
            pending: boolean;
            unknown: boolean;
            worktree: boolean;
        }[];
    };
    commit(change: Change, check: () => void): Promise<Receipt>;
    status(requestId: string): Promise<Receipt | undefined>;
}
interface Host {
    get(name: string): unknown;
    waterfall?(name: "workspace/session-activity", request: {
        sessionId: string;
    }, next: () => Promise<unknown[]>): Promise<unknown[]>;
}
interface Scope {
    owner: string;
    authorize(): void;
    canRead(sessionId: string): boolean;
    negotiated: readonly string[];
    now(): number;
    budget: number;
}
export declare function workspaceMethods(host: Host, negotiated?: readonly string[]): WorkspaceManagementMethod[];
/** A complete, synchronous controller snapshot is required to assert safety. RC1 only exposes indexed members and
 * an optional activity waterfall. Positive evidence from those services is useful even on a read-only host. */
export declare class WorkspaceManagement {
    private readonly host;
    private readonly pending;
    private readonly dir;
    private operations?;
    private readonly previews;
    constructor(host: Host, dir: string, pending: () => Set<string>);
    private get ledger();
    close(): void;
    private view;
    private hasLiveWorktree;
    private inspect;
    private management;
    private preview;
    private dispatch;
    private lookup;
    private outcome;
    private status;
    private change;
    private settleItem;
    private archive;
    private archiveStatus;
    request(method: WorkspaceManagementMethod, raw: unknown, scope: Scope): Promise<WorkspaceOperationStatus | import("@dsh-mobile/protocol").WorkspaceArchiveReceipt | WorkspaceManagementValue | WorkspaceArchivePreview>;
}
export {};
