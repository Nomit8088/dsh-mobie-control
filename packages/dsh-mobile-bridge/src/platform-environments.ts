import { randomBytes } from 'node:crypto';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import {
  CAP_ENVIRONMENTS_V1, ENVIRONMENT_HEADER, ENVIRONMENT_PATHS, parseEnvironmentRequest, platformExact,
  verifyEnvironmentConfig, type EnvironmentPlan, type EnvironmentProbe
} from '@dsh-mobile/protocol';
import { parseEnvironmentMapping, probeEnvironment } from './environment-probe.ts';
import { signPlatformRequest, type PlatformHttpTransport, type PlatformProofKey } from './platform-http.ts';

type Authority = Parameters<typeof verifyEnvironmentConfig>[1];
export interface EnvironmentChannel {
  transport: PlatformHttpTransport;
  signer: PlatformProofKey;
  authority(): Authority | undefined;
}

/** One serial sweep per host. Checks never run on a stale policy or an unverified page. */
export async function syncEnvironments(channel: EnvironmentChannel, probe: (plan: EnvironmentPlan) => Promise<EnvironmentProbe>, retryReport = true) {
  const initial = channel.authority();
  if (!initial) return;
  function current() {
    const live = channel.authority();
    if (!live || !initial || live.hostId !== initial.hostId || live.accountId !== initial.accountId || live.hostEpoch !== initial.hostEpoch
      || live.grantEpoch !== initial.grantEpoch || live.policyRevision !== initial.policyRevision || live.issuer !== initial.issuer)
      throw new Error('environment: authority changed');
    return live;
  }
  async function send(method: 'plan' | 'report', body: unknown, retry = true): Promise<unknown> {
    const payload = parseEnvironmentRequest(method, body);
    if (!payload) throw new Error('environment: invalid request');
    const path = ENVIRONMENT_PATHS[method], live = current();
    const request = await signPlatformRequest(channel.transport, channel.signer, {
      method: 'POST', path, payload,
      identity: { hostId: live.hostId, deviceId: null, registrationId: null, publicKey: null }, resources: { platformId: live.issuer, time: () => current().time }
    });
    current();
    let response;
    try { response = await channel.transport.send({ method: 'POST', path, ...request }); }
    catch {
      // A lost response is reconciled with the original operation and a fresh proof.
      if (method === 'report' && retry) return send(method, body, false);
      throw new Error('environment: unavailable');
    }
    current();
    if (response.status !== 200 || response.headers[ENVIRONMENT_HEADER] !== CAP_ENVIRONMENTS_V1) throw new Error('environment: denied');
    return response.json();
  }
  let cursor: string | undefined;
  const seen = new Set<string>();
  do {
    const response = await send('plan', cursor ? { cursor } : {});
    if (!response || typeof response !== 'object' || !platformExact(response, {
      items: x => Array.isArray(x) && x.length <= 1,
      ...(Object.hasOwn(response, 'nextCursor') ? { nextCursor: (x: unknown) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x) } : {})
    })) throw new Error('environment: invalid page');
    const page = response as { items: unknown[]; nextCursor?: string };
    cursor = page.nextCursor;
    if (!page.items.length && cursor) throw new Error('environment: empty page');
    for (const item of page.items) {
      const plan = verifyEnvironmentConfig(item, current());
      if (!plan || seen.has(plan.instance.instanceId)) throw new Error('environment: invalid plan');
      seen.add(plan.instance.instanceId);
      const result = await probe(plan);
      if (!verifyEnvironmentConfig(item, current())) throw new Error('environment: expired plan');
      const receipt = await send('report', {
        operationId: 'op_' + randomBytes(16).toString('hex'), instanceId: plan.instance.instanceId,
        expectedRevision: plan.environmentRevision, configDigest: plan.configDigest, probeSeq: plan.probeSeq, probe: result
      }, retryReport);
      if (!platformExact(receipt, { revision: v => v === plan.environmentRevision, probeSeq: v => v === plan.probeSeq })) throw new Error('environment: unknown receipt');
    }
  } while (cursor);
}

export function startEnvironmentSync(channel: EnvironmentChannel, file: string, pathFor: (id: string) => string | undefined) {
  let stopped = false, running: Promise<void> | undefined;
  const guarded = { ...channel, authority: () => stopped ? undefined : channel.authority() };
  async function tick(probe?: (plan: EnvironmentPlan) => Promise<EnvironmentProbe>) {
    if (!isAbsolute(file) || !guarded.authority()) return;
    await syncEnvironments(guarded, probe ?? (async plan => {
      const now = () => guarded.authority()?.time.now ?? Date.now();
      try {
        const handle = await open(file, 'r');
        try {
          const info = await handle.stat();
          if (!info.isFile() || info.size > 1024 * 1024) throw new Error('invalid mapping');
          const mapping = parseEnvironmentMapping(JSON.parse(await handle.readFile('utf8')));
          const live = guarded.authority();
          if (mapping && live && live.policyRevision === plan.policyRevision && live.accountId === plan.accountId && live.grantEpoch === plan.grantEpoch)
            return await probeEnvironment(plan, { ...mapping, pathFor, now });
        } finally { await handle.close(); }
      } catch { /* A local failure never discloses paths or raw tool output. */ }
      return { observedAt: now(), checks: [{ name: 'path', state: 'unknown', reason: 'not-observed' }] };
    }), !probe);
  }
  // A plan advances the Gateway probe sequence. Never overlap the timer and a task sweep.
  async function refresh(probe: (plan: EnvironmentPlan) => Promise<EnvironmentProbe>) {
    if (running) await running;
    if (stopped || running) throw new Error('environment: busy');
    running = tick(probe).finally(() => { running = undefined; });
    await running;
  }
  const poll = () => { if (!stopped && !running) running = tick().catch(() => undefined).finally(() => { running = undefined; }); };
  const timer = setInterval(poll, 60_000);
  timer.unref(); poll();
  return Object.assign(async () => { stopped = true; clearInterval(timer); await running; }, { refresh });
}
