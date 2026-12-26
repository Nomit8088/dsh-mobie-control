import { platformParseData } from "./platform-data.js";
import { isPlatformAccountId, isPlatformBusinessOperationId, isPlatformSessionId, isPlatformShareTargetList, parsePlatformSigned, platformExact, platformInteger, } from "./platform.js";
export const CAP_PLATFORM_SESSION_ACCESS = 'session/access/v1';
export const SESSION_ACCESS_REVOKED_EVENT = 'session/access/revoked';
export const PLATFORM_SHARE_AUTHORIZATIONS_PATH = '/api/v1/bridge/share-authorizations';
export const PLATFORM_BRIDGE_SESSION_REPORTS_PATH = '/api/v1/bridge/reports';
export function parsePlatformSessionInventoryReport(value) {
    return platformParseData(value, v => platformExact(v, {
        policyRevision: revision,
        sessions: rows => Array.isArray(rows) && rows.length <= 100 && rows.every(row => platformExact(row, {
            sessionId: isPlatformSessionId,
            workspaceId: x => x === null || isPlatformSessionId(x),
            createdAt: x => x === null || platformInteger(x),
            status: x => x === 'unassigned' || x === 'unknown',
            aclRevision: x => row.status === 'unassigned' ? revision(x) : x === null,
        })) && new Set(rows.map(row => row.sessionId)).size === rows.length,
    }));
}
const revision = (v) => platformInteger(v) && v > 0;
export function parseSessionAccessView(value) {
    return platformParseData(value, v => platformExact(v, {
        sessionId: isPlatformSessionId, ownerAccountId: isPlatformAccountId, sharedWith: isPlatformShareTargetList,
        accessRevision: revision, canManageSharing: x => typeof x === 'boolean',
    }) && !v.sharedWith.includes(v.ownerAccountId));
}
export function parseSessionAccessSetArgs(value) {
    return platformParseData(value, v => platformExact(v, {
        sessionId: isPlatformSessionId, sharedWith: isPlatformShareTargetList,
        expectedRevision: revision, operationId: isPlatformBusinessOperationId,
    }));
}
export function parseSessionAccessRevokedFrame(value) {
    return platformParseData(value, v => platformExact(v, {
        t: x => x === SESSION_ACCESS_REVOKED_EVENT, sessionId: isPlatformSessionId,
    }));
}
export function parseSessionShareAuthorizationRequest(value) {
    return platformParseData(value, v => platformExact(v, {
        sessionId: isPlatformSessionId, sharedWithAccountIds: isPlatformShareTargetList,
        expectedAclRevision: revision, operationId: isPlatformBusinessOperationId,
        ownerLease: x => parsePlatformSigned(x)?.purpose === 'business-lease',
    }) && !v.sharedWithAccountIds.includes(v.ownerLease.payload.accountId));
}
export function parseSessionShareAuthorizationResponse(value) {
    return platformParseData(value, v => platformExact(v, {
        receipt: x => parsePlatformSigned(x)?.purpose === 'session-share-receipt',
    }));
}
