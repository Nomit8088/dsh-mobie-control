/** Owner-present C6 checks. Only the result of sealSetupRunLocal can leave this host. */
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { lstat, readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import {
  SETUP_EVIDENCE_TTL, SETUP_TERMINAL_STATES, SETUP_TOOLS_DIR, SETUP_VENV_DIR,
  buildSetupRecipe, environmentDigest, setupRecipeDigest, type EnvironmentSetupDelivery, type EnvironmentSetupRequests,
} from '@dsh-mobile/protocol';
import { environmentRootIdentity } from './environment-probe.ts';
import type { SetupHostContext } from './environment-setup-host.ts';
import {
  appendSetupSeal, isSetupRunSealed, lockSetupRun, readSetupJournal, setupIdentity, setupLockSnapshot,
  setupTreeDigest, type SetupJournal, type SetupLockOwner,
} from './environment-setup-journal.ts';
import { setupOccupancyResources } from './environment-setup-preview.ts';

export type SetupVerificationDelivery = EnvironmentSetupDelivery | (Pick<EnvironmentSetupDelivery,
  'runId' | 'accountId' | 'hostEpoch' | 'grantEpoch' | 'config' | 'configDigest' | 'request' | 'recipe' | 'recipeDigest' | 'approval'>
  & { phase: 'verify' });

/** Restart recovery deliberately cannot manufacture an executable or cancellable delivery. */
export async function recoverSetupDelivery(journalDir: string, runId: string): Promise<SetupVerificationDelivery | null> {
  try {
    const j = await readSetupJournal(journalDir, runId);
    if (!j || j === 'corrupt' || !j.verification) return null;
    const { config, request, approval } = j.verification, recipe = buildSetupRecipe(config, request);
    if (!recipe) return null;
    const { accountId, hostEpoch, grantEpoch } = j.binding;
    const d = { phase: 'verify' as const, runId, accountId, hostEpoch, grantEpoch, config, request, approval, recipe,
      configDigest: j.configDigest, recipeDigest: j.recipeDigest };
    return bound(d, j) ? d : null;
  } catch { return null; }
}

type ProcessState = 'exited' | 'running' | 'unknown';
export interface SetupVerificationDeps {
  journalDir: string;
  ctx: SetupHostContext;
  /** Trusted local interaction only. Return the authenticated owner account, never an administrator alias. */
  localOwner(delivery: SetupVerificationDelivery, action: 'verify' | 'seal'): Promise<string | null>;
  /** Must cover the entire run including orphaned descendants. PID absence alone is unknown. */
  inspectExecutor(input: { runId: string; journalSeq: number; owners: SetupLockOwner[] }):
    Promise<{ executor: ProcessState; descendants: ProcessState }>;
}
export interface SetupLocalEvidence {
  state: 'stopped-verified'; evidenceId: string; journalSeq: number; lockGeneration: number; verifiedAt: number; revision: string;
}
type Blocked = { state: 'blocked'; reason: 'owner' | 'journal' | 'executor' | 'resources' | 'occupancy' | 'changed' };
type Sealed = Omit<EnvironmentSetupRequests['evidence'], 'operationId'>;
const key = randomBytes(32); // A restart requires a fresh owner inspection, even if the permanent fence exists.
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const now = (deps: SetupVerificationDeps) => deps.ctx.now?.() ?? Date.now();

function bound(d: SetupVerificationDelivery, j: SetupJournal) {
  const a = d.approval, b = j.binding;
  return a && (d.phase === 'execute' || d.phase === 'cancel' || d.phase === 'verify') && d.runId === j.runId
    && a.runId === j.runId && a.approvalId === j.approvalId
    && a.accountId === b.accountId && d.accountId === b.accountId && a.hostId === b.hostId
    && d.recipe.hostId === b.hostId && d.config.instance.hostId === b.hostId && d.config.instance.instanceId === d.recipe.instanceId
    && a.hostEpoch === b.hostEpoch && d.hostEpoch === b.hostEpoch && a.grantEpoch === b.grantEpoch && d.grantEpoch === b.grantEpoch
    && a.environmentRevision === b.environmentRevision && d.config.environmentRevision === b.environmentRevision
    && a.recipeDigest === j.recipeDigest && d.recipeDigest === j.recipeDigest && a.configDigest === j.configDigest
    && d.configDigest === j.configDigest && environmentDigest(d.config) === j.configDigest
    && setupRecipeDigest({ ...d, environmentRevision: b.environmentRevision }) === j.recipeDigest
    && a.previewDigest === j.previewDigest && j.local.previewDigest === j.previewDigest
    && !SETUP_TERMINAL_STATES.includes(j.state);
}

// Walk from the verified root. A missing component proves absence, an indirect one proves nothing.
async function directory(root: string, path: string) {
  if (!path.startsWith(root + sep) || join(path) !== path) throw new Error('path-denied');
  let cursor = root;
  try {
    for (const name of relative(root, path).split(sep)) {
      cursor = join(cursor, name);
      if (!(await lstat(cursor)).isDirectory()) throw new Error('path-denied');
    }
    return await setupIdentity(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
const same = (a: Awaited<ReturnType<typeof directory>>, b: SetupJournal['local']['targetIdentity']) =>
  !!a && !!b && a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;

async function resourcesMatch(d: SetupVerificationDelivery, j: SetupJournal, ctx: SetupHostContext) {
  const l = j.local, root = ctx.mapping.roots[d.recipe.target.rootRef];
  if (!root || root.path !== l.rootPath || !l.rootIdentity || root.identity !== l.rootIdentity
    || await environmentRootIdentity(root.path) !== root.identity || l.targetPath !== join(root.path, d.recipe.target.relativePath)
    || l.venvPath !== join(l.targetPath, SETUP_VENV_DIR) || l.toolsPath !== join(root.path, SETUP_TOOLS_DIR)
    || j.steps.some(s => s.pending?.length)) return false;
  const all = j.steps.flatMap(s => s.resources);
  if (new Set(all.map(r => r.path)).size !== all.length) return false;
  const target = await directory(root.path, l.targetPath);
  if (l.targetState === 'absent') {
    if (target && !all.some(r => r.path === l.targetPath && r.kind === 'dir' && r.state === 'present')) return false;
  } else if (!['empty', 'existing-repo'].includes(l.targetState) || !same(target, l.targetIdentity)) return false;
  if (l.targetState === 'empty' && !all.some(r => r.path === l.targetPath && r.state === 'present')
    && (await readdir(l.targetPath)).length) return false;
  for (const r of all) {
    if (r.state === 'kept' || (r.kind === 'contents' && (r.path !== l.targetPath || l.targetState !== 'empty'))) return false;
    const id = await directory(root.path, r.path);
    if (r.state === 'removed') {
      if (r.kind === 'dir' ? !!id : !same(id, r) || (await readdir(r.path)).length) return false;
      continue;
    }
    const nested = all.filter(o => o.state === 'present' && o.path.startsWith(r.path + sep)).map(o => o.path);
    if (!same(id, r) || r.tree === 'unbounded' || await setupTreeDigest(r.path, nested) !== r.tree
      || !same(await directory(root.path, r.path), r)) return false;
  }
  return true;
}

async function inspect(d: SetupVerificationDelivery, deps: SetupVerificationDeps, revision: string, verifiedAt: number,
  action: 'verify' | 'seal', underLock: boolean): Promise<Blocked | { evidence: SetupLocalEvidence; fence: string; sealed: boolean }> {
  let reason: Blocked['reason'] = 'owner';
  try {
    if (!/^[a-f0-9]{64}$/.test(revision) || !d.approval || (action === 'verify' && await deps.localOwner(structuredClone(d), action) !== d.accountId))
      return { state: 'blocked', reason };
    const { ctx, journalDir } = deps;
    reason = 'journal';
    if (!(await lstat(journalDir)).isDirectory()) return { state: 'blocked', reason };
    const j = await readSetupJournal(journalDir, d.runId);
    if (!j || j === 'corrupt' || !bound(d, j)) return { state: 'blocked', reason };
    reason = 'executor';
    const locks = await setupLockSnapshot(journalDir, d.runId, underLock);
    const owners = [...locks.owners];
    if (j.writer && !owners.some(o => o.token === j.writer!.token && o.generation === j.writer!.generation)) owners.push(j.writer);
    if (!owners.length) return { state: 'blocked', reason };
    const { journalSeq } = j, lockGeneration = Math.max(...owners.map(o => o.generation));
    const fence = digest([j, locks.owners]);
    if (locks.seal && locks.seal !== fence) return { state: 'blocked', reason: 'changed' };
    const processes = await deps.inspectExecutor({ runId: j.runId, journalSeq, owners: structuredClone(owners) });
    if (processes.executor !== 'exited' || processes.descendants !== 'exited') return { state: 'blocked', reason };
    reason = 'resources';
    if (!await resourcesMatch(d, j, ctx)) return { state: 'blocked', reason };
    reason = 'occupancy';
    const resources = setupOccupancyResources(d.recipe, j.local.rootIdentity!, j.local.rootPath);
    // peek includes claims from this very run. acquire would silently adopt a crashed run's claim.
    if (await ctx.occupancy.peek?.(resources, { runId: j.runId }) !== 'free') return { state: 'blocked', reason };
    reason = 'changed';
    if (digest(await readSetupJournal(journalDir, j.runId)) !== digest(j)
      || digest(await setupLockSnapshot(journalDir, j.runId, underLock)) !== digest(locks)) return { state: 'blocked', reason };
    const evidenceId = createHmac('sha256', key).update(JSON.stringify([fence, revision, verifiedAt])).digest('hex');
    return { evidence: { state: 'stopped-verified', evidenceId, journalSeq, lockGeneration, verifiedAt, revision }, fence, sealed: !!locks.seal };
  } catch { return { state: 'blocked', reason }; }
}

export async function verifySetupRunLocal(delivery: SetupVerificationDelivery, deps: SetupVerificationDeps,
  revision: string): Promise<SetupLocalEvidence | Blocked> {
  const result = await inspect(structuredClone(delivery), deps, revision, now(deps), 'verify', false);
  return 'evidence' in result ? result.evidence : result;
}

export async function sealSetupRunLocal(delivery: SetupVerificationDelivery, deps: SetupVerificationDeps,
  evidence: SetupLocalEvidence, revision: string): Promise<Sealed | null> {
  const d = structuredClone(delivery), e = structuredClone(evidence);
  const fresh = (at: number) => Number.isSafeInteger(at) && Number.isSafeInteger(e.verifiedAt) && e.verifiedAt > 0
    && at >= e.verifiedAt && at - e.verifiedAt < SETUP_EVIDENCE_TTL;
  let unlock;
  try {
    if (e.state !== 'stopped-verified' || e.revision !== revision || !fresh(now(deps)) || !d.approval) return null;
    if (await deps.localOwner(structuredClone(d), 'seal') !== d.accountId || !fresh(now(deps))
      || !(await lstat(deps.journalDir)).isDirectory()) return null;
    const sealed = await isSetupRunSealed(deps.journalDir, d.runId);
    if (!sealed) {
      unlock = await lockSetupRun(deps.journalDir, d.runId);
      if (!unlock) return null;
    }
    const result = await inspect(d, deps, revision, e.verifiedAt, 'seal', !sealed);
    if (!('evidence' in result) || result.sealed !== sealed || result.evidence.evidenceId !== e.evidenceId
      || result.evidence.journalSeq !== e.journalSeq || result.evidence.lockGeneration !== e.lockGeneration || !fresh(now(deps))) return null;
    if (!sealed) await appendSetupSeal(deps.journalDir, d.runId, result.fence);
    const sealedAt = now(deps);
    if (!fresh(sealedAt)) return null;
    return { runId: d.runId, hostId: d.recipe.hostId, instanceId: d.recipe.instanceId, revision, recipeDigest: d.recipeDigest,
      approvalId: d.approval.approvalId, journalSeq: e.journalSeq, lockGeneration: e.lockGeneration, evidenceId: e.evidenceId,
      sealedAt, conclusion: 'stopped-verified' };
  } catch { return null; }
  finally { await unlock?.(); }
}
