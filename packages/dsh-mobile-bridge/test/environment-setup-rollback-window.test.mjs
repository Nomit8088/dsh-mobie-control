import assert from 'node:assert/strict';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { runSetup } from '../src/environment-setup-executor.ts';
import { setupFixture } from './fixtures/environment-setup-fixture.mjs';

for (const target of ['absent', 'empty']) for (const change of ['add', 'replace', 'rewrite']) {
  test(`rollback preserves ${change} after digest check (${target})`, async t => {
    const f = await setupFixture(t, { target });
    const r = f.run();
    const paused = await runSetup(r.delivery, f.deps(r, { answers: ['continue', 'continue', 'continue', 'offline'] }));
    assert.equal(paused.report.state, 'paused');
    const file = join(f.targetPath, change === 'rewrite' ? 'uv.lock' : 'outside');
    let injected = false;
    const result = await runSetup({ ...r.delivery, phase: 'cancel', deliverySeq: 2 }, { ...f.deps(r), hooks: {
      async afterRollbackCheck(path) {
        if (path !== f.targetPath) return;
        if (change === 'replace') { await rename(path, join(f.home, 'saved')); await mkdir(path); }
        await writeFile(file, 'foreign');
        injected = true;
      },
    } });
    assert.ok(injected);
    assert.equal(await readFile(file, 'utf8'), 'foreign');
    assert.equal(result.report.state, 'needs-verification');
    assert.equal(result.reason, 'external-change');
  });
}

test('cancel cannot lock a different mapped root and reclaim the original tree', async t => {
  const f = await setupFixture(t), other = await setupFixture(t);
  const r = f.run();
  r.local.rootIdentity = f.ctx.mapping.roots.ext.identity;
  await runSetup(r.delivery, f.deps(r, { answers: ['continue', 'continue', 'continue', 'offline'] }));
  const file = join(f.targetPath, 'uv.lock');
  const content = await readFile(file);
  f.ctx.mapping.roots.ext = other.ctx.mapping.roots.ext;
  const result = await runSetup({ ...r.delivery, phase: 'cancel', deliverySeq: 2 }, f.deps(r));
  assert.equal(result.reason, 'occupancy-unknown');
  assert.deepEqual(await readFile(file), content);
});
