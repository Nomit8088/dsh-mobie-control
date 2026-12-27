import { randomBytes } from 'node:crypto';
import {
  ENVIRONMENT_TTL, PLATFORM_INSTANCE_PRESENCE_MS, parseBotNodePolicySnapshot, environmentDigest, environmentReadiness, platformCanonicalJson as json,
  type EnvironmentConfig, type EnvironmentHost, type EnvironmentInstance, type EnvironmentProbe,
  type EnvironmentRequests, type EnvironmentSave, type EnvironmentTemplate
} from '@dsh-mobile/protocol';
import { PlatformHttpError, requirePlatform } from './platform-common.ts';
import { deliveryBinding, skillAuthority, skillProjection, skillSubject, type SkillActor } from './platform-skill-access.ts';
import type { PlatformStore } from './platform-store.ts';
import type { PlatformSigning } from './platform-signing.ts';
import type { PlatformControl } from './platform-control.ts';

const uid = (prefix: string) => prefix + randomBytes(16).toString('hex');
const target = (accountId: string, targetId: string) => ({ targetKind: 'host' as const, accountId, targetId });
const tables = { host: 'platform_environment_hosts', template: 'platform_environment_templates', instance: 'platform_environment_instances' };
type Records = { host: EnvironmentHost; template: EnvironmentTemplate; instance: EnvironmentInstance };
export type HostActor = { hostId: string; keyFingerprint: string };
// Web-only recovery. The two channels negotiate independently, including on readback.
export const environmentReceiptPath = '/api/v1/me/resources/environments/receipt';
export const setupReceiptPath = '/api/v1/me/resources/environments/setup/receipt';
export type SetupAction = 'prepare' | 'apply' | 'cancel' | 'resume' | 'attest';
type ReceiptQuery = { operationId: string; digest: string } & (
  { method: 'save' } | { method: SetupAction; hostId: string; instanceId: string; runId?: string }
);
export function page<T>(items: T[], scope: string, input: { cursor?: string; limit?: number }, identity: (item: T) => string) {
  const token = (item: T) => environmentDigest([scope, identity(item)]);
  const start = input.cursor ? items.findIndex(i => token(i) === input.cursor) + 1 : 0;
  requirePlatform(!input.cursor || start > 0, 'revision/conflict');
  const result = items.slice(start, start + (input.limit ?? 20));
  return { items: result, ...(start + result.length < items.length ? { nextCursor: token(result[result.length - 1]!) } : {}) };
}

