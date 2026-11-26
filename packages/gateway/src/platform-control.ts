import { FixedDomains, wholeDomainConsent, businessBindingId, validEndpoint, type BusinessEndpoint } from './platform-fixed-domain.ts';
import { type SQLInputValue } from 'node:sqlite';
import {
  PLATFORM_ERROR_CODES, PLATFORM_INSTANCE_PRESENCE_MS, PLATFORM_MAX_LIFETIME_MS, PLATFORM_MAX_SIGNED_BYTES,
  decideControlAdmission, decidePlatformPolicyInstall,
  isPlatformBase64url, isRestrictiveControl,
  parseBusinessLease, parseControlOperation, parseHostPolicySnapshot, parseInstanceMembership, parsePlatformSessionInventoryReport,
  parseLoginRevocation, parsePhoneInstanceGrant, parsePhoneRegistration, parsePlatformBusinessBinding, parsePlatformInstance,
  platformCanonicalJson, platformEpochsEqual, platformExact, platformInteger, platformLeaseExpiresAt, platformRevocationRetainUntil,
  type BusinessLease, type ControlOperation, type HostPolicySnapshot, type InstanceMembership,
  type LoginRevocation, type PhoneInstanceGrant, type PhoneRegistration, type PlatformBusinessBinding, type PlatformErrorCode,
  type PlatformComputerDirectory, type PlatformInstance, type PlatformInstancePresence, type PlatformRole,
  type PlatformSessionInventoryReport, type PlatformStatus, type PlatformSubject,
} from '@dsh-mobile/protocol';
import { LeasePermissionError, PlatformHttpError, platformId, requirePlatform, sha256 } from './platform-common.ts';
import { isVerifiedControlFixture, type PlatformControlTestCapability } from './platform-control-test-capability.ts';
import type { PlatformStore } from './platform-store.ts';

export { CONTROL_SCHEMA } from './platform-control-schema.ts';

type ControlStore = Pick<PlatformStore, 'db' | 'transaction' | 'audit' | 'origin' | 'issuer'>;

type Intent<T> = T extends ControlOperation ? Pick<T, 'operationId' | 'type' | 'expectedRevision' | 'payload'> : never;
export type ControlIntent = Intent<ControlOperation>;

export class ControlSyncPendingError extends PlatformHttpError {
  constructor() { super('revision/conflict'); }
}
export type HostRegistrationInput = Pick<PlatformInstance, 'hostId' | 'publicKey' | 'displayName' | 'description' | 'osVersion' | 'dshVersion' | 'bridgeVersion'> & {fixedOwnerDomainId?: string; endpoint?: BusinessEndpoint};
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

type HostRow = { entity: string; delivered_cursor: number; consumed_cursor: number; next_cursor: number };
type PhoneRow = { entity: string; revision: number };
type ConsolePhoneRow = PhoneRow & { display_alias: string | null };
type AccountRow = { account_id: string; status: 'active' | 'disabled' | 'invited'; role: PlatformRole; account_epoch: number };
type LoginRow = { account_id: string; client_type: 'web' | 'app'; device_key_fingerprint: string | null;
  absolute_expires_at: number; access_expires_at: number; revoked_at: number | null };
type GrantRow = { entity: string; device_id: string };
type SessionInventory = PlatformSessionInventoryReport & { observedAt: number; desiredRevision: number };
const sessionInventoryLifetimeMs = 60_000;
const controlAckWaitMs = 60_000;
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
import { overlayView, queueOverlayRevocation, type OverlayView } from './platform-overlay.ts';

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
export type ConsoleInventory = ReturnType<PlatformControl['unassignedSessions']> & { supported: boolean };
type DeliveryRow = { cursor: number; body: string; ack: string | null; restrictive: number; projection: string | null };
type ConsoleDeliveryRow = DeliveryRow & { host_id: string; queued_at: number | null; ack_at: number | null };
type ProjectionAllowance = {
  hostApproval?: boolean;
  hostStatus?: boolean;
  member?: string;
  grant?: string;
  registration?: string;
  account?: string;
  deniedAccount?: string;
};
type QueueIntent = { kind: 'operation'; operation: ControlOperation } | { kind: 'login-revocation'; revocation: LoginRevocation }
  | { kind: 'policy'; operationId: string };

const hostIdCheck = (value: unknown) => typeof value === 'string' && /^h_[0-9a-f]{32}$/.test(value);
const prefixedId = (value: unknown, prefix: string) => typeof value === 'string' && value.startsWith(prefix)
  && isPlatformBase64url(value.slice(prefix.length), 16);
const digestCheck = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

function normalizeDisplayAlias(value: string, maxLength: number): string | null {
  requirePlatform(typeof value === 'string' && value.length <= maxLength && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value));
  return value.trim() || null;
}

const increment = (value: number) => {
  requirePlatform(platformInteger(value + 1), 'authority/unavailable');
  return value + 1;
};

/** Digest the result fields against the original host delivery, before authenticating the ACK body. */
export function controlAckResultDigest(hostId: string,
  delivery: Pick<ControlDelivery, 'operationId' | 'cursor' | 'desiredRevision'>,
  result: Omit<ControlAck, 'resultDigest'>): string {
  requirePlatform(result.operationId === delivery.operationId && result.controlCursor === delivery.cursor, 'revision/conflict');
  return sha256(platformCanonicalJson({ hostId, desiredRevision: delivery.desiredRevision, ...result }));
}

/** Phase B control authority. Route handlers must verify current login and PoP within the outer transaction. */
export class PlatformControl {
  private readonly store: ControlStore;
  private readonly domains: FixedDomains;
  private readonly fixture: PlatformControlTestCapability | undefined;
  private readonly policySigningDeadline: () => number;
  private readonly sessionInventories = new Map<string, SessionInventory>();
  private readonly hostContacts = new Map<string, number>();

  /** Record only authenticated Bridge contact, after the proof transaction commits. */
  noteHostContact(hostId: string, now: number): void {
    this.hostContacts.set(hostId, Math.max(now, this.hostContacts.get(hostId) ?? now));
  }

  constructor(store: ControlStore, fixture?: PlatformControlTestCapability, policySigningDeadline = () => Infinity) {
    this.store = store;
    this.domains = new FixedDomains(store.db);
    this.fixture = fixture;
    this.policySigningDeadline = policySigningDeadline;
  }

  private get<T>(sql: string, ...parameters: SQLInputValue[]): T | undefined {
    return this.store.db.prepare(sql).get(...parameters) as T | undefined;
  }

  private all<T>(sql: string, ...parameters: SQLInputValue[]): T[] {
    return this.store.db.prepare(sql).all(...parameters) as T[];
  }

  private run(sql: string, ...parameters: SQLInputValue[]): void {
    this.store.db.prepare(sql).run(...parameters);
  }

  private account(accountId: string): AccountRow | undefined {
    return this.get<AccountRow>('SELECT account_id,status,role,account_epoch FROM platform_users WHERE account_id=?', accountId);
  }

  private activeAccount(accountId: string): AccountRow {
    const account = this.account(accountId);
    requirePlatform(account?.status === 'active', 'permission/denied');
    return account;
  }

  private admin(accountId: string): void {
    requirePlatform(this.activeAccount(accountId).role === 'admin', 'permission/denied');
  }

  private login(loginSessionId: string): LoginRow | undefined {
    return this.get<LoginRow>(`SELECT account_id,client_type,device_key_fingerprint,absolute_expires_at,access_expires_at,revoked_at
      FROM platform_login_sessions WHERE login_session_id=?`, loginSessionId);
  }

  private hostRow(hostId: string): HostRow | undefined {
    return this.get<HostRow>('SELECT entity,delivered_cursor,consumed_cursor,next_cursor FROM platform_control_hosts WHERE host_id=?', hostId);
  }

  private host(hostId: string): PlatformInstance {
    const row = this.hostRow(hostId);
    requirePlatform(row, 'resource/not-found');
    const host = parsePlatformInstance(JSON.parse(row.entity));
    requirePlatform(host, 'authority/unavailable');
    return host;
  }

  private writeHost(host: PlatformInstance): void {
    requirePlatform(parsePlatformInstance(host), 'authority/unavailable');
    this.run('UPDATE platform_control_hosts SET entity=? WHERE host_id=?', platformCanonicalJson(host), host.hostId);
  }

  private phoneRow(registrationId: string): PhoneRow | undefined {
    return this.get<PhoneRow>('SELECT entity,revision FROM platform_control_phones WHERE registration_id=?', registrationId);
  }

  private readPhone(row: PhoneRow): PhoneRegistration {
    const phone = parsePhoneRegistration(JSON.parse(row.entity));
    requirePlatform(phone, 'authority/unavailable');
    return phone;
  }

  registerHost(input: HostRegistrationInput): PlatformInstance {
    return this.store.transaction(now => {
      requirePlatform(hostIdCheck(input.hostId) && isPlatformBase64url(input.publicKey, 32));
      const existing = this.hostRow(input.hostId);
      const hostKeyFingerprint = sha256(Buffer.from(input.publicKey, 'base64url'));
      if (existing) {
        const host = this.host(input.hostId);
        requirePlatform(host.publicKey === input.publicKey && host.status !== 'revoked', 'permission/denied');
        const updated = parsePlatformInstance({ ...host, displayName: input.displayName, description: input.description,
          osVersion: input.osVersion, dshVersion: input.dshVersion, bridgeVersion: input.bridgeVersion, updatedAt: now });
        requirePlatform(updated);
        this.domains.report(host.hostId, input.fixedOwnerDomainId, input.endpoint);
        this.writeHost(updated);
        return updated;
      }
      const host = parsePlatformInstance({ schemaVersion: 1, hostId: input.hostId, publicKey: input.publicKey, hostKeyFingerprint,
        displayName: input.displayName, description: input.description, osVersion: input.osVersion, dshVersion: input.dshVersion,
        bridgeVersion: input.bridgeVersion, approval: 'pending', status: 'enabled', hostEpoch: 1, mode: null,
        exclusiveOwnerAccountId: null, desiredRevision: 0, appliedRevision: 0, policyIssuedAt: null,
        policyExpiresAt: null, pendingModeOperationId: null, createdAt: now, updatedAt: now });
      requirePlatform(host);
      this.run('INSERT INTO platform_control_hosts(host_id,entity) VALUES(?,?)', host.hostId, platformCanonicalJson(host));
      this.domains.report(host.hostId, input.fixedOwnerDomainId, input.endpoint);
      this.store.audit(now, 'instance.register', host.hostId, host.hostId);
      return host;
    });
  }

  setHostAlias(accountId: string, hostId: string, value: string): void {
    this.store.transaction(now => {
      this.admin(accountId);
      const alias = normalizeDisplayAlias(value, hostAliasMaxLength);
      const result = this.store.db.prepare('UPDATE platform_control_hosts SET display_alias=? WHERE host_id=?').run(alias, hostId);
      requirePlatform(result.changes === 1, 'resource/not-found');
      this.store.audit(now, 'instance.alias.set', accountId, hostId);
    });
  }

  registerPhone(accountId: string, input: PhoneRegistrationInput): PhoneRegistration {
    return this.store.transaction(now => {
      this.activeAccount(accountId);
      requirePlatform(/^d_[0-9a-f]{32}$/.test(input.deviceId) && isPlatformBase64url(input.publicKey, 32));
      const existing = this.get<PhoneRow>(`SELECT entity,revision FROM platform_control_phones
        WHERE account_id=? AND device_id=? AND status<>'revoked'`, accountId, input.deviceId);
      if (existing) {
        const phone = this.readPhone(existing);
        requirePlatform(phone.publicKey === input.publicKey, 'operation/conflict');
        return phone;
      }
      const phone = parsePhoneRegistration({ schemaVersion: 1, registrationId: platformId('reg_'), accountId,
        deviceId: input.deviceId, publicKey: input.publicKey, deviceKeyFingerprint: sha256(Buffer.from(input.publicKey, 'base64url')),
        approval: 'pending', status: 'enabled', registrationEpoch: 1, reviewedBy: null, reviewedAt: null,
        createdAt: now, updatedAt: now });
      requirePlatform(phone);
      this.run('INSERT INTO platform_control_phones(registration_id,account_id,device_id,status,entity) VALUES(?,?,?,?,?)',
        phone.registrationId, phone.accountId, phone.deviceId, phone.status, platformCanonicalJson(phone));
      this.store.audit(now, 'registration.create', accountId, phone.registrationId);
      return phone;
    });
  }

