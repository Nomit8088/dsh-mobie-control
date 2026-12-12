import { randomBytes } from 'node:crypto';
import {
  isSkillResourceId, platformCanonicalJson as json, skillCanonicalDigest as digest,
  type SkillManifest, type SkillRequestMap, type SkillResponseMap, type SkillSummary, type SkillTarget, type SkillRole,
} from '@dsh-mobile/protocol';
import { PlatformHttpError, requirePlatform } from './platform-common.ts';
import { sqliteAll } from './platform-control-helpers.ts';
import { deliveryBinding, resourceSubject, type SkillActor } from './platform-skill-access.ts';
import { access, manifestDiff, selectItem, type Change, type InstallState, type Item, type Subject } from './platform-skills.ts';
import { PlatformSkillKind } from './platform-skill-kind.ts';
import { lifecycleMethod, lifecycleRole, type LifecycleChange, type LifecycleFacts, type LifecycleMethod } from './platform-skill-lifecycle.ts';

// Endpoints can supply arbitrary token-shaped strings. Never echo an unrecognized one.
const safeInstallErrors = new Set(['digest-mismatch','signature-invalid','dependency-missing','invalid-bundle','unsupported-platform','storage-full','install-failed']);
export type Management = 'list' | 'diff' | 'preview' | 'configure' | 'review' | 'kind' | LifecycleMethod;
type Mutation = SkillRequestMap['preview' | 'configure' | 'review'];
type Lifecycle = SkillRequestMap['rollback' | 'remove' | 'restore' | 'track'];
// Only a fork returns the ID it created. Every other result is bound to the request's own skill.
function result({ skillId, autoScope, local, ...fields }: { skillId: string; revision: number; autoScope?: string; local?: boolean }, method?: string) {
  return method === 'fork' ? { ...fields, skillId } : fields;
}

export class PlatformSkillReview extends PlatformSkillKind {
  private installs(item: SkillSummary, now: number, eligible: Map<string, Set<string>>): SkillSummary['installs'] {
    const rows = sqliteAll<{ scope: string; authority_digest: string; delivery_id: string; desiredReleaseId: string | null; desiredRevision: number;
      desiredVersion: string | null; state: InstallState; error: string | null; appliedReleaseId: string | null; appliedVersion: string | null;
      observedDigest: string | null; appliedRevision: number | null; action: 'install' | 'rollback' | 'remove' }>(this.store, `SELECT d.scope,d.authority_digest,d.delivery_id,d.action,
        d.release_id AS desiredReleaseId,d.revision AS desiredRevision,r.version AS desiredVersion,i.state,i.error,
        i.applied_release_id AS appliedReleaseId,a.version AS appliedVersion,i.observed_digest AS observedDigest,
        (SELECT max(old.revision) FROM platform_skill_deliveries old JOIN platform_skill_operations o
          ON o.skill_id=old.skill_id AND o.method='report' AND json_extract(o.receipt,'$.appliedDeliveryId')=old.delivery_id
          WHERE old.skill_id=d.skill_id AND old.scope=d.scope AND old.release_id=i.applied_release_id) AS appliedRevision
      FROM platform_skill_deliveries d JOIN platform_skill_installs i USING(delivery_id,skill_id)
      LEFT JOIN platform_skill_releases r USING(skill_id,release_id) LEFT JOIN platform_skill_releases a ON a.release_id=i.applied_release_id
      WHERE d.skill_id=? ORDER BY d.scope`,item.skillId);
    const scopes = new Set(item.targets?.map(json));
    return rows.filter(row => scopes.has(row.scope)).map(row => {
      const target: SkillTarget = JSON.parse(row.scope);
      let state: InstallState | 'revoked' | 'conflict' = row.state;
      try {
        // A page often contains many skills on the same target. Resolve its dependency graph once per transaction.
        let active = eligible.get(row.scope);
        if (!active) {
          active = new Set(this.current(target,0,now).map(change => change.payload.deliveryId));
          eligible.set(row.scope,active);
        }
        // A completed removal stays 'removed'. Everything else not currently deliverable is conflict or revoked.
        if (!active.has(row.delivery_id) && row.state !== 'removed') {
          state = digest(deliveryBinding(this.store,target,now)) === row.authority_digest ? 'conflict' : 'revoked';
        }
      } catch (error) {
        if (!(error instanceof PlatformHttpError && error.code === 'permission/denied')) throw error;
        if (row.state !== 'removed') state = 'revoked';
      }
      const { desiredReleaseId, desiredRevision, desiredVersion, appliedReleaseId, appliedVersion, observedDigest, action } = row;
      const appliedRevision = row.state === 'applied' ? desiredRevision : row.appliedRevision;
      return { target, ...(desiredReleaseId && desiredVersion ? { desiredReleaseId, desiredVersion } : {}), desiredRevision, state, action,
        ...(appliedReleaseId && appliedVersion ? { appliedReleaseId, appliedVersion } : {}),
        ...(appliedRevision ? { appliedRevision } : {}), ...(observedDigest ? { observedDigest } : {}),
        ...(state === 'failed' ? { error: row.error && safeInstallErrors.has(row.error) ? row.error : 'install-failed' } : {}) };
    });
  }

