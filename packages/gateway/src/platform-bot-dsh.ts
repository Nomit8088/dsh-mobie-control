import type { SQLInputValue } from 'node:sqlite';
import {
  BOT_DSH_LEASE_MAX_MS, BOT_DSH_MAX_HOSTS, parseBotDshEndpoint, parseHostPolicySnapshot, platformCanonicalJson,
  type BotDshAuthEpoch, type BotDshConfigLease, type BotDshConfigLeaseRequest, type BotDshConfigPolicy,
  type BotDshGrantRequest, type BotDshHostGrant, type BotDshHostGrantView,
  type BotDshHostSummary, type BotDshHostsDirectory, type BotDshLeaseRequest, type HostPolicySnapshot,
  isBotTaskCapabilities, parseBotTaskEndpoint, trustKeyFingerprint, type BotTaskDirectory, type BotTaskLease, type BotTaskLeaseRequest,
  type PlatformSigned,
} from '@dsh-mobile/protocol';
import { BOT_TASK_SCHEMA, BOT_TASK_VERSION } from './platform-bot-schema.ts';
import { platformId, requirePlatform } from './platform-common.ts';
import { increment, type ControlStore, type HostRegistrationInput } from './platform-control-helpers.ts';
import { validEndpoint, type BusinessEndpoint } from './platform-fixed-domain.ts';

type Projection = (now: number, id: string, restrictive: boolean) => void;
type GrantScope = { hostId: string } | { nodeId: string } | { accountId: string };
type GrantKey = { account_id: string; node_id: string; host_id: string };
type GrantRow = GrantKey & {
  status: 'enabled' | 'revoked'; grant_epoch: number; revision: number;
  account_epoch: number; host_epoch: number; membership_epoch: number; node_epoch: number;
};
type NodeAuthority = { node_id: string; node_epoch: number; public_key: string; key_fingerprint: string };
type HostAuthority = {
  host_id: string; display_name: string; display_alias: string | null; public_key: string;
  account_epoch: number; host_epoch: number; membership_epoch: number; applied_revision: number;
  domain_id: string; endpoint: string; tls_spki_sha256_b64: string;
};

function epochs(host: HostAuthority, node: NodeAuthority): BotDshAuthEpoch {
  return { account: host.account_epoch, host: host.host_epoch, membership: host.membership_epoch, node: node.node_epoch };
}

function matchesEpochs(grant: GrantRow, host: HostAuthority, node: NodeAuthority): boolean {
  return grant.account_epoch === host.account_epoch && grant.host_epoch === host.host_epoch
    && grant.membership_epoch === host.membership_epoch && grant.node_epoch === node.node_epoch;
}

function display(host: HostAuthority) {
  return { hostId: host.host_id, displayName: host.display_name, displayAlias: host.display_alias };
}

function grantView(host: HostAuthority, grant?: GrantRow): BotDshHostGrantView {
  return { ...display(host), status: grant?.status ?? 'revoked', grantEpoch: grant?.grant_epoch ?? 0, revision: grant?.revision ?? 0 };
}

/** The per-host delegation ledger shared by the App, host control, and Bot node control planes. */
export class PlatformBotDsh {
  private readonly store: ControlStore;
  private readonly projectHost: Projection;
  private projectNode?: Projection;

  constructor(store: ControlStore, projectHost: Projection) {
    this.store = store;
    this.projectHost = projectHost;
  }

  setNodeProjection(project: Projection): void {
    this.projectNode = project;
  }