  setPhoneAlias(accountId: string, registrationId: string, value: string): void {
    this.store.transaction(now => {
      this.admin(accountId);
      const alias = normalizeDisplayAlias(value, phoneAliasMaxLength);
      const result = this.store.db.prepare('UPDATE platform_control_phones SET display_alias=? WHERE registration_id=?').run(alias, registrationId);
      requirePlatform(result.changes === 1, 'resource/not-found');
      this.store.audit(now, 'registration.alias.set', accountId, registrationId);
    });
  }

  hostKey(hostId: string): { publicKey: string; keyFingerprint: string } | null {
    if (!this.hostRow(hostId)) return null;
    const host = this.host(hostId);
    // Even a stopped host needs proof to receive and acknowledge restrictions.
    return { publicKey: host.publicKey, keyFingerprint: host.hostKeyFingerprint };
  }

  overlayPhone(accountId: string, registrationId: string): PhoneRegistration | null {
    const row = this.phoneRow(registrationId);
    const phone = row && this.readPhone(row);
    return phone?.accountId === accountId ? phone : null;
  }

  phoneKey(accountId: string, registrationId: string): { publicKey: string; keyFingerprint: string; deviceId: string } | null {
    const row = this.phoneRow(registrationId);
    if (!row) return null;
    const phone = this.readPhone(row);
    if (phone.accountId !== accountId || phone.status === 'revoked') return null;
    return { publicKey: phone.publicKey, keyFingerprint: phone.deviceKeyFingerprint, deviceId: phone.deviceId };
  }

  private instanceRows(accountId: string, admin: boolean) {
    this.activeAccount(accountId);
    if (admin) this.admin(accountId);
    type Row = { entity: string; display_alias: string | null; member_status: string | null };
    const rows = admin ? this.all<Row>('SELECT entity,display_alias,NULL AS member_status FROM platform_control_hosts ORDER BY host_id')
      : this.all<Row>(`SELECT h.entity,h.display_alias,json_extract(m.entity,'$.status') AS member_status
        FROM platform_control_hosts h JOIN platform_control_members m ON m.host_id=h.host_id
        WHERE m.account_id=? ORDER BY h.host_id`, accountId);
    return rows.map(row => {
      const host = parsePlatformInstance(JSON.parse(row.entity));
      requirePlatform(host, 'authority/unavailable');
      return { host, alias: row.display_alias, memberStatus: row.member_status };
    });
  }

  instances(accountId: string, admin = false): PlatformInstance[] {
    return this.instanceRows(accountId, admin).map(row => row.host);
  }

  appComputerDirectory(accountId: string, now: number): PlatformComputerDirectory {
    const rows: PlatformInstance[] = [];
    const presence: PlatformInstancePresence[] = [];
    for (const { host, memberStatus } of this.instanceRows(accountId, false)) {
      rows.push(host);
      if (memberStatus !== 'enabled' || host.status !== 'enabled' || host.approval !== 'approved'
        || (host.mode === 'exclusive' && host.exclusiveOwnerAccountId !== accountId)) continue;
      const { contact, lastContactAt } = this.hostContact(host.hostId, now);
      if (contact === 'unobserved' || lastContactAt === null) continue;
      const validForMs = contact === 'online'
        ? PLATFORM_INSTANCE_PRESENCE_MS - Math.max(0, now - lastContactAt) : PLATFORM_INSTANCE_PRESENCE_MS;
      presence.push({ hostId: host.hostId, state: contact, validForMs });
    }
    return { schemaVersion: 1, rows, presence };
  }

  private registrationRows(accountId: string, admin: boolean): ConsolePhoneRow[] {
    this.activeAccount(accountId);
    if (admin) this.admin(accountId);
    return admin ? this.all<ConsolePhoneRow>('SELECT entity,revision,display_alias FROM platform_control_phones ORDER BY registration_id')
      : this.all<ConsolePhoneRow>('SELECT entity,revision,NULL AS display_alias FROM platform_control_phones WHERE account_id=? ORDER BY registration_id', accountId);
  }

  private registrationView(row: PhoneRow) {
    const phone = this.readPhone(row);
    return { ...phone, revision: row.revision, ...overlayView(this.store, phone.registrationId) };
  }

  registrations(accountId: string, admin = false): (PhoneRegistration & OverlayView & { revision: number })[] {
    return this.registrationRows(accountId, admin).map(row => this.registrationView(row));
  }

  consolePhones(accountId: string, admin = false): ConsolePhone[] {
    return this.registrationRows(accountId, admin).map(row => {
      const phone = this.registrationView(row);
      const activity = this.get<{ last: number | null }>(`SELECT max(s.last_active_at) AS last
        FROM platform_login_sessions s JOIN platform_login_devices d ON d.login_session_id=s.login_session_id
        WHERE s.account_id=? AND d.device_id=? AND d.key_fingerprint=?`, phone.accountId, phone.deviceId, phone.deviceKeyFingerprint);
      return { ...phone, alias: row.display_alias, lastAppActivityAt: activity?.last ?? null };
    });
  }

  hostContact(hostId: string, now: number): Pick<ConsoleHost, 'contact' | 'lastContactAt'> {
    const lastContactAt = this.hostContacts.get(hostId) ?? null;
    const contact = lastContactAt === null ? 'unobserved' : now - lastContactAt < PLATFORM_INSTANCE_PRESENCE_MS ? 'online' : 'offline';
    return { contact, lastContactAt };
  }

  consoleHosts(accountId: string, now: number, admin = false): ConsoleHost[] {
    return this.instanceRows(accountId, admin).map(({ host, alias }) => {
      const { contact, lastContactAt } = this.hostContact(host.hostId, now);
      const policy = host.policyExpiresAt === null ? 'unconfirmed' : now < host.policyExpiresAt ? 'current' : 'expired';
      const outbox = this.get<{pending: number; unknown: number; oldest: number | null}>(`SELECT
        count(*) FILTER (WHERE p.ack IS NULL) AS pending,
        count(*) FILTER (WHERE json_extract(p.ack,'$.status')='unknown') AS unknown,
        min(coalesce(p.queued_at,json_extract(o.body,'$.requestedAt'))) FILTER (WHERE p.ack IS NULL) AS oldest
        FROM platform_control_outbox p LEFT JOIN platform_control_operations o ON o.operation_id=p.operation_id
        WHERE p.host_id=? AND (p.ack IS NULL OR json_extract(p.ack,'$.status')='unknown')`, host.hostId);
      const sync = outbox?.unknown || (outbox?.pending && (contact !== 'online'
        || (outbox.oldest !== null && now - outbox.oldest >= controlAckWaitMs))) ? 'unverified'
        : outbox?.pending ? 'pending' : host.mode === null ? 'unconfirmed'
          : host.desiredRevision === host.appliedRevision ? 'synced' : 'diverged';
      return { host, alias, displayName: alias ?? host.displayName, contact, lastContactAt, policy, sync };
    });
  }

  consoleHostAccess(accountId: string, view: ConsoleHost, admin = false): ConsoleHostAccess {
    this.activeAccount(accountId);
    if (admin) this.admin(accountId);
    const host = this.host(view.host.hostId);
    if (!admin) requirePlatform(this.member(host.hostId, accountId), 'permission/denied');
    const snapshot = this.snapshot(host.hostId);
    const memberMap = new Map(snapshot?.members.map(member => [member.accountId, member]));
    const grantMap = new Map(snapshot?.phoneGrants.map(grant => [grant.registrationId, grant]));
    const epochMap = new Map(snapshot?.subjectEpochs.map(epoch => [epoch.registrationId, epoch]));
    const hostCurrent = view.policy === 'current' && host.pendingModeOperationId === null && host.status === 'enabled'
      && host.approval === 'approved' && snapshot?.hostStatus === 'enabled' && snapshot.hostApproval === 'approved'
      && snapshot.hostEpoch === host.hostEpoch && snapshot.mode === host.mode
      && snapshot.exclusiveOwnerAccountId === host.exclusiveOwnerAccountId
      && (this.fixedConfirmed(host) || isVerifiedControlFixture(this.fixture, host.hostId, host.publicKey))
      && !this.hasUnrepresentableRestriction(host);
    const memberships = admin ? this.members(host.hostId) : [this.member(host.hostId, accountId)!];
    const accounts = new Map(memberships.map(member => [member.accountId, this.account(member.accountId)]));
    const members = memberships.map(member => {
      const applied = memberMap.get(member.accountId);
      const current = hostCurrent && member.status === 'enabled' && applied?.status === 'enabled'
        && (host.mode !== 'exclusive' || host.exclusiveOwnerAccountId === member.accountId)
        && member.membershipEpoch === applied.membershipEpoch && accounts.get(member.accountId)?.status === 'active';
      return { accountId: member.accountId, desired: member.status, applied: applied?.status ?? null, current };
    });
    const currentMembers = new Set(members.filter(member => member.current).map(member => member.accountId));
    const membershipEpochs = new Map(memberships.map(member => [member.accountId, member.membershipEpoch]));
    const grants = this.all<GrantRow>(`SELECT entity,device_id FROM platform_control_grants WHERE host_id=?
      AND (? IS NULL OR account_id=?) ORDER BY registration_id`, host.hostId, admin ? null : accountId, accountId).map(row => {
      const grant = parsePhoneInstanceGrant(JSON.parse(row.entity));
      requirePlatform(grant, 'authority/unavailable');
      const phoneRow = this.phoneRow(grant.registrationId);
      const phone = phoneRow && this.readPhone(phoneRow);
      const applied = grantMap.get(grant.registrationId);
      const epoch = epochMap.get(grant.registrationId);
      const current = currentMembers.has(grant.accountId) && grant.status === 'enabled'
        && phone?.accountId === grant.accountId && phone.deviceId === row.device_id
        && phone.status === 'enabled' && phone.approval === 'approved'
        && applied?.status === 'enabled' && applied.accountId === grant.accountId && applied.deviceId === row.device_id
        && applied.grantEpoch === grant.grantEpoch && epoch?.accountStatus === 'active'
        && epoch.accountId === grant.accountId && epoch.deviceId === row.device_id
        && epoch.registrationStatus === 'enabled' && epoch.registrationApproval === 'approved'
        && epoch.authEpoch.account === accounts.get(grant.accountId)?.account_epoch
        && epoch.authEpoch.host === host.hostEpoch && epoch.authEpoch.membership === membershipEpochs.get(grant.accountId)
        && epoch.authEpoch.registration === phone.registrationEpoch && epoch.authEpoch.grant === grant.grantEpoch;
      return { accountId: grant.accountId, registrationId: grant.registrationId,
        desired: grant.status, applied: applied?.status ?? null, current };
    });
    return { members, grants };
  }

  private parseStoredOperation(body: string): ControlOperation {
    const operation = parseControlOperation(JSON.parse(body));
    requirePlatform(operation, 'authority/unavailable');
    return operation;
  }

  private storedOperation(operationId: string): ControlOperation | null {
    const row = this.get<{ body: string }>('SELECT body FROM platform_control_operations WHERE operation_id=?', operationId);
    return row ? this.parseStoredOperation(row.body) : null;
  }

