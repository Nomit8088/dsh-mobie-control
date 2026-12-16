import { randomBytes } from 'node:crypto';
import {
  SETUP_DELIVERY_TTL, SETUP_EVIDENCE_TTL, SETUP_PREVIEW_TTL, SETUP_RECIPE_IDS, SETUP_RISKS, SETUP_TERMINAL_STATES, buildSetupRecipe, environmentDigest, platformCanonicalJson as json,
  setupPreviewBlocked, setupPreviewDigest, setupRecipeDigest,
  type EnvironmentConfig, type EnvironmentSetupDelivery, type EnvironmentSetupRequests as Requests, type SetupApproval,
  type SetupJournalReport, type SetupPreview, type SetupRecipePlan, type SetupRequest, type SetupRiskCode, type SetupRunState,
} from '@dsh-mobile/protocol';
import { PlatformHttpError, requirePlatform } from './platform-common.ts';
import { type HostActor, type PlatformEnvironments } from './platform-environments.ts';
import { skillAuthority, skillSubject, type SkillActor } from './platform-skill-access.ts';
import type { PlatformControl } from './platform-control.ts';
import type { PlatformSigning } from './platform-signing.ts';
import type { PlatformStore } from './platform-store.ts';

type Phase = EnvironmentSetupDelivery['phase'];
type Authority = { hostEpoch: number; grantEpoch: number; policyRevision: number };
type Body = { request: SetupRequest; recipe: SetupRecipePlan; config: EnvironmentConfig; configDigest: string; recipeDigest: string; environmentRevision: number };
type Delivery = Authority & { seq: number; phase: Phase; generation: string; issuedAt: number; expiresAt: number; firstExecute?: boolean };
/** The preview with the host authority and binding of the delivery it answered. */
type Preview = { value: SetupPreview; authority: Authority; binding: string };
type Run = {
  id: string; accountId: string; hostId: string; instanceId: string; state: SetupRunState; body: Body;
  deliverySeq: number; delivery: Delivery | null; preview: Preview | null; previewDigest: string | null; previewedAt: number | null;
  previewGeneration: string | null; approval: SetupApproval | null; journal: SetupJournalReport | null; journalSeq: number;
  /** Explicit owner resumes after a login or manual step; carried by execute deliveries. */
  resume: number;
  /** A seal permanently fences the old executor, even when the owner's confirmation window has expired. */
  evidence: (Pick<Requests['evidence'], 'evidenceId' | 'sealedAt' | 'journalSeq' | 'lockGeneration'> & { context: string }) | null;
  createdAt: number; updatedAt: number;
};

const uid = (prefix: string) => prefix + randomBytes(16).toString('hex');
const terminal = (s: SetupRunState) => SETUP_TERMINAL_STATES.includes(s);
const previewable: SetupRunState[] = ['awaiting-preview', 'previewed'];
const executing: SetupRunState[] = ['approved', 'running', 'paused', 'waiting-login', 'waiting-manual', 'needs-verification'];
/** Host states that answer a cancel request. Anything else keeps the request open. */
const answered: SetupRunState[] = ['succeeded', 'rolled-back', 'cancelled', 'revoked', 'failed'];
const authorityOf = (live: { endpointEpoch: number; grantEpoch: number; policyRevision: number }): Authority =>
  ({ hostEpoch: live.endpointEpoch, grantEpoch: live.grantEpoch, policyRevision: live.policyRevision });
/** Routine policy renewal changes only policyRevision; it is signed into every delivery but never ends a preview or an approval. */
const same = (a: Pick<Authority, 'hostEpoch' | 'grantEpoch'>, b: Pick<Authority, 'hostEpoch' | 'grantEpoch'>) => a.hostEpoch === b.hostEpoch && a.grantEpoch === b.grantEpoch;
/** An execute delivery has been issued: the host may hold state, so only its own receipts can end the run. */
const started = (r: Run) => !!r.journal || (!!r.delivery && r.delivery.phase !== 'preview');
const parse = (v: unknown) => v === null || v === undefined ? null : JSON.parse(String(v));
function load(row: Record<string, unknown>): Run {
  return {
    id: String(row.id), accountId: String(row.account_id), hostId: String(row.host_id), instanceId: String(row.instance_id),
    state: String(row.state) as SetupRunState, body: parse(row.body), deliverySeq: Number(row.delivery_seq), delivery: parse(row.delivery),
    preview: parse(row.preview), previewDigest: row.preview_digest === null ? null : String(row.preview_digest),
    previewedAt: row.previewed_at === null ? null : Number(row.previewed_at),
    previewGeneration: row.preview_generation === null ? null : String(row.preview_generation),
    approval: parse(row.approval), journal: parse(row.journal), journalSeq: Number(row.journal_seq), resume: Number(row.resume ?? 0),
    evidence: parse(row.evidence), createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
  };
}

