import { randomBytes } from 'node:crypto';
import {
  isSkillDigest, isSkillLibraryHealthReport, isSkillLibraryHostHealth, isSkillManifest, isSkillNew, isSkillReport, isSkillRequest, isSkillResourceId,
  matchesSkillReport, resolveSkillDependencies, platformCanonicalJson as json, platformInteger, skillCanonicalDigest as digest,
  type SkillDiff, type SkillDelivery, type SkillGrant, type SkillLibraryHealthReport, type SkillLibraryHostHealth, type SkillManifest, type SkillNew,
  type SkillOwnerKind, type SkillReport, type SkillRequestMap, type SkillResourceKind, type SkillRole, type SkillTarget,
} from '@dsh-mobile/protocol';
import { SkillFiles, type ArtifactFacts } from './platform-skill-files.ts';
import { PlatformHttpError, requirePlatform } from './platform-common.ts';
import { increment, sqliteAll, sqliteGet, type ControlStore } from './platform-control-helpers.ts';
import { deliveryAuthority, deliveryBinding, skillSubject, type SkillActor } from './platform-skill-access.ts';
import type { PlatformSigning } from './platform-signing.ts';

/** `library` marks the personal-library host identity: it may only touch its owner's personal skills. */
export type Subject = ReturnType<typeof skillSubject> & { library?: boolean };
export type SkillLibraryOptions = { library?: boolean };
type Edit = { operationId: string; expectedRevision: number };
type Candidate = Edit & { skillId: string; baseReleaseId?: string; manifest: SkillManifest; bundleDigest: string; treeDigest: string; bytes: number };
export type Change = Edit & { skillId: string } & ({ action: 'publish' | 'reject'; candidateId: string }
  | ({ action: 'configure' } & Omit<SkillRequestMap['configure'], 'changeDigest' | 'confirmationId'>));
export type Item = { skill_id: string; slug: string; name: string; description: string; owner_kind: SkillOwnerKind; owner_id: string;
  upstream_id: string | null; base_release_id: string | null; current_release_id: string | null; revision: number; targets: string;
  publish_mode: 'auto' | 'confirm'; role: SkillRole | null; allow_fork: number | null;
  retired_revision: number | null; ignored_upstream_release_id: string | null };
type CandidateRow = { author_id: string; candidate_id: string; manifest: string; manifest_digest: string; bundle_digest: string; tree_digest: string;
  bytes: number; base_release_id: string | null; state: string };
type Receipt = { skillId: string; revision: number };
export type InstallState = 'pending' | 'deferred' | 'applied' | 'failed' | 'unknown' | 'removed';
type CurrentChange = { payload: SkillDelivery; state: InstallState; ownerKind: SkillOwnerKind; signature: string; selection: string;
  dependencyIds: string[]; slug: string };
export function manifestDiff(before: SkillManifest | null, after: SkillManifest): SkillDiff {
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
  if (!before || before.name !== after.name || before.version !== after.version || before.description !== after.description) scopeChanges.push('metadata');
  if (json(before?.requiredConnectors ?? []) !== json(after.requiredConnectors)) scopeChanges.push('connectors');
  if (json(before?.platforms ?? []) !== json(after.platforms)) scopeChanges.push('platforms');
  if (before?.modelInvocable !== after.modelInvocable) scopeChanges.push('modelInvocable');
  const snapshot = ({ files, ...fields }: SkillManifest) => fields;
  return { files, scopeChanges, ...(before ? { before: snapshot(before) } : {}), after: snapshot(after) };
}
type Operation = { skill_id: string; parameter_digest: string; receipt: string };
const id = (kind: SkillResourceKind) => `${kind}_${randomBytes(16).toString('hex')}`;
export const selectItem = `SELECT s.*,a.role,a.allow_fork FROM platform_skills s LEFT JOIN platform_skill_access a
  ON a.skill_id=s.skill_id AND a.subject_id=?`;
export function access(who: Subject, item: Item): SkillRole | null {
  if (item.owner_kind === 'builtin') return who.admin ? 'maintain' : item.role;
  return item.owner_id === who.accountId ? 'maintain' : item.role;
}

/** Internal metadata boundary. Callers supply authenticated identities and verified package facts, never package bytes. */
export class PlatformSkills {
  protected readonly store: ControlStore;
  protected readonly files: SkillFiles;
  protected readonly signing: PlatformSigning;
  /** Personal library mode (Gateway switch `skillLibrary`). Off keeps every P1 rule unchanged. */
  protected readonly library: boolean;
  constructor(store: ControlStore, signing: PlatformSigning, options: SkillLibraryOptions = {}) {
    this.store = store; this.signing = signing; this.library = options.library === true;
    // A personal library runs only on the owner's computers: local paths in contents are allowed there.
    this.files = new SkillFiles(store.db.location()!, this.library ? { localPaths: true, credentialReferences: true } : {});
  }

  protected item(who: Subject, skillId: string, minimum: SkillRole = 'use') {
    const row = sqliteGet<Item>(this.store, `${selectItem} WHERE s.skill_id=?`, who.accountId, skillId);
    const role = row && access(who, row);
    requirePlatform(row && role && (minimum === 'use' || role === 'maintain' || role === minimum), 'permission/denied');
    requirePlatform(!who.library || (row.owner_kind === 'personal' && row.owner_id === who.accountId), 'permission/denied');
    return row;
  }

  /** In library mode the owner's personal skills publish automatically to all of the owner's eligible computers. */
  protected libraryOwned(who: Pick<Subject, 'accountId'>, item: Pick<Item, 'owner_kind' | 'owner_id'>) {
    return this.library && item.owner_kind === 'personal' && item.owner_id === who.accountId;
  }

  /**
   * The owner's host identity in library mode: exclusive, owner member enabled and policy applied, as for a delivery.
   * The subject binds only stable fields, so routine policy renewal keeps previews and receipts valid.
   */
  protected librarySubject(actor: { hostId: string; keyFingerprint: string }, now: number): Subject {
    requirePlatform(this.library, 'resource/not-found');
    const row = this.store.db.prepare('SELECT owner_id FROM platform_fixed_claims WHERE host_id=?').get(actor.hostId);
    requirePlatform(row, 'permission/denied');
    const accountId = String(row.owner_id);
    const binding = deliveryBinding(this.store, { targetKind: 'host', targetId: actor.hostId, accountId }, now);
    requirePlatform(binding.fingerprint === actor.keyFingerprint, 'permission/denied');
    return { accountId, admin: false, library: true, subject: json({ library: { hostId: actor.hostId, accountId, binding } }) };
  }

