import { type HostPolicySnapshot, type PlatformErrorCode, type PlatformSigned, type PlatformVerifyContext, type Principal, type SessionAccessSetArgs, type SessionAccessView, type SessionShareAuthorizationRequest } from "@dsh-mobile/protocol";
import { type AuthoritySnapshot, type AuthorityStore } from "./platform-authority.ts";
import { type PlatformBusinessOperationResult, type PlatformSessionOperationRecord } from "./platform-session-state.ts";
export type { PlatformBusinessOperationResult } from "./platform-session-state.ts";
export type PlatformSessionAccess = SessionAccessView;
export interface PlatformSessionActor {
    principal: Principal;
    /** The consumer's full, current signed authorization and connection fence. */
    validate(): boolean;
    lease?: PlatformSigned<"business-lease">;
}
export interface PlatformSessionInventoryEntry {
    sessionId: string;
    workspaceId?: string | null;
    createdAt?: number | null;
}
export interface PlatformSessionCreationEvidence extends PlatformSessionInventoryEntry {
    kind: "host-record";
    operationId: string;
    hostId: string;
    creatorAccountId: string;
    requestDigest: string;
    sourceSessionId: string | null;
    provenance: "new" | "safe-empty-reuse";
    /** Host completed this operation and verified the persisted complete object. */
    completed: true;
    requestId?: string | null;
    messageId?: string | null;
    sequence?: number | null;
}
export interface PlatformSessionFence {
    root: string;
    completeInventory: boolean;
    allWritersFenced: boolean;
    watermark: string;
    sessions: readonly PlatformSessionInventoryEntry[];
    creationEvidence(intent: Readonly<PlatformSessionOperationRecord>, candidate: string | null): PlatformSessionCreationEvidence | null;
}
/** An explicit fixture adapter. Stock providers cannot establish this capability. */
export interface PlatformSessionTestAdapter {
    kind: "coordinated-test";
    root: string;
    /** Acquire synchronously. Hold every writer until the lease's synchronous, non-throwing release. */
    acquireCreationFence(): {
        scope: PlatformSessionFence;
        release(): void;
    };
}
export type PlatformShareReceiptVerification = Omit<PlatformVerifyContext, "audience" | "purpose">;
export interface PlatformSessionServiceOptions {
    authority: AuthorityStore;
    sessionRoot?: string;
    adapter?: PlatformSessionTestAdapter;
    now?: () => number;
    requestShareReceipt?: (input: SessionShareAuthorizationRequest) => Promise<unknown>;
    receiptVerification?: () => PlatformShareReceiptVerification | null;
    onRecipientRetired?: (sessionId: string, accountId: string) => void;
}
export interface PlatformSessionCatalogReport {
    policyRevision: number;
    sessions: {
        sessionId: string;
        workspaceId: string | null;
        createdAt: number | null;
        status: "unassigned" | "unknown";
        aclRevision: number | null;
    }[];
}
export declare class PlatformSessionError extends Error {
    readonly code: PlatformErrorCode;
    readonly operationId?: string;
    constructor(code: PlatformErrorCode, operationId?: string);
}
/** The host coalesces by session and request ID. Retain the ledger's host/account scope there too. */
export declare function platformSessionHostRequestId(principal: Principal, operationId: string): string;
export declare class PlatformSessionService {
    private readonly authority;
    private readonly root;
    private readonly rootDigest;
    private readonly now;
    private readonly options;
    private heldFence;
    private fenceActive;
    constructor(options: PlatformSessionServiceOptions);
    get coordinated(): boolean;
    assertCoordinated(fullInventory?: boolean): void;
    private state;
    private readState;
    private actorPolicy;
    private visible;
    private visibleForAccount;
    /** Use the same session visibility policy for accounts with vetted offline registrations. */
    pushAccess(policy: HostPolicySnapshot, sessionId: string, accountIds: readonly string[]): {
        aclRevision: number | null;
        accounts: Set<string>;
    } | null;
    view(actor: PlatformSessionActor, sessionId: string): PlatformSessionAccess | null;
    getAccess(actor: PlatformSessionActor, sessionId: string): PlatformSessionAccess;
    versionFor(actor: PlatformSessionActor, sessionId: string): string | null;
    /** Only the host's confirmed deletion set can retire live grants. The replay ledger survives. */
    retireDeletedSessions(sessionIds: readonly string[]): void;
    /** List fences track this account's effective visibility, avoiding unrelated retirement. */
    listRevision(actor: PlatformSessionActor): string;
    setAccess(actor: PlatformSessionActor, input: SessionAccessSetArgs, onFence?: (check: () => boolean) => void): Promise<PlatformSessionAccess>;
    private getOperation;
    private authorizeResult;
    operation(actor: PlatformSessionActor, operationId: string): PlatformBusinessOperationResult | null;
    private begin;
    private checkDispatch;
    create<Input, Result>(actor: PlatformSessionActor, args: {
        operationId: string;
        kind: "create" | "fork";
        sourceSessionId?: string;
        input: Input;
    }, invoke: (input: Input) => Promise<Result> | Result, identify?: (result: Result) => string | null, identifyError?: (error: unknown) => string | null): Promise<PlatformBusinessOperationResult>;
    /** Resolve the ORIGINAL operation only from the fixture's operation-bound durable host record. */
    reconcileCreation(actor: PlatformSessionActor, operationId: string): PlatformBusinessOperationResult;
    run<Input, Result>(actor: PlatformSessionActor, args: {
        operationId: string;
        action: string;
        sessionId: string;
        input: Input;
    }, invoke: (input: Input) => Promise<Result> | Result, settlement?: {
        error?: (error: unknown) => string | null;
        result?: (result: Result) => "committed" | "unknown";
    }): Promise<PlatformBusinessOperationResult>;
    /** Promote the original pending answer from exact, settled host evidence. */
    reconcileBusiness(actor: PlatformSessionActor, operationId: string, lookup: (original: {
        deviceId: string;
        bindingId: string;
        pendingId: string;
        kind: "approval" | "question";
        operationId: string;
        matchesPayload(payload: unknown): boolean;
    }) => {
        submitted: true;
        settleState: "settled";
    } | undefined): PlatformBusinessOperationResult | null;
    private recordHost;
    withInitialShared<T>(proposal: HostPolicySnapshot, operationId: string, commit: (update: (draft: AuthoritySnapshot) => void) => T): T;
    withConversion<T>(proposal: HostPolicySnapshot, operationId: string, commit: (update: (draft: AuthoritySnapshot) => void) => T): T;
    withOwnerAssignment<T>(input: {
        operationId: string;
        sessionId: string;
        ownerAccountId: string;
        expectedAclRevision: number;
        baseAppliedRevision: number;
        requestedBy: string;
    }, commit: (update: (draft: AuthoritySnapshot) => void) => T): T;
    reportUnassigned(): PlatformSessionCatalogReport;
    private assign;
    private reserved;
    private withFence;
    private inventory;
    private audit;
}
