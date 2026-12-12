import { randomBytes } from 'node:crypto';
import {
  platformCanonicalJson as json, skillCanonicalDigest as digest,
  type SkillDiff, type SkillManifest, type SkillRemoval, type SkillRequestMap, type SkillRole, type SkillTarget, type SkillTrack,
} from '@dsh-mobile/protocol';
import { requirePlatform } from './platform-common.ts';
import { increment, sqliteAll, sqliteGet } from './platform-control-helpers.ts';
import { deliveryBinding } from './platform-skill-access.ts';
import type { ArtifactFacts } from './platform-skill-files.ts';
import { manifestDiff, PlatformSkills, type Item, type Subject } from './platform-skills.ts';

type Edit = { operationId: string; expectedRevision: number };
export type LifecycleChange = Edit & (
  { action: 'rollback'; skillId: string; releaseId: string }
  | ({ action: 'remove' | 'restore' } & SkillRemoval)
  | ({ action: 'track' } & SkillTrack));
export type LifecycleMethod = 'fork' | 'rollback' | 'remove' | 'restore' | 'track';
type Receipt = { skillId: string; revision: number; [key: string]: unknown };
/** Everything a confirmation binds. `commit` re-runs nothing: callers recompute facts and compare digests first. */
export interface LifecycleFacts {
  skillId: string; changeDigest: string; diff: SkillDiff; artifacts: ArtifactFacts[];
  commit(): Receipt;
}
type ReleaseRow = ArtifactFacts & { manifest: string; version: string; release_id: string };
const removalId = () => `removal_${randomBytes(16).toString('hex')}`;

export function lifecycleMethod(action: string): action is 'rollback' | 'remove' | 'restore' | 'track' {
  return action === 'rollback' || action === 'remove' || action === 'restore' || action === 'track';
}

/** Minimum role for a lifecycle change. Only the target's own account may uninstall or restore it locally. */
export function lifecycleRole(change: Pick<LifecycleChange, 'action'> & { mode?: string }): SkillRole {
  return (change.action === 'remove' || change.action === 'restore') && change.mode === 'local' ? 'use' : 'maintain';
}

/**
 * Rollback, local uninstall, retirement, restore and upstream tracking. Each change has a server-side digest over
 * every fact it depends on, so a confirmation cannot be replayed after the skill, targets or authority moved on.
 */
export class PlatformSkillLifecycle extends PlatformSkills {
  private release(skillId: string, releaseId: string) {
    const row = sqliteGet<ReleaseRow>(this.store, `SELECT c.manifest,r.version,r.release_id,r.manifest_digest,r.bundle_digest,r.tree_digest,r.bytes
      FROM platform_skill_releases r JOIN platform_skill_candidates c USING(candidate_id,skill_id) WHERE r.skill_id=? AND r.release_id=?`,skillId,releaseId);
    requirePlatform(row, 'revision/conflict');
    return row;
  }

  /** Install slots of this skill with the scope of their current delivery. */
  private slots(skillId: string) {
    return sqliteAll<{ slot: string; scope: string; state: string; action: string; delivery_id: string }>(this.store,
      `SELECT i.slot,d.scope,i.state,d.action,i.delivery_id FROM platform_skill_installs i JOIN platform_skill_deliveries d USING(delivery_id,skill_id)
       WHERE i.skill_id=? ORDER BY d.scope`, skillId);
  }

  private removal(skillId: string, mode: 'local' | 'retire', scope: string | null) {
    return sqliteGet<{ removal_id: string; revision: number }>(this.store, `SELECT removal_id,revision FROM platform_skill_removals
      WHERE skill_id=? AND mode=? AND scope IS ? AND restored_at IS NULL`, skillId, mode, scope);
  }

  /** The caller's own scopes on one endpoint, from desired targets and from existing installs. */
  private ownScopes(who: Subject, item: Item, targetId: string) {
    const scopes = new Set<string>();
    for (const target of JSON.parse(item.targets) as SkillTarget[]) if (target.targetId === targetId && target.accountId === who.accountId) scopes.add(json(target));
    for (const { scope } of this.slots(item.skill_id)) {
      const target: SkillTarget = JSON.parse(scope);
      if (target.targetId === targetId && target.accountId === who.accountId) scopes.add(scope);
    }
    return [...scopes].sort();
  }

  private bump(item: Item) {
    const revision = increment(item.revision);
    this.store.db.prepare('UPDATE platform_skills SET revision=? WHERE skill_id=?').run(revision, item.skill_id);
    return revision;
  }

