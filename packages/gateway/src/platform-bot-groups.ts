import { randomBytes } from 'node:crypto';
import type { SQLInputValue } from 'node:sqlite';
import {
  BOT_SHARED_GROUP_INVITE_MAX_USES, BOT_SHARED_GROUP_INVITE_TTL_MS, BOT_SHARED_GROUP_MAX_MEMBERS,
  BOT_SHARED_GROUP_MAX_PER_ACCOUNT, BOT_SHARED_GROUP_MAX_PER_NODE, PLATFORM_APP_BOT_GROUPS_PATH,
  isBotGroupId, isBotNodeId, isBotSharedGroupBotIds, isBotSharedGroupInviteId, isBotSharedGroupInviteToken,
  isBotSharedGroupTitle, type AppBotGroupsResponse, type BotGroupBotView, type BotSharedGroupInvite,
  type BotSharedGroupInvitesResponse, type BotSharedGroupMember, type BotSharedGroupPolicy, type BotSharedGroupView,
} from '@dsh-mobile/protocol';
import { platformId, requirePlatform, sha256 } from './platform-common.ts';
import { increment } from './platform-control-helpers.ts';
import { accountCheck, exact, exactWithOptional, literal, positiveCheck, registrationCheck } from './platform-http-wire.ts';
import type { PlatformStore } from './platform-store.ts';

export const appBotGroupPaths = {
  create: PLATFORM_APP_BOT_GROUPS_PATH,
  update: `${PLATFORM_APP_BOT_GROUPS_PATH}/update`,
  join: `${PLATFORM_APP_BOT_GROUPS_PATH}/join`,
  leave: `${PLATFORM_APP_BOT_GROUPS_PATH}/leave`,
  dissolve: `${PLATFORM_APP_BOT_GROUPS_PATH}/dissolve`,
  remove: `${PLATFORM_APP_BOT_GROUPS_PATH}/members/remove`,
  invites: `${PLATFORM_APP_BOT_GROUPS_PATH}/invites`,
} as const;
export const adminBotGroupDissolvePath = '/api/v1/admin/bot-groups/dissolve';
export const consoleBotGroupDissolvePath = '/console/bots/groups/dissolve';

type GroupPath = typeof appBotGroupPaths[keyof typeof appBotGroupPaths];
type GroupRevision = { groupId: string; expectedRevision: number };
type BotIds = { botIds: readonly string[] };
type InviteRequest = { action: 'list' } | { action: 'create'; maxUses?: number } | { action: 'revoke'; inviteId: string };
type GroupResult = { group: BotSharedGroupView };
type RetiredResult = { groupId: string; retired: true };

type GroupRow = {
  group_id: string; node_id: string; owner_account_id: string; title: string;
  group_epoch: number; revision: number; membership_revision: number;
};
type GroupMemberRow = { account_id: string; display_name: string; account_epoch: number; member_epoch: number; role: BotSharedGroupMember['role'] };
type InviteRow = {
  invite_id: string; group_id: string; max_uses: number; used_count: number; expires_at: number;
  status: BotSharedGroupInvite['status']; issued_revision: number;
};

const registrationField = { registrationId: registrationCheck };
const groupField = { groupId: isBotGroupId };
const revisionField = { ...groupField, expectedRevision: positiveCheck };
const botSelection = (value: unknown): value is readonly string[] => isBotSharedGroupBotIds(value) && value.length >= 1;
const maxUsesCheck = (value: unknown): value is number => positiveCheck(value) && value <= BOT_SHARED_GROUP_INVITE_MAX_USES;
const inviteAction = (value: unknown): value is InviteRequest['action'] => value === 'create' || value === 'list' || value === 'revoke';
// Match the protocol response bound. The audit log retains the IDs of pruned invitations.
const maxInviteRecords = 100;

/** Gateway is the only writer of group membership. Call mutations within the authority transaction. */
export class PlatformBotGroups {
  private readonly store: PlatformStore;
  private readonly project: (now: number, nodeId: string, restrictive: boolean) => void;
  onMembershipRevoked?: (groupId: string, accountIds: readonly string[], now: number) => void;

