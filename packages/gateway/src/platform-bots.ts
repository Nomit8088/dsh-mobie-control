import { randomBytes } from 'node:crypto';
import type { SQLInputValue } from 'node:sqlite';
import {
  BOT_MAX_BOTS_PER_NODE,
  BOT_NODE_PRESENCE_MS,
  BOT_PERSONAL_DEFAULT_AVATAR,
  BOT_PERSONAL_MAX_PER_ACCOUNT,
  BOT_PERSONAL_SYNC_BATCH,
  PLATFORM_CHALLENGE_LIFETIME_MS,
  PLATFORM_MAX_LIFETIME_MS,
  PLATFORM_MAX_SIGNED_BYTES,
  PLATFORM_REPLAY_RETENTION_MS,
  botAuthEpochsEqual,
  botCanonicalJson,
  botNodeControlAckDigestBytes,
  computeBotBindingId,
  isBotId,
  isBotNodeId,
  isBotPersonalAvatar,
  isPlatformAccountId,
  isPlatformBase64url,
  parseBotBinding,
  parseBotLease,
  parseBotLoginRevocation,
  parseBotNodeControlAckRequest,
  parseBotNodeHttpChallenge,
  parseBotNodePolicySnapshot,
  parseBotNodeRegisterRequest,
  parseBotNodeReportRequest,
  parsePhoneRegistration,
  platformInteger,
  platformLeaseExpiresAt,
  platformRevocationRetainUntil,
  verifyBotNodeHttpProof,
  type AppBotDirectoryItem,
  type AppBotsResponse,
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
  type BotLoginRevocation,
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
  type BotPersonalAppDirectory,
  type BotPersonalAvatar,
  type BotPersonalItem,
  type BotPersonalMutation,
  type BotPersonalNodeAck,
  type BotPersonalNodeSyncRequest,
  type BotPersonalNodeSyncResponse,
  type BotPersonalState,
  type BotSigned,
  type BotSubjectEpochEntry,
  type BotTransportKind,
  type PhoneRegistration,
} from '@dsh-mobile/protocol';
import { PlatformHttpError, platformId, requirePlatform, sha256 } from './platform-common.ts';
import { increment, normalizeDisplayAlias, prefixedId, type AccountRow, type LoginRow } from './platform-control-helpers.ts';
import type { PlatformControl } from './platform-control.ts';
import { ed25519Fingerprint, verifyEd25519, type PlatformSigning } from './platform-signing.ts';
import type { PlatformStore } from './platform-store.ts';

export const BOT_NODE_ALIAS_MAX_LENGTH = 128;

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

type PersonalBotAccountRow = {
  node_id: string;
  template_id: string;
  bot_limit: number;
  enabled: number;
  revision: number;
};

type PersonalBotRow = {
  node_id: string;
  bot_id: string;
  owner_account_id: string;
  template_id: string;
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
  type: BotPersonalMutation['type'] | 'disable';
  status: 'queued' | 'awaiting_policy' | 'applied' | 'failed';
  payload_hash: string;
  ack_hash: string | null;
};

export type PersonalBotAccountSettings = {
  nodeId: string;
  templateId: string;
  limit: number;
  enabled: boolean;
  revision: number;
};

export type PersonalBotAccountView = {
  settings: PersonalBotAccountSettings | null;
  used: number;
  nodes: readonly { nodeId: string; nodeName: string; templateId: string }[];
  bots: readonly { nodeId: string; botId: string; templateId: string; state: BotPersonalState; createdAt: number; revision: number; operationId: string; applied: boolean }[];
};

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
  readonly type: 'bot.node.approval.set' | 'bot.node.status.set' | 'bot.node.key.rotate' | 'bot.grant.set';
  readonly actorId: string;
  readonly payload: Record<string, unknown>;
  readonly status: 'pending_sync' | 'applied' | 'failed' | 'unknown';
  readonly desiredRevision: number;
  readonly requestedAt: number;
  readonly updatedAt: number;
}

export interface ConsoleBotView {
  readonly nodeId: string;
  readonly botId: string;
  readonly displayName: string;
  readonly description: string;
  readonly avatar: string | null;
  readonly status: BotDefinitionStatus;
  readonly definitionRevision: number;
  readonly capabilityPacks: readonly BotCapabilityPack[];
  readonly allowedModels: readonly string[];
  readonly reportedAt: number;
  readonly grants: readonly {
    readonly accountId: string;
    readonly role: BotGrantRole;
    readonly status: BotGrantStatus;
    readonly grantEpoch: number;
    readonly revision: number;
    readonly applied: boolean;
  }[];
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
  readonly contact: 'online' | 'offline' | 'unknown';
  readonly lastContactAt: number | null;
  readonly runtimeVersion: string;
  readonly personalBotCount: number;
  readonly bots: readonly ConsoleBotView[];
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
  private readonly store: PlatformStore;
  private readonly control: PlatformControl;
  private readonly signing?: PlatformSigning;
  private readonly nodeContacts = new Map<string, number>();
  private readonly waiters = new Map<string, Set<() => void>>();

