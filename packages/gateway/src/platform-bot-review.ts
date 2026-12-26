import {
  BOT_LOCAL_REVIEW_TTL_MS, PLATFORM_CLOCK_TOLERANCE_MS, botCanonicalJson,
  parseBotLocalReviewSettings, parseBotLocalReviewStatus, parseBotLocalReviewUpdate,
  type BotLocalReviewDetails, type BotLocalReviewReceipt, type BotLocalReviewSettings,
  type BotNodePolicySnapshot,
} from '@dsh-mobile/protocol';
import { requirePlatform } from './platform-common.ts';
import { increment } from './platform-control-helpers.ts';
import type { PlatformStore } from './platform-store.ts';

type Session = {
  registered_at: number; minimum_revision: number; phase: 'unconfirmed' | 'supported' | 'sampled'; last_control_at: number | null;
};
type Sample = { sampled_at: number; received_at: number; body_json: string };
type Settings = { revision: number; enabled: number; reviewer_key: string | null; account_ids_json: string };

/** Called inside the same authority transaction as the node catalog, policy and outbox. */
export class PlatformBotReview {
  private readonly store: PlatformStore;

  constructor(store: PlatformStore) { this.store = store; }

  private session(nodeId: string): Session | undefined {
    return this.store.db.prepare('SELECT * FROM platform_bot_review_sessions WHERE node_id=?').get(nodeId) as Session | undefined;
  }

  // Re-registration may be a downgrade. Wait for a proven catalog before sending any extension again.
  registered(nodeId: string, now: number): void {
    this.store.db.prepare(`UPDATE platform_bot_review_sessions SET registered_at=?, phase='unconfirmed', last_control_at=NULL
      WHERE node_id=?`).run(now, nodeId);
  }

  catalog(nodeId: string, supported: boolean, desiredRevision: number, challengeAt: number): boolean {
    const session = this.session(nodeId);
    requirePlatform(!session || challengeAt >= session.registered_at, 'revision/conflict');
    if (!supported) {
      if (session) {
        this.store.db.prepare(`UPDATE platform_bot_review_sessions SET minimum_revision=?, phase='unconfirmed', last_control_at=NULL
          WHERE node_id=?`).run(increment(desiredRevision), nodeId);
      }
      return false;
    }
    if (session && session.phase !== 'unconfirmed') return false;
    this.store.db.prepare(`INSERT INTO platform_bot_review_sessions(node_id,registered_at,minimum_revision,phase)
      VALUES(?,0,?,'supported') ON CONFLICT(node_id) DO UPDATE SET phase='supported'`).run(nodeId, increment(desiredRevision));
    return true;
  }

  control(nodeId: string, now: number): void {
    this.store.db.prepare(`UPDATE platform_bot_review_sessions SET last_control_at=? WHERE node_id=? AND phase<>'unconfirmed'`)
      .run(now, nodeId);
  }

  private sample(nodeId: string, epoch: number): Sample | undefined {
    return this.store.db.prepare('SELECT * FROM platform_bot_review_observations WHERE node_id=? AND node_epoch=?')
      .get(nodeId, epoch) as Sample | undefined;
  }

  report(nodeId: string, epoch: number, body: unknown, now: number, challengeAt: number): BotLocalReviewReceipt {
    const status = parseBotLocalReviewStatus(body);
    requirePlatform(status);
    const session = this.session(nodeId);
    requirePlatform(session && session.phase !== 'unconfirmed' && session.registered_at <= challengeAt && status.nodeEpoch === epoch,
      'permission/denied');
    const previous = this.sample(nodeId, epoch);
    const encoded = botCanonicalJson(status);
    if (previous && status.sampledAt <= previous.sampled_at) {
      requirePlatform(status.sampledAt === previous.sampled_at && previous.body_json === encoded, 'revision/conflict');
      return { accepted: true, receivedAt: previous.received_at };
    }
    requirePlatform(status.sampledAt <= now + PLATFORM_CLOCK_TOLERANCE_MS && now - status.sampledAt < BOT_LOCAL_REVIEW_TTL_MS);
    for (const model of status.models) {
      const known = this.store.db.prepare('SELECT * FROM platform_bot_review_keys WHERE reviewer_key=?').get(model.key);
      if (known) requirePlatform(known.node_id === nodeId && known.engine === status.engine && known.version === model.version);
      else this.store.db.prepare('INSERT INTO platform_bot_review_keys(reviewer_key,node_id,engine,version) VALUES(?,?,?,?)')
        .run(model.key, nodeId, status.engine, model.version);
    }
    this.store.db.prepare(`INSERT INTO platform_bot_review_observations(node_id,node_epoch,sampled_at,received_at,body_json)
      VALUES(?,?,?,?,?) ON CONFLICT(node_id) DO UPDATE SET node_epoch=excluded.node_epoch, sampled_at=excluded.sampled_at,
        received_at=excluded.received_at, body_json=excluded.body_json`).run(nodeId, epoch, status.sampledAt, now, encoded);
    this.store.db.prepare("UPDATE platform_bot_review_sessions SET phase='sampled' WHERE node_id=?").run(nodeId);
    return { accepted: true, receivedAt: now };
  }

