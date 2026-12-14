/**
 * Shared types, wire validators, and pure formatting helpers for PlatformControl.
 */
import type { SQLInputValue } from 'node:sqlite';
import {
  PLATFORM_ERROR_CODES, isPlatformBase64url, parseControlOperation, parseHostPolicySnapshot,
  parseLoginRevocation, parsePhoneInstanceGrant, parsePhoneRegistration, parsePlatformInstance,
  platformCanonicalJson, platformExact, platformInteger,
  type BotTaskMethod, type BusinessLease, type ControlOperation, type HostPolicySnapshot, type LoginRevocation,
  type PhoneInstanceGrant, type PhoneRegistration, type PlatformErrorCode, type PlatformInstance,
  type PlatformRole, type PlatformSessionInventoryReport, type PlatformStatus,
} from '@dsh-mobile/protocol';
import { PlatformHttpError, requirePlatform, sha256 } from './platform-common.ts';
import type { BusinessEndpoint } from './platform-fixed-domain.ts';
import type { OverlayView } from './platform-overlay.ts';
import type { PlatformStore } from './platform-store.ts';

export type ControlStore = Pick<PlatformStore, 'db' | 'transaction' | 'audit' | 'origin' | 'issuer'>;

type Intent<T> = T extends ControlOperation ? Pick<T, 'operationId' | 'type' | 'expectedRevision' | 'payload'> : never;
export type ControlIntent = Intent<ControlOperation>;

export class ControlSyncPendingError extends PlatformHttpError {
  constructor() { super('revision/conflict'); }
}

export type HostRegistrationInput = Pick<PlatformInstance, 'hostId' | 'publicKey' | 'displayName' | 'description' | 'osVersion' | 'dshVersion' | 'bridgeVersion'> & {
  fixedOwnerDomainId?: string;
  endpoint?: BusinessEndpoint;
  botDshEndpoint?: string;
  botTaskEndpoint?: string;
  botTaskCapabilities?: readonly BotTaskMethod[];
};
export type PhoneRegistrationInput = Pick<PhoneRegistration, 'deviceId' | 'publicKey'>;
export type LeaseEligibilityInput = Pick<BusinessLease, 'hostId' | 'registrationId' | 'accountId' | 'loginSessionId'>;

export interface ControlAck {
  operationId: string;
  status: 'applied' | 'blocked' | 'failed' | 'unknown';
  resultRevision: number | null;
  controlCursor: number;
  resultDigest: string;
  error: PlatformErrorCode | null;
}

export type ControlDelivery = { cursor: number; operationId: string; desiredRevision: number; baseAppliedRevision: number } & (
  { kind: 'operation'; operation: ControlOperation; snapshot: HostPolicySnapshot | null }
  | { kind: 'login-revocation'; revocation: LoginRevocation; snapshot: HostPolicySnapshot | null }
  | { kind: 'policy'; snapshot: HostPolicySnapshot | null }
);

export interface ControlDeliveryResult {
  delivery: ControlDelivery;
  ack: ControlAck;
  operation: ControlOperation | null;
}

export interface ControlPoll {
  desiredRevision: number;
  appliedRevision: number;
  controlCursor: number;
  /** Highest pending restriction, including those still behind the cursor's next delivery. */
  restrictionPendingRevision: number | null;
  deliveries: ControlDelivery[];
  /** At most one explicitly requested result, in the caller's priority order. */
  reconciliation: ControlDeliveryResult[];
  /** Present only while the host is bound to a whole-domain fixed owner. */
  fixedOwnerCheckpoint?: { domainId: string; ownerId: string; policyRevision: number; controlCursor: number };
  /** Current phone bindings for a fixed owner or an isolated shared host, ordered by registration ID. */
  phoneBindings?: { bindingId: string; accountId: string; registrationId: string; deviceId: string; publicKey: string }[];
}