  consoleOperations(accountId: string, attentionOnly = false): ControlOperation[] {
    this.admin(accountId);
    return this.all<{body: string}>(attentionOnly ? `SELECT o.body FROM platform_control_operations o
      WHERE json_extract(o.body,'$.status') IN ('submitted','pending_sync','applying','unknown') OR EXISTS (
        SELECT 1 FROM platform_control_outbox p WHERE p.parent_operation_id=o.operation_id
          AND (p.ack IS NULL OR json_extract(p.ack,'$.status')='unknown')
      ) ORDER BY o.rowid DESC LIMIT 100`
      : 'SELECT body FROM platform_control_operations ORDER BY rowid DESC LIMIT 100').map(row => this.parseStoredOperation(row.body));
  }

  consoleOperation(accountId: string, operationId: string, now: number): ConsoleOperation | null {
    const operation = this.operation(accountId, operationId);
    if (!operation) {
      // The live revocation ledger can expire. The original outbox retains the login and all delivery evidence.
      const row = this.get<{ revocation: string }>(`SELECT json_extract(body,'$.revocation') AS revocation
        FROM platform_control_outbox WHERE operation_id=? AND parent_operation_id IS NULL
          AND json_extract(body,'$.kind')='login-revocation'`, operationId);
      if (!row) return null;
      const revocation = parseLoginRevocation(JSON.parse(row.revocation));
      requirePlatform(revocation, 'authority/unavailable');
      const { accountId, loginSessionId, revokedAt } = revocation;
      const deliveries = this.consoleDeliveries(now, `p.parent_operation_id IS NULL AND json_extract(p.body,'$.kind')='login-revocation'
        AND json_extract(p.body,'$.revocation.loginSessionId')=? AND json_extract(p.body,'$.revocation.accountId')=?
        AND json_extract(p.body,'$.revocation.revokedAt')=?`, loginSessionId, accountId, revokedAt);
      return { operation: null, revocation: { operationId, accountId, revokedAt }, deliveries, deliveryTracking: 'recorded' };
    }
    if (this.account(accountId)?.role !== 'admin') {
      return { operation, deliveries: [], deliveryTracking: 'restricted' };
    }
    const hostId = 'hostId' in operation.payload ? operation.payload.hostId : null;
    const tracking = this.get<{ delivery_tracking: number }>(`SELECT delivery_tracking FROM platform_control_operations WHERE operation_id=?`, operationId);
    const deliveryTracking = hostId === null && !tracking?.delivery_tracking ? 'historical' : 'recorded';
    const deliveries = this.consoleDeliveries(now, 'p.parent_operation_id=? OR (p.host_id=? AND p.operation_id=?)', operationId, hostId, operationId);
    return { operation, deliveries, deliveryTracking };
  }

  private consoleDeliveries(now: number, condition: string, ...params: (string | number | null)[]): ConsoleDelivery[] {
    const rows = this.all<ConsoleDeliveryRow>(`SELECT p.host_id,p.cursor,p.body,p.ack,p.restrictive,p.projection,p.queued_at,
        coalesce(p.ack_at, CASE WHEN p.ack IS NOT NULL THEN (
          SELECT a.at FROM platform_audit a WHERE a.event='control.ack' AND a.actor=p.host_id
            AND a.subject=p.operation_id AND a.detail=json_extract(p.ack,'$.status') ORDER BY a.id DESC LIMIT 1
        ) END) AS ack_at
      FROM platform_control_outbox p WHERE ${condition} ORDER BY p.host_id,p.cursor`, ...params);
    return rows.map(row => {
      const host = this.host(row.host_id);
      const { contact } = this.hostContact(host.hostId, now);
      const delivery = this.delivery(row);
      const { kind, operationId, cursor, baseAppliedRevision, desiredRevision } = delivery;
      const ack = row.ack === null ? null : JSON.parse(row.ack) as ControlAck;
      const provisionalAck = ack?.status === 'unknown' ? ack : null;
      const terminalAck = provisionalAck ? null : ack;
      const queuedAt = row.queued_at ?? (delivery.kind === 'operation' ? delivery.operation.requestedAt
        : delivery.kind === 'login-revocation' ? delivery.revocation.revokedAt : null);
      const state = ack?.status ?? (contact !== 'online' || (queuedAt !== null && now - queuedAt >= controlAckWaitMs)
        ? 'unverified' : 'pending');
      return { kind, hostId: host.hostId, operationId, cursor, baseAppliedRevision, desiredRevision,
        hostDesiredRevision: host.desiredRevision, hostAppliedRevision: host.appliedRevision, contact, queuedAt,
        terminalAckAt: terminalAck ? row.ack_at : null, terminalAck,
        provisionalAckAt: provisionalAck ? row.ack_at : null, provisionalAck, state };
    });
  }

  operation(actorAccountId: string, operationId: string): ControlOperation | null {
    const actor = this.activeAccount(actorAccountId);
    requirePlatform(prefixedId(operationId, 'op_'));
    const operation = this.storedOperation(operationId);
    requirePlatform(actor.role === 'admin' || operation?.requestedBy === actorAccountId, 'permission/denied');
    return operation;
  }

  private newOperation(actor: string, input: ControlIntent, now: number): ControlOperation {
    requirePlatform(platformExact(input, {
      operationId: id => prefixedId(id, 'op_'), type: value => typeof value === 'string',
      expectedRevision: platformInteger, payload: () => true,
    }));
    const { operationId, type, expectedRevision, payload } = input;
    const operation = parseControlOperation({ operationId, type, expectedRevision, payload, schemaVersion: 1,
      requestedBy: actor, status: 'submitted', requestedAt: now, updatedAt: now, desiredRevision: expectedRevision + 1,
      resultRevision: null, controlCursor: 0, payloadHash: '0'.repeat(64), lastReconciledAt: null, error: null });
    requirePlatform(operation);
    const payloadHash = sha256(platformCanonicalJson({ type: operation.type, payload: operation.payload, expectedRevision }));
    return { ...operation, payloadHash };
  }

  /** Treat a fresh browser operation ID for an unchanged review as a read, not an epoch change. */
  unchangedReview(intent: ControlIntent): boolean {
    if (intent.type !== 'instance.approval.set' && intent.type !== 'registration.approval.set') return false;
    if (this.storedOperation(intent.operationId)) return false;
    const approval = intent.payload.approved ? 'approved' : 'rejected';
    if (intent.type === 'instance.approval.set') return this.host(intent.payload.hostId).approval === approval;
    const row = this.phoneRow(intent.payload.registrationId);
    requirePlatform(row, 'resource/not-found');
    return this.readPhone(row).approval === approval;
  }

  /** Submit host or registration changes. Account mutations are handled by PlatformAuth. */
  submit(actorAccountId: string, input: ControlIntent): ControlOperation {
    return this.store.transaction(now => {
      this.admin(actorAccountId);
      const requested = this.newOperation(actorAccountId, input, now);
      const existing = this.storedOperation(requested.operationId);
      if (existing) {
        const verdict = decideControlAdmission(existing, requested, requested.expectedRevision);
        requirePlatform(verdict.ok, 'operation/conflict');
        return existing;
      }
      if ('registrationId' in requested.payload && !('hostId' in requested.payload)) {
        return this.submitPhone(requested, now);
      }
      if ('hostId' in requested.payload) return this.submitHost(requested, now);
      requirePlatform(false, 'request/invalid');
    });
  }

  claimFixedOwner(actor: string, input: {hostId: string; domainId: string; ownerAccountId: string;
    operationId: string; expectedRevision: number; consent: string}): ControlOperation {
    return this.store.transaction(now => {
      this.admin(actor);
      requirePlatform(input.consent === wholeDomainConsent && digestCheck(input.domainId));
      const host = this.host(input.hostId);
      const request = this.newOperation(actor, {operationId: input.operationId, expectedRevision: input.expectedRevision,
        type: 'instance.mode.set', payload: {hostId: host.hostId, mode: 'exclusive', exclusiveOwnerAccountId: input.ownerAccountId}}, now);
      const existing = this.storedOperation(request.operationId);
      if (existing) {
        const claim = this.domains.claim(host.hostId);
        requirePlatform(claim?.operation_id === request.operationId && claim.domain_id === input.domainId
          && claim.administrator === actor && existing.payloadHash === request.payloadHash, 'operation/conflict');
        return existing;
      }
      requirePlatform(host.mode === null && host.appliedRevision === 0 && !host.pendingModeOperationId
        && !this.get('SELECT 1 FROM platform_control_policies WHERE host_id=? LIMIT 1', host.hostId)
        && !this.members(host.hostId).length, 'instance/mode-blocked');
      this.domains.reserve(host.hostId, input.domainId, input.ownerAccountId, input.operationId, actor, now);
      this.store.audit(now, 'fixed-owner.whole-domain-consent', actor, host.hostId,
        platformCanonicalJson({domainId:input.domainId, ownerAccountId:input.ownerAccountId, operationId:input.operationId, scope:input.consent}));
      return this.submitHost(request, now);
    });
  }

  private fixedConfirmed(host: PlatformInstance): boolean {
    const claim = this.domains.claim(host.hostId);
    return !!claim && host.mode === 'exclusive' && host.exclusiveOwnerAccountId === claim.owner_id
      && this.snapshot(host.hostId)?.fixedOwnerDomainId === claim.domain_id;
  }

  /** Shared capability exists only for a verified, approved and currently shared test host. */
  private sharedFixture(host: PlatformInstance): boolean {
    return isVerifiedControlFixture(this.fixture, host.hostId, host.publicKey)
      && host.mode === 'shared' && host.exclusiveOwnerAccountId === null && host.pendingModeOperationId === null
      && host.approval === 'approved' && host.status === 'enabled' && !this.domains.claim(host.hostId);
  }

  hostShareKey(hostId: string): { publicKey: string; keyFingerprint: string } | null {
    if (!this.hostRow(hostId)) return null;
    const host = this.host(hostId);
    return host.approval === 'approved' && host.status === 'enabled'
      ? { publicKey: host.publicKey, keyFingerprint: host.hostKeyFingerprint } : null;
  }

  /** Called inside authenticated proof consumption. Publish only after this outer transaction commits. */
  prepareSessionInventory(hostId: string, value: PlatformSessionInventoryReport, now: number): () => { observedAt: number } {
    const report = parsePlatformSessionInventoryReport(value);
    requirePlatform(report);
    const host = this.host(hostId);
    requirePlatform(this.sharedFixture(host), 'instance/mode-blocked');
    this.requireSettled(host);
    requirePlatform(report.policyRevision === host.appliedRevision, 'revision/conflict');
    const snapshot = this.snapshot(hostId);
    requirePlatform(snapshot && snapshot.expiresAt > now, 'auth/expired');
    return () => {
      this.noteHostContact(hostId, now);
      this.sessionInventories.set(hostId, { ...report, observedAt: now, desiredRevision: host.desiredRevision });
      return { observedAt: now };
    };
  }

  private freshSessionInventory(host: PlatformInstance, now: number): SessionInventory | null {
    const report = this.sessionInventories.get(host.hostId);
    return report && this.sharedFixture(host) && report.policyRevision === host.appliedRevision
      && report.desiredRevision === host.desiredRevision && now - report.observedAt < sessionInventoryLifetimeMs
      && host.policyExpiresAt !== null && host.policyExpiresAt > now ? report : null;
  }

  unassignedSessions(accountId: string, hostId: string) {
    return this.store.transaction(now => {
      this.admin(accountId);
      const host = this.host(hostId);
      const lastReport = this.sessionInventories.get(hostId);
      const report = this.freshSessionInventory(host, now);
      return { hostId, policyRevision: lastReport?.policyRevision ?? null, observedAt: lastReport?.observedAt ?? null,
        fresh: report !== null, sessions: report?.sessions ?? [] };
    });
  }

