import { type PlatformSigned } from './platform.ts';
export declare const CAP_PLATFORM_SESSION_ACCESS: "session/access/v1";
export declare const SESSION_ACCESS_REVOKED_EVENT: "session/access/revoked";
export declare const PLATFORM_SHARE_AUTHORIZATIONS_PATH: "/api/v1/bridge/share-authorizations";
export declare const PLATFORM_BRIDGE_SESSION_REPORTS_PATH: "/api/v1/bridge/reports";
export type PlatformUnassignedSession = {
    sessionId: string;
    workspaceId: string | null;
    createdAt: number | null;
} & ({
    status: 'unassigned';
    aclRevision: number;
} | {
    status: 'unknown';
    aclRevision: null;
});
export interface PlatformSessionInventoryReport {
    policyRevision: number;
    sessions: PlatformUnassignedSession[];
}
export declare function parsePlatformSessionInventoryReport(value: unknown): PlatformSessionInventoryReport | null;
export interface SessionAccessView {
    sessionId: string;
    ownerAccountId: string;
    sharedWith: string[];
    accessRevision: number;
    canManageSharing: boolean;
}
export interface SessionAccessSetArgs {
    sessionId: string;
    sharedWith: string[];
    expectedRevision: number;
    operationId: string;
}
export interface SessionAccessRevokedFrame {
    t: typeof SESSION_ACCESS_REVOKED_EVENT;
    sessionId: string;
}
export interface SessionShareAuthorizationRequest {
    operationId: string;
    sessionId: string;
    expectedAclRevision: number;
    sharedWithAccountIds: string[];
    ownerLease: PlatformSigned<'business-lease'>;
}
export interface SessionShareAuthorizationResponse {
    receipt: PlatformSigned<'session-share-receipt'>;
}
export declare function parseSessionAccessView(value: unknown): SessionAccessView | null;
export declare function parseSessionAccessSetArgs(value: unknown): SessionAccessSetArgs | null;
export declare function parseSessionAccessRevokedFrame(value: unknown): SessionAccessRevokedFrame | null;
export declare function parseSessionShareAuthorizationRequest(value: unknown): SessionShareAuthorizationRequest | null;
export declare function parseSessionShareAuthorizationResponse(value: unknown): SessionShareAuthorizationResponse | null;