  /** Delivery authority, or null for a library target that is not authorized right now. */
  protected bindings(targets: SkillTarget[], now: number, lenient: boolean) {
    return targets.map(target => {
      try { return deliveryBinding(this.store, target, now); } catch (error) {
        if (!lenient || !(error instanceof PlatformHttpError) || error.code !== 'permission/denied') throw error;
        return null;
      }
    });
  }

  /**
   * Library targets: every host the owner holds by fixed claim that is eligible now or already targeted, sorted, then the
   * recorded node targets. Unauthorized entries stay recorded but receive nothing until they are eligible again.
   */
  protected libraryTargets(item: Pick<Item, 'owner_id' | 'targets'>, now: number): SkillTarget[] {
    const previous: SkillTarget[] = JSON.parse(item.targets);
    const targeted = new Set(previous.filter(t => t.targetKind === 'host').map(t => t.targetId));
    const hosts = sqliteAll<{ host_id: string }>(this.store, 'SELECT host_id FROM platform_fixed_claims WHERE owner_id=? ORDER BY host_id', item.owner_id)
      .map(({ host_id }): SkillTarget => ({ targetKind: 'host', targetId: host_id, accountId: item.owner_id }))
      .filter(target => targeted.has(target.targetId) || this.bindings([target], now, true)[0] !== null);
    return [...hosts, ...previous.filter(t => t.targetKind === 'node')];
  }

  /** Run one target's writes atomically, skipping it on a refusal. Library distribution must not let one host block the rest. */
  protected attempt(run: () => void): boolean {
    const name = `skill_${randomBytes(8).toString('hex')}`;
    this.store.db.exec(`SAVEPOINT ${name}`);
    try { run(); } catch (error) {
      this.store.db.exec(`ROLLBACK TO ${name}`);
      this.store.db.exec(`RELEASE ${name}`);
      if (error instanceof PlatformHttpError) return false;
      throw error;
    }
    this.store.db.exec(`RELEASE ${name}`);
    return true;
  }

  /**
   * Library mode: bring one host up to date with every live personal skill of its owner. Called after the host's policy
   * ACK and on each of its plans. Retired skills and local uninstalls are left alone. Never throws for one skill.
   */
  syncLibraryHost(hostId: string, now: number) {
    if (!this.library) return;
    const claim = this.store.db.prepare('SELECT owner_id FROM platform_fixed_claims WHERE host_id=?').get(hostId);
    if (!claim) return;
    const host: SkillTarget = { targetKind: 'host', targetId: hostId, accountId: String(claim.owner_id) };
    const [binding] = this.bindings([host], now, true);
    if (!binding) return;
    const items = sqliteAll<Item>(this.store, `SELECT s.*,NULL AS role,NULL AS allow_fork FROM platform_skills s WHERE owner_kind='personal' AND owner_id=?
      AND retired_revision IS NULL AND current_release_id IS NOT NULL ORDER BY slug,skill_id`, host.accountId);
    const scope = json(host), authority = digest(binding);
    // Already targeted and holding the current release under the current authority, or locally uninstalled: nothing to do.
    const settled = this.store.db.prepare(`SELECT 1 FROM platform_skills s WHERE s.skill_id=? AND EXISTS (SELECT 1 FROM json_each(s.targets) WHERE value=?)
      AND (EXISTS (SELECT 1 FROM platform_skill_installs i JOIN platform_skill_deliveries d USING(delivery_id,skill_id)
        WHERE i.skill_id=s.skill_id AND d.scope=? AND d.release_id=s.current_release_id AND d.authority_digest=?)
      OR EXISTS (SELECT 1 FROM platform_skill_removals x WHERE x.skill_id=s.skill_id AND x.scope=? AND x.mode='local' AND x.restored_at IS NULL))`);
    for (const item of items) if (!settled.get(item.skill_id, scope, scope, authority, scope)) this.attempt(() => {
      const targets: SkillTarget[] = JSON.parse(item.targets);
      if (!targets.some(target => json(target) === scope)) {
        this.store.db.prepare('UPDATE platform_skills SET targets=? WHERE skill_id=?').run(json(this.libraryTargets(item, now)), item.skill_id);
      }
      this.distribute(item, item.current_release_id!, [host], [binding], now, [host]);
    });
  }

  /** Content ignoring the version, i.e. the manifest fields and every file except `manifest.yaml` itself. */
  protected contentKey(manifest: SkillManifest) {
    const { version: _version, files, ...fields } = manifest;
    return digest({ fields, files: files.filter(file => file.path !== 'manifest.yaml') });
  }

  /** Record a redacted personal-library health heartbeat for an eligible exclusive host, stamping server time. */
  reportLibraryHealth(actor: { hostId: string; keyFingerprint: string }, report: SkillLibraryHealthReport): { ok: true; reportedAt: number } {
    requirePlatform(this.library, 'resource/not-found');
    requirePlatform(isSkillLibraryHealthReport(report));
    return this.store.transaction(now => {
      const who = this.librarySubject(actor, now);
      const stamped: SkillLibraryHealthReport = { ...report, reportedAt: now };
      requirePlatform(isSkillLibraryHostHealth({ ...stamped, hostId: actor.hostId }));
      this.store.db.prepare(`INSERT INTO platform_skill_library_health(host_id,account_id,report_json,updated_at) VALUES (?,?,?,?)
        ON CONFLICT(host_id) DO UPDATE SET account_id=excluded.account_id, report_json=excluded.report_json, updated_at=excluded.updated_at`)
        .run(actor.hostId, who.accountId, json(stamped), now);
      return { ok: true as const, reportedAt: now };
    });
  }

