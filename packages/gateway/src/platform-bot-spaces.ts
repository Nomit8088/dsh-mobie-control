import type { SQLInputValue } from 'node:sqlite';
import {
  BOT_KNOWLEDGE_ACTIONS, BOT_SPACE_CONNECTOR_ACTIONS, BOT_SPACE_POLICY_MAX_SPACES, botCanonicalJson, checkBotAccountSpacePolicy,
  type BotAccountPermissions, type BotAccountSpacePolicy, type BotKnowledgeAction, type BotSpaceConnectorId, type BotSpaceKind, type BotSpacePolicyGrant, type BotSpacePolicyResource,
  type BotSpacePolicyResourceInput, type PlatformBotSpaceListRequest, type PlatformBotSpaceListResponse,
  type PlatformBotSpacePolicyRequest, type PlatformBotSpacePolicyResponse,
} from '@dsh-mobile/protocol';
import { requirePlatform, sha256 } from './platform-common.ts';
import { increment, type AccountRow } from './platform-control-helpers.ts';
import type { PlatformControl } from './platform-control.ts';
import type { PlatformStore } from './platform-store.ts';

/** Upper bound of one account's stored space section, so one account cannot exhaust the signed node policy budget. */
export const BOT_SPACE_SECTION_MAX_BYTES = 64 * 1024;
/** Successful policy writes per account and minute; bounds tombstone growth. */
const WRITE_RATE = 60;
/** Only these Bot states are projected into the signed node policy. */
const PROJECTED_BOT_STATES = new Set(['preparing', 'ready']);
const WRITABLE_BOT_STATES = new Set(['preparing', 'ready', 'failed', 'disabled']);
const OMITTED = 'omitted';

type Projection = (now: number, nodeId: string, restrictive: boolean) => void;
type SpaceAccountRow = { node_id: string; account_id: string; revision: number; projected_revision: number; projected_digest: string | null };
type SpaceRow = {
  node_id: string; bot_id: string; space_id: string; account_id: string; kind: BotSpaceKind; enabled: number; egress: number;
  revision: number; projected_revision: number; projected_digest: string | null;
};
type ResourceRow = {
  node_id: string; bot_id: string; space_id: string; resource_type: BotSpacePolicyResource['resourceType']; resource_id: string;
  provider: string | null; actions_json: string; revision: number; status: 'granted' | 'revoked'; projected: number;
};
type PersonalRow = { owner_account_id: string; state: string };
type PolicyRow = { status: string; permissions_json: string };

export interface BotSpaceActor {
  readonly accountId: string;
  /** Web console caller: an admin may narrow another account's space (disable only, never widen). */
  readonly console?: boolean;
}

/** Live account scope the signed projection intersects with. */
export interface BotSpaceProjectionScope {
  readonly active: boolean;
  readonly knowledgeHub?: boolean;
  readonly permissions: BotAccountPermissions;
  /** DSH hosts signed in the same account entry. */
  readonly hostIds: ReadonlySet<string>;
}

const key = (type: string, id: string) => `${type}\0${id}`;

function orderedActions(input: BotSpacePolicyResourceInput): string[] {
  const order: readonly string[] = input.resourceType === 'knowledge-library' ? BOT_KNOWLEDGE_ACTIONS
    : input.resourceType === 'connector' ? BOT_SPACE_CONNECTOR_ACTIONS : ['dispatch'];
  return order.filter(action => (input.actions as readonly string[]).includes(action));
}

function resourceView(row: ResourceRow): BotSpacePolicyResource {
  const actions = JSON.parse(row.actions_json) as string[];
  if (row.resource_type === 'knowledge-library') {
    return { resourceType: 'knowledge-library', resourceId: row.resource_id, provider: row.provider as 'notion' | 'obsidian',
      actions: actions as BotKnowledgeAction[], revision: row.revision };
  }
  if (row.resource_type === 'dsh-host') return { resourceType: 'dsh-host', resourceId: row.resource_id, actions: ['dispatch'], revision: row.revision };
  return { resourceType: 'connector', resourceId: row.resource_id as BotSpaceConnectorId, actions: actions as ('read' | 'write')[], revision: row.revision };
}