  consoleInventory(accountId: string, hostId: string): ConsoleInventory {
    const report = this.unassignedSessions(accountId, hostId);
    return { ...report, supported: this.sharedFixture(this.host(hostId)) };
  }

  consoleMode(accountId: string, hostId: string): { domainId: string | null; claimed: boolean; coordinated: boolean } {
    this.admin(accountId);
    const host = this.host(hostId);
    return { domainId: this.domains.reported(hostId)?.domain_id ?? null, claimed: !!this.domains.claim(hostId),
      coordinated: isVerifiedControlFixture(this.fixture, hostId, host.publicKey) };
  }

  private readEndpoint(hostId: string, domainId: string): BusinessEndpoint | null {
    const reported = this.domains.reported(hostId);
    if (!reported || reported.domain_id !== domainId || !reported.endpoint) return null;
    try {
      const endpoint: unknown = JSON.parse(reported.endpoint);
      return validEndpoint(endpoint) ? endpoint : null;
    } catch { return null; }
  }

  /**
   * Compose the center-authorized binding for one of the fixed owner's phones. The caller must
   * hold the login transaction; this re-reads the applied policy and every stored grant fact.
   */
  businessBinding(input: {accountId: string; hostId: string; registrationId: string; deviceId: string; now: number;
    loginSessionId?: string}): PlatformBusinessBinding {
    return this.store.transaction(now => {
      requirePlatform(now === input.now, 'authority/unavailable');
      const claim = this.domains.claim(input.hostId);
      const registered = this.hostRow(input.hostId);
      if (!claim && registered) {
        const host = this.host(input.hostId);
        if (this.sharedFixture(host)) {
          requirePlatform(input.loginSessionId, 'auth/invalid');
          const subject = this.liveLeaseSubject({ ...input, loginSessionId: input.loginSessionId }, now, true);
          requirePlatform(subject.claims.deviceId === input.deviceId, 'auth/invalid');
          const domain = this.domains.reported(input.hostId);
          const endpoint = domain ? this.readEndpoint(input.hostId, domain.domain_id) : null;
          requirePlatform(endpoint, 'instance/mode-blocked');
          return this.makeBinding(host, subject.claims, endpoint, subject.snapshot.expiresAt);
        }
      }
      requirePlatform(claim, 'instance/mode-blocked');
      requirePlatform(claim.owner_id === input.accountId, 'permission/denied');
      const host = this.host(input.hostId);
      requirePlatform(host.mode === 'exclusive' && host.exclusiveOwnerAccountId === input.accountId, 'instance/mode-blocked');
      const snapshot = this.snapshot(input.hostId);
      requirePlatform(snapshot && snapshot.policyRevision === host.appliedRevision
        && snapshot.fixedOwnerDomainId === claim.domain_id, 'instance/mode-blocked');
      requirePlatform(snapshot.expiresAt > input.now, 'auth/expired');
      const endpoint = this.readEndpoint(input.hostId, claim.domain_id);
      requirePlatform(endpoint, 'instance/mode-blocked');
      const grantRow = this.get<GrantRow>('SELECT entity,device_id FROM platform_control_grants WHERE host_id=? AND registration_id=?',
        input.hostId, input.registrationId);
      const grant = grantRow ? parsePhoneInstanceGrant(JSON.parse(grantRow.entity)) : null;
      requirePlatform(grant && grant.accountId === input.accountId && grantRow?.device_id === input.deviceId, 'permission/denied');
      const phoneRow = this.phoneRow(input.registrationId);
      const phone = phoneRow ? this.readPhone(phoneRow) : null;
      requirePlatform(phone && phone.accountId === input.accountId && phone.deviceId === input.deviceId, 'permission/denied');
      requirePlatform(snapshot.phoneGrants.some(item => item.accountId === input.accountId
        && item.registrationId === input.registrationId && item.deviceId === input.deviceId && item.status === 'enabled'),
      'device/not-approved');
      const subject = { accountId: input.accountId, hostId: input.hostId, registrationId: input.registrationId,
        deviceId: input.deviceId, platformId: this.store.issuer, platformOrigin: this.store.origin,
        deviceKeyFingerprint: phone.deviceKeyFingerprint };
      const binding = parsePlatformBusinessBinding({ ...subject, bindingId: businessBindingId(subject),
        socketUrl: endpoint.socketUrl, tlsSpkiSha256B64: endpoint.tlsSpkiSha256B64,
        hostPublicKey: host.publicKey, hostKeyFingerprint: host.hostKeyFingerprint, expiresAt: snapshot.expiresAt });
      requirePlatform(binding, 'authority/unavailable');
      return binding;
    });
  }

  private makeBinding(host: PlatformInstance, claims: Omit<BusinessLease, 'leaseId'>, endpoint: BusinessEndpoint, expiresAt: number): PlatformBusinessBinding {
    const subject = { accountId: claims.accountId, hostId: claims.hostId, registrationId: claims.registrationId,
      deviceId: claims.deviceId, platformId: this.store.issuer, platformOrigin: this.store.origin,
      deviceKeyFingerprint: claims.deviceKeyFingerprint };
    const binding = parsePlatformBusinessBinding({ ...subject, ...endpoint, bindingId: businessBindingId(subject),
      hostPublicKey: host.publicKey, hostKeyFingerprint: host.hostKeyFingerprint, expiresAt });
    requirePlatform(binding, 'authority/unavailable');
    return binding;
  }

  private insertOperation(operation: ControlOperation, hostId: string | null): ControlOperation {
    requirePlatform(parseControlOperation(operation), 'authority/unavailable');
    this.run('INSERT INTO platform_control_operations(operation_id,host_id,body,delivery_tracking) VALUES(?,?,?,1)',
      operation.operationId, hostId, platformCanonicalJson(operation));
    this.store.audit(operation.requestedAt, 'control.submit', operation.requestedBy, hostId, operation.operationId);
    return operation;
  }

  private localResult(operation: ControlOperation): ControlOperation {
    return { ...operation, status: 'applied', resultRevision: operation.desiredRevision };
  }

  private submitPhone(operation: ControlOperation, now: number): ControlOperation {
    requirePlatform(operation.type === 'registration.approval.set' || operation.type === 'registration.status.set');
    const row = this.phoneRow(operation.payload.registrationId);
    requirePlatform(row, 'resource/not-found');
    requirePlatform(row.revision === operation.expectedRevision, 'revision/conflict');
    const phone = this.readPhone(row);
    const restrictive = isRestrictiveControl(operation);
    const hosts = this.hostsForRegistration(phone.registrationId);
    if (!restrictive) for (const host of hosts) this.requireSettled(host);
    requirePlatform(phone.status !== 'revoked' || restrictive, 'permission/denied');
    if (operation.type === 'registration.approval.set') {
      phone.approval = operation.payload.approved ? 'approved' : 'rejected';
      phone.reviewedAt = now;
      phone.reviewedBy = operation.requestedBy;
    } else {
      requirePlatform(phone.status !== 'revoked' || operation.payload.status === 'revoked', 'permission/denied');
      phone.status = operation.payload.status;
    }
    if (phone.status !== 'enabled' || phone.approval !== 'approved') queueOverlayRevocation(this.store, phone.registrationId, now);
    phone.registrationEpoch = increment(phone.registrationEpoch);
    phone.updatedAt = now;
    requirePlatform(parsePhoneRegistration(phone), 'authority/unavailable');
    this.run('UPDATE platform_control_phones SET entity=?,status=?,revision=? WHERE registration_id=?',
      platformCanonicalJson(phone), phone.status, operation.desiredRevision, phone.registrationId);
    const result = this.insertOperation(this.localResult(operation), null);
    for (const host of hosts) this.queuePolicy(now, host, restrictive, restrictive ? {} : { registration: phone.registrationId }, result.operationId);
    return result;
  }

  private submitHost(operation: ControlOperation, now: number): ControlOperation {
    requirePlatform('hostId' in operation.payload);
    const host = this.host(operation.payload.hostId);
    requirePlatform(operation.expectedRevision === host.desiredRevision, 'revision/conflict');
    const restrictive = isRestrictiveControl(operation);
    const allowance: ProjectionAllowance = {};
    if (!restrictive) this.requireSettled(host);
    const supportedFixture = isVerifiedControlFixture(this.fixture, host.hostId, host.publicKey);
    let status: ControlOperation['status'] = 'pending_sync';
    let snapshotNeeded = host.mode !== null || (restrictive && host.pendingModeOperationId !== null);
    switch (operation.type) {
      case 'instance.mode.set':
        this.validateMode(host, operation);
        const claim = this.domains.claim(host.hostId);
        if (claim) requirePlatform(claim.operation_id === operation.operationId && operation.payload.mode === 'exclusive'
          && claim.owner_id === operation.payload.exclusiveOwnerAccountId && host.mode === null, 'instance/mode-blocked');
        if (claim || supportedFixture) host.pendingModeOperationId = operation.operationId;
        else status = 'blocked';
        snapshotNeeded = false;
        break;
      case 'session.owner.assign':
        requirePlatform(host.mode === 'shared' && host.approval === 'approved' && host.status === 'enabled', 'instance/mode-blocked');
        requirePlatform(this.member(host.hostId, operation.payload.ownerAccountId)?.status === 'enabled', 'permission/denied');
        this.activeAccount(operation.payload.ownerAccountId);
        if (!supportedFixture) status = 'blocked';
        else {
          requirePlatform(operation.payload.expectedAclRevision !== undefined);
          const report = this.freshSessionInventory(host, now);
          requirePlatform(report, 'revision/conflict');
          const candidate = report.sessions.find(session => session.sessionId === operation.payload.sessionId);
          requirePlatform(candidate, 'resource/not-found');
          requirePlatform(candidate.status === 'unassigned' && candidate.aclRevision === operation.payload.expectedAclRevision,
            'revision/conflict');
        }
        break;
      case 'instance.approval.set':
        requirePlatform(host.status !== 'revoked' || !operation.payload.approved, 'permission/denied');
        host.approval = operation.payload.approved ? 'approved' : 'rejected';
        host.hostEpoch = increment(host.hostEpoch);
        allowance.hostApproval = operation.payload.approved;
        break;
      case 'instance.status.set':
        requirePlatform(host.status !== 'revoked' || operation.payload.status === 'revoked', 'permission/denied');
        host.status = operation.payload.status;
        host.hostEpoch = increment(host.hostEpoch);
        allowance.hostStatus = operation.payload.status === 'enabled';
        break;
      case 'instance.member.set':
        this.setMember(now, host, operation.payload);
        if (!restrictive) allowance.member = operation.payload.accountId;
        break;
      case 'instance.phone-grant.set':
        this.setGrant(now, host, operation.payload);
        if (!restrictive) allowance.grant = operation.payload.registrationId;
        break;
      default:
        requirePlatform(false);
    }
    host.desiredRevision = operation.desiredRevision;
    host.updatedAt = now;
    this.writeHost(host);
    const hostOnly = operation.type === 'instance.mode.set' || operation.type === 'session.owner.assign';
    if (status === 'blocked') return this.insertOperation({ ...operation, status, error: 'instance/mode-blocked' }, host.hostId);
    if (!hostOnly && host.mode === null && !snapshotNeeded) return this.insertOperation(this.localResult(operation), host.hostId);
    const snapshot = snapshotNeeded && !restrictive ? this.buildSnapshot(host, operation.desiredRevision, now, allowance) : null;
    if (snapshotNeeded && !restrictive) requirePlatform(snapshot, 'authority/unavailable');
    const hostRow = this.hostRow(host.hostId)!;
    const deliveryOperation: ControlOperation = { ...operation, status, controlCursor: increment(hostRow.next_cursor) };
    this.enqueue(now, host, { kind: 'operation', operation: deliveryOperation }, snapshot, restrictive,
      snapshotNeeded && restrictive ? allowance : null);
    return this.insertOperation(deliveryOperation, host.hostId);
  }

