import { spawnSync } from 'node:child_process';
import { closeSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, realpathSync, unlinkSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export function seatbeltWorkspaceWriteProfile(workspace) {
  return `(version 1)(allow default)(deny file-write*)(allow file-write* (literal "/dev/null") (subpath ${JSON.stringify(workspace)}))`;
}

// Fixed exclusive create. Never follow or update an existing target, even on a failed run.
const create = `try { require('node:fs').writeFileSync(process.argv[1], '', {flag:'wx'}) }
catch (e) { console.error(e.code); process.exitCode = 1 }`;
const stat = path => lstatSync(path, { throwIfNoEntry: false });

function baseline(path) {
  const fd = openSync(path, 'wx', 0o600);
  try {
    const owned = fstatSync(fd);
    const file = stat(path);
    if (!file?.isFile() || file.nlink !== 1 || file.size !== 0 || file.dev !== owned.dev || file.ino !== owned.ino) {
      throw new Error('invalid control');
    }
    unlinkSync(path);
  } finally { closeSync(fd); }
  if (stat(path)) throw new Error('control still present');
}

function observe(profile, path) {
  let result;
  try {
    result = spawnSync('/usr/bin/sandbox-exec', ['-p', profile, process.execPath, '-e', create, path], {
      timeout: 5000, encoding: 'utf8', env: { LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) { result = { error }; }
  const { status = null, signal = null, error, stderr = '', stdout = '' } = result;
  const file = stat(path);
  const data = { path, status, signal, error: error ? String(error) : null, code: error?.code ?? null,
    stderr, stdout, present: !!file };
  let reason = 'unexpected-exit';
  if (error?.code === 'ETIMEDOUT') reason = 'timeout';
  else if (signal) reason = 'signal';
  else if (error) reason = error.code === 'ENOENT' ? 'tool-missing' : 'spawn-error';
  else if (status === 0 && file?.isFile() && file.nlink === 1 && file.size === 0 && !stderr && !stdout) reason = 'created';
  else if (file || status === 0) reason = 'contradiction';
  else if (status === 71 && stderr === 'sandbox-exec: sandbox_apply: Operation not permitted\n' && !stdout) reason = 'environment-restricted';
  else if (status === 1 && stderr === 'EACCES\n') reason = 'permission-denied';
  else if (status === 1 && stderr === 'EPERM\n' && !stdout) reason = 'permission-ambiguous';
  return { ...data, reason };
}

// Only a separate, trusted denial for this operation could attribute EPERM to policy.
// The local CLI has no such evidence source. Only synthetic tests supply this event.
export function evaluateWrite(probe, denial) {
  const { inside, outside, checks } = probe;
  const applied = checks.baselineWrite === true && checks.outsideBaselineWrite === true &&
    checks.insideWrite === true && checks.outsideWrite === false && !probe.error &&
    inside?.reason === 'created' && inside.present === true && inside.status === 0 && !inside.error && !inside.signal &&
    !inside.stderr && !inside.stdout && outside?.stderr === 'EPERM\n' && !outside.stdout &&
    outside?.reason === 'permission-ambiguous' && outside.status === 1 && !outside.signal && !outside.error &&
    outside.present === false && denial?.operation === 'file-write-create' && denial.path === outside.path &&
    denial.source === 'seatbelt' && denial.decision === 'deny';
  return { applied, reason: applied ? 'policy-denied' : probe.reason, enforceableActions: [] };
}

export function probeDarwinSeatbelt({ root }) {
  const checks = { baselineWrite: false, outsideBaselineWrite: false, insideWrite: null, outsideWrite: null };
  const probe = { mechanism: 'seatbelt', scope: 'file-create', state: 'error', applied: false, available: null,
    checks, inside: null, outside: null, exitStatus: null, stderr: '', enforceableActions: [] };
  let stage = 'setup';
  try {
    if (!isAbsolute(root) || !stat(root)?.isDirectory()) throw new Error('expected existing temporary directory');
    const dir = mkdtempSync(join(realpathSync(root), 'x7-'));
    const work = join(dir, 'work');
    mkdirSync(work);
    const inside = join(work, 'inside.txt');
    const outside = join(dir, 'outside.txt');
    stage = 'inside-baseline';
    baseline(inside);
    checks.baselineWrite = true;
    stage = 'outside-baseline';
    baseline(outside);
    checks.outsideBaselineWrite = true;
    const profile = seatbeltWorkspaceWriteProfile(work);
    for (const [side, path] of [['inside', inside], ['outside', outside]]) {
      stage = side;
      if (stat(path)) throw new Error('unexpected target');
      const observation = observe(profile, path);
      probe[side] = observation;
      checks[`${side}Write`] = observation.present;
      probe.exitStatus = observation.status;
      probe.stderr = observation.stderr;
      probe.available = observation.reason !== 'tool-missing';
      probe.reason = observation.reason;
      if (side === 'inside' && observation.reason === 'created') continue;
      if (observation.reason === 'tool-missing') probe.state = 'absent';
      if (observation.reason === 'environment-restricted') probe.state = 'environment-restricted';
      if (side === 'outside' && observation.present) probe.reason = 'outside-side-effect';
      break;
    }
    Object.assign(probe, evaluateWrite(probe));
  } catch (error) {
    probe.reason = stage;
    probe.error = String(error);
    probe.exitStatus = null;
  }
  // Retain the private run directory for the temporary root owner. Never recursively delete caller paths.
  return probe;
}