/** P8 setup runs. Entry points run inside the caller's authenticated platform transaction; prepare and status never reach a host. */
export class PlatformEnvironmentSetup {
  private readonly store: PlatformStore;
  private readonly signing: PlatformSigning;
  private readonly control: PlatformControl;
  private readonly environments: PlatformEnvironments;
  constructor(store: PlatformStore, signing: PlatformSigning, control: PlatformControl, environments: PlatformEnvironments) {
    this.store = store; this.signing = signing; this.control = control; this.environments = environments;
  }
  private get db() { return this.store.db; }
  private run(account: string, id: string) {
    const row = this.db.prepare('SELECT * FROM platform_environment_setup_runs WHERE account_id=? AND id=?').get(account, id);
    return row ? load(row) : undefined;
  }
  private save(r: Run, now: number) {
    r.updatedAt = now;
    this.db.prepare(`UPDATE platform_environment_setup_runs SET state=?,delivery_seq=?,delivery=?,preview=?,preview_digest=?,previewed_at=?,
      preview_generation=?,approval=?,journal=?,journal_seq=?,resume=?,evidence=?,updated_at=? WHERE id=?`).run(r.state, r.deliverySeq, r.delivery && json(r.delivery),
      r.preview && json(r.preview), r.previewDigest, r.previewedAt, r.previewGeneration, r.approval && json(r.approval),
      r.journal && json(r.journal), r.journalSeq, r.resume, r.evidence && json(r.evidence), now, r.id);
    return r;
  }
  private config(account: string, instanceId: string): EnvironmentConfig | null {
    const instance = this.environments.rows(account, 'instance', instanceId)[0];
    if (!instance) return null;
    const host = this.environments.rows(account, 'host', instance.hostId)[0], template = this.environments.rows(account, 'template', instance.templateId)[0];
    const row = this.db.prepare('SELECT revision FROM platform_environment_instances WHERE account_id=? AND id=? AND host_id=? AND template_id=?')
      .get(account, instanceId, instance.hostId, instance.templateId);
    return host && template && row ? { instance, host, template, environmentRevision: Number(row.revision) } : null;
  }
  /** The saved configuration still equals the snapshot the recipe was derived from. */
  private current(r: Run) {
    const config = this.config(r.accountId, r.instanceId);
    return !!config && config.environmentRevision === r.body.environmentRevision && environmentDigest(config) === r.body.configDigest;
  }
  /** Live host authority of the owner, or null once the host is no longer an eligible, bound fixed owner host. */
  private live(account: string, hostId: string, now: number) {
    try {
      const binding = this.environments.binding(account, hostId, now);
      if (!this.environments.bound(account, hostId, binding)) return null;
      const live = skillAuthority(this.store, { targetKind: 'host', accountId: account, targetId: hostId }, now);
      return { binding, authority: authorityOf(live), expiresAt: live.expiresAt };
    } catch (e) {
      if (e instanceof PlatformHttpError && e.code === 'permission/denied') return null;
      throw e;
    }
  }
  /**
   * Time and configuration transitions of a run that has not reached the host's executor. A started run is left to
   * the host's receipts. Plain revocation is shown as derived state only, so a transient policy gap ends nothing.
   */
  private settle(r: Run, now: number): Run {
    if (terminal(r.state) || started(r)) return r;
    let next: SetupRunState | undefined;
    if (!this.current(r)) next = 'superseded';
    else if (r.state === 'approved' && r.approval!.expiresAt <= now) next = 'expired';
    else if (r.state === 'previewed' || r.state === 'approved') {
      const live = this.live(r.accountId, r.hostId, now);
      if (live && (live.binding !== r.preview!.binding || !same(live.authority, r.approval ?? r.preview!.authority))) next = 'superseded';
    }
    if (next) { r.state = next; this.save(r, now); }
    return r;
  }
  private phase(r: Run, authority: Authority, now: number): Phase | null {
    if (r.evidence) return null;
    if (previewable.includes(r.state)) return 'preview';
    if (!r.approval) return null;
    // Cancelling only reclaims what this run created, so it stays deliverable under a new host or grant epoch.
    if (r.state === 'cancel-requested') return 'cancel';
    // Execution needs the approved epochs, an unexpired approval and the unchanged configuration snapshot.
    return executing.includes(r.state) && same(r.approval, authority) && r.approval.expiresAt > now && this.current(r) ? 'execute' : null;
  }
  private signal(r: Run, authority: Authority, now: number) {
    if (r.state === 'cancel-requested') return 'cancel' as const;
    return terminal(r.state) || !r.approval || r.approval.expiresAt <= now || !same(r.approval, authority) || !this.current(r) ? 'stop' as const : 'continue' as const;
  }

