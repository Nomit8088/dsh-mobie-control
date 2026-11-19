import {
  isPlatformAccountId, isPlatformBusinessOperationId, isPlatformSessionId, parsePlatformSigned,
  parsePrincipal, parseSessionAccess, platformCanonicalJson, type PlatformSigned, type Principal, type SessionAccess,
} from "@dsh-mobile/protocol";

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
  quarantine: { operationId: string; sessionId: string }[];
}

export function newPlatformSessionState(rootDigest: string): PlatformSessionState {
  return { schemaVersion: 1, rootDigest, sequence: 0, modeSequence: 0, catalog: [], operations: [], shares: [], consumedShareNonces: [], quarantine: [] };
}

function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function nonnegative(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function sessionMetadataId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_:.@-]{1,128}$/.test(value);
}

export function sessionActionId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_./:-]{1,128}$/.test(value);
}

export function isPendingAnswerAction(value: string): value is "approval/respond" | "question/respond" {
  return value === "approval/respond" || value === "question/respond";
}

function isDigest(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

/** Validate the whole D section on reload. Missing section is handled as a pre-D snapshot. */
export function validPlatformSessionState(value: unknown, hostId: string): value is PlatformSessionState {
  if (!exact(value, ["schemaVersion", "rootDigest", "sequence", "modeSequence", "catalog", "operations", "shares", "consumedShareNonces", "quarantine"])) return false;
  if (value.schemaVersion !== 1 || !isDigest(value.rootDigest) || !nonnegative(value.sequence) || !nonnegative(value.modeSequence) || value.modeSequence > value.sequence
    || !Array.isArray(value.catalog) || !Array.isArray(value.operations) || !Array.isArray(value.shares)
    || !Array.isArray(value.consumedShareNonces) || !Array.isArray(value.quarantine)) return false;
  const state = value as unknown as PlatformSessionState;
  const sessionIds = new Set<string>();
  for (const row of state.catalog) {
    if (!exact(row, ["acl", "grants", "workspaceId", "createdAt"])) return false;
    const acl = parseSessionAccess(row.acl);
    if (!acl || acl.hostId !== hostId || sessionIds.has(acl.sessionId)
      || (acl.ownerAccountId === null && acl.sharedWithAccountIds.length !== 0)
      || (row.workspaceId !== null && !sessionMetadataId(row.workspaceId))
      || (row.createdAt !== null && !nonnegative(row.createdAt))) return false;
    const grants = acl.ownerAccountId ? [acl.ownerAccountId, ...acl.sharedWithAccountIds] : [];
    if (!exact(row.grants, grants) || !Object.values(row.grants).every((entry) => nonnegative(entry) && entry > 0 && entry <= state.sequence)) return false;
    sessionIds.add(acl.sessionId);
  }
  const operations = new Set<string>();
  const scopedId = (accountId: string, operationId: string) => `${accountId}:${operationId}`;
  for (const row of state.operations) {
    const optional = ["pendingId", "ownerAccountId", "hostRequestId", "preexistingSessions"].filter((key) => row && Object.hasOwn(row, key));
    if (!exact(row, ["operationId", "status", "sessionId", "requestId", "messageId", "sequence", "error", "action", "actor", "requestDigest",
      "admittedPolicyRevision", "sourceSessionId", "sourceAccessVersion", "at", "updatedAt", ...optional])) return false;
    const actor = parsePrincipal(row.actor);
    const creation = row.action === "session.create" || row.action === "session.fork";
    const preexisting = row.preexistingSessions;
    if (!actor || actor.hostId !== hostId || !isPlatformBusinessOperationId(row.operationId) || operations.has(scopedId(actor.accountId, row.operationId))
      || !sessionActionId(row.action) || !isDigest(row.requestDigest) || !nonnegative(row.admittedPolicyRevision)
      || (row.ownerAccountId != null && !isPlatformAccountId(row.ownerAccountId))
      || (creation && row.status === "committed" && row.ownerAccountId !== undefined && row.ownerAccountId !== actor.accountId)
      || (row.hostRequestId !== undefined && (row.action !== "session.send" || !/^breq_[0-9a-f]{64}$/.test(row.hostRequestId)))
      || (preexisting !== undefined && (!creation || row.status === "committed" || row.status === "failed"
        || !preexisting || typeof preexisting !== "object" || Array.isArray(preexisting)
        || !Object.entries(preexisting).every(([sessionId, present]) => isPlatformSessionId(sessionId) && present === true)))
      || (row.pendingId !== undefined && (!isPendingAnswerAction(row.action) || !isPlatformSessionId(row.pendingId)))
      || !["intent", "host_dispatched", "host_recorded", "committed", "failed", "unknown"].includes(row.status)
      || (row.sessionId !== null && !isPlatformSessionId(row.sessionId)) || (row.sourceSessionId !== null && !isPlatformSessionId(row.sourceSessionId))
      || (row.sourceAccessVersion !== null && typeof row.sourceAccessVersion !== "string")
      || (row.requestId !== null && !sessionMetadataId(row.requestId)) || (row.messageId !== null && !sessionMetadataId(row.messageId))
      || (row.sequence !== null && !nonnegative(row.sequence)) || (row.error !== null && !sessionMetadataId(row.error?.replace("/", ":")))
      || !nonnegative(row.at) || !nonnegative(row.updatedAt)) return false;
    operations.add(scopedId(actor.accountId, row.operationId));
  }
  const nonces = new Set<string>();
  for (const row of state.shares) {
    if (!exact(row, ["operationId", "requestDigest", "actor", "receipt", "resultAcl"])) return false;
    const actor = parsePrincipal(row.actor);
    const receipt = parsePlatformSigned(row.receipt);
    const acl = parseSessionAccess(row.resultAcl);
    if (!actor || actor.hostId !== hostId || !isDigest(row.requestDigest) || !isPlatformBusinessOperationId(row.operationId)
      || operations.has(scopedId(actor.accountId, row.operationId)) || receipt?.purpose !== "session-share-receipt" || !acl || acl.hostId !== hostId
      || !isPlatformAccountId(acl.ownerAccountId) || acl.ownerAccountId !== actor.accountId
      || receipt.payload.operationId !== row.operationId || receipt.payload.hostId !== hostId || receipt.payload.sessionId !== acl.sessionId
      || receipt.payload.ownerAccountId !== actor.accountId || receipt.payload.expectedAclRevision + 1 !== acl.aclRevision) return false;
    const nonce = `${receipt.issuer}:${receipt.payload.nonce}`;
    if (nonces.has(nonce)) return false;
    nonces.add(nonce);
    operations.add(scopedId(actor.accountId, row.operationId));
  }
  if (state.consumedShareNonces.length !== nonces.size || new Set(state.consumedShareNonces).size !== nonces.size
    || !state.consumedShareNonces.every((value) => nonces.has(value))) return false;
  const candidates = new Set<string>();
  for (const row of state.quarantine) {
    if (!exact(row, ["operationId", "sessionId"]) || !isPlatformBusinessOperationId(row.operationId) || !isPlatformSessionId(row.sessionId)) return false;
    const key = `${row.operationId}:${row.sessionId}`;
    if (candidates.has(key) || !state.operations.some((operation) => operation.operationId === row.operationId
      && ["session.create", "session.fork"].includes(operation.action) && operation.status !== "committed" && operation.sessionId === row.sessionId)) return false;
    candidates.add(key);
  }
  return true;
}

export function samePlatformValue(left: unknown, right: unknown): boolean {
  return platformCanonicalJson(left) === platformCanonicalJson(right);
}
