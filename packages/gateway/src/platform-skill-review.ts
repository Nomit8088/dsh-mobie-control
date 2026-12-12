import {
  isSkillResourceId, platformCanonicalJson as json, skillCanonicalDigest as digest,
  type SkillManifest, type SkillRequestMap, type SkillResponseMap, type SkillSummary,
} from '@dsh-mobile/protocol';
import { requirePlatform } from './platform-common.ts';
import { sqliteAll } from './platform-control-helpers.ts';
import { resourceSubject, type SkillActor } from './platform-skill-access.ts';
import { access, manifestDiff, PlatformSkills, selectItem, type Change, type Item, type Subject } from './platform-skills.ts';

export type Management = 'list' | 'diff' | 'preview' | 'configure' | 'review';
type Mutation = SkillRequestMap['preview' | 'configure' | 'review'];
function result({ skillId, autoScope, ...fields }: { skillId: string; revision: number; autoScope?: string }) { return fields; }

export class PlatformSkillReview extends PlatformSkills {
  private page(who: Subject, { ownerKind, cursor, limit = 20 }: SkillRequestMap['list']): SkillResponseMap['list'] {
    const rows = sqliteAll<Item>(this.store, `${selectItem} WHERE (a.role IS NOT NULL OR s.owner_id=? OR (s.owner_kind='builtin' AND ?))
      AND (? IS NULL OR s.owner_kind=?) ORDER BY s.slug, s.owner_kind='personal' DESC, s.skill_id`,
      who.accountId, who.accountId, Number(who.admin), ownerKind ?? null, ownerKind ?? null);
    const token = (row: Item) => digest({ subject: who.subject, ownerKind: ownerKind ?? null, skillId: row.skill_id });
    const start = cursor ? rows.findIndex(row => token(row) === cursor) + 1 : 0;
    requirePlatform(!cursor || start > 0, 'revision/conflict');
    const items: SkillSummary[] = [];
    let size = 0;
    for (const row of rows.slice(start,start + limit)) {
      const role = access(who,row);
      requirePlatform(role,'permission/denied');
      const item: SkillSummary = { skillId: row.skill_id, slug: row.slug, name: row.name, description: row.description,
        revision: row.revision, ownerId: row.owner_id, ownerKind: row.owner_kind, publishMode: row.publish_mode, role,
        ...(row.current_release_id ? { currentReleaseId: row.current_release_id } : {}),
        ...(row.upstream_id && row.base_release_id ? { upstreamId: row.upstream_id, baseReleaseId: row.base_release_id } : {}) };
      if (role !== 'use') {
        item.candidates = sqliteAll<{ candidateId: string; state: 'pending' | 'conflict'; version: string; base: string | null }>(this.store,
          `SELECT candidate_id AS candidateId,state,json_extract(manifest,'$.version') AS version,base_release_id AS base
           FROM platform_skill_candidates WHERE skill_id=? AND state IN ('pending','conflict') AND (? OR author_id=?)
           ORDER BY rowid DESC LIMIT 50`,row.skill_id,Number(role === 'maintain'),who.accountId)
          .map(({ base, ...fields }) => base ? { ...fields, baseReleaseId: base } : fields);
      }
      size += Buffer.byteLength(json(item));
      if (size > 60_000) break;
      items.push(item);
    }
    const end = start + items.length;
    return { items, ...(end < rows.length ? { nextCursor: token(rows[end-1]!) } : {}) };
  }

  private compare(who: Subject, { skillId, fromId, toId }: SkillRequestMap['diff']) {
    const role = access(who,this.item(who,skillId));
    const read = (id: string): SkillManifest => {
      const row = isSkillResourceId(id,'release') ? this.store.db.prepare(`SELECT manifest FROM platform_skill_candidates
        JOIN platform_skill_releases USING(skill_id,candidate_id) WHERE skill_id=? AND release_id=?`).get(skillId,id)
        : this.store.db.prepare(`SELECT manifest FROM platform_skill_candidates WHERE skill_id=? AND candidate_id=?
          AND (? OR (? AND author_id=?))`).get(skillId,id,Number(role === 'maintain'),Number(role === 'suggest'),who.accountId);
      requirePlatform(row,'permission/denied');
      return JSON.parse(String(row.manifest));
    };
    return manifestDiff(read(fromId),read(toId));
  }

