import { isSkillTarget, parseBotNodePolicySnapshot, parseHostPolicySnapshot, platformCanonicalJson, type SkillTarget } from '@dsh-mobile/protocol';
import { requirePlatform } from './platform-common.ts';
import { sqliteGet, type ControlStore } from './platform-control-helpers.ts';

/** Supplied by the authenticated session, never taken from the resource request. */
export type SkillActor = { accountId: string; loginSessionId: string; registrationId?: string; deviceId?: string; deviceKeyFingerprint?: string };
export function skillSubject(store: ControlStore, actor: SkillActor, now: number) {
  const login = sqliteGet<{ role: string; client_type: string; account_epoch: number; device_key_fingerprint: string | null }>(store,
    `SELECT role,client_type,account_epoch,device_key_fingerprint FROM platform_login_sessions JOIN platform_users USING(account_id)
     WHERE account_id=? AND login_session_id=? AND status='active' AND revoked_at IS NULL AND access_expires_at>? AND absolute_expires_at>?`,
    actor.accountId, actor.loginSessionId, now, now);
  requirePlatform(login, 'permission/denied');
  const { accountId, loginSessionId, deviceId, registrationId, deviceKeyFingerprint } = actor;
  const identity = { accountId, loginSessionId, epoch: login.account_epoch };
  if (login.client_type === 'web') {
    requirePlatform(!deviceId && !registrationId && !deviceKeyFingerprint, 'permission/denied');
    return { accountId, admin: login.role === 'admin', subject: platformCanonicalJson(identity) };
  }
  requirePlatform(deviceId && registrationId && deviceKeyFingerprint && login.device_key_fingerprint === deviceKeyFingerprint, 'permission/denied');
  const phone = store.db.prepare(`SELECT json_extract(entity,'$.registrationEpoch') AS epoch FROM platform_control_phones
    WHERE registration_id=? AND account_id=? AND device_id=? AND status='enabled' AND json_extract(entity,'$.approval')='approved'
      AND json_extract(entity,'$.status')='enabled' AND json_extract(entity,'$.deviceKeyFingerprint')=?`)
    .get(registrationId, accountId, deviceId, deviceKeyFingerprint);
  requirePlatform(phone?.epoch, 'permission/denied');
  return { accountId, admin: false, subject: platformCanonicalJson({ ...identity, registrationId, deviceId, deviceEpoch: phone.epoch }) };
}

export function resourceSubject(store: ControlStore, actor: SkillActor, now: number) {
  const who = skillSubject(store, actor, now);
  return { ...who, subject: platformCanonicalJson({ resources: who.subject }) };
}

/** Distribution does not confer a dispatch lease or permission to execute a connector. */
export function skillAuthority(store: ControlStore, target: SkillTarget, now: number) {
  requirePlatform(isSkillTarget(target));
  const { targetId, accountId } = target;
  const row = target.targetKind === 'host' ? store.db.prepare(`SELECT a.account_epoch AS accountEpoch,
    json_extract(h.entity,'$.hostEpoch') AS endpointEpoch, json_extract(m.entity,'$.membershipEpoch') AS grantEpoch,
    json_extract(h.entity,'$.appliedRevision') AS policyRevision, json_extract(h.entity,'$.policyExpiresAt') AS expiresAt
    FROM platform_fixed_claims f JOIN platform_control_hosts h USING(host_id) JOIN platform_users a ON a.account_id=f.owner_id
    JOIN platform_control_members m ON m.host_id=h.host_id AND m.account_id=f.owner_id
    WHERE h.host_id=? AND f.owner_id=? AND a.status='active' AND json_extract(h.entity,'$.status')='enabled'
      AND json_extract(h.entity,'$.approval')='approved' AND json_extract(h.entity,'$.mode')='exclusive'
      AND json_extract(h.entity,'$.exclusiveOwnerAccountId')=a.account_id AND json_type(h.entity,'$.pendingModeOperationId')='null'
      AND json_extract(h.entity,'$.desiredRevision')=json_extract(h.entity,'$.appliedRevision') AND json_extract(m.entity,'$.status')='enabled'`)
    .get(targetId, accountId) : store.db.prepare(`SELECT a.account_epoch AS accountEpoch,n.node_epoch AS endpointEpoch,
      g.grant_epoch AS grantEpoch,n.applied_revision AS policyRevision,n.policy_expires_at AS expiresAt,
      p.revision AS accountRevision,i.revision AS botRevision
    FROM platform_bot_grants g JOIN platform_bot_nodes n USING(node_id) JOIN platform_users a USING(account_id)
    JOIN platform_bot_account_policies p USING(node_id,account_id) JOIN platform_bot_registrations r USING(node_id,bot_id)
    JOIN platform_bot_personal_items i USING(node_id,bot_id)
    WHERE g.node_id=? AND g.account_id=? AND g.bot_id=? AND i.owner_account_id=g.account_id AND i.state='ready'
      AND g.status='enabled' AND a.status='active' AND p.status='enabled' AND r.status='enabled'
      AND n.approval='approved' AND n.status='enabled' AND n.applied_revision=n.desired_revision`).get(targetId,accountId,target.botId);
  requirePlatform(row && Object.values(row).every(x => typeof x === 'number' && Number.isSafeInteger(x) && x > 0)
    && Number(row.expiresAt) > now, 'permission/denied');
  return { ...row, endpointEpoch: Number(row.endpointEpoch), grantEpoch: Number(row.grantEpoch), policyRevision: Number(row.policyRevision), expiresAt: Number(row.expiresAt) };
}

