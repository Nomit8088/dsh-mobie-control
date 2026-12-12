import { randomBytes } from 'node:crypto';
import {
  isSkillDigest, isSkillManifest, isSkillNew, isSkillReport, isSkillRequest, isSkillResourceId,
  matchesSkillReport, resolveSkillDependencies, platformCanonicalJson as json, platformInteger, skillCanonicalDigest as digest,
  type SkillDiff, type SkillDelivery, type SkillGrant, type SkillManifest, type SkillNew, type SkillOwnerKind, type SkillReport,
  type SkillRequestMap, type SkillResourceKind, type SkillRole, type SkillTarget,
} from '@dsh-mobile/protocol';
import { requirePlatform } from './platform-common.ts';
import { increment, sqliteAll, sqliteGet, type ControlStore } from './platform-control-helpers.ts';
import { skillAuthority, skillSubject, type SkillActor } from './platform-skill-access.ts';
import type { PlatformSigning } from './platform-signing.ts';

export type Subject = ReturnType<typeof skillSubject>;
type Edit = { operationId: string; expectedRevision: number };
type Candidate = Edit & { skillId: string; baseReleaseId?: string; manifest: SkillManifest; bundleDigest: string; treeDigest: string; bytes: number };
type Change = Edit & { skillId: string } & ({ action: 'publish' | 'reject'; candidateId: string }
  | ({ action: 'configure' } & Omit<SkillRequestMap['configure'], 'changeDigest' | 'confirmationId'>));
type Item = { skill_id: string; slug: string; name: string; description: string; owner_kind: SkillOwnerKind; owner_id: string;
  upstream_id: string | null; base_release_id: string | null; current_release_id: string | null; revision: number; targets: string;
  publish_mode: 'auto' | 'confirm'; role: SkillRole | null; allow_fork: number | null };
type CandidateRow = { candidate_id: string; manifest: string; manifest_digest: string; bundle_digest: string; tree_digest: string;
  bytes: number; base_release_id: string | null; state: string };
type Receipt = { skillId: string; revision: number };
function manifestDiff(before: SkillManifest | null, after: SkillManifest): SkillDiff {
  const original = new Map(before?.files.map(file => [file.path,file.digest]));
  const files: SkillDiff['files'] = [];
  for (const entry of after.files) {
    if (original.get(entry.path) !== entry.digest) files.push({ path: entry.path, change: original.has(entry.path) ? 'modified' : 'added' });
    original.delete(entry.path);
  }
  for (const path of original.keys()) files.push({ path, change: 'removed' });
  const scopeChanges: SkillDiff['scopeChanges'] = [];
  if (files.some(file => file.path.startsWith('scripts/'))) scopeChanges.push('scripts');
  if (json(before?.requiresSkills ?? []) !== json(after.requiresSkills) || json(before?.requiredConnectors ?? []) !== json(after.requiredConnectors)) scopeChanges.push('dependencies');
  if (json(before?.resources ?? []) !== json(after.resources)) scopeChanges.push('resources');
  if (json(before?.executors ?? []) !== json(after.executors) || before?.modelInvocable !== after.modelInvocable
    || json(before?.platforms ?? []) !== json(after.platforms)) scopeChanges.push('executors');
  return { files, scopeChanges };
}
type Operation = { skill_id: string; parameter_digest: string; receipt: string };
const id = (kind: SkillResourceKind) => `${kind}_${randomBytes(16).toString('hex')}`;
const selectItem = `SELECT s.*,a.role,a.allow_fork FROM platform_skills s LEFT JOIN platform_skill_access a
  ON a.skill_id=s.skill_id AND a.subject_id=?`;
function access(who: Subject, item: Item): SkillRole | null {
  if (item.owner_kind === 'builtin') return who.admin ? 'maintain' : item.role;
  return item.owner_id === who.accountId ? 'maintain' : item.role;
}

/** Internal metadata boundary. Callers supply authenticated identities and verified package facts, never package bytes. */
export class PlatformSkills {
  protected readonly store: ControlStore;
  private readonly signing: PlatformSigning;
  constructor(store: ControlStore, signing: PlatformSigning) { this.store = store; this.signing = signing; }