  constructor(store: PlatformStore, control: PlatformControl, signing?: PlatformSigning) {
    this.store = store;
    this.control = control;
    this.signing = signing;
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

  private buildPolicySnapshot(node: BotNodeRow, revision: number, now: number): BotNodePolicySnapshot {
    const deadline = this.signing ? this.signing.botPolicySigningDeadline() : now + PLATFORM_MAX_LIFETIME_MS;
    const expiresAt = Math.min(now + PLATFORM_MAX_LIFETIME_MS, deadline);
    requirePlatform(expiresAt > now, 'authority/unavailable');

    const botRows = this.all<BotRegistrationRow>(
      'SELECT * FROM platform_bot_registrations WHERE node_id=? ORDER BY bot_id',
      node.node_id,
    );
    const bots: BotDefinitionPolicyEntry[] = botRows.map(row => ({
      botId: row.bot_id,
      status: row.status,
      definitionRevision: row.definition_revision,
      allowedModels: JSON.parse(row.allowed_models_json) as string[],
      capabilityPacks: JSON.parse(row.capabilities_json) as BotCapabilityPack[],
    }));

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

    for (const grant of grantRows) {
      let account = accountsById.get(grant.account_id);
      if (!account) {
        account = this.account(grant.account_id);
        requirePlatform(account, 'authority/unavailable');
        accountsById.set(grant.account_id, account);
      }
      let phones = phonesByAccount.get(grant.account_id);
      if (!phones) {
        const phoneRows = this.all<{ entity: string }>(
          'SELECT entity FROM platform_control_phones WHERE account_id=? ORDER BY registration_id',
          grant.account_id,
        );
        phones = phoneRows.map(r => {
          const parsed = parsePhoneRegistration(JSON.parse(r.entity));
          requirePlatform(parsed, 'authority/unavailable');
          return parsed;
        });
        phonesByAccount.set(grant.account_id, phones);
      }
      for (const phone of phones) {
        subjectEpochs.push({
          nodeId: node.node_id,
          botId: grant.bot_id,
          accountId: grant.account_id,
          registrationId: phone.registrationId,
          deviceId: phone.deviceId,
          devicePublicKey: phone.publicKey,
          deviceKeyFingerprint: phone.deviceKeyFingerprint,
          authEpoch: {
            account: account.account_epoch,
            node: node.node_epoch,
            registration: phone.registrationEpoch,
            botGrant: grant.grant_epoch,
          },
          accountStatus: account.status === 'active' ? 'active' : 'disabled',
          registrationStatus: phone.status,
          registrationApproval: phone.approval,
        });
      }
    }

    const revokedLoginSessions = this.all<{ body: string }>(
      'SELECT body FROM platform_bot_revocations WHERE node_id=? AND retain_until>? ORDER BY login_session_id',
      node.node_id,
      now,
    ).map(row => {
      const parsed = parseBotLoginRevocation(JSON.parse(row.body));
      requirePlatform(parsed, 'authority/unavailable');
      return parsed;
    });

    const snapshot = parseBotNodePolicySnapshot({
      schemaVersion: 1,
      nodeId: node.node_id,
      policyRevision: revision,
      nodeEpoch: node.node_epoch,
      nodeStatus: node.status,
      nodeApproval: node.approval,
      issuedAt: now,
      expiresAt,
      bots,
      grants,
      subjectEpochs,
      revokedLoginSessions,
    });
    requirePlatform(snapshot, 'authority/unavailable');
    requirePlatform(Buffer.byteLength(botCanonicalJson(snapshot)) <= PLATFORM_MAX_SIGNED_BYTES - 8192, 'authority/unavailable');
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
  ): number {
    const node = this.requireNode(nodeId);
    const desiredRevision = increment(node.desired_revision);
    const cursor = increment(node.next_cursor);
    this.run('UPDATE platform_bot_nodes SET desired_revision=?,next_cursor=?,updated_at=? WHERE node_id=?', desiredRevision, cursor, now, nodeId);
    const updatedNode = this.requireNode(nodeId);
    const snapshot = this.buildPolicySnapshot(updatedNode, desiredRevision, now);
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
    return desiredRevision;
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
      requirePlatform(node.desired_revision === input.expectedRevision, 'revision/conflict');
      requirePlatform(node.status !== 'revoked' || !input.approved, 'permission/denied');
      const approval: BotApprovalStatus = input.approved ? 'approved' : 'rejected';
      const nextEpoch = increment(node.node_epoch);
      this.run('UPDATE platform_bot_nodes SET approval=?,node_epoch=?,updated_at=? WHERE node_id=?', approval, nextEpoch, now, input.nodeId);
      const desiredRevision = this.enqueuePolicy(now, input.nodeId, 'operation', input.operationId, !input.approved);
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
      requirePlatform(node.desired_revision === input.expectedRevision, 'revision/conflict');
      requirePlatform(node.status !== 'revoked' || input.status === 'revoked', 'permission/denied');
      const nextEpoch = increment(node.node_epoch);
      this.run('UPDATE platform_bot_nodes SET status=?,node_epoch=?,updated_at=? WHERE node_id=?', input.status, nextEpoch, now, input.nodeId);
      const desiredRevision = this.enqueuePolicy(now, input.nodeId, 'operation', input.operationId, input.status !== 'enabled');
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
      requirePlatform(node.desired_revision === input.expectedRevision, 'revision/conflict');
      requirePlatform(node.status !== 'revoked', 'permission/denied');
      const nextEpoch = increment(node.node_epoch);
      this.run(
        'UPDATE platform_bot_nodes SET public_key=?,key_fingerprint=?,node_epoch=?,updated_at=? WHERE node_id=?',
        input.publicKey, keyFingerprint, nextEpoch, now, input.nodeId,
      );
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

  reportCatalog(nodeId: string, rawInput: unknown, now: number): BotNodeReportResponse {
    const input = parseBotNodeReportRequest(rawInput);
    requirePlatform(input);
    const node = this.requireNode(nodeId);
    requirePlatform(node.approval === 'approved' && node.status === 'enabled', 'permission/denied');

    const existingRows = this.all<BotRegistrationRow>(`SELECT r.* FROM platform_bot_registrations r WHERE r.node_id=?
      AND NOT EXISTS (SELECT 1 FROM platform_bot_personal_items p WHERE p.node_id=r.node_id AND p.bot_id=r.bot_id) ORDER BY r.bot_id`, nodeId);
    const personalRows = this.all<{ bot_id: string; state: BotPersonalState }>(`SELECT bot_id,state FROM platform_bot_personal_items WHERE node_id=?`, nodeId);
    const personalIds = new Set(personalRows.map(row => row.bot_id));
    requirePlatform(input.bots.every(bot => !personalIds.has(bot.botId)), 'operation/conflict');
    const activePersonalCount = personalRows.filter(row => row.state !== 'deleted' && row.state !== 'failed').length;
    const staticIds = new Set([...existingRows.map(row => row.bot_id), ...input.bots.map(bot => bot.botId)]);
    requirePlatform(staticIds.size + activePersonalCount <= BOT_MAX_BOTS_PER_NODE, 'bot/personal-unavailable');
    const maxReported = existingRows.reduce((max, row) => Math.max(max, row.report_revision), 0);
    if (maxReported > 0 && input.reportRevision === maxReported) {
      const existingById = new Map(existingRows.map(r => [r.bot_id, r]));
      const same = input.bots.every(bot => {
        const old = existingById.get(bot.botId);
        return old && old.display_name === bot.displayName && old.description === bot.description
          && old.avatar === bot.avatar && old.status === bot.status
          && old.definition_revision === bot.definitionRevision
          && old.allowed_models_json === botCanonicalJson(bot.allowedModels)
          && old.capabilities_json === botCanonicalJson(bot.capabilityPacks);
      });
      requirePlatform(same, 'revision/conflict');
      this.run('UPDATE platform_bot_nodes SET last_contact_at=?,updated_at=? WHERE node_id=?', now, now, nodeId);
      return { schemaVersion: 1, nodeId, reportRevision: input.reportRevision, acceptedCount: input.bots.length, reportedAt: now };
    }
    requirePlatform(input.reportRevision > maxReported, 'revision/conflict');

    const existingById = new Map(existingRows.map(r => [r.bot_id, r]));
    const reportedIds = new Set<string>();
    let policyChanged = false;

    for (const bot of input.bots) {
      reportedIds.add(bot.botId);
      const capabilitiesJson = botCanonicalJson(bot.capabilityPacks);
      const allowedModelsJson = botCanonicalJson(bot.allowedModels);
      const prev = existingById.get(bot.botId);
      if (
        !prev ||
        prev.status !== bot.status ||
        prev.definition_revision !== bot.definitionRevision ||
        prev.capabilities_json !== capabilitiesJson ||
        prev.allowed_models_json !== allowedModelsJson
      ) {
        policyChanged = true;
      }
      this.run(
        `INSERT INTO platform_bot_registrations(
           node_id,bot_id,display_name,description,avatar,capabilities_json,allowed_models_json,
           status,definition_revision,report_revision,reported_at
         ) VALUES(?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(node_id,bot_id) DO UPDATE SET
           display_name=excluded.display_name,
           description=excluded.description,
           avatar=excluded.avatar,
           capabilities_json=excluded.capabilities_json,
           allowed_models_json=excluded.allowed_models_json,
           status=excluded.status,
           definition_revision=excluded.definition_revision,
           report_revision=excluded.report_revision,
           reported_at=excluded.reported_at`,
        nodeId, bot.botId, bot.displayName, bot.description, bot.avatar, capabilitiesJson, allowedModelsJson,
        bot.status, bot.definitionRevision, input.reportRevision, now,
      );
    }

    // Any previously registered bot omitted from the full catalog report becomes disabled.
    for (const prev of existingRows) {
      if (!reportedIds.has(prev.bot_id) && prev.status !== 'disabled') {
        this.run(
          'UPDATE platform_bot_registrations SET status=?,report_revision=?,reported_at=? WHERE node_id=? AND bot_id=?',
          'disabled', input.reportRevision, now, nodeId, prev.bot_id,
        );
        policyChanged = true;
      }
    }

    this.run('UPDATE platform_bot_nodes SET last_contact_at=?,updated_at=? WHERE node_id=?', now, now, nodeId);
    if (policyChanged) {
      this.enqueuePolicy(now, nodeId, 'policy', platformId('op_'), false);
      queueMicrotask(() => this.notifyNode(nodeId));
    }
    this.store.audit(now, 'bot.node.report', nodeId, nodeId, String(input.reportRevision));
    return {
      schemaVersion: 1,
      nodeId,
      reportRevision: input.reportRevision,
      acceptedCount: input.bots.length,
      reportedAt: now,
    };
  }

  accountHasEnabledBotGrant(accountId: string): boolean {
    return this.get(
      `SELECT 1 FROM platform_bot_grants WHERE account_id=? AND status='enabled' LIMIT 1`,
      accountId,
    ) !== undefined;
  }

  setBotGrant(
    actorId: string,
    input: {
      operationId: string;
      nodeId: string;
      botId: string;
      accountId: string;
      role?: BotGrantRole;
      status: BotGrantStatus;
    },
  ): { operation: BotOperationRecord; isFirstGrantForAccount: boolean } {
    const role: BotGrantRole = input.role ?? 'user';
    requirePlatform(
      prefixedId(input.operationId, 'op_') &&
      isBotNodeId(input.nodeId) &&
      isBotId(input.botId) &&
      isPlatformAccountId(input.accountId) &&
      (role === 'user' || role === 'manager') &&
      (input.status === 'enabled' || input.status === 'disabled' || input.status === 'revoked'),
    );
    const payloadHash = sha256(botCanonicalJson({
      type: 'bot.grant.set',
      nodeId: input.nodeId,
      botId: input.botId,
      accountId: input.accountId,
      role,
      status: input.status,
    }));

    const out = this.store.transaction(now => {
      this.admin(actorId);
      const replay = this.checkOperationReplay(input.operationId, actorId, payloadHash);
      if (replay) return { operation: replay, isFirstGrantForAccount: false };

      const node = this.requireNode(input.nodeId);
      requirePlatform(!this.personalBot(input.nodeId, input.botId), 'permission/denied');
      const bot = this.get<BotRegistrationRow>(
        'SELECT * FROM platform_bot_registrations WHERE node_id=? AND bot_id=?',
        input.nodeId, input.botId,
      );
      requirePlatform(bot, 'resource/not-found');
      const account = this.account(input.accountId);
      requirePlatform(account, 'resource/not-found');
      if (input.status === 'enabled') {
        requirePlatform(
          account.status === 'active' && node.approval === 'approved' && node.status === 'enabled' && bot.status === 'enabled',
          'permission/denied',
        );
      }

      const hadEnabledGrant = this.accountHasEnabledBotGrant(input.accountId);
      const existing = this.get<BotGrantRow>(
        'SELECT * FROM platform_bot_grants WHERE node_id=? AND bot_id=? AND account_id=?',
        input.nodeId, input.botId, input.accountId,
      );
      const grantEpoch = existing ? increment(existing.grant_epoch) : 1;
      const revision = existing ? increment(existing.revision) : 1;
      this.run(
        `INSERT INTO platform_bot_grants(node_id,bot_id,account_id,role,status,grant_epoch,revision,actor_id,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?)
         ON CONFLICT(node_id,bot_id,account_id) DO UPDATE SET
           role=excluded.role,
           status=excluded.status,
           grant_epoch=excluded.grant_epoch,
           revision=excluded.revision,
           actor_id=excluded.actor_id,
           updated_at=excluded.updated_at`,
        input.nodeId, input.botId, input.accountId, role, input.status, grantEpoch, revision, actorId, now,
      );

      const desiredRevision = this.enqueuePolicy(now, input.nodeId, 'operation', input.operationId, input.status !== 'enabled');
      const record: BotOperationRecord = {
        operationId: input.operationId,
        nodeId: input.nodeId,
        type: 'bot.grant.set',
        actorId,
        payload: { nodeId: input.nodeId, botId: input.botId, accountId: input.accountId, role, status: input.status },
        status: 'pending_sync',
        desiredRevision,
        requestedAt: now,
        updatedAt: now,
      };
      this.recordOperation(record, payloadHash);
      this.store.audit(now, 'bot.grant.set', actorId, `${input.nodeId}:${input.botId}:${input.accountId}`, input.status);
      return {
        operation: record,
        isFirstGrantForAccount: !hadEnabledGrant && input.status === 'enabled',
      };
    });

    this.notifyNode(input.nodeId);
    return out;
  }

  // ---------------------------------------------------------------------------
  // Cross-entity revocation linkage (account, phone registration, single login)
  // ---------------------------------------------------------------------------

  projectAccountPolicy(now: number, accountId: string, parentOperationId?: string): void {
    const affectedNodes = this.store.transaction(txNow => {
      requirePlatform(now === txNow, 'authority/unavailable');
      const nodes = this.all<{ node_id: string }>(
        'SELECT DISTINCT node_id FROM platform_bot_grants WHERE account_id=? ORDER BY node_id',
        accountId,
      );
      for (const { node_id } of nodes) {
        this.enqueuePolicy(now, node_id, 'policy', platformId('op_'), true, parentOperationId ?? null);
      }
      return nodes.map(n => n.node_id);
    });
    for (const nodeId of affectedNodes) queueMicrotask(() => this.notifyNode(nodeId));
  }

  projectPhoneChange(now: number, accountId: string, _registrationId: string, restrictive: boolean, parentOperationId?: string): void {
    const affectedNodes = this.store.transaction(txNow => {
      requirePlatform(now === txNow, 'authority/unavailable');
      const nodes = this.all<{ node_id: string }>(
        'SELECT DISTINCT node_id FROM platform_bot_grants WHERE account_id=? ORDER BY node_id',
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
        const snapshot = this.buildPolicySnapshot(updatedNode, desiredRevision, now);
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

  private signOutboxDelivery(nodeId: string, stored: StoredOutboxDelivery, now: number): BotNodeControlDelivery {
    requirePlatform(this.signing, 'authority/unavailable');
    let signedSnapshot: BotSigned<'bot-policy'> | null = null;
    if (stored.snapshot) {
      const stableId = `${nodeId}:${stored.snapshot.policyRevision}`;
      if (stored.snapshot.expiresAt <= now) {
        signedSnapshot = this.signing.cachedBotDelivery('bot-policy', stableId);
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
    const parsed = parseBotNodePolicySnapshot(JSON.parse(row.body));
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

    // Renew expiring or expired applied policy automatically when outbox is drained.
    // An applied policy with no signature in the current delivery cache was signed under
    // trust this Gateway no longer holds (the cache is cleared when trust is rebuilt), so
    // the node cannot verify it: issue a fresh revision instead of waiting for expiry.
    const currentSnapshot = this.appliedSnapshot(nodeId);
    const unsignedUnderCurrentTrust = currentSnapshot !== null && !this.get(
      `SELECT 1 FROM platform_bot_signed_delivery WHERE purpose='bot-policy' AND object_id=?`,
      `${nodeId}:${currentSnapshot.policyRevision}`,
    );
    if (
      node.next_cursor === node.consumed_cursor &&
      node.approval === 'approved' &&
      node.status === 'enabled' &&
      ((currentSnapshot && (currentSnapshot.expiresAt <= now + 60_000 || unsignedUnderCurrentTrust))
        || (node.applied_revision === 0 && node.desired_revision === 0))
    ) {
      this.enqueuePolicy(now, nodeId, 'policy', platformId('op_'), false);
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

    const restriction = this.get<{ revision: number | null }>(
      `SELECT MAX(revision) AS revision FROM platform_bot_node_outbox
       WHERE node_id=? AND restrictive=1 AND (ack IS NULL OR (revision>? AND json_extract(ack,'$.status')<>'applied'))`,
      nodeId,
      refreshed.applied_revision,
    );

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

    return {
      schemaVersion: 1,
      nodeId,
      desiredRevision: refreshed.desired_revision,
      appliedRevision: refreshed.applied_revision,
      controlCursor: refreshed.consumed_cursor,
      restrictionPendingRevision: restriction?.revision ?? null,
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
      if (stored.snapshot) {
        requirePlatform(stored.snapshot.policyRevision >= node.applied_revision, 'revision/conflict');
        this.run(
          'UPDATE platform_bot_nodes SET applied_revision=?,policy_issued_at=?,policy_expires_at=?,updated_at=?,last_contact_at=? WHERE node_id=?',
          stored.snapshot.policyRevision, stored.snapshot.issuedAt, stored.snapshot.expiresAt, now, now, nodeId,
        );
        this.reconcilePersonalPolicy(stored.snapshot, now);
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
  // App-side directory, /api/v1/bot-connect & Push eligibility
  // ---------------------------------------------------------------------------

  private personalBot(nodeId: string, botId: string): PersonalBotRow | undefined {
    return this.get<PersonalBotRow>('SELECT * FROM platform_bot_personal_items WHERE node_id=? AND bot_id=?', nodeId, botId);
  }

  private personalAccount(accountId: string): PersonalBotAccountRow | undefined {
    return this.get<PersonalBotAccountRow>('SELECT * FROM platform_bot_personal_accounts WHERE account_id=?', accountId);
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

  private personalTemplate(nodeId: string, templateId: string): BotRegistrationRow | undefined {
    return this.get<BotRegistrationRow>(`SELECT r.* FROM platform_bot_registrations r WHERE r.node_id=? AND r.bot_id=?
      AND r.status='enabled' AND NOT EXISTS (SELECT 1 FROM platform_bot_personal_items p WHERE p.node_id=r.node_id AND p.bot_id=r.bot_id)
      AND NOT EXISTS (SELECT 1 FROM json_each(r.capabilities_json) WHERE value NOT IN ('core','search'))`, nodeId, templateId);
  }

  private personalNodeAvailable(nodeId: string, templateId: string, now: number): boolean {
    return Boolean(this.get(`SELECT 1 FROM platform_bot_personal_nodes p JOIN platform_bot_nodes n ON n.node_id=p.node_id
      WHERE p.node_id=? AND p.template_id=? AND p.node_epoch=n.node_epoch AND p.seen_at>? AND n.approval='approved' AND n.status='enabled'`,
      nodeId, templateId, now - BOT_NODE_PRESENCE_MS) && this.personalTemplate(nodeId, templateId));
  }

  private personalNodeHasCapacity(nodeId: string): boolean {
    const row = this.get<{ total: number }>(`SELECT
      (SELECT count(*) FROM platform_bot_registrations r WHERE r.node_id=? AND NOT EXISTS
        (SELECT 1 FROM platform_bot_personal_items p WHERE p.node_id=r.node_id AND p.bot_id=r.bot_id))
      + (SELECT count(*) FROM platform_bot_personal_items WHERE node_id=? AND state NOT IN ('deleted','failed')) AS total`, nodeId, nodeId);
    return Number(row?.total) < BOT_MAX_BOTS_PER_NODE;
  }

  personalAppDirectory(accountId: string, now: number): BotPersonalAppDirectory {
    this.activeAccount(accountId);
    const config = this.personalAccount(accountId);
    const used = this.personalCount(accountId);
    const creation = config?.enabled ? {
      limit: config.bot_limit, used,
      available: used < config.bot_limit && this.personalNodeAvailable(config.node_id, config.template_id, now)
        && this.personalNodeHasCapacity(config.node_id),
    } : null;
    return { schemaVersion: 1, creation, bots: this.personalRows(accountId).map(row => this.personalItem(row)) };
  }

  personalAccountView(accountId: string, now: number): PersonalBotAccountView {
    const config = this.personalAccount(accountId);
    const settings = config ? {
      nodeId: config.node_id, templateId: config.template_id, limit: config.bot_limit,
      enabled: Boolean(config.enabled), revision: config.revision,
    } : null;
    const nodes = this.all<{ node_id: string; node_name: string; template_id: string }>(`SELECT n.node_id,
      coalesce(n.display_alias,n.display_name) AS node_name, p.template_id FROM platform_bot_personal_nodes p
      JOIN platform_bot_nodes n ON n.node_id=p.node_id WHERE p.seen_at>? AND p.node_epoch=n.node_epoch
      AND n.approval='approved' AND n.status='enabled' ORDER BY node_name`, now - BOT_NODE_PRESENCE_MS)
      .filter(node => this.personalTemplate(node.node_id, node.template_id))
      .map(node => ({ nodeId: node.node_id, nodeName: node.node_name, templateId: node.template_id }));
    const bots = this.personalRows(accountId).map(row => ({
      nodeId: row.node_id, botId: row.bot_id, templateId: row.template_id, state: row.state,
      createdAt: row.created_at, revision: row.revision, operationId: row.current_operation_id,
      applied: this.get<PersonalBotOperationRow>('SELECT status FROM platform_bot_personal_operations WHERE operation_id=?',
        row.current_operation_id)?.status === 'applied',
    }));
    return { settings, used: this.personalCount(accountId), nodes, bots };
  }

  setPersonalBotAccount(actorId: string, accountId: string, input: Omit<PersonalBotAccountSettings, 'revision'> & { expectedRevision: number }): void {
    this.store.transaction(now => {
      this.admin(actorId);
      requirePlatform(this.account(accountId), 'resource/not-found');
      requirePlatform(isBotNodeId(input.nodeId) && isBotId(input.templateId) && Number.isSafeInteger(input.limit)
        && input.limit > 0 && input.limit <= BOT_PERSONAL_MAX_PER_ACCOUNT);
      const existing = this.personalAccount(accountId);
      requirePlatform((existing?.revision ?? 0) === input.expectedRevision, 'revision/conflict');
      if (existing && (existing.node_id !== input.nodeId || existing.template_id !== input.templateId)) {
        // Keep the account on the same ledger after it has been assigned any personal Bot.
        requirePlatform(!this.get('SELECT 1 FROM platform_bot_personal_items WHERE owner_account_id=? LIMIT 1', accountId), 'revision/conflict');
      }
      if (input.enabled) requirePlatform(this.personalNodeAvailable(input.nodeId, input.templateId, now), 'bot/personal-unavailable');
      else requirePlatform(existing?.node_id === input.nodeId && existing.template_id === input.templateId, 'permission/denied');
      const revision = increment(input.expectedRevision);
      this.run(`INSERT INTO platform_bot_personal_accounts (account_id,node_id,template_id,bot_limit,enabled,revision) VALUES (?,?,?,?,?,?)
        ON CONFLICT(account_id) DO UPDATE SET node_id=excluded.node_id, template_id=excluded.template_id,
          bot_limit=excluded.bot_limit, enabled=excluded.enabled, revision=excluded.revision`,
      accountId, input.nodeId, input.templateId, input.limit, input.enabled ? 1 : 0, revision);
      this.store.audit(now, 'bot.personal.account.set', actorId, accountId, `${input.nodeId}:${input.templateId}:${input.limit}:${input.enabled}`);
    });
  }

  private recordPersonalOperation(row: PersonalBotRow, actorId: string, type: PersonalBotOperationRow['type'],
    status: PersonalBotOperationRow['status'], hash: string, now: number): void {
    this.run(`INSERT INTO platform_bot_personal_operations (operation_id,node_id,bot_id,actor_id,revision,type,status,payload_hash,created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`, row.current_operation_id, row.node_id, row.bot_id, actorId, row.revision, type, status, hash, now);
    this.store.audit(now, `bot.personal.${type}`, actorId, `${row.node_id}:${row.bot_id}`, row.current_operation_id);
  }

  private stopPersonalAccess(row: PersonalBotRow, now: number): number | null {
    const grant = this.get<BotGrantRow>(`SELECT * FROM platform_bot_grants WHERE node_id=? AND bot_id=? AND account_id=?`,
      row.node_id, row.bot_id, row.owner_account_id);
    if (!grant || grant.status === 'revoked') return row.policy_revision;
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
        const config = this.personalAccount(accountId);
        requirePlatform(config?.enabled, 'permission/denied');
        requirePlatform(this.personalCount(accountId) < config.bot_limit, 'bot/personal-limit');
        requirePlatform(this.personalNodeAvailable(config.node_id, config.template_id, now)
          && this.personalNodeHasCapacity(config.node_id), 'bot/personal-unavailable');
        const botId = platformId('personal_');
        requirePlatform(!this.get('SELECT 1 FROM platform_bot_registrations WHERE node_id=? AND bot_id=?',
          config.node_id, botId), 'operation/conflict');
        const row: PersonalBotRow = {
          node_id: config.node_id, bot_id: botId, owner_account_id: accountId, template_id: config.template_id,
          display_name: input.displayName, avatar: input.avatar, current_operation_id: input.operationId,
          state: 'preparing', revision: 1, policy_revision: null, created_at: now,
        };
        this.run(`INSERT INTO platform_bot_personal_items VALUES (?,?,?,?,?,?,?,'preparing',1,NULL,?,?)`,
          row.node_id, row.bot_id, accountId, row.template_id, row.display_name, row.avatar, input.operationId, now, now);
        this.recordPersonalOperation(row, accountId, 'create', 'queued', hash, now);
        return this.personalItem(row);
      }

      const row = this.personalBot(input.nodeId, input.botId);
      requirePlatform(row?.owner_account_id === accountId, 'resource/not-found');
      requirePlatform(row.revision === input.expectedRevision, 'revision/conflict');
      const next = { ...row, current_operation_id: input.operationId, revision: increment(row.revision) };
      if (input.type === 'update') {
        requirePlatform(row.state === 'ready', 'revision/conflict');
        requirePlatform(this.personalNodeAvailable(row.node_id, row.template_id, now), 'bot/personal-unavailable');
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

  syncPersonalBots(nodeId: string, input: BotPersonalNodeSyncRequest, now: number): BotPersonalNodeSyncResponse {
    return this.store.transaction(() => {
      const node = this.requireNode(nodeId);
      requirePlatform(node.approval === 'approved' && node.status === 'enabled', 'permission/denied');
      requirePlatform(this.signing, 'authority/unavailable');
      this.run(`INSERT INTO platform_bot_personal_nodes (node_id,template_id,node_epoch,seen_at) VALUES (?,?,?,?)
        ON CONFLICT(node_id) DO UPDATE SET template_id=excluded.template_id,node_epoch=excluded.node_epoch,seen_at=excluded.seen_at`,
      nodeId, input.templateId, node.node_epoch, now);
      for (const ack of input.acknowledgements) this.ackPersonalBot(nodeId, ack, now);
      const pending = this.all<PersonalBotRow & { operation_type: 'create' | 'update' | 'delete' }>(`SELECT p.*,o.type AS operation_type
        FROM platform_bot_personal_operations o JOIN platform_bot_personal_items p ON p.current_operation_id=o.operation_id
        WHERE o.node_id=? AND o.status='queued' AND (o.type<>'delete' OR p.policy_revision IS NULL OR p.policy_revision<=?)
        ORDER BY o.created_at,o.operation_id LIMIT ?`, nodeId, node.applied_revision, BOT_PERSONAL_SYNC_BATCH);
      const commands = pending.map(row => this.signing!.signBotPersonalCommand({
        schemaVersion: 1, nodeId, operationId: row.current_operation_id, botId: row.bot_id,
        ownerAccountId: row.owner_account_id, revision: row.revision, templateId: row.template_id,
        change: row.operation_type === 'delete' ? { type: 'delete' }
          : { type: 'upsert', displayName: row.display_name, avatar: row.avatar },
      }, now));
      return { schemaVersion: 1, commands };
    });
  }

  private ackPersonalBot(nodeId: string, ack: BotPersonalNodeAck, now: number): void {
    const operation = this.get<PersonalBotOperationRow>('SELECT * FROM platform_bot_personal_operations WHERE operation_id=?', ack.operationId);
    requirePlatform(operation?.node_id === nodeId && operation.bot_id === ack.botId && operation.revision === ack.revision
      && operation.type !== 'disable', 'operation/conflict');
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
    const template = this.personalTemplate(row.node_id, row.template_id);
    const allowedModels: string[] = template ? JSON.parse(template.allowed_models_json) : [];
    const allowedPacks: string[] = template ? JSON.parse(template.capabilities_json) : [];
    requirePlatform(descriptor && descriptor.botId === row.bot_id && descriptor.definitionRevision === row.revision
      && descriptor.displayName === row.display_name && descriptor.avatar === row.avatar && descriptor.description === ''
      && descriptor.status === 'enabled' && descriptor.allowedModels.every(model => allowedModels.includes(model))
      && descriptor.capabilityPacks.every(pack => allowedPacks.includes(pack)), 'operation/conflict');
    const active = this.account(row.owner_account_id)?.status === 'active';
    this.run(`INSERT INTO platform_bot_registrations (node_id,bot_id,display_name,description,avatar,capabilities_json,allowed_models_json,
      status,definition_revision,report_revision,reported_at) VALUES (?,?,?,'',?,?,?,?,?,1,?)
      ON CONFLICT(node_id,bot_id) DO UPDATE SET display_name=excluded.display_name, avatar=excluded.avatar,
        capabilities_json=excluded.capabilities_json, allowed_models_json=excluded.allowed_models_json, status=excluded.status,
        definition_revision=excluded.definition_revision, reported_at=excluded.reported_at`,
    row.node_id, row.bot_id, row.display_name, row.avatar, botCanonicalJson(descriptor.capabilityPacks),
    botCanonicalJson(descriptor.allowedModels), active ? 'enabled' : 'disabled', row.revision, now);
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
        if (definition?.definitionRevision !== row.revision || definition.status !== 'enabled' || grant?.status !== 'enabled') continue;
        row.state = 'ready';
      } else if (definition?.status === 'enabled' && grant?.status === 'enabled') continue;
      this.updatePersonalItem(row, now);
      this.run(`UPDATE platform_bot_personal_operations SET status='applied' WHERE operation_id=?`, row.current_operation_id);
    }
  }

  appBots(accountId: string, now: number): AppBotsResponse {
    this.activeAccount(accountId);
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
       LEFT JOIN platform_bot_personal_items p ON p.node_id=g.node_id AND p.bot_id=g.bot_id
       WHERE g.account_id=? AND g.status='enabled' AND r.status='enabled'
         AND n.approval='approved' AND n.status='enabled'
         AND (p.bot_id IS NULL OR (p.owner_account_id=g.account_id AND (p.state='ready' OR (p.state='preparing' AND p.revision>1))))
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
        allowedModels: JSON.parse(row.allowed_models_json) as string[],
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

  private evaluateBotAccess(
    input: BotConnectInput,
    now: number,
    requireAccessToken: boolean,
  ): {
    node: BotNodeRow;
    bot: BotRegistrationRow;
    grant: BotGrantRow;
    snapshot: BotNodePolicySnapshot;
    eligibility: BotPushSubjectEligibility;
  } {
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

    const node = this.nodeRow(input.nodeId);
    requirePlatform(node && node.approval === 'approved' && node.status === 'enabled', 'permission/denied');
    const personal = this.personalBot(input.nodeId, input.botId);
    requirePlatform(!personal || (personal.owner_account_id === input.accountId &&
      (personal.state === 'ready' || (personal.state === 'preparing' && personal.revision > 1))), 'permission/denied');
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
    requirePlatform(this.signing, 'authority/unavailable');
    const { node, bot, grant, snapshot, eligibility } = this.evaluateBotAccess(input, now, true);
    const leaseId = platformId('lease_');
    const leaseExpiresAt = Math.min(
      platformLeaseExpiresAt(now, eligibility.loginAbsoluteExpiresAt),
      snapshot.expiresAt,
    );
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
      authEpoch: eligibility.authEpoch,
      policyRevision: snapshot.policyRevision,
      issuedAt: now,
      expiresAt: leaseExpiresAt,
      loginAbsoluteExpiresAt: eligibility.loginAbsoluteExpiresAt,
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
      definitionRevision: bot.definition_revision,
      grantEpoch: grant.grant_epoch,
      leaseId,
      expiresAt: Math.min(leaseExpiresAt, snapshot.expiresAt),
    });
    requirePlatform(binding, 'authority/unavailable');

    this.run(
      `INSERT INTO platform_bot_lease_max(node_id,login_session_id,account_id,expires_at) VALUES(?,?,?,?)
       ON CONFLICT(node_id,login_session_id) DO UPDATE SET expires_at=max(expires_at, excluded.expires_at)`,
      input.nodeId, input.loginSessionId, input.accountId, lease.expiresAt,
    );
    this.store.audit(now, 'bot.connect', input.accountId, `${input.nodeId}:${input.botId}`, leaseId);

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

  authorizeConnectionSearch(lease: BotLease, now: number): void {
    const { bot, eligibility, snapshot } = this.evaluateBotAccess(lease, now, false);
    const policy = snapshot.bots.find(item => item.botId === lease.botId);
    const packs = JSON.parse(bot.capabilities_json) as BotCapabilityPack[];
    requirePlatform(botAuthEpochsEqual(eligibility.authEpoch, lease.authEpoch)
      && packs.includes('search') && (!policy?.capabilityPacks || policy.capabilityPacks.includes('search')), 'permission/denied');
  }

  botWebhookAccountEligibility(nodeId: string, botId: string, accountId: string, now: number): BotWebhookAccountEligibility | null {
    const account = this.account(accountId);
    if (account?.status !== 'active') return null;
    const node = this.nodeRow(nodeId);
    if (!node || node.approval !== 'approved' || node.status !== 'enabled') return null;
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
    const appliedBot = snapshot.bots.find(b => b.botId === botId);
    const appliedGrant = snapshot.grants.find(g => g.botId === botId && g.accountId === accountId);
    if (appliedBot?.status !== 'enabled' || appliedGrant?.status !== 'enabled' || appliedGrant.grantEpoch !== grant.grant_epoch) return null;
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
    const nodes = this.all<BotNodeRow>('SELECT * FROM platform_bot_nodes ORDER BY node_id');
    return nodes.map(node => {
      const pres = this.nodePresence(node.node_id, now);
      const snapshot = this.appliedSnapshot(node.node_id);
      const policy: ConsoleBotNodeView['policy'] =
        node.policy_expires_at === null ? 'unconfirmed' : now < node.policy_expires_at ? 'current' : 'expired';
      const botRows = this.all<BotRegistrationRow>(`SELECT r.* FROM platform_bot_registrations r WHERE r.node_id=?
        AND NOT EXISTS (SELECT 1 FROM platform_bot_personal_items p WHERE p.node_id=r.node_id AND p.bot_id=r.bot_id)
        ORDER BY r.bot_id`, node.node_id);
      const personalBotCount = Number(this.get<{ total: number }>(`SELECT count(*) AS total FROM platform_bot_personal_items
        WHERE node_id=? AND state NOT IN ('deleted','failed')`, node.node_id)?.total ?? 0);
      const grantRows = this.all<BotGrantRow>(
        'SELECT * FROM platform_bot_grants WHERE node_id=? ORDER BY bot_id, account_id',
        node.node_id,
      );
      const grantsByBot = new Map<string, BotGrantRow[]>();
      for (const g of grantRows) {
        const list = grantsByBot.get(g.bot_id) ?? [];
        list.push(g);
        grantsByBot.set(g.bot_id, list);
      }
      const bots: ConsoleBotView[] = botRows.map(bot => ({
        nodeId: bot.node_id,
        botId: bot.bot_id,
        displayName: bot.display_name,
        description: bot.description,
        avatar: bot.avatar,
        status: bot.status,
        definitionRevision: bot.definition_revision,
        capabilityPacks: JSON.parse(bot.capabilities_json) as BotCapabilityPack[],
        allowedModels: JSON.parse(bot.allowed_models_json) as string[],
        reportedAt: bot.reported_at,
        grants: (grantsByBot.get(bot.bot_id) ?? []).map(g => {
          const appliedGrant = snapshot?.grants.find(item => item.botId === g.bot_id && item.accountId === g.account_id);
          return {
            accountId: g.account_id,
            role: g.role,
            status: g.status,
            grantEpoch: g.grant_epoch,
            revision: g.revision,
            applied: Boolean(
              snapshot && policy === 'current' && appliedGrant?.status === 'enabled' && appliedGrant.grantEpoch === g.grant_epoch && g.status === 'enabled',
            ),
          };
        }),
      }));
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
        contact: pres.state,
        lastContactAt: node.last_contact_at,
        runtimeVersion: node.runtime_version,
        personalBotCount,
        bots,
      };
    });
  }
}
