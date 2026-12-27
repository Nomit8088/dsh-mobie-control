import { randomBytes } from 'node:crypto';
import type { SQLInputValue } from 'node:sqlite';
import {
  BOT_MAX_BOTS_PER_NODE,
  BOT_MAX_MODELS_PER_NODE,
  BOT_NODE_PRESENCE_MS,
  BOT_PERSONAL_DEFAULT_AVATAR,
  BOT_PERSONAL_MAX_PER_ACCOUNT,
  BOT_PERSONAL_SYNC_BATCH,
  BOT_SHARED_GROUP_ANCHOR,
  BOT_SHARED_GROUP_POLICY_TTL_MS,
  DEFAULT_BOT_ACCOUNT_PERMISSIONS,
  DEFAULT_BOT_ACCOUNT_QUOTAS,
  PLATFORM_CHALLENGE_LIFETIME_MS,
  PLATFORM_MAX_LIFETIME_MS,
  PLATFORM_MAX_SIGNED_BYTES,
  PLATFORM_REPLAY_RETENTION_MS,
  botAuthEpochsEqual,
  botCanonicalJson,
  botNodeControlAckDigestBytes,
  computeBotBindingId,
  isBotChatModelId,
  isBotId,
  isBotNodeId,
  isBotPersonalAvatar,
  isPlatformAccountId,
  isPlatformBase64url,
  parseBotAccountPermissions,
  parseBotAccountQuotas,
  parseBotBinding,
  parseBotLease,
  parseBotLoginRevocation,
  parseBotNodeControlAckRequest,
  parseBotNodeHttpChallenge,
  parseBotNodePolicySnapshot,
  parseBotNodeRegisterRequest,
  parseBotNodeReportRequest,
  parseBotNodeUsageReportRequest,
  parsePhoneRegistration,
  platformInteger,
  platformLeaseExpiresAt,
  platformRevocationRetainUntil,
  verifyBotNodeHttpProof,
  type AppBotDirectoryItem,
  type AppBotsResponse,
  type BotAccountPermissions,
  type BotAccountPolicyEntry,
  type BotAccountPolicyStatus,
  type BotAccountQuotas,
  type BotAccountUsageItem,
  type BotApprovalStatus,
  type BotAuthEpoch,
  type BotCapabilityPack,
  type BotConnectResponse,
  type BotDefinitionPolicyEntry,
  type BotDefinitionStatus,
  type BotDescriptor,
  type BotGrantEntry,
  type BotGrantRole,
  type BotGrantStatus,
  type BotLease,
  type BotLocalReviewDetails,
  type BotLocalReviewReceipt,
  type BotLocalReviewSaveResult,
  type BotLoginRevocation,
  type BotModelMetadata,
  type BotNodeCapabilitiesReport,
  type BotNodeControlAckRequest,
  type BotNodeControlDelivery,
  type BotNodeControlDeliveryKind,
  type BotNodeControlPollResponse,
  type BotNodeHttpChallenge,
  type BotNodePolicySnapshot,
  type BotNodePresence,
  type BotNodeProofPurpose,
  type BotNodeRegisterRequest,
  type BotNodeRegisterResponse,
  type BotNodeReportRequest,
  type BotNodeReportResponse,
  type BotNodeStatus,
  type BotNodeUsageReportResponse,
  type BotPersonalAppDirectory,
  type BotPersonalAvatar,
  type BotPersonalItem,
  type BotPersonalMutation,
  type BotPersonalNodeAck,
  type BotPersonalNodeSyncRequest,
  type BotPersonalNodeSyncResponse,
  type BotPersonalState,
  type BotSharedGroupScope,
  type BotSigned,
  type BotSubjectEpochEntry,
  type BotTransportKind,
  type PhoneRegistration,
} from '@dsh-mobile/protocol';
import { PlatformBotGroups } from './platform-bot-groups.ts';
import { PlatformBotReview } from './platform-bot-review.ts';
import { PlatformBotSpaces } from './platform-bot-spaces.ts';
import { PlatformHttpError, platformId, requirePlatform, sha256 } from './platform-common.ts';
import { increment, normalizeDisplayAlias, prefixedId, type AccountRow, type LoginRow } from './platform-control-helpers.ts';
import type { PlatformControl } from './platform-control.ts';
import { ed25519Fingerprint, verifyEd25519, type PlatformSigning } from './platform-signing.ts';
import type { PlatformStore } from './platform-store.ts';

export const BOT_NODE_ALIAS_MAX_LENGTH = 128;
const SHARED_GROUP_POLICY_RENEWAL_MS = 10_000;
const SHARED_GROUP_RENEWAL_HISTORY_MS = 5 * 60_000;

export type BotNodeProofIdentity = {
  nodeId: string;
  publicKey: string;
  keyFingerprint: string;
};

export type BotNodeProofRequest = {
  method: 'POST' | 'GET';
  path: string;
  bodyDigest: string;
  purpose: BotNodeProofPurpose;
};

type BotNodeRow = {
  node_id: string;
  public_key: string;
  key_fingerprint: string;
  transport: BotTransportKind;
  endpoint: string;
  tls_spki_sha256_b64: string | null;
  display_name: string;
  display_alias: string | null;
  approval: BotApprovalStatus;
  status: BotNodeStatus;
  node_epoch: number;
  desired_revision: number;
  applied_revision: number;
  policy_issued_at: number | null;
  policy_expires_at: number | null;
  delivered_cursor: number;
  consumed_cursor: number;
  next_cursor: number;
  last_contact_at: number | null;
  runtime_version: string;
  created_at: number;
  updated_at: number;
};

type BotRegistrationRow = {
  node_id: string;
  bot_id: string;
  display_name: string;
  description: string;
  avatar: string | null;
  capabilities_json: string;
  allowed_models_json: string;
  status: BotDefinitionStatus;
  definition_revision: number;
  report_revision: number;
  reported_at: number;
};

function normalizeAccountPermissions(perms: BotAccountPermissions, allowComputer: boolean): BotAccountPermissions {
  return {
    search: perms.search,
    browser: perms.browser,
    schedules: perms.schedules,
    connectors: perms.connectors,
    ...(allowComputer && perms.computer === true ? { computer: true } : {}),
    ...(perms.enterpriseConnectors === true ? { enterpriseConnectors: true } : {}),
    ...(perms.intranetConnectors === true ? { intranetConnectors: true } : {}),
    ...(perms.dshDispatch === true ? { dshDispatch: true } : {}),
    ...(perms.multiUserGroups === true ? { multiUserGroups: true } : {}),
  };
}

// A pre-upgrade policy may contain a now reserved key. Never rewrite its signed content in place.
function hasReservedModel(snapshot: BotNodePolicySnapshot): boolean {
  const reserved = (id: unknown) => typeof id === 'string' && !isBotChatModelId(id);
  return (Array.isArray(snapshot?.bots) && snapshot.bots.some(row => Array.isArray(row?.allowedModels) && row.allowedModels.some(reserved)))
    || (Array.isArray(snapshot?.accountPolicies) && snapshot.accountPolicies.some(row => reserved(row?.defaultModel)
      || (Array.isArray(row?.allowedModels) && row.allowedModels.some(reserved))));
}

/** Timeline read is a strict projection of the existing DSH dispatch grant. It never enables writes, files or queue access. */
export function projectBotDshTimelineRead(accountEnabled: boolean, dshDispatch: boolean, nodeSupportsDshDispatch: boolean): boolean {
  return accountEnabled === true && dshDispatch === true && nodeSupportsDshDispatch === true;
}

export function botUtcDayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

type BotNodeCatalogRow = {
  node_id: string;
  capabilities_json: string;
  models_json: string;
  report_revision: number;
  reported_at: number;
};

type AccountBotPolicyRow = {
  account_id: string;
  node_id: string;
  status: BotAccountPolicyStatus;
  can_create: number;
  bot_limit: number;
  permissions_json: string;
  allowed_models_json: string;
  default_model: string | null;
  quotas_json: string;
  revision: number;
  updated_at: number;
};

type AccountBotUsageRow = {
  node_id: string;
  day_key: string;
  account_id: string;
  turns_count: number;
  tokens_used: number;
  search_calls: number;
  browser_pages: number;
  active_schedules: number;
  updated_at: number;
};

type PersonalBotRow = {
  node_id: string;
  bot_id: string;
  owner_account_id: string;
  display_name: string;
  avatar: BotPersonalAvatar;
  current_operation_id: string;
  state: BotPersonalState;
  revision: number;
  policy_revision: number | null;
  created_at: number;
};

type PersonalBotOperationRow = {
  operation_id: string;
  node_id: string;
  bot_id: string;
  actor_id: string;
  revision: number;
  type: BotPersonalMutation['type'] | 'disable' | 'enable';
  status: 'queued' | 'awaiting_policy' | 'applied' | 'failed';
  payload_hash: string;
  ack_hash: string | null;
};

export interface AccountBotPolicySettings {
  readonly nodeId: string;
  readonly status: BotAccountPolicyStatus;
  readonly canCreate: boolean;
  readonly limit: number;
  readonly permissions: BotAccountPermissions;
  readonly allowedModels: readonly string[];
  readonly defaultModel: string | null;
  readonly quotas: BotAccountQuotas;
  readonly revision: number;
  readonly updatedAt: number;
}

export interface SetAccountBotPolicyInput {
  readonly nodeId: string;
  readonly status: BotAccountPolicyStatus;
  readonly canCreate: boolean;
  readonly limit: number;
  readonly permissions: BotAccountPermissions;
  readonly allowedModels: readonly string[];
  readonly defaultModel: string | null;
  readonly quotas: BotAccountQuotas;
  readonly expectedRevision: number;
}

export interface AccountBotNodeChoice {
  readonly nodeId: string;
  readonly nodeName: string;
  readonly online: boolean;
  readonly capabilities: BotNodeCapabilitiesReport | null;
  readonly models: readonly BotModelMetadata[];
}

export interface AccountBotItemView {
  readonly nodeId: string;
  readonly nodeName: string;
  readonly botId: string;
  readonly ownerAccountId: string;
  readonly displayName: string;
  readonly avatar: BotPersonalAvatar;
  readonly state: BotPersonalState;
  readonly createdAt: number;
  readonly revision: number;
  readonly operationId: string;
  readonly applied: boolean;
  readonly operationStatus: PersonalBotOperationRow['status'] | null;
  readonly registered: boolean;
}

export interface AccountBotManagementView {
  readonly policy: AccountBotPolicySettings | null;
  readonly used: number;
  readonly dayKey: string;
  readonly usageToday: BotAccountUsageItem | null;
  readonly nodes: readonly AccountBotNodeChoice[];
  readonly bots: readonly AccountBotItemView[];
  readonly historyCount: number;
  readonly groupImpact: { owned: number; joined: number };
}

type BotGrantRow = {
  node_id: string;
  bot_id: string;
  account_id: string;
  role: BotGrantRole;
  status: BotGrantStatus;
  grant_epoch: number;
  revision: number;
  actor_id: string;
  updated_at: number;
};

type BotOutboxRow = {
  cursor: number;
  operation_id: string;
  revision: number;
  restrictive: number;
  body: string;
  ack: string | null;
  parent_operation_id: string | null;
  queued_at: number;
  ack_at: number | null;
};

type StoredOutboxDelivery = {
  cursor: number;
  operationId: string;
  kind: BotNodeControlDeliveryKind;
  desiredRevision: number;
  baseAppliedRevision: number;
  snapshot: BotNodePolicySnapshot | null;
  revocation: BotLoginRevocation | null;
};

type BotOperationRow = {
  operation_id: string;
  node_id: string | null;
  type: string;
  actor_id: string;
  payload_hash: string;
  body: string;
  status: string;
  requested_at: number;
  updated_at: number;
};

export interface BotOperationRecord {
  readonly operationId: string;
  readonly nodeId: string;
  readonly type: 'bot.node.approval.set' | 'bot.node.status.set' | 'bot.node.key.rotate';
  readonly actorId: string;
  readonly payload: Record<string, unknown>;
  readonly status: 'pending_sync' | 'applied' | 'failed' | 'unknown';
  readonly desiredRevision: number;
  readonly requestedAt: number;
  readonly updatedAt: number;
}

export interface ConsoleBotNodeView {
  readonly nodeId: string;
  readonly displayName: string;
  readonly reportedName: string;
  readonly alias: string | null;
  readonly keyFingerprint: string;
  readonly transport: BotTransportKind;
  readonly endpoint: string;
  readonly approval: BotApprovalStatus;
  readonly status: BotNodeStatus;
  readonly nodeEpoch: number;
  readonly desiredRevision: number;
  readonly appliedRevision: number;
  readonly policy: 'unconfirmed' | 'current' | 'expired';
  readonly policyExpiresAt: number | null;
  readonly contact: 'online' | 'offline' | 'unknown';
  readonly lastContactAt: number | null;
  readonly runtimeVersion: string;
  readonly capabilities: BotNodeCapabilitiesReport | null;
  readonly models: readonly BotModelMetadata[];
  readonly reportRevision: number;
  readonly reportedAt: number | null;
  readonly personalBotCount: number;
  readonly assignedAccountCount: number;
  readonly groupCount: number;
  readonly dispatchGrantCount: number;
  readonly reviewStatus: { enabled: boolean; revision: number; appliedRevision: number | null } | null;
}

export interface BotConnectInput {
  readonly accountId: string;
  readonly loginSessionId: string;
  readonly deviceId: string;
  readonly deviceKeyFingerprint: string;
  readonly nodeId: string;
  readonly botId: string;
  readonly registrationId: string;
}

type BotConnectionIdentity = Omit<BotConnectInput, 'nodeId' | 'botId'>;

export interface BotPushSubjectEligibility {
  readonly nodeId: string;
  readonly botId: string;
  readonly accountId: string;
  readonly registrationId: string;
  readonly deviceId: string;
  readonly deviceKeyFingerprint: string;
  readonly loginSessionId: string;
  readonly loginAbsoluteExpiresAt: number;
  readonly policyRevision: number;
  readonly policyExpiresAt: number;
  readonly authEpoch: BotAuthEpoch;
}

export interface BotWebhookAccountEligibility {
  readonly accountEpoch: number;
  readonly nodeEpoch: number;
  readonly grantEpoch: number;
  readonly policyRevision: number;
  readonly policyExpiresAt: number;
}

export class PlatformBotProofs {
  private readonly store: PlatformStore;

  constructor(store: PlatformStore) {
    this.store = store;
  }

  private buildChallenge(
    now: number,
    id: string,
    nonce: string,
    request: BotNodeProofRequest,
    identity: BotNodeProofIdentity,
  ): BotNodeHttpChallenge {
    const parsed = parseBotNodeHttpChallenge({
      schemaVersion: 1,
      challengeId: id,
      nonce,
      purpose: request.purpose,
      issuer: identity.nodeId,
      audience: { kind: 'platform', platformId: this.store.issuer },
      origin: this.store.origin,
      method: request.method,
      path: request.path,
      bodyDigest: request.bodyDigest,
      issuedAt: now,
      expiresAt: now + PLATFORM_CHALLENGE_LIFETIME_MS,
    });
    requirePlatform(parsed);
    return parsed;
  }

  create(request: BotNodeProofRequest, identity: () => BotNodeProofIdentity): BotNodeHttpChallenge {
    return this.store.transaction(now => {
      const current = identity();
      const challenge = this.buildChallenge(now, platformId('ch_'), randomBytes(32).toString('base64url'), request, current);
      this.store.db.prepare('DELETE FROM platform_bot_challenges WHERE retain_until<=?').run(now);
      this.store.db.prepare('INSERT INTO platform_bot_challenges VALUES (?,?,?,?,NULL)')
        .run(challenge.challengeId, botCanonicalJson(challenge), current.keyFingerprint, challenge.expiresAt + PLATFORM_REPLAY_RETENTION_MS);
      return challenge;
    });
  }

