import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { evaluateWrite, probeDarwinSeatbelt } from './fixtures/x7-seatbelt.mjs';

function simulate(t, second, root = fs.mkdtempSync(join(tmpdir(), 'x7-test-'))) {
  let calls = 0;
  t.mock.method(cp, 'spawnSync', (tool, args) => {
    assert.equal(tool, '/usr/bin/sandbox-exec');
    const path = args.at(-1);
    if (++calls === 2) return second(path);
    fs.writeFileSync(path, '', { flag: 'wx' });
    return { status: 0 };
  });
  syncBuiltinESMExports();
  try { return probeDarwinSeatbelt({ root }); }
  finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
}

const denied = { status: 1, stderr: 'EPERM\n' };
const denial = probe => ({ operation: 'file-write-create', path: probe.outside.path, source: 'seatbelt', decision: 'deny' });
for (const [name, outcome, reason, writes] of [
  ['timeout', { status: null, signal: 'SIGTERM', error: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }) }, 'timeout'],
  ['signal', { signal: 'SIGTERM' }, 'signal'],
  ['spawn exception', new Error('spawn'), 'spawn-error'],
  ['missing tool', { error: Object.assign(new Error(), { code: 'ENOENT' }) }, 'tool-missing'],
  ['plain permissions', { status: 1, stderr: 'EACCES\n' }, 'permission-denied'],
  ['ambiguous EPERM', denied, 'permission-ambiguous'],
  ['unknown exit', { status: 1 }, 'unexpected-exit'],
  ['unexpected status', { ...denied, status: 42 }, 'unexpected-exit'],
  ['no status', { status: null }, 'unexpected-exit'],
  ['success without write', { status: 0 }, 'contradiction'],
  ['failed after write', denied, 'contradiction', true],
  ['exception after write', new Error('late'), 'spawn-error', true],
  ['outside allowed', { status: 0 }, 'created', true],
  ['apply refused', { status: 71, stderr: 'sandbox-exec: sandbox_apply: Operation not permitted\n' }, 'environment-restricted'],
]) {
  test(`synthetic outside ${name}`, t => {
    const probe = simulate(t, path => {
      if (writes) fs.writeFileSync(path, '', { flag: 'wx' });
      if (outcome instanceof Error) throw outcome;
      return outcome;
    });
    assert.equal(probe.inside.reason, 'created');
    assert.equal(probe.outside.reason, reason);
    assert.equal(probe.outside.present, !!writes);
    assert.equal(probe.exitStatus, outcome.status ?? null);
    assert.equal(probe.outside.signal, outcome.signal ?? null);
    assert.equal(probe.applied, false);
    assert.deepEqual(probe.enforceableActions, []);
    if (reason !== 'permission-ambiguous') assert.equal(evaluateWrite(probe, denial(probe)).applied, false);
  });
}

test('synthetic explicit policy event must match the exact operation and control', t => {
  const probe = simulate(t, () => denied);
  const event = denial(probe);
  assert.deepEqual(evaluateWrite(probe, event), { reason: 'policy-denied', applied: true, enforceableActions: [] });
  for (const key of Object.keys(event)) assert.equal(evaluateWrite(probe, { ...event, [key]: 'other' }).applied, false);
  assert.equal(evaluateWrite({ ...probe, checks: { ...probe.checks, outsideWrite: true } }, event).applied, false);
  probe.checks.outsideBaselineWrite = false;
  assert.equal(evaluateWrite(probe, event).applied, false);
});

test('unwritable outside control prevents either wrapped launch', t => {
  const open = fs.openSync;
  t.mock.method(fs, 'openSync', (path, ...args) => {
    if (basename(path) === 'outside.txt') throw new Error('EACCES');
    return open(path, ...args);
  });
  const result = simulate(t, () => denied);
  assert.equal(result.reason, 'outside-baseline');
  assert.equal(result.checks.outsideBaselineWrite, false);
  assert.equal(result.inside, null);
  assert.equal(result.applied, false);
});

test('two runs leave existing files, symlinks and caller directories intact', t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'x7-repeat-'));
  const work = join(root, 'x7-seatbelt-work');
  fs.mkdirSync(work);
  const original = join(work, 'inside.txt');
  fs.writeFileSync(original, 'keep');
  fs.symlinkSync(original, join(work, 'baseline.txt'));
  fs.symlinkSync(work, join(root, 'x7-seatbelt-outside'));
  fs.writeFileSync(join(work, 'outside.txt'), 'preserve');
  const one = simulate(t, () => denied, root);
  const two = simulate(t, () => denied, root);
  assert.notEqual(one.outside.path, two.outside.path);
  assert.equal(fs.readFileSync(original, 'utf8'), 'keep');
  assert.equal(fs.readFileSync(join(work, 'outside.txt'), 'utf8'), 'preserve');
  assert.equal(fs.readlinkSync(join(work, 'baseline.txt')), original);
  assert.equal(fs.readlinkSync(join(root, 'x7-seatbelt-outside')), work);
  assert.equal(probeDarwinSeatbelt({ root: join(root, 'x7-seatbelt-outside') }).reason, 'setup');
});
