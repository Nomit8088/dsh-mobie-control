import { isSkillTarget, platformCanonicalJson, type SkillTarget } from '@dsh-mobile/protocol';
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
  return { ...row, grantEpoch: Number(row.grantEpoch), policyRevision: Number(row.policyRevision), expiresAt: Number(row.expiresAt) };
}
