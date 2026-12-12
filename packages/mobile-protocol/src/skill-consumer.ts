/**
 * Node-only consumer for signed Skill deliveries. Bridge and Bot Runtime share download, verification,
 * staging, durable recovery and exact reports. Hosts decide only idleness, discovery and local availability.
 */
import { createHash, randomBytes } from 'node:crypto';
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { platformExact, platformInteger } from './platform.ts';
import { platformCanonicalJson as json } from './platform-sign.ts';
import type { PlatformResult } from './platform.ts';
import { packSkillBundle, unpackSkillBundle, verifySkillBundle, type SkillBundleRules } from './skill-bundle.ts';
import {
  CAP_RESOURCES_V1, isSkillResourceId, isSkillStatus, resolveSkillDependencies, SKILL_MAX_CHUNK_BYTES,
  type SkillManifest, type SkillOwnerKind, type SkillReport, type SkillRequestMap, type SkillTarget,
} from './skill-resources.ts';
import { parseSkillSigned, verifySkillDelivery, verifySkillRelease, type SkillDelivery, type SkillVerifyContext } from './skill-sign.ts';

export type ManagedDelivery = Extract<SkillDelivery, { action: 'install' | 'rollback' }>;
export type RemovalDelivery = Extract<SkillDelivery, { action: 'remove' }>;
/** Tombstone of a completed removal. Older deliveries of the same skill and target never activate again. */
export interface RemovedSkill { target: SkillTarget; skillId: string; slug?: string; revision: number }
export interface ManagedSkill {
  /** The installed artifact. Binding fields reflect the live permit that currently authorizes it. */
  delivery: ManagedDelivery;
  manifest: SkillManifest;
  ownerKind: SkillOwnerKind;
  body: string;
  /** Verified immutable tree inside the consumer root. Never reported to Gateway. */
  directory: string;
}
export interface SkillConsumerOptions {
  root: string;
  /** False when the root must already exist, e.g. an operator-chosen directory on a removable volume. Default true. */
  createRoot?: boolean;
  /** Package rule relaxations for this consumer. Only a personal library host accepts local paths. Default strict. */
  bundleRules?: SkillBundleRules;
  targetId: string;
  kind: SkillTarget['targetKind'];
  capabilities(): readonly string[];
  trust(): SkillVerifyContext;
  /** Must reject with an error carrying Gateway's `code` when Gateway answered with an error. */
  request<M extends 'plan' | 'download' | 'report' | 'status'>(method: M, data: SkillRequestMap[M]): Promise<unknown>;
  authority(target: SkillTarget): { grantEpoch: number; policyRevision: number } | undefined;
  /** Local environment: connectors, logical resources, executor permissions. False defers. */
  available(target: SkillTarget, manifest: SkillManifest): boolean;
  /** Content policy for this executor. False fails the delivery as an invalid bundle. */
  validate?(skill: ManagedSkill): boolean;
  /** True only when the host is verifiably idle. Undefined means unknown and defers. */
  idle?(skill: ManagedSkill): Promise<boolean | undefined>;
  /** Make the verified tree current and confirm the host now resolves it. Throwing leaves an unknown result. */
  discover?(skill: ManagedSkill, previous?: ManagedSkill): Promise<boolean>;
  restore?(previous: ManagedSkill | undefined, attempted: ManagedSkill): Promise<void>;
  /** Stop exposing a removed skill. Called before the removal is committed and reported. Errors are ignored. */
  retire?(skill: ManagedSkill): Promise<void> | void;
  /**
   * True only when no host process may still read an inactive release tree. Undefined or false postpones
   * deleting old trees. Without this option and without `idle`, trees are deleted as soon as they are inactive.
   */
  quiet?(): Promise<boolean | undefined>;
}

/** Persisted phases. `applied` means switched locally but not yet acknowledged by Gateway. */
export type SkillInstallPhase = 'downloading' | 'downloaded' | 'verified' | 'waiting' | 'switching'
  | 'applied' | 'done' | 'failed' | 'unknown' | 'revoked' | 'removing' | 'removed';
interface Entry {
  /** Install and rollback carry an artifact. A removal carries only the skill and target. */
  delivery: ManagedDelivery | RemovalDelivery;
  phase: SkillInstallPhase;
  slug?: string;
  ownerKind?: SkillOwnerKind;
  error?: string;
  attempts?: number;
  /** Exact report to resend with the same operationId until Gateway confirms it. */
  report?: SkillReport;
  reported?: SkillReport['state'] | 'conflict';
  /** The release tree and staging files of this entry were deleted. */
  cleaned?: boolean;
}
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type ReportResult = DistributiveOmit<SkillReport, 'operationId' | 'deliveryId' | 'desiredRevision'>;
interface State {
  schema: 1; cursor: number; entries: Record<string, Entry>; active: Record<string, string>;
  /** Added by removal support. A P1-E reader ignores and preserves it. */
  removed?: Record<string, RemovedSkill>;
  /**
   * Format of the writer. Absent: written before P1-G. A P1-E consumer may have moved the cursor past a removal
   * it skipped, so such a state is re-checked once from cursor 0. Older readers ignore and preserve the field.
   */
  consumer?: number;
}
const CONSUMER_FORMAT = 2;
type InstallEntry = Entry & { delivery: ManagedDelivery };
const installing = (entry: Entry): entry is InstallEntry => entry.delivery.action !== 'remove';

