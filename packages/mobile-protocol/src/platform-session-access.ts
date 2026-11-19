import { platformParseData } from './platform-data.ts';
import {
  isPlatformAccountId, isPlatformBusinessOperationId, isPlatformSessionId, isPlatformShareTargetList,
  parsePlatformSigned, platformExact, platformInteger, type PlatformSigned,
} from './platform.ts';

export const CAP_PLATFORM_SESSION_ACCESS = 'session/access/v1' as const;
export const SESSION_ACCESS_REVOKED_EVENT = 'session/access/revoked' as const;
export const PLATFORM_SHARE_AUTHORIZATIONS_PATH = '/api/v1/bridge/share-authorizations' as const;

export const PLATFORM_BRIDGE_SESSION_REPORTS_PATH = '/api/v1/bridge/reports' as const;

export type PlatformUnassignedSession = { sessionId: string; workspaceId: string | null; createdAt: number | null }
  & ({ status: 'unassigned'; aclRevision: number } | { status: 'unknown'; aclRevision: null });

export interface PlatformSessionInventoryReport {
  policyRevision: number;
  sessions: PlatformUnassignedSession[];
}

export function parsePlatformSessionInventoryReport(value: unknown): PlatformSessionInventoryReport | null {
  return platformParseData<PlatformSessionInventoryReport>(value, v => platformExact(v, {
    policyRevision: revision,
    sessions: rows => Array.isArray(rows) && rows.length <= 100 && rows.every(row => platformExact(row, {
      sessionId: isPlatformSessionId,
      workspaceId: x => x === null || isPlatformSessionId(x),
      createdAt: x => x === null || platformInteger(x),
      status: x => x === 'unassigned' || x === 'unknown',
      aclRevision: x => (row as PlatformUnassignedSession).status === 'unassigned' ? revision(x) : x === null,
    })) && new Set((rows as PlatformUnassignedSession[]).map(row => row.sessionId)).size === rows.length,
  }));
}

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

const revision = (v: unknown) => platformInteger(v) && (v as number) > 0;

export function parseSessionAccessView(value: unknown): SessionAccessView | null {
  return platformParseData<SessionAccessView>(value, v => platformExact(v, {
    sessionId: isPlatformSessionId, ownerAccountId: isPlatformAccountId, sharedWith: isPlatformShareTargetList,
    accessRevision: revision, canManageSharing: x => typeof x === 'boolean',
  }) && !(v as SessionAccessView).sharedWith.includes((v as SessionAccessView).ownerAccountId));
}

export function parseSessionAccessSetArgs(value: unknown): SessionAccessSetArgs | null {
  return platformParseData<SessionAccessSetArgs>(value, v => platformExact(v, {
    sessionId: isPlatformSessionId, sharedWith: isPlatformShareTargetList,
    expectedRevision: revision, operationId: isPlatformBusinessOperationId,
  }));
}

export function parseSessionAccessRevokedFrame(value: unknown): SessionAccessRevokedFrame | null {
  return platformParseData<SessionAccessRevokedFrame>(value, v => platformExact(v, {
    t: x => x === SESSION_ACCESS_REVOKED_EVENT, sessionId: isPlatformSessionId,
  }));
}

export function parseSessionShareAuthorizationRequest(value: unknown): SessionShareAuthorizationRequest | null {
  return platformParseData<SessionShareAuthorizationRequest>(value, v => platformExact(v, {
    sessionId: isPlatformSessionId, sharedWithAccountIds: isPlatformShareTargetList,
    expectedAclRevision: revision, operationId: isPlatformBusinessOperationId,
    ownerLease: x => parsePlatformSigned(x)?.purpose === 'business-lease',
  }) && !(v as SessionShareAuthorizationRequest).sharedWithAccountIds.includes((v as SessionShareAuthorizationRequest).ownerLease.payload.accountId));
}

export function parseSessionShareAuthorizationResponse(value: unknown): SessionShareAuthorizationResponse | null {
  return platformParseData<SessionShareAuthorizationResponse>(value, v => platformExact(v, {
    receipt: x => parsePlatformSigned(x)?.purpose === 'session-share-receipt',
  }));
}
