import { randomBytes } from 'node:crypto';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import {
  CAP_ENVIRONMENT_SETUP_V1, ENVIRONMENT_SETUP_HEADER, ENVIRONMENT_SETUP_PATHS, parseEnvironmentSetupRequest, platformCanonicalJson, platformExact,
  verifyEnvironmentSetupDelivery, type EnvironmentSetupDelivery, type EnvironmentSetupRequests, type SetupJournalReport, type SetupPreview, type SetupReason
} from '@dsh-mobile/protocol';
import type { SetupHostContext, SetupLocalMapping, SetupOccupancy, SetupWorkspaceRegistry } from './environment-setup-host.ts';
import { signPlatformRequest } from './platform-http.ts';
import type { SetupVerificationDelivery, SetupVerificationDeps, SetupLocalEvidence } from './environment-setup-verification.ts';
import type { EnvironmentChannel } from './platform-environments.ts';

export type SetupControl = 'continue' | 'cancel' | 'stop' | 'offline';
/** Execution is injected. Production wiring passes none, so approved runs are never executed by this build. */
export interface SetupExecutorPort {
  run(delivery: EnvironmentSetupDelivery, checkpoint: (journal: SetupJournalReport) => Promise<SetupControl>):
    Promise<{ report: SetupJournalReport | null; persisted: boolean; reason?: SetupReason }>;
}
/** Admission refusals that a later delivery of the same approval cannot cure. Transient ones stay silent and retry. */
const FINAL_REFUSALS: readonly SetupReason[] = ['preview-changed', 'target-not-empty', 'target-indirect', 'existing-environment',
  'environment-mismatch', 'path-denied', 'mapping-missing', 'volume-changed', 'volume-missing', 'source-changed', 'digest-mismatch'];
export interface SetupSyncDeps {
  /** The owner's environment mapping file; only its `roots` and `setup` sections are read here. */
  mappingFile: string;
  parseMapping(value: unknown): SetupLocalMapping | null;
  preview(delivery: EnvironmentSetupDelivery, ctx: SetupHostContext): Promise<{ preview: SetupPreview }>;
  workspaces: SetupWorkspaceRegistry;
  occupancy: SetupOccupancy;
  executor?: SetupExecutorPort;
  host?: Pick<SetupHostContext, 'platform' | 'arch' | 'freeBytes' | 'rosetta'>;
}
type Report = EnvironmentSetupRequests['report'];
type Unavailable = Error & { unavailable?: true };
const unavailable = (message: string): Unavailable => Object.assign(new Error(message), { unavailable: true as const });

async function readMapping(file: string, parse: SetupSyncDeps['parseMapping']) {
  if (!isAbsolute(file)) return null;
  const handle = await open(file, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > 1024 * 1024) return null;
    return parse(JSON.parse(await handle.readFile('utf8')));
  } finally { await handle.close(); }
}

function setupChannel(channel: EnvironmentChannel) {
  const initial = channel.authority();
  if (!initial) return;
  // Routine policy renewal only bumps policyRevision: a delivery signed for the old revision stops verifying
  // (the run pauses and resumes from the next sweep), but it is not a revocation.
  function current() {
    const live = channel.authority();
    if (!live || live.hostId !== initial!.hostId || live.accountId !== initial!.accountId || live.hostEpoch !== initial!.hostEpoch
      || live.grantEpoch !== initial!.grantEpoch || live.issuer !== initial!.issuer)
      throw new Error('environment-setup: authority changed');
    return live;
  }
  const authorized = () => { try { current(); return true; } catch { return false; } };
  async function send(method: 'plan' | 'report' | 'evidence', body: unknown, retry = true): Promise<{ status: number; json?: unknown }> {
    const payload = parseEnvironmentSetupRequest(method, body);
    if (!payload) throw new Error('environment-setup: invalid request');
    const path = ENVIRONMENT_SETUP_PATHS[method], live = current();
    const request = await signPlatformRequest(channel.transport, channel.signer, {
      method: 'POST', path, payload,
      identity: { hostId: live.hostId, deviceId: null, registrationId: null, publicKey: null }, resources: { platformId: live.issuer, time: () => current().time },
    }).catch(error => {
      // An old Gateway has no such path: stay read-only and quiet.
      if ((error as { challengeStatus?: number }).challengeStatus === 404) throw unavailable('environment-setup: unsupported');
      throw error;
    });
    current();
    let response;
    try { response = await channel.transport.send({ method: 'POST', path, ...request }); }
    catch {
      // Reconcile a lost report with the original operation and a fresh proof.
      if (method !== 'plan' && retry) return send(method, body, false);
      throw unavailable('environment-setup: unavailable');
    }
    current();
    if (response.headers[ENVIRONMENT_SETUP_HEADER] !== CAP_ENVIRONMENT_SETUP_V1) throw unavailable('environment-setup: unsupported');
    return { status: response.status, ...(response.status === 200 ? { json: response.json() } : {}) };
  }
  return { current, authorized, send };
}