class Transient extends Error {}
class Revoked extends Error {}
class Failure extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}
// Local trust or clock problems. Hold the cursor and retry instead of reporting a delivery failure.
const transientAuth = new Set(['auth/expired', 'auth/time-untrusted', 'trust/stale', 'auth/unknown-kid', 'auth/audience', 'auth/issuer']);
const working: readonly SkillInstallPhase[] = ['downloading', 'downloaded', 'verified', 'waiting', 'switching', 'removing'];
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const gatewayCode = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[a-z]+\/[a-z-]+$/.test(code) ? code : undefined;
};
const leaseKey = ({ target, skillId }: SkillDelivery) => `${json(target)}|${skillId}`;
const operationId = () => `operation_${randomBytes(16).toString('hex')}`;
const localPlatform = () => ({ win32: 'windows', darwin: 'darwin', linux: 'linux' } as const)[process.platform as 'linux'];

export class SkillConsumer {
  private state?: State;
  private base?: string;
  private flight?: Promise<void>;
  private readonly loaded = new Map<string, ManagedSkill>();
  /** In memory only: after a restart nothing is exposed before Gateway re-authorizes it. */
  private readonly leases = new Map<string, SkillDelivery>();
  private readonly presented = new Set<string>();
  private readonly options: SkillConsumerOptions;
  private readonly executor: 'dsh' | 'bot';

  constructor(options: SkillConsumerOptions) {
    this.options = options;
    this.executor = options.kind === 'host' ? 'dsh' : 'bot';
  }

  /** Single flight. Never call from a policy or business handler: it performs network and disk I/O. */
  sync(): Promise<void> {
    this.flight ??= this.run().finally(() => { this.flight = undefined; });
    return this.flight;
  }

  /** Drop every lease. Calls fail closed until the next successful sync re-authorizes them. */
  invalidate(): void {
    this.leases.clear();
  }

  /** Live view: lease time, local authority and environment are checked on every call. */
  active(): ManagedSkill[] {
    const state = this.state;
    if (!state) return [];
    let now: number;
    try {
      const time = this.options.trust().time;
      if (!time.trusted) return [];
      now = time.now;
    } catch { return []; }
    return Object.values(state.active).flatMap(id => {
      const skill = this.loaded.get(id), entry = state.entries[id];
      if (!skill || (entry?.phase !== 'applied' && entry?.phase !== 'done')) return [];
      const lease = this.leases.get(leaseKey(skill.delivery));
      const live = this.options.authority(skill.delivery.target);
      const tombstone = state.removed?.[leaseKey(skill.delivery)];
      // A removal permit is never a lease: it blocks the skill immediately, before files are cleaned.
      if (!lease || lease.action === 'remove' || (tombstone && tombstone.revision >= skill.delivery.desiredRevision)
        || now < lease.issuedAt - 60_000 || now >= lease.expiresAt || !live || live.grantEpoch !== lease.grantEpoch
        || live.policyRevision !== lease.policyRevision || !this.options.available(skill.delivery.target, skill.manifest)) return [];
      const { grantEpoch, policyRevision, issuedAt, expiresAt } = lease;
      return [{ ...skill, ownerKind: entry.ownerKind ?? skill.ownerKind,
        delivery: { ...skill.delivery, grantEpoch, policyRevision, issuedAt, expiresAt } }];
    });
  }

  /** Local phase for diagnostics and tests. Contains no host paths. */
  phase(deliveryId: string): SkillInstallPhase | undefined {
    return this.state?.entries[deliveryId]?.phase;
  }

  /** Completed removals. A projection keeps their names reserved so a same-name fallback cannot appear. */
  removed(): RemovedSkill[] {
    return Object.values(this.state?.removed ?? {});
  }

  private async run() {
    if (!this.options.capabilities().includes(CAP_RESOURCES_V1)) return;
    await this.load();
    await this.flushReports();
    try { await this.pull(); } catch (error) {
      // Gateway refused this endpoint as a whole. Cached permits stop at once instead of running to their expiry.
      if (error instanceof Revoked) this.invalidate();
      throw error;
    }
    await this.renew();
    for (const entry of this.pending()) {
      try { await this.advance(entry); } catch (error) {
        if (error instanceof Transient) break;
        throw error;
      }
    }
    await this.flushReports();
    await this.present();
    await this.cleanup();
  }