  protected item(who: Subject, skillId: string, minimum: SkillRole = 'use') {
    const row = sqliteGet<Item>(this.store, `${selectItem} WHERE s.skill_id=?`, who.accountId, skillId);
    const role = row && access(who, row);
    requirePlatform(row && role && (minimum === 'use' || role === 'maintain' || role === minimum), 'permission/denied');
    return row;
  }

  list(actor: SkillActor) {
    return this.store.transaction(now => {
      const who = skillSubject(this.store, actor, now);
      return sqliteAll<Item>(this.store, `${selectItem} WHERE a.role IS NOT NULL OR s.owner_id=? OR (s.owner_kind='builtin' AND ?)
        ORDER BY s.slug, s.owner_kind='personal' DESC, s.skill_id`, who.accountId, who.accountId, Number(who.admin))
        .map(row => ({ skillId: row.skill_id, slug: row.slug, name: row.name, description: row.description, ownerKind: row.owner_kind,
          ownerId: row.owner_id, revision: row.revision, role: access(who,row), releaseId: row.current_release_id }));
    });
  }

  protected operation(subject: string, method: string, operationId: string) {
    requirePlatform(isSkillResourceId(operationId, 'operation'));
    return sqliteGet<Operation>(this.store, 'SELECT * FROM platform_skill_operations WHERE subject=? AND method=? AND operation_id=?', subject,method,operationId);
  }

  status(actor: SkillActor, method: string, operationId: string): Receipt | null {
    return this.store.transaction(now => {
      const who = skillSubject(this.store, actor, now);
      const previous = this.operation(who.subject, method, operationId);
      if (!previous) return null;
      this.checkReceipt(who, method, previous.skill_id);
      return JSON.parse(previous.receipt);
    });
  }

  private checkReceipt(who: Subject, method: string, skillId: string) {
    const row = this.item(who, skillId, method === 'candidate' ? 'suggest' : 'maintain');
    if (method === 'fork' && row.upstream_id) this.forkSource(who, row.upstream_id);
  }

  private forkSource(who: Subject, skillId: string) {
    const item = this.item(who, skillId);
    requirePlatform(item.allow_fork === 1 || item.owner_id === who.accountId || (item.owner_kind === 'builtin' && who.admin), 'permission/denied');
    return item;
  }

  private record<T extends Receipt>(subject: string, method: string, request: { operationId: string }, now: number, run: () => T, check: (skillId: string) => void): T {
    const previous = this.operation(subject, method, request.operationId);
    const hash = digest(request);
    if (previous) {
      check(previous.skill_id);
      requirePlatform(previous.parameter_digest === hash, 'operation/conflict');
      return JSON.parse(previous.receipt);
    }
    const receipt = run();
    this.store.db.prepare('INSERT INTO platform_skill_operations VALUES (?,?,?,?,?,?,?)')
      .run(subject,method,request.operationId,hash,receipt.skillId,json(receipt),now);
    this.store.audit(now, `skill.${method}`, digest(subject), receipt.skillId);
    return receipt;
  }

  private write<T extends Receipt>(actor: SkillActor, method: string, request: Edit, run: (who: Subject, now: number) => T) {
    return this.store.transaction(now => {
      const who = skillSubject(this.store, actor, now);
      requirePlatform(platformInteger(request.expectedRevision));
      return this.record(who.subject, method, request, now, () => run(who, now), key => this.checkReceipt(who, method, key));
    });
  }

  protected insert(input: SkillNew, upstreamId?: string, baseReleaseId?: string) {
    const { slug, name, description, ownerKind, ownerId } = input;
    const skillId = id('skill');
    const result = this.store.db.prepare(`INSERT INTO platform_skills(skill_id,slug,name,description,owner_kind,owner_id,upstream_id,base_release_id,revision)
      VALUES (?,?,?,?,?,?,?,?,1) ON CONFLICT(owner_kind,owner_id,slug) DO NOTHING`)
      .run(skillId,slug,name,description,ownerKind,ownerId,upstreamId ?? null,baseReleaseId ?? null);
    requirePlatform(result.changes === 1, 'revision/conflict');
    return { skillId, revision: 1, ...(upstreamId ? { upstreamId, baseReleaseId } : {}) };
  }