  private verify(now: number, id: string, proof: unknown, request: BotNodeProofRequest, identity: BotNodeProofIdentity): void {
    const row = this.store.db.prepare('SELECT payload,key_fingerprint,consumed_at FROM platform_bot_challenges WHERE id=?').get(id);
    requirePlatform(row, 'auth/invalid');
    requirePlatform(row.consumed_at === null, 'auth/replay');
    const stored = parseBotNodeHttpChallenge(JSON.parse(String(row.payload)));
    requirePlatform(stored && row.key_fingerprint === identity.keyFingerprint
      && identity.keyFingerprint === ed25519Fingerprint(identity.publicKey), 'auth/invalid');
    const expected = this.buildChallenge(stored.issuedAt, id, stored.nonce, request, identity);
    requirePlatform(botCanonicalJson(expected) === botCanonicalJson(stored), 'auth/invalid');
    const checked = verifyBotNodeHttpProof(proof, {
      nodeId: identity.nodeId,
      publicKey: identity.publicKey,
      keyFingerprint: identity.keyFingerprint,
      expectedChallenge: expected,
      time: { now, lastTrustedNow: now, trusted: true },
      verify: verifyEd25519,
    });
    requirePlatform(checked.ok, checked.ok ? 'auth/invalid' : checked.error === 'auth/expired' ? 'auth/expired' : 'auth/invalid');
  }

  consume<T>(
    id: string,
    proof: unknown,
    request: BotNodeProofRequest,
    identity: () => BotNodeProofIdentity,
    fn: (now: number) => T,
  ): T {
    const result = this.store.transaction(now => {
      this.verify(now, id, proof, request, identity());
      const write = this.store.db.prepare('UPDATE platform_bot_challenges SET consumed_at=? WHERE id=? AND consumed_at IS NULL').run(now, id);
      requirePlatform(write.changes === 1, 'auth/replay');
      this.store.db.exec('SAVEPOINT bot_proof_action');
      try {
        const value = fn(now);
        if (value instanceof Promise) throw new Error('bot proof callback must be synchronous');
        this.store.db.exec('RELEASE bot_proof_action');
        return { value } as const;
      } catch (error) {
        if (!(error instanceof PlatformHttpError)) throw error;
        this.store.db.exec('ROLLBACK TO bot_proof_action; RELEASE bot_proof_action');
        return { error } as const;
      }
    });
    if ('error' in result) throw result.error;
    return result.value;
  }
}

export class PlatformBots {
  readonly groups: PlatformBotGroups;
  readonly spaces: PlatformBotSpaces;
  private readonly review: PlatformBotReview;
  private readonly store: PlatformStore;
  private readonly control: PlatformControl;
  private readonly signing?: PlatformSigning;
  private readonly nodeContacts = new Map<string, number>();
  private readonly waiters = new Map<string, Set<() => void>>();

  constructor(store: PlatformStore, control: PlatformControl, signing?: PlatformSigning) {
    this.store = store;
    this.control = control;
    this.signing = signing;
    const project = (now: number, nodeId: string, restrictive: boolean) => {
      this.enqueuePolicy(now, nodeId, 'policy', platformId('op_'), restrictive);
      queueMicrotask(() => this.notifyNode(nodeId));
    };
    this.groups = new PlatformBotGroups(store, project);
    this.review = new PlatformBotReview(store);
    this.spaces = new PlatformBotSpaces(store, control, project, nodeId => this.nodeCatalog(nodeId)?.capabilities.knowledgeHub === true);
    control.botDsh.setNodeProjection(project);
  }

  private get<T>(sql: string, ...parameters: SQLInputValue[]): T | undefined {
    return this.store.db.prepare(sql).get(...parameters) as T | undefined;
  }

  private all<T>(sql: string, ...parameters: SQLInputValue[]): T[] {
    return this.store.db.prepare(sql).all(...parameters) as T[];
  }

  private run(sql: string, ...parameters: SQLInputValue[]) {
    return this.store.db.prepare(sql).run(...parameters);
  }

  private notifyNode(nodeId: string): void {
    const list = this.waiters.get(nodeId);
    if (!list) return;
    this.waiters.delete(nodeId);
    for (const wake of list) wake();
  }