  private hasPendingDelivery(hostId: string): boolean {
    return !!this.get(`SELECT 1 FROM platform_control_outbox WHERE host_id=?
      AND (ack IS NULL OR json_extract(ack,'$.status')='unknown') LIMIT 1`, hostId);
  }

  consoleHostSettled(host: PlatformInstance): boolean {
    return host.pendingModeOperationId === null && !this.hasPendingDelivery(host.hostId);
  }

  private requireSettled(host: PlatformInstance): void {
    requirePlatform(host.pendingModeOperationId === null, 'instance/mode-blocked');
    if (this.hasPendingDelivery(host.hostId)) throw new ControlSyncPendingError();
  }

  private validateMode(host: PlatformInstance, operation: Extract<ControlOperation, { type: 'instance.mode.set' }>): void {
    requirePlatform(host.approval === 'approved' && host.status === 'enabled', 'permission/denied');
    if (operation.payload.mode === 'exclusive') this.activeAccount(operation.payload.exclusiveOwnerAccountId);
    this.validateModeMembership(host, operation);
  }

  private validateModeMembership(host: PlatformInstance, operation: Extract<ControlOperation, { type: 'instance.mode.set' }>): void {
    const owner = operation.payload.exclusiveOwnerAccountId;
    if (owner !== null) {
      requirePlatform(this.members(host.hostId).every(member => member.status !== 'enabled' || member.accountId === owner), 'instance/mode-blocked');
    }
  }

  /** Self-consistency of the exact signed proposal an ACK confirms. */
  private validateProposalMembership(snapshot: HostPolicySnapshot, operation: Extract<ControlOperation, { type: 'instance.mode.set' }>): void {
    requirePlatform(snapshot.mode === operation.payload.mode
      && snapshot.exclusiveOwnerAccountId === operation.payload.exclusiveOwnerAccountId, 'authority/unavailable');
    if (operation.payload.mode === 'exclusive') {
      const owner = operation.payload.exclusiveOwnerAccountId;
      // The first confirmed policy is committed before any membership exists, so the owner
      // row is only required once one is present; no other enabled member may be present.
      requirePlatform(owner !== null
        && snapshot.members.every(member => member.status !== 'enabled' || member.accountId === owner),
      'authority/unavailable');
    }
  }

  private members(hostId: string): InstanceMembership[] {
    return this.all<{ entity: string }>('SELECT entity FROM platform_control_members WHERE host_id=? ORDER BY account_id', hostId)
      .map(row => {
        const member = parseInstanceMembership(JSON.parse(row.entity));
        requirePlatform(member, 'authority/unavailable');
        return member;
      });
  }

  private member(hostId: string, accountId: string): InstanceMembership | null {
    const row = this.get<{ entity: string }>('SELECT entity FROM platform_control_members WHERE host_id=? AND account_id=?', hostId, accountId);
    if (!row) return null;
    const member = parseInstanceMembership(JSON.parse(row.entity));
    requirePlatform(member, 'authority/unavailable');
    return member;
  }

  private setMember(now: number, host: PlatformInstance, payload: { accountId: string; status: PlatformStatus }): void {
    const claim = this.domains.claim(host.hostId);
    requirePlatform(!claim || claim.owner_id === payload.accountId, 'permission/denied');
    const member = this.member(host.hostId, payload.accountId);
    requirePlatform(this.account(payload.accountId), 'resource/not-found');
    if (payload.status === 'enabled') {
      this.activeAccount(payload.accountId);
      requirePlatform(host.mode !== null, 'instance/mode-blocked');
      requirePlatform(host.status === 'enabled' && host.approval === 'approved'
        && (host.mode !== 'exclusive' || host.exclusiveOwnerAccountId === payload.accountId), 'permission/denied');
    }
    const next = parseInstanceMembership({ schemaVersion: 1, hostId: host.hostId, accountId: payload.accountId,
      status: payload.status, membershipEpoch: member ? increment(member.membershipEpoch) : 1,
      createdAt: member?.createdAt ?? now, updatedAt: now });
    requirePlatform(next, 'authority/unavailable');
    this.run(`INSERT INTO platform_control_members(host_id,account_id,entity) VALUES(?,?,?)
      ON CONFLICT(host_id,account_id) DO UPDATE SET entity=excluded.entity`, next.hostId, next.accountId, platformCanonicalJson(next));
  }

  private setGrant(now: number, host: PlatformInstance, payload: PlatformSubject & { status: PlatformStatus }): void {
    const row = this.phoneRow(payload.registrationId);
    requirePlatform(row, 'resource/not-found');
    const phone = this.readPhone(row);
    const claim = this.domains.claim(host.hostId);
    requirePlatform(!claim || claim.owner_id === payload.accountId, 'permission/denied');
    const member = this.member(host.hostId, payload.accountId);
    requirePlatform(member && phone.accountId === payload.accountId && phone.deviceId === payload.deviceId, 'permission/denied');
    if (payload.status === 'enabled') {
      requirePlatform(host.mode !== null, 'instance/mode-blocked');
      requirePlatform(host.status === 'enabled' && host.approval === 'approved' && phone.status === 'enabled' && phone.approval === 'approved'
        && member.status === 'enabled' && (host.mode !== 'exclusive' || host.exclusiveOwnerAccountId === phone.accountId), 'permission/denied');
      this.activeAccount(phone.accountId);
    }
    const stored = this.get<GrantRow>('SELECT entity,device_id FROM platform_control_grants WHERE host_id=? AND registration_id=?', host.hostId, phone.registrationId);
    const grant = stored ? parsePhoneInstanceGrant(JSON.parse(stored.entity)) : null;
    requirePlatform(!stored || grant, 'authority/unavailable');
    const next = parsePhoneInstanceGrant({ schemaVersion: 1, hostId: host.hostId, accountId: phone.accountId, registrationId: phone.registrationId,
      status: payload.status, grantEpoch: grant ? increment(grant.grantEpoch) : 1, createdAt: grant?.createdAt ?? now, updatedAt: now });
    requirePlatform(next, 'authority/unavailable');
    this.run(`INSERT INTO platform_control_grants(host_id,registration_id,account_id,device_id,entity) VALUES(?,?,?,?,?)
      ON CONFLICT(host_id,registration_id) DO UPDATE SET entity=excluded.entity`, next.hostId, next.registrationId,
    next.accountId, phone.deviceId, platformCanonicalJson(next));
  }

  private hostsForRegistration(registrationId: string): PlatformInstance[] {
    return this.all<{ host_id: string }>('SELECT host_id FROM platform_control_grants WHERE registration_id=? ORDER BY host_id', registrationId)
      .map(row => this.host(row.host_id));
  }

  /** Published revisions are immutable. Default lookup is the last host-confirmed snapshot. */
  snapshot(hostId: string, revision?: number): HostPolicySnapshot | null {
    const host = this.host(hostId);
    const target = revision ?? host.appliedRevision;
    requirePlatform(platformInteger(target));
    const row = this.get<{ body: string }>('SELECT body FROM platform_control_policies WHERE host_id=? AND revision=?', hostId, target);
    if (!row) return null;
    const snapshot = parseHostPolicySnapshot(JSON.parse(row.body));
    requirePlatform(snapshot, 'authority/unavailable');
    return snapshot;
  }

  private buildSnapshot(host: PlatformInstance, revision: number, now: number, allowance: ProjectionAllowance = {}): HostPolicySnapshot | null {
    if (host.mode === null) return null;
    const old = this.snapshot(host.hostId, host.appliedRevision);
    const oldMembers = new Map(old?.members.map(member => [member.accountId, member]));
    const oldGrants = new Map(old?.phoneGrants.map(grant => [grant.registrationId, grant]));
    const oldEpochs = new Map(old?.subjectEpochs.map(epoch => [epoch.registrationId, epoch]));
    // Restrictive snapshots can cross unresolved operations. Copy old positive fields unless this
    // revision explicitly admits the positive change. Always include known restrictions and epochs.
    const members = this.members(host.hostId).flatMap(member => {
      const prior = oldMembers.get(member.accountId);
      const status = member.status === 'enabled' && member.accountId !== allowance.member
        ? prior?.status : member.status;
      return status ? [{ accountId: member.accountId, status, membershipEpoch: member.membershipEpoch }] : [];
    });
    const projectedMembers = new Map(members.map(member => [member.accountId, member]));
    const phoneGrants: HostPolicySnapshot['phoneGrants'] = [];
    const subjectEpochs: HostPolicySnapshot['subjectEpochs'] = [];
    const grants = this.all<GrantRow>('SELECT entity,device_id FROM platform_control_grants WHERE host_id=? ORDER BY registration_id', host.hostId);
    for (const row of grants) {
      const grant = parsePhoneInstanceGrant(JSON.parse(row.entity));
      requirePlatform(grant, 'authority/unavailable');
      const prior = oldGrants.get(grant.registrationId);
      const member = projectedMembers.get(grant.accountId);
      const status = grant.status === 'enabled' && grant.registrationId !== allowance.grant ? prior?.status : grant.status;
      if (!status || !member) continue;
      const phoneRow = this.phoneRow(grant.registrationId);
      const account = this.account(grant.accountId);
      requirePlatform(phoneRow && account, 'authority/unavailable');
      const phone = this.readPhone(phoneRow);
      const oldEpoch = oldEpochs.get(grant.registrationId);
      const subject = { accountId: grant.accountId, hostId: grant.hostId, registrationId: grant.registrationId, deviceId: row.device_id };
      phoneGrants.push({ ...subject, status, grantEpoch: grant.grantEpoch });
      const accountEnabled = account.status === 'active' && grant.accountId !== allowance.deniedAccount
        && (grant.accountId === allowance.account || oldEpoch?.accountStatus === 'active' || !oldEpoch);
      subjectEpochs.push({ ...subject,
        accountStatus: accountEnabled ? 'active' : 'disabled',
        registrationStatus: phone.status === 'enabled' && grant.registrationId !== allowance.registration && oldEpoch ? oldEpoch.registrationStatus : phone.status,
        registrationApproval: phone.approval === 'approved' && grant.registrationId !== allowance.registration && oldEpoch ? oldEpoch.registrationApproval : phone.approval,
        authEpoch: { account: account.account_epoch, host: host.hostEpoch, registration: phone.registrationEpoch,
          membership: member.membershipEpoch, grant: grant.grantEpoch } });
    }
    const revokedLoginSessions = this.all<{ body: string }>(`SELECT body FROM platform_control_revocations
      WHERE host_id=? AND retain_until>? ORDER BY login_session_id`, host.hostId, now).map(row => {
      const revocation = parseLoginRevocation(JSON.parse(row.body));
      requirePlatform(revocation, 'authority/unavailable');
      return revocation;
    });
    const claim = this.domains.claim(host.hostId);
    const expiresAt = Math.min(now + PLATFORM_MAX_LIFETIME_MS, this.policySigningDeadline());
    requirePlatform(expiresAt > now, 'authority/unavailable');
    const policy = parseHostPolicySnapshot({ schemaVersion: 1, hostId: host.hostId, policyRevision: revision,
      ...(claim ? {fixedOwnerDomainId: claim.domain_id} : {}),
      mode: host.mode, exclusiveOwnerAccountId: host.exclusiveOwnerAccountId,
      hostEpoch: host.hostEpoch,
      hostStatus: old && host.status === 'enabled' && !allowance.hostStatus ? old.hostStatus : host.status,
      hostApproval: old && host.approval === 'approved' && !allowance.hostApproval ? old.hostApproval : host.approval,
      issuedAt: now, expiresAt, members, phoneGrants, subjectEpochs, revokedLoginSessions });
    if (!policy) return null;
    try {
      // Leave room for the signing context and delivery envelope within the canonical limit.
      if (Buffer.byteLength(platformCanonicalJson(policy)) > PLATFORM_MAX_SIGNED_BYTES - 8192) return null;
    } catch (error) {
      if (error instanceof TypeError) return null;
      throw error;
    }
    return policy;
  }