/** Local, explicit second action only. Never send owner credentials, process data or a local journal. */
export async function sealAndReportSetup(channel: EnvironmentChannel, delivery: SetupVerificationDelivery,
  deps: SetupVerificationDeps, evidence: SetupLocalEvidence, revision: string) {
  const connection = setupChannel(channel);
  if (!connection) return false;
  const d = structuredClone(delivery), live = connection.current();
  if (d.accountId !== live.accountId || d.recipe.hostId !== live.hostId || d.grantEpoch !== live.grantEpoch
    || d.hostEpoch !== live.hostEpoch || !live.time.trusted) return false;
  const { sealSetupRunLocal } = await import('./environment-setup-verification.ts');
  const sealed = await sealSetupRunLocal(d, deps, evidence, revision);
  if (!sealed) return false;
  // From this point even a lost response or a stale revision must leave the local seal intact.
  try {
    const reply = await connection.send('evidence', { ...sealed, operationId: 'op_' + randomBytes(16).toString('hex') });
    return reply.status === 200 && platformExact(reply.json, { runId: v => v === d.runId, evidenceId: v => v === sealed.evidenceId });
  } catch { return false; }
}

/** Local host console only. No transport method exposes the dialog or accepts an owner identity. */
export async function inspectSetupOnHost(channel: EnvironmentChannel, deps: SetupVerificationDeps,
  runId: string, revision: string, dialog: { question(prompt: string): Promise<string> }) {
  const { recoverSetupDelivery, verifySetupRunLocal } = await import('./environment-setup-verification.ts');
  const plan = await recoverSetupDelivery(deps.journalDir, runId);
  if (!plan) return '无法核实。请检查原主机回执和运行号，保留占用。';
  const result = await verifySetupRunLocal(plan, deps, revision);
  if (result.state === 'blocked') return ({
    owner: '请由本人在原主机登录并刷新修订。', journal: '请核对原始回执和审批。', executor: '请核实原执行者和全部后代已退出。',
    resources: '请核对原卷、目录和外部修改。', occupancy: '请核对共享资源占用。', changed: '核实期间状态变化，请刷新重试。',
  })[result.reason] + '未结清。';
  const answer = await dialog.question(`主机 ${plan.recipe.hostId}，实例 ${plan.recipe.instanceId}，运行 ${runId}，回执 ${result.journalSeq}，锁代次 ${result.lockGeneration}。已核实退出且无占用。输入完整运行号永久封存并上报，直接回车只读退出。`);
  if (answer !== runId) return '本次仅核实，未上报。';
  return await sealAndReportSetup(channel, plan, deps, result, revision)
    ? '已封存。请刷新本人管理台并单独确认结清。' : '未确认上报结果。保留占用及已有封存，刷新后重新核实。';
}