  prepare(actor: SkillActor, input: Requests['prepare'], now: number) {
    const { accountId: a, subject } = skillSubject(this.store, actor, now);
    const instance = this.environments.rows(a, 'instance', input.instanceId)[0];
    requirePlatform(instance && this.live(a, instance.hostId, now), 'permission/denied');
    return this.environments.write(subject, 'setup-prepare', input, () => {
      const config = this.config(a, instance.instanceId)!;
      requirePlatform(config.environmentRevision === input.expectedRevision, 'revision/conflict');
      const request: SetupRequest = { recipeId: input.recipeId, scope: input.scope, target: input.target };
      const recipe = buildSetupRecipe(config, request);
      requirePlatform(recipe, 'request/invalid');
      const others = this.db.prepare('SELECT * FROM platform_environment_setup_runs WHERE account_id=? AND instance_id=?').all(a, instance.instanceId)
        .map(load).map(r => this.settle(r, now)).filter(r => !terminal(r.state) || r.state === 'blocked');
      // Never two initializations of one instance. Runs that have not been approved give way to the new one.
      requirePlatform(others.every(r => r.state === 'awaiting-preview' || r.state === 'previewed' || r.state === 'blocked'), 'revision/conflict');
      for (const r of others) { r.state = 'superseded'; this.save(r, now); }
      const configDigest = environmentDigest(config), environmentRevision = config.environmentRevision;
      const recipeDigest = setupRecipeDigest({ request, recipe, configDigest, environmentRevision });
      const id = uid('es_'), body: Body = { request, recipe, config, configDigest, recipeDigest, environmentRevision };
      this.db.prepare(`INSERT INTO platform_environment_setup_runs(account_id,id,host_id,instance_id,state,body,created_at,updated_at)
        VALUES (?,?,?,?,'awaiting-preview',?,?,?)`).run(a, id, instance.hostId, instance.instanceId, json(body), now, now);
      return { runId: id, state: 'awaiting-preview', recipeDigest, recipe };
    });
  }

  apply(actor: SkillActor, input: Requests['apply'], now: number) {
    const { accountId: a, subject } = skillSubject(this.store, actor, now);
    const found = this.run(a, input.runId);
    const live = found && this.live(a, found.hostId, now);
    requirePlatform(found && live, 'permission/denied');
    requirePlatform(!found.evidence, 'revision/conflict');
    return this.environments.write(subject, 'setup-apply', input, () => {
      const r = this.settle(found, now), preview = r.preview?.value;
      requirePlatform(r.state === 'previewed' && preview && r.body.recipeDigest === input.recipeDigest && r.previewDigest === input.previewDigest, 'revision/conflict');
      // A preview older than its TTL, or from before the host went offline or Gateway restarted, is observed again.
      requirePlatform(now - r.previewedAt! <= SETUP_PREVIEW_TTL && r.previewGeneration === this.control.contactGeneration(r.hostId, now), 'revision/conflict');
      requirePlatform(!setupPreviewBlocked(preview) && preview.executor === 'enabled', 'request/invalid');
      const risks = new Set<SetupRiskCode>([...r.body.recipe.risks, ...preview.risks]);
      requirePlatform([...risks].every(code => !SETUP_RISKS[code].ack || input.acknowledgements.includes(code))
        && input.acknowledgements.every(code => risks.has(code)), 'request/invalid');
      r.approval = {
        approvalId: uid('ea_'), runId: r.id, recipeDigest: r.body.recipeDigest, previewDigest: r.previewDigest!, configDigest: r.body.configDigest,
        accountId: a, hostId: r.hostId, hostEpoch: live.authority.hostEpoch, grantEpoch: live.authority.grantEpoch, environmentRevision: r.body.environmentRevision,
        approvedAt: now, expiresAt: now + input.ttlMs, acknowledgements: [...input.acknowledgements].sort(),
      };
      r.state = 'approved';
      this.save(r, now);
      return { runId: r.id, state: r.state, approval: r.approval };
    });
  }