  private page(who: Subject, { ownerKind, cursor, limit = 20 }: SkillRequestMap['list'], now: number): SkillResponseMap['list'] {
    const rows = sqliteAll<Item>(this.store, `${selectItem} WHERE (a.role IS NOT NULL OR s.owner_id=? OR (s.owner_kind='builtin' AND ?))
      AND (? IS NULL OR s.owner_kind=?) ORDER BY s.slug, s.owner_kind='personal' DESC, s.skill_id`,
      who.accountId, who.accountId, Number(who.admin), ownerKind ?? null, ownerKind ?? null)
      // The library identity sees only its owner's personal skills.
      .filter(row => !who.library || (row.owner_kind === 'personal' && row.owner_id === who.accountId));
    const token = (row: Item) => digest({ subject: who.subject, ownerKind: ownerKind ?? null, skillId: row.skill_id });
    const start = cursor ? rows.findIndex(row => token(row) === cursor) + 1 : 0;
    requirePlatform(!cursor || start > 0, 'revision/conflict');
    const items: SkillSummary[] = [];
    const eligible = new Map<string, Set<string>>();
    let size = 0;
    for (const row of rows.slice(start,start + limit)) {
      const role = access(who,row);
      requirePlatform(role,'permission/denied');
      const item: SkillSummary = { skillId: row.skill_id, slug: row.slug, name: row.name, description: row.description,
        revision: row.revision, ownerId: row.owner_id, ownerKind: row.owner_kind, publishMode: row.publish_mode, role,
        ...(row.current_release_id ? { currentReleaseId: row.current_release_id } : {}),
        ...(row.upstream_id && row.base_release_id ? { upstreamId: row.upstream_id, baseReleaseId: row.base_release_id } : {}) };
      if (item.currentReleaseId) {
        const release = this.store.db.prepare('SELECT version FROM platform_skill_releases WHERE skill_id=? AND release_id=?').get(item.skillId,item.currentReleaseId);
        requirePlatform(release);
        item.currentVersion = String(release.version);
      }
      if (role === 'maintain') {
        item.grants = sqliteAll<{ subjectId: string; role: SkillRole; allowFork: number }>(this.store,
          'SELECT subject_id AS subjectId,role,allow_fork AS allowFork FROM platform_skill_access WHERE skill_id=? ORDER BY subject_id',item.skillId)
          .map(grant => ({ ...grant, allowFork: !!grant.allowFork }));
      }
      item.targets = (JSON.parse(row.targets) as SkillTarget[]).filter(target => role === 'maintain' || target.accountId === who.accountId);
      item.installs = item.targets.length ? this.installs(item,now,eligible) : [];
      if (row.retired_revision) item.retiredRevision = row.retired_revision;
      item.canFork = row.owner_id !== who.accountId && !!row.current_release_id && !row.retired_revision
        && (row.allow_fork === 1 || (row.owner_kind === 'builtin' && who.admin));
      if (role === 'maintain') {
        item.releases = sqliteAll<{ releaseId: string; version: string; createdAt: number }>(this.store, `SELECT release_id AS releaseId,version,
          created_at AS createdAt FROM platform_skill_releases WHERE skill_id=? ORDER BY created_at DESC,rowid DESC LIMIT 20`, row.skill_id).map(r => ({ ...r }));
      }
      if (row.upstream_id) {
        const modified = this.modified(row), upstream = this.upstreamOf(who,row);
        if (!upstream) item.upstream = { state: 'unavailable', modified };
        else {
          const version = String(this.store.db.prepare('SELECT version FROM platform_skill_releases WHERE release_id=?').get(upstream.current_release_id)?.version);
          const releaseId = upstream.current_release_id!;
          item.upstream = { releaseId, version, modified, state: releaseId === row.base_release_id ? 'current'
            : releaseId === row.ignored_upstream_release_id ? 'ignored' : 'available' };
        }
      }
      // Removal history: retirements for every reader, local uninstalls for maintainers or the target's account.
      item.removals = sqliteAll<{ mode: 'local' | 'retire'; scope: string | null; revision: number; removedAt: number; restoredAt: number | null;
        restoreRevision: number | null }>(this.store, `SELECT mode,scope,revision,removed_at AS removedAt,restored_at AS restoredAt,
          restore_revision AS restoreRevision FROM platform_skill_removals WHERE skill_id=? ORDER BY removed_at DESC,rowid DESC LIMIT 50`, row.skill_id)
        .flatMap(({ scope, restoredAt, restoreRevision, ...record }) => {
          const target = scope ? JSON.parse(scope) as SkillTarget : undefined;
          if (target && role !== 'maintain' && target.accountId !== who.accountId) return [];
          return [{ ...record, ...(target ? { target } : {}), ...(restoredAt ? { restoredAt, restoreRevision: restoreRevision! } : {}) }];
        }).slice(0,20);
      if (role !== 'use') {
        item.candidates = sqliteAll<{ candidateId: string; state: 'pending' | 'conflict'; version: string; base: string | null }>(this.store,
          `SELECT candidate_id AS candidateId,state,json_extract(manifest,'$.version') AS version,base_release_id AS base
           FROM platform_skill_candidates WHERE skill_id=? AND state IN ('pending','conflict') AND (? OR author_id=?)
           ORDER BY rowid DESC LIMIT 50`,row.skill_id,Number(role === 'maintain'),who.accountId)
          .map(({ base, ...fields }) => base ? { ...fields, baseReleaseId: base } : fields);
      }
      size += Buffer.byteLength(json(item));
      // Never split a configuration across pages or silently drop grants on the next save.
      if (size > 60_000 && items.length) break;
      items.push(item);
    }
    const end = start + items.length;
    return { items, ...(end < rows.length ? { nextCursor: token(rows[end-1]!) } : {}) };
  }