  private get<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.store.db.prepare(sql).get(...params) as T | undefined;
  }

  private all<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.store.db.prepare(sql).all(...params) as T[];
  }

  private node(accountId: string): NodeAuthority | undefined {
    return this.get<NodeAuthority>(`SELECT n.node_id,n.node_epoch,n.public_key,n.key_fingerprint
      FROM platform_bot_account_policies p JOIN platform_users a USING(account_id)
      JOIN platform_bot_nodes n USING(node_id) JOIN platform_bot_node_catalogs c USING(node_id)
      WHERE p.account_id=? AND a.status='active' AND p.status='enabled'
        AND n.status='enabled' AND n.approval='approved'
        AND json_type(p.permissions_json,'$.dshDispatch')='true' AND json_type(c.capabilities_json,'$.dshDispatch')='true'`, accountId);
  }

  private hosts(accountId: string, hostId: string | null = null): HostAuthority[] {
    return this.all<HostAuthority>(`SELECT h.host_id,h.display_alias,d.domain_id,e.endpoint,e.tls_spki_sha256_b64,a.account_epoch,
        json_extract(h.entity,'$.displayName') AS display_name, json_extract(h.entity,'$.publicKey') AS public_key,
        json_extract(h.entity,'$.hostEpoch') AS host_epoch, json_extract(h.entity,'$.appliedRevision') AS applied_revision,
        json_extract(m.entity,'$.membershipEpoch') AS membership_epoch
      FROM platform_fixed_claims d JOIN platform_control_hosts h USING(host_id)
      JOIN platform_bot_dsh_endpoints e USING(host_id) JOIN platform_users a ON a.account_id=d.owner_id
      JOIN platform_control_members m ON m.host_id=h.host_id AND m.account_id=a.account_id
      WHERE d.owner_id=? AND (? IS NULL OR h.host_id=?) AND a.status='active'
        AND json_extract(h.entity,'$.approval')='approved' AND json_extract(h.entity,'$.status')='enabled'
        AND json_extract(h.entity,'$.mode')='exclusive' AND json_extract(h.entity,'$.exclusiveOwnerAccountId')=a.account_id
        AND json_type(h.entity,'$.pendingModeOperationId')='null' AND json_extract(m.entity,'$.status')='enabled'
      ORDER BY h.host_id`, accountId, hostId, hostId);
  }

  private appliedHost(accountId: string, host: HostAuthority, now: number): HostPolicySnapshot | null {
    const row = this.get<{ body: string }>('SELECT body FROM platform_control_policies WHERE host_id=? AND revision=?', host.host_id, host.applied_revision);
    if (!row) return null;
    const policy = parseHostPolicySnapshot(JSON.parse(row.body));
    requirePlatform(policy?.hostId === host.host_id && policy.policyRevision === host.applied_revision, 'authority/unavailable');
    const member = policy.members.find(m => m.accountId === accountId);
    if (policy.expiresAt <= now || policy.fixedOwnerDomainId !== host.domain_id || policy.mode !== 'exclusive'
      || policy.exclusiveOwnerAccountId !== accountId || policy.hostStatus !== 'enabled' || policy.hostApproval !== 'approved'
      || policy.hostEpoch !== host.host_epoch || member?.status !== 'enabled' || member.membershipEpoch !== host.membership_epoch) return null;
    return policy;
  }

  private grant(accountId: string, nodeId: string, hostId: string): GrantRow | undefined {
    return this.get<GrantRow>('SELECT * FROM platform_bot_host_grants WHERE account_id=? AND node_id=? AND host_id=?', accountId, nodeId, hostId);
  }

  private hostOwner(hostId: string): string | undefined {
    return this.get<{ owner_id: string }>(`SELECT d.owner_id FROM platform_fixed_claims d
      JOIN platform_bot_dsh_endpoints e USING(host_id) WHERE d.host_id=?`, hostId)?.owner_id;
  }

  hasEnabledGrant(hostId: string): boolean {
    return !!this.get("SELECT 1 FROM platform_bot_host_grants WHERE host_id=? AND status='enabled' LIMIT 1", hostId);
  }

  hasAppliedOwner(hostId: string, now: number): boolean {
    const owner = this.hostOwner(hostId);
    if (!owner) return false;
    const [host] = this.hosts(owner, hostId);
    return !!host && this.appliedHost(owner, host, now) !== null;
  }

  /** A full listener registration has to explicitly advertise the separate Bot endpoint. */
  reportEndpoint(hostId: string, endpoint: string | undefined, mobileEndpoint?: BusinessEndpoint): boolean {
    const old = this.get<{ endpoint: string; tls_spki_sha256_b64: string }>(
      'SELECT endpoint,tls_spki_sha256_b64 FROM platform_bot_dsh_endpoints WHERE host_id=?', hostId);
    if (endpoint === undefined) {
      if (old) this.store.db.prepare('DELETE FROM platform_bot_dsh_endpoints WHERE host_id=?').run(hostId);
      return old !== undefined;
    }
    requirePlatform(parseBotDshEndpoint(endpoint) && validEndpoint(mobileEndpoint)
      && new URL(endpoint).port === new URL(mobileEndpoint.socketUrl).port);
    const pin = Buffer.from(mobileEndpoint.tlsSpkiSha256B64, 'base64').toString('base64url');
    if (old?.endpoint === endpoint && old.tls_spki_sha256_b64 === pin) return false;
    this.store.db.prepare(`INSERT INTO platform_bot_dsh_endpoints VALUES (?,?,?) ON CONFLICT(host_id)
      DO UPDATE SET endpoint=excluded.endpoint,tls_spki_sha256_b64=excluded.tls_spki_sha256_b64`).run(hostId, endpoint, pin);
    return true;
  }

  private hasTaskSchema(): boolean {
    return this.store.db.prepare('PRAGMA user_version').get()?.user_version === BOT_TASK_VERSION;
  }

  reportBotEndpoints(input: HostRegistrationInput, now: number): boolean {
    const { hostId, botDshEndpoint, botTaskEndpoint, botTaskCapabilities } = input;
    if (botTaskEndpoint === undefined && botTaskCapabilities === undefined) {
      if (this.hasTaskSchema()) this.store.db.prepare('UPDATE platform_bot_task_hosts SET endpoint=NULL, capabilities=NULL WHERE host_id=?').run(hostId);
      // A metadata-only registration precedes listener startup. Preserve the legacy directory during this interval.
      const full = input.fixedOwnerDomainId !== undefined || input.endpoint !== undefined || botDshEndpoint !== undefined;
      return full && this.reportEndpoint(hostId, botDshEndpoint, input.endpoint);
    }
    requirePlatform(botDshEndpoint && input.fixedOwnerDomainId && botTaskEndpoint && isBotTaskCapabilities(botTaskCapabilities));
    // hasAppliedOwner checks the approved host, its fixed-domain claim, enabled owner and applied policy.
    // It joins the reported endpoint, so stage it within this same registration transaction.
    const previouslyReported = !!this.get('SELECT 1 FROM platform_bot_dsh_endpoints WHERE host_id=?', hostId);
    const changed = this.reportEndpoint(hostId, botDshEndpoint, input.endpoint);
    if (!this.hasAppliedOwner(hostId, now)) {
      this.reportEndpoint(hostId, undefined);
      return previouslyReported;
    }
    requirePlatform(hostId === `h_${trustKeyFingerprint(input.publicKey).slice(0, 32)}`
      && parseBotTaskEndpoint(botTaskEndpoint) && new URL(botTaskEndpoint).origin === new URL(botDshEndpoint).origin);
    // Opt-in and the downgrade barrier commit atomically. Unmanaged databases stay at v24.
    if (!this.hasTaskSchema()) this.store.db.exec(BOT_TASK_SCHEMA);
    this.store.db.prepare(`INSERT INTO platform_bot_task_hosts VALUES (?,?,?) ON CONFLICT(host_id)
      DO UPDATE SET endpoint=excluded.endpoint, capabilities=excluded.capabilities`).run(hostId, botTaskEndpoint, platformCanonicalJson(botTaskCapabilities));
    return changed;
  }

  directory(accountId: string, now: number): BotDshHostsDirectory {
    const node = this.node(accountId);
    requirePlatform(node, 'permission/denied');
    const hosts = this.hosts(accountId).flatMap(host => this.appliedHost(accountId, host, now)
      ? [grantView(host, this.grant(accountId, node.node_id, host.host_id))] : []);
    // Keep existing grants operable if the host directory exceeds the wire budget.
    hosts.sort((a, b) => Number(b.status === 'enabled') - Number(a.status === 'enabled'));
    return { nodeId: node.node_id, hosts: hosts.slice(0, BOT_DSH_MAX_HOSTS) };
  }

  setGrant(accountId: string, input: BotDshGrantRequest, now: number, requireHostSettled: () => void): BotDshHostGrantView {
    const node = this.node(accountId);
    const [host] = this.hosts(accountId, input.hostId);
    requirePlatform(node?.node_id === input.nodeId && host, 'permission/denied');
    const stored = this.grant(accountId, input.nodeId, input.hostId);
    requirePlatform((stored?.revision ?? 0) === input.expectedRevision, 'revision/conflict');
    if ((stored?.status === 'enabled') === input.enabled) return grantView(host, stored);
    if (input.enabled) {
      requirePlatform(this.appliedHost(accountId, host, now), 'permission/denied');
      requireHostSettled();
      const count = this.get<{ total: number }>(`SELECT count(*) AS total FROM platform_bot_host_grants
        WHERE account_id=? AND node_id=? AND status='enabled'`, accountId, node.node_id);
      requirePlatform(count && count.total < BOT_DSH_MAX_HOSTS, 'permission/denied');
      const authEpoch = epochs(host, node);
      this.store.db.prepare(`INSERT INTO platform_bot_host_grants (
          account_id,node_id,host_id,status,grant_epoch,revision,account_epoch,host_epoch,membership_epoch,node_epoch,actor_id,updated_at
        ) VALUES (?,?,?,'enabled',?,?,?,?,?,?,?,?)
        ON CONFLICT(account_id,node_id,host_id) DO UPDATE SET status='enabled',grant_epoch=excluded.grant_epoch,
          revision=excluded.revision,account_epoch=excluded.account_epoch,host_epoch=excluded.host_epoch,
          membership_epoch=excluded.membership_epoch,node_epoch=excluded.node_epoch,actor_id=excluded.actor_id,updated_at=excluded.updated_at`)
        .run(accountId, node.node_id, host.host_id, increment(stored?.grant_epoch ?? 0), increment(input.expectedRevision),
          authEpoch.account, authEpoch.host, authEpoch.membership, authEpoch.node, accountId, now);
      this.store.audit(now, 'bot.dsh.grant.enable', accountId, host.host_id, node.node_id);
    } else {
      requirePlatform(stored, 'authority/unavailable');
      this.revoke(now, accountId, stored);
    }
    this.projectHost(now, host.host_id, !input.enabled);
    this.projectNode?.(now, node.node_id, !input.enabled);
    return grantView(host, this.grant(accountId, node.node_id, host.host_id));
  }

  private revoke(now: number, actorId: string, grant: GrantRow): void {
    this.store.db.prepare(`UPDATE platform_bot_host_grants SET status='revoked',grant_epoch=?,revision=?,actor_id=?,updated_at=?
      WHERE account_id=? AND node_id=? AND host_id=?`).run(increment(grant.grant_epoch), increment(grant.revision),
      actorId, now, grant.account_id, grant.node_id, grant.host_id);
    this.store.audit(now, 'bot.dsh.grant.revoke', actorId, grant.host_id, `${grant.account_id}:${grant.node_id}`);
  }

  adminRevoke(actorId: string, accountId: string, nodeId: string, hostId: string, expectedRevision: number): void {
    this.store.transaction(now => {
      requirePlatform(this.get("SELECT 1 FROM platform_users WHERE account_id=? AND role='admin' AND status='active'", actorId), 'permission/denied');
      const grant = this.grant(accountId, nodeId, hostId);
      requirePlatform(grant, 'resource/not-found');
      requirePlatform(grant.revision === expectedRevision, 'revision/conflict');
      if (grant.status !== 'enabled') return;
      this.revoke(now, actorId, grant);
      this.projectHost(now, hostId, true);
      this.projectNode?.(now, nodeId, true);
    });
  }

  activeForConsole(accountId: string, now: number) {
    return this.all<{ nodeId: string; hostId: string; name: string; revision: number }>(`SELECT g.node_id AS nodeId,g.host_id AS hostId,
        coalesce(h.display_alias,json_extract(h.entity,'$.displayName')) AS name,g.revision
      FROM platform_bot_host_grants g JOIN platform_control_hosts h USING(host_id)
      WHERE g.account_id=? AND g.status='enabled' ORDER BY g.host_id`, accountId).map(grant => {
        const target = this.configTarget(accountId, grant.nodeId, grant.hostId);
        if (!target) return { ...grant, configPolicy: null };
        const desired = this.getConfigPolicy(accountId, grant.nodeId, grant.hostId) ?? { mandatory: false, revision: 0 };
        const applied = this.appliedHost(accountId, target.host, now)?.botHostGrants?.find(g =>
          g.accountId === accountId && g.nodeId === grant.nodeId && g.grantEpoch === target.row.grant_epoch
          && g.nodePublicKey === target.node.public_key && g.nodeKeyFingerprint === target.node.key_fingerprint
          && platformCanonicalJson(g.authEpoch) === platformCanonicalJson(epochs(target.host, target.node)));
        const acknowledged = !!applied && (applied.configPolicy?.revision ?? 0) === desired.revision
          && (applied.configPolicy?.mandatory ?? false) === desired.mandatory;
        return { ...grant, configPolicy: { ...desired, acknowledged } };
      });
  }

  /** Revoke changed authority in the mutation transaction; a later re-enable requires fresh owner consent. */
  reconcile(now: number, scope: GrantScope, projectHosts: boolean, endpointChanged = false): void {
    const [column, id] = 'accountId' in scope ? ['account_id', scope.accountId]
      : 'nodeId' in scope ? ['node_id', scope.nodeId] : ['host_id', scope.hostId];
    const active = this.all<GrantRow>(`SELECT * FROM platform_bot_host_grants WHERE status='enabled' AND ${column}=?`, id);
    const hosts = new Set<string>();
    for (const grant of active) {
      const node = this.node(grant.account_id);
      const [host] = this.hosts(grant.account_id, grant.host_id);
      if (!endpointChanged && node?.node_id === grant.node_id && host && matchesEpochs(grant, host, node)) continue;
      this.revoke(now, 'local:bot-dsh-authority', grant);
      hosts.add(grant.host_id);
    }
    if (projectHosts) for (const id of hosts) this.projectHost(now, id, true);
  }

  refreshNodeForHost(hostId: string, now: number, restrictive: boolean, endpointWithdrawn = false): void {
    const owner = endpointWithdrawn
      ? this.get<{ owner_id: string }>('SELECT owner_id FROM platform_fixed_claims WHERE host_id=?', hostId)?.owner_id
      : this.hostOwner(hostId);
    const node = owner ? this.node(owner) : undefined;
    if (node) this.projectNode?.(now, node.node_id, restrictive);
  }

  hostGrants(hostId: string): BotDshHostGrant[] {
    const accountId = this.hostOwner(hostId);
    if (!accountId) return [];
    const node = this.node(accountId);
    const [host] = this.hosts(accountId, hostId);
    if (!node || !host) return [];
    const row = this.grant(accountId, node.node_id, hostId);
    if (row?.status !== 'enabled' || !matchesEpochs(row, host, node)) return [];
    const cfg = this.getConfigPolicy(accountId, node.node_id, hostId);
    return [{ accountId, nodeId: node.node_id, nodePublicKey: node.public_key, nodeKeyFingerprint: node.key_fingerprint,
      grantEpoch: row.grant_epoch, authEpoch: epochs(host, node), ...(cfg ? { configPolicy: cfg } : {}) }];
  }

  getConfigPolicy(accountId: string, nodeId: string, hostId: string): BotDshConfigPolicy | undefined {
    const row = this.get<{ mandatory: number; revision: number }>(
      'SELECT mandatory, revision FROM platform_bot_dsh_config_policies WHERE account_id=? AND node_id=? AND host_id=?',
      accountId, nodeId, hostId,
    );
    if (!row) return undefined;
    return { mandatory: row.mandatory === 1, revision: row.revision };
  }

  private configTarget(accountId: string, nodeId: string, hostId: string) {
    if (this.hasTaskSchema() && this.get('SELECT 1 FROM platform_bot_task_hosts WHERE host_id=?', hostId)) return;
    const node = this.node(accountId);
    const [host] = this.hosts(accountId, hostId);
    const row = this.grant(accountId, nodeId, hostId);
    if (node?.node_id === nodeId && host && row?.status === 'enabled' && matchesEpochs(row, host, node)) {
      return { node, host, row };
    }
  }

  setConfigPolicy(actorId: string, input: {
    accountId: string; nodeId: string; hostId: string; mandatory: boolean; expectedRevision: number; expectedGrantRevision: number;
  }): BotDshConfigPolicy {
    return this.store.transaction(now => {
      const isAdmin = !!this.get("SELECT 1 FROM platform_users WHERE account_id=? AND role='admin' AND status='active'", actorId);
      const isOwner = this.hostOwner(input.hostId) === actorId && actorId === input.accountId;
      requirePlatform(isAdmin || isOwner, 'permission/denied');
      const target = this.configTarget(input.accountId, input.nodeId, input.hostId);
      requirePlatform(target, 'permission/denied');
      requirePlatform(target.row.revision === input.expectedGrantRevision, 'revision/conflict');
      const existing = this.getConfigPolicy(input.accountId, input.nodeId, input.hostId);
      requirePlatform((existing?.revision ?? 0) === input.expectedRevision, 'revision/conflict');
      if ((existing?.mandatory ?? false) === input.mandatory) return existing ?? { mandatory: false, revision: 0 };
      const nextRevision = increment(input.expectedRevision);
      this.store.db.prepare(`INSERT INTO platform_bot_dsh_config_policies (account_id, node_id, host_id, mandatory, revision, actor_id, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(account_id, node_id, host_id) DO UPDATE SET mandatory=excluded.mandatory, revision=excluded.revision,
          actor_id=excluded.actor_id, updated_at=excluded.updated_at`)
        .run(input.accountId, input.nodeId, input.hostId, input.mandatory ? 1 : 0, nextRevision, actorId, now);
      this.store.audit(now, 'bot.dsh.config-policy.set', actorId, input.hostId, `${input.accountId}:${input.nodeId}:${input.mandatory ? 'mandatory' : 'optional'}`);
      // Tightening to mandatory immediately projects a restrictive update so bare leases stop until ACKed.
      this.projectHost(now, input.hostId, input.mandatory);
      return { mandatory: input.mandatory, revision: nextRevision };
    });
  }

  private botAuthorizedForAccount(nodeId: string, botId: string, accountId: string): boolean {
    const personal = this.get<{ owner_account_id: string; state: string }>(
      'SELECT owner_account_id, state FROM platform_bot_personal_items WHERE node_id=? AND bot_id=?',
      nodeId, botId,
    );
    if (!personal || personal.owner_account_id !== accountId || personal.state !== 'ready') return false;
    const reg = this.get<{ status: string }>(
      'SELECT status FROM platform_bot_registrations WHERE node_id=? AND bot_id=?',
      nodeId, botId,
    );
    const grant = this.get<{ status: string }>(
      'SELECT status FROM platform_bot_grants WHERE node_id=? AND bot_id=? AND account_id=?',
      nodeId, botId, accountId,
    );
    return reg?.status === 'enabled' && grant?.status === 'enabled';
  }

  /** Null means the node has no DSH dispatch permission; an empty list carries no host metadata. */
  nodeHosts(accountId: string, nodeId: string, now: number): BotDshHostSummary[] | null {
    const node = this.node(accountId);
    if (node?.node_id !== nodeId) return null;
    const hosts = this.hosts(accountId).filter(host => this.appliedHost(accountId, host, now));
    if (hosts.length === 0) return null;
    return hosts.flatMap(host => {
      const row = this.grant(accountId, nodeId, host.host_id);
      if (row?.status !== 'enabled' || !matchesEpochs(row, host, node)) return [];
      return [{ ...display(host), grantEpoch: row.grant_epoch, tailnetEndpoint: host.endpoint, tlsSpkiSha256B64: host.tls_spki_sha256_b64 }];
    });
  }

  checkAppliedGrant(nodeId: string, nodeKeyFingerprint: string, input: Pick<BotDshLeaseRequest, 'accountId' | 'hostId' | 'grantEpoch'>, now: number) {
    const node = this.node(input.accountId);
    const row = this.grant(input.accountId, nodeId, input.hostId);
    const [host] = this.hosts(input.accountId, input.hostId);
    requirePlatform(node?.node_id === nodeId && node.key_fingerprint === nodeKeyFingerprint && host && row?.status === 'enabled'
      && row.grant_epoch === input.grantEpoch && matchesEpochs(row, host, node), 'permission/denied');
    const pendingRestriction = this.get(`SELECT 1 FROM platform_control_outbox WHERE host_id=? AND restrictive=1
      AND (ack IS NULL OR (revision>? AND json_extract(ack,'$.status')<>'applied')) LIMIT 1`, host.host_id, host.applied_revision);
    requirePlatform(!pendingRestriction, 'permission/denied');
    const policy = this.appliedHost(input.accountId, host, now);
    const authEpoch = epochs(host, node);
    requirePlatform(policy && policy.botHostGrants?.some(grant => grant.accountId === input.accountId && grant.nodeId === nodeId
      && grant.nodePublicKey === node.public_key && grant.nodeKeyFingerprint === nodeKeyFingerprint
      && grant.grantEpoch === row.grant_epoch && platformCanonicalJson(grant.authEpoch) === platformCanonicalJson(authEpoch)), 'permission/denied');
    return { host, policy, authEpoch, row };
  }

  taskDirectory(nodeId: string, nodeKeyFingerprint: string, input: BotDshLeaseRequest, now: number): BotTaskDirectory {
    const { host, policy, authEpoch, row } = this.checkAppliedGrant(nodeId, nodeKeyFingerprint, input, now);
    const report = this.hasTaskSchema() && this.get<{ endpoint: string | null; capabilities: string | null }>(
      'SELECT endpoint,capabilities FROM platform_bot_task_hosts WHERE host_id=?', input.hostId);
    requirePlatform(report && report.endpoint && report.capabilities && parseBotTaskEndpoint(report.endpoint)
      && new URL(report.endpoint).origin === new URL(host.endpoint).origin, 'permission/denied');
    const capabilities: unknown = JSON.parse(report.capabilities);
    requirePlatform(isBotTaskCapabilities(capabilities), 'permission/denied');
    return { schemaVersion: 1, accountId: input.accountId, nodeId, nodeKeyFingerprint, hostId: input.hostId,
      hostPublicKey: host.public_key, authEpoch, botHostGrantEpoch: row.grant_epoch, policyRevision: policy.policyRevision,
      tailnetEndpoint: report.endpoint, tlsSpkiSha256B64: host.tls_spki_sha256_b64, capabilities,
      issuedAt: now, expiresAt: Math.min(now + BOT_DSH_LEASE_MAX_MS, policy.expiresAt) };
  }

  taskLease(nodeId: string, nodeKeyFingerprint: string, input: BotTaskLeaseRequest, now: number): BotTaskLease {
    const target = this.taskDirectory(nodeId, nodeKeyFingerprint, input, now);
    requirePlatform(input.tailnetEndpoint === target.tailnetEndpoint && input.tlsSpkiSha256B64 === target.tlsSpkiSha256B64
      && input.policyRevision === target.policyRevision && input.requestedCaps.every(m => target.capabilities.includes(m)), 'permission/denied');
    return { ...target, leaseId: platformId('lease_'), scopeDigest: input.scopeDigest, requestedCaps: input.requestedCaps,
      ...(input.purpose === 'task' ? { purpose: 'task', taskId: input.taskId } : { purpose: 'discover' }) };
  }

  lease(nodeId: string, nodeKeyFingerprint: string, input: BotDshLeaseRequest, now: number): PlatformSigned<'bot-dsh-lease'>['payload'] {
    requirePlatform(!this.hasTaskSchema() || !this.get('SELECT 1 FROM platform_bot_task_hosts WHERE host_id=?', input.hostId), 'permission/denied');
    // Mandatory dispatch-config scope strictly forbids bare lease issuance.
    const cfg = this.getConfigPolicy(input.accountId, nodeId, input.hostId);
    requirePlatform(!cfg?.mandatory, 'permission/denied');
    const { host, policy, authEpoch, row } = this.checkAppliedGrant(nodeId, nodeKeyFingerprint, input, now);
    const appliedGrant = policy.botHostGrants?.find(g => g.accountId === input.accountId && g.nodeId === nodeId);
    requirePlatform(!appliedGrant?.configPolicy?.mandatory, 'permission/denied');
    return { schemaVersion: 1, leaseId: platformId('lease_'), accountId: input.accountId, nodeId, nodeKeyFingerprint,
      hostId: input.hostId, hostPublicKey: host.public_key, authEpoch, botHostGrantEpoch: row.grant_epoch, policyRevision: policy.policyRevision,
      issuedAt: now, expiresAt: Math.min(now + BOT_DSH_LEASE_MAX_MS, policy.expiresAt) };
  }

  /** Issue paired ordinary + config leases from a single authorization snapshot (CET-055). */
  issueConfigLeasePair(
    nodeId: string,
    nodeKeyFingerprint: string,
    input: BotDshConfigLeaseRequest,
    now: number,
  ): {
    ordinary: PlatformSigned<'bot-dsh-lease'>['payload'];
    configFor: (pairedLeaseDigest: string) => BotDshConfigLease;
  } {
    requirePlatform(!this.hasTaskSchema() || !this.get('SELECT 1 FROM platform_bot_task_hosts WHERE host_id=?', input.hostId), 'permission/denied');
    requirePlatform(this.botAuthorizedForAccount(nodeId, input.botId, input.accountId), 'permission/denied');
    const { host, policy, authEpoch, row } = this.checkAppliedGrant(nodeId, nodeKeyFingerprint, input, now);
    const cfg = this.getConfigPolicy(input.accountId, nodeId, input.hostId);
    const appliedGrant = policy.botHostGrants?.find(g => g.accountId === input.accountId && g.nodeId === nodeId);
    if (cfg) {
      // Wait for Bridge ACK of the current config policy before minting paired leases.
      requirePlatform(
        appliedGrant?.configPolicy?.mandatory === cfg.mandatory
        && appliedGrant.configPolicy.revision === cfg.revision,
        'permission/denied',
      );
    }
    const expiresAt = Math.min(now + BOT_DSH_LEASE_MAX_MS, policy.expiresAt);
    const ordinaryLeaseId = platformId('lease_');
    const ordinary: PlatformSigned<'bot-dsh-lease'>['payload'] = {
      schemaVersion: 1, leaseId: ordinaryLeaseId, accountId: input.accountId, nodeId, nodeKeyFingerprint,
      hostId: input.hostId, hostPublicKey: host.public_key, authEpoch, botHostGrantEpoch: row.grant_epoch,
      policyRevision: policy.policyRevision, issuedAt: now, expiresAt,
    };
    const enforcementMode: 'mandatory' | 'optional' = (cfg?.mandatory || appliedGrant?.configPolicy?.mandatory) ? 'mandatory' : 'optional';
    return {
      ordinary,
      configFor: (pairedLeaseDigest: string): BotDshConfigLease => ({
        schemaVersion: 1,
        leaseId: platformId('lease_'),
        pairedLeaseId: ordinaryLeaseId,
        pairedLeaseDigest,
        accountId: input.accountId,
        nodeId,
        nodeKeyFingerprint,
        botId: input.botId,
        hostId: input.hostId,
        hostPublicKey: host.public_key,
        route: input.route,
        authEpoch,
        botHostGrantEpoch: row.grant_epoch,
        policyRevision: policy.policyRevision,
        allowedMethods: [...input.requestedCaps],
        enforcementMode,
        issuedAt: now,
        expiresAt,
      }),
    };
  }
}