  private change(input: Mutation): Change {
    const { operationId, expectedRevision } = input;
    const action = 'action' in input ? input.action : 'configure';
    const value = 'change' in input ? input.change : input;
    if ('grants' in value) {
      const { skillId, grants, targets, publishMode } = value;
      return { operationId, expectedRevision, action: 'configure', skillId, grants, targets, publishMode };
    }
    requirePlatform('candidateId' in value && (action === 'publish' || action === 'reject'));
    const row = this.store.db.prepare('SELECT skill_id FROM platform_skill_candidates WHERE candidate_id=?').get(value.candidateId);
    requirePlatform(row,'permission/denied');
    return { operationId, expectedRevision, action, candidateId: value.candidateId, skillId: String(row.skill_id) };
  }

  protected async manage(actor: SkillActor, method: Management | 'status', input: SkillRequestMap[Management | 'status'], reauthenticate: () => void) {
    const transact = <T>(fn: (who: Subject, now: number) => T) => this.store.transaction(now => {
      reauthenticate();
      return fn(resourceSubject(this.store,actor,now),now);
    });
    if ('method' in input) return transact(who => {
      const { operationId, method } = input;
      const old = this.operation(who.subject,method,operationId);
      if (!old) return { state: 'unknown' };
      this.item(who,old.skill_id,'maintain');
      return { state: 'succeeded', receipt: { operationId, method, parameterDigest: old.parameter_digest, result: result(JSON.parse(old.receipt)) } };
    });
    if ('fromId' in input) return transact(who => this.compare(who,input));
    if (!('operationId' in input)) return transact(who => this.page(who,input));
    const lookup = (who: Subject) => {
      const old = this.operation(who.subject,method,input.operationId);
      if (!old) return;
      this.item(who,old.skill_id,'maintain');
      requirePlatform(old.parameter_digest === digest(input),'operation/conflict');
      return result(JSON.parse(old.receipt));
    };
    const prepared = transact((who,now) => {
      const previous = lookup(who);
      if (previous) return { previous };
      const change = this.change(input);
      const facts = this.prepare(who,change,now);
      if ('changeDigest' in input) {
        requirePlatform(input.confirmationId && input.changeDigest === facts.changeDigest && this.store.db.prepare(`SELECT 1
          FROM platform_skill_confirmations WHERE confirmation_id=? AND subject=? AND skill_id=? AND change_digest=?
          AND expires_at>? AND consumed_at IS NULL`).get(input.confirmationId,who.subject,change.skillId,input.changeDigest,now),'permission/denied');
      }
      return { change, facts, subject: who.subject };
    });
    if (prepared.previous) return prepared.previous;
    const { change, facts, subject } = prepared;
    const checks: (() => void)[] = [];
    for (const artifact of facts.artifacts) checks.push((await this.files.inspect(artifact)).recheck);
    return transact((who,now) => {
      requirePlatform(subject === who.subject,'permission/denied');
      const previous = lookup(who);
      if (previous) return previous;
      for (const check of checks) check();
      requirePlatform(this.prepare(who,change,now).changeDigest === facts.changeDigest,'revision/conflict');
      const receipt = this.record(subject,method,input,now,() => {
        if ('change' in input) return this.issueConfirmation(who,change,now);
        requirePlatform(input.confirmationId,'permission/denied');
        const saved = this.apply(who,{ ...change, confirmationId: input.confirmationId, changeDigest: input.changeDigest },now);
        return change.action === 'configure' && change.publishMode === 'auto' ? { ...saved, autoScope: facts.autoScope } : saved;
      }, key => this.item(who,key,'maintain'));
      for (const check of checks) check();
      return result(receipt);
    });
  }
}