/** All entry points run inside the caller's authenticated platform transaction. */
export class PlatformEnvironments {
  private readonly store: PlatformStore;
  private readonly signing: PlatformSigning;
  private readonly control: PlatformControl;
  constructor(store: PlatformStore, signing: PlatformSigning, control: PlatformControl) {
    this.store = store; this.signing = signing; this.control = control;
  }
  private get db() { return this.store.db; }
  rows<K extends keyof Records>(account: string, kind: K, id?: string): Records[K][] {
    return this.db.prepare(`SELECT body FROM ${tables[kind]} WHERE account_id=? ${id ? 'AND id=?' : ''} ORDER BY id`)
      .all(account, ...(id ? [id] : [])).map(row => JSON.parse(String(row.body)));
  }
  binding(account: string, hostId: string, now: number) {
    return environmentDigest(deliveryBinding(this.store, target(account, hostId), now));
  }
  bound(account: string, id: string, binding: string) {
    return !!this.db.prepare('SELECT 1 FROM platform_environment_hosts WHERE account_id=? AND id=? AND binding=?').get(account, id, binding);
  }
  eligibleHosts(account: string, now: number, filter?: string) {
    const hosts = new Map<string, string>();
    for (const row of this.db.prepare('SELECT host_id FROM platform_fixed_claims WHERE owner_id=? ORDER BY host_id').all(account)) {
      const id = String(row.host_id);
      if (filter && filter !== id) continue;
      try { hosts.set(id, this.binding(account, id, now)); }
      catch (e) { if (!(e instanceof PlatformHttpError && e.code === 'permission/denied')) throw e; }
    }
    return hosts;
  }
  private authorizeTemplate(account: string, id: string | undefined, now: number) {
    const hosts = this.eligibleHosts(account, now);
    requirePlatform(hosts.size > 0, 'permission/denied');
    if (!id) return;
    for (const row of this.db.prepare('SELECT DISTINCT host_id FROM platform_environment_instances WHERE account_id=? AND template_id=?').all(account, id)) {
      const host = String(row.host_id), binding = hosts.get(host);
      requirePlatform(binding && this.bound(account, host, binding), 'permission/denied');
    }
  }
  private operation(subject: string, method: string, operationId: string, digest: string) {
    const old = this.db.prepare('SELECT digest,receipt FROM platform_environment_operations WHERE subject=? AND method=? AND operation_id=?')
      .get(subject, method, operationId);
    if (!old) return null;
    requirePlatform(old.digest === digest, 'operation/conflict');
    const receipt = JSON.parse(String(old.receipt));
    requirePlatform(receipt && typeof receipt === 'object', 'operation/conflict');
    return receipt;
  }
  /** Absence is a snapshot, never a new operation. Never return a saved request, plan or approval token. */
  receipt(actor: SkillActor, query: ReceiptQuery, now: number) {
    const { accountId, subject } = skillSubject(this.store, actor, now);
    const { method, operationId, digest } = query;
    const result = this.operation(subject, method === 'save' ? method : 'setup-' + method, operationId, digest);
    if (query.method === 'save') {
      if (!result || result.id.startsWith('et_')) this.authorizeTemplate(accountId, result?.id, now);
      else {
        const value = this.rows(accountId, result.id.startsWith('ei_') ? 'instance' : 'host', result.id)[0];
        requirePlatform(value && this.bound(accountId, value.hostId, this.binding(accountId, value.hostId, now)), 'permission/denied');
      }
      return { ...query, receipt: result && { id: result.id, revision: result.revision } };
    }
    const { hostId, instanceId, runId } = query;
    requirePlatform(this.rows(accountId, 'instance', instanceId)[0]?.hostId === hostId
      && this.bound(accountId, hostId, this.binding(accountId, hostId, now)), 'permission/denied');
    if (result && runId) requirePlatform(result.runId === runId, 'operation/conflict');
    if (result || runId) requirePlatform(this.db.prepare('SELECT 1 FROM platform_environment_setup_runs WHERE account_id=? AND host_id=? AND instance_id=? AND id=?')
      .get(accountId, hostId, instanceId, result?.runId ?? runId), 'permission/denied');
    return { ...query, receipt: result && { runId: result.runId, state: result.state, ...(result.resume ? { resume: result.resume } : {}) } };
  }
  write(subject: string, method: string, input: { operationId: string }, apply: () => object,
    authorizeReplay?: (id: string) => void, replay?: (receipt: Record<string, unknown>) => object) {
    const args = [subject, method, input.operationId], digest = environmentDigest(input);
    const previous = this.operation(subject, method, input.operationId, digest);
    if (previous) {
      authorizeReplay?.(previous.id);
      // The stored receipt identifies the operation; a caller that must decide again (setup report `control`)
      // supplies its own replay result instead of inheriting a decision made in the past.
      return replay ? replay(previous) : previous;
    }
    const receipt = apply();
    this.db.prepare('INSERT INTO platform_environment_operations VALUES (?,?,?,?,?)').run(...args, digest, json(receipt));
    return receipt;
  }
  save(actor: SkillActor, input: EnvironmentSave, now: number) {
    const { accountId: a, subject } = skillSubject(this.store, actor, now);
    if (input.kind === 'template') this.authorizeTemplate(a, input.value.templateId, now);
    const binding = input.kind === 'template' ? null : this.binding(a, input.value.hostId, now);
    return this.write(subject, 'save', input, () => {
      const id = input.kind === 'template' ? input.value.templateId ?? uid('et_') : input.kind === 'host' ? input.value.hostId : input.value.instanceId ?? uid('ei_');
      const current = this.rows(a, input.kind, id)[0];
      requirePlatform((current?.revision ?? 0) === input.expectedRevision, 'revision/conflict');
      const revision = input.expectedRevision + 1;
      if (input.kind === 'instance') {
        const v = { ...input.value, instanceId: id, revision };
        const h = this.rows(a, 'host', v.hostId)[0], t = this.rows(a, 'template', v.templateId)[0];
        requirePlatform(h && t && this.bound(a, v.hostId, binding!) && h.roots.some(r => r.ref === v.rootRef)
          && t.projectId === v.projectId && t.platforms.includes(h.platform), 'permission/denied');
        requirePlatform(!current || ('instanceId' in current && current.hostId === v.hostId && current.projectId === v.projectId), 'revision/conflict');
        requirePlatform(!this.db.prepare(`SELECT 1 FROM platform_environment_instances WHERE account_id=? AND host_id=? AND project_id=?
          AND id<>? AND (workspace_id=? OR (preferred=1 AND ?=1))`).get(a, v.hostId, v.projectId, id, v.workspaceId, +v.preferred), 'revision/conflict');
        this.db.prepare(`INSERT INTO platform_environment_instances(account_id,id,host_id,template_id,project_id,workspace_id,preferred,body,revision)
          VALUES (?,?,?,?,?,?,?,?,1) ON CONFLICT(id) DO UPDATE SET body=excluded.body,template_id=excluded.template_id,
          workspace_id=excluded.workspace_id,preferred=excluded.preferred,revision=revision+1,plan=NULL`)
          .run(a, id, v.hostId, v.templateId, v.projectId, v.workspaceId, +v.preferred, json(v));
      } else {
        const column = input.kind === 'host' ? 'host_id' : 'template_id';
        for (const i of this.rows(a, 'instance').filter(i => (input.kind === 'host' ? i.hostId : i.templateId) === id)) {
          if (input.kind === 'host') requirePlatform(input.value.roots.some(r => r.ref === i.rootRef)
            && this.rows(a, 'template', i.templateId)[0]?.platforms.includes(input.value.platform), 'revision/conflict');
          else requirePlatform(i.projectId === input.value.projectId && input.value.platforms.includes(this.rows(a, 'host', i.hostId)[0]!.platform), 'revision/conflict');
        }
        if (input.kind === 'host') this.db.prepare(`INSERT INTO platform_environment_hosts VALUES (?,?,?,?)
          ON CONFLICT(account_id,id) DO UPDATE SET body=excluded.body,binding=excluded.binding`).run(a, id, json({ ...input.value, revision }), binding);
        else this.db.prepare(`INSERT INTO platform_environment_templates VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body`)
          .run(a, id, json({ ...input.value, templateId: id, revision }));
        this.db.prepare(`UPDATE platform_environment_instances SET revision=revision+1,plan=NULL WHERE account_id=? AND ${column}=?`).run(a, id);
      }
      return { id, revision };
    }, input.kind === 'template' && !input.value.templateId ? id => this.authorizeTemplate(a, id, now) : undefined);
  }
  authority(actor: HostActor, now: number) {
    const projection = skillProjection(this.store, actor, now);
    const a = String(this.db.prepare('SELECT owner_id FROM platform_fixed_claims WHERE host_id=?').get(actor.hostId)?.owner_id);
    const t = target(a, actor.hostId);
    requirePlatform(projection.allows(t), 'permission/denied');
    return { a, binding: this.binding(a, actor.hostId, now), live: skillAuthority(this.store, t, now) };
  }
  plan(actor: HostActor, input: EnvironmentRequests['plan'], now: number, generation: string) {
    const { a, binding, live } = this.authority(actor, now), id = actor.hostId;
    const host = this.rows(a, 'host', id)[0];
    if (!host || !this.bound(a, id, binding)) return { items: [] };
    // One bounded configuration per response. A fresh plan also renews observations on unchanged revisions.
    const batch = page(this.rows(a, 'instance').filter(i => i.hostId === id), binding, { ...input, limit: 1 }, i => i.instanceId);
    return {
      ...batch, items: batch.items.map(instance => {
        const row = this.db.prepare('SELECT revision,seq FROM platform_environment_instances WHERE id=?').get(instance.instanceId)!;
        const config: EnvironmentConfig = { instance, host, template: this.rows(a, 'template', instance.templateId)[0]!, environmentRevision: Number(row.revision) };
        const plan = {
          issuedAt: now, expiresAt: Math.min(now + ENVIRONMENT_TTL, live.expiresAt), probeSeq: Number(row.seq) + 1,
          grantEpoch: live.grantEpoch, hostEpoch: live.endpointEpoch, policyRevision: live.policyRevision, configDigest: environmentDigest(config)
        };
        this.db.prepare('UPDATE platform_environment_instances SET seq=?,plan=? WHERE id=?').run(plan.probeSeq, json({ ...plan, generation }), instance.instanceId);
        return this.signing.signEnvironment({ ...config, ...plan, accountId: a });
      })
    };
  }
  report(actor: HostActor, input: EnvironmentRequests['report'], now: number) {
    const { a, binding, live } = this.authority(actor, now);
    const row = this.db.prepare('SELECT revision,plan FROM platform_environment_instances WHERE account_id=? AND host_id=? AND id=?')
      .get(a, actor.hostId, input.instanceId);
    requirePlatform(row && this.bound(a, actor.hostId, binding), 'permission/denied');
    let contact: ReturnType<PlatformControl['prepareHostContact']> | undefined;
    const result = this.write(json([a, actor.hostId, binding]), 'report', input, () => {
      const p = row.plan && JSON.parse(String(row.plan));
      contact = this.control.prepareHostContact(actor.hostId, now);
      requirePlatform(p && p.generation === contact.generation && row.revision === input.expectedRevision && p.configDigest === input.configDigest && p.probeSeq === input.probeSeq
        && p.expiresAt > now && p.policyRevision === live.policyRevision && p.grantEpoch === live.grantEpoch && p.hostEpoch === live.endpointEpoch
        && input.probe.observedAt >= p.issuedAt && input.probe.observedAt <= now + 5000, 'revision/conflict');
      this.db.prepare('INSERT OR REPLACE INTO platform_environment_probes VALUES (?,?,?,?,?,?)')
        .run(input.instanceId, input.expectedRevision, input.probeSeq, binding, now, json({ ...input.probe, generation: contact.generation }));
      this.db.prepare('UPDATE platform_environment_instances SET plan=NULL WHERE id=?').run(input.instanceId);
      return { revision: input.expectedRevision, probeSeq: input.probeSeq };
    });
    return { result, contact };
  }
  private observation(a: string, i: EnvironmentInstance, binding: string, now: number) {
    const r = this.db.prepare(`SELECT i.revision,p.revision AS observed,p.binding,p.body,p.received_at FROM platform_environment_instances i
      LEFT JOIN platform_environment_probes p ON p.instance_id=i.id WHERE i.id=?`).get(i.instanceId)!;
    // Keep historical reports readable, but never expose the internal generation or trust a legacy sample.
    const stored: (EnvironmentProbe & { generation?: string }) | undefined = r.binding === binding ? JSON.parse(String(r.body)) : undefined;
    const generation = stored?.generation;
    if (stored) delete stored.generation;
    const probe = stored;
    const { lastContactAt } = this.control.hostContact(i.hostId, now);
    const remainingMs = probe && lastContactAt !== null ? Math.min(
      Math.min(probe.observedAt, Number(r.received_at)) + ENVIRONMENT_TTL,
      lastContactAt + PLATFORM_INSTANCE_PRESENCE_MS
    ) - now : 0;
    const stale = !probe || !generation || generation !== this.control.contactGeneration(i.hostId, now)
      || r.revision !== r.observed || !this.bound(a, i.hostId, binding) || remainingMs <= 0;
    const template = this.rows(a, 'template', i.templateId)[0]!;
    const readiness = environmentReadiness(template.requirements, stale ? [] : probe!.checks);
    return { environmentRevision: Number(r.revision), readiness, stale, remainingMs: stale ? 0 : remainingMs, ...(probe ? { probe, observedRevision: Number(r.observed) } : {}) };
  }
  list(actor: SkillActor, input: EnvironmentRequests['list'], now: number) {
    const { accountId: a, subject } = skillSubject(this.store, actor, now);
    const items: { kind: string; value: object }[] = [];
    const hosts = this.eligibleHosts(a, now, input.hostId);
    if (hosts.size) {
      for (const value of this.rows(a, 'template')) if (!input.projectId || value.projectId === input.projectId) items.push({ kind: 'template', value });
    }
    for (const [hostId, binding] of hosts) {
      items.push({ kind: 'candidate', value: { hostId, displayName: this.control.hostDisplayName(hostId) } });
      const host = this.rows(a, 'host', hostId)[0];
      if (host) items.push({ kind: 'host', value: host });
      for (const value of this.rows(a, 'instance')) if (value.hostId === hostId && (!input.projectId || value.projectId === input.projectId))
        items.push({ kind: 'instance', value, ...this.observation(a, value, binding, now) });
    }
    return page(items, json([subject, input.hostId ?? null, input.projectId ?? null]), input, i => json([i.kind, i.value]));
  }
  nodeList(actor: { nodeId: string; keyFingerprint: string }, input: EnvironmentRequests['nodeList'], now: number) {
    const { accountId: a, botId, spaceId, hostId, grantEpoch } = input;
    const t = { targetKind: 'node' as const, targetId: actor.nodeId, accountId: a, botId, spaceId };
    const live = skillAuthority(this.store, t, now);
    this.control.botDsh.checkAppliedGrant(actor.nodeId, actor.keyFingerprint, input, now);
    const row = this.db.prepare('SELECT body FROM platform_bot_node_policies WHERE node_id=? AND revision=?').get(actor.nodeId, live.policyRevision);
    const account = row && parseBotNodePolicySnapshot(JSON.parse(String(row.body)))?.accountPolicies.find(p => p.accountId === a);
    requirePlatform(skillProjection(this.store, actor, now).allows(t) && account?.permissions.dshDispatch
      && account.dshHosts?.some(h => h.hostId === hostId && h.grantEpoch === grantEpoch), 'permission/denied');
    const binding = this.binding(a, hostId, now);
    const batch = page(this.rows(a, 'instance').filter(i => i.hostId === hostId && (!input.projectId || input.projectId === i.projectId)),
      json([t, live.grantEpoch, binding, grantEpoch, input.projectId ?? null]), input, i => i.instanceId);
    return {
      ...batch, items: batch.items.map(i => {
        const { readiness, probe, stale } = this.observation(a, i, binding, now);
        return {
          projectId: i.projectId, versionFamily: this.rows(a, 'template', i.templateId)[0]!.versionFamily, readiness,
          missing: stale ? [] : probe!.checks.filter(c => c.state !== 'ready').map(c => c.name)
        };
      })
    };
  }
}