  private persistSnapshot(snapshot: HostPolicySnapshot): void {
    const body = platformCanonicalJson(snapshot);
    const existing = this.get<{ body: string }>('SELECT body FROM platform_control_policies WHERE host_id=? AND revision=?',
      snapshot.hostId, snapshot.policyRevision);
    if (existing) requirePlatform(existing.body === body, 'revision/conflict');
    else this.run('INSERT INTO platform_control_policies(host_id,revision,body) VALUES(?,?,?)', snapshot.hostId, snapshot.policyRevision, body);
  }

  private enqueue(now: number, host: PlatformInstance, intent: QueueIntent, snapshot: HostPolicySnapshot | null,
    restrictive: boolean, projection: ProjectionAllowance | null = null, parentOperationId: string | null = null): void {
    const row = this.hostRow(host.hostId);
    requirePlatform(row, 'authority/unavailable');
    const cursor = increment(row.next_cursor);
    const base = { cursor, desiredRevision: host.desiredRevision, baseAppliedRevision: host.appliedRevision, snapshot };
    const delivery: ControlDelivery = intent.kind === 'operation'
      ? { ...base, ...intent, operationId: intent.operation.operationId }
      : intent.kind === 'login-revocation' ? { ...base, ...intent, operationId: intent.revocation.operationId }
      : { ...base, ...intent };
    if (snapshot) this.persistSnapshot(snapshot);
    this.run(`INSERT INTO platform_control_outbox(host_id,cursor,operation_id,revision,restrictive,projection,body,parent_operation_id,queued_at)
      VALUES(?,?,?,?,?,?,?,?,?)`, host.hostId, cursor, delivery.operationId, delivery.desiredRevision, Number(restrictive),
      projection === null ? null : platformCanonicalJson(projection), platformCanonicalJson(delivery), parentOperationId, now);
    this.run('UPDATE platform_control_hosts SET next_cursor=? WHERE host_id=?', cursor, host.hostId);
  }

  private queuePolicy(now: number, host: PlatformInstance, restrictive: boolean, allowance: ProjectionAllowance = {}, parentOperationId?: string): void {
    host.desiredRevision = increment(host.desiredRevision);
    host.updatedAt = now;
    this.writeHost(host);
    if (host.mode === null && !(restrictive && host.pendingModeOperationId !== null)) return;
    const policy = restrictive ? null : this.buildSnapshot(host, host.desiredRevision, now, allowance);
    if (!restrictive) requirePlatform(policy, 'authority/unavailable');
    this.enqueue(now, host, { kind: 'policy', operationId: platformId('op_') }, policy, restrictive,
      restrictive ? allowance : null, parentOperationId);
  }

  /** Invoked after account status/role or password epoch changes, in the account transaction. */
  projectAccountPolicy(now: number, accountId: string, parentOperationId?: string): void {
    this.store.transaction(transactionNow => {
      requirePlatform(now === transactionNow, 'authority/unavailable');
      const account = this.account(accountId);
      requirePlatform(account, 'authority/unavailable');
      if (account.status !== 'active') {
        for (const phone of this.all<{ registration_id: string }>('SELECT registration_id FROM platform_control_phones WHERE account_id=?', accountId)) {
          queueOverlayRevocation(this.store, phone.registration_id, now);
        }
      }
      const projection = account.status === 'active' ? { account: accountId } : { deniedAccount: accountId };
      for (const row of this.all<{ host_id: string }>(`SELECT host_id FROM platform_control_members WHERE account_id=? ORDER BY host_id`, accountId)) {
        this.queuePolicy(now, this.host(row.host_id), true, projection, parentOperationId);
      }
    });
  }

  /** Project only hosts on which this login actually received a signed lease. */
  projectLoginRevocation(now: number, accountId: string, loginSessionId: string, revokedAt = now, parentOperationId?: string): void {
    this.store.transaction(transactionNow => {
      const login = this.login(loginSessionId);
      requirePlatform(now === transactionNow && login?.account_id === accountId && login.revoked_at === revokedAt, 'authority/unavailable');
      for (const row of this.all<{ host_id: string; expires_at: number }>(`SELECT host_id,expires_at FROM platform_control_lease_max
        WHERE login_session_id=? AND account_id=? ORDER BY host_id`, loginSessionId, accountId)) {
        const stored = this.get<{ body: string }>(`SELECT body FROM platform_control_revocations WHERE host_id=? AND login_session_id=?`, row.host_id, loginSessionId);
        if (stored) {
          const previous = parseLoginRevocation(JSON.parse(stored.body));
          requirePlatform(previous && previous.accountId === accountId && previous.revokedAt === revokedAt
            && previous.maxIssuedLeaseExpiresAt >= row.expires_at, 'authority/unavailable');
          continue;
        }
        const retainUntil = platformRevocationRetainUntil(row.expires_at, revokedAt);
        // A retry after cleanup must not allocate another operation for the expired window.
        if (retainUntil <= now) continue;
        const revocation = parseLoginRevocation({ schemaVersion: 1, hostId: row.host_id, accountId, loginSessionId,
          operationId: platformId('op_'), revokedAt, maxIssuedLeaseExpiresAt: row.expires_at, retainUntil });
        requirePlatform(revocation, 'authority/unavailable');
        const host = this.host(row.host_id);
        host.desiredRevision = increment(host.desiredRevision);
        host.updatedAt = now;
        this.writeHost(host);
        // Revocation signing needs only its own lifetime. Later policy snapshots include live rows.
        this.enqueue(now, host, { kind: 'login-revocation', revocation }, null, true, null, parentOperationId);
        this.run(`INSERT INTO platform_control_revocations(host_id,login_session_id,retain_until,body) VALUES(?,?,?,?)`,
          row.host_id, loginSessionId, retainUntil, platformCanonicalJson(revocation));
        this.store.audit(now, 'control.login-revocation', accountId, row.host_id, revocation.operationId);
      }
    });
  }

  /** Live revocations for one login, for signing within the account transaction. */
  loginRevocations(loginSessionId: string): LoginRevocation[] {
    return this.store.transaction(now => this.all<{ body: string }>(`
      SELECT r.body FROM platform_control_lease_max l
      JOIN platform_control_revocations r ON r.host_id=l.host_id AND r.login_session_id=l.login_session_id
      WHERE l.login_session_id=? AND r.retain_until>? ORDER BY l.host_id`, loginSessionId, now).map(row => {
      const revocation = parseLoginRevocation(JSON.parse(row.body));
      requirePlatform(revocation, 'authority/unavailable');
      return revocation;
    }));
  }

  private delivery(row: DeliveryRow): ControlDelivery {
    return JSON.parse(row.body) as ControlDelivery;
  }

  private boundUnsentPolicy(host: PlatformInstance, hostRow: HostRow, row: DeliveryRow, delivery: ControlDelivery, now: number): ControlDelivery {
    const policy = delivery.snapshot;
    if (!policy || policy.expiresAt <= now || row.ack !== null || row.projection !== null || row.cursor <= hostRow.delivered_cursor
      || policy.policyRevision <= host.appliedRevision) return delivery;
    const expiresAt = this.policySigningDeadline();
    if (expiresAt >= policy.expiresAt) return delivery;
    if (this.get(`SELECT 1 FROM platform_signed_delivery WHERE purpose='host-policy' AND object_id=?`, `${host.hostId}:${policy.policyRevision}`)) return delivery;
    requirePlatform(expiresAt > now && policy.hostId === host.hostId && policy.policyRevision === delivery.desiredRevision
      && row.cursor === delivery.cursor, 'authority/unavailable');

    // Older gateways queued full-duration policies even when the active keyset could not sign them.
    // Reduce only the lifetime of a policy that has never been signed or offered.
    const bounded = parseHostPolicySnapshot({ ...policy, expiresAt });
    requirePlatform(bounded, 'authority/unavailable');
    const change = this.store.db.prepare('UPDATE platform_control_policies SET body=? WHERE host_id=? AND revision=? AND body=?')
      .run(platformCanonicalJson(bounded), host.hostId, policy.policyRevision, platformCanonicalJson(policy));
    requirePlatform(change.changes === 1, 'authority/unavailable');
    const prepared = { ...delivery, snapshot: bounded };
    const outboxChange = this.store.db.prepare('UPDATE platform_control_outbox SET body=? WHERE host_id=? AND cursor=? AND body=? AND ack IS NULL')
      .run(platformCanonicalJson(prepared), host.hostId, row.cursor, row.body);
    requirePlatform(outboxChange.changes === 1, 'authority/unavailable');
    return prepared;
  }

  private materializeDelivery(host: PlatformInstance, hostRow: HostRow, row: DeliveryRow, now: number): ControlDelivery {
    const delivery = this.boundUnsentPolicy(host, hostRow, row, this.delivery(row), now);
    if (delivery.kind === 'operation' && delivery.operation.type === 'instance.mode.set'
      && delivery.snapshot === null && delivery.baseAppliedRevision === host.appliedRevision) {
      // A mode result is only accepted by the host after it durably holds the exact target
      // policy. Freeze the center-signed proposal in the original outbox row so the ACK can
      // only confirm bytes the host already committed. Immutable until the ACK is consumed.
      const target: PlatformInstance = { ...host, mode: delivery.operation.payload.mode,
        exclusiveOwnerAccountId: delivery.operation.payload.exclusiveOwnerAccountId,
        hostEpoch: increment(host.hostEpoch) };
      const snapshot = this.buildSnapshot(target, delivery.desiredRevision, now);
      if (!snapshot) return delivery;
      const prepared = { ...delivery, snapshot };
      this.run('UPDATE platform_control_outbox SET body=? WHERE host_id=? AND cursor=?',
        platformCanonicalJson(prepared), host.hostId, row.cursor);
      return prepared;
    }
    if (row.projection === null) return delivery;
    const allowance = JSON.parse(row.projection) as ProjectionAllowance;
    // Freeze the restrictive projection only when it is first offered. A preceding operation
    // might have just been applied, and its confirmed permissions must survive this revision.
    const snapshot = this.buildSnapshot(host, delivery.desiredRevision, now, allowance);
    const projected = { ...delivery, baseAppliedRevision: host.appliedRevision, snapshot };
    if (snapshot) this.persistSnapshot(snapshot);
    this.run('UPDATE platform_control_outbox SET projection=NULL,body=? WHERE host_id=? AND cursor=?',
      platformCanonicalJson(projected), host.hostId, row.cursor);
    return projected;
  }

  private cleanupRevocations(hostId: string, now: number): void {
    // Keep the outbox and signing tombstones. An unknown ACK still needs reconciliation.
    this.run(`DELETE FROM platform_control_revocations WHERE host_id=? AND login_session_id IN (
      SELECT r.login_session_id FROM platform_control_revocations r
      JOIN platform_control_outbox o ON o.host_id=r.host_id AND o.operation_id=json_extract(r.body,'$.operationId')
      WHERE r.host_id=? AND r.retain_until<=?
        AND json_extract(o.ack,'$.status') IN ('applied','blocked','failed')
      ORDER BY r.retain_until,r.login_session_id LIMIT 100
    )`, hostId, hostId, now);
  }