  cancel(actor: SkillActor, input: Requests['cancel'], now: number) {
    const { accountId: a, subject } = skillSubject(this.store, actor, now);
    const found = this.run(a, input.runId);
    requirePlatform(found, 'permission/denied');
    requirePlatform(!found.evidence, 'revision/conflict');
    return this.environments.write(subject, 'setup-cancel', input, () => {
      const r = this.settle(found, now);
      // A finished run stays as it is. Cancelling it again is a conflict, not a silent success.
      requirePlatform(!terminal(r.state) || (r.state === 'blocked' && !started(r)), 'revision/conflict');
      // Without an execute delivery nothing can exist on the host. Otherwise the host rolls back what this run created.
      if (r.state !== 'cancel-requested') { r.state = started(r) ? 'cancel-requested' : 'cancelled'; this.save(r, now); }
      return { runId: r.id, state: r.state };
    });
  }

  /** The owner finished a login or manual step on the host. The next execute delivery carries the new count. */
  resume(actor: SkillActor, input: Requests['resume'], now: number) {
    const { accountId: a, subject } = skillSubject(this.store, actor, now);
    const found = this.run(a, input.runId);
    const live = found && this.live(a, found.hostId, now);
    requirePlatform(found && live, 'permission/denied');
    requirePlatform(!found.evidence, 'revision/conflict');
    return this.environments.write(subject, 'setup-resume', input, () => {
      const r = found;
      requirePlatform((r.state === 'waiting-login' || r.state === 'waiting-manual') && r.approval && r.approval.expiresAt > now
        && same(r.approval, live.authority) && this.current(r), 'revision/conflict');
      r.resume++;
      this.save(r, now);
      return { runId: r.id, state: r.state, resume: r.resume };
    });
  }

  /** Routine plan polling changes deliverySeq and updatedAt without changing the facts the owner verified. */
  private verification(r: Run, binding: string | undefined, now: number) {
    const generation = binding && this.control.contactGeneration(r.hostId, now);
    const current = binding && this.config(r.accountId, r.instanceId);
    // The binding includes account, host and grant epochs and the host key. The config includes all three resource bodies.
    const context = environmentDigest([r.accountId, r.hostId, r.instanceId, r.id, r.state, r.body.recipeDigest, r.approval,
      started(r), r.journalSeq, r.resume, current ?? null, binding ?? null, generation ?? null]);
    const revision = environmentDigest([context, r.evidence]);
    const eligible = !!generation && !!binding && binding === r.preview?.binding && !!current && current.instance.hostId === r.hostId
      && current.instance.instanceId === r.instanceId && started(r) && !terminal(r.state);
    const seal = r.evidence;
    const evidence = eligible && seal && seal.context === context && seal.sealedAt <= now && now < seal.sealedAt + SETUP_EVIDENCE_TTL
      ? { evidenceId: seal.evidenceId, sealedAt: seal.sealedAt, expiresAt: seal.sealedAt + SETUP_EVIDENCE_TTL } : undefined;
    return { context, revision, eligible, evidence };
  }

  evidence(actor: HostActor, input: Requests['evidence'], now: number) {
    const { a, binding } = this.environments.authority(actor, now);
    const r = this.run(a, input.runId);
    requirePlatform(r && r.hostId === actor.hostId && input.hostId === actor.hostId && r.instanceId === input.instanceId
      && this.environments.bound(a, actor.hostId, binding), 'permission/denied');
    const check = this.verification(r, binding, now);
    const { evidenceId, sealedAt, journalSeq, lockGeneration } = input;
    const result = this.environments.write(json([a, actor.hostId, binding, 'setup']), 'setup-evidence', input, () => {
      requirePlatform(check.eligible && check.revision === input.revision && input.conclusion === 'stopped-verified'
        && r.approval?.approvalId === input.approvalId && input.recipeDigest === r.body.recipeDigest
        && sealedAt >= r.approval.approvedAt && sealedAt <= now && now - sealedAt < SETUP_EVIDENCE_TTL
        && journalSeq >= r.journalSeq, 'revision/conflict');
      // A lost report may leave the sealed local journal ahead of the Gateway, never behind it.
      requirePlatform(!r.evidence || (sealedAt > r.evidence.sealedAt && evidenceId !== r.evidence.evidenceId
        && journalSeq >= r.evidence.journalSeq && lockGeneration >= r.evidence.lockGeneration), 'revision/conflict');
      r.evidence = { evidenceId, sealedAt, journalSeq, lockGeneration, context: check.context };
      this.save(r, now);
      this.store.audit(now, 'setup.evidence', actor.hostId, r.id, json({ accountId: a, instanceId: r.instanceId,
        revision: input.revision, evidenceId, sealedAt, journalSeq, lockGeneration, conclusion: input.conclusion }));
      return { runId: r.id, evidenceId };
    }, undefined, receipt => {
      requirePlatform(check.evidence?.evidenceId === evidenceId, 'revision/conflict');
      return receipt;
    });
    return { result, contact: this.control.prepareHostContact(actor.hostId, now) };
  }

