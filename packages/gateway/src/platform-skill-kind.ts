import { randomBytes } from 'node:crypto';
import {
  platformCanonicalJson as json, skillCanonicalDigest as digest,
  type SkillDiff, type SkillKind, type SkillManifest, type SkillRequestMap, type SkillTarget,
} from '@dsh-mobile/protocol';
import { PlatformHttpError, requirePlatform } from './platform-common.ts';
import { increment, sqliteGet } from './platform-control-helpers.ts';
import { isBotSkillBody } from './platform-skill-delivery.ts';
import type { ArtifactFacts } from './platform-skill-files.ts';
import { PlatformSkillLifecycle } from './platform-skill-lifecycle.ts';
import { manifestDiff, type Item, type Subject } from './platform-skills.ts';
import { packSkillFiles, skillManifestText, unpackSkillBundle, verifySkillBundle } from './skill-bundle.ts';

type Edit = { operationId: string; expectedRevision: number };
type KindChange = Edit & SkillKind;
type Release = ArtifactFacts & { manifest: string; release_id: string };
type Built = { manifest: SkillManifest; manifest_digest: string; bundle_digest: string; tree_digest: string; bytes: number; version: string };
type Transact = <T>(fn: (who: Subject, now: number) => T) => T;

/** `yyyymmddHHMMss` in UTC. */
const stamp = (time: number) => new Date(time).toISOString().replace(/\D/g, '').slice(0, 14);

function checked<T>(run: () => T): T {
  try { return run(); } catch (error) {
    if (error instanceof PlatformHttpError) throw error;
    throw new PlatformHttpError('request/invalid');
  }
}

/**
 * Library mode skill kinds. Executors live in the manifest, so changing them rebuilds the current artifact with a new
 * `manifest.yaml` and publishes it as a signed release. Bots are node targets: for a DSH-only skill they only record that
 * the Bot may start it on a computer. Changing bots alone never creates a version.
 */
export class PlatformSkillKind extends PlatformSkillLifecycle {
  private kindFacts(who: Subject, change: KindChange, now: number, version?: string) {
    const item = this.item(who, change.skillId, 'maintain');
    requirePlatform(item.revision === change.expectedRevision && item.retired_revision === null && item.current_release_id, 'revision/conflict');
    // Every computer keeps the same copy, so a library skill always runs on DSH.
    requirePlatform(change.executors.includes('dsh'), 'permission/denied');
    const release = sqliteGet<Release>(this.store, `SELECT c.manifest,r.release_id,r.manifest_digest,r.bundle_digest,r.tree_digest,r.bytes
      FROM platform_skill_releases r JOIN platform_skill_candidates c USING(candidate_id,skill_id) WHERE r.skill_id=? AND r.release_id=?`,
      item.skill_id, item.current_release_id);
    requirePlatform(release, 'revision/conflict');
    const current: SkillManifest = JSON.parse(release.manifest);
    const executors = [...change.executors].sort() as SkillManifest['executors'];
    const executorsChanged = json(executors) !== json(current.executors);
    const addsBot = executors.includes('bot') && !current.executors.includes('bot');
    if (addsBot) requirePlatform(current.modelInvocable && !current.files.some(file => file.path.startsWith('scripts/')), 'permission/denied');
    requirePlatform(change.bots.every(bot => bot.accountId === who.accountId), 'permission/denied');
    const botAuthorities = change.bots.map(bot => this.bindings([bot], now, false)[0]);
    const previous: SkillTarget[] = JSON.parse(item.targets);
    const library = this.libraryOwned(who, item);
    const hosts = (library ? this.libraryTargets(item, now) : previous).filter(target => target.targetKind === 'host');
    const targets = [...hosts, ...change.bots];
    const previousBots = previous.filter(target => target.targetKind === 'node');
    const botsChanged = json(previousBots) !== json(change.bots);
    requirePlatform(executorsChanged || botsChanged);
    let next: string | undefined;
    if (executorsChanged) {
      if (version) next = version;
      else {
        // Unique per skill: the content tree digest, and a later second if the same kind was set within one second.
        const tree = digest(current.files.filter(file => file.path !== 'manifest.yaml')).slice(0, 8);
        const taken = this.store.db.prepare('SELECT 1 FROM platform_skill_releases WHERE skill_id=? AND version=?');
        let time = now;
        while (taken.get(item.skill_id, `k.${stamp(time)}.${tree}`)) time += 1000;
        next = `k.${stamp(time)}.${tree}`;
      }
    }
    const changeDigest = digest({ skillId: item.skill_id, action: 'kind', expectedRevision: change.expectedRevision, current: release.release_id,
      manifest: release.manifest_digest, bundle: release.bundle_digest, previousTargets: item.targets, removals: this.localRemovals(item.skill_id),
      executors, bots: change.bots, botAuthorities, targets, version: next ?? null });
    return { item, release, current, executors, executorsChanged, addsBot, targets, previousBots, botsChanged, library, version: next, changeDigest };
  }

