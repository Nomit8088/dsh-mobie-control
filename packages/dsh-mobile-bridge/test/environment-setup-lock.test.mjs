// Real-process lock tests for the P8 setup run lock: mutual exclusion, crash takeover, PID reuse and late release.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { lockSetupRun } from '../src/environment-setup-journal.ts';

const fixture = new URL('./environment-setup-lock.fixture.mjs', import.meta.url);
const runIdOf = n => 'es_' + String(n).padStart(32, '0');
const message = (k, type) => new Promise(resolve => {
  const on = m => { if (m?.type === type) { k.off('message', on); resolve(m); } };
  k.on('message', on);
});
const exited = k => new Promise(resolve => k.once('exit', resolve));
const start = (dir, runId) => fork(fixture, [dir, runId], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });

test('real multi-process contenders: a dead owner lock has exactly one new owner in every round', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'p8-setup-lock-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (let round = 0; round < 16; round++) {
    const runId = runIdOf(round);
    await writeFile(join(dir, `${runId}.lock`), '999999:0123456789abcdef');
    const kids = Array.from({ length: 4 }, () => start(dir, runId));
    t.after(() => { for (const k of kids) if (k.exitCode === null) k.kill('SIGKILL'); });
    const exits = kids.map(exited);
    await Promise.all(kids.map(k => message(k, 'ready')));
    const results = kids.map(k => message(k, 'result'));
    for (const k of kids) k.send('go');
    const got = await Promise.all(results);
    const winners = got.map((v, i) => v.acquired ? i : -1).filter(i => i >= 0);
    assert.equal(winners.length, 1, `round ${round}: exactly one owner, saw ${winners.length}`);
    const winner = kids[winners[0]];
    const released = message(winner, 'released');
    winner.send('release');
    await released;
    await Promise.all(exits);
  }
});

test('process crash: a SIGKILLed owner is superseded without waiting, and a late release cannot remove the new owner', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'p8-setup-lock-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const runId = runIdOf(100);
  const a = start(dir, runId);
  t.after(() => { if (a.exitCode === null) a.kill('SIGKILL'); });
  await message(a, 'ready');
  const first = message(a, 'result');
  a.send('go');
  assert.equal((await first).acquired, true);
  const held = (await readdir(dir)).filter(n => n.startsWith(`${runId}.lock`));
  assert.deepEqual(held, [`${runId}.lock`], 'the first owner creates generation 0');
  assert.match(await readFile(join(dir, `${runId}.lock`), 'utf8'), new RegExp(`^${a.pid}:[a-f0-9]{16}$`));
  a.kill('SIGKILL');
  await exited(a);
  const b = start(dir, runId);
  t.after(() => { if (b.exitCode === null) b.kill('SIGKILL'); });
  await message(b, 'ready');
  const second = message(b, 'result');
  b.send('go');
  assert.equal((await second).acquired, true, 'a dead owner does not block: the next contender owns generation 1');
  assert.ok(existsSync(join(dir, `${runId}.lock.1`)), 'takeover appends a generation instead of renaming the dead file');
  const released = message(b, 'released');
  b.send('release');
  await released;

  // A late release runs through the old handle's closure: it only unlinks the generation whose token is its own.
  const runId2 = runIdOf(101);
  const h1 = await lockSetupRun(dir, runId2);
  assert.ok(h1);
  const sleeper = fork(fixture, ['--sleep'], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  t.after(() => { if (sleeper.exitCode === null) sleeper.kill('SIGKILL'); });
  await message(sleeper, 'ready');
  await writeFile(join(dir, `${runId2}.lock.1`), `${sleeper.pid}:0123456789abcdef`);
  await h1();
  assert.ok(existsSync(join(dir, `${runId2}.lock.1`)), 'the new owner generation is untouched by the late release');
  assert.equal(await lockSetupRun(dir, runId2), null, 'the new live generation still blocks');
  sleeper.kill('SIGKILL');
  await exited(sleeper);
  const h2 = await lockSetupRun(dir, runId2);
  assert.ok(h2, 'after that owner exits, the stale generation can be superseded');
  await h2();
});

test('PID reuse: a live unrelated process that now has the recorded pid blocks takeover (fail closed)', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'p8-setup-lock-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const runId = runIdOf(200);
  const sleeper = fork(fixture, ['--sleep'], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  t.after(() => { if (sleeper.exitCode === null) sleeper.kill('SIGKILL'); });
  await message(sleeper, 'ready');
  await writeFile(join(dir, `${runId}.lock`), `${sleeper.pid}:0123456789abcdef`);
  assert.equal(await lockSetupRun(dir, runId), null, 'a live pid is never proof that the owner stopped');
  sleeper.kill('SIGKILL');
  await exited(sleeper);
  const h = await lockSetupRun(dir, runId);
  assert.ok(h, 'once that process is gone the stale generation can be superseded');
  await h();
});

test('unreadable or partial owner tokens fail closed instead of being taken over', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'p8-setup-lock-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [n, body] of ['', 'not-a-token', '0:0123456789abcdef', '12:short'].entries()) {
    const runId = runIdOf(300 + n);
    await writeFile(join(dir, `${runId}.lock`), body);
    assert.equal(await lockSetupRun(dir, runId), null, JSON.stringify(body));
  }
});

test('non-canonical generation names and temp files are ignored, never mistaken for an owner', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'p8-setup-lock-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const runId = runIdOf(400);
  await writeFile(join(dir, `${runId}.lock.01`), '999999:0123456789abcdef');
  await writeFile(join(dir, `${runId}.lock.tmp-0123ab`), '999999:0123456789abcdef');
  const h = await lockSetupRun(dir, runId);
  assert.ok(h, 'garbage names do not block: generation 0 is created normally');
  await h();
});