  private authorities(targets: SkillTarget[], now: number) {
    return targets.map(target => deliveryBinding(this.store, target, now));
  }

  /** Desired targets that may receive an install now: not locally uninstalled. */
  private reachable(item: Item) {
    const removed = new Set(this.localRemovals(item.skill_id));
    return (JSON.parse(item.targets) as SkillTarget[]).filter(target => !removed.has(json(target)));
  }

  /**
   * Targets of a rollback or restore. Library: all of the owner's eligible computers plus the recorded node targets, with
   * unauthorized ones kept as null authorities. `record` stores the full set, `targets` excludes local uninstalls.
   */
  private redistribution(who: Subject, item: Item, now: number) {
    if (!this.libraryOwned(who, item)) {
      const targets = this.reachable(item);
      return { library: false, record: null, targets, authorities: this.authorities(targets, now) };
    }
    const record = this.libraryTargets(item, now), removed = new Set(this.localRemovals(item.skill_id));
    const targets = record.filter(target => !removed.has(json(target)));
    return { library: true, record, targets, authorities: this.bindings(targets, now, true) };
  }

  private redistribute(item: Item, plan: ReturnType<PlatformSkillLifecycle['redistribution']>, releaseId: string, now: number,
    action: 'install' | 'rollback' = 'install') {
    if (!plan.library) return this.distribute(item, releaseId, plan.targets, plan.authorities, now, [], action);
    this.store.db.prepare('UPDATE platform_skills SET targets=? WHERE skill_id=?').run(json(plan.record), item.skill_id);
    this.distributeLibrary(item, releaseId, plan.targets, plan.authorities, now, [], action);
  }

  forkFacts(who: Subject, request: SkillRequestMap['fork'], now: number): LifecycleFacts {
    const fork = this.forkCopy(who, request, now);
    return { skillId: fork.skillId, changeDigest: digest(request), diff: { files: [], scopeChanges: [] }, artifacts: fork.artifacts, commit: fork.commit };
  }

  lifecycle(who: Subject, change: LifecycleChange, now: number): LifecycleFacts {
    const item = this.item(who, change.skillId, lifecycleRole(change));
    requirePlatform(item.revision === change.expectedRevision, 'revision/conflict');
    const removals = this.localRemovals(item.skill_id);
    const base = { skillId: item.skill_id, action: change.action, expectedRevision: change.expectedRevision, current: item.current_release_id,
      retired: item.retired_revision, targets: item.targets, removals,
      slots: this.slots(item.skill_id).map(slot => [slot.slot, slot.scope, slot.state, slot.action, slot.delivery_id]) };
    switch (change.action) {
      case 'rollback': return this.rollback(who, item, change, base, now);
      case 'track': return this.track(who, item, change, base, now);
      default: return change.mode === 'local' ? this.local(who, item, change, base, now) : this.retire(who, item, change, base, now);
    }
  }

  private rollback(who: Subject, item: Item, change: Extract<LifecycleChange, { action: 'rollback' }>, base: object, now: number): LifecycleFacts {
    // A retired skill must be restored first. Rollback never re-enables a withdrawn skill.
    requirePlatform(item.retired_revision === null && item.current_release_id && item.current_release_id !== change.releaseId, 'revision/conflict');
    const target = this.release(item.skill_id, change.releaseId);
    const manifest: SkillManifest = JSON.parse(target.manifest);
    const dependencies = this.checkDependencies(who, item.skill_id, manifest);
    const plan = this.redistribution(who, item, now), { targets, authorities } = plan;
    const diff = manifestDiff(this.releaseManifest(item.current_release_id!), manifest);
    diff.targets = targets;
    if (dependencies.length) diff.dependencies = dependencies.map(d => ({ skillId: d.skill_id, releaseId: d.release_id, revision: d.revision }));
    const selection = dependencies.map(d => [d.skill_id, d.revision, d.release_id, d.manifest_digest, d.bundle_digest, d.tree_digest, d.bytes]);
    return { skillId: item.skill_id, diff, artifacts: [target, ...dependencies],
      changeDigest: digest({ ...base, releaseId: target.release_id, manifest: target.manifest_digest, bundle: target.bundle_digest, authorities, selection }),
      commit: () => {
        const revision = this.bump(item);
        this.store.db.prepare('UPDATE platform_skills SET current_release_id=?,name=?,description=? WHERE skill_id=?')
          .run(change.releaseId, manifest.name, manifest.description, item.skill_id);
        this.store.db.prepare(`UPDATE platform_skill_candidates SET state='conflict' WHERE skill_id=? AND state='pending'`).run(item.skill_id);
        // Every target gets a new, higher delivery revision. An old delivery of the same release never resumes.
        this.redistribute(item, plan, change.releaseId, now, 'rollback');
        return { skillId: item.skill_id, revision };
      } };
  }