  /** Reads the current artifact outside any transaction. Builds, and when `save` stores, the rewritten bundle. */
  private async kindBuild(facts: ReturnType<PlatformSkillKind['kindFacts']>, save: boolean): Promise<{ recheck(): void; built?: Built }> {
    if (!facts.executorsChanged && !facts.addsBot) return { recheck() {} };
    const file = await this.files.inspect(facts.release);
    const bundle = checked(() => unpackSkillBundle(file.data, this.files.rules));
    if (facts.addsBot) {
      // A Bot executor needs plain text: the strict rules, without library relaxations.
      try { verifySkillBundle(file.data); } catch { throw new PlatformHttpError('permission/denied'); }
      const body = bundle.files.find(entry => entry.path === 'SKILL.md')?.data.toString('utf8') ?? '';
      requirePlatform(isBotSkillBody(body), 'permission/denied');
    }
    if (!facts.executorsChanged) return { recheck: file.recheck };
    const version = facts.version!;
    const { files: _files, ...fields } = bundle.manifest;
    const text = checked(() => skillManifestText({ ...fields, executors: facts.executors, version }));
    const bytes = checked(() => packSkillFiles(bundle.files.map(entry => entry.path === 'manifest.yaml' ? { path: entry.path, data: Buffer.from(text) } : entry), this.files.rules));
    const verified = checked(() => verifySkillBundle(bytes, this.files.rules));
    requirePlatform(this.contentKey(verified.manifest) === this.contentKey({ ...facts.current, executors: facts.executors }), 'authority/unavailable');
    if (save) await this.files.save(bytes, verified.bundleDigest);
    return { recheck: file.recheck, built: { manifest: verified.manifest, manifest_digest: verified.manifestDigest, bundle_digest: verified.bundleDigest,
      tree_digest: verified.treeDigest, bytes: bytes.length, version } };
  }

  private kindDiff(facts: ReturnType<PlatformSkillKind['kindFacts']>, built?: Built): SkillDiff {
    const diff: SkillDiff = built ? manifestDiff(facts.current, built.manifest) : { files: [], scopeChanges: [] };
    if (facts.botsChanged) diff.scopeChanges.push('targets');
    diff.targets = facts.targets;
    return diff;
  }

  private kindApply(who: Subject, facts: ReturnType<PlatformSkillKind['kindFacts']>, built: Built | undefined, now: number) {
    const { item } = facts;
    const revision = increment(item.revision);
    this.store.db.prepare('UPDATE platform_skills SET revision=?,targets=? WHERE skill_id=?').run(revision, json(facts.targets), item.skill_id);
    const fresh: Item = { ...item, revision, targets: json(facts.targets) };
    const bot = facts.executors.includes('bot');
    const kept = new Set(facts.targets.map(target => json(target)));
    // Bots no longer bound, or every node when the bot executor goes away, are told to remove their copy.
    for (const target of facts.previousBots) if (!bot || !kept.has(json(target))) this.removeFrom(fresh, target, now);
    let releaseId: string | undefined;
    if (built) {
      releaseId = this.copyRelease(who, item.skill_id, item.current_release_id!, { ...built, manifest: json(built.manifest) }, now);
      this.send(fresh, releaseId, facts.targets, facts.library, now);
    } else if (bot) {
      const added = facts.targets.filter(target => target.targetKind === 'node' && !facts.previousBots.some(old => json(old) === json(target)));
      this.send(fresh, item.current_release_id!, added, facts.library, now);
    }
    this.store.audit(now, 'skill.kind', digest(who.subject), item.skill_id);
    return { skillId: item.skill_id, revision, ...(releaseId ? { releaseId } : {}) };
  }

  private send(item: Item, releaseId: string, targets: SkillTarget[], library: boolean, now: number) {
    const removed = new Set(this.localRemovals(item.skill_id));
    const reachable = targets.filter(target => !removed.has(json(target)));
    if (library) this.distributeLibrary(item, releaseId, reachable, this.bindings(reachable, now, true), now);
    else this.distribute(item, releaseId, reachable, this.bindings(reachable, now, false), now);
  }