  create(actor: SkillActor, request: Edit & { newSkill: SkillNew }) {
    return this.write(actor, 'create', request, who => {
      const input = request.newSkill;
      requirePlatform(isSkillNew(input) && request.expectedRevision === 0 && input.targets.length === 0);
      requirePlatform(input.ownerKind === 'builtin' ? who.admin : input.ownerId === who.accountId, 'permission/denied');
      return this.insert(input);
    });
  }

  fork(actor: SkillActor, request: SkillRequestMap['fork']) {
    return this.write(actor, 'fork', request, who => {
      requirePlatform(isSkillRequest('app','fork',request));
      const item = this.forkSource(who,request.skillId);
      requirePlatform(item.revision === request.expectedRevision && this.store.db.prepare('SELECT 1 FROM platform_skill_releases WHERE skill_id=? AND release_id=?')
        .get(item.skill_id,request.releaseId), 'revision/conflict');
      return this.insert({ ownerKind: 'personal', ownerId: who.accountId, targets: [], slug: item.slug, name: item.name, description: item.description },item.skill_id,request.releaseId);
    });
  }

  candidate(actor: SkillActor, request: Candidate) {
    return this.write(actor, 'candidate', request, who => this.insertCandidate(who, request));
  }

  protected insertCandidate(who: Subject, request: Candidate) {
    const item = this.item(who,request.skillId,'suggest');
    const { manifest, baseReleaseId, bundleDigest, treeDigest, bytes } = request;
    requirePlatform(isSkillManifest(manifest) && manifest.slug === item.slug && isSkillDigest(bundleDigest)
      && treeDigest === digest(manifest.files) && platformInteger(bytes) && bytes > 0);
    requirePlatform(item.revision === request.expectedRevision, 'revision/conflict');
    if (baseReleaseId && baseReleaseId !== item.base_release_id) requirePlatform(this.store.db.prepare(
      'SELECT 1 FROM platform_skill_releases WHERE skill_id=? AND release_id=?').get(item.skill_id,baseReleaseId), 'permission/denied');
    const state: 'pending' | 'conflict' = (baseReleaseId ?? null) === (item.current_release_id ?? item.base_release_id) ? 'pending' : 'conflict';
    const candidateId = id('candidate');
    this.store.db.prepare('INSERT INTO platform_skill_candidates VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(candidateId,item.skill_id,who.accountId,baseReleaseId ?? null,json(manifest),digest(manifest),bundleDigest,treeDigest,bytes,state);
    return { skillId: item.skill_id, candidateId, state, revision: item.revision };
  }

  protected checkDependencies(who: Subject, skillId: string, manifest: SkillManifest) {
    const entries = new Map([[skillId, manifest]]);
    for (const current of entries.values()) {
      for (const key of current.requiresSkills) {
        if (entries.has(key)) continue;
        const dependency = this.item(who, key);
        const row = this.store.db.prepare(`SELECT c.manifest FROM platform_skill_releases r
          JOIN platform_skill_candidates c USING(candidate_id) WHERE r.release_id=?`).get(dependency.current_release_id);
        requirePlatform(row && entries.size < 256, 'permission/denied');
        entries.set(key, JSON.parse(String(row.manifest)));
      }
    }
    const selection = Array.from(entries, ([skillId, manifest]) => ({ skillId, manifest }));
    for (const executor of manifest.executors) for (const platform of manifest.platforms) {
      requirePlatform(resolveSkillDependencies(skillId, selection, { executor, platform, invocation: 'user' }));
    }
  }

  private prepare(who: Subject, change: Change, now: number) {
    const { skillId, action, expectedRevision, operationId } = change;
    const item = this.item(who,skillId,'maintain');
    requirePlatform(item.revision === expectedRevision, 'revision/conflict');
    let candidate: CandidateRow | undefined;
    let grants: SkillGrant[] = [];
    let targets: SkillTarget[] = JSON.parse(item.targets);
    let publishMode = item.publish_mode;
    if (action === 'configure') {
      ({ grants, targets, publishMode } = change);
      requirePlatform(isSkillRequest('app','preview',{ action, expectedRevision, operationId, change: { skillId, grants, targets, publishMode } }));
      for (const grant of grants) {
        requirePlatform(grant.subjectId !== item.owner_id && (item.owner_kind === 'shared' || grant.role !== 'maintain')
          && this.store.db.prepare("SELECT 1 FROM platform_users WHERE account_id=? AND status='active'").get(grant.subjectId), 'permission/denied');
      }
      requirePlatform(targets.every(t => t.accountId === who.accountId && (t.accountId === item.owner_id || item.owner_kind === 'builtin'
        || grants.some(g => g.subjectId === t.accountId))), 'permission/denied');
      requirePlatform(!targets.length || item.current_release_id, 'revision/conflict');
    } else {
      requirePlatform(action === 'publish' || action === 'reject');
      candidate = sqliteGet<CandidateRow>(this.store,'SELECT * FROM platform_skill_candidates WHERE candidate_id=? AND skill_id=?',change.candidateId,skillId);
      requirePlatform(candidate && (candidate.state === 'pending' || (action === 'reject' && candidate.state === 'conflict')), 'revision/conflict');
      if (action === 'publish') requirePlatform(candidate.base_release_id === (item.current_release_id ?? item.base_release_id), 'revision/conflict');
      else targets = [];
    }
    const authorities = targets.map(target => skillAuthority(this.store,target,now));
    const changeDigest = digest({ skillId, action, expectedRevision, current: item.current_release_id, grants, targets, publishMode, authorities,
      candidate: candidate ? { candidateId: candidate.candidate_id, base: candidate.base_release_id, manifest: candidate.manifest_digest,
        bundle: candidate.bundle_digest, tree: candidate.tree_digest, bytes: candidate.bytes } : null });
    return { item, candidate, changeDigest, targets, authorities };
  }

  preview(actor: SkillActor, change: Change) {
    return this.write(actor,'preview',change,(who,now) => {
      const { changeDigest, item, candidate } = this.prepare(who,change,now);
      let diff: SkillDiff = { files: [], scopeChanges: [] };
      if (change.action === 'configure') {
        const grants = this.store.db.prepare(`SELECT subject_id AS subjectId,role,allow_fork FROM platform_skill_access
          WHERE skill_id=? ORDER BY subject_id`).all(item.skill_id).map(g => ({ subjectId: g.subjectId, role: g.role, allowFork: !!g.allow_fork }));
        if (json(grants) !== json(change.grants)) diff.scopeChanges.push('grants');
        if (item.targets !== json(change.targets)) diff.scopeChanges.push('targets');
        if (item.publish_mode !== change.publishMode) diff.scopeChanges.push('publishMode');
      } else if (candidate) {
        const previous = this.store.db.prepare(`SELECT manifest FROM platform_skill_releases JOIN platform_skill_candidates USING(candidate_id)
          WHERE release_id=?`).get(item.current_release_id);
        diff = manifestDiff(previous ? JSON.parse(String(previous.manifest)) : null, JSON.parse(candidate.manifest));
      }
      const confirmationId = id('confirmation'), expiresAt = now + 300_000;
      this.store.db.prepare('INSERT INTO platform_skill_confirmations VALUES (?,?,?,?,?,NULL)')
        .run(confirmationId,who.subject,change.skillId,changeDigest,expiresAt);
      return { skillId: change.skillId, revision: change.expectedRevision, diff, confirmationId, changeDigest, expiresAt };
    });
  }

  commit(actor: SkillActor, change: Change & { confirmationId: string; changeDigest: string }) {
    return this.write(actor,change.action === 'configure' ? 'configure' : 'review',change,(who,now) => {
      const { item, candidate, changeDigest, targets, authorities } = this.prepare(who,change,now);
      const skillId = item.skill_id, revision = increment(item.revision);
      requirePlatform(changeDigest === change.changeDigest && this.store.db.prepare(`UPDATE platform_skill_confirmations SET consumed_at=?
        WHERE confirmation_id=? AND subject=? AND skill_id=? AND change_digest=? AND expires_at>? AND consumed_at IS NULL`)
        .run(now,change.confirmationId,who.subject,skillId,changeDigest,now).changes === 1,'permission/denied');
      let releaseId = item.current_release_id;
      if (change.action === 'configure') {
        this.store.db.prepare('DELETE FROM platform_skill_access WHERE skill_id=?').run(skillId);
        for (const g of change.grants) this.store.db.prepare('INSERT INTO platform_skill_access VALUES (?,?,?,?,?)')
          .run(skillId,g.subjectId,g.role,Number(g.allowFork),revision);
        this.store.db.prepare('UPDATE platform_skills SET publish_mode=?,targets=? WHERE skill_id=?').run(change.publishMode,json(targets),skillId);
      } else {
        requirePlatform(candidate);
        const state = change.action === 'publish' ? 'published' : 'rejected';
        this.store.db.prepare('UPDATE platform_skill_candidates SET state=? WHERE candidate_id=?').run(state,candidate.candidate_id);
        if (change.action === 'publish') {
          const manifest: SkillManifest = JSON.parse(candidate.manifest);
          releaseId = id('release');
          const payload = { skillId, releaseId, version: manifest.version, bytes: candidate.bytes, createdAt: now,
            manifestDigest: candidate.manifest_digest, bundleDigest: candidate.bundle_digest, treeDigest: candidate.tree_digest };
          const evidence = this.signing.signSkill({ purpose: 'skill-release', payload });
          requirePlatform(this.store.db.prepare(`INSERT INTO platform_skill_releases VALUES (?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(skill_id,version) DO NOTHING`).run(releaseId,skillId,candidate.candidate_id,manifest.version,payload.manifestDigest,
            payload.bundleDigest,payload.treeDigest,payload.bytes,json(evidence),now).changes === 1,'revision/conflict');
          this.store.db.prepare('UPDATE platform_skills SET current_release_id=?,name=?,description=? WHERE skill_id=?')
            .run(releaseId,manifest.name,manifest.description,skillId);
        }
      }
      this.store.db.prepare('UPDATE platform_skills SET revision=? WHERE skill_id=?').run(revision,skillId);
      if (releaseId) for (const [index,target] of targets.entries()) {
        this.install(item,releaseId,target,digest(authorities[index]));
        requirePlatform(this.current(target,0,now).some(change => change.payload.skillId === skillId),'permission/denied');
      }
      return { skillId, revision, ...(change.action === 'configure' ? {} : change.action === 'publish'
        ? { state: 'published' as const, releaseId } : { state: 'rejected' as const }) };
    });
  }

  private install(item: Item, releaseId: string, target: SkillTarget, authority: string) {
    const { targetKind, targetId } = target;
    const slot = targetKind === 'host' ? targetId : json(target);
    const row = this.store.db.prepare(`SELECT c.manifest FROM platform_skill_releases r JOIN platform_skill_candidates c USING(candidate_id)
      WHERE release_id=?`).get(releaseId);
    requirePlatform(row);
    const manifest: SkillManifest = JSON.parse(String(row.manifest));
    requirePlatform(targetKind === 'host' ? manifest.executors.includes('dsh') : manifest.executors.includes('bot') && manifest.modelInvocable
      && !manifest.files.some(file => file.path.startsWith('scripts/')), 'permission/denied');
    const deliveryId = id('delivery');
    const cursor = this.store.db.prepare(`SELECT coalesce(max(revision),0) AS revision FROM platform_skill_deliveries
      WHERE target_kind=? AND target_id=?`).get(targetKind,targetId);
    const revision = increment(Number(cursor?.revision));
    this.store.db.prepare("INSERT INTO platform_skill_deliveries VALUES (?,?,?,?,?,?,?,'install',?)")
      .run(deliveryId,targetKind,targetId,json(target),item.skill_id,releaseId,authority,revision);
    requirePlatform(this.store.db.prepare(`INSERT INTO platform_skill_installs(slot,slug,skill_id,delivery_id,state) VALUES (?,?,?,?,'pending')
      ON CONFLICT(slot,slug) DO UPDATE SET delivery_id=excluded.delivery_id,state='pending',error=NULL
      WHERE skill_id=excluded.skill_id`).run(slot,item.slug,item.skill_id,deliveryId).changes === 1,'revision/conflict');
  }

  private current(target: SkillTarget, since: number, now: number) {
    const authority = skillAuthority(this.store,target,now);
    const rows = sqliteAll<{ delivery_id: string; revision: number; skill_id: string; release_id: string; manifest_digest: string;
      bundle_digest: string; tree_digest: string; bytes: number; state: string; manifest: string }>(this.store, `SELECT c.manifest,d.delivery_id,d.revision,d.skill_id,d.release_id,
      r.manifest_digest,r.bundle_digest,r.tree_digest,r.bytes,i.state FROM platform_skill_deliveries d
      JOIN platform_skill_installs i USING(delivery_id,skill_id) JOIN platform_skill_releases r USING(release_id,skill_id)
      JOIN platform_skill_candidates c USING(candidate_id,skill_id)
      JOIN platform_skills s USING(skill_id) WHERE d.scope=? AND d.authority_digest=?
      AND EXISTS (SELECT 1 FROM json_each(s.targets) WHERE value=d.scope)
      AND (s.owner_id=? OR s.owner_kind='builtin' OR EXISTS (SELECT 1 FROM platform_skill_access a WHERE a.skill_id=s.skill_id AND a.subject_id=?))
      ORDER BY d.revision`,json(target),digest(authority),target.accountId,target.accountId);
    // Resolve against the whole authorized selection, including dependencies before the caller's cursor.
    const entries = rows.map(row => ({ skillId: row.skill_id, manifest: JSON.parse(row.manifest) as SkillManifest }));
    const executor = target.targetKind === 'host' ? 'dsh' : 'bot';
    return rows.filter((row,index) => row.revision > since && entries[index]!.manifest.platforms.some(platform =>
      resolveSkillDependencies(row.skill_id,entries,{ executor, platform, invocation: 'user' }))).map(row => {
      const payload: SkillDelivery = { action: 'install', target, grantEpoch: authority.grantEpoch, policyRevision: authority.policyRevision,
        issuedAt: now, expiresAt: Math.min(authority.expiresAt, now + 60_000), deliveryId: row.delivery_id, skillId: row.skill_id,
        desiredRevision: row.revision, releaseId: row.release_id, manifestDigest: row.manifest_digest, bundleDigest: row.bundle_digest,
        treeDigest: row.tree_digest, bytes: row.bytes };
      return { payload, state: row.state };
    });
  }

  /** Target must be resolved from the enrolled endpoint and its granted projection. */
  plan(target: SkillTarget, sinceRevision: number) {
    requirePlatform(platformInteger(sinceRevision));
    return this.store.transaction(now => this.current(target,sinceRevision,now)
      .filter(({ state }) => state === 'pending' || state === 'deferred').map(({ payload }) =>
      this.signing.signSkill({ purpose: target.targetKind === 'host' ? 'host-skill-delivery' : 'bot-skill-delivery', payload })));
  }

  report(target: SkillTarget, report: SkillReport) {
    requirePlatform(isSkillReport(report));
    return this.store.transaction(now => {
      const current = this.current(target,0,now).find(row => row.payload.deliveryId === report.deliveryId);
      requirePlatform(current,'permission/denied');
      const { payload, state } = current;
      return this.record(json(target),'report',report,now,() => {
        requirePlatform(matchesSkillReport(report,payload) && state !== 'applied','revision/conflict');
        const applied = report.state === 'applied';
        this.store.db.prepare(`UPDATE platform_skill_installs SET state=?,error=?,applied_release_id=coalesce(?,applied_release_id),
          observed_digest=coalesce(?,observed_digest) WHERE delivery_id=?`).run(report.state, report.state === 'failed' ? report.error : null,
          applied ? report.releaseId : null, applied ? report.observedDigest : null,report.deliveryId);
        return { skillId: payload.skillId, revision: payload.desiredRevision };
      }, key => requirePlatform(key === payload.skillId,'permission/denied'));
    });
  }
}