  /** Query redacted personal-library health snapshots for hosts still exclusively claimed by `accountId`. */
  protected queryLibraryHostsHealth(accountId: string, now: number): SkillLibraryHostHealth[] {
    if (!this.library) return [];
    const rows = sqliteAll<{ host_id: string; report_json: string }>(this.store,
      `SELECT h.host_id, h.report_json FROM platform_skill_library_health h
       JOIN platform_fixed_claims c ON c.host_id = h.host_id AND c.owner_id = h.account_id
       WHERE h.account_id = ? ORDER BY h.host_id LIMIT 64`, accountId);
    const items: SkillLibraryHostHealth[] = [];
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.report_json);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
        let entry = { ...parsed, hostId: row.host_id };
        try {
          deliveryBinding(this.store, { targetKind: 'host', targetId: row.host_id, accountId }, now);
        } catch {
          entry = { ...entry, revoked: true, nextAction: 'restore-authorization' };
        }
        if (isSkillLibraryHostHealth(entry)) items.push(entry);
      } catch { /* Skip unrecognized stored records so list stays available. */ }
    }
    return items;
  }

  /** Read redacted per-host personal-library health snapshots for an authenticated app or admin caller. */
  listLibraryHostsHealth(actor: SkillActor, reauthenticate?: () => void): SkillLibraryHostHealth[] {
    if (!this.library) return [];
    return this.store.transaction(now => {
      reauthenticate?.();
      const who = skillSubject(this.store, actor, now);
      return this.queryLibraryHostsHealth(who.accountId, now);
    });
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

  protected record<T extends Receipt>(subject: string, method: string, request: { operationId: string }, now: number, run: () => T, check: (skillId: string) => void): T {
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
    // A library is published automatically. The column default stays 'confirm' for every other skill.
    const mode = this.library && ownerKind === 'personal' ? 'auto' : 'confirm';
    const result = this.store.db.prepare(`INSERT INTO platform_skills(skill_id,slug,name,description,owner_kind,owner_id,upstream_id,base_release_id,revision,publish_mode)
      VALUES (?,?,?,?,?,?,?,?,1,?) ON CONFLICT(owner_kind,owner_id,slug) DO NOTHING`)
      .run(skillId,slug,name,description,ownerKind,ownerId,upstreamId ?? null,baseReleaseId ?? null,mode);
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
    return this.write(actor, 'fork', request, (who, now) => {
      requirePlatform(isSkillRequest('app','fork',request));
      return this.forkCopy(who, request, now).commit();
    });
  }

  /**
   * A fork is a new personal skill whose first release reuses the exact upstream artifact. Upstream access is
   * checked now and on every later difference request. The copy is never installed until its owner chooses targets.
   */
  protected forkCopy(who: Subject, request: SkillRequestMap['fork'], now: number) {
    const item = this.forkSource(who,request.skillId);
    requirePlatform(item.revision === request.expectedRevision && item.retired_revision === null, 'revision/conflict');
    const source = sqliteGet<ArtifactFacts & { manifest: string; version: string; candidate_id: string }>(this.store,
      `SELECT c.manifest,r.version,r.candidate_id,r.manifest_digest,r.bundle_digest,r.tree_digest,r.bytes FROM platform_skill_releases r
       JOIN platform_skill_candidates c USING(candidate_id,skill_id) WHERE r.skill_id=? AND r.release_id=?`,item.skill_id,request.releaseId);
    requirePlatform(source, 'revision/conflict');
    const manifest: SkillManifest = JSON.parse(source.manifest);
    return { artifacts: [source], skillId: item.skill_id, commit: () => {
      const created = this.insert({ ownerKind: 'personal', ownerId: who.accountId, targets: [], slug: item.slug,
        name: manifest.name, description: manifest.description },item.skill_id,request.releaseId);
      this.copyRelease(who, created.skillId, request.releaseId, source, now);
      return { skillId: created.skillId, revision: created.revision, baseReleaseId: request.releaseId };
    } };
  }

  /** New immutable release of `skillId` that reuses an already verified artifact, e.g. a fork or a fast-forward. */
  protected copyRelease(who: Subject, skillId: string, baseReleaseId: string, source: ArtifactFacts & { manifest: string; version: string }, now: number) {
    const candidateId = id('candidate'), releaseId = id('release');
    this.store.db.prepare(`INSERT INTO platform_skill_candidates VALUES (?,?,?,?,?,?,?,?,?,'published')`)
      .run(candidateId,skillId,who.accountId,baseReleaseId,source.manifest,source.manifest_digest,source.bundle_digest,source.tree_digest,source.bytes);
    const payload = { skillId, releaseId, version: source.version, bytes: source.bytes, createdAt: now,
      manifestDigest: source.manifest_digest, bundleDigest: source.bundle_digest, treeDigest: source.tree_digest };
    const evidence = this.signing.signSkill({ purpose: 'skill-release', payload });
    requirePlatform(this.store.db.prepare(`INSERT INTO platform_skill_releases VALUES (?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(skill_id,version) DO NOTHING`).run(releaseId,skillId,candidateId,source.version,source.manifest_digest,
      source.bundle_digest,source.tree_digest,source.bytes,json(evidence),now).changes === 1,'revision/conflict');
    const manifest: SkillManifest = JSON.parse(source.manifest);
    this.store.db.prepare('UPDATE platform_skills SET current_release_id=?,name=?,description=? WHERE skill_id=?')
      .run(releaseId,manifest.name,manifest.description,skillId);
    this.store.db.prepare(`UPDATE platform_skill_candidates SET state='conflict' WHERE skill_id=? AND state='pending'`).run(skillId);
    return releaseId;
  }

  candidate(actor: SkillActor, request: Candidate) {
    return this.write(actor, 'candidate', request, who => this.insertCandidate(who, request));
  }

  protected insertCandidate(who: Subject, request: Candidate) {
    const item = this.item(who,request.skillId,'suggest');
    requirePlatform(item.retired_revision === null, 'revision/conflict');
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

  /**
   * Library: a candidate whose content equals the current release, whatever its baseline, is already in sync. It is kept
   * as a published record of that release, no version is created and no other candidate changes state.
   */
  protected syncedCandidate(who: Subject, request: Candidate) {
    const item = this.item(who,request.skillId,'suggest');
    if (!this.libraryOwned(who,item) || !item.current_release_id || item.retired_revision !== null) return;
    requirePlatform(isSkillManifest(request.manifest) && request.manifest.slug === item.slug && request.treeDigest === digest(request.manifest.files));
    if (this.contentKey(this.releaseManifest(item.current_release_id)) !== this.contentKey(request.manifest)) return;
    if (request.baseReleaseId) requirePlatform(this.store.db.prepare('SELECT 1 FROM platform_skill_releases WHERE skill_id=? AND release_id=?')
      .get(item.skill_id,request.baseReleaseId), 'permission/denied');
    const candidateId = id('candidate');
    this.store.db.prepare(`INSERT INTO platform_skill_candidates VALUES (?,?,?,?,?,?,?,?,?,'published')`)
      .run(candidateId,item.skill_id,who.accountId,request.baseReleaseId ?? null,json(request.manifest),digest(request.manifest),
        request.bundleDigest,request.treeDigest,request.bytes);
    return { skillId: item.skill_id, candidateId, state: 'published' as const, revision: item.revision, releaseId: item.current_release_id };
  }

  protected checkDependencies(subject: Subject, skillId: string, manifest: SkillManifest) {
    // Dependencies resolve with the account's ordinary visibility, also for the library identity.
    const who = subject.library ? { ...subject, library: false } : subject;
    const dependencies: (ArtifactFacts & { skill_id: string; release_id: string; revision: number })[] = [];
    const entries = new Map([[skillId, manifest]]);
    for (const current of entries.values()) {
      for (const key of current.requiresSkills) {
        if (entries.has(key)) continue;
        const dependency = this.item(who, key);
        const row = sqliteGet<ArtifactFacts & { manifest: string; skill_id: string; release_id: string }>(this.store,
          `SELECT c.manifest,r.skill_id,r.release_id,r.bundle_digest,r.manifest_digest,r.tree_digest,r.bytes FROM platform_skill_releases r
           JOIN platform_skill_candidates c USING(candidate_id,skill_id) WHERE r.release_id=? AND r.skill_id=?`,dependency.current_release_id,key);
        requirePlatform(row && entries.size < 256, 'permission/denied');
        const { manifest: source, ...facts } = row;
        requirePlatform(digest(JSON.parse(source)) === facts.manifest_digest);
        dependencies.push({ ...facts, revision: dependency.revision });
        entries.set(key, JSON.parse(source));
      }
    }
    const selection = Array.from(entries, ([skillId, manifest]) => ({ skillId, manifest }));
    for (const executor of manifest.executors) for (const platform of manifest.platforms) {
      requirePlatform(resolveSkillDependencies(skillId, selection, { executor, platform, invocation: 'user' }));
    }
    return dependencies;
  }

  protected prepare(who: Subject, change: Change, now: number) {
    const { skillId, action, expectedRevision, operationId } = change;
    const item = this.item(who,skillId,'maintain');
    requirePlatform(item.revision === expectedRevision && (action === 'reject' || item.retired_revision === null), 'revision/conflict');
    let candidate: CandidateRow | undefined;
    const existing = this.store.db.prepare(`SELECT subject_id AS subjectId,a.role,allow_fork AS allowFork,a.revision,u.account_epoch AS accountEpoch,u.status FROM platform_skill_access a
      JOIN platform_users u ON u.account_id=a.subject_id WHERE skill_id=? ORDER BY subject_id`).all(skillId);
    const grantEpochs: number[] = [];
    let grants: SkillGrant[] = [];
    let targets: SkillTarget[] = JSON.parse(item.targets);
    let publishMode = item.publish_mode;
    if (action === 'configure') {
      ({ grants, targets, publishMode } = change);
      requirePlatform(isSkillRequest('app','preview',{ action, expectedRevision, operationId, change: { skillId, grants, targets, publishMode } }));
      for (const grant of grants) {
        const recipient = this.store.db.prepare("SELECT account_epoch FROM platform_users WHERE account_id=? AND status='active'").get(grant.subjectId);
        requirePlatform(grant.subjectId !== item.owner_id && (item.owner_kind === 'shared' || grant.role !== 'maintain')
          && recipient, 'permission/denied');
        grantEpochs.push(Number(recipient.account_epoch));
      }
      requirePlatform(targets.every(t => t.accountId === who.accountId && (t.accountId === item.owner_id || item.owner_kind === 'builtin'
        || grants.some(g => g.subjectId === t.accountId))), 'permission/denied');
      requirePlatform(!targets.length || item.current_release_id, 'revision/conflict');
    } else {
      requirePlatform(action === 'publish' || action === 'reject');
      candidate = sqliteGet<CandidateRow>(this.store,'SELECT * FROM platform_skill_candidates WHERE candidate_id=? AND skill_id=?',change.candidateId,skillId);
      // A conflict keeps both sides. Publishing it is an explicit override after the three-way preview, never automatic.
      requirePlatform(candidate && (candidate.state === 'pending' || candidate.state === 'conflict'), 'revision/conflict');
      if (action === 'publish') {
        requirePlatform(candidate.state === 'conflict' || candidate.base_release_id === (item.current_release_id ?? item.base_release_id), 'revision/conflict');
        if (this.libraryOwned(who,item)) targets = this.libraryTargets(item,now);
        else if (!item.current_release_id) {
          const upload = this.store.db.prepare(`SELECT receipt FROM platform_skill_operations WHERE skill_id=? AND method='candidate'
            AND json_extract(receipt,'$.result.candidateId')=?`).get(skillId,candidate.candidate_id);
          if (upload) targets = JSON.parse(String(upload.receipt)).targets;
          requirePlatform(targets.every(t => t.accountId === who.accountId && t.accountId === candidate?.author_id), 'permission/denied');
        }
      }
      else targets = [];
    }
    const authorities = this.bindings(targets,now,action === 'publish' && this.libraryOwned(who,item));
    const baseline = sqliteGet<CandidateRow>(this.store, `SELECT c.* FROM platform_skill_candidates c JOIN platform_skill_releases r
      USING(candidate_id,skill_id) WHERE r.release_id=?`,item.current_release_id ?? item.base_release_id);
    const source = action === 'publish' ? candidate : action === 'configure' && (targets.length || publishMode === 'auto') ? baseline : undefined;
    const dependencies = source ? this.checkDependencies(who,skillId,JSON.parse(source.manifest)) : [];
    const artifacts: ArtifactFacts[] = source ? [source,...dependencies] : [];
    const selection = dependencies.map(d => [d.skill_id,d.revision,d.release_id,d.manifest_digest,d.bundle_digest,d.tree_digest,d.bytes]);
    const audience = action === 'configure'
      ? grants.map((g,index) => [g.subjectId,g.role,g.allowFork,grantEpochs[index],'active'])
      : existing.map(g => [g.subjectId,g.role,!!g.allowFork,g.accountEpoch,g.status]);
    const autoScope = digest({ targets, authorities, selection, audience: audience.sort((a,b) => String(a[0]).localeCompare(String(b[0]))) });
    const changeDigest = digest({ skillId, action, expectedRevision, current: item.current_release_id, base: item.base_release_id,
      removals: this.localRemovals(skillId),
      previous: baseline?.manifest_digest ?? null, existing, previousTargets: item.targets, previousMode: item.publish_mode,
      grants, grantEpochs, targets, publishMode, authorities, selection,
      candidate: candidate ? { candidateId: candidate.candidate_id, author: candidate.author_id, base: candidate.base_release_id,
        state: candidate.state, manifest: candidate.manifest_digest,
        bundle: candidate.bundle_digest, tree: candidate.tree_digest, bytes: candidate.bytes } : null });
    return { item, candidate, changeDigest, targets, authorities, artifacts, baseline, existing, autoScope, dependencies,
      library: action === 'publish' && this.libraryOwned(who,item) };
  }

  preview(actor: SkillActor, change: Change) {
    return this.write(actor,'preview',change,(who,now) => this.issueConfirmation(who,change,now));
  }

  protected issueConfirmation(who: Subject, change: Change, now: number) {
    const { changeDigest, item, candidate, targets, baseline, existing, dependencies } = this.prepare(who,change,now);
    let diff: SkillDiff = { files: [], scopeChanges: [] };
    if (change.action === 'configure') {
      const grants = existing.map(g => ({ subjectId: String(g.subjectId), role: g.role as SkillRole, allowFork: !!g.allowFork }));
      diff.configuration = {
        previous: { skillId: item.skill_id, grants, targets: JSON.parse(item.targets), publishMode: item.publish_mode },
        proposed: { skillId: item.skill_id, grants: change.grants, targets: change.targets, publishMode: change.publishMode },
      };
      if (json(grants) !== json(change.grants)) diff.scopeChanges.push('grants');
      if (item.targets !== json(change.targets)) diff.scopeChanges.push('targets');
      if (item.publish_mode !== change.publishMode) diff.scopeChanges.push('publishMode');
    } else if (candidate) {
      diff = manifestDiff(baseline ? JSON.parse(baseline.manifest) : null, JSON.parse(candidate.manifest));
      if (candidate.state === 'conflict' && item.current_release_id) {
        // Base, current and the proposed local version, so a later submitter never overwrites silently.
        const base = candidate.base_release_id ? this.releaseManifest(candidate.base_release_id) : null;
        diff.threeWay = { ...(candidate.base_release_id ? { baseId: candidate.base_release_id } : {}),
          theirsId: item.current_release_id, oursId: candidate.candidate_id,
          theirs: manifestDiff(base, JSON.parse(baseline!.manifest)).files, ours: manifestDiff(base, JSON.parse(candidate.manifest)).files };
      }
      if (change.action === 'publish') {
        diff.targets = targets;
        if (item.targets !== json(targets)) diff.scopeChanges.push('targets');
      }
    }
    if (dependencies.length) diff.dependencies = dependencies.map(d => ({ skillId: d.skill_id, releaseId: d.release_id, revision: d.revision }));
    const confirmationId = id('confirmation'), expiresAt = now + 300_000;
    this.store.db.prepare('INSERT INTO platform_skill_confirmations VALUES (?,?,?,?,?,NULL)')
      .run(confirmationId,who.subject,change.skillId,changeDigest,expiresAt);
    return { skillId: change.skillId, revision: change.expectedRevision, diff, confirmationId, changeDigest, expiresAt };
  }

  /** Manifest of any release by ID. Internal lineage only: callers check visibility of upstream releases. */
  protected releaseManifest(releaseId: string): SkillManifest {
    const row = this.store.db.prepare(`SELECT c.manifest FROM platform_skill_releases r JOIN platform_skill_candidates c
      USING(candidate_id,skill_id) WHERE r.release_id=?`).get(releaseId);
    requirePlatform(row, 'revision/conflict');
    return JSON.parse(String(row.manifest));
  }

  /** Scopes with an active local uninstall. Maintainer configuration never reinstalls them. */
  protected localRemovals(skillId: string): string[] {
    return sqliteAll<{ scope: string }>(this.store, `SELECT scope FROM platform_skill_removals WHERE skill_id=? AND mode='local'
      AND restored_at IS NULL ORDER BY scope`, skillId).map(row => row.scope);
  }

  commit(actor: SkillActor, change: Change & { confirmationId: string; changeDigest: string }) {
    return this.write(actor,change.action === 'configure' ? 'configure' : 'review',change,(who,now) => this.apply(who,change,now));
  }

  protected apply(who: Subject, change: Change & { confirmationId: string; changeDigest: string }, now: number) {
    const facts = this.prepare(who,change,now);
    const { item, changeDigest } = facts;
    const skillId = item.skill_id, revision = increment(item.revision);
    requirePlatform(changeDigest === change.changeDigest && this.store.db.prepare(`UPDATE platform_skill_confirmations SET consumed_at=?
      WHERE confirmation_id=? AND subject=? AND skill_id=? AND change_digest=? AND expires_at>? AND consumed_at IS NULL`)
      .run(now,change.confirmationId,who.subject,skillId,changeDigest,now).changes === 1,'permission/denied');
    return this.publishChange(change, facts, revision, now);
  }

  protected autoPublish(who: Subject, change: Change, now: number) {
    const item = this.item(who,change.skillId,'suggest');
    if (change.action === 'publish' && this.libraryOwned(who,item)) return this.autoPublishLibrary(who,change,item,now);
    if (change.action !== 'publish' || item.publish_mode !== 'auto' || !item.current_release_id || access(who,item) !== 'maintain') return;
    const policy = this.store.db.prepare(`SELECT json_extract(receipt,'$.autoScope') AS scope FROM platform_skill_operations
      WHERE skill_id=? AND method='configure' ORDER BY json_extract(receipt,'$.revision') DESC LIMIT 1`).get(item.skill_id);
    if (!policy?.scope) return;
    const facts = this.prepare(who,change,now);
    if (facts.autoScope !== policy.scope || !facts.baseline || !facts.candidate) return;
    const before: SkillManifest = JSON.parse(facts.baseline.manifest), after: SkillManifest = JSON.parse(facts.candidate.manifest);
    const risk = manifestDiff(before,after).scopeChanges.some(key => key !== 'metadata');
    if (risk || before.name !== after.name || before.description !== after.description || this.store.db.prepare(`SELECT 1
      FROM platform_skill_releases WHERE skill_id=? AND version=?`).get(item.skill_id,after.version)) return;
    if (this.store.db.prepare(`SELECT 1 FROM platform_skill_installs WHERE skill_id=? AND state='unknown'`).get(item.skill_id)) return;
    const release = this.publishChange(change,facts,increment(item.revision),now);
    this.store.audit(now,'skill.autoPublish',digest(who.subject),item.skill_id);
    return release;
  }

  /**
   * Library: the owner's candidate on the current baseline (or the first import) publishes once its dependencies resolve.
   * Host origin, scripts, names, the configured scope and unknown installs elsewhere do not hold it back.
   */
  private autoPublishLibrary(who: Subject, change: Change, item: Item, now: number) {
    const facts = this.prepare(who,change,now);
    const candidate = facts.candidate;
    if (!candidate || candidate.state !== 'pending' || (candidate.base_release_id ?? null) !== (item.current_release_id ?? null)) return;
    const after: SkillManifest = JSON.parse(candidate.manifest);
    if (this.store.db.prepare('SELECT 1 FROM platform_skill_releases WHERE skill_id=? AND version=?').get(item.skill_id,after.version)) return;
    const release = this.publishChange(change,facts,increment(item.revision),now);
    this.store.audit(now,'skill.autoPublish',digest(who.subject),item.skill_id);
    return release;
  }

  private publishChange(change: Change, facts: Pick<ReturnType<PlatformSkills['prepare']>, 'item' | 'candidate' | 'targets' | 'authorities' | 'library'>,
    revision: number, now: number) {
    const { item, candidate, targets, authorities } = facts;
    const skillId = item.skill_id;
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
        this.store.db.prepare('UPDATE platform_skills SET current_release_id=?,name=?,description=?,targets=? WHERE skill_id=?')
          .run(releaseId,manifest.name,manifest.description,json(targets),skillId);
        this.store.db.prepare(`UPDATE platform_skill_candidates SET state='conflict' WHERE skill_id=? AND state='pending'`).run(skillId);
      }
    }
    this.store.db.prepare('UPDATE platform_skills SET revision=? WHERE skill_id=?').run(revision,skillId);
    if (releaseId && facts.library) this.distributeLibrary(item, releaseId, targets, authorities, now);
    else if (releaseId) this.distribute(item, releaseId, targets, authorities, now, change.action === 'configure' ? JSON.parse(item.targets) : []);
    if (change.action === 'publish') {
      requirePlatform(releaseId);
      return { skillId, revision, state: 'published' as const, releaseId };
    }
    if (change.action === 'reject') return { skillId, revision, state: 'rejected' as const };
    return { skillId, revision };
  }

  /**
   * Point each target at `releaseId` with a higher target revision. `kept` lists previous targets whose unchanged
   * install stays as is. A locally uninstalled scope gets nothing until its owner restores it.
   */
  protected distribute(item: Pick<Item, 'skill_id' | 'slug'>, releaseId: string, targets: SkillTarget[], authorities: unknown[], now: number,
    kept: SkillTarget[] = [], action: 'install' | 'rollback' = 'install') {
    const skillId = item.skill_id;
    for (const [index,target] of targets.entries()) {
      // Library targets that are not authorized now stay recorded and are filled in once they are eligible again.
      if (authorities[index] === null) continue;
      const authority = digest(authorities[index]);
      const unchanged = kept.some(old => json(old) === json(target))
        && this.store.db.prepare(`SELECT 1 FROM platform_skill_installs JOIN platform_skill_deliveries USING(delivery_id,skill_id)
          WHERE skill_id=? AND scope=? AND release_id=? AND authority_digest=?`).get(skillId,json(target),releaseId,authority);
      const created = !unchanged && this.install(item,releaseId,target,authority,action);
      if (!unchanged && !created) continue;
      const current = this.current(target,0,now);
      requirePlatform(current.some(change => change.payload.skillId === skillId),'permission/denied');
      // The dependency selection is part of a permit. Give every affected pending item a durable cursor,
      // even if a client loses the first page returned after access is restored.
      if (!unchanged) for (const dependent of current) {
        const { payload, state, dependencyIds, slug } = dependent;
        if (payload.action !== 'remove' && payload.skillId !== skillId && dependencyIds.includes(skillId)
          && (state === 'pending' || state === 'deferred')) {
          this.install({ skill_id: payload.skillId, slug },payload.releaseId,target,authority,payload.action);
        }
      }
    }
  }

  /** Library distribution: each target independently, so a busy name slot on one computer does not block the others. */
  protected distributeLibrary(item: Pick<Item, 'skill_id' | 'slug'>, releaseId: string, targets: SkillTarget[], authorities: unknown[], now: number,
    kept: SkillTarget[] = [], action: 'install' | 'rollback' = 'install') {
    for (const [index,target] of targets.entries()) this.attempt(() => this.distribute(item,releaseId,[target],[authorities[index]],now,kept,action));
  }

  protected slotOf(target: SkillTarget) {
    return target.targetKind === 'host' ? target.targetId : json(target);
  }

  protected nextRevision(target: SkillTarget) {
    const cursor = this.store.db.prepare(`SELECT coalesce(max(revision),0) AS revision FROM platform_skill_deliveries
      WHERE target_kind=? AND target_id=?`).get(target.targetKind,target.targetId);
    return increment(Number(cursor?.revision));
  }

  /**
   * Replace this skill's install on one scope by a removal with a higher target revision. The slot stays owned by
   * the skill until the endpoint reports removed, so a same-name skill never displaces an unconfirmed one.
   */
  protected removeFrom(item: Pick<Item, 'skill_id' | 'slug'>, target: SkillTarget, now: number): boolean {
    const slot = this.slotOf(target);
    const row = this.store.db.prepare(`SELECT i.state,d.action FROM platform_skill_installs i JOIN platform_skill_deliveries d USING(delivery_id)
      WHERE i.slot=? AND i.slug=? AND i.skill_id=? AND d.scope=?`).get(slot,item.slug,item.skill_id,json(target));
    if (!row || row.action === 'remove') return false;
    let authority: string;
    try { authority = digest(deliveryBinding(this.store,target,now)); } catch { authority = digest(null); }
    const deliveryId = id('delivery');
    this.store.db.prepare("INSERT INTO platform_skill_deliveries VALUES (?,?,?,?,?,NULL,?,'remove',?)")
      .run(deliveryId,target.targetKind,target.targetId,json(target),item.skill_id,authority,this.nextRevision(target));
    this.store.db.prepare(`UPDATE platform_skill_installs SET delivery_id=?,state='pending',error=NULL WHERE slot=? AND slug=? AND skill_id=?`)
      .run(deliveryId,slot,item.slug,item.skill_id);
    return true;
  }

  private install(item: Pick<Item, 'skill_id' | 'slug'>, releaseId: string, target: SkillTarget, authority: string,
    action: 'install' | 'rollback' = 'install'): boolean {
    if (this.store.db.prepare(`SELECT 1 FROM platform_skill_removals WHERE skill_id=? AND scope=? AND mode='local' AND restored_at IS NULL`)
      .get(item.skill_id,json(target))) return false;
    const { targetKind, targetId } = target;
    const slot = this.slotOf(target);
    const row = this.store.db.prepare(`SELECT c.manifest FROM platform_skill_releases r JOIN platform_skill_candidates c USING(candidate_id)
      WHERE release_id=?`).get(releaseId);
    requirePlatform(row);
    const manifest: SkillManifest = JSON.parse(String(row.manifest));
    // Library: a node target of a DSH-only skill only records that the Bot may start it on a computer.
    if (this.library && targetKind === 'node' && !manifest.executors.includes('bot')) return false;
    requirePlatform(targetKind === 'host' ? manifest.executors.includes('dsh') : manifest.executors.includes('bot') && manifest.modelInvocable
      && !manifest.files.some(file => file.path.startsWith('scripts/')), 'permission/denied');
    const deliveryId = id('delivery');
    const revision = this.nextRevision(target);
    this.store.db.prepare("INSERT INTO platform_skill_deliveries VALUES (?,?,?,?,?,?,?,?,?)")
      .run(deliveryId,targetKind,targetId,json(target),item.skill_id,releaseId,authority,action,revision);
    // One active skill per host name. Another skill takes the slot only after the endpoint confirmed removal.
    requirePlatform(this.store.db.prepare(`INSERT INTO platform_skill_installs(slot,slug,skill_id,delivery_id,state) VALUES (?,?,?,?,'pending')
      ON CONFLICT(slot,slug) DO UPDATE SET delivery_id=excluded.delivery_id,state='pending',error=NULL,skill_id=excluded.skill_id,
        applied_release_id=CASE WHEN skill_id=excluded.skill_id THEN applied_release_id END,
        observed_digest=CASE WHEN skill_id=excluded.skill_id THEN observed_digest END
      WHERE skill_id=excluded.skill_id OR state='removed'`).run(slot,item.slug,item.skill_id,deliveryId).changes === 1,'revision/conflict');
    return true;
  }

  protected current(target: SkillTarget, since: number, now: number): CurrentChange[] {
    const authority = deliveryAuthority(this.store,target,now);
    const rows = sqliteAll<{ delivery_id: string; revision: number; skill_id: string; release_id: string; manifest_digest: string;
      bundle_digest: string; tree_digest: string; bytes: number; state: InstallState; owner_kind: SkillOwnerKind; manifest: string; signature: string;
      action: 'install' | 'rollback' }>(this.store,
      `SELECT s.owner_kind,c.manifest,d.delivery_id,d.revision,d.skill_id,d.release_id,d.action,r.signature,
      r.manifest_digest,r.bundle_digest,r.tree_digest,r.bytes,i.state FROM platform_skill_deliveries d
      JOIN platform_skill_installs i USING(delivery_id,skill_id) JOIN platform_skill_releases r USING(release_id,skill_id)
      JOIN platform_skill_candidates c USING(candidate_id,skill_id)
      JOIN platform_skills s USING(skill_id) WHERE d.scope=? AND d.authority_digest=?
      AND d.action IN ('install','rollback') AND s.current_release_id=d.release_id AND c.state='published' AND s.retired_revision IS NULL
      AND NOT EXISTS (SELECT 1 FROM platform_skill_removals x WHERE x.skill_id=d.skill_id AND x.scope=d.scope AND x.mode='local' AND x.restored_at IS NULL)
      AND EXISTS (SELECT 1 FROM json_each(s.targets) WHERE value=d.scope)
      AND (s.owner_id=? OR s.owner_kind='builtin' OR EXISTS (SELECT 1 FROM platform_skill_access a WHERE a.skill_id=s.skill_id AND a.subject_id=?))
      ORDER BY d.revision`,json(target),digest(deliveryBinding(this.store,target,now)),target.accountId,target.accountId);
    // Resolve against the whole authorized selection, including dependencies before the caller's cursor.
    const entries = rows.map(row => ({ skillId: row.skill_id, manifest: JSON.parse(row.manifest) as SkillManifest }));
    const executor = target.targetKind === 'host' ? 'dsh' : 'bot';
    const selected = new Map(rows.map(row => [row.skill_id,row]));
    // A removal needs only the endpoint's current authority. Losing access to the skill must not strand it.
    const removals = sqliteAll<{ delivery_id: string; revision: number; skill_id: string; state: InstallState; owner_kind: SkillOwnerKind; slug: string }>(this.store,
      `SELECT d.delivery_id,d.revision,d.skill_id,i.state,s.owner_kind,s.slug FROM platform_skill_deliveries d
       JOIN platform_skill_installs i USING(delivery_id,skill_id) JOIN platform_skills s USING(skill_id)
       WHERE d.scope=? AND d.action='remove' AND d.revision>? ORDER BY d.revision`,json(target),since)
      .map((row): CurrentChange => ({ state: row.state, ownerKind: row.owner_kind, signature: '', selection: digest(['remove',row.delivery_id]),
        dependencyIds: [], slug: row.slug, payload: { action: 'remove', target, grantEpoch: authority.grantEpoch, policyRevision: authority.policyRevision,
          issuedAt: now, expiresAt: Math.min(authority.expiresAt, now + 60_000), deliveryId: row.delivery_id, skillId: row.skill_id, desiredRevision: row.revision } }));
    return rows.flatMap((row,index): CurrentChange[] => {
      if (row.revision <= since) return [];
      const manifest = entries[index]!.manifest;
      if (executor === 'bot' && manifest.files.some(file => file.path.startsWith('scripts/'))) return [];
      const closure = manifest.platforms.map(platform => resolveSkillDependencies(row.skill_id,entries,
        { executor, platform, invocation: 'user' })).find(result => result !== null);
      if (!closure) return [];
      const dependencies = closure.skillIds.map(key => selected.get(key)!);
      if (dependencies.some(dep => dep !== row && (dep.state === 'failed' || dep.state === 'unknown'))) return [];
      const payload: SkillDelivery = { action: row.action, target, grantEpoch: authority.grantEpoch, policyRevision: authority.policyRevision,
        issuedAt: now, expiresAt: Math.min(authority.expiresAt, now + 60_000), deliveryId: row.delivery_id, skillId: row.skill_id,
        desiredRevision: row.revision, releaseId: row.release_id, manifestDigest: row.manifest_digest, bundleDigest: row.bundle_digest,
        treeDigest: row.tree_digest, bytes: row.bytes };
      return [{ payload, state: row.state, ownerKind: row.owner_kind, signature: row.signature, dependencyIds: closure.skillIds, slug: manifest.slug, selection: digest(dependencies.map(dep => dep.delivery_id)) }];
    }).concat(removals).sort((a,b) => a.payload.desiredRevision - b.payload.desiredRevision);
  }

  protected issue(subject: string, change: CurrentChange, now: number) {
    const { payload, selection, signature } = change;
    const release = payload.action === 'remove' ? undefined : this.signing.skillRelease(signature,payload,now);
    const signed = this.signing.signSkill({ purpose: payload.target.targetKind === 'host' ? 'host-skill-delivery' : 'bot-skill-delivery', payload });
    requirePlatform(signed.purpose !== 'skill-release');
    // Keep only the latest permit. A download identifies the delivery, not a client-provided envelope.
    this.store.db.prepare(`INSERT INTO platform_skill_operations VALUES (?,'permit',?,?,?,?,?)
      ON CONFLICT(subject,method,operation_id) DO UPDATE SET parameter_digest=excluded.parameter_digest,
      receipt=excluded.receipt,created_at=excluded.created_at`)
      .run(subject,payload.deliveryId,selection,payload.skillId,json(signed),now);
    return { signed, release };
  }

  protected checkPermit(subject: string, change: CurrentChange, now: number) {
    const { payload, selection, signature } = change;
    const permit = sqliteGet<Operation>(this.store, `SELECT * FROM platform_skill_operations
      WHERE subject=? AND method='permit' AND operation_id=?`,subject,payload.deliveryId);
    requirePlatform(permit && permit.parameter_digest === selection,'permission/denied');
    this.signing.checkSkillDelivery(permit.receipt,payload,now);
    if (payload.action !== 'remove') this.signing.skillRelease(signature,payload,now);
  }

  /** Target must be resolved from the enrolled endpoint and its granted projection. */
  plan(target: SkillTarget, sinceRevision: number) {
    requirePlatform(platformInteger(sinceRevision));
    return this.store.transaction(now => this.current(target,sinceRevision,now)
      .filter(({ state }) => state === 'pending' || state === 'deferred').map(change => this.issue(json(target),change,now).signed));
  }

  report(target: SkillTarget, report: SkillReport) {
    requirePlatform(isSkillReport(report));
    return this.store.transaction(now => {
      const current = this.current(target,0,now).find(row => row.payload.deliveryId === report.deliveryId);
      requirePlatform(current,'permission/denied');
      return this.recordReport(json(target),report,current,now);
    });
  }

  protected recordReport(subject: string, report: SkillReport, current: CurrentChange, now: number) {
    const { payload, state } = current;
    return this.record(subject,'report',report,now,() => {
      this.checkPermit(subject,current,now);
      const applied = report.state === 'applied';
      if (payload.action === 'remove') {
        // Removal is final for this delivery. A later install needs a new delivery and a higher revision.
        requirePlatform(matchesSkillReport(report,payload) && (report.state === 'removed' || report.state === 'failed')
          && (state === 'pending' || state === 'failed'),'revision/conflict');
        this.store.db.prepare(`UPDATE platform_skill_installs SET state=?,error=?,applied_release_id=CASE WHEN ?='removed' THEN NULL ELSE applied_release_id END,
          observed_digest=CASE WHEN ?='removed' THEN NULL ELSE observed_digest END WHERE delivery_id=?`)
          .run(report.state, report.state === 'failed' ? report.error : null, report.state, report.state, report.deliveryId);
        return { skillId: payload.skillId, revision: payload.desiredRevision };
      }
      // `applied` accepts a new report only for the same current delivery, i.e. a target re-acquiring it after its
      // local state was lost (plan from cursor 0). Older deliveries were already refused by the caller's lookup.
      requirePlatform(matchesSkillReport(report,payload) && (state === 'pending' || state === 'deferred' || state === 'applied'
        || (state === 'unknown' && (applied || report.state === 'failed'))),'revision/conflict');
      this.store.db.prepare(`UPDATE platform_skill_installs SET state=?,error=?,applied_release_id=coalesce(?,applied_release_id),
        observed_digest=coalesce(?,observed_digest) WHERE delivery_id=?`).run(report.state, report.state === 'failed' ? report.error : null,
        applied ? report.releaseId : null, applied ? report.observedDigest : null,report.deliveryId);
      // Successful installs keep their exact delivery evidence even after the slot moves on.
      return { skillId: payload.skillId, revision: payload.desiredRevision, ...(applied ? { appliedDeliveryId: report.deliveryId } : {}) };
    }, key => requirePlatform(key === payload.skillId,'permission/denied'));
  }
}