  waitForNodeActivity(nodeId: string, timeoutMs: number, signal?: AbortSignal): Promise<void> {
    if (timeoutMs <= 0 || signal?.aborted) return Promise.resolve();
    return new Promise<void>(resolve => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', finish);
        const set = this.waiters.get(nodeId);
        if (set) {
          set.delete(finish);
          if (set.size === 0) this.waiters.delete(nodeId);
        }
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      timer.unref?.();
      signal?.addEventListener('abort', finish, { once: true });
      let set = this.waiters.get(nodeId);
      if (!set) {
        set = new Set();
        this.waiters.set(nodeId, set);
      }
      set.add(finish);
    });
  }

  noteNodeContact(nodeId: string, now: number): void {
    this.nodeContacts.set(nodeId, Math.max(now, this.nodeContacts.get(nodeId) ?? now));
  }

  nodePresence(nodeId: string, now: number): BotNodePresence {
    const row = this.get<{ last_contact_at: number | null }>('SELECT last_contact_at FROM platform_bot_nodes WHERE node_id=?', nodeId);
    const mem = this.nodeContacts.get(nodeId) ?? null;
    const lastContact = mem !== null && row?.last_contact_at != null
      ? Math.max(mem, row.last_contact_at)
      : mem ?? row?.last_contact_at ?? null;
    if (lastContact === null) return { nodeId, state: 'unknown', validForMs: null };
    const elapsed = Math.max(0, now - lastContact);
    if (elapsed < BOT_NODE_PRESENCE_MS) {
      return { nodeId, state: 'online', validForMs: BOT_NODE_PRESENCE_MS - elapsed };
    }
    return { nodeId, state: 'offline', validForMs: BOT_NODE_PRESENCE_MS };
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
    return this.get<LoginRow>(
      `SELECT account_id,client_type,device_key_fingerprint,absolute_expires_at,access_expires_at,revoked_at
       FROM platform_login_sessions WHERE login_session_id=?`,
      loginSessionId,
    );
  }

  private nodeRow(nodeId: string): BotNodeRow | undefined {
    return this.get<BotNodeRow>('SELECT * FROM platform_bot_nodes WHERE node_id=?', nodeId);
  }

  private requireNode(nodeId: string): BotNodeRow {
    const row = this.nodeRow(nodeId);
    requirePlatform(row, 'resource/not-found');
    return row;
  }

  private nodeRegisterView(row: BotNodeRow): BotNodeRegisterResponse {
    return {
      schemaVersion: 1,
      nodeId: row.node_id,
      publicKey: row.public_key,
      keyFingerprint: row.key_fingerprint,
      displayName: row.display_name,
      transport: row.transport,
      endpoint: row.endpoint,
      tlsSpkiSha256B64: row.tls_spki_sha256_b64,
      approval: row.approval,
      status: row.status,
      nodeEpoch: row.node_epoch,
      desiredRevision: row.desired_revision,
      appliedRevision: row.applied_revision,
      runtimeVersion: row.runtime_version,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  nodeKey(nodeId: string): { publicKey: string; keyFingerprint: string } | null {
    const row = this.nodeRow(nodeId);
    if (!row) return null;
    // Disabled/revoked nodes can still poll & ACK restrictive snapshots.
    return { publicKey: row.public_key, keyFingerprint: row.key_fingerprint };
  }

  approvedNodeKey(nodeId: string): { publicKey: string; keyFingerprint: string } | null {
    const row = this.nodeRow(nodeId);
    if (!row || row.approval !== 'approved' || row.status !== 'enabled') return null;
    return { publicKey: row.public_key, keyFingerprint: row.key_fingerprint };
  }

  registerNode(rawInput: unknown): BotNodeRegisterResponse {
    const input = parseBotNodeRegisterRequest(rawInput);
    requirePlatform(input);
    const result = this.store.transaction(now => {
      const keyFingerprint = ed25519Fingerprint(input.publicKey);
      const existing = this.nodeRow(input.nodeId);
      if (existing) {
        requirePlatform(existing.public_key === input.publicKey && existing.status !== 'revoked', 'permission/denied');
        this.review.registered(input.nodeId, now);
        this.run(
          `UPDATE platform_bot_nodes
           SET display_name=?,transport=?,endpoint=?,tls_spki_sha256_b64=?,runtime_version=?,last_contact_at=?,updated_at=?
           WHERE node_id=?`,
          input.displayName, input.transport, input.endpoint, input.tlsSpkiSha256B64, input.runtimeVersion, now, now, input.nodeId,
        );
        return { view: this.nodeRegisterView(this.requireNode(input.nodeId)), now };
      }
      this.run(
        `INSERT INTO platform_bot_nodes(
           node_id,public_key,key_fingerprint,transport,endpoint,tls_spki_sha256_b64,display_name,display_alias,
           approval,status,node_epoch,desired_revision,applied_revision,policy_issued_at,policy_expires_at,
           delivered_cursor,consumed_cursor,next_cursor,last_contact_at,runtime_version,created_at,updated_at
         ) VALUES (?,?,?,?,?,?,?,NULL,'pending','enabled',1,0,0,NULL,NULL,0,0,0,?,?,?,?)`,
        input.nodeId, input.publicKey, keyFingerprint, input.transport, input.endpoint, input.tlsSpkiSha256B64,
        input.displayName, now, input.runtimeVersion, now, now,
      );
      this.store.audit(now, 'bot.node.register', input.nodeId, input.nodeId);
      return { view: this.nodeRegisterView(this.requireNode(input.nodeId)), now };
    });
    this.noteNodeContact(result.view.nodeId, result.now);
    return result.view;
  }

  setNodeAlias(actorId: string, nodeId: string, value: string): void {
    requirePlatform(isBotNodeId(nodeId));
    this.store.transaction(now => {
      this.admin(actorId);
      const alias = normalizeDisplayAlias(value, BOT_NODE_ALIAS_MAX_LENGTH);
      const res = this.run('UPDATE platform_bot_nodes SET display_alias=?,updated_at=? WHERE node_id=?', alias, now, nodeId);
      requirePlatform(res.changes === 1, 'resource/not-found');
      this.store.audit(now, 'bot.node.alias.set', actorId, nodeId);
    });
  }

  private parseStoredOperation(row: BotOperationRow): BotOperationRecord {
    return JSON.parse(row.body) as BotOperationRecord;
  }

  private checkOperationReplay(operationId: string, actorId: string, payloadHash: string): BotOperationRecord | null {
    const existing = this.get<BotOperationRow>('SELECT * FROM platform_bot_node_operations WHERE operation_id=?', operationId);
    if (!existing) return null;
    requirePlatform(existing.actor_id === actorId && existing.payload_hash === payloadHash, 'operation/conflict');
    return this.parseStoredOperation(existing);
  }

  private recordOperation(record: BotOperationRecord, payloadHash: string): void {
    this.run(
      `INSERT INTO platform_bot_node_operations(operation_id,node_id,type,actor_id,payload_hash,body,status,requested_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?)`,
      record.operationId, record.nodeId, record.type, record.actorId, payloadHash,
      botCanonicalJson(record), record.status, record.requestedAt, record.updatedAt,
    );
  }

  private nodeCatalog(nodeId: string): {
    capabilities: BotNodeCapabilitiesReport;
    models: BotModelMetadata[];
    reportRevision: number;
    reportedAt: number;
  } | null {
    const row = this.get<BotNodeCatalogRow>('SELECT * FROM platform_bot_node_catalogs WHERE node_id=?', nodeId);
    if (!row) return null;
    return {
      capabilities: JSON.parse(row.capabilities_json) as BotNodeCapabilitiesReport,
      models: (JSON.parse(row.models_json) as BotModelMetadata[]).filter(model => isBotChatModelId(model.id)),
      reportRevision: row.report_revision,
      reportedAt: row.reported_at,
    };
  }

  private parseAccountPolicyRow(row: AccountBotPolicyRow): AccountBotPolicySettings {
    return {
      nodeId: row.node_id,
      status: row.status,
      canCreate: Boolean(row.can_create),
      limit: row.bot_limit,
      permissions: JSON.parse(row.permissions_json) as BotAccountPermissions,
      allowedModels: (JSON.parse(row.allowed_models_json) as string[]).filter(isBotChatModelId),
      defaultModel: isBotChatModelId(row.default_model) ? row.default_model : null,
      quotas: JSON.parse(row.quotas_json) as BotAccountQuotas,
      revision: row.revision,
      updatedAt: row.updated_at,
    };
  }

  private deriveCapabilityPacks(
    permissions: BotAccountPermissions,
    nodeCapabilities: BotNodeCapabilitiesReport | null,
  ): BotCapabilityPack[] {
    const packs: BotCapabilityPack[] = ['core'];
    if (permissions.search) packs.push('search');
    if (permissions.browser && (nodeCapabilities?.browser ?? true)) packs.push('browser');
    return packs;
  }

  private buildPolicySnapshot(node: BotNodeRow, revision: number, now: number, allowSharedOverflow = false): BotNodePolicySnapshot {
    const deadline = this.signing ? this.signing.botPolicySigningDeadline() : now + PLATFORM_MAX_LIFETIME_MS;
    const expiresAt = Math.min(now + PLATFORM_MAX_LIFETIME_MS, deadline);
    requirePlatform(expiresAt > now, 'authority/unavailable');

    const catalog = this.nodeCatalog(node.node_id);
    const reportedCaps = catalog?.capabilities;
    const supportsSharedGroups = reportedCaps?.multiUserGroups === true;
    // P7: only nodes that reported `spaces: true` validate the signed `spaces` account section.
    const supportsSpaces = reportedCaps?.spaces === true;
    // Older nodes validate signed policy objects exactly. Do not send new grant keys until a compatible report arrives.
    const supportsConnectorGrants = reportedCaps?.gitlabConnector !== undefined || reportedCaps?.cteamConnector !== undefined ||
      reportedCaps?.obsidianConnector !== undefined;
    const policyRows = this.all<AccountBotPolicyRow>(
      'SELECT * FROM platform_bot_account_policies WHERE node_id=? ORDER BY account_id',
      node.node_id,
    );
    const accountPoliciesById = new Map<string, AccountBotPolicySettings>();
    const accountPolicies: BotAccountPolicyEntry[] = [];
    for (const row of policyRows) {
      const parsed = this.parseAccountPolicyRow(row);
      const account = this.account(row.account_id);
      const effectiveStatus: BotAccountPolicyStatus =
        account?.status === 'active' && parsed.status === 'enabled' ? 'enabled' : 'disabled';
      const { enterpriseConnectors, intranetConnectors, dshDispatch, multiUserGroups, ...basePermissions } =
        normalizeAccountPermissions(parsed.permissions, account?.role === 'admin');
      const dshHosts = effectiveStatus === 'enabled' && dshDispatch === true && reportedCaps?.dshDispatch === true
        ? this.control.botDsh.nodeHosts(row.account_id, node.node_id, now) : null;
      const projectedPermissions: BotAccountPermissions = {
        ...basePermissions,
        ...(supportsConnectorGrants && enterpriseConnectors === true ? { enterpriseConnectors: true } : {}),
        ...((supportsConnectorGrants || reportedCaps?.knowledgeHub === true) && intranetConnectors === true ? { intranetConnectors: true } : {}),
        ...(dshHosts !== null ? { dshDispatch: true } : {}),
        ...(supportsSharedGroups && effectiveStatus === 'enabled' && multiUserGroups === true ? { multiUserGroups: true } : {}),
      };
      accountPoliciesById.set(row.account_id, { ...parsed, status: effectiveStatus, permissions: projectedPermissions });
      const spaces = supportsSpaces ? this.spaces.projectAccount(node.node_id, row.account_id, {
        active: effectiveStatus === 'enabled', permissions: projectedPermissions,
        knowledgeHub: reportedCaps?.knowledgeHub === true,
        hostIds: new Set((dshHosts ?? []).map(host => host.hostId)),
      }, now) : null;
      accountPolicies.push({
        accountId: row.account_id,
        status: effectiveStatus,
        permissions: projectedPermissions,
        allowedModels: parsed.allowedModels,
        defaultModel: parsed.defaultModel,
        quotas: parsed.quotas,
        policyRevision: parsed.revision,
        ...(dshHosts?.length ? { dshHosts } : {}),
        ...(spaces ? { spaces } : {}),
      });
    }

    const botRows = this.all<BotRegistrationRow & { owner_account_id: string }>(
      `SELECT r.*, p.owner_account_id FROM platform_bot_registrations r
       JOIN platform_bot_personal_items p ON p.node_id=r.node_id AND p.bot_id=r.bot_id
       WHERE r.node_id=? ORDER BY r.bot_id`,
      node.node_id,
    );
    const bots: BotDefinitionPolicyEntry[] = botRows.map(row => {
      const ownerPolicy = accountPoliciesById.get(row.owner_account_id);
      const allowedModels = ownerPolicy ? [...ownerPolicy.allowedModels] : (JSON.parse(row.allowed_models_json) as string[]).filter(isBotChatModelId);
      const capabilityPacks = ownerPolicy
        ? this.deriveCapabilityPacks(ownerPolicy.permissions, catalog?.capabilities ?? null)
        : (JSON.parse(row.capabilities_json) as BotCapabilityPack[]);
      return {
        botId: row.bot_id,
        status: ownerPolicy?.status === 'disabled' ? 'disabled' : row.status,
        definitionRevision: row.definition_revision,
        allowedModels,
        capabilityPacks,
      };
    });

    const grantRows = this.all<BotGrantRow>(
      'SELECT * FROM platform_bot_grants WHERE node_id=? ORDER BY bot_id, account_id',
      node.node_id,
    );
    const grants: BotGrantEntry[] = grantRows.map(row => ({
      botId: row.bot_id,
      accountId: row.account_id,
      role: row.role,
      status: row.status,
      grantEpoch: row.grant_epoch,
    }));

    const subjectEpochs: BotSubjectEpochEntry[] = [];
    const accountsById = new Map<string, AccountRow>();
    const phonesByAccount = new Map<string, PhoneRegistration[]>();

    const addSubjects = (accountId: string, botId: string, grantEpoch: number, approvedOnly = false) => {
      let account = accountsById.get(accountId);
      if (!account) {
        account = this.account(accountId);
        requirePlatform(account, 'authority/unavailable');
        accountsById.set(accountId, account);
      }
      let phones = phonesByAccount.get(accountId);
      if (!phones) {
        const phoneRows = this.all<{ entity: string }>(
          'SELECT entity FROM platform_control_phones WHERE account_id=? ORDER BY registration_id', accountId,
        );
        phones = phoneRows.map(r => {
          const parsed = parsePhoneRegistration(JSON.parse(r.entity));
          requirePlatform(parsed, 'authority/unavailable');
          return parsed;
        });
        phonesByAccount.set(accountId, phones);
      }
      for (const phone of phones) {
        if (approvedOnly && (phone.approval !== 'approved' || phone.status !== 'enabled')) continue;
        subjectEpochs.push({
          nodeId: node.node_id,
          botId,
          accountId,
          registrationId: phone.registrationId,
          deviceId: phone.deviceId,
          devicePublicKey: phone.publicKey,
          deviceKeyFingerprint: phone.deviceKeyFingerprint,
          authEpoch: {
            account: account.account_epoch,
            node: node.node_epoch,
            registration: phone.registrationEpoch,
            botGrant: grantEpoch,
          },
          accountStatus: account.status === 'active' ? 'active' : 'disabled',
          registrationStatus: phone.status,
          registrationApproval: phone.approval,
        });
      }
    };
    for (const grant of grantRows) addSubjects(grant.account_id, grant.bot_id, grant.grant_epoch);

    const personalSubjectCount = subjectEpochs.length;
    const sharedGroups = supportsSharedGroups ? this.groups.policies(node.node_id, node.status === 'revoked') : undefined;
    const groupAccounts = new Set(sharedGroups?.flatMap(group => group.members.map(member => member.accountId)));
    for (const accountId of [...groupAccounts].sort()) addSubjects(accountId, BOT_SHARED_GROUP_ANCHOR, 1, true);

    const revokedLoginSessions = this.all<{ body: string }>(
      'SELECT body FROM platform_bot_revocations WHERE node_id=? AND retain_until>? ORDER BY login_session_id',
      node.node_id,
      now,
    ).map(row => {
      const parsed = parseBotLoginRevocation(JSON.parse(row.body));
      requirePlatform(parsed, 'authority/unavailable');
      return parsed;
    });

    const localReview = this.review.project(node.node_id, reportedCaps?.localReview === true, now);
    const baseSnapshot = {
      schemaVersion: 1,
      nodeId: node.node_id,
      policyRevision: revision,
      nodeEpoch: node.node_epoch,
      nodeStatus: node.status,
      nodeApproval: node.approval,
      issuedAt: now,
      expiresAt,
      bots,
      accountPolicies,
      grants,
      subjectEpochs,
      revokedLoginSessions,
      ...(localReview ? { localReview } : {}),
    };
    const parseWithinBudget = (input: unknown) => {
      const snapshot = parseBotNodePolicySnapshot(input);
      if (!snapshot) return null;
      // Its canonical serialization also caps bytes. An oversized roster can hit that cap
      // before a size is returned, so let the caller try the base projection in either case.
      try {
        return Buffer.byteLength(botCanonicalJson(snapshot)) <= PLATFORM_MAX_SIGNED_BYTES - 8192 ? snapshot : null;
      } catch (error) {
        if (error instanceof TypeError) return null;
        throw error;
      }
    };
    let snapshot = parseWithinBudget(sharedGroups
      ? { ...baseSnapshot, sharedGroups, sharedGroupsExpiresAt: Math.min(expiresAt, now + BOT_SHARED_GROUP_POLICY_TTL_MS) }
      : baseSnapshot);
    if (!snapshot && sharedGroups && allowSharedOverflow) {
      // An oversized shared projection must not prevent a restriction from committing. A
      // snapshot without the group roster or its synthetic subjects suspends shared admission.
      snapshot = parseWithinBudget({ ...baseSnapshot, subjectEpochs: subjectEpochs.slice(0, personalSubjectCount) });
    }
    requirePlatform(snapshot, 'authority/unavailable');
    return snapshot;
  }

  private persistPolicySnapshot(snapshot: BotNodePolicySnapshot): void {
    const body = botCanonicalJson(snapshot);
    const existing = this.get<{ body: string }>(
      'SELECT body FROM platform_bot_node_policies WHERE node_id=? AND revision=?',
      snapshot.nodeId,
      snapshot.policyRevision,
    );
    if (existing) requirePlatform(existing.body === body, 'revision/conflict');
    else this.run('INSERT INTO platform_bot_node_policies(node_id,revision,body) VALUES(?,?,?)', snapshot.nodeId, snapshot.policyRevision, body);
  }

  private enqueuePolicy(
    now: number,
    nodeId: string,
    kind: BotNodeControlDeliveryKind,
    operationId: string,
    restrictive: boolean,
    parentOperationId: string | null = null,
    sharedGroupRenewal = false,
  ): number {
    const node = this.requireNode(nodeId);
    const desiredRevision = increment(node.desired_revision);
    const cursor = increment(node.next_cursor);
    this.run('UPDATE platform_bot_nodes SET desired_revision=?,next_cursor=?,updated_at=? WHERE node_id=?', desiredRevision, cursor, now, nodeId);
    const updatedNode = this.requireNode(nodeId);
    const snapshot = this.buildPolicySnapshot(updatedNode, desiredRevision, now, restrictive || sharedGroupRenewal);
    this.persistPolicySnapshot(snapshot);
    const delivery: StoredOutboxDelivery = {
      cursor,
      operationId,
      kind,
      desiredRevision,
      baseAppliedRevision: updatedNode.applied_revision,
      snapshot,
      revocation: null,
    };
    this.run(
      `INSERT INTO platform_bot_node_outbox(node_id,cursor,operation_id,revision,restrictive,body,ack,parent_operation_id,queued_at,ack_at)
       VALUES(?,?,?,?,?,?,NULL,?,?,NULL)`,
      nodeId, cursor, operationId, desiredRevision, restrictive ? 1 : 0, botCanonicalJson(delivery), parentOperationId, now,
    );
    if (sharedGroupRenewal) this.run('INSERT INTO platform_bot_group_policy_renewals VALUES(?,?)', nodeId, cursor);
    return desiredRevision;
  }

  private checkNodeRevision(node: BotNodeRow, expected: number): void {
    if (node.desired_revision === expected) return;
    const renewals = this.get<{ count: number }>(`SELECT count(*) AS count FROM platform_bot_group_policy_renewals r
      JOIN platform_bot_node_outbox o ON o.node_id=r.node_id AND o.cursor=r.cursor
      WHERE r.node_id=? AND o.revision>?`, node.node_id, expected);
    requirePlatform(renewals && renewals.count === node.desired_revision - expected, 'revision/conflict');
  }

  approveNode(
    actorId: string,
    input: { operationId: string; nodeId: string; approved: boolean; expectedRevision: number },
  ): BotOperationRecord {
    requirePlatform(prefixedId(input.operationId, 'op_') && isBotNodeId(input.nodeId)
      && typeof input.approved === 'boolean' && platformInteger(input.expectedRevision));
    const payloadHash = sha256(botCanonicalJson({ type: 'bot.node.approval.set', ...input }));
    const op = this.store.transaction(now => {
      this.admin(actorId);
      const replay = this.checkOperationReplay(input.operationId, actorId, payloadHash);
      if (replay) return replay;
      const node = this.requireNode(input.nodeId);
      this.checkNodeRevision(node, input.expectedRevision);
      requirePlatform(node.status !== 'revoked' || !input.approved, 'permission/denied');
      const approval: BotApprovalStatus = input.approved ? 'approved' : 'rejected';
      const nextEpoch = increment(node.node_epoch);
      this.run('UPDATE platform_bot_nodes SET approval=?,node_epoch=?,updated_at=? WHERE node_id=?', approval, nextEpoch, now, input.nodeId);
      const reviewRevoked = this.review.resetEpoch(input.nodeId, now);
      this.control.botDsh.reconcile(now, { nodeId: input.nodeId }, true);
      const desiredRevision = this.enqueuePolicy(now, input.nodeId, 'operation', input.operationId, !input.approved || reviewRevoked);
      const record: BotOperationRecord = {
        operationId: input.operationId,
        nodeId: input.nodeId,
        type: 'bot.node.approval.set',
        actorId,
        payload: { nodeId: input.nodeId, approved: input.approved },
        status: 'pending_sync',
        desiredRevision,
        requestedAt: now,
        updatedAt: now,
      };
      this.recordOperation(record, payloadHash);
      this.store.audit(now, 'bot.node.approval.set', actorId, input.nodeId, input.operationId);
      return record;
    });
    this.notifyNode(input.nodeId);
    return op;
  }

  setNodeStatus(
    actorId: string,
    input: { operationId: string; nodeId: string; status: BotNodeStatus; expectedRevision: number },
  ): BotOperationRecord {
    requirePlatform(prefixedId(input.operationId, 'op_') && isBotNodeId(input.nodeId)
      && ['enabled', 'disabled', 'revoked'].includes(input.status) && platformInteger(input.expectedRevision));
    const payloadHash = sha256(botCanonicalJson({ type: 'bot.node.status.set', ...input }));
    const op = this.store.transaction(now => {
      this.admin(actorId);
      const replay = this.checkOperationReplay(input.operationId, actorId, payloadHash);
      if (replay) return replay;
      const node = this.requireNode(input.nodeId);
      this.checkNodeRevision(node, input.expectedRevision);
      requirePlatform(node.status !== 'revoked' || input.status === 'revoked', 'permission/denied');
      const nextEpoch = increment(node.node_epoch);
      this.run('UPDATE platform_bot_nodes SET status=?,node_epoch=?,updated_at=? WHERE node_id=?', input.status, nextEpoch, now, input.nodeId);
      const reviewRevoked = this.review.resetEpoch(input.nodeId, now);
      if (input.status === 'revoked') this.groups.retireNode(input.nodeId, now);
      this.control.botDsh.reconcile(now, { nodeId: input.nodeId }, true);
      const desiredRevision = this.enqueuePolicy(now, input.nodeId, 'operation', input.operationId, input.status !== 'enabled' || reviewRevoked);
      const record: BotOperationRecord = {
        operationId: input.operationId,
        nodeId: input.nodeId,
        type: 'bot.node.status.set',
        actorId,
        payload: { nodeId: input.nodeId, status: input.status },
        status: 'pending_sync',
        desiredRevision,
        requestedAt: now,
        updatedAt: now,
      };
      this.recordOperation(record, payloadHash);
      this.store.audit(now, 'bot.node.status.set', actorId, input.nodeId, input.operationId);
      return record;
    });
    this.notifyNode(input.nodeId);
    return op;
  }

  rotateNodeKey(
    actorId: string,
    input: { operationId: string; nodeId: string; publicKey: string; expectedRevision: number },
  ): BotOperationRecord {
    requirePlatform(prefixedId(input.operationId, 'op_') && isBotNodeId(input.nodeId)
      && isPlatformBase64url(input.publicKey, 32) && platformInteger(input.expectedRevision));
    const keyFingerprint = ed25519Fingerprint(input.publicKey);
    const payloadHash = sha256(botCanonicalJson({ type: 'bot.node.key.rotate', nodeId: input.nodeId, keyFingerprint, expectedRevision: input.expectedRevision }));
    const op = this.store.transaction(now => {
      this.admin(actorId);
      const replay = this.checkOperationReplay(input.operationId, actorId, payloadHash);
      if (replay) return replay;
      const node = this.requireNode(input.nodeId);
      this.checkNodeRevision(node, input.expectedRevision);
      requirePlatform(node.status !== 'revoked', 'permission/denied');
      const nextEpoch = increment(node.node_epoch);
      this.run(
        'UPDATE platform_bot_nodes SET public_key=?,key_fingerprint=?,node_epoch=?,updated_at=? WHERE node_id=?',
        input.publicKey, keyFingerprint, nextEpoch, now, input.nodeId,
      );
      this.review.resetEpoch(input.nodeId, now);
      this.review.registered(input.nodeId, now);
      this.control.botDsh.reconcile(now, { nodeId: input.nodeId }, true);
      const desiredRevision = this.enqueuePolicy(now, input.nodeId, 'operation', input.operationId, true);
      const record: BotOperationRecord = {
        operationId: input.operationId,
        nodeId: input.nodeId,
        type: 'bot.node.key.rotate',
        actorId,
        payload: { nodeId: input.nodeId, keyFingerprint },
        status: 'pending_sync',
        desiredRevision,
        requestedAt: now,
        updatedAt: now,
      };
      this.recordOperation(record, payloadHash);
      this.store.audit(now, 'bot.node.key.rotate', actorId, input.nodeId, keyFingerprint);
      return record;
    });
    this.notifyNode(input.nodeId);
    return op;
  }

  reportReviewStatus(nodeId: string, rawInput: unknown, now: number, challengeAt = now): BotLocalReviewReceipt {
    const node = this.requireNode(nodeId);
    requirePlatform(node.approval === 'approved' && node.status === 'enabled' && this.nodeCatalog(nodeId)?.capabilities.localReview,
      'permission/denied');
    return this.review.report(nodeId, node.node_epoch, rawInput, now, challengeAt);
  }

  reviewDetails(actorId: string, nodeId: string, now: number): BotLocalReviewDetails {
    this.admin(actorId);
    const node = this.requireNode(nodeId);
    return this.review.details(nodeId, node.node_epoch, now, {
      desiredRevision: node.desired_revision, appliedRevision: node.applied_revision,
      contact: this.nodePresence(nodeId, now).state, nodeEnabled: node.status === 'enabled' && node.approval === 'approved',
    }, this.appliedSnapshot(nodeId), this.pendingRestriction(nodeId, node.applied_revision) !== null);
  }

  setReview(actorId: string, nodeId: string, rawInput: unknown): BotLocalReviewSaveResult {
    return this.store.transaction(now => {
      const view = this.reviewDetails(actorId, nodeId, now);
      const change = this.review.update(nodeId, actorId, rawInput, view, now);
      if (!change) return { settings: view.settings, desiredRevision: view.desiredRevision, appliedRevision: view.appliedRevision };
      const desiredRevision = this.enqueuePolicy(now, nodeId, 'policy', platformId('op_'), change.restrictive);
      queueMicrotask(() => this.notifyNode(nodeId));
      return { settings: change.settings, desiredRevision, appliedRevision: view.appliedRevision };
    });
  }

  reportCatalog(nodeId: string, rawInput: unknown, now: number, challengeAt = now): BotNodeReportResponse {
    const input = parseBotNodeReportRequest(rawInput);
    requirePlatform(input);
    const node = this.requireNode(nodeId);
    requirePlatform(node.approval === 'approved' && node.status === 'enabled', 'permission/denied');

    const capabilitiesJson = botCanonicalJson(input.capabilities);
    const modelsJson = botCanonicalJson(input.models);
    const prev = this.get<BotNodeCatalogRow>('SELECT * FROM platform_bot_node_catalogs WHERE node_id=?', nodeId);
    const catalogChanged = !prev || prev.capabilities_json !== capabilitiesJson || prev.models_json !== modelsJson;
    const replay = prev && input.reportRevision === prev.report_revision;
    requirePlatform(!prev || input.reportRevision > prev.report_revision || (replay && !catalogChanged), 'revision/conflict');
    const reviewConfirmed = this.review.catalog(nodeId, input.capabilities.localReview === true, node.desired_revision, challengeAt);
    if (replay && !reviewConfirmed) {
      this.run('UPDATE platform_bot_nodes SET last_contact_at=?,updated_at=? WHERE node_id=?', now, now, nodeId);
      return { schemaVersion: 1, nodeId, reportRevision: input.reportRevision, acceptedCount: input.models.length, reportedAt: now };
    }
    this.run(
      `INSERT INTO platform_bot_node_catalogs(node_id,capabilities_json,models_json,report_revision,reported_at)
       VALUES(?,?,?,?,?)
       ON CONFLICT(node_id) DO UPDATE SET
         capabilities_json=excluded.capabilities_json,
         models_json=excluded.models_json,
         report_revision=excluded.report_revision,
         reported_at=excluded.reported_at`,
      nodeId, capabilitiesJson, modelsJson, input.reportRevision, now,
    );

    this.run('UPDATE platform_bot_nodes SET last_contact_at=?,updated_at=? WHERE node_id=?', now, now, nodeId);
    if (catalogChanged || reviewConfirmed) {
      const previousCapabilities = prev ? JSON.parse(prev.capabilities_json) as BotNodeCapabilitiesReport : null;
      const lostDshDispatch = previousCapabilities?.dshDispatch === true && input.capabilities.dshDispatch !== true;
      const lostSharedGroups = previousCapabilities?.multiUserGroups === true && input.capabilities.multiUserGroups !== true;
      const lostSpaces = (previousCapabilities?.spaces === true && input.capabilities.spaces !== true)
        || (previousCapabilities?.knowledgeHub === true && input.capabilities.knowledgeHub !== true);
      const lostReview = previousCapabilities?.localReview === true && (!input.capabilities.localReview
        || (previousCapabilities.computer === true && input.capabilities.computer !== true));
      if (lostDshDispatch) this.control.botDsh.reconcile(now, { nodeId }, true);
      // Keep registrations' projected capability packs aligned if node browser readiness changed.
      const accountPolicies = this.all<AccountBotPolicyRow>(
        'SELECT * FROM platform_bot_account_policies WHERE node_id=?',
        nodeId,
      );
      for (const row of accountPolicies) {
        const parsed = this.parseAccountPolicyRow(row);
        const packsJson = botCanonicalJson(this.deriveCapabilityPacks(parsed.permissions, input.capabilities));
        this.run(
          `UPDATE platform_bot_registrations SET capabilities_json=?
           WHERE node_id=? AND bot_id IN (SELECT bot_id FROM platform_bot_personal_items WHERE node_id=? AND owner_account_id=?)`,
          packsJson, nodeId, nodeId, row.account_id,
        );
      }
      if (accountPolicies.length > 0 || reviewConfirmed || lostReview) {
        this.enqueuePolicy(now, nodeId, 'policy', platformId('op_'), lostDshDispatch || lostSharedGroups || lostSpaces || lostReview);
        queueMicrotask(() => this.notifyNode(nodeId));
      }
    }
    this.store.audit(now, 'bot.node.report', nodeId, nodeId, `${input.reportRevision}:${input.models.length}`);
    return {
      schemaVersion: 1,
      nodeId,
      reportRevision: input.reportRevision,
      acceptedCount: input.models.length,
      reportedAt: now,
    };
  }

  reportUsage(nodeId: string, rawInput: unknown, now: number): BotNodeUsageReportResponse {
    const input = parseBotNodeUsageReportRequest(rawInput);
    requirePlatform(input);
    const node = this.requireNode(nodeId);
    requirePlatform(node.approval === 'approved' && node.status === 'enabled', 'permission/denied');

    const stmt = this.store.db.prepare(`
      INSERT INTO platform_bot_account_usage(
        node_id,day_key,account_id,turns_count,tokens_used,search_calls,browser_pages,active_schedules,updated_at
      ) VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(node_id,day_key,account_id) DO UPDATE SET
        turns_count=excluded.turns_count,
        tokens_used=excluded.tokens_used,
        search_calls=excluded.search_calls,
        browser_pages=excluded.browser_pages,
        active_schedules=excluded.active_schedules,
        updated_at=excluded.updated_at
    `);
    for (const item of input.accounts) {
      stmt.run(
        nodeId,
        input.dayKey,
        item.accountId,
        item.turnsCount,
        item.tokensUsed,
        item.searchCalls,
        item.browserPages,
        item.activeSchedules,
        item.updatedAt,
      );
    }
    // Retain recent 7 UTC days of sanitized daily counters.
    const cutoffDay = botUtcDayKey(now - 7 * 86_400_000);
    this.run('DELETE FROM platform_bot_account_usage WHERE node_id=? AND day_key<?', nodeId, cutoffDay);
    this.run('UPDATE platform_bot_nodes SET last_contact_at=?,updated_at=? WHERE node_id=?', now, now, nodeId);
    return {
      schemaVersion: 1,
      nodeId,
      dayKey: input.dayKey,
      acceptedCount: input.accounts.length,
      reportedAt: now,
    };
  }

  accountHasEnabledBotGrant(accountId: string): boolean {
    return this.get(
      `SELECT 1 FROM platform_bot_account_policies WHERE account_id=? AND status='enabled' LIMIT 1`,
      accountId,
    ) !== undefined;
  }

  // ---------------------------------------------------------------------------
  // Cross-entity revocation linkage (account, phone registration, single login)
  // ---------------------------------------------------------------------------

  projectAccountPolicy(now: number, accountId: string, parentOperationId?: string): void {
    const affectedNodes = this.store.transaction(txNow => {
      requirePlatform(now === txNow, 'authority/unavailable');
      const nodes = this.all<{ node_id: string }>(
        `SELECT node_id FROM platform_bot_grants WHERE account_id=?
         UNION
         SELECT node_id FROM platform_bot_account_policies WHERE account_id=?
         ORDER BY node_id`,
        accountId,
        accountId,
      );
      const ids = new Set([...nodes.map(node => node.node_id), ...this.groups.reconcileAccount(accountId, now)]);
      for (const nodeId of ids) {
        this.enqueuePolicy(now, nodeId, 'policy', platformId('op_'), true, parentOperationId ?? null);
      }
      return [...ids];
    });
    for (const nodeId of affectedNodes) queueMicrotask(() => this.notifyNode(nodeId));
  }

  projectGroupDisplayName(accountId: string, now: number): void {
    for (const nodeId of this.groups.memberNodes(accountId)) {
      this.enqueuePolicy(now, nodeId, 'policy', platformId('op_'), false);
      queueMicrotask(() => this.notifyNode(nodeId));
    }
  }

  projectPhoneChange(now: number, accountId: string, _registrationId: string, restrictive: boolean, parentOperationId?: string): void {
    const affectedNodes = this.store.transaction(txNow => {
      requirePlatform(now === txNow, 'authority/unavailable');
      const nodes = this.all<{ node_id: string }>(
        `SELECT node_id FROM platform_bot_grants WHERE account_id=?
         UNION
         SELECT node_id FROM platform_bot_account_policies WHERE account_id=?
         ORDER BY node_id`,
        accountId,
        accountId,
      );
      for (const { node_id } of nodes) {
        this.enqueuePolicy(now, node_id, 'policy', platformId('op_'), restrictive, parentOperationId ?? null);
      }
      return nodes.map(n => n.node_id);
    });
    for (const nodeId of affectedNodes) queueMicrotask(() => this.notifyNode(nodeId));
  }

  projectLoginRevocation(now: number, accountId: string, loginSessionId: string, revokedAt = now, parentOperationId?: string): void {
    const affectedNodes = this.store.transaction(txNow => {
      const login = this.login(loginSessionId);
      requirePlatform(now === txNow && login?.account_id === accountId && login.revoked_at === revokedAt, 'authority/unavailable');
      const rows = this.all<{ node_id: string; expires_at: number }>(
        'SELECT node_id,expires_at FROM platform_bot_lease_max WHERE login_session_id=? AND account_id=? ORDER BY node_id',
        loginSessionId,
        accountId,
      );
      const woken: string[] = [];
      for (const row of rows) {
        const stored = this.get<{ body: string }>(
          'SELECT body FROM platform_bot_revocations WHERE node_id=? AND login_session_id=?',
          row.node_id,
          loginSessionId,
        );
        if (stored) continue;
        const retainUntil = platformRevocationRetainUntil(row.expires_at, revokedAt);
        if (retainUntil <= now) continue;
        const revocation = parseBotLoginRevocation({
          schemaVersion: 1,
          nodeId: row.node_id,
          accountId,
          loginSessionId,
          operationId: platformId('op_'),
          revokedAt,
          maxIssuedLeaseExpiresAt: row.expires_at,
          retainUntil,
        });
        requirePlatform(revocation, 'authority/unavailable');

        const node = this.requireNode(row.node_id);
        const desiredRevision = increment(node.desired_revision);
        const cursor = increment(node.next_cursor);
        this.run('UPDATE platform_bot_nodes SET desired_revision=?,next_cursor=?,updated_at=? WHERE node_id=?', desiredRevision, cursor, now, row.node_id);
        this.run(
          'INSERT INTO platform_bot_revocations(node_id,login_session_id,retain_until,body) VALUES(?,?,?,?)',
          row.node_id, loginSessionId, retainUntil, botCanonicalJson(revocation),
        );
        const updatedNode = this.requireNode(row.node_id);
        const snapshot = this.buildPolicySnapshot(updatedNode, desiredRevision, now, true);
        this.persistPolicySnapshot(snapshot);
        const delivery: StoredOutboxDelivery = {
          cursor,
          operationId: revocation.operationId,
          kind: 'login-revocation',
          desiredRevision,
          baseAppliedRevision: updatedNode.applied_revision,
          snapshot,
          revocation,
        };
        this.run(
          `INSERT INTO platform_bot_node_outbox(node_id,cursor,operation_id,revision,restrictive,body,ack,parent_operation_id,queued_at,ack_at)
           VALUES(?,?,?,?,1,?,NULL,?,?,NULL)`,
          row.node_id, cursor, revocation.operationId, desiredRevision, botCanonicalJson(delivery), parentOperationId ?? null, now,
        );
        this.store.audit(now, 'bot.control.login-revocation', accountId, row.node_id, revocation.operationId);
        woken.push(row.node_id);
      }
      return woken;
    });
    for (const nodeId of affectedNodes) queueMicrotask(() => this.notifyNode(nodeId));
  }

  loginRevocations(loginSessionId: string): BotLoginRevocation[] {
    return this.store.transaction(now =>
      this.all<{ body: string }>(
        `SELECT r.body FROM platform_bot_lease_max l
         JOIN platform_bot_revocations r ON r.node_id=l.node_id AND r.login_session_id=l.login_session_id
         WHERE l.login_session_id=? AND r.retain_until>? ORDER BY l.node_id`,
        loginSessionId,
        now,
      ).map(row => {
        const parsed = parseBotLoginRevocation(JSON.parse(row.body));
        requirePlatform(parsed, 'authority/unavailable');
        return parsed;
      }),
    );
  }

  // ---------------------------------------------------------------------------
  // Control long-poll & idempotent ACK
  // ---------------------------------------------------------------------------

  private sharedGroupCompatible(nodeId: string, snapshot: BotNodePolicySnapshot): boolean {
    if (snapshot.sharedGroups === undefined && !snapshot.accountPolicies.some(policy => policy.permissions.multiUserGroups === true)) return true;
    return this.nodeCatalog(nodeId)?.capabilities.multiUserGroups === true;
  }

  /** Never send an unsupported extension, even on redelivery or reconciliation. */
  private policyCompatible(nodeId: string, snapshot: BotNodePolicySnapshot): boolean {
    if (hasReservedModel(snapshot)) return false;
    if (snapshot.localReview && (!this.nodeCatalog(nodeId)?.capabilities.localReview
      || !this.review.compatible(nodeId, snapshot, this.requireNode(nodeId).node_epoch))) return false;
    if (!this.sharedGroupCompatible(nodeId, snapshot)) return false;
    if (!snapshot.accountPolicies.some(policy => policy.spaces !== undefined)) return true;
    return this.nodeCatalog(nodeId)?.capabilities.spaces === true;
  }

  private signOutboxDelivery(nodeId: string, stored: StoredOutboxDelivery, now: number): BotNodeControlDelivery {
    requirePlatform(this.signing, 'authority/unavailable');
    let signedSnapshot: BotSigned<'bot-policy'> | null = null;
    // On downgrade, let the node consume old cursors without an unsupported payload. A fresh
    // cumulative policy follows the capability report and preserves ordinary Bot policy changes.
    if (stored.snapshot && this.policyCompatible(nodeId, stored.snapshot)) {
      const stableId = `${nodeId}:${stored.snapshot.policyRevision}`;
      if (stored.snapshot.expiresAt <= now) {
        if (!stored.snapshot.localReview) signedSnapshot = this.signing.cachedBotDelivery('bot-policy', stableId);
      } else {
        signedSnapshot = this.signing.signBotPolicy(stored.snapshot, stableId);
      }
    }
    let signedRevocation: BotSigned<'bot-login-revocation'> | null = null;
    if (stored.revocation) {
      const cached = this.signing.cachedBotDelivery('bot-login-revocation', stored.revocation.operationId);
      signedRevocation = cached ?? (stored.revocation.retainUntil <= now
        ? null
        : this.signing.signBotLoginRevocation(stored.revocation, stored.revocation.operationId));
    }
    return {
      cursor: stored.cursor,
      operationId: stored.operationId,
      kind: stored.kind,
      desiredRevision: stored.desiredRevision,
      baseAppliedRevision: stored.baseAppliedRevision,
      snapshot: signedSnapshot,
      revocation: signedRevocation,
    };
  }

  sharedGroupPollWait(nodeId: string, waitMs: number): number {
    return this.groups.activeOnNode(nodeId) ? Math.min(waitMs, SHARED_GROUP_POLICY_RENEWAL_MS) : waitMs;
  }

  private pendingRestriction(nodeId: string, appliedRevision: number): number | null {
    // ACK of a cursor skipped during downgrade is not proof that its restriction was applied.
    const restriction = this.get<{ revision: number | null }>(
      `SELECT MAX(revision) AS revision FROM platform_bot_node_outbox
       WHERE node_id=? AND restrictive=1 AND (ack IS NULL OR revision>?)`,
      nodeId, appliedRevision,
    );
    return restriction?.revision ?? null;
  }

  private cleanupGroupRenewals(node: BotNodeRow, now: number): void {
    const obsolete = this.all<{ cursor: number; revision: number }>(`SELECT o.cursor,o.revision
      FROM platform_bot_group_policy_renewals r JOIN platform_bot_node_outbox o ON o.node_id=r.node_id AND o.cursor=r.cursor
      WHERE r.node_id=? AND o.queued_at<=? AND o.cursor<=? AND o.revision NOT IN (?,?) ORDER BY o.cursor LIMIT 100`,
    node.node_id, now - SHARED_GROUP_RENEWAL_HISTORY_MS, node.consumed_cursor, node.applied_revision, node.desired_revision);
    for (const { cursor, revision } of obsolete) {
      this.run('DELETE FROM platform_bot_node_outbox WHERE node_id=? AND cursor=?', node.node_id, cursor);
      this.run('DELETE FROM platform_bot_node_policies WHERE node_id=? AND revision=?', node.node_id, revision);
      this.run("DELETE FROM platform_bot_signed_delivery WHERE purpose='bot-policy' AND object_id=?", `${node.node_id}:${revision}`);
    }
  }

  private cleanupRevocations(nodeId: string, now: number): void {
    this.run(
      `DELETE FROM platform_bot_revocations WHERE node_id=? AND login_session_id IN (
         SELECT r.login_session_id FROM platform_bot_revocations r
         JOIN platform_bot_node_outbox o ON o.node_id=r.node_id AND o.operation_id=json_extract(r.body,'$.operationId')
         WHERE r.node_id=? AND r.retain_until<=?
           AND json_extract(o.ack,'$.status') IN ('applied','failed')
         ORDER BY r.retain_until, r.login_session_id LIMIT 100
       )`,
      nodeId, nodeId, now,
    );
  }

  appliedSnapshot(nodeId: string, revision?: number): BotNodePolicySnapshot | null {
    const node = this.requireNode(nodeId);
    const target = revision ?? node.applied_revision;
    if (target <= 0) return null;
    const row = this.get<{ body: string }>(
      'SELECT body FROM platform_bot_node_policies WHERE node_id=? AND revision=?',
      nodeId, target,
    );
    if (!row) return null;
    const value = JSON.parse(row.body);
    const parsed = parseBotNodePolicySnapshot(value);
    if (!parsed && hasReservedModel(value)) return null;
    requirePlatform(parsed, 'authority/unavailable');
    return parsed;
  }

  poll(
    nodeId: string,
    afterCursor: number,
    reconcileOperationIds: readonly string[],
    now: number,
  ): BotNodeControlPollResponse {
    const node = this.requireNode(nodeId);
    requirePlatform(afterCursor <= node.consumed_cursor, 'revision/conflict');
    this.cleanupRevocations(nodeId, now);
    this.cleanupGroupRenewals(node, now);

    // Renew expiring or expired applied policy automatically when outbox is drained.
    // An applied policy with no signature in the current delivery cache was signed under
    // trust this Gateway no longer holds (the cache is cleared when trust is rebuilt), so
    // the node cannot verify it: issue a fresh revision instead of waiting for expiry.
    const currentSnapshot = this.appliedSnapshot(nodeId);
    const unsignedUnderCurrentTrust = currentSnapshot !== null && !this.get(
      `SELECT 1 FROM platform_bot_signed_delivery WHERE purpose='bot-policy' AND object_id=?`,
      `${nodeId}:${currentSnapshot.policyRevision}`,
    );
    if (node.next_cursor === node.consumed_cursor && node.approval === 'approved' && node.status === 'enabled') {
      const latest = node.desired_revision === node.applied_revision ? currentSnapshot : this.appliedSnapshot(nodeId, node.desired_revision);
      const sharedGroupRenewal = this.groups.activeOnNode(nodeId)
        && (!latest || latest.issuedAt + SHARED_GROUP_POLICY_RENEWAL_MS <= now);
      const replaceInvalid = !latest && node.desired_revision > 0;
      if (!latest || sharedGroupRenewal || (latest.localReview && latest.expiresAt <= now)
        || (currentSnapshot && (currentSnapshot.expiresAt <= now + 60_000 || unsignedUnderCurrentTrust))) {
        this.enqueuePolicy(now, nodeId, 'policy', platformId('op_'), replaceInvalid, null, sharedGroupRenewal);
      }
    }

    const refreshed = this.requireNode(nodeId);
    const nextRow = this.get<BotOutboxRow>(
      'SELECT * FROM platform_bot_node_outbox WHERE node_id=? AND cursor>? ORDER BY cursor LIMIT 1',
      nodeId,
      refreshed.consumed_cursor,
    );

    const deliveries: BotNodeControlDelivery[] = [];
    if (nextRow) {
      const stored = JSON.parse(nextRow.body) as StoredOutboxDelivery;
      deliveries.push(this.signOutboxDelivery(nodeId, stored, now));
      if (nextRow.cursor > refreshed.delivered_cursor) {
        this.run('UPDATE platform_bot_nodes SET delivered_cursor=? WHERE node_id=?', nextRow.cursor, nodeId);
      }
    }

    const restrictionPendingRevision = this.pendingRestriction(nodeId, refreshed.applied_revision);

    const reconciliation: Array<{ delivery: BotNodeControlDelivery; ack: BotNodeControlAckRequest }> = [];
    if (reconcileOperationIds.length > 0) {
      const requested = this.get<BotOutboxRow & { ack: string }>(
        `SELECT * FROM platform_bot_node_outbox
         WHERE node_id=? AND operation_id IN (SELECT value FROM json_each(?)) AND ack IS NOT NULL
         ORDER BY cursor LIMIT 1`,
        nodeId,
        JSON.stringify(reconcileOperationIds),
      );
      if (requested) {
        const stored = JSON.parse(requested.body) as StoredOutboxDelivery;
        reconciliation.push({
          delivery: this.signOutboxDelivery(nodeId, stored, now),
          ack: JSON.parse(requested.ack) as BotNodeControlAckRequest,
        });
      }
    }

    this.run('UPDATE platform_bot_nodes SET last_contact_at=? WHERE node_id=?', now, nodeId);
    this.review.control(nodeId, now);

    return {
      schemaVersion: 1,
      nodeId,
      desiredRevision: refreshed.desired_revision,
      appliedRevision: refreshed.applied_revision,
      controlCursor: refreshed.consumed_cursor,
      restrictionPendingRevision,
      deliveries,
      reconciliation,
    };
  }

  ack(nodeId: string, rawAck: unknown, now: number): { delivery: BotNodeControlDelivery; ack: BotNodeControlAckRequest } {
    const ack = parseBotNodeControlAckRequest(rawAck);
    requirePlatform(ack);
    const node = this.requireNode(nodeId);
    const row = this.get<BotOutboxRow>(
      'SELECT * FROM platform_bot_node_outbox WHERE node_id=? AND operation_id=?',
      nodeId,
      ack.operationId,
    );
    requirePlatform(row, 'resource/not-found');
    requirePlatform(row.cursor === ack.controlCursor && row.cursor <= node.delivered_cursor, 'revision/conflict');
    if (row.ack === null) {
      requirePlatform(row.cursor === increment(node.consumed_cursor), 'revision/conflict');
    }
    const stored = JSON.parse(row.body) as StoredOutboxDelivery;
    const { resultDigest, ...resultFields } = ack;
    const expectedDigest = sha256(botNodeControlAckDigestBytes(nodeId, stored.desiredRevision, resultFields));
    requirePlatform(resultDigest === expectedDigest, 'operation/conflict');

    const encodedAck = botCanonicalJson(ack);
    if (row.ack === encodedAck) {
      this.run('UPDATE platform_bot_nodes SET last_contact_at=? WHERE node_id=?', now, nodeId);
      return { delivery: this.signOutboxDelivery(nodeId, stored, now), ack };
    }
    if (row.ack !== null) {
      const prev = JSON.parse(row.ack) as BotNodeControlAckRequest;
      requirePlatform(prev.status === 'unknown' && ack.status !== 'unknown', 'operation/conflict');
    }

    if (ack.status === 'applied') {
      requirePlatform(ack.resultRevision === stored.desiredRevision, 'revision/conflict');
      if (stored.snapshot && this.policyCompatible(nodeId, stored.snapshot) && (!stored.snapshot.localReview
        || (stored.snapshot.expiresAt > now && this.signing?.cachedBotDelivery('bot-policy', `${nodeId}:${stored.desiredRevision}`)))) {
        requirePlatform(stored.snapshot.policyRevision >= node.applied_revision, 'revision/conflict');
        this.run(
          'UPDATE platform_bot_nodes SET applied_revision=?,policy_issued_at=?,policy_expires_at=?,updated_at=?,last_contact_at=? WHERE node_id=?',
          stored.snapshot.policyRevision, stored.snapshot.issuedAt, stored.snapshot.expiresAt, now, now, nodeId,
        );
        this.reconcilePersonalPolicy(stored.snapshot, now);
        this.review.control(nodeId, now);
      } else {
        this.run('UPDATE platform_bot_nodes SET updated_at=?,last_contact_at=? WHERE node_id=?', now, now, nodeId);
      }
    } else {
      this.run('UPDATE platform_bot_nodes SET updated_at=?,last_contact_at=? WHERE node_id=?', now, now, nodeId);
    }

    this.run(
      'UPDATE platform_bot_node_outbox SET ack=?,ack_at=? WHERE node_id=? AND cursor=?',
      encodedAck, ack.status === 'unknown' ? null : now, nodeId, row.cursor,
    );
    if (row.ack === null) {
      this.run('UPDATE platform_bot_nodes SET consumed_cursor=? WHERE node_id=?', row.cursor, nodeId);
    }

    // Update operation ledger row if one exists
    const opRow = this.get<BotOperationRow>('SELECT * FROM platform_bot_node_operations WHERE operation_id=?', stored.operationId);
    if (opRow) {
      const parsedOp = this.parseStoredOperation(opRow);
      const updatedOp: BotOperationRecord = { ...parsedOp, status: ack.status, updatedAt: now };
      this.run(
        'UPDATE platform_bot_node_operations SET status=?,body=?,updated_at=? WHERE operation_id=?',
        ack.status, botCanonicalJson(updatedOp), now, stored.operationId,
      );
    }

    this.store.audit(now, 'bot.control.ack', nodeId, stored.operationId, ack.status);
    this.cleanupRevocations(nodeId, now);
    return { delivery: this.signOutboxDelivery(nodeId, stored, now), ack };
  }

  // ---------------------------------------------------------------------------
  // Account-level Bot policy, user-created Bot lifecycle & App directory
  // ---------------------------------------------------------------------------

  private personalBot(nodeId: string, botId: string): PersonalBotRow | undefined {
    return this.get<PersonalBotRow>('SELECT * FROM platform_bot_personal_items WHERE node_id=? AND bot_id=?', nodeId, botId);
  }

  private accountPolicyRow(accountId: string): AccountBotPolicyRow | undefined {
    return this.get<AccountBotPolicyRow>('SELECT * FROM platform_bot_account_policies WHERE account_id=?', accountId);
  }

  private personalCount(accountId: string): number {
    return Number(this.get<{ total: number }>(`SELECT count(*) AS total FROM platform_bot_personal_items
      WHERE owner_account_id=? AND state NOT IN ('deleted','failed')`, accountId)?.total ?? 0);
  }

  private personalRows(accountId: string): PersonalBotRow[] {
    return this.all<PersonalBotRow>(`SELECT * FROM platform_bot_personal_items WHERE owner_account_id=?
      ORDER BY CASE WHEN state IN ('deleted','failed') THEN 1 ELSE 0 END, created_at DESC, bot_id LIMIT 128`, accountId);
  }

  private personalItem(row: PersonalBotRow): BotPersonalItem {
    return {
      nodeId: row.node_id, botId: row.bot_id, displayName: row.display_name, avatar: row.avatar,
      revision: row.revision, operationId: row.current_operation_id, state: row.state,
    };
  }

  private personalNodeAvailable(nodeId: string, now: number): boolean {
    const node = this.nodeRow(nodeId);
    if (!node || node.approval !== 'approved' || node.status !== 'enabled') return false;
    return this.nodePresence(nodeId, now).state === 'online';
  }

  private personalNodeHasCapacity(nodeId: string): boolean {
    const row = this.get<{ total: number }>(
      `SELECT count(*) AS total FROM platform_bot_personal_items WHERE node_id=? AND state NOT IN ('deleted','failed')`,
      nodeId,
    );
    return Number(row?.total ?? 0) < BOT_MAX_BOTS_PER_NODE;
  }

  personalAppDirectory(accountId: string, now: number): BotPersonalAppDirectory {
    this.activeAccount(accountId);
    const policyRow = this.accountPolicyRow(accountId);
    const used = this.personalCount(accountId);
    const creation = policyRow && policyRow.status === 'enabled' && Boolean(policyRow.can_create) ? {
      limit: policyRow.bot_limit, used,
      available: used < policyRow.bot_limit && this.personalNodeAvailable(policyRow.node_id, now)
        && this.personalNodeHasCapacity(policyRow.node_id),
    } : null;
    return { schemaVersion: 1, creation, bots: this.personalRows(accountId).map(row => this.personalItem(row)) };
  }

  accountBotSummary(accountId: string, now: number): Omit<AccountBotManagementView, 'nodes' | 'bots' | 'historyCount' | 'groupImpact'> {
    const account = this.account(accountId);
    const policyRow = this.accountPolicyRow(accountId);
    const rawPolicy = policyRow ? this.parseAccountPolicyRow(policyRow) : null;
    const policy = rawPolicy
      ? { ...rawPolicy, permissions: normalizeAccountPermissions(rawPolicy.permissions, account?.role === 'admin') }
      : null;
    const dayKey = botUtcDayKey(now);
    const usageRow = policy
      ? this.get<AccountBotUsageRow>(
          'SELECT * FROM platform_bot_account_usage WHERE node_id=? AND day_key=? AND account_id=?',
          policy.nodeId, dayKey, accountId,
        )
      : this.get<AccountBotUsageRow>(
          'SELECT * FROM platform_bot_account_usage WHERE day_key=? AND account_id=? ORDER BY updated_at DESC LIMIT 1',
          dayKey, accountId,
        );
    const usageToday: BotAccountUsageItem | null = usageRow ? {
      accountId: usageRow.account_id,
      turnsCount: usageRow.turns_count,
      tokensUsed: usageRow.tokens_used,
      searchCalls: usageRow.search_calls,
      browserPages: usageRow.browser_pages,
      activeSchedules: usageRow.active_schedules,
      updatedAt: usageRow.updated_at,
    } : null;

    return { policy, used: this.personalCount(accountId), dayKey, usageToday };
  }

  private consolePersonalItem(row: PersonalBotRow, nodeNames: ReadonlyMap<string, string>): AccountBotItemView {
    const state = this.get<{ status: PersonalBotOperationRow['status'] | null; registered: number }>(`SELECT
        (SELECT status FROM platform_bot_personal_operations WHERE operation_id=?) AS status,
        EXISTS (SELECT 1 FROM platform_bot_registrations WHERE node_id=? AND bot_id=?) AS registered`,
      row.current_operation_id, row.node_id, row.bot_id)!;
    return {
      ...this.personalItem(row), nodeName: nodeNames.get(row.node_id) ?? row.node_id,
      ownerAccountId: row.owner_account_id, createdAt: row.created_at,
      applied: state.status === 'applied', operationStatus: state.status, registered: Boolean(state.registered),
    };
  }

  accountBotView(accountId: string, now: number): AccountBotManagementView {
    const allNodes = this.all<BotNodeRow>('SELECT * FROM platform_bot_nodes ORDER BY coalesce(display_alias,display_name), node_id');
    const nodeNameById = new Map(allNodes.map(n => [n.node_id, n.display_alias ?? n.display_name]));
    const nodes: AccountBotNodeChoice[] = allNodes
      .filter(n => n.approval === 'approved' && n.status === 'enabled')
      .map(n => {
        const cat = this.nodeCatalog(n.node_id);
        return {
          nodeId: n.node_id,
          nodeName: n.display_alias ?? n.display_name,
          online: this.nodePresence(n.node_id, now).state === 'online',
          capabilities: cat?.capabilities ?? null,
          models: cat?.models ?? [],
        };
      });

    const bots = this.personalRows(accountId).map(row => this.consolePersonalItem(row, nodeNameById));

    const historyCount = this.get<{ total: number }>('SELECT count(*) AS total FROM platform_bot_personal_items WHERE owner_account_id=?', accountId)!.total;
    const groupImpact = this.get<{ owned: number; joined: number }>(`SELECT
        count(*) FILTER (WHERE g.owner_account_id=m.account_id) AS owned,
        count(*) FILTER (WHERE g.owner_account_id<>m.account_id) AS joined
      FROM platform_bot_group_members m JOIN platform_bot_groups g USING(group_id)
      WHERE m.account_id=? AND m.status='active' AND g.status='active'`, accountId)!;
    return { ...this.accountBotSummary(accountId, now), nodes, bots, historyCount, groupImpact };
  }

  userBotPage(actorId: string, requestedPage: number, scope?: string) {
    this.admin(actorId);
    const pageSize = 25;
    const column = scope?.startsWith('acc_') ? 'owner_account_id' : 'node_id';
    const where = `state<>'deleted'${scope ? ` AND ${column}=?` : ''}`;
    const args = scope ? [scope] : [];
    const total = this.get<{ total: number }>(`SELECT count(*) AS total FROM platform_bot_personal_items WHERE ${where}`, ...args)!.total;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(requestedPage, pages);
    const nodes = this.all<BotNodeRow>('SELECT * FROM platform_bot_nodes');
    const nodeNameById = new Map(nodes.map(n => [n.node_id, n.display_alias ?? n.display_name]));
    const rows = this.all<PersonalBotRow>(
      `SELECT * FROM platform_bot_personal_items WHERE ${where}
       ORDER BY created_at DESC, bot_id LIMIT ? OFFSET ?`, ...args, pageSize, (page - 1) * pageSize,
    );
    const items = rows.map(row => this.consolePersonalItem(row, nodeNameById));
    return { items, total, pages, page, scope };
  }

  setAccountBotPolicy(
    actorId: string,
    accountId: string,
    input: SetAccountBotPolicyInput,
  ): { policy: AccountBotPolicySettings; isFirstEnableForAccount: boolean } {
    requirePlatform(
      isPlatformAccountId(accountId) &&
      isBotNodeId(input.nodeId) &&
      (input.status === 'enabled' || input.status === 'disabled') &&
      typeof input.canCreate === 'boolean' &&
      Number.isSafeInteger(input.limit) &&
      input.limit > 0 &&
      input.limit <= BOT_PERSONAL_MAX_PER_ACCOUNT &&
      Number.isSafeInteger(input.expectedRevision) &&
      input.expectedRevision >= 0 &&
      parseBotAccountPermissions(input.permissions) !== null &&
      parseBotAccountQuotas(input.quotas) !== null &&
      Array.isArray(input.allowedModels) &&
      input.allowedModels.length <= BOT_MAX_MODELS_PER_NODE,
    );
    const dedupedModels: string[] = [];
    const seenModels = new Set<string>();
    for (const m of input.allowedModels) {
      requirePlatform(isBotChatModelId(m) && m.length <= 128 && !seenModels.has(m));
      seenModels.add(m);
      dedupedModels.push(m);
    }
    requirePlatform(
      input.defaultModel === null || (typeof input.defaultModel === 'string' && seenModels.has(input.defaultModel)),
    );

    const out = this.store.transaction(now => {
      this.admin(actorId);
      const account = this.account(accountId);
      requirePlatform(account, 'resource/not-found');
      if (input.permissions.computer === true) {
        requirePlatform(account.role === 'admin', 'permission/denied');
      }
      const normalizedPermissions = normalizeAccountPermissions(input.permissions, account.role === 'admin');
      const node = this.requireNode(input.nodeId);
      const existingRow = this.accountPolicyRow(accountId);
      const existing = existingRow ? this.parseAccountPolicyRow(existingRow) : null;
      requirePlatform((existing?.revision ?? 0) === input.expectedRevision, 'revision/conflict');

      if (existing && existing.nodeId !== input.nodeId) {
        // Keep the account on the same node ledger after it owns any Bot.
        requirePlatform(!this.get('SELECT 1 FROM platform_bot_personal_items WHERE owner_account_id=? LIMIT 1', accountId), 'revision/conflict');
      }
      if (input.status === 'enabled') {
        requirePlatform(node.approval === 'approved' && node.status === 'enabled', 'bot/personal-unavailable');
      }
      const catalog = this.nodeCatalog(input.nodeId);
      if (dedupedModels.length > 0) {
        requirePlatform(catalog !== null, 'bot/personal-unavailable');
        const catalogIds = new Set(catalog.models.map(m => m.id));
        requirePlatform(dedupedModels.every(m => catalogIds.has(m)), 'request/invalid');
      }

      const revision = increment(input.expectedRevision);
      const permissionsJson = botCanonicalJson(normalizedPermissions);
      const allowedModelsJson = botCanonicalJson(dedupedModels);
      const quotasJson = botCanonicalJson(input.quotas);
      this.run(
        `INSERT INTO platform_bot_account_policies(
           account_id,node_id,status,can_create,bot_limit,permissions_json,allowed_models_json,default_model,quotas_json,revision,updated_at
         ) VALUES(?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(account_id) DO UPDATE SET
           node_id=excluded.node_id,
           status=excluded.status,
           can_create=excluded.can_create,
           bot_limit=excluded.bot_limit,
           permissions_json=excluded.permissions_json,
           allowed_models_json=excluded.allowed_models_json,
           default_model=excluded.default_model,
           quotas_json=excluded.quotas_json,
           revision=excluded.revision,
           updated_at=excluded.updated_at`,
        accountId, input.nodeId, input.status, input.canCreate ? 1 : 0, input.limit,
        permissionsJson, allowedModelsJson, input.defaultModel, quotasJson, revision, now,
      );

      this.control.botDsh.reconcile(now, { accountId }, true);
      const affectedGroupNodes = new Set(this.groups.reconcileAccount(accountId, now));
      if (existing && existing.nodeId !== input.nodeId && (existing.permissions.dshDispatch || existing.permissions.computer)) {
        affectedGroupNodes.add(existing.nodeId);
      }
      for (const nodeId of affectedGroupNodes) {
        if (nodeId === input.nodeId) continue;
        this.enqueuePolicy(now, nodeId, 'policy', platformId('op_'), true);
        queueMicrotask(() => this.notifyNode(nodeId));
      }
      // Keep existing user Bots' registrations projected in sync with the account policy.
      const derivedPacks = this.deriveCapabilityPacks(normalizedPermissions, catalog?.capabilities ?? null);
      this.run(
        `UPDATE platform_bot_registrations
         SET allowed_models_json=?,capabilities_json=?
         WHERE node_id=? AND bot_id IN (SELECT bot_id FROM platform_bot_personal_items WHERE node_id=? AND owner_account_id=?)`,
        allowedModelsJson, botCanonicalJson(derivedPacks), input.nodeId, input.nodeId, accountId,
      );

      const restrictive =
        affectedGroupNodes.has(input.nodeId) || input.status !== 'enabled' ||
        (existing !== null && (
          existing.allowedModels.some(m => !seenModels.has(m)) ||
          (existing.permissions.search && !normalizedPermissions.search) ||
          (existing.permissions.browser && !normalizedPermissions.browser) ||
          (existing.permissions.schedules && !normalizedPermissions.schedules) ||
          (existing.permissions.connectors && !normalizedPermissions.connectors) ||
          (Boolean(existing.permissions.computer) && !normalizedPermissions.computer) ||
          (existing.permissions.enterpriseConnectors === true && !normalizedPermissions.enterpriseConnectors) ||
          (existing.permissions.intranetConnectors === true && !normalizedPermissions.intranetConnectors) ||
          (existing.permissions.dshDispatch === true && !normalizedPermissions.dshDispatch) ||
          (existing.permissions.multiUserGroups === true && !normalizedPermissions.multiUserGroups)
        ));

      this.enqueuePolicy(now, input.nodeId, 'operation', platformId('op_'), restrictive);
      this.store.audit(
        now,
        'bot.account.policy.set',
        actorId,
        accountId,
        `${input.nodeId}:${input.status}:create=${input.canCreate ? 1 : 0}:limit=${input.limit}:models=${dedupedModels.length}${normalizedPermissions.computer ? ':computer=1' : ''}`,
      );

      const saved: AccountBotPolicySettings = {
        nodeId: input.nodeId,
        status: input.status,
        canCreate: input.canCreate,
        limit: input.limit,
        permissions: normalizedPermissions,
        allowedModels: dedupedModels,
        defaultModel: input.defaultModel,
        quotas: input.quotas,
        revision,
        updatedAt: now,
      };
      return {
        policy: saved,
        isFirstEnableForAccount: existing === null && input.status === 'enabled',
      };
    });

    this.notifyNode(input.nodeId);
    return out;
  }

  private recordPersonalOperation(row: PersonalBotRow, actorId: string, type: PersonalBotOperationRow['type'],
    status: PersonalBotOperationRow['status'], hash: string, now: number): void {
    this.run(`INSERT INTO platform_bot_personal_operations (operation_id,node_id,bot_id,actor_id,revision,type,status,payload_hash,created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`, row.current_operation_id, row.node_id, row.bot_id, actorId, row.revision, type, status, hash, now);
    this.store.audit(now, `bot.personal.${type}`, actorId, `${row.node_id}:${row.bot_id}`, row.current_operation_id);
  }

  private stopPersonalAccess(row: PersonalBotRow, now: number): number | null {
    const groupChanged = this.groups.removeBot(row.node_id, row.bot_id, now);
    const grant = this.get<BotGrantRow>(`SELECT * FROM platform_bot_grants WHERE node_id=? AND bot_id=? AND account_id=?`,
      row.node_id, row.bot_id, row.owner_account_id);
    if (!grant || grant.status === 'revoked') {
      if (!groupChanged) return row.policy_revision;
      const revision = this.enqueuePolicy(now, row.node_id, 'operation', platformId('op_'), true, row.current_operation_id);
      queueMicrotask(() => this.notifyNode(row.node_id));
      return revision;
    }
    this.run(`UPDATE platform_bot_grants SET status='revoked',grant_epoch=?,revision=?,updated_at=?
      WHERE node_id=? AND bot_id=? AND account_id=?`, increment(grant.grant_epoch), increment(grant.revision), now,
    row.node_id, row.bot_id, row.owner_account_id);
    this.run(`UPDATE platform_bot_registrations SET status='disabled' WHERE node_id=? AND bot_id=?`, row.node_id, row.bot_id);
    const revision = this.enqueuePolicy(now, row.node_id, 'operation', platformId('op_'), true, row.current_operation_id);
    queueMicrotask(() => this.notifyNode(row.node_id));
    return revision;
  }

  mutatePersonalBot(accountId: string, input: BotPersonalMutation, now: number): BotPersonalItem {
    return this.store.transaction(() => {
      this.activeAccount(accountId);
      const hash = sha256(botCanonicalJson(input));
      const replay = this.get<PersonalBotOperationRow>('SELECT * FROM platform_bot_personal_operations WHERE operation_id=?', input.operationId);
      if (replay) {
        requirePlatform(replay.actor_id === accountId && replay.payload_hash === hash, 'operation/conflict');
        const row = this.personalBot(replay.node_id, replay.bot_id);
        requirePlatform(row?.owner_account_id === accountId, 'permission/denied');
        return this.personalItem(row);
      }
      if (input.type === 'create') {
        const policyRow = this.accountPolicyRow(accountId);
        requirePlatform(policyRow && policyRow.status === 'enabled' && Boolean(policyRow.can_create), 'permission/denied');
        requirePlatform(this.personalCount(accountId) < policyRow.bot_limit, 'bot/personal-limit');
        requirePlatform(this.personalNodeAvailable(policyRow.node_id, now)
          && this.personalNodeHasCapacity(policyRow.node_id), 'bot/personal-unavailable');
        const botId = platformId('personal_');
        requirePlatform(!this.get('SELECT 1 FROM platform_bot_registrations WHERE node_id=? AND bot_id=?',
          policyRow.node_id, botId), 'operation/conflict');
        const row: PersonalBotRow = {
          node_id: policyRow.node_id, bot_id: botId, owner_account_id: accountId,
          display_name: input.displayName, avatar: input.avatar, current_operation_id: input.operationId,
          state: 'preparing', revision: 1, policy_revision: null, created_at: now,
        };
        this.run(`INSERT INTO platform_bot_personal_items VALUES (?,?,?,?,?,?,'preparing',1,NULL,?,?)`,
          row.node_id, row.bot_id, accountId, row.display_name, row.avatar, input.operationId, now, now);
        this.recordPersonalOperation(row, accountId, 'create', 'queued', hash, now);
        return this.personalItem(row);
      }

      const row = this.personalBot(input.nodeId, input.botId);
      requirePlatform(row?.owner_account_id === accountId, 'resource/not-found');
      requirePlatform(row.revision === input.expectedRevision, 'revision/conflict');
      const next = { ...row, current_operation_id: input.operationId, revision: increment(row.revision) };
      if (input.type === 'update') {
        const policyRow = this.accountPolicyRow(accountId);
        requirePlatform(policyRow && policyRow.status === 'enabled', 'permission/denied');
        requirePlatform(row.state === 'ready', 'revision/conflict');
        requirePlatform(this.personalNodeAvailable(row.node_id, now), 'bot/personal-unavailable');
        next.state = 'preparing';
        next.policy_revision = null;
        next.display_name = input.displayName;
        next.avatar = input.avatar;
      } else {
        requirePlatform(row.state === 'ready' || row.state === 'disabled' || row.state === 'failed', 'revision/conflict');
        next.state = 'deleting';
        next.policy_revision = this.stopPersonalAccess(next, now);
      }
      this.updatePersonalItem(next, now);
      this.recordPersonalOperation(next, accountId, input.type, 'queued', hash, now);
      return this.personalItem(next);
    });
  }

  private updatePersonalItem(row: PersonalBotRow, now: number): void {
    this.run(`UPDATE platform_bot_personal_items SET display_name=?,avatar=?,current_operation_id=?,state=?,revision=?,policy_revision=?,updated_at=?
      WHERE node_id=? AND bot_id=?`, row.display_name, row.avatar, row.current_operation_id, row.state,
    row.revision, row.policy_revision, now, row.node_id, row.bot_id);
  }

  disablePersonalBot(actorId: string, ownerId: string, nodeId: string, botId: string, expectedRevision: number, operationId: string): void {
    this.store.transaction(now => {
      this.admin(actorId);
      requirePlatform(prefixedId(operationId, 'op_'));
      const row = this.personalBot(nodeId, botId);
      requirePlatform(row?.owner_account_id === ownerId, 'resource/not-found');
      const hash = sha256(botCanonicalJson({ type: 'disable', ownerId, nodeId, botId, expectedRevision }));
      const replay = this.get<PersonalBotOperationRow>('SELECT * FROM platform_bot_personal_operations WHERE operation_id=?', operationId);
      if (replay) {
        requirePlatform(replay.actor_id === actorId && replay.payload_hash === hash, 'operation/conflict');
        return;
      }
      requirePlatform(row.revision === expectedRevision && (row.state === 'ready' || row.state === 'preparing'), 'revision/conflict');
      const next: PersonalBotRow = { ...row, current_operation_id: operationId, revision: increment(row.revision), state: 'disabled' };
      next.policy_revision = this.stopPersonalAccess(next, now);
      this.run(`UPDATE platform_bot_personal_operations SET status='failed' WHERE operation_id=? AND status IN ('queued','awaiting_policy')`,
        row.current_operation_id);
      this.updatePersonalItem(next, now);
      this.recordPersonalOperation(next, actorId, 'disable', next.policy_revision === null ? 'applied' : 'awaiting_policy', hash, now);
    });
  }

  enablePersonalBot(actorId: string, ownerId: string, nodeId: string, botId: string, expectedRevision: number, operationId: string): void {
    this.store.transaction(now => {
      this.admin(actorId);
      requirePlatform(prefixedId(operationId, 'op_'));
      const row = this.personalBot(nodeId, botId);
      requirePlatform(row?.owner_account_id === ownerId, 'resource/not-found');
      const hash = sha256(botCanonicalJson({ type: 'enable', ownerId, nodeId, botId, expectedRevision }));
      const replay = this.get<PersonalBotOperationRow>('SELECT * FROM platform_bot_personal_operations WHERE operation_id=?', operationId);
      if (replay) {
        requirePlatform(replay.actor_id === actorId && replay.payload_hash === hash, 'operation/conflict');
        return;
      }
      requirePlatform(row.revision === expectedRevision && row.state === 'disabled', 'revision/conflict');
      const owner = this.account(ownerId);
      const node = this.requireNode(nodeId);
      const policyRow = this.accountPolicyRow(ownerId);
      requirePlatform(
        owner?.status === 'active' &&
        node.approval === 'approved' &&
        node.status === 'enabled' &&
        policyRow?.status === 'enabled' &&
        policyRow.node_id === nodeId,
        'permission/denied',
      );
      const reg = this.get<BotRegistrationRow>('SELECT * FROM platform_bot_registrations WHERE node_id=? AND bot_id=?', nodeId, botId);
      requirePlatform(reg, 'resource/not-found');

      const parsedPolicy = this.parseAccountPolicyRow(policyRow);
      const catalog = this.nodeCatalog(nodeId);
      const packs = this.deriveCapabilityPacks(parsedPolicy.permissions, catalog?.capabilities ?? null);
      this.run(
        `UPDATE platform_bot_registrations SET status='enabled', allowed_models_json=?, capabilities_json=? WHERE node_id=? AND bot_id=?`,
        botCanonicalJson(parsedPolicy.allowedModels), botCanonicalJson(packs), nodeId, botId,
      );
      const grant = this.get<BotGrantRow>('SELECT * FROM platform_bot_grants WHERE node_id=? AND bot_id=? AND account_id=?', nodeId, botId, ownerId);
      if (grant) {
        this.run(
          `UPDATE platform_bot_grants SET status='enabled', grant_epoch=?, revision=?, actor_id=?, updated_at=?
           WHERE node_id=? AND bot_id=? AND account_id=?`,
          increment(grant.grant_epoch), increment(grant.revision), actorId, now, nodeId, botId, ownerId,
        );
      } else {
        this.run(
          `INSERT INTO platform_bot_grants(node_id,bot_id,account_id,role,status,grant_epoch,revision,actor_id,updated_at)
           VALUES(?,?,?,'user','enabled',1,1,?,?)`,
          nodeId, botId, ownerId, actorId, now,
        );
      }
      const next: PersonalBotRow = { ...row, current_operation_id: operationId, revision: increment(row.revision), state: 'preparing' };
      next.policy_revision = this.enqueuePolicy(now, nodeId, 'operation', platformId('op_'), false, operationId);
      queueMicrotask(() => this.notifyNode(nodeId));
      this.updatePersonalItem(next, now);
      this.recordPersonalOperation(next, actorId, 'enable', 'awaiting_policy', hash, now);
    });
  }

  syncPersonalBots(nodeId: string, input: BotPersonalNodeSyncRequest, now: number): BotPersonalNodeSyncResponse {
    return this.store.transaction(() => {
      const node = this.requireNode(nodeId);
      requirePlatform(node.approval === 'approved' && node.status === 'enabled', 'permission/denied');
      requirePlatform(this.signing, 'authority/unavailable');
      this.run('UPDATE platform_bot_nodes SET last_contact_at=? WHERE node_id=?', now, nodeId);
      for (const ack of input.acknowledgements) this.ackPersonalBot(nodeId, ack, now);
      const pending = this.all<PersonalBotRow & { operation_type: 'create' | 'update' | 'delete' }>(`SELECT p.*,o.type AS operation_type
        FROM platform_bot_personal_operations o JOIN platform_bot_personal_items p ON p.current_operation_id=o.operation_id
        WHERE o.node_id=? AND o.status='queued' AND (o.type<>'delete' OR p.policy_revision IS NULL OR p.policy_revision<=?)
        ORDER BY o.created_at,o.operation_id LIMIT ?`, nodeId, node.applied_revision, BOT_PERSONAL_SYNC_BATCH);
      const commands = pending.map(row => this.signing!.signBotPersonalCommand({
        schemaVersion: 1, nodeId, operationId: row.current_operation_id, botId: row.bot_id,
        ownerAccountId: row.owner_account_id, revision: row.revision,
        change: row.operation_type === 'delete' ? { type: 'delete' }
          : { type: 'upsert', displayName: row.display_name, avatar: row.avatar },
      }, now));
      return { schemaVersion: 1, commands };
    });
  }

  private ackPersonalBot(nodeId: string, ack: BotPersonalNodeAck, now: number): void {
    const operation = this.get<PersonalBotOperationRow>('SELECT * FROM platform_bot_personal_operations WHERE operation_id=?', ack.operationId);
    requirePlatform(operation?.node_id === nodeId && operation.bot_id === ack.botId && operation.revision === ack.revision
      && operation.type !== 'disable' && operation.type !== 'enable', 'operation/conflict');
    const hash = sha256(botCanonicalJson(ack));
    if (operation.ack_hash !== null) {
      requirePlatform(operation.ack_hash === hash, 'operation/conflict');
      return;
    }
    const row = this.personalBot(nodeId, ack.botId);
    requirePlatform(row, 'resource/not-found');
    if (row.current_operation_id !== ack.operationId) return; // Superseded by a restrictive action.
    requirePlatform(operation.status === 'queued', 'operation/conflict');
    let status: PersonalBotOperationRow['status'] = 'applied';
    if (ack.status === 'failed') {
      status = 'failed';
      row.state = 'failed';
      if (operation.type !== 'create') {
        row.state = 'disabled';
        if (operation.type === 'update') {
          const previous = this.get<BotRegistrationRow>('SELECT * FROM platform_bot_registrations WHERE node_id=? AND bot_id=?', nodeId, ack.botId);
          if (previous?.status === 'enabled' && previous.avatar !== null && isBotPersonalAvatar(previous.avatar)) {
            row.display_name = previous.display_name;
            row.avatar = previous.avatar;
            row.state = 'ready';
          }
        }
      }
    } else if (operation.type === 'delete') {
      requirePlatform(ack.descriptor === null, 'operation/conflict');
      this.run('DELETE FROM platform_bot_push_preferences WHERE node_id=? AND bot_id=?', nodeId, ack.botId);
      this.run('DELETE FROM platform_bot_grants WHERE node_id=? AND bot_id=?', nodeId, ack.botId);
      this.run('DELETE FROM platform_bot_registrations WHERE node_id=? AND bot_id=?', nodeId, ack.botId);
      row.state = 'deleted';
      row.display_name = '已删除的 Bot';
      row.avatar = BOT_PERSONAL_DEFAULT_AVATAR;
      row.policy_revision = null;
      this.enqueuePolicy(now, nodeId, 'policy', platformId('op_'), true, ack.operationId);
      queueMicrotask(() => this.notifyNode(nodeId));
    } else {
      status = this.publishPersonalBot(row, operation.type, ack.descriptor, now);
    }
    this.updatePersonalItem(row, now);
    this.run(`UPDATE platform_bot_personal_operations SET status=?,ack_hash=? WHERE operation_id=?`, status, hash, ack.operationId);
    this.store.audit(now, 'bot.personal.ack', nodeId, ack.botId, `${ack.operationId}:${ack.error ?? status}`);
  }

  private publishPersonalBot(row: PersonalBotRow, action: 'create' | 'update', descriptor: BotDescriptor | null,
    now: number): PersonalBotOperationRow['status'] {
    requirePlatform(descriptor && descriptor.botId === row.bot_id && descriptor.definitionRevision === row.revision
      && descriptor.displayName === row.display_name && descriptor.avatar === row.avatar && descriptor.description === ''
      && descriptor.status === 'enabled', 'operation/conflict');
    const policyRow = this.accountPolicyRow(row.owner_account_id);
    const parsedPolicy = policyRow ? this.parseAccountPolicyRow(policyRow) : null;
    const catalog = this.nodeCatalog(row.node_id);
    const allowedModels = parsedPolicy ? parsedPolicy.allowedModels : [];
    const capabilityPacks = parsedPolicy
      ? this.deriveCapabilityPacks(parsedPolicy.permissions, catalog?.capabilities ?? null)
      : (['core'] as BotCapabilityPack[]);
    const active = this.account(row.owner_account_id)?.status === 'active' && parsedPolicy?.status === 'enabled';
    this.run(`INSERT INTO platform_bot_registrations (node_id,bot_id,display_name,description,avatar,capabilities_json,allowed_models_json,
      status,definition_revision,report_revision,reported_at) VALUES (?,?,?,'',?,?,?,?,?,1,?)
      ON CONFLICT(node_id,bot_id) DO UPDATE SET display_name=excluded.display_name, avatar=excluded.avatar,
        capabilities_json=excluded.capabilities_json, allowed_models_json=excluded.allowed_models_json, status=excluded.status,
        definition_revision=excluded.definition_revision, reported_at=excluded.reported_at`,
    row.node_id, row.bot_id, row.display_name, row.avatar, botCanonicalJson(capabilityPacks),
    botCanonicalJson(allowedModels), active ? 'enabled' : 'disabled', row.revision, now);
    if (action === 'create' && active) {
      this.run(`INSERT INTO platform_bot_grants (node_id,bot_id,account_id,role,status,grant_epoch,revision,actor_id,updated_at)
        VALUES (?,?,?,'user','enabled',1,1,?,?)`, row.node_id, row.bot_id, row.owner_account_id, row.owner_account_id, now);
    }
    row.state = active ? 'preparing' : 'disabled';
    row.policy_revision = this.enqueuePolicy(now, row.node_id, 'operation', platformId('op_'), !active, row.current_operation_id);
    queueMicrotask(() => this.notifyNode(row.node_id));
    return 'awaiting_policy';
  }

  private reconcilePersonalPolicy(snapshot: BotNodePolicySnapshot, now: number): void {
    const rows = this.all<PersonalBotRow & { operation_type: PersonalBotOperationRow['type'] }>(`SELECT p.*,o.type AS operation_type
      FROM platform_bot_personal_items p JOIN platform_bot_personal_operations o ON p.current_operation_id=o.operation_id
      WHERE p.node_id=? AND p.policy_revision<=? AND o.status='awaiting_policy'`, snapshot.nodeId, snapshot.policyRevision);
    for (const row of rows) {
      const definition = snapshot.bots.find(bot => bot.botId === row.bot_id);
      const grant = snapshot.grants.find(item => item.botId === row.bot_id && item.accountId === row.owner_account_id);
      if (row.state === 'preparing') {
        const expectedDefRev = row.operation_type === 'enable' ? definition?.definitionRevision : row.revision;
        if (!definition || definition.definitionRevision !== expectedDefRev || definition.status !== 'enabled' || grant?.status !== 'enabled') continue;
        row.state = 'ready';
      } else if (definition?.status === 'enabled' && grant?.status === 'enabled') continue;
      this.updatePersonalItem(row, now);
      this.run(`UPDATE platform_bot_personal_operations SET status='applied' WHERE operation_id=?`, row.current_operation_id);
    }
  }

  appBots(accountId: string, now: number): AppBotsResponse {
    this.activeAccount(accountId);
    const policyRow = this.accountPolicyRow(accountId);
    if (!policyRow || policyRow.status !== 'enabled') {
      return { schemaVersion: 1, bots: [] };
    }
    type Row = {
      node_id: string;
      node_display_name: string;
      node_alias: string | null;
      bot_id: string;
      display_name: string;
      description: string;
      avatar: string | null;
      capabilities_json: string;
      allowed_models_json: string;
      bot_status: BotDefinitionStatus;
      definition_revision: number;
      role: BotGrantRole;
      grant_epoch: number;
    };
    const rows = this.all<Row>(
      `SELECT n.node_id, n.display_name AS node_display_name, n.display_alias AS node_alias,
              r.bot_id, r.display_name, r.description, r.avatar, r.capabilities_json, r.allowed_models_json,
              r.status AS bot_status, r.definition_revision, g.role, g.grant_epoch
       FROM platform_bot_grants g
       JOIN platform_bot_registrations r ON r.node_id=g.node_id AND r.bot_id=g.bot_id
       JOIN platform_bot_nodes n ON n.node_id=g.node_id
       JOIN platform_bot_personal_items p ON p.node_id=g.node_id AND p.bot_id=g.bot_id
       WHERE g.account_id=? AND g.status='enabled' AND r.status='enabled'
         AND n.approval='approved' AND n.status='enabled'
         AND p.owner_account_id=g.account_id AND (p.state='ready' OR (p.state='preparing' AND p.revision>1))
       ORDER BY n.node_id, r.bot_id`,
      accountId,
    );
    const bots: AppBotDirectoryItem[] = rows.map(row => {
      const pres = this.nodePresence(row.node_id, now);
      const descriptor: BotDescriptor = {
        botId: row.bot_id,
        displayName: row.display_name,
        description: row.description,
        avatar: row.avatar,
        status: row.bot_status,
        definitionRevision: row.definition_revision,
        allowedModels: (JSON.parse(row.allowed_models_json) as string[]).filter(isBotChatModelId),
        capabilityPacks: JSON.parse(row.capabilities_json) as BotCapabilityPack[],
      };
      return {
        nodeId: row.node_id,
        nodeDisplayName: row.node_alias ?? row.node_display_name,
        bot: descriptor,
        role: row.role,
        grantEpoch: row.grant_epoch,
        presence: pres.state,
        presenceValidForMs: pres.validForMs,
      };
    });
    return { schemaVersion: 1, bots };
  }

  private evaluateConnectionIdentity(input: BotConnectionIdentity, now: number, requireAccessToken: boolean) {
    const account = this.activeAccount(input.accountId);
    const login = this.login(input.loginSessionId);
    requirePlatform(
      login?.account_id === input.accountId &&
      login.client_type === 'app' &&
      login.revoked_at === null &&
      login.device_key_fingerprint === input.deviceKeyFingerprint,
      'auth/invalid',
    );
    requirePlatform(login.absolute_expires_at > now && (!requireAccessToken || login.access_expires_at > now), 'auth/expired');

    const phone = this.control.overlayPhone(input.accountId, input.registrationId);
    requirePlatform(phone && phone.accountId === input.accountId && phone.deviceId === input.deviceId
      && phone.deviceKeyFingerprint === input.deviceKeyFingerprint, 'permission/denied');
    requirePlatform(phone.approval === 'approved' && phone.status === 'enabled', 'device/not-approved');
    return { account, login, phone };
  }

  private evaluateBotAccess(
    input: BotConnectInput,
    now: number,
    requireAccessToken: boolean,
  ): {
    node: BotNodeRow;
    bot: BotRegistrationRow;
    grant: BotGrantRow;
    snapshot: BotNodePolicySnapshot;
    accountPolicy: BotAccountPolicyEntry;
    eligibility: BotPushSubjectEligibility;
  } {
    const { account, login, phone } = this.evaluateConnectionIdentity(input, now, requireAccessToken);
    const node = this.nodeRow(input.nodeId);
    requirePlatform(node && node.approval === 'approved' && node.status === 'enabled', 'permission/denied');
    const policyRow = this.accountPolicyRow(input.accountId);
    requirePlatform(policyRow && policyRow.status === 'enabled' && policyRow.node_id === input.nodeId, 'permission/denied');

    const personal = this.personalBot(input.nodeId, input.botId);
    requirePlatform(personal && personal.owner_account_id === input.accountId &&
      (personal.state === 'ready' || (personal.state === 'preparing' && personal.revision > 1)), 'permission/denied');
    const bot = this.get<BotRegistrationRow>(
      'SELECT * FROM platform_bot_registrations WHERE node_id=? AND bot_id=?',
      input.nodeId, input.botId,
    );
    requirePlatform(bot && bot.status === 'enabled', 'permission/denied');

    const grant = this.get<BotGrantRow>(
      'SELECT * FROM platform_bot_grants WHERE node_id=? AND bot_id=? AND account_id=?',
      input.nodeId, input.botId, input.accountId,
    );
    requirePlatform(grant && grant.status === 'enabled', 'permission/denied');

    const snapshot = this.appliedSnapshot(input.nodeId);
    requirePlatform(snapshot && snapshot.policyRevision === node.applied_revision && snapshot.expiresAt > now, 'auth/expired');

    const authEpoch: BotAuthEpoch = {
      account: account.account_epoch,
      node: node.node_epoch,
      registration: phone.registrationEpoch,
      botGrant: grant.grant_epoch,
    };
    const appliedAccountPolicy = snapshot.accountPolicies.find(a => a.accountId === input.accountId);
    const appliedBot = snapshot.bots.find(b => b.botId === input.botId);
    const appliedGrant = snapshot.grants.find(g => g.botId === input.botId && g.accountId === input.accountId);
    const appliedEpoch = snapshot.subjectEpochs.find(
      s => s.nodeId === input.nodeId && s.botId === input.botId && s.accountId === input.accountId
        && s.registrationId === input.registrationId && s.deviceId === input.deviceId,
    );
    requirePlatform(
      snapshot.nodeStatus === 'enabled' &&
      snapshot.nodeApproval === 'approved' &&
      snapshot.nodeEpoch === node.node_epoch &&
      appliedAccountPolicy?.status === 'enabled' &&
      appliedBot?.status === 'enabled' &&
      appliedGrant?.status === 'enabled' &&
      appliedGrant.grantEpoch === authEpoch.botGrant &&
      appliedEpoch?.accountStatus === 'active' &&
      appliedEpoch.registrationStatus === 'enabled' &&
      appliedEpoch.registrationApproval === 'approved' &&
      appliedEpoch.deviceKeyFingerprint === input.deviceKeyFingerprint &&
      botAuthEpochsEqual(appliedEpoch.authEpoch, authEpoch) &&
      !snapshot.revokedLoginSessions.some(r => r.loginSessionId === input.loginSessionId),
      'permission/denied',
    );

    return {
      node,
      bot,
      grant,
      snapshot,
      accountPolicy: appliedAccountPolicy,
      eligibility: {
        nodeId: input.nodeId,
        botId: input.botId,
        accountId: input.accountId,
        registrationId: input.registrationId,
        deviceId: input.deviceId,
        deviceKeyFingerprint: input.deviceKeyFingerprint,
        loginSessionId: input.loginSessionId,
        loginAbsoluteExpiresAt: login.absolute_expires_at,
        policyRevision: snapshot.policyRevision,
        policyExpiresAt: snapshot.expiresAt,
        authEpoch,
      },
    };
  }

  botConnect(input: BotConnectInput, now: number): BotConnectResponse {
    const { node, bot, snapshot, eligibility } = this.evaluateBotAccess(input, now, true);
    return this.issueBotConnection(input, node, snapshot, eligibility.authEpoch, eligibility.loginAbsoluteExpiresAt, bot.definition_revision, now);
  }

  groupConnect(input: BotConnectionIdentity & { groupId: string }, now: number): BotConnectResponse {
    const { account, login, phone } = this.evaluateConnectionIdentity(input, now, true);
    const { nodeId, groupScope } = this.groups.scope(input.accountId, input.groupId);
    const node = this.requireNode(nodeId);
    const snapshot = this.appliedSnapshot(nodeId);
    requirePlatform(snapshot && snapshot.expiresAt > now && (snapshot.sharedGroupsExpiresAt ?? 0) > now, 'auth/expired');
    requirePlatform(this.pendingRestriction(nodeId, node.applied_revision) === null, 'permission/denied');
    const group = snapshot.sharedGroups?.find(group => group.groupId === groupScope.groupId && group.groupEpoch === groupScope.groupEpoch);
    const member = group?.members.find(member => member.accountId === input.accountId);
    const policy = snapshot.accountPolicies.find(policy => policy.accountId === input.accountId);
    const authEpoch = { account: account.account_epoch, node: node.node_epoch, registration: phone.registrationEpoch, botGrant: 1 };
    const subject = snapshot.subjectEpochs.find(subject => subject.botId === BOT_SHARED_GROUP_ANCHOR
      && subject.accountId === input.accountId && subject.registrationId === input.registrationId && subject.deviceId === input.deviceId);
    requirePlatform(snapshot.nodeStatus === 'enabled' && snapshot.nodeApproval === 'approved' && snapshot.nodeEpoch === node.node_epoch
      && member?.memberEpoch === groupScope.memberEpoch && member.accountEpoch === account.account_epoch
      && policy?.status === 'enabled' && policy.permissions.multiUserGroups === true
      && subject?.accountStatus === 'active' && subject.registrationStatus === 'enabled' && subject.registrationApproval === 'approved'
      && subject.devicePublicKey === phone.publicKey && subject.deviceKeyFingerprint === input.deviceKeyFingerprint
      && botAuthEpochsEqual(subject.authEpoch, authEpoch)
      && !snapshot.revokedLoginSessions.some(revocation => revocation.loginSessionId === input.loginSessionId), 'permission/denied');
    return this.issueBotConnection({ ...input, nodeId, botId: BOT_SHARED_GROUP_ANCHOR }, node, snapshot, authEpoch,
      login.absolute_expires_at, groupScope.groupEpoch, now, groupScope);
  }

  private issueBotConnection(input: BotConnectInput, node: BotNodeRow, snapshot: BotNodePolicySnapshot, authEpoch: BotAuthEpoch,
    loginAbsoluteExpiresAt: number, definitionRevision: number, now: number, groupScope?: BotSharedGroupScope): BotConnectResponse {
    requirePlatform(this.signing, 'authority/unavailable');
    const leaseId = platformId('lease_');
    const leaseExpiresAt = Math.min(platformLeaseExpiresAt(now, loginAbsoluteExpiresAt), snapshot.expiresAt);
    const lease = parseBotLease({
      schemaVersion: 1,
      nodeId: input.nodeId,
      botId: input.botId,
      accountId: input.accountId,
      registrationId: input.registrationId,
      deviceId: input.deviceId,
      leaseId,
      loginSessionId: input.loginSessionId,
      deviceKeyFingerprint: input.deviceKeyFingerprint,
      authEpoch,
      policyRevision: snapshot.policyRevision,
      issuedAt: now,
      expiresAt: leaseExpiresAt,
      loginAbsoluteExpiresAt,
      ...(groupScope ? { groupScope } : {}),
    });
    requirePlatform(lease, 'authority/unavailable');

    const signedLease = this.signing.signBotLease(lease);
    const bindingSubject = {
      platformId: this.store.issuer,
      platformOrigin: this.store.origin,
      nodeId: input.nodeId,
      botId: input.botId,
      accountId: input.accountId,
      registrationId: input.registrationId,
      deviceId: input.deviceId,
      deviceKeyFingerprint: input.deviceKeyFingerprint,
      ...(groupScope ? { groupScope } : {}),
    };
    const binding = parseBotBinding({
      schemaVersion: 1,
      ...bindingSubject,
      bindingId: computeBotBindingId(bindingSubject, data => sha256(data)),
      transport: node.transport,
      socketUrl: node.endpoint,
      tlsSpkiSha256B64: node.tls_spki_sha256_b64,
      nodePublicKey: node.public_key,
      nodeKeyFingerprint: node.key_fingerprint,
      definitionRevision,
      grantEpoch: authEpoch.botGrant,
      leaseId,
      expiresAt: leaseExpiresAt,
    });
    requirePlatform(binding, 'authority/unavailable');

    this.run(
      `INSERT INTO platform_bot_lease_max(node_id,login_session_id,account_id,expires_at) VALUES(?,?,?,?)
       ON CONFLICT(node_id,login_session_id) DO UPDATE SET expires_at=max(expires_at, excluded.expires_at)`,
      input.nodeId, input.loginSessionId, input.accountId, lease.expiresAt,
    );
    this.store.audit(now, groupScope ? 'bot.group.connect' : 'bot.connect', input.accountId,
      groupScope?.groupId ?? `${input.nodeId}:${input.botId}`, leaseId);

    return {
      schemaVersion: 1,
      binding,
      lease: signedLease,
      presence: this.nodePresence(input.nodeId, now),
    };
  }

  botPushPolicy(nodeId: string, now: number): BotNodePolicySnapshot {
    const node = this.nodeRow(nodeId);
    requirePlatform(node && node.approval === 'approved' && node.status === 'enabled', 'permission/denied');
    const snapshot = this.appliedSnapshot(nodeId);
    requirePlatform(snapshot && snapshot.policyRevision === node.applied_revision && snapshot.expiresAt > now, 'auth/expired');
    return snapshot;
  }

  botPushSubjectEligibility(input: BotConnectInput, now: number): BotPushSubjectEligibility {
    return this.evaluateBotAccess(input, now, false).eligibility;
  }

  botWebhookAccountEligibility(nodeId: string, botId: string, accountId: string, now: number): BotWebhookAccountEligibility | null {
    const account = this.account(accountId);
    if (account?.status !== 'active') return null;
    const node = this.nodeRow(nodeId);
    if (!node || node.approval !== 'approved' || node.status !== 'enabled') return null;
    const policyRow = this.accountPolicyRow(accountId);
    if (!policyRow || policyRow.status !== 'enabled' || policyRow.node_id !== nodeId) return null;
    const bot = this.get<BotRegistrationRow>(
      'SELECT * FROM platform_bot_registrations WHERE node_id=? AND bot_id=?',
      nodeId, botId,
    );
    if (!bot || bot.status !== 'enabled') return null;
    const grant = this.get<BotGrantRow>(
      'SELECT * FROM platform_bot_grants WHERE node_id=? AND bot_id=? AND account_id=?',
      nodeId, botId, accountId,
    );
    if (!grant || grant.status !== 'enabled') return null;
    const snapshot = this.appliedSnapshot(nodeId);
    if (!snapshot || snapshot.policyRevision !== node.applied_revision || snapshot.expiresAt <= now) return null;
    if (snapshot.nodeStatus !== 'enabled' || snapshot.nodeApproval !== 'approved' || snapshot.nodeEpoch !== node.node_epoch) return null;
    const appliedAccount = snapshot.accountPolicies.find(a => a.accountId === accountId);
    const appliedBot = snapshot.bots.find(b => b.botId === botId);
    const appliedGrant = snapshot.grants.find(g => g.botId === botId && g.accountId === accountId);
    if (appliedAccount?.status !== 'enabled' || appliedBot?.status !== 'enabled' || appliedGrant?.status !== 'enabled' || appliedGrant.grantEpoch !== grant.grant_epoch) return null;
    return {
      accountEpoch: account.account_epoch,
      nodeEpoch: node.node_epoch,
      grantEpoch: grant.grant_epoch,
      policyRevision: snapshot.policyRevision,
      policyExpiresAt: snapshot.expiresAt,
    };
  }

  botDisplayName(nodeId: string, botId: string): string {
    const row = this.get<{ display_name: string }>(
      'SELECT display_name FROM platform_bot_registrations WHERE node_id=? AND bot_id=?',
      nodeId, botId,
    );
    return row?.display_name || botId;
  }

  // ---------------------------------------------------------------------------
  // Console / Admin views
  // ---------------------------------------------------------------------------

  consoleBotNodes(actorId: string, now: number): ConsoleBotNodeView[] {
    this.admin(actorId);
    const nodes = this.all<BotNodeRow & { groupCount: number; dispatchGrantCount: number; reviewRevision: number | null; reviewEnabled: number | null }>(`SELECT n.*,
        r.revision AS reviewRevision, r.enabled AS reviewEnabled,
        (SELECT count(*) FROM platform_bot_groups g WHERE g.node_id=n.node_id AND g.status='active') AS groupCount,
        (SELECT count(*) FROM platform_bot_host_grants h WHERE h.node_id=n.node_id AND h.status='enabled') AS dispatchGrantCount
      FROM platform_bot_nodes n LEFT JOIN platform_bot_review_settings r ON r.node_id=n.node_id ORDER BY n.node_id`);
    return nodes.map(node => {
      const pres = this.nodePresence(node.node_id, now);
      const policy: ConsoleBotNodeView['policy'] =
        node.policy_expires_at === null ? 'unconfirmed' : now < node.policy_expires_at ? 'current' : 'expired';
      const catalog = this.nodeCatalog(node.node_id);
      const personalBotCount = Number(this.get<{ total: number }>(`SELECT count(*) AS total FROM platform_bot_personal_items
        WHERE node_id=? AND state NOT IN ('deleted','failed')`, node.node_id)?.total ?? 0);
      const assignedAccountCount = Number(this.get<{ total: number }>(`SELECT count(*) AS total FROM platform_bot_account_policies
        WHERE node_id=? AND status='enabled'`, node.node_id)?.total ?? 0);
      const applied = node.reviewRevision === null ? null : this.appliedSnapshot(node.node_id);
      return {
        nodeId: node.node_id,
        displayName: node.display_alias ?? node.display_name,
        reportedName: node.display_name,
        alias: node.display_alias,
        keyFingerprint: node.key_fingerprint,
        transport: node.transport,
        endpoint: node.endpoint,
        approval: node.approval,
        status: node.status,
        nodeEpoch: node.node_epoch,
        desiredRevision: node.desired_revision,
        appliedRevision: node.applied_revision,
        policy,
        policyExpiresAt: node.policy_expires_at,
        contact: pres.state,
        lastContactAt: node.last_contact_at,
        runtimeVersion: node.runtime_version,
        capabilities: catalog?.capabilities ?? null,
        models: catalog?.models ?? [],
        reportRevision: catalog?.reportRevision ?? 0,
        reportedAt: catalog?.reportedAt ?? null,
        personalBotCount,
        assignedAccountCount,
        groupCount: node.groupCount,
        dispatchGrantCount: node.dispatchGrantCount,
        reviewStatus: node.reviewRevision === null ? null : {
          enabled: Boolean(node.reviewEnabled), revision: node.reviewRevision,
          appliedRevision: applied?.nodeEpoch === node.node_epoch ? applied.localReview?.revision ?? null : null,
        },
      };
    });
  }
}

export { DEFAULT_BOT_ACCOUNT_PERMISSIONS, DEFAULT_BOT_ACCOUNT_QUOTAS };