  constructor(store: PlatformStore, project: (now: number, nodeId: string, restrictive: boolean) => void) {
    this.store = store;
    this.project = project;
  }

  private get<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.store.db.prepare(sql).get(...params) as T | undefined;
  }

  private all<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.store.db.prepare(sql).all(...params) as T[];
  }

  private run(sql: string, ...params: SQLInputValue[]) {
    return this.store.db.prepare(sql).run(...params);
  }

  private group(groupId: string): GroupRow | undefined {
    return this.get("SELECT * FROM platform_bot_groups WHERE group_id=? AND status='active'", groupId);
  }

  private eligibleMembers(group: GroupRow): GroupMemberRow[] {
    return this.all(`SELECT m.account_id,m.member_epoch,a.display_name,a.account_epoch,m.role
      FROM platform_bot_group_members m JOIN platform_users a ON a.account_id=m.account_id
      JOIN platform_bot_account_policies p ON p.account_id=m.account_id AND p.node_id=?
      WHERE m.group_id=? AND m.status='active' AND a.status='active' AND p.status='enabled'
        AND json_extract(p.permissions_json,'$.multiUserGroups')=1 ORDER BY m.account_id`, group.node_id, group.group_id);
  }

  /** True when both accounts are active members of the same active shared group. */
  sharesActiveGroup(accountId: string, otherAccountId: string): boolean {
    return this.store.db.prepare(`SELECT 1 FROM platform_bot_group_members a
      JOIN platform_bot_group_members b ON b.group_id=a.group_id AND b.account_id=? AND b.status='active'
      JOIN platform_bot_groups g ON g.group_id=a.group_id AND g.status='active'
      WHERE a.account_id=? AND a.status='active' LIMIT 1`).get(otherAccountId, accountId) !== undefined;
  }

  private membershipGroups(accountId: string): GroupRow[] {
    return this.all(`SELECT g.* FROM platform_bot_group_members m
      JOIN platform_bot_groups g ON g.group_id=m.group_id
      WHERE m.account_id=? AND m.status='active' AND g.status='active' ORDER BY g.group_id`, accountId);
  }

  memberNodes(accountId: string): string[] {
    return [...new Set(this.membershipGroups(accountId).map(group => group.node_id))];
  }

  private accountNode(accountId: string): string | undefined {
    return this.get<{ node_id: string }>(`SELECT p.node_id FROM platform_bot_account_policies p
      JOIN platform_users a ON a.account_id=p.account_id
      WHERE p.account_id=? AND a.status='active' AND p.status='enabled'
        AND json_extract(p.permissions_json,'$.multiUserGroups')=1`, accountId)?.node_id;
  }

  private nodeAvailable(nodeId: string): boolean {
    return Boolean(this.get(`SELECT 1 FROM platform_bot_nodes n JOIN platform_bot_node_catalogs c ON c.node_id=n.node_id
      WHERE n.node_id=? AND n.status='enabled' AND n.approval='approved'
        AND json_extract(c.capabilities_json,'$.multiUserGroups')=1`, nodeId));
  }

  private owner(groupId: string, accountId: string): GroupRow {
    const group = this.group(groupId);
    requirePlatform(group?.owner_account_id === accountId, 'permission/denied');
    return group;
  }

  private checkRevision(group: GroupRow, expectedRevision: number): void {
    requirePlatform(group.revision === expectedRevision, 'revision/conflict');
  }

  private selectedBots(group: GroupRow): string[] {
    return this.all<{ bot_id: string }>(`SELECT bot_id FROM platform_bot_group_bots WHERE group_id=? AND status='active'
      ORDER BY sort_order,bot_id`, group.group_id).map(bot => bot.bot_id);
  }

  private botViews(group: GroupRow): BotGroupBotView[] {
    const available = this.all<{ bot_id: string; display_name: string; avatar: string | null; state: string }>(`
      SELECT r.bot_id,r.display_name,r.avatar,p.state FROM platform_bot_group_bots b
      JOIN platform_bot_registrations r ON r.node_id=? AND r.bot_id=b.bot_id
      JOIN platform_bot_personal_items p ON p.node_id=r.node_id AND p.bot_id=r.bot_id AND p.owner_account_id=b.owner_account_id
      JOIN platform_bot_grants g ON g.node_id=r.node_id AND g.bot_id=r.bot_id AND g.account_id=p.owner_account_id
      WHERE b.group_id=? AND b.owner_account_id=? AND b.status='active' AND r.status='enabled' AND g.status='enabled'
        AND p.state IN ('ready','preparing') ORDER BY b.sort_order,b.bot_id`, group.node_id, group.group_id, group.owner_account_id);
    return available.map(bot => ({ botId: bot.bot_id, displayName: bot.display_name, ...(bot.avatar ? { avatar: bot.avatar } : {}),
      status: 'active', ready: bot.state === 'ready' }));
  }

  private checkedBots(nodeId: string, ownerId: string, botIds: readonly string[]): void {
    const bot = this.store.db.prepare(`SELECT 1 FROM platform_bot_personal_items p
      JOIN platform_bot_registrations r ON r.node_id=p.node_id AND r.bot_id=p.bot_id
      JOIN platform_bot_grants g ON g.node_id=p.node_id AND g.bot_id=p.bot_id AND g.account_id=p.owner_account_id
      WHERE p.node_id=? AND p.bot_id=? AND p.owner_account_id=?
        AND p.state='ready' AND r.status='enabled' AND g.status='enabled'`);
    requirePlatform(botIds.every(botId => bot.get(nodeId, botId, ownerId)), 'permission/denied');
  }

  private policy(group: GroupRow, bots: readonly BotGroupBotView[]): BotSharedGroupPolicy {
    const members: BotSharedGroupMember[] = this.eligibleMembers(group)
      .map(member => ({ accountId: member.account_id, role: member.role,
        displayName: member.display_name, accountEpoch: member.account_epoch, memberEpoch: member.member_epoch }));
    return { groupId: group.group_id, ownerAccountId: group.owner_account_id, title: group.title,
      groupEpoch: group.group_epoch, membershipRevision: group.membership_revision, members, botIds: bots.map(bot => bot.botId) };
  }

  private view(group: GroupRow): BotSharedGroupView {
    const bots = this.botViews(group);
    return { ...this.policy(group, bots), nodeId: group.node_id, revision: group.revision, bots };
  }

  private result(groupId: string): GroupResult {
    const group = this.group(groupId);
    requirePlatform(group, 'authority/unavailable');
    return { group: this.view(group) };
  }

  directory(accountId: string): AppBotGroupsResponse {
    const nodeId = this.accountNode(accountId);
    if (!nodeId) return { schemaVersion: 1, canCreate: false, canJoin: false, groups: [] };
    const memberships = this.membershipGroups(accountId);
    const groups = memberships.filter(group => group.node_id === nodeId && this.accountNode(group.owner_account_id) === nodeId)
      .map(group => this.view(group));
    const room = this.nodeAvailable(nodeId) && memberships.length < BOT_SHARED_GROUP_MAX_PER_ACCOUNT;
    const canCreate = room && Boolean(this.get(`SELECT 1 FROM platform_bot_personal_items p
      JOIN platform_bot_registrations r ON r.node_id=p.node_id AND r.bot_id=p.bot_id
      JOIN platform_bot_grants g ON g.node_id=p.node_id AND g.bot_id=p.bot_id AND g.account_id=p.owner_account_id
      WHERE p.node_id=? AND p.owner_account_id=? AND p.state='ready' AND r.status='enabled' AND g.status='enabled' LIMIT 1`,
    nodeId, accountId)) && this.nodeGroups(nodeId).length < BOT_SHARED_GROUP_MAX_PER_NODE;
    return { schemaVersion: 1, canCreate, canJoin: room, groups };
  }

  private nodeGroups(nodeId: string): GroupRow[] {
    return this.all("SELECT * FROM platform_bot_groups WHERE node_id=? AND status='active' ORDER BY group_id", nodeId);
  }

  policies(nodeId: string, permanentlyRevoked: boolean): BotSharedGroupPolicy[] | undefined {
    if ((!permanentlyRevoked && !this.nodeAvailable(nodeId)) || !this.get(
      'SELECT 1 FROM platform_bot_groups WHERE node_id=? LIMIT 1', nodeId,
    )) return undefined;
    return this.nodeGroups(nodeId).filter(group => this.accountNode(group.owner_account_id) === nodeId)
      .map(group => this.policy(group, this.botViews(group)));
  }

  activeOnNode(nodeId: string): boolean {
    return this.nodeAvailable(nodeId) && Boolean(this.get(`SELECT 1 FROM platform_bot_groups
      WHERE node_id=? AND status='active' LIMIT 1`, nodeId));
  }

  scope(accountId: string, groupId: string) {
    const group = this.group(groupId);
    requirePlatform(group && this.accountNode(accountId) === group.node_id && this.nodeAvailable(group.node_id)
      && this.accountNode(group.owner_account_id) === group.node_id, 'permission/denied');
    const member = this.get<{ member_epoch: number }>("SELECT member_epoch FROM platform_bot_group_members WHERE group_id=? AND account_id=? AND status='active'",
      groupId, accountId);
    requirePlatform(member, 'permission/denied');
    return { nodeId: group.node_id, groupScope: { groupId, groupEpoch: group.group_epoch, memberEpoch: member.member_epoch } };
  }

  mutate(path: GroupPath, accountId: string, registrationId: string, body: unknown, now: number) {
    const checkRegistration = (input: { registrationId: string }) => requirePlatform(input.registrationId === registrationId, 'auth/invalid');
    switch (path) {
      case appBotGroupPaths.create: {
        const input = exact(body, { ...registrationField, nodeId: isBotNodeId, title: isBotSharedGroupTitle, botIds: botSelection });
        checkRegistration(input);
        return this.create(accountId, input, now);
      }
      case appBotGroupPaths.update: {
        const input = exactWithOptional(body, { ...registrationField, ...revisionField }, { title: isBotSharedGroupTitle, botIds: botSelection });
        checkRegistration(input);
        requirePlatform(input.title !== undefined || input.botIds !== undefined);
        return this.update(accountId, input, now);
      }
      case appBotGroupPaths.join: {
        const input = exact(body, { ...registrationField, token: (value): value is string => typeof value === 'string' });
        checkRegistration(input);
        return this.join(accountId, input.token, now);
      }
      case appBotGroupPaths.leave:
      case appBotGroupPaths.dissolve: {
        const input = exact(body, { ...registrationField, ...revisionField });
        checkRegistration(input);
        return path === appBotGroupPaths.leave ? this.leave(accountId, input, now) : this.dissolve(accountId, input, now);
      }
      case appBotGroupPaths.remove: {
        const input = exact(body, { ...registrationField, ...revisionField, accountId: accountCheck });
        checkRegistration(input);
        return this.remove(accountId, input, now);
      }
      case appBotGroupPaths.invites: {
        const { action } = exactWithOptional(body, { ...registrationField, ...groupField, action: inviteAction },
          { expectedRevision: positiveCheck, maxUses: maxUsesCheck, inviteId: isBotSharedGroupInviteId });
        const fields = { ...registrationField, ...groupField };
        if (action === 'list') {
          const input = exact(body, { ...fields, action: literal('list') });
          checkRegistration(input);
          return this.invites(accountId, input.groupId, input, now);
        }
        const mutation = { ...registrationField, ...revisionField };
        const input = action === 'create'
          ? exactWithOptional(body, { ...mutation, action: literal('create') }, { maxUses: maxUsesCheck })
          : exact(body, { ...mutation, action: literal('revoke'), inviteId: isBotSharedGroupInviteId });
        checkRegistration(input);
        return this.invites(accountId, input.groupId, input, now, input.expectedRevision);
      }
    }
  }

  private create(accountId: string, input: { nodeId: string; title: string } & BotIds, now: number): GroupResult {
    requirePlatform(this.accountNode(accountId) === input.nodeId && this.nodeAvailable(input.nodeId), 'permission/denied');
    requirePlatform(this.membershipGroups(accountId).length < BOT_SHARED_GROUP_MAX_PER_ACCOUNT
      && this.nodeGroups(input.nodeId).length < BOT_SHARED_GROUP_MAX_PER_NODE, 'group/limit-exceeded');
    this.checkedBots(input.nodeId, accountId, input.botIds);
    const groupId = platformId('grp_');
    this.run(`INSERT INTO platform_bot_groups(group_id,node_id,owner_account_id,title,status,group_epoch,revision,membership_revision,created_at,updated_at)
      VALUES(?,?,?,?,'active',1,1,1,?,?)`, groupId, input.nodeId, accountId, input.title.trim(), now, now);
    this.run(`INSERT INTO platform_bot_group_members(group_id,account_id,role,status,member_epoch,joined_at,updated_at)
      VALUES(?,?,'owner','active',1,?,?)`, groupId, accountId, now, now);
    this.writeBots(groupId, accountId, input.botIds);
    this.store.audit(now, 'bot.group.create', accountId, groupId);
    this.project(now, input.nodeId, false);
    return this.result(groupId);
  }

  private writeBots(groupId: string, ownerId: string, botIds: readonly string[]): void {
    this.run("UPDATE platform_bot_group_bots SET status='removed' WHERE group_id=? AND status='active'", groupId);
    for (const [position, botId] of botIds.entries()) {
      this.run(`INSERT INTO platform_bot_group_bots(group_id,bot_id,owner_account_id,sort_order,status) VALUES(?,?,?,?,'active')
        ON CONFLICT(group_id,bot_id) DO UPDATE SET sort_order=excluded.sort_order,status='active'`, groupId, botId, ownerId, position);
    }
  }

  private update(accountId: string, input: GroupRevision & { title?: string; botIds?: readonly string[] }, now: number): GroupResult {
    const group = this.owner(input.groupId, accountId);
    requirePlatform(this.accountNode(accountId) === group.node_id, 'permission/denied');
    this.checkRevision(group, input.expectedRevision);
    const botIds = input.botIds;
    const restrictive = botIds !== undefined && this.selectedBots(group).some(botId => !botIds.includes(botId));
    if (botIds) {
      this.checkedBots(group.node_id, accountId, botIds);
      this.writeBots(group.group_id, accountId, botIds);
    }
    this.run('UPDATE platform_bot_groups SET title=?,revision=?,updated_at=? WHERE group_id=?',
      input.title?.trim() ?? group.title, increment(group.revision), now, group.group_id);
    this.store.audit(now, 'bot.group.update', accountId, group.group_id);
    this.project(now, group.node_id, restrictive);
    return this.result(group.group_id);
  }

  private join(accountId: string, token: string, now: number): GroupResult {
    requirePlatform(isBotSharedGroupInviteToken(token), 'group/invite-invalid');
    const invite = this.get<InviteRow>('SELECT * FROM platform_bot_group_invites WHERE token_hash=?', sha256(token));
    const group = invite ? this.group(invite.group_id) : undefined;
    requirePlatform(invite && group && this.inviteStatus(invite, now) === 'active'
      && this.accountNode(group.owner_account_id) === group.node_id && this.nodeAvailable(group.node_id), 'group/invite-invalid');
    requirePlatform(this.accountNode(accountId) === group.node_id, 'group/invite-invalid');
    const previous = this.get<{ status: string; removed_revision: number | null }>(
      'SELECT status,removed_revision FROM platform_bot_group_members WHERE group_id=? AND account_id=?', group.group_id, accountId,
    );
    if (previous?.status === 'active') return this.result(group.group_id);
    // An owner's removal invalidates older invites for this account, even within the same clock tick.
    requirePlatform(invite.issued_revision > (previous?.removed_revision ?? 0), 'group/invite-invalid');
    const activeMembers = this.get<{ count: number }>(`SELECT count(*) AS count FROM platform_bot_group_members
      WHERE group_id=? AND status='active'`, group.group_id);
    requirePlatform(activeMembers && activeMembers.count < BOT_SHARED_GROUP_MAX_MEMBERS
      && this.membershipGroups(accountId).length < BOT_SHARED_GROUP_MAX_PER_ACCOUNT, 'group/limit-exceeded');
    const memberEpoch = this.bumpMembership(group, now);
    this.run(`INSERT INTO platform_bot_group_members(group_id,account_id,role,status,member_epoch,joined_at,updated_at)
      VALUES(?,?,'member','active',?,?,?) ON CONFLICT(group_id,account_id) DO UPDATE SET
      status='active',member_epoch=excluded.member_epoch,joined_at=excluded.joined_at,updated_at=excluded.updated_at`,
    group.group_id, accountId, memberEpoch, now, now);
    this.run(`UPDATE platform_bot_group_invites SET used_count=used_count+1,
      status=CASE WHEN used_count+1=max_uses THEN 'expired' ELSE status END WHERE invite_id=?`, invite.invite_id);
    this.store.audit(now, 'bot.group.join', accountId, group.group_id, invite.invite_id);
    this.project(now, group.node_id, false);
    return this.result(group.group_id);
  }

  private bumpMembership(group: GroupRow, now: number): number {
    const revision = increment(group.membership_revision);
    this.run('UPDATE platform_bot_groups SET revision=?,membership_revision=?,updated_at=? WHERE group_id=?',
      increment(group.revision), revision, now, group.group_id);
    return revision;
  }

  private invalidateGroupPushMember(groupId: string, accountId: string): void {
    this.run(
      `UPDATE platform_bot_group_push_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
       WHERE group_id=? AND shared=1 AND account_id=? AND state<>'invalidated'`,
      groupId, accountId,
    );
    this.run(
      `DELETE FROM platform_bot_group_push_preferences
       WHERE group_id=? AND shared=1 AND registration_id IN (
         SELECT registration_id FROM platform_push_channels WHERE account_id=?
       )`,
      groupId, accountId,
    );
  }

  private invalidateGroupPush(groupId: string): void {
    this.run(
      `UPDATE platform_bot_group_push_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
       WHERE group_id=? AND shared=1 AND state<>'invalidated'`,
      groupId,
    );
    this.run('DELETE FROM platform_bot_group_push_preferences WHERE group_id=? AND shared=1', groupId);
  }

  private invalidateNodeGroupPush(nodeId: string): void {
    this.run(
      `UPDATE platform_bot_group_push_deliveries SET state='invalidated',claim_until=NULL,attempt_id=NULL
       WHERE node_id=? AND state<>'invalidated'`,
      nodeId,
    );
    this.run('DELETE FROM platform_bot_group_push_preferences WHERE node_id=?', nodeId);
  }

  private removeMember(group: GroupRow, memberId: string, actorId: string, event: string, now: number, status: 'left' | 'removed' = 'removed'): void {
    requirePlatform(memberId !== group.owner_account_id, 'group/owner-must-dissolve');
    const removedRevision = status === 'removed' ? increment(group.revision) : null;
    const result = this.run(`UPDATE platform_bot_group_members SET status=?,updated_at=?,removed_revision=coalesce(?,removed_revision)
      WHERE group_id=? AND account_id=? AND status='active'`, status, now, removedRevision, group.group_id, memberId);
    requirePlatform(result.changes === 1, 'permission/denied');
    this.invalidateGroupPushMember(group.group_id, memberId);
    this.onMembershipRevoked?.(group.group_id, [memberId], now);
    this.bumpMembership(group, now);
    this.store.audit(now, event, actorId, group.group_id, memberId);
  }

  private leave(accountId: string, input: GroupRevision, now: number): RetiredResult {
    const group = this.group(input.groupId);
    requirePlatform(group && this.get(`SELECT 1 FROM platform_bot_group_members
      WHERE group_id=? AND account_id=? AND status='active'`, group.group_id, accountId), 'permission/denied');
    requirePlatform(group.owner_account_id !== accountId, 'group/owner-must-dissolve');
    this.checkRevision(group, input.expectedRevision);
    this.removeMember(group, accountId, accountId, 'bot.group.leave', now, 'left');
    this.project(now, group.node_id, true);
    return { groupId: group.group_id, retired: true };
  }

  private remove(accountId: string, input: GroupRevision & { accountId: string }, now: number): GroupResult {
    const group = this.owner(input.groupId, accountId);
    this.checkRevision(group, input.expectedRevision);
    this.removeMember(group, input.accountId, accountId, 'bot.group.member.remove', now);
    this.project(now, group.node_id, true);
    return this.result(group.group_id);
  }

  private retire(group: GroupRow, actorId: string, event: string, now: number, detail?: string): void {
    const activeMembers = this.all<{ account_id: string }>(
      "SELECT account_id FROM platform_bot_group_members WHERE group_id=? AND status='active'",
      group.group_id,
    ).map(row => row.account_id);
    this.run(`UPDATE platform_bot_groups SET status='dissolved',revision=?,membership_revision=?,updated_at=? WHERE group_id=?`,
      increment(group.revision), increment(group.membership_revision), now, group.group_id);
    this.run("UPDATE platform_bot_group_members SET status='removed',updated_at=? WHERE group_id=? AND status='active'", now, group.group_id);
    this.run("UPDATE platform_bot_group_bots SET status='removed' WHERE group_id=? AND status='active'", group.group_id);
    this.run("UPDATE platform_bot_group_invites SET status='revoked' WHERE group_id=? AND status='active'", group.group_id);
    this.invalidateGroupPush(group.group_id);
    if (activeMembers.length > 0) this.onMembershipRevoked?.(group.group_id, activeMembers, now);
    this.store.audit(now, event, actorId, group.group_id, detail);
  }

  private dissolve(accountId: string, input: GroupRevision, now: number): RetiredResult {
    const group = this.owner(input.groupId, accountId);
    this.checkRevision(group, input.expectedRevision);
    this.retire(group, accountId, 'bot.group.dissolve', now);
    this.project(now, group.node_id, true);
    return { groupId: group.group_id, retired: true };
  }

  adminDissolve(accountId: string, body: unknown): RetiredResult {
    const input = exact(body, revisionField);
    return this.store.transaction(now => {
      requirePlatform(this.get("SELECT 1 FROM platform_users WHERE account_id=? AND status='active' AND role='admin'", accountId), 'permission/denied');
      const group = this.group(input.groupId);
      requirePlatform(group, 'resource/not-found');
      this.checkRevision(group, input.expectedRevision);
      this.retire(group, accountId, 'bot.group.admin-dissolve', now);
      this.project(now, group.node_id, true);
      return { groupId: group.group_id, retired: true };
    });
  }

  adminGroups() {
    return this.all<{ groupId: string; nodeId: string; revision: number; memberCount: number; botCount: number }>(`
      SELECT g.group_id AS groupId, g.node_id AS nodeId, g.revision,
        (SELECT count(*) FROM platform_bot_group_members m WHERE m.group_id=g.group_id AND m.status='active') AS memberCount,
        (SELECT count(*) FROM platform_bot_group_bots b WHERE b.group_id=g.group_id AND b.status='active') AS botCount
      FROM platform_bot_groups g WHERE g.status='active' ORDER BY g.node_id,g.group_id`);
  }

  private inviteStatus(invite: InviteRow, now: number): BotSharedGroupInvite['status'] {
    return invite.status === 'active' && invite.expires_at <= now ? 'expired' : invite.status;
  }

  private invites(accountId: string, groupId: string, input: InviteRequest, now: number,
    expectedRevision?: number): BotSharedGroupInvitesResponse {
    const group = this.owner(groupId, accountId);
    this.run(`UPDATE platform_bot_group_invites SET status='expired' WHERE group_id=? AND status='active' AND expires_at<=?`, groupId, now);
    let token: string | undefined;
    let revision = group.revision;
    if (input.action !== 'list') {
      requirePlatform(expectedRevision === revision, 'revision/conflict');
      revision = increment(revision);
      if (input.action === 'create') {
        requirePlatform(this.accountNode(accountId) === group.node_id, 'permission/denied');
        this.run(`DELETE FROM platform_bot_group_invites WHERE invite_id IN (
          SELECT invite_id FROM platform_bot_group_invites WHERE group_id=?
            AND status<>'active'
          ORDER BY expires_at,invite_id LIMIT MAX(0, (SELECT count(*) FROM platform_bot_group_invites WHERE group_id=?) - ?))`,
        groupId, groupId, maxInviteRecords - 1);
        const count = this.get<{ count: number }>('SELECT count(*) AS count FROM platform_bot_group_invites WHERE group_id=?', groupId);
        requirePlatform(count && count.count < maxInviteRecords, 'group/limit-exceeded');
        token = 'bgi_' + randomBytes(32).toString('base64url');
        const inviteId = platformId('bgi_');
        this.run(`INSERT INTO platform_bot_group_invites (invite_id,group_id,token_hash,created_by_account_id,max_uses,expires_at,status,issued_revision,created_at)
          VALUES(?,?,?,?,?,?,'active',?,?)`, inviteId, groupId, sha256(token), accountId, input.maxUses ?? 1,
        now + BOT_SHARED_GROUP_INVITE_TTL_MS, revision, now);
        this.store.audit(now, 'bot.group.invite.create', accountId, groupId, inviteId);
      } else {
        const updated = this.run(`UPDATE platform_bot_group_invites SET status='revoked'
          WHERE group_id=? AND invite_id=? AND status='active' AND expires_at>?`, groupId, input.inviteId, now);
        requirePlatform(updated.changes === 1, 'group/invite-invalid');
        this.store.audit(now, 'bot.group.invite.revoke', accountId, groupId, input.inviteId);
      }
      this.run('UPDATE platform_bot_groups SET revision=?,updated_at=? WHERE group_id=?', revision, now, groupId);
    }
    const invites = this.all<InviteRow>('SELECT * FROM platform_bot_group_invites WHERE group_id=? ORDER BY expires_at DESC,invite_id', groupId)
      .map(invite => ({ inviteId: invite.invite_id, maxUses: invite.max_uses, usedCount: invite.used_count,
        expiresAt: invite.expires_at, status: this.inviteStatus(invite, now) }));
    return { revision, invites, ...(token === undefined ? {} : { token }) };
  }

  reconcileAccount(accountId: string, now: number): string[] {
    const eligibleNode = this.accountNode(accountId);
    const changed = new Set<string>();
    for (const group of this.membershipGroups(accountId)) {
      if (group.node_id === eligibleNode) continue;
      if (group.owner_account_id === accountId) this.retire(group, 'local:bot-group-authority', 'bot.group.owner-revoked', now, accountId);
      else this.removeMember(group, accountId, 'local:bot-group-authority', 'bot.group.member-revoked', now);
      changed.add(group.node_id);
    }
    return [...changed];
  }

  retireNode(nodeId: string, now: number): void {
    for (const group of this.nodeGroups(nodeId)) this.retire(group, 'local:bot-group-authority', 'bot.group.node-revoked', now, nodeId);
    this.invalidateNodeGroupPush(nodeId);
  }

  removeBot(nodeId: string, botId: string, now: number): boolean {
    let changed = false;
    const affected = this.all<GroupRow>(`SELECT g.* FROM platform_bot_group_bots b JOIN platform_bot_groups g ON g.group_id=b.group_id
      WHERE g.node_id=? AND g.status='active' AND b.bot_id=? AND b.status='active'`, nodeId, botId);
    for (const group of affected) {
      this.run("UPDATE platform_bot_group_bots SET status='removed' WHERE group_id=? AND bot_id=?", group.group_id, botId);
      this.run('UPDATE platform_bot_groups SET revision=?,updated_at=? WHERE group_id=?', increment(group.revision), now, group.group_id);
      this.store.audit(now, 'bot.group.bot-revoked', 'local:bot-group-authority', group.group_id, botId);
      changed = true;
    }
    return changed;
  }
}