export type HostRow = { entity: string; delivered_cursor: number; consumed_cursor: number; next_cursor: number };
export type PhoneRow = { entity: string; revision: number };
export type ConsolePhoneRow = PhoneRow & { display_alias: string | null };
export type AccountRow = { account_id: string; status: 'active' | 'disabled' | 'invited'; role: PlatformRole; account_epoch: number };
export type LoginRow = {
  account_id: string;
  client_type: 'web' | 'app';
  device_key_fingerprint: string | null;
  absolute_expires_at: number;
  access_expires_at: number;
  revoked_at: number | null;
};
export type GrantRow = { entity: string; device_id: string };
export type SessionInventory = PlatformSessionInventoryReport & { observedAt: number; desiredRevision: number };
export const sessionInventoryLifetimeMs = 60_000;
export const controlAckWaitMs = 60_000;

export type ConsoleDelivery = Pick<ControlDelivery, 'kind' | 'operationId' | 'desiredRevision' | 'baseAppliedRevision' | 'cursor'> & {
  hostId: string;
  hostDesiredRevision: number;
  hostAppliedRevision: number;
  contact: ConsoleHost['contact'];
  queuedAt: number | null;
  terminalAckAt: number | null;
  terminalAck: ControlAck | null;
  provisionalAckAt: number | null;
  provisionalAck: ControlAck | null;
  state: 'pending' | 'unverified' | 'unknown' | 'applied' | 'blocked' | 'failed';
};

export const phoneAliasMaxLength = 128;
export type ConsolePhone = PhoneRegistration & OverlayView & { alias: string | null; revision: number; lastAppActivityAt: number | null };
export type ConsoleHostAccess = {
  members: { accountId: string; desired: PlatformStatus; applied: PlatformStatus | null; current: boolean }[];
  grants: { accountId: string; registrationId: string; desired: PlatformStatus; applied: PlatformStatus | null; current: boolean }[];
};
export const hostAliasMaxLength = 128;
export type ConsoleHost = {
  alias: string | null;
  displayName: string;
  host: PlatformInstance;
  contact: 'online' | 'offline' | 'unobserved';
  lastContactAt: number | null;
  policy: 'unconfirmed' | 'current' | 'expired';
  sync: 'unconfirmed' | 'synced' | 'pending' | 'unverified' | 'diverged';
};
export type ConsoleOperation = {
  deliveries: ConsoleDelivery[];
  deliveryTracking: 'recorded' | 'historical' | 'restricted';
} & ({ operation: ControlOperation } | { operation: null; revocation: Pick<LoginRevocation, 'operationId' | 'accountId' | 'revokedAt'> });

export type DeliveryRow = { cursor: number; body: string; ack: string | null; restrictive: number; projection: string | null };
export type ConsoleDeliveryRow = DeliveryRow & { host_id: string; queued_at: number | null; ack_at: number | null };
export type ProjectionAllowance = {
  hostApproval?: boolean;
  hostStatus?: boolean;
  member?: string;
  grant?: string;
  registration?: string;
  account?: string;
  deniedAccount?: string;
};
export type QueueIntent =
  | { kind: 'operation'; operation: ControlOperation }
  | { kind: 'login-revocation'; revocation: LoginRevocation }
  | { kind: 'policy'; operationId: string };

export const hostIdCheck = (value: unknown) => typeof value === 'string' && /^h_[0-9a-f]{32}$/.test(value);
export const prefixedId = (value: unknown, prefix: string) =>
  typeof value === 'string' && value.startsWith(prefix) && isPlatformBase64url(value.slice(prefix.length), 16);
export const digestCheck = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

export function normalizeDisplayAlias(value: string, maxLength: number): string | null {
  requirePlatform(typeof value === 'string' && value.length <= maxLength && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value));
  return value.trim() || null;
}

export const increment = (value: number): number => {
  requirePlatform(platformInteger(value + 1), 'authority/unavailable');
  return value + 1;
};

