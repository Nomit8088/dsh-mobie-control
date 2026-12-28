import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import fs, { chmod, mkdir, readdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { isSetupJournalReport, SETUP_RISKS, setupPreviewBlocked, setupPreviewDigest } from '@dsh-mobile/protocol';
import { createSetupExecutor, runSetup } from '../src/environment-setup-executor.ts';
import { lockSetupRun, readSetupJournal, setupJournalPath, toJournalReport } from '../src/environment-setup-journal.ts';
import { processToolbox, setupRemoteAllowed } from '../src/environment-setup-toolbox.ts';
import { unknownOccupancy } from '../src/environment-setup-host.ts';
import { fakeOccupancy, localLogin, setupFixture } from './fixtures/environment-setup-fixture.mjs';

const states = report => Object.fromEntries(report.steps.map(s => [s.stepId, s.state]));
const crash = () => { throw new Error('simulated crash'); };
async function tally(f) {
  const out = {};
  for (const c of await f.calls()) out[`${c.tool}:${c.verb}`] = (out[`${c.tool}:${c.verb}`] ?? 0) + 1;
  return out;
}
const journalOf = async (f, r) => readSetupJournal(f.journalDir, r.runId);
async function names(dir, base = '') {
  const out = [];
  for (const e of (await readdir(join(dir, base), { withFileTypes: true }).catch(() => [])).sort((a, b) => a.name < b.name ? -1 : 1)) {
    const rel = base ? `${base}/${e.name}` : e.name;
    out.push(rel);
    if (e.isDirectory() && !e.isSymbolicLink()) out.push(...await names(dir, rel));
  }
  return out;
}

test('Mac uv recipe runs every step once in order, from a staged tool copy, with isolated processes', async t => {
  const f = await setupFixture(t, { staged: 'uv' });
  const r = f.run();
  const opens = t.mock.method(fs, 'open'), dirs = t.mock.method(fs, 'mkdir');
  syncBuiltinESMExports();
  t.after(() => { opens.mock.restore(); dirs.mock.restore(); syncBuiltinESMExports(); });
  process.env.CETUS_FAKE_TOKEN = 'secret-token-xyz';
  t.after(() => { delete process.env.CETUS_FAKE_TOKEN; });
  const result = await runSetup(r.delivery, f.deps(r));
  assert.equal(result.report.state, 'succeeded');
  assert.equal(result.persisted, true);
  assert.deepEqual(states(result.report), { precheck: 'done', tools: 'done', repository: 'done', runtime: 'done', dependencies: 'done', workspace: 'done', selfcheck: 'done' });
  const by = Object.fromEntries(result.report.steps.map(s => [s.stepId, s]));
  assert.equal(by.tools.created, true); assert.equal(by.repository.created, true); assert.equal(by.runtime.created, true);
  assert.equal(by.runtime.version, '3.11.9'); assert.equal(by.workspace.workspaceId, 'ws1');
  assert.deepEqual(await tally(f), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
  // Seven gated steps plus the final report; every report is a valid protocol receipt.
  assert.equal(f.checkpoints.length, 8);
  for (const c of f.checkpoints) assert.ok(isSetupJournalReport(c));
  assert.ok(existsSync(join(f.targetPath, '.git', 'HEAD')));
  assert.ok(existsSync(join(f.venvPath, 'bin', 'python')) && existsSync(join(f.venvPath, 'deps-installed')));
  assert.equal(f.registry.get('ws1'), f.targetPath);
  const calls = await f.calls();
  const uv = calls.filter(c => c.tool === 'uv');
  assert.ok(uv.every(c => c.file === join(f.toolsPath, 'uv-0.5.0', 'uv')), 'staged copy executes, not the staging source');
  const home = join(f.journalDir, `${r.runId}.home`);
  assert.ok(!existsSync(home), 'run-private HOME removed when the run finishes');
  // libuv adds these Windows process variables even with an explicit env.
  const windows = process.platform === 'win32' ? ['HOMEDRIVE', 'HOMEPATH', 'LOGONSERVER', 'SYSTEMDRIVE', 'USERDOMAIN', 'USERNAME'] : [];
  for (const c of calls) {
    assert.equal(c.home, home, 'tools see the run-private HOME, never the owner home');
    assert.ok(!c.env.includes('SSH_AUTH_SOCK'), 'no ssh agent');
    assert.ok(!c.env.includes('CETUS_FAKE_TOKEN'), 'no inherited secrets');
    assert.ok(c.env.every(k => ['HOME', 'PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'SSH_AUTH_SOCK', 'USERPROFILE', 'TEMP', 'TMP', 'SystemRoot', 'windir', '__CF_USER_TEXT_ENCODING'].includes(k)
      || windows.includes(k) || /^(?:GIT_|UV_|POETRY_|VIRTUAL_ENV)/.test(k)), c.env.join(','));
  }
  const git = calls.find(c => c.tool === 'git');
  for (const flag of ['protocol.allow=never', 'protocol.https.allow=always', 'protocol.ssh.allow=always', 'credential.helper=', '--template=']) assert.ok(git.argv.includes(flag), flag);
  assert.ok(!git.argv.includes('protocol.file.allow=always'));
  assert.deepEqual(git.argv.slice(-3), ['--', 'https://example.invalid/team/demo.git', f.targetPath]);
  assert.ok(git.env.includes('GIT_TERMINAL_PROMPT') && git.env.includes('GIT_CONFIG_NOSYSTEM') && !git.env.includes('GIT_ASKPASS'));
  const sync = calls.find(c => c.verb === 'sync');
  assert.deepEqual(sync.argv, ['sync', '--frozen', '--no-install-project', '--no-config', '--no-python-downloads']);
  assert.equal(sync.cwd, f.targetPath);
  // Journal permissions.
  const journal = setupJournalPath(f.journalDir, r.runId);
  const writes = opens.mock.calls.filter(({ arguments: [file] }) => file.startsWith(`${journal}.`) && file.endsWith('.tmp'));
  assert.ok(writes.length && writes.every(({ arguments: [, flags, mode] }) => flags === 'wx' && mode === 0o600));
  assert.ok(dirs.mock.calls.some(({ arguments: [path, options] }) => path === f.journalDir && options.mode === 0o700));
  if (process.platform !== 'win32') {
    assert.equal((await stat(journal)).mode & 0o777, 0o600);
    assert.equal((await stat(f.journalDir)).mode & 0o777, 0o700);
  }
  assert.deepEqual((await readdir(f.journalDir)).sort(), [`${r.runId}.json`]);
  assert.ok(calls.find(c => c.verb === 'venv').argv.includes('--allow-existing'), 'uv writes into the directory this run created');
});

test('Windows poetry recipe (posix-simulated) uses Scripts/python.exe and clones into a pre-existing empty target', async t => {
  const f = await setupFixture(t, { platform: 'win32', target: 'empty' });
  const r = f.run();
  const result = await runSetup(r.delivery, f.deps(r));
  assert.equal(result.report.state, 'succeeded', JSON.stringify(result));
  assert.equal(states(result.report).tools, 'done');
  assert.equal(result.report.steps.find(s => s.stepId === 'tools').created, undefined, 'host tools are only verified');
  assert.deepEqual(await tally(f), { 'git:clone': 1, 'python:venv': 1, 'poetry:install': 1 });
  assert.ok(existsSync(join(f.venvPath, 'Scripts', 'python.exe')));
  const install = (await f.calls()).find(c => c.tool === 'poetry');
  assert.deepEqual(install.argv, ['install', '--no-root', '--no-interaction', '--no-ansi']);
  assert.ok(install.env.includes('POETRY_VIRTUALENVS_CREATE') && install.env.includes('VIRTUAL_ENV'));
  const venv = (await f.calls()).find(c => c.tool === 'python');
  assert.deepEqual(venv.argv, ['-I', '-m', 'venv', f.venvPath]);
});

test('replayed and concurrent deliveries never repeat the setup; a different approval for the same run is refused', async t => {
  const f = await setupFixture(t);
  const r = f.run();
  const [a, b] = await Promise.all([runSetup(r.delivery, f.deps(r)), runSetup(structuredClone(r.delivery), f.deps(r))]);
  assert.deepEqual(a, b);
  assert.deepEqual(await tally(f), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
  const seen = f.checkpoints.length;
  const again = await runSetup({ ...structuredClone(r.delivery), deliverySeq: 2 }, f.deps(r));
  assert.deepEqual(again.report, a.report);
  assert.equal(f.checkpoints.length, seen, 'a finished run is not re-gated');
  assert.deepEqual(await tally(f), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
  const other = structuredClone(r.delivery);
  other.approval.approvalId = 'ea_' + 'e'.repeat(32);
  const refused = await runSetup(other, f.deps(r));
  assert.equal(refused.report, null); assert.equal(refused.reason, 'authority-changed');
  assert.deepEqual(await tally(f), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
  // createSetupExecutor binds deps and takes the checkpoint per call.
  const { checkpoint, ...bound } = f.deps(r);
  const executor = createSetupExecutor(bound);
  assert.deepEqual((await executor.run(r.delivery, checkpoint)).report, a.report);
});

test('interruption before the action redoes it once; after the action it is adopted without redoing', async t => {
  await t.test('before action', async t => {
    const f = await setupFixture(t);
    const r = f.run();
    await assert.rejects(runSetup(r.delivery, f.deps(r, { hooks: { afterIntent: id => id === 'repository' && crash() } })), /simulated crash/);
    const j = await journalOf(f, r);
    assert.equal(j.steps[2].phase, 'intent'); assert.equal(j.state, 'running');
    assert.deepEqual(await tally(f), {});
    const result = await runSetup(r.delivery, f.deps(r));
    assert.equal(result.report.state, 'succeeded');
    assert.deepEqual(await tally(f), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
    assert.equal(result.report.steps[2].attempt, 2);
  });
  await t.test('action done, applied not recorded', async t => {
    const f = await setupFixture(t);
    const r = f.run();
    await assert.rejects(runSetup(r.delivery, f.deps(r, { hooks: { afterAction: id => id === 'repository' && crash() } })));
    assert.deepEqual(await tally(f), { 'git:clone': 1 });
    assert.equal((await journalOf(f, r)).steps[2].phase, 'intent');
    const result = await runSetup(r.delivery, f.deps(r));
    assert.equal(result.report.state, 'succeeded');
    assert.equal(result.report.steps[2].state, 'done'); assert.equal(result.report.steps[2].attempt, 1); assert.equal(result.report.steps[2].created, true);
    assert.deepEqual(await tally(f), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
  });
  await t.test('runtime done, applied not recorded', async t => {
    const f = await setupFixture(t);
    const r = f.run();
    await assert.rejects(runSetup(r.delivery, f.deps(r, { hooks: { afterAction: id => id === 'runtime' && crash() } })));
    const result = await runSetup(r.delivery, f.deps(r));
    assert.equal(result.report.state, 'succeeded');
    assert.deepEqual(await tally(f), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
  });
  await t.test('applied, checkpoint not reached: only the report is repeated', async t => {
    const f = await setupFixture(t);
    const r = f.run();
    await assert.rejects(runSetup(r.delivery, f.deps(r, { hooks: { afterApplied: id => id === 'runtime' && crash() } })));
    const before = f.checkpoints.length;
    const result = await runSetup(r.delivery, f.deps(r));
    assert.equal(result.report.state, 'succeeded');
    const resumed = f.checkpoints[before];
    assert.equal(resumed.steps[3].state, 'done', 'first resumed checkpoint re-reports the applied step');
    assert.equal(resumed.steps[4].state, 'pending');
    assert.equal(result.report.steps[3].attempt, 1);
    assert.deepEqual(await tally(f), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
  });
  await t.test('partial product stays for verification and is not cleaned', async t => {
    const f = await setupFixture(t);
    const r = f.run();
    const partial = async id => { if (id === 'repository') { await mkdir(join(f.targetPath, '.git'), { recursive: true }); await writeFile(join(f.targetPath, 'half.txt'), 'x'); crash(); } };
    await assert.rejects(runSetup(r.delivery, f.deps(r, { hooks: { afterIntent: partial } })));
    const result = await runSetup(r.delivery, f.deps(r));
    assert.equal(result.report.state, 'needs-verification');
    assert.equal(result.report.steps[2].state, 'needs-verification'); assert.equal(result.report.steps[2].reason, 'outcome-unknown');
    assert.ok(existsSync(join(f.targetPath, 'half.txt')));
    assert.deepEqual(await tally(f), {});
    const again = await runSetup(r.delivery, f.deps(r));
    assert.deepEqual(again.report, result.report);
  });
});

test('offline or expired signed delivery pauses; repeated resumes after applied-but-unreported steps stay idempotent', async t => {
  const f = await setupFixture(t);
  const r = f.run();
  // Each round: the first checkpoint goes through, the next one is offline. Also crash once after every applied step.
  const crashed = new Set();
  let rounds = 0, last;
  const seqs = [];
  while (rounds++ < 30) {
    let n = 0;
    try {
      last = await runSetup({ ...r.delivery, deliverySeq: rounds }, f.deps(r, {
        answers: () => (n++ === 0 ? 'continue' : 'offline'),
        hooks: { afterApplied: id => { if (!crashed.has(id)) { crashed.add(id); crash(); } } },
      }));
    } catch (e) { assert.match(String(e), /simulated crash/); continue; }
    seqs.push(last.report.journalSeq);
    if (last.report.state === 'succeeded') break;
    assert.equal(last.report.state, 'paused'); assert.equal(last.reason, 'offline');
  }
  assert.equal(last.report.state, 'succeeded');
  assert.ok(seqs.every((s, i) => !i || s > seqs[i - 1]), 'journalSeq only grows');
  assert.ok(last.report.steps.every(s => s.attempt === 1), JSON.stringify(last.report.steps));
  assert.deepEqual(await tally(f), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
});

test('external change after a step is done blocks resume; a changed resource is kept during rollback', async t => {
  await t.test('resume detects modification', async t => {
    const f = await setupFixture(t);
    const r = f.run();
    const paused = await runSetup(r.delivery, f.deps(r, { answers: ['continue', 'continue', 'continue', 'offline'] }));
    assert.equal(paused.report.state, 'paused');
    assert.equal(states(paused.report).repository, 'done');
    await writeFile(join(f.targetPath, 'edited-by-owner.txt'), 'mine');
    const result = await runSetup(r.delivery, f.deps(r));
    assert.equal(result.report.state, 'needs-verification');
    assert.equal(result.report.steps[2].state, 'needs-verification'); assert.equal(result.report.steps[2].reason, 'external-change');
    assert.ok(existsSync(join(f.targetPath, 'edited-by-owner.txt')));
    assert.deepEqual(await tally(f), { 'git:clone': 1 });
  });
  await t.test('rollback skips a resource someone else modified', async t => {
    const f = await setupFixture(t, { staged: 'uv' });
    const r = f.run();
    await f.control('uv-sync', 'fail-touch');
    const result = await runSetup(r.delivery, f.deps(r));
    // Something stayed behind, so the run is not reported as cleanly rolled back.
    assert.equal(result.report.state, 'needs-verification'); assert.equal(result.reason, 'external-change');
    assert.deepEqual(states(result.report), { precheck: 'done', tools: 'rolled-back', repository: 'rollback-skipped', runtime: 'rolled-back',
      dependencies: 'failed', workspace: 'pending', selfcheck: 'pending' });
    assert.equal(result.report.steps[2].reason, 'external-change');
    assert.ok(!existsSync(f.venvPath));
    assert.ok(existsSync(join(f.targetPath, 'intruder.txt')) && existsSync(join(f.targetPath, '.git', 'HEAD')));
    assert.ok(!existsSync(join(f.volume, '.cetus-setup')));
    assert.ok(!JSON.stringify(result.report).includes('secret-token-xyz'));
  });
});

test('dependency failure rolls back in reverse, keeping the pre-existing empty target, foreign files and shared directories', async t => {
  const f = await setupFixture(t, { target: 'empty', staged: 'uv', cetus: true });
  await mkdir(join(f.volume, 'projects', 'other')); await writeFile(join(f.volume, 'projects', 'other', 'keep.txt'), 'keep');
  const r = f.run();
  await f.control('uv-sync', 'fail');
  const result = await runSetup(r.delivery, f.deps(r));
  assert.equal(result.report.state, 'rolled-back');
  assert.deepEqual(states(result.report), { precheck: 'done', tools: 'rolled-back', repository: 'rolled-back', runtime: 'rolled-back',
    dependencies: 'failed', workspace: 'pending', selfcheck: 'pending' });
  assert.equal(result.report.steps[4].reason, 'step-failed');
  assert.deepEqual(await readdir(f.targetPath), [], 'pre-existing target directory itself is kept, emptied');
  assert.deepEqual(await readdir(join(f.volume, '.cetus-setup')), ['other.txt'], 'pre-existing .cetus-setup and foreign file kept; run-created tools dir removed');
  assert.equal(await readFile(join(f.volume, 'projects', 'other', 'keep.txt'), 'utf8'), 'keep');
  assert.ok(existsSync(join(f.home, 'staging', 'uv')) && existsSync(join(f.bin, 'uv')));
  assert.equal(f.registry.size, 0);
  const j = await journalOf(f, r);
  assert.ok(j.steps.flatMap(s => s.resources).every(x => x.state === 'removed'));
  // Replay after rollback does nothing.
  assert.deepEqual((await runSetup(r.delivery, f.deps(r))).report, result.report);
  assert.deepEqual(await tally(f), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
});

test('a blocked preview, an existing environment or a drifted target is never executed', async t => {
  await t.test('preview blocks non-empty target', async t => {
    const f = await setupFixture(t);
    const r = f.run(1, { risks: ['target-not-empty'], steps: ['precheck', 'tools', 'repository', 'runtime', 'dependencies', 'workspace', 'selfcheck']
      .map(stepId => stepId === 'repository' ? { stepId, status: 'blocked', reason: 'target-not-empty' } : { stepId, status: 'absent' }) });
    const result = await runSetup(r.delivery, f.deps(r));
    assert.equal(result.persisted, false); assert.equal(result.reason, 'target-not-empty'); assert.equal(result.report.state, 'failed');
    assert.ok(isSetupJournalReport(result.report));
    assert.ok(!existsSync(setupJournalPath(f.journalDir, r.runId)));
  });
  await t.test('changed preview', async t => {
    const f = await setupFixture(t);
    const r = f.run();
    const result = await runSetup(r.delivery, f.deps(r, { preview: async () => ({ preview: { ...r.preview, factsDigest: 'f'.repeat(64) }, local: r.local }) }));
    assert.equal(result.reason, 'preview-changed'); assert.equal(result.persisted, false);
  });
  await t.test('existing venv in an existing repository', async t => {
    const f = await setupFixture(t, { target: 'existing-repo' });
    await mkdir(join(f.venvPath, 'bin'), { recursive: true });
    const r = f.run();
    const result = await runSetup(r.delivery, f.deps(r));
    assert.equal(result.reason, 'existing-environment'); assert.equal(result.persisted, false);
    assert.deepEqual(await tally(f), {});
  });
  await t.test('target filled after preview', async t => {
    const f = await setupFixture(t, { target: 'empty' });
    const r = f.run();
    await writeFile(join(f.targetPath, 'late.txt'), 'x');
    const result = await runSetup(r.delivery, f.deps(r));
    assert.equal(result.report.state, 'failed'); assert.equal(result.report.steps[0].reason, 'source-changed');
    assert.deepEqual(await readdir(f.targetPath), ['late.txt']);
    assert.deepEqual(await tally(f), {});
  });
  await t.test('existing repository skips clone', async t => {
    const f = await setupFixture(t, { target: 'existing-repo' });
    const r = f.run();
    const result = await runSetup(r.delivery, f.deps(r));
    assert.equal(result.report.state, 'succeeded');
    assert.equal(states(result.report).repository, 'skipped');
    assert.deepEqual(await tally(f), { 'uv:venv': 1, 'uv:sync': 1 });
  });
});

test('revoked authority writes nothing, an expired approval stops, offline pauses and resumes without repeating', async t => {
  await t.test('revoked before start', async t => {
    const f = await setupFixture(t);
    f.state.authority = false;
    const r = f.run();
    const result = await runSetup(r.delivery, f.deps(r));
    assert.equal(result.report.state, 'revoked'); assert.equal(result.persisted, false);
    assert.ok(!existsSync(setupJournalPath(f.journalDir, r.runId)) && !existsSync(join(f.volume, 'projects')));
  });
  await t.test('revoked mid-run', async t => {
    const f = await setupFixture(t);
    const r = f.run();
    const result = await runSetup(r.delivery, f.deps(r, { answers: (_, n) => { if (n === 3) f.state.authority = false; return 'continue'; } }));
    assert.equal(result.report.state, 'revoked');
    assert.equal(f.checkpoints.at(-1).state, 'revoked', 'revocation is reported (best effort)');
    assert.deepEqual(states(result.report).repository, 'pending');
    assert.deepEqual(await tally(f), {});
    assert.ok(!existsSync(f.targetPath));
  });
  await t.test('approval expired', async t => {
    const f = await setupFixture(t);
    const r = f.run();
    f.clock.now = r.delivery.approval.expiresAt;
    const early = await runSetup(r.delivery, f.deps(r));
    assert.equal(early.report.state, 'paused'); assert.equal(early.reason, 'approval-expired'); assert.equal(early.persisted, false);
    f.clock.now = 2_000_000;
    const mid = await runSetup(r.delivery, f.deps(r, { answers: (_, n) => { if (n === 2) f.clock.now = r.delivery.approval.expiresAt + 1; return 'continue'; } }));
    assert.equal(mid.report.state, 'paused'); assert.equal(mid.reason, 'approval-expired');
    assert.equal(states(mid.report).tools, 'pending');
    const stop = await runSetup(r.delivery, f.deps(r));
    assert.equal(stop.reason, 'approval-expired');
  });
  await t.test('Gateway stop pauses and is reported; only local authority loss is revoked', async t => {
    const f = await setupFixture(t);
    const r = f.run();
    const result = await runSetup(r.delivery, f.deps(r, { answers: ['continue', 'stop'] }));
    assert.equal(result.report.state, 'paused'); assert.equal(result.reason, 'authority-changed');
    assert.equal(states(result.report).tools, 'pending');
    assert.equal(f.checkpoints.length, 3, 'the paused state is reported once');
    assert.equal(f.checkpoints.at(-1).state, 'paused');
    // Authority restored: the next delivery resumes automatically.
    const resumed = await runSetup({ ...r.delivery, deliverySeq: 2 }, f.deps(r));
    assert.equal(resumed.report.state, 'succeeded');
    assert.deepEqual(await tally(f), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
    const g = await setupFixture(t);
    const s2 = g.run();
    const expired = await runSetup(s2.delivery, g.deps(s2, { answers: (_, n) => { if (n === 2) g.clock.now = s2.delivery.approval.expiresAt; return n === 2 ? 'stop' : 'continue'; } }));
    assert.equal(expired.report.state, 'paused'); assert.equal(expired.reason, 'approval-expired');
    assert.equal(g.checkpoints.at(-1).state, 'paused');
  });
  await t.test('offline then resume', async t => {
    const f = await setupFixture(t);
    const r = f.run();
    const paused = await runSetup(r.delivery, f.deps(r, { answers: ['continue', 'continue', 'continue', 'offline'] }));
    assert.equal(paused.report.state, 'paused'); assert.equal(paused.reason, 'offline');
    assert.equal(f.occupancy.held.size, 0, 'claim released while paused');
    const thrown = await runSetup(r.delivery, f.deps(r, { checkpoint: async () => { throw new Error('network'); } }));
    assert.equal(thrown.reason, 'offline');
    // A fresh signed delivery after routine policy renewal resumes the same approval.
    const renewed = { ...structuredClone(r.delivery), deliverySeq: 3, policyRevision: 2 };
    const result = await runSetup(renewed, f.deps(r));
    assert.equal(result.report.state, 'succeeded');
    assert.deepEqual(await tally(f), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
    assert.ok(!('policyRevision' in (await journalOf(f, r)).binding));
  });
});

test('occupancy busy or unknown prevents execution; a second run on the same target is busy', async t => {
  for (const mode of ['busy', 'unknown']) {
    const f = await setupFixture(t);
    f.occupancy.mode = mode;
    const r = f.run();
    const result = await runSetup(r.delivery, f.deps(r));
    assert.equal(result.reason, mode === 'busy' ? 'resource-busy' : 'occupancy-unknown'); assert.equal(result.persisted, false);
    assert.ok(!existsSync(setupJournalPath(f.journalDir, r.runId)));
  }
  const g = await setupFixture(t);
  g.ctx.occupancy = unknownOccupancy;
  assert.equal((await runSetup(g.run().delivery, g.deps(g.run()))).reason, 'occupancy-unknown');

  const f = await setupFixture(t, { occupancy: fakeOccupancy() });
  const first = f.run(1), second = f.run(2);
  let release, entered;
  const gate = new Promise(r => { release = r; }), inside = new Promise(r => { entered = r; });
  const a = runSetup(first.delivery, f.deps(first, { answers: async (_, n) => { if (n === 3) { entered(); await gate; } return 'continue'; } }));
  await inside;
  const b = await runSetup(second.delivery, f.deps(second));
  assert.equal(b.reason, 'resource-busy'); assert.equal(b.persisted, false);
  release();
  assert.equal((await a).report.state, 'succeeded');
  assert.deepEqual(await tally(f), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
});

test('owner cancel at a step boundary rolls back and cancels; cancel deliveries clean up or report once', async t => {
  await t.test('checkpoint cancel', async t => {
    const f = await setupFixture(t, { staged: 'uv' });
    const r = f.run();
    const result = await runSetup(r.delivery, f.deps(r, { answers: ['continue', 'continue', 'continue', 'continue', 'cancel'] }));
    assert.equal(result.report.state, 'cancelled');
    assert.deepEqual(states(result.report), { precheck: 'done', tools: 'rolled-back', repository: 'rolled-back', runtime: 'rolled-back',
      dependencies: 'cancelled', workspace: 'cancelled', selfcheck: 'cancelled' });
    assert.ok(!existsSync(join(f.volume, 'projects')) && !existsSync(join(f.volume, '.cetus-setup')));
    assert.deepEqual(await tally(f), { 'git:clone': 1, 'uv:venv': 1 });
  });
  await t.test('abort signal', async t => {
    const f = await setupFixture(t);
    const r = f.run();
    const controller = new AbortController();
    const result = await runSetup(r.delivery, f.deps(r, { signal: controller.signal, answers: (_, n) => { if (n === 3) controller.abort(); return 'continue'; } }));
    assert.equal(result.report.state, 'cancelled');
    assert.equal(states(result.report).repository, 'cancelled');
    assert.ok(!existsSync(join(f.volume, 'projects')));
  });
  await t.test('cancel delivery with a journal ignores approval expiry', async t => {
    const f = await setupFixture(t);
    const r = f.run();
    await f.control('git-clone', 'login');
    const waiting = await runSetup(r.delivery, f.deps(r));
    assert.equal(waiting.report.state, 'waiting-login');
    assert.ok(existsSync(join(f.volume, 'projects')));
    f.clock.now = r.delivery.approval.expiresAt + 10;
    const before = f.checkpoints.length;
    const cancelled = await runSetup({ ...r.delivery, phase: 'cancel', deliverySeq: 2 }, f.deps(r));
    assert.equal(cancelled.report.state, 'cancelled');
    assert.equal(states(cancelled.report).repository, 'rolled-back');
    assert.ok(!existsSync(join(f.volume, 'projects')), 'run-created parent removed');
    assert.equal(f.checkpoints.length, before + 1);
    assert.deepEqual(await tally(f), { 'git:clone': 1 });
  });
  await t.test('cancel delivery without a journal', async t => {
    const f = await setupFixture(t);
    const r = f.run();
    const { approval, ...rest } = r.delivery;
    void approval;
    const result = await runSetup({ ...rest, phase: 'cancel' }, f.deps(r));
    assert.equal(result.persisted, false); assert.equal(result.report.state, 'cancelled');
    assert.equal(f.checkpoints.length, 1); assert.ok(isSetupJournalReport(f.checkpoints[0]));
    assert.ok(f.checkpoints[0].steps.every(s => s.state === 'cancelled'));
    assert.ok(!existsSync(setupJournalPath(f.journalDir, r.runId)));
  });
});

test('missing login waits without cleanup and resumes after the owner signs in', async t => {
  const f = await setupFixture(t);
  const r = f.run();
  await f.control('git-clone', 'login');
  const waiting = await runSetup(r.delivery, f.deps(r));
  assert.equal(waiting.report.state, 'waiting-login');
  assert.equal(waiting.report.steps[2].state, 'waiting-login'); assert.equal(waiting.report.steps[2].reason, 'login-required');
  assert.doesNotMatch(JSON.stringify(waiting.report), /Username|terminal|example\.invalid/);
  assert.ok(existsSync(join(f.volume, 'projects')), 'kept while waiting');
  // Signing in alone is not enough: the host never retries a waiting step by itself.
  await f.control('git-clone');
  assert.equal(await localLogin(f, r.delivery), true);
  const idle = await runSetup({ ...r.delivery, deliverySeq: 2 }, f.deps(r));
  assert.deepEqual(idle.report, waiting.report);
  assert.deepEqual(await tally(f), { 'git:clone': 1 });
  // An explicit owner resume retries; an offline answer pauses, and the paused run then continues by itself.
  assert.equal((await runSetup({ ...r.delivery, deliverySeq: 3, resume: 1 }, f.deps(r, { answers: ['offline'] }))).reason, 'offline');
  const result = await runSetup({ ...r.delivery, deliverySeq: 4, resume: 1 }, f.deps(r));
  assert.equal(result.report.state, 'succeeded');
  assert.equal(result.report.steps[2].attempt, 2);
  assert.deepEqual(await tally(f), { 'git:clone': 2, 'uv:venv': 1, 'uv:sync': 1 });
  // Private index login during dependencies.
  const g = await setupFixture(t);
  const s = g.run();
  await g.control('uv-sync', 'login');
  const deps = await runSetup(s.delivery, g.deps(s));
  assert.equal(deps.report.state, 'waiting-login'); assert.equal(states(deps.report).dependencies, 'waiting-login');
  assert.ok(existsSync(g.venvPath));
  await g.control('uv-sync');
  assert.equal(await localLogin(g, s.delivery), true);
  assert.equal((await runSetup(s.delivery, g.deps(s))).report.state, 'waiting-login');
  assert.equal((await runSetup({ ...s.delivery, resume: 1 }, g.deps(s))).report.state, 'succeeded');
  assert.equal((await runSetup({ ...s.delivery, resume: 1 }, g.deps(s))).report.state, 'succeeded');
  assert.deepEqual(await tally(g), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 2 });
});

test('without host registration the workspace step waits for manual registration', async t => {
  const f = await setupFixture(t, { register: false });
  const r = f.run();
  const waiting = await runSetup(r.delivery, f.deps(r));
  assert.equal(waiting.report.state, 'waiting-manual');
  assert.equal(waiting.report.steps[5].state, 'waiting-manual'); assert.equal(waiting.report.steps[5].reason, 'registration-unavailable');
  f.registry.set('ws1', f.targetPath);
  assert.deepEqual((await runSetup(r.delivery, f.deps(r))).report, waiting.report, 'no retry without an owner resume');
  const result = await runSetup({ ...r.delivery, resume: 2 }, f.deps(r));
  assert.equal(result.report.state, 'succeeded');
  assert.equal(result.report.steps[5].state, 'done'); assert.equal(result.report.steps[5].workspaceId, 'ws1');
  assert.deepEqual(await tally(f), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
});

test('a corrupt or truncated journal needs verification and triggers no action', async t => {
  for (const content of ['{not json', '', '{"version":1,"runId":"es_']) {
    const f = await setupFixture(t);
    const r = f.run();
    await mkdir(f.journalDir, { recursive: true });
    await writeFile(setupJournalPath(f.journalDir, r.runId), content);
    const result = await runSetup(r.delivery, f.deps(r));
    assert.equal(result.report.state, 'needs-verification'); assert.equal(result.reason, 'outcome-unknown');
    assert.equal(await readFile(setupJournalPath(f.journalDir, r.runId), 'utf8'), content, 'left as found');
    assert.deepEqual(await tally(f), {});
  }
  // Structurally valid JSON with a tampered field is corrupt too.
  const f = await setupFixture(t);
  const r = f.run();
  await runSetup(r.delivery, f.deps(r, { answers: ['continue', 'offline'] }));
  const path = setupJournalPath(f.journalDir, r.runId);
  const j = JSON.parse(await readFile(path, 'utf8'));
  j.steps[2].state = 'exploded';
  await writeFile(path, JSON.stringify(j));
  assert.equal((await runSetup(r.delivery, f.deps(r))).report.state, 'needs-verification');
  assert.deepEqual(await tally(f), {});
});

test('reports carry protocol fields only, without local paths', async t => {
  const f = await setupFixture(t, { staged: 'uv', target: 'empty' });
  const r = f.run();
  const result = await runSetup(r.delivery, f.deps(r));
  const j = await journalOf(f, r);
  assert.ok(JSON.stringify(j).includes(JSON.stringify(f.home).slice(1, -1)), 'the local journal keeps paths');
  for (const report of [result.report, toJournalReport(j), ...f.checkpoints]) {
    assert.ok(isSetupJournalReport(report));
    const text = JSON.stringify(report);
    assert.ok(!text.includes(f.home) && !text.includes('/') && !text.includes('\\'), text);
  }
});

test('toolbox accepts only https and ssh remotes without embedded credentials', () => {
  for (const ok of ['https://example.invalid/a/b.git', 'ssh://git@example.invalid/a/b.git', 'git@example.invalid:a/b.git']) assert.ok(setupRemoteAllowed(ok), ok);
  for (const bad of ['http://example.invalid/a', 'file:///tmp/x', 'https://user:pw@example.invalid/a', 'https://token@example.invalid/a', '-uhttps://x',
    'ext::sh -c id', 'git@example.invalid:../x', 'https://example.invalid/a b', '']) assert.ok(!setupRemoteAllowed(bad), bad);
  assert.ok(setupRemoteAllowed('file:///tmp/x.git', true));
});

test('every preview risk that needs acknowledgement must be acknowledged by the approval', async t => {
  const f = await setupFixture(t, { staged: 'uv' });
  const missing = f.run(1, { risks: ['staged-tool'] });
  const refused = await runSetup(missing.delivery, f.deps(missing));
  assert.equal(refused.reason, 'preview-changed'); assert.equal(refused.persisted, false);
  assert.ok(!existsSync(setupJournalPath(f.journalDir, missing.runId)));
  const unknown = f.run(3, { risks: ['made-up-risk'] });
  assert.equal((await runSetup(unknown.delivery, f.deps(unknown))).reason, 'preview-changed');
  assert.deepEqual(await tally(f), {});
  const acked = f.run(2, { risks: ['staged-tool'] }, [...f.recipe.risks.filter(c => SETUP_RISKS[c].ack), 'staged-tool']);
  assert.equal((await runSetup(acked.delivery, f.deps(acked))).report.state, 'succeeded');
});

test('real preview implementation feeds the executor end to end', async t => {
  const module = await import('../src/environment-setup-preview.ts').catch(() => null);
  if (!module?.previewSetup) { t.skip('environment-setup-preview.ts not available'); return; }
  for (const opts of [{ staged: 'uv' }, { platform: 'win32', target: 'empty' }]) {
    const f = await setupFixture(t, opts);
    const r = f.run();
    const { preview, local } = await module.previewSetup(r.delivery, f.ctx);
    assert.equal(setupPreviewBlocked(preview), false, JSON.stringify(preview.steps));
    assert.equal(local.targetState, opts.target ?? 'absent');
    const delivery = structuredClone(r.delivery);
    delivery.approval.previewDigest = setupPreviewDigest(preview);
    delivery.approval.acknowledgements = [...new Set([...delivery.approval.acknowledgements, ...preview.risks.filter(c => SETUP_RISKS[c].ack)])];
    const result = await runSetup(delivery, f.deps(r, { preview: module.previewSetup }));
    assert.equal(result.report.state, 'succeeded', JSON.stringify(result));
    assert.deepEqual(await tally(f), f.platform === 'win32' ? { 'git:clone': 1, 'python:venv': 1, 'poetry:install': 1 } : { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
    // A changed fact after approval is refused before anything is written.
    const g = await setupFixture(t, opts);
    const s = g.run();
    const first = await module.previewSetup(s.delivery, g.ctx);
    const late = structuredClone(s.delivery);
    late.approval.previewDigest = setupPreviewDigest(first.preview);
    late.approval.acknowledgements = [...new Set([...late.approval.acknowledgements, ...first.preview.risks.filter(c => SETUP_RISKS[c].ack)])];
    await mkdir(join(g.volume, 'projects', 'demo'), { recursive: true }); await writeFile(join(g.volume, 'projects', 'demo', 'late.txt'), 'x');
    const refused = await runSetup(late, g.deps(s, { preview: module.previewSetup }));
    assert.equal(refused.persisted, false); assert.ok(['preview-changed', 'target-not-empty'].includes(refused.reason), refused.reason);
    assert.deepEqual(await tally(g), {});
  }
});

// --- Regressions for the E2E and independent review findings -----------------------------------------------

test('a directory someone else creates at the target or venv during the tool run is never adopted or deleted', async t => {
  await t.test('target', async t => {
    const f = await setupFixture(t);
    const r = f.run();
    const real = processToolbox();
    const toolbox = { ...real, async clone(input) {
      await mkdir(input.target, { recursive: true }); await writeFile(join(input.target, 'owner-work.txt'), 'not this run');
      return real.clone(input);
    } };
    const result = await runSetup(r.delivery, { ...f.deps(r), toolbox });
    assert.equal(result.report.state, 'needs-verification');
    assert.equal(await readFile(join(f.targetPath, 'owner-work.txt'), 'utf8'), 'not this run');
  });
  await t.test('target created before the exclusive mkdir', async t => {
    const f = await setupFixture(t);
    const r = f.run();
    const hooks = { afterIntent: async id => { if (id === 'repository') { await mkdir(f.targetPath, { recursive: true }); } } };
    const result = await runSetup(r.delivery, f.deps(r, { hooks }));
    assert.equal(result.report.steps[2].state, 'needs-verification'); assert.equal(result.report.steps[2].reason, 'external-change');
    assert.ok(existsSync(f.targetPath));
    assert.ok(!(await journalOf(f, r)).steps[2].resources.some(x => x.path === f.targetPath), 'foreign target never recorded');
    assert.deepEqual(await tally(f), {});
  });
  await t.test('venv', async t => {
    const f = await setupFixture(t, { target: 'existing-repo' });
    const r = f.run();
    await f.control('uv-sync', 'fail');
    const real = processToolbox();
    const toolbox = { ...real, async createEnvironment(input) {
      await mkdir(join(input.venv, 'bin'), { recursive: true }); await writeFile(join(input.venv, 'owner-env-marker'), 'owner');
      return real.createEnvironment(input);
    } };
    const result = await runSetup(r.delivery, { ...f.deps(r), toolbox });
    assert.equal(result.report.state, 'needs-verification');
    assert.equal(states(result.report).runtime, 'failed');
    assert.ok(existsSync(join(f.venvPath, 'owner-env-marker')));
  });
  await t.test('pre-existing empty target replaced after the preview', async t => {
    const f = await setupFixture(t, { target: 'empty' });
    const r = f.run();
    const id = await stat(f.targetPath, { bigint: true });
    r.local.targetIdentity = { dev: String(id.dev), ino: String(id.ino), birthtimeNs: String(id.birthtimeNs) };
    const hooks = { afterIntent: async step => { if (step === 'repository') { await rename(f.targetPath, join(f.volume, 'moved')); await mkdir(f.targetPath); } } };
    const result = await runSetup(r.delivery, f.deps(r, { hooks }));
    assert.equal(result.report.steps[2].state, 'needs-verification'); assert.equal(result.report.steps[2].reason, 'external-change');
    assert.deepEqual(await tally(f), {});
  });
});

test('crash between an exclusive mkdir and its record: recovery adopts the directory and rollback restores the volume', async t => {
  for (const target of ['projects', 'projects/demo', '.cetus-setup', '.cetus-setup/tools/uv-0.5.0', 'projects/demo/.venv']) {
    const f = await setupFixture(t, { staged: 'uv' });
    const before = await names(f.volume);
    const r = f.run();
    let once = false;
    const hooks = { afterCreate: path => { if (!once && path === join(f.volume, ...target.split('/'))) { once = true; crash(); } } };
    await assert.rejects(runSetup(r.delivery, f.deps(r, { hooks })), /simulated crash/);
    assert.ok((await journalOf(f, r)).steps.some(s => s.pending?.length), `${target} pending`);
    const cancelled = await runSetup({ ...r.delivery, phase: 'cancel', deliverySeq: 2 }, f.deps(r));
    assert.equal(cancelled.report.state, 'cancelled', target);
    assert.deepEqual(await names(f.volume), before, `${target}: volume back to its initial state`);
  }
  // The same crash, resumed instead of cancelled, completes once.
  const f = await setupFixture(t, { staged: 'uv' });
  const r = f.run();
  await assert.rejects(runSetup(r.delivery, f.deps(r, { hooks: { afterCreate: p => p === f.targetPath && crash() } })));
  assert.equal((await runSetup(r.delivery, f.deps(r))).report.state, 'succeeded');
  assert.deepEqual(await tally(f), { 'git:clone': 1, 'uv:venv': 1, 'uv:sync': 1 });
});

test('crash after the tools or repository action, resumed and then cancelled, leaves no created parent behind', async t => {
  for (const step of ['repository', 'tools']) {
    const f = await setupFixture(t, { staged: 'uv' });
    const before = await names(f.volume);
    const r = f.run();
    await assert.rejects(runSetup(r.delivery, f.deps(r, { hooks: { afterAction: id => id === step && crash() } })));
    const result = await runSetup(r.delivery, f.deps(r, { answers: report => report.steps[3].state === 'done' ? 'cancel' : 'continue' }));
    assert.equal(result.report.state, 'cancelled', step);
    assert.deepEqual(await names(f.volume), before, step);
  }
});

test('a target swapped for a link between steps fails the next step without writing through the link', async t => {
  const f = await setupFixture(t);
  const r = f.run();
  const outside = join(f.home, 'outside-root');
  await mkdir(outside);
  const hooks = { afterApplied: async id => { if (id === 'repository') { await rename(f.targetPath, join(outside, 'moved')); await symlink(join(outside, 'moved'), f.targetPath); } } };
  const result = await runSetup(r.delivery, f.deps(r, { hooks }));
  assert.equal(states(result.report).runtime, 'failed'); assert.equal(result.report.steps[3].reason, 'target-indirect');
  assert.equal(result.report.state, 'needs-verification');
  assert.ok(!existsSync(join(outside, 'moved', '.venv')));
  assert.ok(existsSync(join(outside, 'moved', '.git', 'HEAD')), 'the moved clone is not deleted through the link');
  assert.deepEqual(await tally(f), { 'git:clone': 1 });
});

test('rollback never follows a link inside a run-owned tree, and a half-failed removal is not a terminal state', async t => {
  const f = await setupFixture(t);
  const r = f.run();
  const outside = join(f.home, 'precious');
  await mkdir(outside); await writeFile(join(outside, 'keep.txt'), 'keep');
  await f.control('uv-sync', 'fail');
  const real = processToolbox();
  const toolbox = { ...real, async clone(input) { const o = await real.clone(input); await symlink(outside, join(input.target, 'link-out')); return o; } };
  const result = await runSetup(r.delivery, { ...f.deps(r), toolbox });
  assert.equal(result.report.state, 'rolled-back');
  assert.ok(!existsSync(f.targetPath));
  assert.equal(await readFile(join(outside, 'keep.txt'), 'utf8'), 'keep');
  if (process.getuid?.() === 0) return;
  const g = await setupFixture(t);
  const s2 = g.run();
  await g.control('uv-sync', 'fail');
  const ro = join(g.targetPath, 'ro');
  const sticky = { ...real, async clone(input) { const o = await real.clone(input); await mkdir(ro); await writeFile(join(ro, 'f'), 'x'); await chmod(ro, 0o555); return o; } };
  let half;
  try { half = await runSetup(s2.delivery, { ...g.deps(s2), toolbox: sticky }); } finally { await chmod(ro, 0o755).catch(() => {}); }
  assert.equal(half.report.state, 'needs-verification'); assert.equal(half.reason, 'outcome-unknown');
  assert.ok((await journalOf(g, s2)).steps.flatMap(x => x.resources).some(x => x.state === 'kept'));
});

test('cancel reconciles a step still in intent: adopted output is rolled back, unknown output stays for verification', async t => {
  await t.test('finished but unrecorded clone is removed', async t => {
    const f = await setupFixture(t);
    const before = await names(f.volume);
    const r = f.run();
    await assert.rejects(runSetup(r.delivery, f.deps(r, { hooks: { afterAction: id => id === 'repository' && crash() } })));
    const result = await runSetup({ ...r.delivery, phase: 'cancel', deliverySeq: 2 }, f.deps(r));
    assert.equal(result.report.state, 'cancelled');
    assert.equal(states(result.report).repository, 'rolled-back');
    assert.deepEqual(await names(f.volume), before);
  });
  await t.test('partial output', async t => {
    const f = await setupFixture(t, { staged: 'uv' });
    const r = f.run();
    const real = processToolbox();
    const toolbox = { ...real, async clone(input) { await mkdir(join(input.target, '.git')); await writeFile(join(input.target, 'half'), 'x'); throw new Error('crash'); } };
    await assert.rejects(runSetup(r.delivery, { ...f.deps(r), toolbox, hooks: { afterAction: id => id === 'repository' && crash() } }));
    const result = await runSetup({ ...r.delivery, phase: 'cancel', deliverySeq: 2 }, f.deps(r));
    assert.equal(result.report.state, 'needs-verification'); assert.equal(result.reason, 'outcome-unknown');
    assert.equal(states(result.report).repository, 'needs-verification');
    assert.equal(states(result.report).tools, 'rolled-back', 'other provable resources are still removed');
    assert.ok(existsSync(join(f.targetPath, 'half')) && !existsSync(f.toolsPath));
  });
});

test('a re-preview blocked by occupancy after approval is refused as resource-busy, not preview-changed', async t => {
  const f = await setupFixture(t);
  const r = f.run();
  const blocked = { ...r.preview, risks: ['resource-busy'], factsDigest: 'e'.repeat(64),
    steps: r.preview.steps.map(x => x.stepId === 'precheck' ? { stepId: 'precheck', status: 'blocked', reason: 'resource-busy' } : x) };
  const busy = await runSetup(r.delivery, f.deps(r, { preview: async () => ({ preview: blocked, local: r.local }) }));
  assert.equal(busy.reason, 'resource-busy'); assert.equal(busy.persisted, false);
  const unknown = { ...blocked, risks: ['occupancy-unknown'], steps: blocked.steps.map(x => x.stepId === 'precheck' ? { ...x, reason: 'occupancy-unknown' } : x) };
  assert.equal((await runSetup(r.delivery, f.deps(r, { preview: async () => ({ preview: unknown, local: r.local }) }))).reason, 'occupancy-unknown');
  const module = await import('../src/environment-setup-preview.ts').catch(() => null);
  if (!module?.previewSetup) return;
  const g = await setupFixture(t);
  const s2 = g.run();
  const { preview } = await module.previewSetup(s2.delivery, g.ctx);
  s2.delivery.approval.previewDigest = setupPreviewDigest(preview);
  for (const k of module.setupOccupancyResources(s2.delivery.recipe, g.ctx.mapping.roots.ext.identity)) g.occupancy.held.set(k.key, 'es_other');
  const refused = await runSetup(s2.delivery, g.deps(s2, { preview: module.previewSetup }));
  assert.equal(refused.reason, 'resource-busy');
  assert.deepEqual(await tally(g), {});
});

test('run lock: a stale lock is taken over by exactly one contender and a live lock is never stolen', async t => {
  const f = await setupFixture(t);
  const r = f.run();
  await mkdir(f.journalDir, { recursive: true, mode: 0o700 });
  const lock = join(f.journalDir, `${r.runId}.lock`);
  let both = 0;
  for (let n = 0; n < 200; n++) {
    await writeFile(lock, n % 2 ? '999999' : '999999:0123456789abcdef');
    const [a, b] = await Promise.all([lockSetupRun(f.journalDir, r.runId), lockSetupRun(f.journalDir, r.runId)]);
    if (a && b) both++;
    assert.ok(a || b, 'a dead owner does not block forever');
    await a?.(); await b?.();
  }
  assert.equal(both, 0);
  const mine = await lockSetupRun(f.journalDir, r.runId);
  assert.ok(mine);
  assert.equal(await lockSetupRun(f.journalDir, r.runId), null, 'held in this process');
  const token = (await Promise.all((await readdir(f.journalDir)).filter(n => n.startsWith(`${r.runId}.lock`))
    .map(n => readFile(join(f.journalDir, n), 'utf8')))).find(v => v !== '999999' && v !== '999999:0123456789abcdef');
  await mine();
  await writeFile(lock, `${process.ppid}:0123456789abcdef`);
  assert.equal(await lockSetupRun(f.journalDir, r.runId), null, 'a live foreign owner keeps its lock');
  assert.match(token, /^\d+:[a-f0-9]{16}$/);
});

test('a volume replaced or re-pinned between steps fails with volume-changed instead of writing elsewhere', async t => {
  const f = await setupFixture(t);
  const r = f.run();
  const elsewhere = join(f.home, 'elsewhere'); await mkdir(elsewhere);
  const hooks = { afterApplied: async id => { if (id === 'repository') { await rename(f.volume, f.volume + '-real'); await symlink(elsewhere, f.volume); } } };
  const swapped = await runSetup(r.delivery, f.deps(r, { hooks }));
  assert.equal(swapped.report.state, 'rolled-back');
  assert.equal(states(swapped.report).runtime, 'failed');
  assert.equal(swapped.report.steps[3].reason, 'volume-changed');
  assert.ok(!existsSync(join(elsewhere, '.venv')), 'nothing written through the swapped root');
  const g = await setupFixture(t);
  const s = g.run();
  const repin = { afterApplied: async id => { if (id === 'repository') g.ctx.mapping.roots.ext.identity = 'f'.repeat(64); } };
  const pinned = await runSetup(s.delivery, g.deps(s, { hooks: repin }));
  assert.equal(states(pinned.report).runtime, 'failed');
  assert.equal(pinned.report.steps[3].reason, 'volume-changed');
});

test('a partial clone without its lockfile is not adopted as done: recovery keeps needs-verification', async t => {
  const f = await setupFixture(t);
  const r = f.run();
  await assert.rejects(runSetup(r.delivery, f.deps(r, { hooks: { afterAction: id => id === 'repository' && crash() } })));
  await rm(join(f.targetPath, 'uv.lock'));
  const result = await runSetup(r.delivery, f.deps(r));
  assert.equal(result.report.state, 'needs-verification');
  assert.equal(states(result.report).repository, 'needs-verification');
  assert.equal(result.reason, 'outcome-unknown');
  assert.deepEqual(await tally(f), { 'git:clone': 1 });
});
