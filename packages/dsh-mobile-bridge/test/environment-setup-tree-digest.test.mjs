// P8 / R1-04: an owned tree summary must notice equal-length same-mtime rewrites, replaced files and
// directories and added files. Anything it cannot prove unchanged stays for verification, never deleted.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runSetup } from '../src/environment-setup-executor.ts';
import { setupTreeDigest } from '../src/environment-setup-journal.ts';
import { processToolbox } from '../src/environment-setup-toolbox.ts';
import { setupFixture } from './fixtures/environment-setup-fixture.mjs';

const states = report => Object.fromEntries(report.steps.map(s => [s.stepId, s.state]));
const fixed = new Date(1_700_000_000_000);
const fixedNs = BigInt(fixed.getTime()) * 1_000_000n;
async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'p8-tree-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('setupTreeDigest notices an equal-length same-mtime rewrite and an added file', async t => {
  const dir = await tempDir(t);
  const file = join(dir, 'a.txt');
  await writeFile(file, 'alpha'); await utimes(file, fixed, fixed);
  const base = await setupTreeDigest(dir);
  await writeFile(file, 'alphi'); await utimes(file, fixed, fixed);
  const now = await stat(file, { bigint: true });
  assert.equal(now.size, 5n); assert.equal(now.mtimeNs, fixedNs);
  assert.notEqual(await setupTreeDigest(dir), base, 'the content digest changed while size and mtime are identical');
  const afterRewrite = await setupTreeDigest(dir);
  await writeFile(join(dir, 'new.txt'), 'x'); await utimes(join(dir, 'new.txt'), fixed, fixed);
  assert.notEqual(await setupTreeDigest(dir), afterRewrite, 'an added file changes the tree');
});

test('setupTreeDigest notices a replaced file and a replaced directory that kept every name and timestamp', async t => {
  const outside = await tempDir(t);
  const dir = await tempDir(t);
  const file = join(dir, 'a.txt');
  await writeFile(file, 'alpha'); await utimes(file, fixed, fixed);
  const base = await setupTreeDigest(dir);
  await rename(file, join(outside, 'a.txt'));
  await writeFile(file, 'alpha'); await utimes(file, fixed, fixed);
  assert.equal((await stat(file, { bigint: true })).mtimeNs, fixedNs);
  assert.notEqual(await setupTreeDigest(dir), base, 'a same-content same-mtime file replacement has a new inode');

  const sub = join(dir, 'sub');
  await mkdir(sub); await writeFile(join(sub, 'inner.txt'), 'beta'); await utimes(join(sub, 'inner.txt'), fixed, fixed);
  const beforeDir = await setupTreeDigest(dir);
  await rename(sub, join(outside, 'sub'));
  await mkdir(sub); await writeFile(join(sub, 'inner.txt'), 'beta'); await utimes(join(sub, 'inner.txt'), fixed, fixed);
  assert.notEqual(await setupTreeDigest(dir), beforeDir, 'a replaced directory has a new inode');
});

test('an equal-length same-mtime rewrite blocks resume as external-change and is not deleted', async t => {
  const f = await setupFixture(t);
  const r = f.run();
  const real = processToolbox();
  const toolbox = { ...real, async clone(input) {
    const out = await real.clone(input);
    await utimes(join(input.target, 'uv.lock'), fixed, fixed);
    return out;
  } };
  const paused = await runSetup(r.delivery, f.deps(r, { answers: ['continue', 'continue', 'continue', 'offline'], toolbox }));
  assert.equal(paused.report.state, 'paused');
  assert.equal(states(paused.report).repository, 'done');
  const path = join(f.targetPath, 'uv.lock');
  assert.equal((await stat(path, { bigint: true })).mtimeNs, fixedNs, 'the snapshot saw this mtime');
  await writeFile(path, 'UV.LOCK');
  await utimes(path, fixed, fixed);
  assert.equal((await stat(path, { bigint: true })).mtimeNs, fixedNs);
  const result = await runSetup(r.delivery, f.deps(r));
  assert.equal(result.report.state, 'needs-verification');
  assert.equal(states(result.report).repository, 'needs-verification');
  assert.equal(result.report.steps[2].reason, 'external-change');
  assert.equal(await readFile(path, 'utf8'), 'UV.LOCK', 'the changed tree is kept, not deleted');
});

test('an unprovable external change is kept during cancel rollback (needs-verification, no deletion)', async t => {
  const f = await setupFixture(t);
  const r = f.run();
  const real = processToolbox();
  const toolbox = { ...real, async clone(input) {
    const out = await real.clone(input);
    await utimes(join(input.target, 'uv.lock'), fixed, fixed);
    return out;
  } };
  await runSetup(r.delivery, f.deps(r, { answers: ['continue', 'continue', 'continue', 'offline'], toolbox }));
  const path = join(f.targetPath, 'uv.lock');
  await writeFile(path, 'UV.LOCK'); await utimes(path, fixed, fixed);
  const result = await runSetup({ ...r.delivery, phase: 'cancel', deliverySeq: 2 }, f.deps(r));
  assert.equal(result.report.state, 'needs-verification');
  assert.equal(result.reason, 'external-change');
  assert.equal(await readFile(path, 'utf8'), 'UV.LOCK', 'whatever ownership cannot be proven is kept');
  assert.ok(await stat(f.targetPath));
});