  attest(actor: SkillActor, input: Requests['attest'], now: number) {
    const { accountId: a, subject } = skillSubject(this.store, actor, now);
    const r = this.run(a, input.runId);
    const live = r && this.live(a, r.hostId, now);
    requirePlatform(!actor.registrationId && r && live && r.hostId === input.hostId && r.instanceId === input.instanceId
      && live.binding === r.preview?.binding, 'permission/denied');
    return this.environments.write(subject, 'setup-attest', input, () => {
      const { revision, evidence } = this.verification(r, live.binding, now);
      requirePlatform(input.confirmed === true && revision === input.revision && evidence?.evidenceId === input.evidenceId, 'revision/conflict');
      r.state = 'abandoned';
      this.save(r, now);
      this.store.audit(now, 'setup.attest', a, r.id, json({ hostId: r.hostId, instanceId: r.instanceId, revision,
        evidenceId: evidence.evidenceId, conclusion: 'stopped-verified', state: r.state }));
      return { runId: r.id, state: r.state };
    });
  }

  status(actor: SkillActor, input: Requests['status'], now: number) {
    const { accountId: a, subject } = skillSubject(this.store, actor, now);
    const runId = input.runId ?? null, instanceId = input.instanceId ?? null;
    const runs = this.db.prepare(`SELECT * FROM platform_environment_setup_runs WHERE account_id=? AND (? IS NULL OR id=?)
      AND (? IS NULL OR instance_id=?) ORDER BY created_at DESC, id DESC`).all(a, runId, runId, instanceId, instanceId).map(load).map(r => this.settle(r, now));
    const lives = new Map<string, ReturnType<PlatformEnvironmentSetup['live']>>();
    const view = (r: Run) => {
      if (!lives.has(r.hostId)) lives.set(r.hostId, this.live(a, r.hostId, now));
      return this.view(r, lives.get(r.hostId)!, now);
    };
    const token = (r: Run) => environmentDigest([json([subject, runId, instanceId]), r.id]);
    const start = input.cursor ? runs.findIndex(r => token(r) === input.cursor) + 1 : 0;
    requirePlatform(!input.cursor || start > 0, 'revision/conflict');
    const batch = runs.slice(start, start + (input.limit ?? 20));
    return {
      items: batch.map(view), ...(start + batch.length < runs.length ? { nextCursor: token(batch[batch.length - 1]!) } : {}),
      ...(instanceId ? { available: this.available(a, instanceId, now) } : {}),
    };
  }
  /** Recipes the catalog derives for the saved configuration, so the console never offers one that prepare rejects. */
  private available(account: string, instanceId: string, now: number) {
    const config = this.config(account, instanceId);
    if (!config || !this.live(account, config.instance.hostId, now)) return { recipes: [] };
    const recipes = SETUP_RECIPE_IDS.flatMap(recipeId => {
      const scopes = (['inspect', 'test'] as const).filter(scope => buildSetupRecipe(config, { recipeId, scope, target: { relativePath: 'probe' } }));
      return scopes.length ? [{ recipeId, scopes }] : [];
    });
    return { environmentRevision: config.environmentRevision, recipes };
  }
  private view(r: Run, live: ReturnType<PlatformEnvironmentSetup['live']>, now: number) {
    const preview = r.preview?.value, { recipe } = r.body;
    const risks = [...new Set([...recipe.risks, ...(preview?.risks ?? [])])].sort();
    const fresh = !!preview && now - r.previewedAt! <= SETUP_PREVIEW_TTL && r.previewGeneration === this.control.contactGeneration(r.hostId, now);
    const approvable = r.state === 'previewed' && !!live && fresh && preview!.executor === 'enabled';
    const { revision, evidence } = this.verification(r, live?.binding, now);
    const { contact, lastContactAt } = live ? this.control.hostContact(r.hostId, now) : { contact: 'unobserved', lastContactAt: null };
    const offlineMs = lastContactAt === null ? null : contact === 'online' ? 0 : now - lastContactAt;
    const reason = terminal(r.state) ? undefined : !live ? 'revoked'
      : r.state === 'previewed' && preview!.executor === 'disabled' ? 'executor-disabled'
      : r.state === 'previewed' && !fresh ? 'preview-expired'
      : started(r) && !this.current(r) ? 'environment-changed'
      : r.approval && !same(r.approval, live.authority) ? 'authority-changed'
      : r.approval && r.approval.expiresAt <= now ? 'approval-expired' : undefined;
    return {
      runId: r.id, instanceId: r.instanceId, hostId: r.hostId, state: r.state, createdAt: r.createdAt, updatedAt: r.updatedAt,
      revision, contact, lastContactAt, offlineMs, occupied: !!r.approval && !terminal(r.state), sealed: !!r.evidence, ...(evidence ? { evidence } : {}),
      environmentRevision: r.body.environmentRevision, request: r.body.request, recipeDigest: r.body.recipeDigest, recipe,
      ...(preview ? { preview: {
        observedAt: preview.observedAt, previewedAt: r.previewedAt, expiresAt: r.previewedAt! + SETUP_PREVIEW_TTL, previewDigest: r.previewDigest,
        steps: preview.steps, risks: preview.risks, disk: preview.disk, executor: preview.executor,
        acknowledgements: risks.filter(code => SETUP_RISKS[code].ack), blocking: risks.filter(code => SETUP_RISKS[code].blocks),
      } } : {}),
      ...(r.approval ? { approval: { approvalId: r.approval.approvalId, approvedAt: r.approval.approvedAt, expiresAt: r.approval.expiresAt,
        acknowledgements: r.approval.acknowledgements } } : {}),
      ...(r.journal ? { journal: r.journal } : {}), ...(r.resume ? { resume: r.resume } : {}),
      derived: { authority: live ? 'active' : 'revoked', approvable, ...(reason ? { reason } : {}) },
    };
  }