  private settings(nodeId: string): BotLocalReviewSettings {
    const row = this.store.db.prepare('SELECT * FROM platform_bot_review_settings WHERE node_id=?').get(nodeId) as Settings | undefined;
    if (!row) return { revision: 0, enabled: false, reviewerKey: null, accountIds: [] };
    const parsed = parseBotLocalReviewSettings({ revision: row.revision, enabled: row.enabled === 1,
      reviewerKey: row.reviewer_key, accountIds: JSON.parse(row.account_ids_json) });
    requirePlatform(parsed, 'authority/unavailable');
    return parsed;
  }

  private persist(nodeId: string, next: BotLocalReviewSettings, now: number, actor = 'local:bot-review-authority'): BotLocalReviewSettings {
    const settings = { ...next, revision: increment(next.revision) };
    requirePlatform(parseBotLocalReviewSettings(settings));
    this.store.db.prepare(`INSERT INTO platform_bot_review_settings(node_id,revision,enabled,reviewer_key,account_ids_json,updated_at)
      VALUES(?,?,?,?,?,?) ON CONFLICT(node_id) DO UPDATE SET revision=excluded.revision, enabled=excluded.enabled,
        reviewer_key=excluded.reviewer_key, account_ids_json=excluded.account_ids_json, updated_at=excluded.updated_at`)
      .run(nodeId, settings.revision, Number(settings.enabled), settings.reviewerKey, botCanonicalJson(settings.accountIds), now);
    this.store.audit(now, 'bot.node.review.set', actor, nodeId, botCanonicalJson(settings));
    return settings;
  }

  private eligible(nodeId: string): BotLocalReviewDetails['eligibleAccounts'] {
    return this.store.db.prepare(`SELECT u.account_id AS accountId, u.username FROM platform_bot_account_policies p
      JOIN platform_users u ON u.account_id=p.account_id JOIN platform_bot_nodes n ON n.node_id=p.node_id
      JOIN platform_bot_node_catalogs c ON c.node_id=p.node_id
      WHERE p.node_id=? AND p.status='enabled' AND u.role='admin' AND u.status='active'
        AND n.status='enabled' AND n.approval='approved' AND json_type(c.capabilities_json,'$.computer')='true'
        AND json_type(p.permissions_json,'$.computer')='true' ORDER BY u.account_id`).all(nodeId) as { accountId: string; username: string }[];
  }

  resetEpoch(nodeId: string, now: number): boolean {
    this.store.db.prepare('DELETE FROM platform_bot_review_observations WHERE node_id=?').run(nodeId);
    this.store.db.prepare('UPDATE platform_bot_review_sessions SET last_control_at=NULL WHERE node_id=?').run(nodeId);
    const settings = this.settings(nodeId);
    if (!settings.reviewerKey && !settings.accountIds.length) return false;
    this.persist(nodeId, { ...settings, accountIds: [], enabled: false, reviewerKey: null }, now);
    return true;
  }

  project(nodeId: string, supported: boolean, now: number): BotLocalReviewSettings | undefined {
    const session = this.session(nodeId);
    if (!session) return undefined;
    let settings = this.settings(nodeId);
    if (settings.accountIds.length) {
      const eligible = new Set(this.eligible(nodeId).map(a => a.accountId));
      const accountIds = settings.accountIds.filter(id => eligible.has(id));
      const enabled = settings.enabled && supported && accountIds.length > 0;
      if (enabled !== settings.enabled || accountIds.length !== settings.accountIds.length) {
        settings = this.persist(nodeId, { ...settings, accountIds, enabled }, now);
      }
    }
    return supported && session.phase !== 'unconfirmed' ? settings : undefined;
  }