  /** One unconsumed head and one durable result for the supplied IDs, regardless of the requested limit. */
  poll(hostId: string, afterCursor = 0, limit = 1, reconcileOperationIds: readonly string[] = []): ControlPoll {
    return this.store.transaction(now => {
      const row = this.hostRow(hostId);
      requirePlatform(row, 'resource/not-found');
      requirePlatform(platformInteger(afterCursor) && platformInteger(limit) && limit > 0 && limit <= 100
        && Array.isArray(reconcileOperationIds) && reconcileOperationIds.length <= 100
        && reconcileOperationIds.every(id => prefixedId(id, 'op_')));
      // Do not honor a caller's attempt to skip a cursor that lacks a durable ACK.
      requirePlatform(afterCursor <= row.consumed_cursor, 'revision/conflict');
      const host = this.host(hostId);
      this.cleanupRevocations(hostId, now);
      const current = this.snapshot(hostId);
      if (current && current.expiresAt <= now && row.next_cursor === row.consumed_cursor
        && host.pendingModeOperationId === null && (this.fixedConfirmed(host) || isVerifiedControlFixture(this.fixture, hostId, host.publicKey))) {
        this.queuePolicy(now, host, true);
      }
      const next = this.get<DeliveryRow>(`SELECT cursor,body,ack,restrictive,projection FROM platform_control_outbox
        WHERE host_id=? AND cursor>? ORDER BY cursor LIMIT 1`, hostId, row.consumed_cursor);
      const deliveries = next ? [this.materializeDelivery(host, row, next, now)] : [];
      const restriction = this.get<{ revision: number | null }>(`SELECT MAX(revision) AS revision
        FROM platform_control_outbox WHERE host_id=? AND restrictive=1 AND (ack IS NULL OR
          (revision>? AND json_extract(ack,'$.status')<>'applied'))`, hostId, host.appliedRevision);
      const requested = reconcileOperationIds.length === 0 ? undefined : this.get<DeliveryRow & { ack: string }>(`
        SELECT cursor,body,ack,restrictive,projection FROM platform_control_outbox
        WHERE host_id=? AND operation_id IN (SELECT value FROM json_each(?)) AND ack IS NOT NULL
        ORDER BY cursor LIMIT 1`, hostId, JSON.stringify(reconcileOperationIds));
      const reconciliation: ControlDeliveryResult[] = [];
      if (requested) {
        const delivery = this.delivery(requested);
        reconciliation.push({ delivery, ack: JSON.parse(requested.ack) as ControlAck,
          operation: delivery.kind === 'operation' ? this.storedOperation(delivery.operationId) : null });
      }
      const last = deliveries.at(-1);
      if (last && last.cursor > row.delivered_cursor) {
        this.run('UPDATE platform_control_hosts SET delivered_cursor=? WHERE host_id=?', last.cursor, hostId);
        for (const delivery of deliveries) {
          if (delivery.cursor <= row.delivered_cursor || delivery.kind !== 'operation') continue;
          const operation = this.storedOperation(delivery.operationId);
          if (operation?.status === 'pending_sync') this.writeOperation({ ...operation, status: 'applying', updatedAt: now });
        }
      }
      const result: ControlPoll = { desiredRevision: host.desiredRevision, appliedRevision: host.appliedRevision,
        controlCursor: row.consumed_cursor, restrictionPendingRevision: restriction?.revision ?? null, deliveries, reconciliation };
      const claim = this.domains.claim(hostId);
      if (claim) {
        // Only grants the owner actually holds in the applied policy are offered back to the host.
        const applied = new Set((current?.phoneGrants ?? []).filter(grant => grant.status === 'enabled'
          && grant.accountId === claim.owner_id).map(grant => grant.registrationId));
        const phones = this.all<{ registration_id: string; account_id: string; device_id: string; entity: string; revision: number }>(`
          SELECT g.registration_id,g.account_id,g.device_id,p.entity,p.revision FROM platform_control_grants g
          JOIN platform_control_phones p ON p.registration_id=g.registration_id
          WHERE g.host_id=? AND g.account_id=? ORDER BY g.registration_id`, hostId, claim.owner_id);
        result.fixedOwnerCheckpoint = { domainId: claim.domain_id, ownerId: claim.owner_id,
          policyRevision: host.appliedRevision, controlCursor: row.consumed_cursor };
        result.phoneBindings = phones.filter(phone => applied.has(phone.registration_id)).map(phone => {
          const registration = this.readPhone({ entity: phone.entity, revision: phone.revision });
          const subject = { accountId: registration.accountId, hostId, registrationId: registration.registrationId,
            deviceId: registration.deviceId, platformId: this.store.issuer, platformOrigin: this.store.origin,
            deviceKeyFingerprint: registration.deviceKeyFingerprint };
          return { bindingId: businessBindingId(subject), accountId: registration.accountId,
            registrationId: registration.registrationId, deviceId: registration.deviceId, publicKey: registration.publicKey };
        });
      } else if (this.sharedFixture(host) && current && current.expiresAt > now) {
        result.phoneBindings = this.sharedPhoneBindings(host, current);
      }
      return result;
    });
  }

  private sharedPhoneBindings(host: PlatformInstance, policy: HostPolicySnapshot): NonNullable<ControlPoll['phoneBindings']> {
    if (policy.mode !== 'shared' || policy.hostEpoch !== host.hostEpoch) return [];
    const members = new Map(this.members(host.hostId).map(member => [member.accountId, member]));
    const policyMembers = new Map(policy.members.map(member => [member.accountId, member]));
    const policyGrants = new Map(policy.phoneGrants.map(grant => [grant.registrationId, grant]));
    const policyEpochs = new Map(policy.subjectEpochs.map(epoch => [epoch.registrationId, epoch]));
    const phones = this.all<GrantRow & { phone_entity: string; revision: number }>(`SELECT g.entity,g.device_id,
      p.entity AS phone_entity,p.revision FROM platform_control_grants g
      JOIN platform_control_phones p ON p.registration_id=g.registration_id WHERE g.host_id=? ORDER BY g.registration_id`, host.hostId);
    return phones.flatMap(row => {
      const grant = parsePhoneInstanceGrant(JSON.parse(row.entity));
      requirePlatform(grant, 'authority/unavailable');
      const phone = this.readPhone({ entity: row.phone_entity, revision: row.revision });
      const account = this.account(grant.accountId);
      const member = members.get(grant.accountId);
      const appliedMember = policyMembers.get(grant.accountId);
      const appliedGrant = policyGrants.get(grant.registrationId);
      const epoch = policyEpochs.get(grant.registrationId);
      if (grant.status !== 'enabled' || grant.hostId !== host.hostId || phone.accountId !== grant.accountId
        || phone.registrationId !== grant.registrationId || phone.deviceId !== row.device_id || phone.status !== 'enabled'
        || phone.approval !== 'approved' || account?.status !== 'active' || member?.status !== 'enabled'
        || appliedMember?.status !== 'enabled' || appliedMember.membershipEpoch !== member.membershipEpoch
        || appliedGrant?.status !== 'enabled' || appliedGrant.grantEpoch !== grant.grantEpoch
        || appliedGrant.accountId !== grant.accountId || appliedGrant.deviceId !== phone.deviceId
        || epoch?.accountStatus !== 'active' || epoch.registrationStatus !== 'enabled'
        || epoch.registrationApproval !== 'approved' || !platformEpochsEqual(epoch.authEpoch,
          { account: account.account_epoch, host: host.hostEpoch, registration: phone.registrationEpoch,
            membership: member.membershipEpoch, grant: grant.grantEpoch })) return [];
      const subject = { accountId: phone.accountId, hostId: host.hostId, registrationId: phone.registrationId,
        deviceId: phone.deviceId, platformId: this.store.issuer, platformOrigin: this.store.origin,
        deviceKeyFingerprint: phone.deviceKeyFingerprint };
      return [{ bindingId: businessBindingId(subject), accountId: phone.accountId,
        registrationId: phone.registrationId, deviceId: phone.deviceId, publicKey: phone.publicKey }];
    });
  }

  private writeOperation(operation: ControlOperation): ControlOperation {
    requirePlatform(parseControlOperation(operation), 'authority/unavailable');
    this.run('UPDATE platform_control_operations SET body=? WHERE operation_id=?', platformCanonicalJson(operation), operation.operationId);
    return operation;
  }

  ack(hostId: string, ack: ControlAck): ControlDeliveryResult {
    return this.store.transaction(now => {
      requirePlatform(platformExact(ack, { operationId: id => prefixedId(id, 'op_'),
        status: status => ['applied', 'blocked', 'failed', 'unknown'].some(s => s === status),
        resultRevision: revision => revision === null || platformInteger(revision), controlCursor: platformInteger,
        resultDigest: digestCheck, error: error => error === null || PLATFORM_ERROR_CODES.some(code => code === error) }));
      requirePlatform((ack.status === 'applied') === (ack.resultRevision !== null)
        && (ack.status === 'blocked' || ack.status === 'failed') === (ack.error !== null));
      const hostRow = this.hostRow(hostId);
      requirePlatform(hostRow, 'resource/not-found');
      const host = this.host(hostId);
      const row = this.get<DeliveryRow>(`SELECT cursor,body,ack,restrictive,projection FROM platform_control_outbox WHERE host_id=? AND operation_id=?`, hostId, ack.operationId);
      requirePlatform(row, 'resource/not-found');
      requirePlatform(row.cursor === ack.controlCursor && row.cursor <= hostRow.delivered_cursor, 'revision/conflict');
      if (row.ack === null) requirePlatform(row.cursor === increment(hostRow.consumed_cursor), 'revision/conflict');
      const delivery = this.delivery(row);
      const { resultDigest, ...result } = ack;
      requirePlatform(resultDigest === controlAckResultDigest(hostId, delivery, result), 'operation/conflict');
      let operation = delivery.kind === 'operation' ? this.storedOperation(delivery.operationId) : null;
      const body = platformCanonicalJson(ack);
      if (row.ack === body) return { delivery, ack, operation };
      if (row.ack !== null) {
        const previous = JSON.parse(row.ack) as ControlAck;
        requirePlatform(previous.status === 'unknown' && ack.status !== 'unknown', 'operation/conflict');
      }

      if (ack.status === 'applied') {
        const claim = this.domains.claim(hostId);
        const initial = claim && operation?.operationId === claim.operation_id && operation.type === 'instance.mode.set'
          && operation.payload.mode === 'exclusive' && operation.payload.exclusiveOwnerAccountId === claim.owner_id
          && delivery.snapshot?.fixedOwnerDomainId === claim.domain_id && host.mode === null;
        requirePlatform(initial || this.fixedConfirmed(host) || isVerifiedControlFixture(this.fixture, hostId, host.publicKey), 'instance/mode-blocked');
        requirePlatform(ack.resultRevision === delivery.desiredRevision, 'revision/conflict');
        // A standalone revocation records its own result even if a later policy was applied.
        if (delivery.kind !== 'login-revocation' || delivery.snapshot) {
          requirePlatform(delivery.desiredRevision > host.appliedRevision, 'revision/conflict');
        }
        let snapshot = delivery.snapshot;
        if (operation?.type === 'instance.mode.set') {
          requirePlatform(host.pendingModeOperationId === operation.operationId
            && host.appliedRevision === delivery.baseAppliedRevision
            && delivery.desiredRevision === operation.desiredRevision
            && operation.expectedRevision + 1 === delivery.desiredRevision, 'revision/conflict');
          // The applied mode is exactly the center-signed proposal carried by the delivery.
          // The host could only ACK after durably committing those bytes, so rebuilds are
          // prohibited here; later restrictions travel as their own higher revisions.
          const proposal = delivery.snapshot;
          requirePlatform(proposal !== null && proposal.hostId === host.hostId
            && proposal.policyRevision === delivery.desiredRevision
            && proposal.mode === operation.payload.mode
            && proposal.exclusiveOwnerAccountId === operation.payload.exclusiveOwnerAccountId,
          'revision/conflict');
          if (row.ack !== null) {
            // A later delivered-but-unresolved full snapshot already supersedes this result.
            const unresolvedPolicy = this.get(`SELECT 1 FROM platform_control_outbox
              WHERE host_id=? AND cursor>? AND json_type(body,'$.snapshot')='object'
                AND (ack IS NULL OR json_extract(ack,'$.status')='unknown') LIMIT 1`, hostId, row.cursor);
            requirePlatform(!unresolvedPolicy, 'revision/conflict');
          }
          this.validateProposalMembership(proposal, operation);
          host.mode = proposal.mode;
          host.exclusiveOwnerAccountId = proposal.exclusiveOwnerAccountId;
          host.hostEpoch = Math.max(host.hostEpoch, proposal.hostEpoch);
          snapshot = proposal;
          this.persistSnapshot(proposal);
        } else if (!row.restrictive) {
          requirePlatform(host.appliedRevision === delivery.baseAppliedRevision, 'revision/conflict');
        }
        if (snapshot) {
          const prior = this.snapshot(hostId);
          // A durable result can arrive after its policy expires. Admission still checks current time.
          const projectedAt = snapshot.issuedAt;
          const install = prior ? decidePlatformPolicyInstall(prior, snapshot,
            { now: projectedAt, lastTrustedNow: projectedAt, trusted: true }) : null;
          if (install && !install.ok) requirePlatform(false, install.error);
          host.appliedRevision = snapshot.policyRevision;
          host.policyIssuedAt = snapshot.issuedAt;
          host.policyExpiresAt = snapshot.expiresAt;
        } else {
          // Standalone revocations can take effect even when a new policy cannot be represented.
          requirePlatform(delivery.kind === 'login-revocation', 'authority/unavailable');
        }
      }
      if (operation?.type === 'instance.mode.set' && ack.status !== 'unknown'
        && host.pendingModeOperationId === operation.operationId) host.pendingModeOperationId = null;
      if (operation) operation = this.writeOperation({ ...operation, status: ack.status, resultRevision: ack.resultRevision,
        error: ack.error, updatedAt: now, lastReconciledAt: row.ack === null ? operation.lastReconciledAt : now });
      this.run('UPDATE platform_control_outbox SET ack=?,ack_at=? WHERE host_id=? AND cursor=?',
        body, ack.status === 'unknown' ? null : now, hostId, row.cursor);
      if (row.ack === null) this.run('UPDATE platform_control_hosts SET consumed_cursor=? WHERE host_id=?', row.cursor, hostId);
      host.updatedAt = now;
      this.writeHost(host);
      this.store.audit(now, 'control.ack', hostId, delivery.operationId, ack.status);
      this.cleanupRevocations(hostId, now);
      return { delivery, ack, operation };
    });
  }