// Keep the v22 upload subject stable. Release approvals additionally pin the recipient key.
export function deliveryAuthority(store: ControlStore, target: SkillTarget, now: number) {
  const endpoint = target.targetKind === 'host'
    ? store.db.prepare("SELECT json_extract(entity,'$.hostKeyFingerprint') AS fingerprint FROM platform_control_hosts WHERE host_id=?").get(target.targetId)
    : store.db.prepare('SELECT key_fingerprint AS fingerprint FROM platform_bot_nodes WHERE node_id=?').get(target.targetId);
  return { ...skillAuthority(store,target,now), fingerprint: endpoint?.fingerprint ?? null };
}

/**
 * Stable part of an authority. Routine policy renewal changes `policyRevision` and `expiresAt` but must not
 * revoke installed skills. Each permit still binds the live revision and expiry.
 */
export function deliveryBinding(store: ControlStore, target: SkillTarget, now: number) {
  const { policyRevision, expiresAt, ...binding } = deliveryAuthority(store,target,now);
  return binding;
}

export type SkillEndpoint = { hostId: string; keyFingerprint: string } | { nodeId: string; keyFingerprint: string };

/** Compare current database grants with what the authenticated endpoint actually applied. */
export function skillProjection(store: ControlStore, actor: SkillEndpoint, now: number) {
  if ('hostId' in actor) {
    const row = store.db.prepare(`SELECT f.domain_id,f.owner_id,p.body FROM platform_control_hosts h
      JOIN platform_fixed_claims f USING(host_id) JOIN platform_control_policies p USING(host_id)
      WHERE h.host_id=? AND json_extract(h.entity,'$.hostKeyFingerprint')=? AND p.revision=json_extract(h.entity,'$.appliedRevision')`)
      .get(actor.hostId,actor.keyFingerprint);
    const policy = row && parseHostPolicySnapshot(JSON.parse(String(row.body)));
    const target = { targetKind: 'host' as const, targetId: actor.hostId, accountId: String(row?.owner_id) };
    requirePlatform(policy && policy.hostId === actor.hostId && policy.fixedOwnerDomainId === row?.domain_id
      && policy.hostStatus === 'enabled' && policy.hostApproval === 'approved' && policy.mode === 'exclusive'
      && policy.exclusiveOwnerAccountId === target.accountId && policy.expiresAt > now,'permission/denied');
    const member = policy.members.find(m => m.accountId === target.accountId);
    const live = skillAuthority(store,target,now);
    requirePlatform(policy.hostEpoch === live.endpointEpoch && policy.policyRevision === live.policyRevision && policy.expiresAt === live.expiresAt
      && member?.status === 'enabled' && member.membershipEpoch === live.grantEpoch,'permission/denied');
    return { kind: 'host' as const, id: actor.hostId, allows: (scope: SkillTarget) => platformCanonicalJson(scope) === platformCanonicalJson(target) };
  }
  const row = store.db.prepare(`SELECT n.node_epoch,n.applied_revision,n.policy_expires_at,p.body FROM platform_bot_nodes n
    JOIN platform_bot_node_policies p USING(node_id) WHERE n.node_id=? AND n.key_fingerprint=? AND n.status='enabled'
    AND n.approval='approved' AND n.desired_revision=n.applied_revision AND p.revision=n.applied_revision AND n.policy_expires_at>?`)
    .get(actor.nodeId,actor.keyFingerprint,now);
  const policy = row && parseBotNodePolicySnapshot(JSON.parse(String(row.body)));
  requirePlatform(policy && policy.nodeId === actor.nodeId && policy.nodeEpoch === row?.node_epoch && policy.policyRevision === row?.applied_revision
    && policy.nodeStatus === 'enabled' && policy.nodeApproval === 'approved' && policy.expiresAt === row?.policy_expires_at,'permission/denied');
  return { kind: 'node' as const, id: actor.nodeId, allows: (target: SkillTarget) => {
    if (target.targetKind !== 'node' || target.targetId !== actor.nodeId) return false;
    const account = policy.accountPolicies.find(a => a.accountId === target.accountId);
    const bot = policy.bots.find(b => b.botId === target.botId);
    const grant = policy.grants.find(g => g.accountId === target.accountId && g.botId === target.botId);
    if (account?.status !== 'enabled' || bot?.status !== 'enabled' || grant?.status !== 'enabled') return false;
    return !!store.db.prepare(`SELECT 1 FROM platform_bot_grants g JOIN platform_bot_account_policies p USING(node_id,account_id)
      JOIN platform_bot_registrations r USING(node_id,bot_id) WHERE g.node_id=? AND g.account_id=? AND g.bot_id=?
      AND g.grant_epoch=? AND p.revision=? AND r.definition_revision=?`).get(actor.nodeId,target.accountId,target.botId,
      grant.grantEpoch,account.policyRevision,bot.definitionRevision);
  } };
}
