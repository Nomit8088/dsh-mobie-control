import { randomBytes } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { atomicWrite, check, deployment } from './upgrade-switch-docker.mjs';

function control(options, request = fetch, guard = action => action()) {
  const gate = join(options.gateDir, 'gate');
  const path = join(options.gateDir, 'token');
  const stat = lstatSync(path);
  check(stat.isFile() && stat.size <= 128 && (process.platform === 'win32' || !(stat.mode & 0o137)));
  const token = readFileSync(path, 'utf8').replace(/\r?\n$/, '');
  check(token.length === 43 && Buffer.from(token, 'base64url').toString('base64url') === token);
  const timeout = options.healthTimeoutMs ?? 120_000;
  const drain = options.drainTimeoutMs ?? 60_000;
  check([timeout, drain].every(t => Number.isSafeInteger(t) && t > 0 && t <= 300_000));

  async function call(action, operationId) {
    const response = await guard(() => request(`http://127.0.0.1:17991/internal/upgrade/${action}`, {
      method: operationId ? 'POST' : 'GET', redirect: 'error',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: operationId ? JSON.stringify({ operationId, timeoutMs: action === 'drain' ? drain : undefined }) : undefined,
      signal: AbortSignal.timeout(action === 'drain' ? drain + 10_000 : action === 'resume' ? timeout : 5000),
    }));
    check(response.status === 200 || (action === 'drain' && response.status === 409), 'upgrade/control');
    const status = await response.json();
    check(status.nodeId === options.targetId && (!operationId || status.operationId === operationId));
    return { status, busy: response.status === 409 };
  }

  async function health(port) {
    check(/^\d{1,5}$/.test(port));
    const res = await guard(() => request(`http://127.0.0.1:${port}/healthz`, { redirect: 'error', signal: AbortSignal.timeout(5000) }));
    if (!res.ok) return false;
    const body = await res.json();
    check(body.nodeId === options.targetId);
    return body.ok === true;
  }

  // Pin both files until release. Holding the original descriptors prevents inode
  // reuse; ctime also detects in-place serving -> isolated changes between probes.
  const fence = join(options.gateDir, 'isolation.lock');
  const pinned = new Map();
  function pin(file) {
    const fd = openSync(file, 'r');
    pinned.set(file, { fd, stat: fstatSync(fd, { bigint: true }) });
  }
  function close() {
    for (const { fd } of pinned.values()) closeSync(fd);
    pinned.clear();
  }
  function assertGate(state) {
    check(lstatSync(gate).isFile() && readFileSync(gate, 'utf8').replace(/\r?\n$/, '') === state, 'upgrade/gate');
    for (const [file, { stat }] of pinned) {
      const now = lstatSync(file, { bigint: true });
      check(now.dev === stat.dev && now.ino === stat.ino && now.ctimeNs === stat.ctimeNs && now.mtimeNs === stat.mtimeNs, 'upgrade/gate');
    }
    if (state === 'serving') check(!lstatSync(fence, { throwIfNoEntry: false }), 'upgrade/gate');
  }
  function isolate(operationId) {
    writeFileSync(fence, `${operationId}\n`, { flag: 'wx', mode: 0o644, flush: true });
    pin(fence);
    atomicWrite(gate, 'isolated\n'); // also syncs the parent directory
    pin(gate);
    assertGate('isolated');
  }
  function release() {
    assertGate('isolated');
    check(pinned.size === 2, 'upgrade/gate');
    close();
    unlinkSync(fence);
    atomicWrite(gate, 'serving\n');
  }

  async function probe(target, version, state) {
    const end = performance.now() + timeout;
    do {
      assertGate(state);
      try {
        const { status } = await call('status');
        check(['starting', 'failed', state].includes(status.state), 'upgrade/unexpected-state');
        if (status.state === state) {
          check(status.version === version && /^sha256:[a-f0-9]{64}$/.test(status.buildReference)
            && status.actualReference === status.buildReference, 'upgrade/version-mismatch');
          if (status.health === 'healthy' && (state === 'isolated' || status.reported === true) && await health(target.healthPort)) return status;
        }
      } catch (error) {
        if (error.name !== 'TimeoutError' && !(error instanceof TypeError && error.cause?.code)) throw error;
      }
      await delay(Math.min(500, Math.max(0, end - performance.now())));
    } while (performance.now() < end);
    check(false, 'upgrade/health-timeout');
  }

  return { call, health, probe, assertGate, isolate, release, close, set: state => atomicWrite(gate, `${state}\n`) };
}

async function current(host, api) {
  api.assertGate('serving');
  const target = await host.container();
  const { status } = await api.call('status');
  check(status.state === 'serving' && status.reported === true && status.version && status.actualReference === status.buildReference
    && /^sha256:[a-f0-9]{64}$/.test(status.buildReference) && await api.health(target.healthPort));
  await host.snapshot('preflight', '', status.version);
  return { ...status, currentReference: target.ref, currentVersion: status.version, containerId: target.id };
}

export async function inspectCurrent(options, { command, request } = {}) {
  return current(deployment(options, command), control(options, request));
}