  private pending() {
    return Object.values(this.state!.entries).filter(entry => working.includes(entry.phase))
      .sort((a, b) => a.delivery.desiredRevision - b.delivery.desiredRevision);
  }

  // ---- persistence ------------------------------------------------------------------------------

  private path(...parts: string[]) {
    const path = resolve(this.base!, ...parts);
    if (!path.startsWith(this.base! + sep)) throw new Failure('install-failed');
    return path;
  }

  private async load() {
    if (this.state) return;
    // Never create a substitute for a missing volume or parent. Only the final directory may be created, if allowed.
    if (this.options.createRoot !== false) {
      try { await mkdir(this.options.root); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw new Error('skill: root unavailable');
      }
    }
    try { await lstat(this.options.root); } catch { throw new Error('skill: root unavailable'); }
    const info = await lstat(this.options.root);
    const base = await realpath(this.options.root);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('skill: unsafe root');
    this.base = base;
    await mkdir(this.path('staging'), { recursive: true });
    await mkdir(this.path('releases'), { recursive: true });
    let state: State = { schema: 1, cursor: 0, entries: {}, active: {}, consumer: CONSUMER_FORMAT };
    try {
      state = JSON.parse(await readFile(this.path('state.json'), 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('skill: unreadable state');
    }
    if (state?.schema !== 1 || !platformInteger(state.cursor) || typeof state.entries !== 'object' || typeof state.active !== 'object') {
      throw new Error('skill: unreadable state');
    }
    if (typeof state.consumer !== 'number' || !platformInteger(state.consumer) || state.consumer < CONSUMER_FORMAT) {
      // Cursor 0 re-offers pending removals and current installs. Known deliveries only refresh their permits.
      Object.assign(state, { cursor: 0, consumer: CONSUMER_FORMAT });
    }
    this.state = state;
    for (const entry of Object.values(state.entries)) {
      // The pointer moves together with `applied`. An interrupted switch never became current.
      if (entry.phase === 'switching') entry.phase = 'verified';
    }
    for (const [key, id] of Object.entries(state.active)) {
      const entry = state.entries[id];
      try {
        if (!entry || !installing(entry)) throw new Failure('install-failed');
        this.loaded.set(id, await this.read(entry));
      } catch {
        // A tampered or missing tree is never served. It was already reported, so only local state changes.
        delete state.active[key];
        if (entry) Object.assign(entry, { phase: 'failed', error: 'digest-mismatch' });
      }
    }
    await this.save();
  }

  private async save() {
    const temp = this.path(`state.json.${randomBytes(6).toString('hex')}`);
    const handle = await open(temp, 'wx');
    try {
      await handle.writeFile(JSON.stringify(this.state));
      await handle.sync();
    } finally { await handle.close(); }
    await rename(temp, this.path('state.json'));
    await syncDirectory(this.base!);
  }

  /** Re-derive every fact from disk. The repacked bytes must equal the signed transport bundle. */
  private async read(entry: InstallEntry): Promise<ManagedSkill> {
    const directory = this.path('releases', entry.delivery.deliveryId);
    const rules = this.options.bundleRules ?? {};
    const bytes = await packSkillBundle(directory, rules);
    const facts = verifySkillBundle(bytes, rules);
    const { delivery } = entry;
    if (facts.treeDigest !== delivery.treeDigest || facts.manifestDigest !== delivery.manifestDigest
      || facts.bundleDigest !== delivery.bundleDigest || bytes.length !== delivery.bytes) throw new Failure('digest-mismatch');
    const body = await readFile(join(directory, 'SKILL.md'), 'utf8');
    return { delivery, manifest: facts.manifest, ownerKind: entry.ownerKind ?? 'personal', body, directory };
  }

  // ---- authorization ----------------------------------------------------------------------------

  private now() {
    const time = this.options.trust().time;
    if (!time.trusted) throw new Transient();
    return time.now;
  }

  /** Verify both signatures locally. Never trust HTTPS success or Gateway's description of the change. */
  private verify(signed: unknown, releases: unknown): PlatformResult<SkillDelivery> & { report?: boolean } {
    const parsed = parseSkillSigned(signed);
    if (!parsed || parsed.purpose === 'skill-release') return { ok: false, error: 'auth/purpose' };
    const { payload } = parsed;
    if (payload.target.targetKind !== this.options.kind || payload.target.targetId !== this.options.targetId) return { ok: false, error: 'auth/audience' };
    const authority = this.options.authority(payload.target);
    if (!authority) return { ok: false, error: 'auth/audience' };
    let context: SkillVerifyContext;
    try { context = this.options.trust(); } catch { return { ok: false, error: 'trust/stale' }; }
    const delivery = verifySkillDelivery(signed, { ...context, target: payload.target, ...authority });
    if (!delivery.ok) return { ...delivery, report: !transientAuth.has(delivery.error) };
    if (delivery.value.action === 'remove') return { ok: true, value: delivery.value };
    const value = delivery.value;
    const evidence = (Array.isArray(releases) ? releases : []).map(release => verifySkillRelease(release, context))
      .find(result => result.ok && result.value.releaseId === value.releaseId);
    if (!evidence?.ok || evidence.value.skillId !== value.skillId || evidence.value.manifestDigest !== value.manifestDigest
      || evidence.value.bundleDigest !== value.bundleDigest || evidence.value.treeDigest !== value.treeDigest
      || evidence.value.bytes !== value.bytes) return { ok: false, error: 'auth/invalid', report: true };
    return { ok: true, value };
  }

  private same(a: SkillDelivery, b: SkillDelivery) {
    if (a.action === 'remove' || b.action === 'remove') {
      return a.action === b.action && a.deliveryId === b.deliveryId && a.skillId === b.skillId
        && a.desiredRevision === b.desiredRevision && json(a.target) === json(b.target);
    }
    return a.action === b.action && a.deliveryId === b.deliveryId && a.skillId === b.skillId && a.desiredRevision === b.desiredRevision
      && a.releaseId === b.releaseId && a.treeDigest === b.treeDigest && a.bundleDigest === b.bundleDigest
      && a.manifestDigest === b.manifestDigest && a.bytes === b.bytes && json(a.target) === json(b.target);
  }

  private async call(method: 'plan' | 'download' | 'report' | 'status', data: never) {
    try { return await this.options.request(method, data); } catch (error) {
      if (gatewayCode(error) === 'permission/denied') throw new Revoked();
      if (gatewayCode(error)) throw Object.assign(new Error(gatewayCode(error)), { code: gatewayCode(error) });
      throw new Transient();
    }
  }

  /** Fresh permit for one known delivery. Its lease authorizes that skill on that exact target. */
  private async inspect(entry: Entry) {
    const { deliveryId } = entry.delivery;
    let response;
    try {
      response = await this.call('plan', { targetId: this.options.targetId, sinceRevision: this.state!.cursor, inspectDeliveryId: deliveryId } as never);
    } catch (error) {
      if (error instanceof Revoked) {
        this.revoke(entry);
        throw error;
      }
      throw new Transient();
    }
    const plan = planResponse(response);
    const result = plan?.signedChanges.length === 1 ? this.verify(plan.signedChanges[0], plan.releases) : undefined;
    if (!plan?.inspection || !result?.ok || !this.same(result.value, entry.delivery)) throw new Transient();
    entry.delivery = result.value;
    entry.ownerKind = plan.inspection.ownerKind;
    this.leases.set(leaseKey(result.value), result.value);
  }

  private revoke(entry: Entry) {
    const lease = this.leases.get(leaseKey(entry.delivery));
    if (lease?.deliveryId === entry.delivery.deliveryId) this.leases.delete(leaseKey(entry.delivery));
    if (working.includes(entry.phase)) entry.phase = 'revoked';
  }

  /** Local binding plus permit lifetime. Refresh near expiry rather than letting a download fail mid-way. */
  private async authorize(entry: Entry, fresh = false) {
    const live = this.options.authority(entry.delivery.target);
    if (!live) throw new Revoked();
    const now = this.now();
    if (fresh || live.grantEpoch !== entry.delivery.grantEpoch || live.policyRevision !== entry.delivery.policyRevision
      || now >= entry.delivery.expiresAt - 10_000) await this.inspect(entry);
    const current = this.options.authority(entry.delivery.target);
    if (!current || current.grantEpoch !== entry.delivery.grantEpoch || current.policyRevision !== entry.delivery.policyRevision) throw new Revoked();
  }

  // ---- plan --------------------------------------------------------------------------------------

  private async pull() {
    const state = this.state!;
    let since = state.cursor, hold = Number.MAX_SAFE_INTEGER;
    for (let page = 0; page < 50; page++) {
      const plan = planResponse(await this.call('plan', { targetId: this.options.targetId, sinceRevision: since, limit: 20 } as never));
      if (!plan) throw new Transient();
      for (const signed of plan.signedChanges) {
        const parsed = parseSkillSigned(signed);
        // Another endpoint's envelope is ignored rather than reported as ours.
        if (!parsed || parsed.purpose === 'skill-release'
          || parsed.payload.target.targetKind !== this.options.kind || parsed.payload.target.targetId !== this.options.targetId) continue;
        const result = this.verify(signed, plan.releases);
        const id = parsed.payload.deliveryId, entry = state.entries[id];
        if (!result.ok) {
          if (result.report && !entry) {
            // Never stage or remove anything for an envelope that failed verification. Record only the exact rejection.
            const payload = parsed.payload;
            state.entries[id] = { delivery: payload, phase: 'failed', error: 'signature-invalid' };
            this.queue(state.entries[id]!, payload.action === 'remove' ? { state: 'failed', error: 'signature-invalid' }
              : { state: 'failed', error: 'signature-invalid', releaseId: payload.releaseId });
          } else if (!result.report) hold = Math.min(hold, parsed.payload.desiredRevision - 1);
          continue;
        }
        const tombstone = state.removed?.[leaseKey(result.value)];
        // A delivery older than a completed removal cannot revive the skill.
        if (!entry && tombstone && tombstone.revision >= result.value.desiredRevision) continue;
        const start = result.value.action === 'remove' ? 'removing' : 'downloading';
        this.leases.set(leaseKey(result.value), result.value);
        if (!entry) state.entries[id] = { delivery: result.value, phase: start };
        else if (this.same(entry.delivery, result.value)) {
          entry.delivery = result.value;
          // A fresh verified permit for the same delivery supersedes a local revocation.
          if (entry.phase === 'revoked') Object.assign(entry, { phase: start, attempts: 0 });
        }
      }
      since = plan.nextRevision;
      state.cursor = Math.max(0, Math.min(plan.nextRevision, hold));
      await this.save();
      if (!plan.hasMore) break;
    }
  }

  /** Keep the installed version authorized by the newest permit for the same skill and target. */
  private async renew() {
    const state = this.state!;
    const latest = new Map<string, Entry>();
    for (const entry of Object.values(state.entries)) {
      const key = leaseKey(entry.delivery);
      if ((latest.get(key)?.delivery.desiredRevision ?? 0) > entry.delivery.desiredRevision) continue;
      latest.set(key, entry);
    }
    // A locally revoked newest delivery resumes only after Gateway re-authorizes that exact delivery.
    for (const entry of latest.values()) {
      if (entry.phase !== 'revoked' || !this.options.authority(entry.delivery.target)) continue;
      try { await this.inspect(entry); } catch (error) {
        if (error instanceof Revoked) continue;
        break;
      }
      Object.assign(entry, { phase: installing(entry) ? 'downloading' : 'removing', attempts: 0 });
    }
    for (const id of new Set(Object.values(state.active))) {
      const entry = state.entries[id];
      const newest = entry && latest.get(leaseKey(entry.delivery));
      if (!newest) continue;
      try { await this.inspect(newest); } catch (error) {
        if (error instanceof Revoked) continue;
        break;
      }
    }
    await this.save();
  }

  // ---- install -----------------------------------------------------------------------------------

  private async advance(entry: Entry) {
    try {
      await this.authorize(entry);
      if (!installing(entry)) {
        if (entry.phase === 'removing') await this.remove(entry);
        return;
      }
      const tombstone = this.state!.removed?.[leaseKey(entry.delivery)];
      if (tombstone && tombstone.revision >= entry.delivery.desiredRevision) {
        // Superseded by a removal while queued. Nothing was switched, so nothing is reported.
        entry.phase = 'removed';
        await this.save();
        return;
      }
      if (entry.phase === 'downloading') await this.download(entry);
      if (entry.phase === 'downloaded') await this.stage(entry);
      if (entry.phase === 'verified' || entry.phase === 'waiting') await this.activate(entry);
    } catch (error) {
      if (error instanceof Revoked) {
        this.revoke(entry);
        await this.save();
        return;
      }
      if (error instanceof Transient) {
        await this.save();
        throw error;
      }
      const reason = error instanceof Failure ? error.reason
        : (error as NodeJS.ErrnoException).code === 'ENOSPC' ? 'storage-full' : 'install-failed';
      await this.fail(entry, reason);
    }
  }

  private async fail(entry: Entry, error: string) {
    Object.assign(entry, { phase: 'failed', error });
    this.queue(entry, entry.delivery.action === 'remove' ? { state: 'failed', error } : { state: 'failed', error, releaseId: entry.delivery.releaseId });
    await this.save();
    await this.send(entry);
  }

  private async download(entry: InstallEntry): Promise<void> {
    const { deliveryId, releaseId, bytes, bundleDigest } = entry.delivery;
    const file = this.path('staging', `${deliveryId}.bundle`);
    const handle = await open(file, 'a+');
    try {
      let { size: offset } = await handle.stat();
      if (offset > bytes) {
        await handle.truncate(0);
        offset = 0;
      }
      while (offset < bytes) {
        await this.authorize(entry);
        const length = Math.min(SKILL_MAX_CHUNK_BYTES, bytes - offset);
        let chunk;
        try {
          chunk = await this.call('download', { deliveryId, releaseId, offset, length } as never);
        } catch (error) {
          // A permit may expire between plan and chunk. Re-obtain it once, then fail closed.
          if (gatewayCode(error) !== 'auth/expired') throw error;
          await this.authorize(entry, true);
          continue;
        }
        if (!platformExact(chunk, { bytes: x => typeof x === 'string' && /^[A-Za-z0-9_-]*$/.test(x), eof: x => typeof x === 'boolean' })) throw new Transient();
        const data = Buffer.from((chunk as { bytes: string }).bytes, 'base64url');
        if (data.length !== length || (chunk as { eof: boolean }).eof !== (offset + length >= bytes)) throw new Transient();
        // Positional writes make a repeated chunk idempotent.
        await handle.write(data, 0, length, offset);
        offset += length;
      }
      await handle.sync();
    } finally { await handle.close(); }
    const data = await readFile(file);
    if (data.length !== bytes || sha(data) !== bundleDigest) {
      await rm(file, { force: true });
      entry.attempts = (entry.attempts ?? 0) + 1;
      if (entry.attempts >= 2) throw new Failure('digest-mismatch');
      await this.save();
      return this.download(entry);
    }
    let facts;
    try { facts = unpackSkillBundle(data, this.options.bundleRules); } catch { throw new Failure('invalid-bundle'); }
    if (facts.manifestDigest !== entry.delivery.manifestDigest || facts.treeDigest !== entry.delivery.treeDigest) throw new Failure('digest-mismatch');
    Object.assign(entry, { phase: 'downloaded', slug: facts.manifest.slug });
    await this.save();
  }

  /** Same-volume staging below the consumer root. Files are written, never executed. */
  private async stage(entry: InstallEntry) {
    const { deliveryId } = entry.delivery;
    const bundle = this.path('staging', `${deliveryId}.bundle`);
    let facts;
    try { facts = unpackSkillBundle(await readFile(bundle), this.options.bundleRules); } catch {
      // The verified bundle vanished. Restart from a clean download.
      Object.assign(entry, { phase: 'downloading' });
      await this.save();
      throw new Transient();
    }
    const temp = this.path('staging', `${deliveryId}.tree-${randomBytes(6).toString('hex')}`);
    await mkdir(temp);
    for (const { path, data } of facts.files) {
      const target = resolve(temp, ...path.split('/'));
      if (!target.startsWith(temp + sep)) throw new Failure('invalid-bundle');
      await mkdir(resolve(target, '..'), { recursive: true });
      const handle = await open(target, 'wx');
      try {
        await handle.writeFile(data);
        await handle.sync();
      } finally { await handle.close(); }
    }
    const release = this.path('releases', deliveryId);
    await rm(release, { recursive: true, force: true });
    await rename(temp, release);
    await syncDirectory(this.path('releases'));
    Object.assign(entry, { phase: 'verified' });
    await this.save();
    await rm(bundle, { force: true });
  }

  private activeKey(entry: Entry, slug: string) {
    // One host exposes one active entry per name. A node isolates each account, Bot and space.
    return this.options.kind === 'host' ? slug : `${json(entry.delivery.target)}|${entry.delivery.skillId}`;
  }

  private dependencies(entry: InstallEntry, skill: ManagedSkill) {
    const platform = localPlatform();
    if (!platform || !skill.manifest.executors.includes(this.executor) || !skill.manifest.platforms.includes(platform)) {
      throw new Failure('unsupported-platform');
    }
    const target = json(entry.delivery.target);
    const installed = this.active().filter(item => json(item.delivery.target) === target && item.delivery.skillId !== skill.delivery.skillId);
    const closure = resolveSkillDependencies(skill.delivery.skillId, [...installed, skill].map(({ delivery, manifest }) =>
      ({ skillId: delivery.skillId, manifest })), { executor: this.executor, platform, invocation: this.executor === 'dsh' ? 'user' : 'model' });
    if (closure) return true;
    const waiting = new Set(this.pending().filter(other => json(other.delivery.target) === target).map(other => other.delivery.skillId));
    if (skill.manifest.requiresSkills.some(id => waiting.has(id) && id !== skill.delivery.skillId)) return false;
    throw new Failure('dependency-missing');
  }

  private async activate(entry: InstallEntry) {
    const state = this.state!;
    let skill: ManagedSkill;
    try { skill = await this.read(entry); } catch {
      Object.assign(entry, { phase: 'downloading', attempts: 0 });
      await this.save();
      throw new Transient();
    }
    const key = this.activeKey(entry, skill.manifest.slug);
    const previousId = state.active[key];
    const previous = previousId ? this.loaded.get(previousId) : undefined;
    // Never displace a different, still authorized skill of the same name. An unauthorized one no longer counts.
    if (previous && previous.delivery.skillId !== skill.delivery.skillId
      && this.active().some(item => item.delivery.deliveryId === previousId)) return this.defer(entry);
    if (previous && previous.delivery.desiredRevision > entry.delivery.desiredRevision) return this.fail(entry, 'install-failed');
    if (!this.dependencies(entry, skill)) return this.defer(entry);
    if (!this.options.available(entry.delivery.target, skill.manifest)) return this.defer(entry);
    if (this.options.validate && !this.options.validate(skill)) throw new Failure('invalid-bundle');
    if (this.options.idle && await this.options.idle(skill) !== true) return this.defer(entry);
    // Re-check Gateway immediately before switching. The previous version stays current on any doubt.
    await this.authorize(entry, true);
    skill = { ...skill, ownerKind: entry.ownerKind ?? skill.ownerKind, delivery: entry.delivery };
    entry.phase = 'switching';
    await this.save();
    let switched: boolean;
    try {
      switched = this.options.discover ? await this.options.discover(skill, previous) : true;
    } catch {
      await this.options.restore?.(previous, skill).catch(() => undefined);
      entry.phase = 'unknown';
      this.queue(entry, { state: 'unknown', releaseId: entry.delivery.releaseId });
      await this.save();
      return this.send(entry);
    }
    const live = this.options.authority(entry.delivery.target);
    if (!switched || !live || live.grantEpoch !== entry.delivery.grantEpoch || live.policyRevision !== entry.delivery.policyRevision) {
      await this.options.restore?.(previous, skill).catch(() => undefined);
      if (switched) throw new Revoked();
      return this.defer(entry);
    }
    state.active[key] = entry.delivery.deliveryId;
    this.loaded.set(entry.delivery.deliveryId, skill);
    this.presented.add(entry.delivery.deliveryId);
    entry.phase = 'applied';
    this.queue(entry, { state: 'applied', releaseId: entry.delivery.releaseId, observedDigest: entry.delivery.treeDigest });
    await this.save();
    await this.send(entry);
  }

  private async defer(entry: InstallEntry) {
    entry.phase = 'waiting';
    if (entry.reported !== 'deferred' && !entry.report) this.queue(entry, { state: 'deferred', releaseId: entry.delivery.releaseId });
    await this.save();
    await this.send(entry);
  }

  /**
   * Stop exposing the skill on this exact target, commit a tombstone, then report. Older entries of the same
   * skill are superseded. Trees are deleted later by `cleanup`, only below this consumer's own root.
   */
  private async remove(entry: Entry) {
    const state = this.state!;
    const { delivery } = entry;
    const key = leaseKey(delivery), target = json(delivery.target);
    const older = (other: Entry) => other !== entry && json(other.delivery.target) === target
      && other.delivery.skillId === delivery.skillId && other.delivery.desiredRevision < delivery.desiredRevision;
    let slug = state.removed?.[key]?.slug;
    for (const [name, id] of Object.entries(state.active)) {
      const current = state.entries[id];
      if (!current || !older(current)) continue;
      const skill = this.loaded.get(id);
      slug = skill?.manifest.slug ?? current.slug ?? slug;
      if (skill) {
        try { await this.options.retire?.(skill); } catch { /* The live view below already excludes it. */ }
      }
      delete state.active[name];
      this.loaded.delete(id);
      this.presented.delete(id);
    }
    for (const other of Object.values(state.entries)) {
      if (!older(other)) continue;
      slug ??= other.slug;
      // Gateway has superseded these deliveries. Their pending reports would only be refused.
      Object.assign(other, { phase: 'removed', report: undefined });
    }
    const revision = Math.max(state.removed?.[key]?.revision ?? 0, delivery.desiredRevision);
    state.removed = { ...state.removed, [key]: { target: delivery.target, skillId: delivery.skillId, revision, ...(slug ? { slug } : {}) } };
    entry.phase = 'removed';
    this.queue(entry, { state: 'removed' });
    await this.save();
    await this.send(entry);
  }

  /** Delete inactive trees that a newer success or removal superseded. Revoked and unknown entries stay for inspection. */
  private async cleanup() {
    const state = this.state!;
    const active = new Set(Object.values(state.active));
    const newest = new Map<string, number>();
    for (const entry of Object.values(state.entries)) {
      if (entry.phase !== 'done' && entry.phase !== 'applied' && entry.phase !== 'removed') continue;
      const key = leaseKey(entry.delivery);
      newest.set(key, Math.max(newest.get(key) ?? 0, entry.delivery.desiredRevision));
    }
    const stale = Object.entries(state.entries).filter(([id, entry]) => !entry.cleaned && !active.has(id) && !entry.report
      && isSkillResourceId(id, 'delivery') && id === entry.delivery.deliveryId
      && (entry.phase === 'removed' || ((entry.phase === 'done' || entry.phase === 'failed')
        && (newest.get(leaseKey(entry.delivery)) ?? 0) > entry.delivery.desiredRevision)));
    if (!stale.length) return;
    const quiet = this.options.quiet ? await this.options.quiet().catch(() => undefined) === true : !this.options.idle;
    if (!quiet) return;
    for (const [id, entry] of stale) {
      try {
        await this.discard(id);
        entry.cleaned = true;
      } catch { /* A locked file or changed tree is retried on the next pass. */ }
    }
    await this.save();
  }

  /** Remove only `releases/<deliveryId>` and the staging files named after that delivery. */
  private async discard(deliveryId: string) {
    const release = this.path('releases', deliveryId);
    try {
      const info = await lstat(release);
      if (info.isSymbolicLink() || !info.isDirectory() || await realpath(release) !== release) throw new Failure('install-failed');
      await rm(release, { recursive: true });
      await syncDirectory(this.path('releases'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    for (const name of await readdir(this.path('staging'))) {
      if (name === `${deliveryId}.bundle` || name.startsWith(`${deliveryId}.tree-`)) {
        await rm(this.path('staging', name), { recursive: true, force: true });
      }
    }
  }

  /** Re-register recovered versions after a restart, once Gateway has re-authorized them. */
  private async present() {
    if (!this.options.discover) return;
    const live = new Map(this.active().map(skill => [skill.delivery.deliveryId, skill]));
    for (const id of Object.values(this.state!.active)) {
      const skill = live.get(id);
      if (!skill || this.presented.has(id)) continue;
      if (this.options.idle && await this.options.idle(skill) !== true) continue;
      try {
        if (await this.options.discover(skill)) this.presented.add(id);
        else await this.options.restore?.(undefined, skill);
      } catch { await this.options.restore?.(undefined, skill).catch(() => undefined); }
    }
  }

  // ---- reports -----------------------------------------------------------------------------------

  private queue(entry: Entry, result: ReportResult) {
    const { deliveryId, desiredRevision } = entry.delivery;
    entry.report = { operationId: operationId(), deliveryId, desiredRevision, ...result } as SkillReport;
  }

  private async flushReports() {
    for (const entry of Object.values(this.state!.entries)) {
      if (!entry.report) continue;
      try { await this.send(entry); } catch (error) {
        if (error instanceof Transient) return;
        throw error;
      }
    }
  }

  /** Same operationId and body until confirmed. An ambiguous result is resolved through `status`, never by reinstalling. */
  private async send(entry: Entry) {
    const report = entry.report;
    if (!report) return;
    let confirmed = false;
    try {
      const result = await this.call('report', report as never);
      confirmed = platformExact(result, { revision: platformInteger });
    } catch (error) {
      if (gatewayCode(error) === 'revision/conflict' || gatewayCode(error) === 'operation/conflict') {
        confirmed = true;
        entry.reported = 'conflict';
      }
    }
    if (!confirmed) {
      const request = { method: 'report' as const, operationId: report.operationId };
      try {
        const status = await this.call('status', request as never);
        confirmed = isSkillStatus(status, request) && status.state === 'succeeded';
      } catch { /* Keep the exact report for the next sync. */ }
    }
    if (!confirmed) {
      await this.save();
      return;
    }
    if (entry.reported !== 'conflict' || report.state === 'applied') entry.reported = report.state;
    entry.report = undefined;
    if (entry.phase === 'applied') entry.phase = 'done';
    await this.save();
  }
}

function planResponse(value: unknown) {
  const plan = value as { signedChanges: unknown[]; releases?: unknown[]; nextRevision: number; resetRequired: boolean; hasMore?: boolean;
    inspection?: { ownerKind: SkillOwnerKind; state: string } };
  if (!plan || typeof plan !== 'object' || !Array.isArray(plan.signedChanges) || plan.signedChanges.length > 20
    || !platformInteger(plan.nextRevision) || typeof plan.resetRequired !== 'boolean'
    || (plan.hasMore !== undefined && typeof plan.hasMore !== 'boolean')
    || (plan.releases !== undefined && !Array.isArray(plan.releases))) return null;
  if (plan.inspection !== undefined && !platformExact(plan.inspection, { ownerKind: x => x === 'builtin' || x === 'shared' || x === 'personal',
    state: x => typeof x === 'string' })) return null;
  return plan;
}

async function syncDirectory(path: string) {
  try {
    const handle = await open(path, 'r');
    try { await handle.sync(); } finally { await handle.close(); }
  } catch { /* Windows cannot fsync a directory. Rename is still the commit point. */ }
}