/** One serial sweep. A delivery is used only while the host authority it was signed for is unchanged. */
export async function syncEnvironmentSetup(channel: EnvironmentChannel, deps: SetupSyncDeps) {
  const connection = setupChannel(channel);
  if (!connection) return;
  const { current, authorized, send } = connection;
  async function report(body: Report) {
    const r = await send('report', body);
    if (r.status !== 200) return { status: r.status };
    const valid = body.phase === 'preview'
      ? platformExact(r.json, { runId: v => v === body.runId, state: v => v === 'previewed' || v === 'blocked' })
      : platformExact(r.json, { runId: v => v === body.runId, journalSeq: v => v === body.journal.journalSeq, control: v => v === 'continue' || v === 'cancel' || v === 'stop' });
    if (!valid) throw new Error('environment-setup: unknown receipt');
    // An execute/cancel answer must name its decision; never default a missing/unknown field to continue.
    if (body.phase === 'preview') return { status: 200 };
    return { status: 200, control: (r.json as { control: SetupControl }).control };
  }
  const operation = () => 'op_' + randomBytes(16).toString('hex');
  let cursor: string | undefined;
  const seen = new Set<string>();
  do {
    const page = await send('plan', cursor ? { cursor } : {});
    if (page.status !== 200 || !page.json || typeof page.json !== 'object' || !platformExact(page.json, {
      items: x => Array.isArray(x) && x.length <= 1,
      ...(Object.hasOwn(page.json, 'nextCursor') ? { nextCursor: (x: unknown) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x) } : {}),
    })) throw new Error('environment-setup: invalid page');
    const { items, nextCursor } = page.json as { items: unknown[]; nextCursor?: string };
    cursor = nextCursor;
    if (!items.length && cursor) throw new Error('environment-setup: empty page');
    for (const item of items) {
      const delivery = verifyEnvironmentSetupDelivery(item, current());
      if (!delivery || seen.has(delivery.runId)) throw new Error('environment-setup: invalid delivery');
      seen.add(delivery.runId);
      const base = { runId: delivery.runId, deliverySeq: delivery.deliverySeq, recipeDigest: delivery.recipeDigest };
      if (delivery.phase === 'preview') {
        const mapping = await readMapping(deps.mappingFile, deps.parseMapping).catch(() => null);
        // Without a valid local mapping nothing is observed and nothing is reported as present.
        if (!mapping) continue;
        const { preview } = await deps.preview(delivery, {
          ...deps.host, mapping, workspaces: deps.workspaces, occupancy: deps.occupancy,
          now: () => current().time.now, executor: deps.executor ? 'enabled' : 'disabled',
        });
        if (!verifyEnvironmentSetupDelivery(item, current())) throw new Error('environment-setup: expired delivery');
        await report({ operationId: operation(), ...base, phase: 'preview', preview });
        continue;
      }
      // Execute and cancel deliveries need the injected executor. A preview-only host never writes.
      if (!deps.executor || !delivery.approval) continue;
      const approvalId = delivery.approval.approvalId, sent = new Map<string, string>();
      const checkpoint = async (journal: SetupJournalReport): Promise<SetupControl> => {
        if (!authorized()) return 'stop';
        // An expired signed delivery pauses at the boundary; the next sweep resumes from the journal.
        if (!verifyEnvironmentSetupDelivery(item, current())) return 'offline';
        // The same journal snapshot keeps its operation id, so a retried report is an exact replay.
        const snapshot = platformCanonicalJson(journal);
        const operationId = sent.get(snapshot) ?? operation();
        sent.set(snapshot, operationId);
        try {
          const r = await report({ operationId, ...base, phase: delivery.phase === 'cancel' ? 'cancel' : 'execute', approvalId, journal });
          if (r.status === 403) return 'stop';
          if (r.status !== 200) return 'offline';
          return r.control!;
        } catch { return authorized() ? 'offline' : 'stop'; }
      };
      const result = await deps.executor.run(delivery, checkpoint);
      if (!result.report) continue;
      // A host that stopped or finished earlier (for example before a lost receipt or a restart) reports its state again.
      // Nothing was written for a final admission refusal; tell the owner once why this approval will never run.
      const settled = result.persisted ? !sent.has(platformCanonicalJson(result.report))
        : result.report.state === 'failed' && !!result.reason && FINAL_REFUSALS.includes(result.reason);
      if (settled) await checkpoint(result.report);
    }
  } while (cursor);
}

export function startEnvironmentSetup(channel: EnvironmentChannel, deps: SetupSyncDeps) {
  let stopped = false, running: Promise<void> | undefined;
  const guarded = { ...channel, authority: () => stopped ? undefined : channel.authority() };
  const poll = () => {
    if (stopped || running) return;
    // Failures, an old Gateway included, leave the host unchanged until the next sweep.
    running = syncEnvironmentSetup(guarded, deps).catch(() => undefined).finally(() => { running = undefined; });
  };
  const timer = setInterval(poll, 60_000);
  timer.unref(); poll();
  return async () => { stopped = true; clearInterval(timer); await running; };
}