  private local(who: Subject, item: Item, change: Extract<LifecycleChange, { action: 'remove' | 'restore'; mode: 'local' }>, base: object, now: number): LifecycleFacts {
    const scopes = this.ownScopes(who, item, change.targetId);
    const active = scopes.filter(scope => this.removal(item.skill_id, 'local', scope));
    const restoring = change.action === 'restore';
    const affected = restoring ? active : scopes.filter(scope => !active.includes(scope));
    // Restoring a local uninstall cannot bypass a retirement.
    requirePlatform(affected.length && (!restoring || item.retired_revision === null), 'revision/conflict');
    const targets = affected.map(scope => JSON.parse(scope) as SkillTarget);
    const desired = new Set((JSON.parse(item.targets) as SkillTarget[]).map(t => json(t)));
    const reinstall = restoring && item.current_release_id ? targets.filter(t => desired.has(json(t))) : [];
    const authorities = this.authorities(reinstall, now);
    return { skillId: item.skill_id, artifacts: [], diff: { files: [], scopeChanges: ['targets'], targets },
      changeDigest: digest({ ...base, mode: 'local', affected, authorities }),
      commit: () => {
        const revision = this.bump(item), actor = digest(who.subject);
        for (const scope of affected) {
          if (restoring) {
            this.store.db.prepare(`UPDATE platform_skill_removals SET restored_at=?,restore_revision=?,restore_actor=?
              WHERE skill_id=? AND mode='local' AND scope=? AND restored_at IS NULL`).run(now, revision, actor, item.skill_id, scope);
          } else {
            this.store.db.prepare(`INSERT INTO platform_skill_removals(removal_id,skill_id,mode,scope,revision,actor,removed_at) VALUES (?,?,'local',?,?,?,?)`)
              .run(removalId(), item.skill_id, scope, revision, actor, now);
            this.removeFrom(item, JSON.parse(scope), now);
          }
        }
        if (reinstall.length) this.distribute(item, item.current_release_id!, reinstall, authorities, now);
        this.store.audit(now, restoring ? 'skill.restoreLocal' : 'skill.uninstall', actor, item.skill_id);
        return { skillId: item.skill_id, revision, state: restoring ? 'restored' : 'uninstalled' };
      } };
  }

  private retire(who: Subject, item: Item, change: Extract<LifecycleChange, { action: 'remove' | 'restore'; mode: 'retire' }>, base: object, now: number): LifecycleFacts {
    const restoring = change.action === 'restore';
    requirePlatform(restoring ? item.retired_revision !== null : item.retired_revision === null, 'revision/conflict');
    const removing = this.slots(item.skill_id).filter(slot => slot.action !== 'remove');
    const plan = restoring && item.current_release_id ? this.redistribution(who, item, now) : null;
    const reinstall = plan?.targets ?? [], authorities = plan?.authorities ?? [];
    const targets = restoring ? reinstall : removing.map(slot => JSON.parse(slot.scope) as SkillTarget);
    return { skillId: item.skill_id, artifacts: [], diff: { files: [], scopeChanges: ['targets'], targets },
      changeDigest: digest({ ...base, mode: 'retire', removing: removing.map(slot => slot.delivery_id), authorities }),
      commit: () => {
        const revision = this.bump(item), actor = digest(who.subject);
        if (restoring) {
          this.store.db.prepare(`UPDATE platform_skill_removals SET restored_at=?,restore_revision=?,restore_actor=?
            WHERE skill_id=? AND mode='retire' AND restored_at IS NULL`).run(now, revision, actor, item.skill_id);
          this.store.db.prepare('UPDATE platform_skills SET retired_revision=NULL WHERE skill_id=?').run(item.skill_id);
          if (plan && reinstall.length) this.redistribute(item, plan, item.current_release_id!, now);
        } else {
          this.store.db.prepare('UPDATE platform_skills SET retired_revision=? WHERE skill_id=?').run(revision, item.skill_id);
          this.store.db.prepare(`INSERT INTO platform_skill_removals(removal_id,skill_id,mode,scope,revision,actor,removed_at) VALUES (?,?,'retire',NULL,?,?,?)`)
            .run(removalId(), item.skill_id, revision, actor, now);
          for (const slot of removing) this.removeFrom(item, JSON.parse(slot.scope), now);
        }
        this.store.audit(now, restoring ? 'skill.restoreRetired' : 'skill.retire', actor, item.skill_id);
        return { skillId: item.skill_id, revision, state: restoring ? 'restored' : 'retired' };
      } };
  }

