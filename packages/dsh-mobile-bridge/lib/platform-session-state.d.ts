import { type PlatformSigned, type Principal, type SessionAccess } from "@dsh-mobile/protocol";
export interface PlatformBusinessOperationResult {
    operationId: string;
    status: "intent" | "host_dispatched" | "host_recorded" | "committed" | "failed" | "unknown";
    sessionId: string | null;
    requestId: string | null;
    messageId: string | null;
    sequence: number | null;
    error: string | null;
}
export interface PlatformSessionOperationRecord extends PlatformBusinessOperationResult {
    action: string;
    actor: Principal;
    requestDigest: string;
    admittedPolicyRevision: number;
    sourceSessionId: string | null;
    sourceAccessVersion: string | null;
    /** Owner at admission for an existing object, or at durable creation for a new object. */
    ownerAccountId?: string | null;
    /** Actual downstream deduplication key for a dispatched send. */
    hostRequestId?: string;
    /** Pre-dispatch inventory retained while an original creation is unresolved. */
    preexistingSessions?: Record<string, true>;
    /** Lookup coordinate only. The submitted answer is represented by requestDigest. */
    pendingId?: string;
    at: number;
    updatedAt: number;
}
export interface PlatformSessionCatalogEntry {
    acl: SessionAccess;
    /** Only current grants are stored. A regrant always receives a new sequence. */
    grants: Record<string, number>;
    workspaceId: string | null;
    createdAt: number | null;
}
export interface PlatformSessionShareResult {
    operationId: string;
    requestDigest: string;
    actor: Principal;
    receipt: PlatformSigned<"session-share-receipt">;
    resultAcl: SessionAccess;
}
/** All members live in the exact same commit unit as the signed policy and audit. */
export interface PlatformSessionState {
    schemaVersion: 1;
    rootDigest: string;
    sequence: number;
    modeSequence: number;
    catalog: PlatformSessionCatalogEntry[];
    operations: PlatformSessionOperationRecord[];
    shares: PlatformSessionShareResult[];
    consumedShareNonces: string[];
    quarantine: {
        operationId: string;
        sessionId: string;
    }[];
}
export declare function newPlatformSessionState(rootDigest: string): PlatformSessionState;
export declare function sessionMetadataId(value: unknown): value is string;
export declare function sessionActionId(value: unknown): value is string;
export declare function isPendingAnswerAction(value: string): value is "approval/respond" | "question/respond";
/** Validate the whole D section on reload. Missing section is handled as a pre-D snapshot. */
export declare function validPlatformSessionState(value: unknown, hostId: string): value is PlatformSessionState;
export declare function samePlatformValue(left: unknown, right: unknown): boolean;