  plan(actor: HostActor, input: Requests['plan'], now: number, generation: string) {
    const { a, binding, live } = this.environments.authority(actor, now), id = actor.hostId, authority = authorityOf(live);
    if (!this.environments.rows(a, 'host', id)[0] || !this.environments.bound(a, id, binding)) return { items: [] };
    // The cursor marks a position among all runs of the host, so a run that just finished does not break the sweep.
    const runs = this.db.prepare('SELECT * FROM platform_environment_setup_runs WHERE account_id=? AND host_id=? ORDER BY id').all(a, id).map(load);
    const token = (r: Run) => environmentDigest([binding, 'setup', r.id]);
    const start = input.cursor ? runs.findIndex(r => token(r) === input.cursor) + 1 : 0;
    requirePlatform(!input.cursor || start > 0, 'revision/conflict');
    const due = runs.slice(start).map(r => this.settle(r, now)).filter(r => this.phase(r, authority, now));
    const [next, ...rest] = due;
    if (!next) return { items: [] };
    const phase = this.phase(next, authority, now)!;
    const approval = phase === 'preview' ? undefined : next.approval!;
    const expiresAt = Math.min(now + SETUP_DELIVERY_TTL, live.expiresAt, phase === 'execute' ? approval!.expiresAt : Infinity);
    const { config, configDigest, request, recipe, recipeDigest } = next.body;
    next.deliverySeq++;
    next.delivery = { seq: next.deliverySeq, phase, generation, issuedAt: now, expiresAt, ...authority,
      firstExecute: phase === 'execute' && !started(next) };
    this.save(next, now);
    const signed = this.signing.signEnvironmentSetup({
      phase, runId: next.id, deliverySeq: next.deliverySeq, accountId: a, ...authority, issuedAt: now, expiresAt,
      config, configDigest, request, recipe, recipeDigest, ...(approval ? { approval } : {}), ...(phase === 'execute' && next.resume ? { resume: next.resume } : {}),
      ...(next.journal ? { journalRequired: true as const } : {}),
    });
    return { items: [signed], ...(rest.length ? { nextCursor: token(next) } : {}) };
  }