/** Digest the result fields against the original host delivery, before authenticating the ACK body. */
export function controlAckResultDigest(
  hostId: string,
  delivery: Pick<ControlDelivery, 'operationId' | 'cursor' | 'desiredRevision'>,
  result: Omit<ControlAck, 'resultDigest'>,
): string {
  requirePlatform(result.operationId === delivery.operationId && result.controlCursor === delivery.cursor, 'revision/conflict');
  return sha256(platformCanonicalJson({ hostId, desiredRevision: delivery.desiredRevision, ...result }));
}

export function createControlOperation(actor: string, input: ControlIntent, now: number): ControlOperation {
  requirePlatform(platformExact(input, {
    operationId: id => prefixedId(id, 'op_'),
    type: value => typeof value === 'string',
    expectedRevision: platformInteger,
    payload: () => true,
  }));
  const { operationId, type, expectedRevision, payload } = input;
  const operation = parseControlOperation({
    operationId, type, expectedRevision, payload, schemaVersion: 1,
    requestedBy: actor, status: 'submitted', requestedAt: now, updatedAt: now, desiredRevision: expectedRevision + 1,
    resultRevision: null, controlCursor: 0, payloadHash: '0'.repeat(64), lastReconciledAt: null, error: null,
  });
  requirePlatform(operation);
  const payloadHash = sha256(platformCanonicalJson({ type: operation.type, payload: operation.payload, expectedRevision }));
  return { ...operation, payloadHash };
}

export function verifyAckShape(ack: ControlAck): void {
  requirePlatform(platformExact(ack, {
    operationId: id => prefixedId(id, 'op_'),
    status: status => ['applied', 'blocked', 'failed', 'unknown'].some(s => s === status),
    resultRevision: revision => revision === null || platformInteger(revision),
    controlCursor: platformInteger,
    resultDigest: digestCheck,
    error: error => error === null || PLATFORM_ERROR_CODES.some(code => code === error),
  }));
  requirePlatform((ack.status === 'applied') === (ack.resultRevision !== null)
    && (ack.status === 'blocked' || ack.status === 'failed') === (ack.error !== null));
}

export function parseStoredHost(entity: string): PlatformInstance {
  const host = parsePlatformInstance(JSON.parse(entity));
  requirePlatform(host, 'authority/unavailable');
  return host;
}

export function parseStoredPhone(entity: string): PhoneRegistration {
  const phone = parsePhoneRegistration(JSON.parse(entity));
  requirePlatform(phone, 'authority/unavailable');
  return phone;
}

export function parseStoredOperation(body: string): ControlOperation {
  const operation = parseControlOperation(JSON.parse(body));
  requirePlatform(operation, 'authority/unavailable');
  return operation;
}

export function parseStoredSnapshot(body: string): HostPolicySnapshot {
  const snapshot = parseHostPolicySnapshot(JSON.parse(body));
  requirePlatform(snapshot, 'authority/unavailable');
  return snapshot;
}

export function parseStoredGrant(entity: string): PhoneInstanceGrant {
  const grant = parsePhoneInstanceGrant(JSON.parse(entity));
  requirePlatform(grant, 'authority/unavailable');
  return grant;
}

export function parseStoredRevocation(body: string): LoginRevocation {
  const revocation = parseLoginRevocation(JSON.parse(body));
  requirePlatform(revocation, 'authority/unavailable');
  return revocation;
}

export function sqliteGet<T>(store: ControlStore, sql: string, ...parameters: SQLInputValue[]): T | undefined {
  return store.db.prepare(sql).get(...parameters) as T | undefined;
}
export function sqliteAll<T>(store: ControlStore, sql: string, ...parameters: SQLInputValue[]): T[] {
  return store.db.prepare(sql).all(...parameters) as T[];
}
export function sqliteRun(store: ControlStore, sql: string, ...parameters: SQLInputValue[]): void {
  store.db.prepare(sql).run(...parameters);
}