  compatible(nodeId: string, snapshot: BotNodePolicySnapshot, epoch: number): boolean {
    const session = this.session(nodeId);
    if (!session || session.phase === 'unconfirmed' || snapshot.policyRevision < session.minimum_revision || snapshot.nodeEpoch !== epoch) return false;
    if (!snapshot.localReview?.accountIds.length) return true;
    // Leave ordered on/off transitions intact, but don't sign a grant that has since been revoked.
    const eligible = new Set(this.eligible(nodeId).map(a => a.accountId));
    const granted = new Set(this.settings(nodeId).accountIds);
    return snapshot.localReview.accountIds.every(id => granted.has(id) && eligible.has(id));
  }

  details(nodeId: string, epoch: number, now: number, context: Pick<BotLocalReviewDetails,
    'nodeEnabled' | 'contact' | 'desiredRevision' | 'appliedRevision'>, applied: BotNodePolicySnapshot | null, pending: boolean): BotLocalReviewDetails {
    const session = this.session(nodeId);
    const supported = !!session && session.phase !== 'unconfirmed';
    const sample = session?.phase === 'sampled' ? this.sample(nodeId, epoch) : undefined;
    const observation = sample ? parseBotLocalReviewStatus(JSON.parse(sample.body_json)) : null;
    requirePlatform(!sample || (observation?.nodeEpoch === epoch && observation.sampledAt === sample.sampled_at), 'authority/unavailable');
    const remainingMs = sample ? Math.max(0, Math.min(sample.received_at, sample.sampled_at) + BOT_LOCAL_REVIEW_TTL_MS - now) : 0;
    const appliedReviewRevision = applied?.nodeEpoch === epoch ? applied.localReview?.revision ?? null : null;
    const policyCurrent = supported && context.nodeEnabled && !pending && appliedReviewRevision !== null
      && session.last_control_at !== null && now - session.last_control_at < BOT_LOCAL_REVIEW_TTL_MS
      && !!applied && applied.expiresAt > now && applied.policyRevision >= session.minimum_revision;
    return { ...context, supported, policyCurrent, appliedReviewRevision, settings: this.settings(nodeId),
      eligibleAccounts: this.eligible(nodeId), observation, receivedAt: sample?.received_at ?? null, fresh: remainingMs > 0, remainingMs };
  }

  update(nodeId: string, actor: string, body: unknown, view: BotLocalReviewDetails, now: number) {
    const input = parseBotLocalReviewUpdate(body);
    requirePlatform(input);
    const prev = view.settings;
    requirePlatform(input.expectedRevision === prev.revision, 'revision/conflict');
    const accountIds = [...input.accountIds].sort();
    const reviewerKey = input.reviewerKey;
    requirePlatform(!input.enabled || accountIds.length > 0 || prev.enabled);
    const enabled = input.enabled && accountIds.length > 0;
    const next = { revision: prev.revision, enabled, reviewerKey, accountIds };
    if (botCanonicalJson(next) === botCanonicalJson(prev)) return null;
    const eligible = new Set(view.eligibleAccounts.map(a => a.accountId));
    const before = new Set(prev.accountIds);
    const after = new Set(accountIds);
    const adding = accountIds.some(id => !before.has(id));
    const removing = prev.accountIds.some(id => !after.has(id));
    const switching = reviewerKey !== prev.reviewerKey;
    requirePlatform(accountIds.every(id => eligible.has(id)), 'permission/denied');
    if (!enabled) {
      requirePlatform(!adding, 'permission/denied');
      requirePlatform(!switching || reviewerKey === null);
    } else if (!prev.enabled || adding || switching) {
      requirePlatform(view.nodeEnabled && view.supported && view.contact === 'online' && view.fresh && view.observation?.state === 'ready',
        'bot/personal-unavailable');
      requirePlatform(view.observation.models.some(model => model.key === reviewerKey && model.ready));
    }
    return { settings: this.persist(nodeId, next, now, actor), restrictive: removing || !enabled || (switching && prev.reviewerKey !== null) };
  }
}