  report(actor: HostActor, input: Requests['report'], now: number) {
    const { a, binding, live } = this.environments.authority(actor, now), authority = authorityOf(live);
    const found = this.run(a, input.runId);
    requirePlatform(found && found.hostId === actor.hostId && this.environments.rows(a, 'host', actor.hostId)[0]
      && this.environments.bound(a, actor.hostId, binding), 'permission/denied');
    requirePlatform(!found.evidence, 'revision/conflict');
    let contact: ReturnType<PlatformControl['prepareHostContact']> | undefined;
    const result = this.environments.write(json([a, actor.hostId, binding, 'setup']), 'setup-report', input, () => {
      const r = this.settle(found, now), d = r.delivery;
      contact = this.control.prepareHostContact(actor.hostId, now);
      requirePlatform(d && d.seq === input.deliverySeq && d.phase === input.phase && d.expiresAt > now && d.generation === contact.generation
        && same(d, authority) && r.body.recipeDigest === input.recipeDigest, 'revision/conflict');
      if (input.phase === 'preview') {
        requirePlatform((previewable.includes(r.state) || r.state === 'blocked') && this.current(r), 'revision/conflict');
        r.preview = { value: input.preview, authority, binding };
        r.previewDigest = setupPreviewDigest(input.preview);
        r.previewedAt = now; r.previewGeneration = contact.generation;
        r.state = setupPreviewBlocked(input.preview) ? 'blocked' : 'previewed';
        this.save(r, now);
        return { runId: r.id, state: r.state };
      }
      const j = input.journal;
      requirePlatform(r.approval?.approvalId === input.approvalId, 'revision/conflict');
      if (j.journalSeq === r.journalSeq) requirePlatform(json(j) === json(r.journal), 'operation/conflict');
      else {
        requirePlatform(j.journalSeq > r.journalSeq && !terminal(r.state), 'revision/conflict');
        // Missing local history cannot prove cancellation. Only a first delivery can attest refusal before admission.
        if (terminal(j.state) && (j.journalSeq === 1 || j.steps.every(step => step.attempt === 0))) {
          const refused = d.firstExecute && d.phase === 'execute' && r.state === 'approved' && !r.journal
            && j.journalSeq === 1 && j.state === 'failed' && j.steps[0]?.reason
            && j.steps.every((step, index) => step.attempt === 0 && !step.created && step.state === (index ? 'pending' : 'failed'));
          // A real cancellation before step one persists admission, rolling-back and cancellation in order.
          const cancelled = r.state === 'cancel-requested' && j.state === 'cancelled' && j.journalSeq >= 3
            && !r.journal?.steps.some(step => step.attempt > 0 || step.created)
            && !j.steps[0]?.reason && j.steps.every(step => !step.created && (step.state === 'cancelled' || step.state === 'skipped'));
          requirePlatform(refused || cancelled, 'revision/conflict');
        }
        r.journal = j; r.journalSeq = j.journalSeq;
        r.state = r.state !== 'cancel-requested' || answered.includes(j.state) ? j.state : 'cancel-requested';
        this.save(r, now);
      }
      return { runId: r.id, journalSeq: j.journalSeq, control: this.signal(r, authority, now) };
    }, undefined, receipt => {
      // An exact replay keeps the same receipt (runId, journalSeq) and is never a conflict, but the permission to
      // continue is not a historical fact: re-check the current delivery, binding epochs, approval, cancellation,
      // configuration and any newer delivery before answering instead of echoing the cached `control`.
      const r = this.settle(found!, now), d = r.delivery;
      contact = this.control.prepareHostContact(actor.hostId, now);
      requirePlatform(d && d.seq === input.deliverySeq && d.phase === input.phase && d.expiresAt > now && d.generation === contact.generation
        && same(d, authority) && r.body.recipeDigest === input.recipeDigest, 'revision/conflict');
      if (input.phase === 'preview') return receipt;
      const j = input.journal;
      requirePlatform(r.approval?.approvalId === input.approvalId && r.journalSeq === j.journalSeq && json(j) === json(r.journal), 'operation/conflict');
      return { runId: r.id, journalSeq: j.journalSeq, control: this.signal(r, authority, now) };
    });
    return { result, contact };
  }
}