  /** Preview (`action: 'kind'`) or commit of a kind change. Same two-transaction shape as other confirmed changes. */
  protected async kindChange(transact: Transact, method: 'preview' | 'kind', input: SkillRequestMap['preview'] | SkillRequestMap['kind']) {
    requirePlatform(this.library, 'resource/not-found');
    const previewing = method === 'preview';
    const { operationId, expectedRevision } = input;
    let change: KindChange;
    if ('change' in input) {
      requirePlatform(input.action === 'kind');
      change = { operationId, expectedRevision, ...(input.change as SkillKind) };
    } else {
      const { skillId, executors, bots } = input;
      change = { operationId, expectedRevision, skillId, executors, bots };
    }
    const strip = ({ skillId: _skillId, ...fields }: { skillId: string }) => fields;
    const lookup = (who: Subject) => {
      const old = this.operation(who.subject, method, operationId);
      if (!old) return;
      this.item(who, old.skill_id, 'maintain');
      requirePlatform(old.parameter_digest === digest(input), 'operation/conflict');
      return strip(JSON.parse(old.receipt));
    };
    // A commit rebuilds exactly the version its preview showed.
    const previewed = (who: Subject, facts: ReturnType<PlatformSkillKind['kindFacts']>, now: number) => {
      requirePlatform(!previewing && 'confirmationId' in input && input.changeDigest === facts.changeDigest && this.store.db.prepare(`SELECT 1
        FROM platform_skill_confirmations WHERE confirmation_id=? AND subject=? AND skill_id=? AND change_digest=? AND expires_at>? AND consumed_at IS NULL`)
        .get(input.confirmationId, who.subject, facts.item.skill_id, facts.changeDigest, now), 'permission/denied');
    };
    const version = (who: Subject) => {
      if (previewing || !('confirmationId' in input)) return;
      const row = this.store.db.prepare(`SELECT json_extract(receipt,'$.diff.after.version') AS version FROM platform_skill_operations
        WHERE subject=? AND method='preview' AND skill_id=? AND json_extract(receipt,'$.confirmationId')=?`).get(who.subject, change.skillId, input.confirmationId);
      return typeof row?.version === 'string' ? row.version : undefined;
    };
    const prepared = transact((who, now) => {
      const previous = lookup(who);
      if (previous) return { previous };
      const facts = this.kindFacts(who, change, now, version(who));
      if (!previewing) {
        requirePlatform(!facts.executorsChanged || version(who) === facts.version, 'permission/denied');
        previewed(who, facts, now);
      }
      return { facts, subject: who.subject };
    });
    if (prepared.previous) return prepared.previous;
    const prior = prepared.facts!;
    const built = await this.kindBuild(prior, !previewing);
    return transact((who, now) => {
      requirePlatform(prepared.subject === who.subject, 'permission/denied');
      const previous = lookup(who);
      if (previous) return previous;
      built.recheck();
      const facts = this.kindFacts(who, change, now, prior.version);
      requirePlatform(facts.changeDigest === prior.changeDigest, 'revision/conflict');
      const receipt = this.record(who.subject, method, input, now, () => {
        if (previewing) {
          const confirmationId = `confirmation_${randomBytes(16).toString('hex')}`, expiresAt = now + 300_000;
          this.store.db.prepare('INSERT INTO platform_skill_confirmations VALUES (?,?,?,?,?,NULL)')
            .run(confirmationId, who.subject, facts.item.skill_id, facts.changeDigest, expiresAt);
          return { skillId: facts.item.skill_id, revision: expectedRevision, diff: this.kindDiff(facts, built.built), confirmationId,
            changeDigest: facts.changeDigest, expiresAt };
        }
        previewed(who, facts, now);
        requirePlatform(this.store.db.prepare(`UPDATE platform_skill_confirmations SET consumed_at=? WHERE confirmation_id=? AND subject=?
          AND skill_id=? AND change_digest=? AND expires_at>? AND consumed_at IS NULL`)
          .run(now, (input as SkillRequestMap['kind']).confirmationId, who.subject, facts.item.skill_id, facts.changeDigest, now).changes === 1, 'permission/denied');
        return this.kindApply(who, facts, built.built, now);
      }, key => this.item(who, key, 'maintain'));
      built.recheck();
      return strip(receipt);
    });
  }
}