// Only the agent calls this after verifying both signatures and persisting acceptance.
export async function executeUpgrade(options, intent, { report, command, request, guard = action => action() }) {
  let expectedGate = 'serving';
  const guarded = (action, renew) => guard(() => {
    api.assertGate(expectedGate);
    return action();
  }, renew);
  const api = control(options, request, guarded);
  const host = deployment(options, command, guarded);
  const { operationId, fromVersion, fromReference, toVersion, toReference, expectedAuthEpoch, buildReference } = intent;
  const point = `point_${randomBytes(12).toString('hex')}`;
  let rollbackReference = null, phase = 'running';
  let released = false, startingOld = false;
  function result(phase, errorCode = null, status, ref = null) {
    return { phase, errorCode, rollbackReference, rollbackEvidence: phase === 'rolled-back' ? 'verified' : null,
      actualVersion: status?.version ?? null, actualReference: ref, buildReference: status?.buildReference ?? null,
      health: status?.health ?? 'unknown' };
  }
  function original(s) {
    return s.version === fromVersion && s.buildReference === buildReference && s.authEpoch === expectedAuthEpoch
      && s.health === 'healthy' && s.busy === false && s.busyReasons?.length === 0;
  }
  async function release(target, version, build) {
    const isolated = await api.probe(target, version, 'isolated');
    check(!build || isolated.buildReference === build);
    await host.snapshot('check', '', fromVersion);
    await report(phase, { rollbackReference });
    check((await host.container(target.ref)).id === target.id);
    await guarded(() => {
      // From this point even a lost resume acknowledgement can mean live business writes.
      released = true;
      api.release();
      expectedGate = 'serving';
    }, true);
    await api.call('resume', operationId);
    const serving = await api.probe(target, version, 'serving');
    check(serving.buildReference === isolated.buildReference && (await host.container(target.ref)).id === target.id);
    return serving;
  }
  try {
    host.pinned(toReference);
    await report('draining');
    const before = await current(host, api);
    if (before.currentReference !== fromReference || !original(before)) return result('failed', 'upgrade/busy-or-changed');
    await guarded(() => api.set('draining'), true);
    expectedGate = 'draining';
    const { status, busy } = await api.call('drain', operationId);
    if (busy) {
      check(status.state === 'draining');
      await guarded(() => api.set('serving'), true);
      expectedGate = 'serving';
      check((await api.call('resume', operationId)).status.state === 'serving');
      return result('failed', 'upgrade/busy');
    }
    check(status.state === 'drained' && original(status));
    api.assertGate('draining');
    check((await host.container(fromReference)).id === before.containerId);
    await host.stop(before.containerId);
    await guarded(() => api.isolate(operationId), true);
    expectedGate = 'isolated';
    const created = await host.snapshot('create', point, fromVersion);
    async function verify() {
      const v = await host.snapshot('verify', point, fromVersion);
      check(/^rp_[a-f0-9]{24}$/.test(v.id) && v.id === created.id && v.versions.runtime === fromVersion
        && /^[a-f0-9]{64}$/.test(v.manifestSha256) && v.manifestSha256 === created.manifestSha256, 'upgrade/restore-point');
    }
    await verify();
    rollbackReference = created.id;
    await report('running', { rollbackReference });
    let failure;
    try {
      await host.pull(toReference);
      await host.image(toReference);
      await host.snapshot('check', '', fromVersion);
      await report('running', { rollbackReference });
      api.assertGate('isolated');
      const target = await host.start(toReference);
      phase = 'verifying';
      await report(phase, { rollbackReference });
      const serving = await release(target, toVersion);
      return result('reconciled', null, serving, toReference);
    } catch (error) {
      if (released || !['upgrade/pull-failed', 'upgrade/start-failed', 'upgrade/health-timeout'].includes(error.code)) throw error;
      api.assertGate('isolated');
      failure = error.code;
    }
    await report(phase, { rollbackReference });
    api.assertGate('isolated');
    await host.stopCandidate(toReference);
    api.assertGate('isolated');
    await verify();
    api.assertGate('isolated');
    await host.image(fromReference);
    await host.snapshot('check', '', fromVersion);
    const restored = await host.snapshot('restore', point, fromVersion);
    api.assertGate('isolated');
    check(restored.restorePointId === rollbackReference && restored.state === 'complete');
    startingOld = true;
    const old = await host.start(fromReference);
    const serving = await release(old, fromVersion, buildReference);
    return result('rolled-back', failure, serving, fromReference);
  } catch (error) {
    if (startingOld && !released) {
      try { await host.stopCandidate(toReference); }
      catch { return result('unknown', 'upgrade/rollback-stop-unknown'); }
    }
    if (error.code === 'cancelled' && !rollbackReference) return result('cancelled');
    return result('unknown', /^upgrade\/[a-z-]+$/.test(error.code) ? error.code : 'upgrade/switch-unknown');
  } finally {
    api.close(); // An interrupted switch deliberately leaves the persistent fence in place.
  }
}