  /** Current upstream state for a fork, or undefined when the caller can no longer see the upstream. */
  protected upstreamOf(who: Subject, item: Item): Item | undefined {
    if (!item.upstream_id) return;
    try {
      const upstream = this.forkView(who, item.upstream_id);
      return upstream.retired_revision === null && upstream.current_release_id ? upstream : undefined;
    } catch { return; }
  }

  /** Same rule as forking: visible and fork-allowed, owned, or builtin for an administrator. */
  protected forkView(who: Subject, skillId: string) {
    const item = this.item(who, skillId);
    requirePlatform(item.allow_fork === 1 || item.owner_id === who.accountId || (item.owner_kind === 'builtin' && who.admin), 'permission/denied');
    return item;
  }

  /** True when the fork's current tree differs from the upstream release it is based on. */
  protected modified(item: Item) {
    if (!item.base_release_id || !item.current_release_id) return false;
    const row = this.store.db.prepare(`SELECT (SELECT tree_digest FROM platform_skill_releases WHERE release_id=?)
      <> (SELECT tree_digest FROM platform_skill_releases WHERE release_id=?) AS changed`).get(item.base_release_id, item.current_release_id);
    return !!row?.changed;
  }

  private track(who: Subject, item: Item, change: Extract<LifecycleChange, { action: 'track' }>, base: object, now: number): LifecycleFacts {
    requirePlatform(item.upstream_id && item.base_release_id && item.current_release_id && item.retired_revision === null, 'revision/conflict');
    // Upstream access is re-checked here. A revoked upstream yields no difference and no content.
    const upstream = this.forkView(who, item.upstream_id);
    requirePlatform(upstream.retired_revision === null && upstream.current_release_id === change.upstreamReleaseId
      && change.upstreamReleaseId !== item.base_release_id
      && (change.decision === 'adopt' || change.upstreamReleaseId !== item.ignored_upstream_release_id), 'revision/conflict');
    const next = this.release(upstream.skill_id, change.upstreamReleaseId);
    const baseManifest = this.releaseManifest(item.base_release_id), upstreamManifest: SkillManifest = JSON.parse(next.manifest);
    const current = this.releaseManifest(item.current_release_id);
    const modified = this.modified(item);
    const fastForward = change.decision === 'adopt' && !modified;
    const targets = fastForward ? this.reachable(item) : [], authorities = this.authorities(targets, now);
    const dependencies = fastForward ? this.checkDependencies(who, item.skill_id, upstreamManifest) : [];
    const diff: SkillDiff = fastForward ? { ...manifestDiff(current, upstreamManifest), targets } : { files: [], scopeChanges: [] };
    diff.threeWay = { baseId: item.base_release_id, theirsId: change.upstreamReleaseId, oursId: item.current_release_id,
      theirs: manifestDiff(baseManifest, upstreamManifest).files, ours: manifestDiff(baseManifest, current).files };
    return { skillId: item.skill_id, diff, artifacts: fastForward ? [next, ...dependencies] : [],
      changeDigest: digest({ ...base, upstream: upstream.skill_id, upstreamRevision: upstream.revision, upstreamReleaseId: next.release_id,
        manifest: next.manifest_digest, decision: change.decision, modified, ignored: item.ignored_upstream_release_id, base: item.base_release_id,
        authorities, selection: dependencies.map(d => [d.skill_id, d.revision, d.release_id]) }),
      commit: () => {
        const revision = this.bump(item);
        if (change.decision === 'ignore') {
          this.store.db.prepare('UPDATE platform_skills SET ignored_upstream_release_id=? WHERE skill_id=?').run(next.release_id, item.skill_id);
          return { skillId: item.skill_id, revision, state: 'ignored' };
        }
        this.store.db.prepare('UPDATE platform_skills SET base_release_id=?,ignored_upstream_release_id=NULL WHERE skill_id=?')
          .run(next.release_id, item.skill_id);
        if (!fastForward) return { skillId: item.skill_id, revision, state: 'adopted' };
        // Unmodified copy: reuse the exact upstream artifact as a new release of the fork, then distribute it.
        const releaseId = this.copyRelease(who, item.skill_id, next.release_id, next, now);
        this.distribute(item, releaseId, targets, authorities, now);
        return { skillId: item.skill_id, revision, state: 'adopted', releaseId };
      } };
  }
}