  private compare(who: Subject, { skillId, fromId, toId }: SkillRequestMap['diff']) {
    const owner = this.item(who,skillId), role = access(who,owner);
    const read = (id: string): SkillManifest => {
      // A fork may compare its base with the upstream's current release while the upstream stays visible to it.
      if (owner.upstream_id && isSkillResourceId(id,'release') && !this.store.db.prepare('SELECT 1 FROM platform_skill_releases WHERE skill_id=? AND release_id=?').get(skillId,id)) {
        const upstream = this.upstreamOf(who,owner);
        requirePlatform(upstream && (id === owner.base_release_id || id === upstream.current_release_id),'permission/denied');
        return this.releaseManifest(id);
      }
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

  /** Lifecycle requests map to one confirmed change, a preview of it, or a fork that needs no confirmation. */
  private lifecycleInput(method: Management | 'status', input: object):
    { kind: 'fork' } | { kind: 'preview' | 'commit'; change: LifecycleChange; confirmationId?: string } | undefined {
    if (method === 'fork') return { kind: 'fork' };
    if (method === 'preview' && 'change' in input && 'action' in input && lifecycleMethod(String(input.action))) {
      const { operationId, expectedRevision, action, change } = input as SkillRequestMap['preview'];
      return { kind: 'preview', change: { operationId, expectedRevision, action, ...change } as LifecycleChange };
    }
    if (method === 'rollback' || method === 'remove' || method === 'restore' || method === 'track') {
      const { confirmationId, ...fields } = input as Lifecycle;
      return { kind: 'commit', confirmationId, change: { ...fields, action: method } as LifecycleChange };
    }
  }

  protected async manage(actor: SkillActor | { hostId: string; keyFingerprint: string; library: true }, method: Management | 'status',
    input: SkillRequestMap[Management | 'status'], reauthenticate: () => void) {
    const transact = <T>(fn: (who: Subject, now: number) => T) => this.store.transaction(now => {
      reauthenticate();
      return fn('hostId' in actor ? this.librarySubject(actor,now) : resourceSubject(this.store,actor,now),now);
    });
    if (method === 'kind' || (method === 'preview' && 'action' in input && input.action === 'kind')) {
      return this.kindChange(transact,method as 'preview' | 'kind',input as SkillRequestMap['preview' | 'kind']);
    }
    // Local uninstall receipts are readable by the target's own account. All other receipts need maintenance.
    const role = (receipt: { local?: boolean }): SkillRole => receipt.local ? 'use' : 'maintain';
    if ('method' in input) return transact(who => {
      const { operationId, method } = input;
      const old = this.operation(who.subject,method,operationId);
      if (!old) return { state: 'unknown' };
      const stored = JSON.parse(old.receipt);
      this.item(who,old.skill_id,role(stored));
      return { state: 'succeeded', receipt: { operationId, method, parameterDigest: old.parameter_digest, result: result(stored,method) } };
    });
    if ('fromId' in input) return transact(who => this.compare(who,input));
    if (!('operationId' in input)) return transact((who,now) => this.page(who,input,now));
    const lookup = (who: Subject) => {
      const old = this.operation(who.subject,method,input.operationId);
      if (!old) return;
      const stored = JSON.parse(old.receipt);
      this.item(who,old.skill_id,role(stored));
      requirePlatform(old.parameter_digest === digest(input),'operation/conflict');
      return result(stored,method);
    };
    const life = this.lifecycleInput(method, input);
    if (life) {
      const facts = (who: Subject, now: number): LifecycleFacts => life.kind === 'fork'
        ? this.forkFacts(who, input as SkillRequestMap['fork'], now) : this.lifecycle(who, life.change, now);
      const local = life.kind !== 'fork' && lifecycleRole(life.change) === 'use';
      const confirmation = (who: Subject, facts: LifecycleFacts, now: number) => life.kind !== 'commit' ? undefined
        : this.store.db.prepare(`SELECT 1 FROM platform_skill_confirmations WHERE confirmation_id=? AND subject=? AND skill_id=?
          AND change_digest=? AND expires_at>? AND consumed_at IS NULL`).get(life.confirmationId!,who.subject,facts.skillId,facts.changeDigest,now);
      const prepared = transact((who,now) => {
        const previous = lookup(who);
        if (previous) return { previous };
        const current = facts(who,now);
        if (life.kind === 'commit') requirePlatform(confirmation(who,current,now),'permission/denied');
        return { changeDigest: current.changeDigest, artifacts: current.artifacts, subject: who.subject };
      });
      if (prepared.previous) return prepared.previous;
      const checks: (() => void)[] = [];
      for (const artifact of prepared.artifacts) checks.push((await this.files.inspect(artifact)).recheck);
      return transact((who,now) => {
        requirePlatform(prepared.subject === who.subject,'permission/denied');
        const previous = lookup(who);
        if (previous) return previous;
        for (const check of checks) check();
        const current = facts(who,now);
        requirePlatform(current.changeDigest === prepared.changeDigest,'revision/conflict');
        const receipt = this.record(who.subject,method,input,now,() => {
          const marker = local ? { local: true } : {};
          if (life.kind === 'preview') {
            const confirmationId = `confirmation_${randomBytes(16).toString('hex')}`, expiresAt = now + 300_000;
            this.store.db.prepare('INSERT INTO platform_skill_confirmations VALUES (?,?,?,?,?,NULL)')
              .run(confirmationId,who.subject,current.skillId,current.changeDigest,expiresAt);
            return { skillId: current.skillId, revision: life.change.expectedRevision, diff: current.diff, confirmationId,
              changeDigest: current.changeDigest, expiresAt, ...marker };
          }
          if (life.kind === 'commit') {
            requirePlatform(this.store.db.prepare(`UPDATE platform_skill_confirmations SET consumed_at=? WHERE confirmation_id=? AND subject=?
              AND skill_id=? AND change_digest=? AND expires_at>? AND consumed_at IS NULL`)
              .run(now,life.confirmationId!,who.subject,current.skillId,current.changeDigest,now).changes === 1,'permission/denied');
          }
          return { ...current.commit(), ...marker };
        }, key => this.item(who,key,'use'));
        for (const check of checks) check();
        return result(receipt,method);
      });
    }
    const mutation = input as Mutation;
    const prepared = transact((who,now) => {
      const previous = lookup(who);
      if (previous) return { previous };
      const change = this.change(mutation);
      const facts = this.prepare(who,change,now);
      if ('changeDigest' in mutation) {
        requirePlatform(mutation.confirmationId && mutation.changeDigest === facts.changeDigest && this.store.db.prepare(`SELECT 1
          FROM platform_skill_confirmations WHERE confirmation_id=? AND subject=? AND skill_id=? AND change_digest=?
          AND expires_at>? AND consumed_at IS NULL`).get(mutation.confirmationId,who.subject,change.skillId,mutation.changeDigest,now),'permission/denied');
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
        if ('change' in mutation) return this.issueConfirmation(who,change,now);
        requirePlatform(mutation.confirmationId,'permission/denied');
        const saved = this.apply(who,{ ...change, confirmationId: mutation.confirmationId, changeDigest: mutation.changeDigest },now);
        return change.action === 'configure' && change.publishMode === 'auto' ? { ...saved, autoScope: facts.autoScope } : saved;
      }, key => this.item(who,key,'maintain'));
      for (const check of checks) check();
      return result(receipt);
    });
  }
}