/** Permission an account needs for a resource; DSH hosts are checked against the live signed host list instead. */
function permitted(type: string, id: string, permissions: BotAccountPermissions): boolean {
  if (type === 'knowledge-library') return permissions.connectors === true;
  if (type === 'connector') return permissions.connectors === true && (id !== 'cteam' || permissions.enterpriseConnectors === true);
  return true;
}

/**
 * Space policy ledger (design 09). Gateway records the trusted upper bound of each personal Bot space and signs
 * the effective intersection into the node policy; nodes narrow it further with live local state.
 */
export class PlatformBotSpaces {
  private readonly store: PlatformStore;
  private readonly control: PlatformControl;
  private readonly project: Projection;
  private readonly supportsKnowledgeHub: (nodeId: string) => boolean;

  constructor(store: PlatformStore, control: PlatformControl, project: Projection,
    supportsKnowledgeHub: (nodeId: string) => boolean = () => false) {
    this.store = store;
    this.control = control;
    this.project = project;
    this.supportsKnowledgeHub = supportsKnowledgeHub;
  }

  private get<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.store.db.prepare(sql).get(...params) as T | undefined;
  }

  private all<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.store.db.prepare(sql).all(...params) as T[];
  }

  private run(sql: string, ...params: SQLInputValue[]): void {
    this.store.db.prepare(sql).run(...params);
  }

  private personal(nodeId: string, botId: string): PersonalRow | undefined {
    return this.get<PersonalRow>('SELECT owner_account_id,state FROM platform_bot_personal_items WHERE node_id=? AND bot_id=?', nodeId, botId);
  }

  private accountRevision(nodeId: string, accountId: string): number {
    return this.get<{ revision: number }>('SELECT revision FROM platform_bot_space_accounts WHERE node_id=? AND account_id=?',
      nodeId, accountId)?.revision ?? 0;
  }

  private resources(nodeId: string, botId: string, spaceId: string): ResourceRow[] {
    return this.all<ResourceRow>(`SELECT * FROM platform_bot_space_resources WHERE node_id=? AND bot_id=? AND space_id=?
      ORDER BY resource_type, resource_id`, nodeId, botId, spaceId);
  }

  private storedGrant(space: SpaceRow): BotSpacePolicyGrant {
    return {
      botId: space.bot_id, spaceId: space.space_id, kind: space.kind, revision: space.revision,
      enabled: space.enabled === 1, egress: space.egress === 1,
      resources: this.resources(space.node_id, space.bot_id, space.space_id).filter(r => r.status === 'granted').map(resourceView),
    };
  }

  /** Owner view of the stored configuration (not the live intersection), for compare-and-set editing. */
  list(accountId: string, input: PlatformBotSpaceListRequest): PlatformBotSpaceListResponse {
    return this.store.transaction(() => {
      const account = this.get<AccountRow>('SELECT account_id,status,role,account_epoch FROM platform_users WHERE account_id=?', accountId);
      const bot = this.personal(input.nodeId, input.botId);
      requirePlatform(account?.status === 'active' && bot?.owner_account_id === accountId && WRITABLE_BOT_STATES.has(bot.state), 'permission/denied');
      const spaces = this.all<SpaceRow>('SELECT * FROM platform_bot_spaces WHERE node_id=? AND bot_id=? AND account_id=? ORDER BY space_id',
        input.nodeId, input.botId, accountId);
      return { policyRevision: this.accountRevision(input.nodeId, accountId), items: spaces.map(space => this.storedGrant(space)) };
    });
  }

  setPolicy(actor: BotSpaceActor, input: PlatformBotSpacePolicyRequest): PlatformBotSpacePolicyResponse {
    return this.store.transaction(now => {
      const caller = this.get<AccountRow>('SELECT account_id,status,role,account_epoch FROM platform_users WHERE account_id=?', actor.accountId);
      requirePlatform(caller?.status === 'active', 'permission/denied');
      const bot = this.personal(input.nodeId, input.botId);
      const owner = bot?.owner_account_id === actor.accountId;
      const adminNarrow = !owner && actor.console === true && caller.role === 'admin';
      requirePlatform(bot && WRITABLE_BOT_STATES.has(bot.state) && (owner || adminNarrow), 'permission/denied');
      const accountId = bot.owner_account_id;
      this.store.rate(`bot:spaces:${actor.accountId}`, WRITE_RATE, 60_000);

      const space = this.get<SpaceRow>('SELECT * FROM platform_bot_spaces WHERE node_id=? AND bot_id=? AND space_id=?',
        input.nodeId, input.botId, input.spaceId);
      requirePlatform((space?.revision ?? 0) === input.expectedRevision, 'revision/conflict');
      requirePlatform(!space || space.account_id === accountId, 'authority/unavailable');
      const rows = space ? this.resources(input.nodeId, input.botId, input.spaceId) : [];
      const existing = new Map(rows.map(row => [key(row.resource_type, row.resource_id), row]));
      const granted = rows.filter(row => row.status === 'granted');
      const requested = input.resources.map(resource => ({
        resource, key: key(resource.resourceType, resource.resourceId),
        provider: resource.resourceType === 'knowledge-library' ? resource.provider : null,
        actionsJson: botCanonicalJson(orderedActions(resource)),
      }));

      if (adminNarrow) {
        // Admin may only switch a space off; every other field must stay within the stored grant.
        requirePlatform(space && !input.enabled && input.kind === space.kind && (!input.egress || space.egress === 1)
          && requested.every(item => {
            const row = existing.get(item.key);
            const actions = JSON.parse(item.actionsJson) as string[];
            return row?.status === 'granted' && row.provider === item.provider
              && actions.every(action => (JSON.parse(row.actions_json) as string[]).includes(action));
          }), 'permission/denied');
      } else {
        const policy = this.get<PolicyRow & { node_id: string }>(
          'SELECT node_id,status,permissions_json FROM platform_bot_account_policies WHERE account_id=?', accountId);
        requirePlatform(policy?.node_id === input.nodeId && policy.status === 'enabled', 'permission/denied');
        const permissions = JSON.parse(policy.permissions_json) as BotAccountPermissions;
        // A downgrade must still allow the owner to remove a previously granted action.
        if (!this.supportsKnowledgeHub(input.nodeId)) {
          for (const { resource, key } of requested) {
            if (resource.resourceType !== 'knowledge-library' || resource.provider !== 'obsidian') continue;
            const previous = existing.get(key);
            const retained = previous?.status === 'granted' && previous.provider === resource.provider
              ? JSON.parse(previous.actions_json) as string[] : [];
            requirePlatform(resource.actions.every(action => action === 'read' || action === 'sync' || retained.includes(action)),
              'permission/denied');
          }
        }
        const needsHosts = requested.some(item => item.resource.resourceType === 'dsh-host');
        const hosts = needsHosts
          ? new Set((this.control.botDsh.nodeHosts(accountId, input.nodeId, now) ?? []).map(host => host.hostId)) : new Set<string>();
        requirePlatform(requested.every(({ resource }) => resource.resourceType === 'dsh-host'
          ? hosts.has(resource.resourceId) : permitted(resource.resourceType, resource.resourceId, permissions)), 'permission/denied');
        if (!space) {
          const count = this.get<{ total: number }>('SELECT count(*) AS total FROM platform_bot_spaces WHERE node_id=? AND account_id=?',
            input.nodeId, accountId);
          requirePlatform(count && count.total < BOT_SPACE_POLICY_MAX_SPACES, 'permission/denied');
        }
      }

      let changed = !space || space.kind !== input.kind || (space.enabled === 1) !== input.enabled || (space.egress === 1) !== input.egress;
      let narrowed = !!space && (space.kind !== input.kind || (space.enabled === 1 && !input.enabled) || (space.egress === 1 && !input.egress));
      const nextSpaceRevision = space ? increment(space.revision) : 1;
      if (!space) {
        this.run(`INSERT INTO platform_bot_spaces(node_id,bot_id,space_id,account_id,kind,enabled,egress,revision,projected_revision,
            projected_digest,actor_id,updated_at) VALUES (?,?,?,?,?,?,?,1,0,NULL,?,?)`,
        input.nodeId, input.botId, input.spaceId, accountId, input.kind, input.enabled ? 1 : 0, input.egress ? 1 : 0, actor.accountId, now);
      }
      const writes: (() => void)[] = [];
      const wanted = new Set(requested.map(item => item.key));
      for (const item of requested) {
        const row = existing.get(item.key);
        if (row?.status === 'granted' && row.provider === item.provider && row.actions_json === item.actionsJson) continue;
        changed = true;
        if (row?.status === 'granted') {
          const before = JSON.parse(row.actions_json) as string[];
          const after = JSON.parse(item.actionsJson) as string[];
          if (row.provider !== item.provider || before.some(action => !after.includes(action))) narrowed = true;
        }
        if (!row) {
          writes.push(() => this.run(`INSERT INTO platform_bot_space_resources(node_id,bot_id,space_id,resource_type,resource_id,provider,
              actions_json,revision,status,projected,updated_at) VALUES (?,?,?,?,?,?,?,1,'granted',0,?)`,
          input.nodeId, input.botId, input.spaceId, item.resource.resourceType, item.resource.resourceId, item.provider, item.actionsJson, now));
        } else {
          writes.push(() => this.run(`UPDATE platform_bot_space_resources SET provider=?,actions_json=?,revision=?,status='granted',updated_at=?
              WHERE node_id=? AND bot_id=? AND space_id=? AND resource_type=? AND resource_id=?`,
          item.provider, item.actionsJson, increment(row.revision), now, input.nodeId, input.botId, input.spaceId, row.resource_type, row.resource_id));
        }
      }
      for (const row of granted) {
        if (wanted.has(key(row.resource_type, row.resource_id))) continue;
        changed = true;
        narrowed = true;
        // Tombstone: a later re-grant continues from this revision.
        writes.push(() => this.run(`UPDATE platform_bot_space_resources SET status='revoked',revision=?,updated_at=?
            WHERE node_id=? AND bot_id=? AND space_id=? AND resource_type=? AND resource_id=?`,
        increment(row.revision), now, input.nodeId, input.botId, input.spaceId, row.resource_type, row.resource_id));
      }
      if (!changed) {
        return { spaceId: input.spaceId, revision: space!.revision, policyRevision: this.accountRevision(input.nodeId, accountId) };
      }
      for (const write of writes) write();
      if (space) {
        this.run(`UPDATE platform_bot_spaces SET kind=?,enabled=?,egress=?,revision=?,actor_id=?,updated_at=?
            WHERE node_id=? AND bot_id=? AND space_id=?`,
        input.kind, input.enabled ? 1 : 0, input.egress ? 1 : 0, nextSpaceRevision, actor.accountId, now, input.nodeId, input.botId, input.spaceId);
      }
      const accountRevision = this.accountRevision(input.nodeId, accountId);
      this.run(`INSERT INTO platform_bot_space_accounts(node_id,account_id,revision,projected_revision,projected_digest,updated_at)
          VALUES (?,?,1,0,NULL,?) ON CONFLICT(node_id,account_id) DO UPDATE SET revision=?,updated_at=excluded.updated_at`,
      input.nodeId, accountId, now, increment(accountRevision));

      // One account's stored upper bound must fit its share of the signed node policy.
      const stored = this.all<SpaceRow>('SELECT * FROM platform_bot_spaces WHERE node_id=? AND account_id=? ORDER BY bot_id, space_id',
        input.nodeId, accountId).map(row => this.storedGrant(row));
      requirePlatform(Buffer.byteLength(botCanonicalJson({ revision: increment(accountRevision), items: stored })) <= BOT_SPACE_SECTION_MAX_BYTES,
        'permission/denied');
      this.store.audit(now, 'bot.space.policy.set', actor.accountId, `${input.nodeId}:${input.botId}`,
        `${input.spaceId}:${nextSpaceRevision}:${adminNarrow ? 'admin-narrow' : 'owner'}`);
      this.project(now, input.nodeId, narrowed || adminNarrow);
      const after = this.get<{ revision: number }>('SELECT revision FROM platform_bot_spaces WHERE node_id=? AND bot_id=? AND space_id=?',
        input.nodeId, input.botId, input.spaceId);
      requirePlatform(after, 'authority/unavailable');
      return { spaceId: input.spaceId, revision: after.revision, policyRevision: this.accountRevision(input.nodeId, accountId) };
    });
  }

  /**
   * Effective signed section for one account on one node, or null when it is omitted. Called while building a
   * node policy inside the enqueuing transaction. Any change of the projected content bumps the space and
   * account revisions unless an owner write already did; a resource that stops being projected gets a new
   * revision so its return is distinguishable.
   */
  projectAccount(nodeId: string, accountId: string, scope: BotSpaceProjectionScope, now: number): BotAccountSpacePolicy | null {
    const account = this.get<SpaceAccountRow>('SELECT * FROM platform_bot_space_accounts WHERE node_id=? AND account_id=?', nodeId, accountId);
    if (!account) return null;
    const spaces = this.all<SpaceRow>('SELECT * FROM platform_bot_spaces WHERE node_id=? AND account_id=? ORDER BY bot_id, space_id', nodeId, accountId);
    const items: BotSpacePolicyGrant[] = [];
    for (const space of spaces) {
      const bot = this.personal(nodeId, space.bot_id);
      // The registration goes first on delete and disable, before the personal row is rewritten.
      const registered = this.get<{ status: string }>('SELECT status FROM platform_bot_registrations WHERE node_id=? AND bot_id=?',
        nodeId, space.bot_id)?.status === 'enabled';
      const live = scope.active && registered && bot?.owner_account_id === accountId && PROJECTED_BOT_STATES.has(bot.state);
      const resources: BotSpacePolicyResource[] = [];
      for (const row of this.resources(nodeId, space.bot_id, space.space_id)) {
        const effective = live && row.status === 'granted' && (row.resource_type === 'dsh-host'
          ? scope.hostIds.has(row.resource_id) : permitted(row.resource_type, row.resource_id, scope.permissions));
        if (effective) {
          if (row.projected !== 1) this.setProjected(row, 1, row.revision, now);
          const grant = resourceView(row);
          if (!scope.knowledgeHub && grant.resourceType === 'knowledge-library' && grant.provider === 'obsidian') {
            const actions = grant.actions.filter(action => action === 'read' || action === 'sync');
            if (actions.length) resources.push({ ...grant, actions });
          } else resources.push(grant);
        } else if (row.projected === 1) {
          this.setProjected(row, 0, increment(row.revision), now);
        }
      }
      const content = live ? { botId: space.bot_id, spaceId: space.space_id, kind: space.kind, enabled: space.enabled === 1,
        egress: space.egress === 1, resources } : null;
      const digest = content ? sha256(botCanonicalJson(content)) : OMITTED;
      const revision = this.reconcile('platform_bot_spaces', 'node_id=? AND bot_id=? AND space_id=?',
        [nodeId, space.bot_id, space.space_id], space, digest, now);
      if (content) items.push({ ...content, revision });
    }
    const section = scope.active ? sha256(botCanonicalJson(items)) : OMITTED;
    const revision = this.reconcile('platform_bot_space_accounts', 'node_id=? AND account_id=?', [nodeId, accountId], account, section, now);
    if (!scope.active) return null;
    const policy = { revision, items };
    requirePlatform(checkBotAccountSpacePolicy(policy), 'authority/unavailable');
    return policy;
  }

  private setProjected(row: ResourceRow, projected: 0 | 1, revision: number, now: number): void {
    this.run(`UPDATE platform_bot_space_resources SET projected=?,revision=?,updated_at=?
        WHERE node_id=? AND bot_id=? AND space_id=? AND resource_type=? AND resource_id=?`,
    projected, revision, now, row.node_id, row.bot_id, row.space_id, row.resource_type, row.resource_id);
    row.projected = projected;
    row.revision = revision;
  }

  /** Records the projected digest; bumps the revision only when the content changed without an owner write. */
  private reconcile(table: 'platform_bot_spaces' | 'platform_bot_space_accounts', where: string, params: SQLInputValue[],
    row: { revision: number; projected_revision: number; projected_digest: string | null }, digest: string, now: number): number {
    if (row.projected_digest === digest && row.projected_revision === row.revision) return row.revision;
    const revision = row.projected_digest !== null && row.projected_digest !== digest && row.revision === row.projected_revision
      ? increment(row.revision) : row.revision;
    this.run(`UPDATE ${table} SET revision=?,projected_revision=?,projected_digest=?,updated_at=? WHERE ${where}`,
      revision, revision, digest, now, ...params);
    return revision;
  }
}