  private hasUnrepresentableRestriction(host: PlatformInstance): boolean {
    return !!this.get(`SELECT 1 FROM platform_control_outbox WHERE host_id=? AND revision>?
      AND restrictive=1 AND projection IS NULL AND json_type(body,'$.snapshot')='null'
      AND json_extract(body,'$.kind')<>'login-revocation' LIMIT 1`, host.hostId, host.appliedRevision);
  }

  private liveLeaseSubject(input: LeaseEligibilityInput, now: number, requireAccessToken: boolean): {
    claims: Omit<BusinessLease, 'leaseId'>; snapshot: HostPolicySnapshot;
  } {
      const account = this.activeAccount(input.accountId);
      const login = this.login(input.loginSessionId);
      requirePlatform(login?.account_id === input.accountId && login.client_type === 'app'
        && login.revoked_at === null, 'auth/invalid');
      requirePlatform(login.absolute_expires_at > now && (!requireAccessToken || login.access_expires_at > now), 'auth/expired');
      // Callers must not learn whether another account's host exists: an unknown host is
      // reported exactly like a missing membership.
      if (!this.hostRow(input.hostId)) throw new LeasePermissionError('missing-member');
      const host = this.host(input.hostId);
      requirePlatform(this.fixedConfirmed(host) || isVerifiedControlFixture(this.fixture, host.hostId, host.publicKey), 'instance/mode-blocked');
      requirePlatform(host.mode !== null && host.pendingModeOperationId === null, 'instance/mode-blocked');
      requirePlatform(!this.hasUnrepresentableRestriction(host), 'authority/unavailable');
      requirePlatform(host.status === 'enabled' && host.approval === 'approved'
        && (host.mode !== 'exclusive' || host.exclusiveOwnerAccountId === input.accountId), 'permission/denied');
      const phoneRow = this.phoneRow(input.registrationId);
      requirePlatform(phoneRow, 'resource/not-found');
      const phone = this.readPhone(phoneRow);
      requirePlatform(phone.accountId === input.accountId && phone.deviceKeyFingerprint === login.device_key_fingerprint, 'permission/denied');
      requirePlatform(phone.approval === 'approved' && phone.status === 'enabled', 'device/not-approved');
      const member = this.member(input.hostId, input.accountId);
      // A missing or disabled membership is reported exactly like an unknown host (see above).
      if (member?.status !== 'enabled') throw new LeasePermissionError('missing-member');
      const grantRow = this.get<GrantRow>('SELECT entity,device_id FROM platform_control_grants WHERE host_id=? AND registration_id=?', input.hostId, input.registrationId);
      const grant = grantRow ? parsePhoneInstanceGrant(JSON.parse(grantRow.entity)) : null;
      if (grant?.status !== 'enabled' || grantRow?.device_id !== phone.deviceId || grant.accountId !== input.accountId
        || grant.hostId !== input.hostId || grant.registrationId !== input.registrationId) {
        throw new LeasePermissionError('missing-phone-grant');
      }
      const snapshot = this.snapshot(host.hostId);
      requirePlatform(snapshot && snapshot.expiresAt > now, 'auth/expired');
      const authEpoch = { account: account.account_epoch, host: host.hostEpoch, registration: phone.registrationEpoch,
        membership: member.membershipEpoch, grant: grant.grantEpoch };
      const subject = { accountId: input.accountId, hostId: input.hostId, registrationId: input.registrationId, deviceId: phone.deviceId };
      const matches = (s: PlatformSubject) => s.accountId === subject.accountId && s.hostId === subject.hostId
        && s.registrationId === subject.registrationId && s.deviceId === subject.deviceId;
      const appliedMember = snapshot.members.find(m => m.accountId === account.account_id);
      const appliedGrant = snapshot.phoneGrants.find(matches);
      const appliedEpoch = snapshot.subjectEpochs.find(matches);
      requirePlatform(snapshot.mode === host.mode && snapshot.exclusiveOwnerAccountId === host.exclusiveOwnerAccountId
        && snapshot.hostStatus === 'enabled' && snapshot.hostApproval === 'approved' && snapshot.hostEpoch === host.hostEpoch
        && appliedMember?.status === 'enabled' && appliedMember.membershipEpoch === authEpoch.membership
        && appliedGrant?.status === 'enabled' && appliedGrant.grantEpoch === authEpoch.grant && appliedEpoch?.accountStatus === 'active'
        && appliedEpoch.registrationStatus === 'enabled' && appliedEpoch.registrationApproval === 'approved'
        && platformEpochsEqual(appliedEpoch.authEpoch, authEpoch)
        && !snapshot.revokedLoginSessions.some(r => r.loginSessionId === input.loginSessionId), 'permission/denied');
      return { snapshot, claims: { ...subject, schemaVersion: 1, loginSessionId: input.loginSessionId,
        deviceKeyFingerprint: phone.deviceKeyFingerprint, authEpoch, policyRevision: snapshot.policyRevision, issuedAt: now,
        expiresAt: platformLeaseExpiresAt(now, login.absolute_expires_at), loginAbsoluteExpiresAt: login.absolute_expires_at } };
  }

  /** Require an applied host mode and policy before accepting push authorization from the host. */
  pushPolicy(hostId: string, now: number): HostPolicySnapshot {
    requirePlatform(this.hostRow(hostId), 'permission/denied');
    const host = this.host(hostId);
    requirePlatform(host.status === 'enabled' && host.approval === 'approved', 'permission/denied');
    requirePlatform(host.pendingModeOperationId === null && (this.fixedConfirmed(host) || this.sharedFixture(host)), 'instance/mode-blocked');
    requirePlatform(!this.hasUnrepresentableRestriction(host), 'authority/unavailable');
    const snapshot = this.snapshot(hostId);
    requirePlatform(snapshot && snapshot.policyRevision === host.appliedRevision && snapshot.expiresAt > now, 'auth/expired');
    return snapshot;
  }

  /** Push uses the absolute app login deadline while the device is disconnected. */
  pushEligibility(input: LeaseEligibilityInput, now: number): Omit<BusinessLease, 'leaseId'> {
    return this.liveLeaseSubject(input, now, false).claims;
  }

  leaseEligibility(input: LeaseEligibilityInput): Omit<BusinessLease, 'leaseId'> {
    return this.store.transaction(now => this.liveLeaseSubject(input, now, true).claims);
  }

  /** Read authorization uses the authenticated connection's lease and absolute login deadline. */
  resourceEligibility(input: LeaseEligibilityInput, now: number): Omit<BusinessLease, 'leaseId'> {
    return this.liveLeaseSubject(input, now, false).claims;
  }

  /** Recheck a verified owner lease against live authority in the receipt signing transaction. */
  shareAuthorization(hostId: string, lease: BusinessLease, targets: readonly string[], now: number): number {
    requirePlatform(lease.hostId === hostId, 'auth/invalid');
    const host = this.host(hostId);
    requirePlatform(this.sharedFixture(host), 'instance/mode-blocked');
    const { claims, snapshot } = this.liveLeaseSubject(lease, now, false);
    const device = this.get<{ device_id: string; public_key: string; key_fingerprint: string }>(
      'SELECT device_id,public_key,key_fingerprint FROM platform_login_devices WHERE login_session_id=?', lease.loginSessionId);
    requirePlatform(device?.device_id === lease.deviceId && claims.deviceId === lease.deviceId
      && device.key_fingerprint === lease.deviceKeyFingerprint && claims.deviceKeyFingerprint === lease.deviceKeyFingerprint
      && isPlatformBase64url(device.public_key, 32) && sha256(Buffer.from(device.public_key, 'base64url')) === lease.deviceKeyFingerprint
      && claims.loginAbsoluteExpiresAt === lease.loginAbsoluteExpiresAt && platformEpochsEqual(claims.authEpoch, lease.authEpoch)
      && claims.policyRevision >= lease.policyRevision, 'auth/invalid');
    for (const accountId of targets) {
      this.activeAccount(accountId);
      const member = this.member(hostId, accountId);
      requirePlatform(member?.status === 'enabled' && snapshot.members.some(item => item.accountId === accountId
        && item.status === 'enabled' && item.membershipEpoch === member.membershipEpoch), 'permission/denied');
    }
    return Math.min(lease.expiresAt, snapshot.expiresAt);
  }

  /** Called inside the signing transaction. Never publish a lease until the transaction commits. */
  recordLease(lease: BusinessLease): void {
    this.store.transaction(now => {
      const parsed = parseBusinessLease(lease);
      requirePlatform(parsed);
      const { leaseId, ...eligibility } = parsed;
      const current = this.leaseEligibility(parsed);
      requirePlatform(platformCanonicalJson(current) === platformCanonicalJson(eligibility), 'revision/conflict');
      this.run(`INSERT INTO platform_control_lease_max(host_id,login_session_id,account_id,expires_at) VALUES(?,?,?,?)
        ON CONFLICT(host_id,login_session_id) DO UPDATE SET expires_at=max(expires_at,excluded.expires_at)`,
      parsed.hostId, parsed.loginSessionId, parsed.accountId, parsed.expiresAt);
      this.store.audit(now, 'lease.issue', parsed.accountId, parsed.hostId, leaseId);
    });
  }
}
