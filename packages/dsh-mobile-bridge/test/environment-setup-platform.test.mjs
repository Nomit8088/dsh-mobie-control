// Mac/Windows difference isolation for P8 setup: interpreter layout, path mapping, directory protection,
// insufficient permission and workspace registration.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import fs, { chmod, readdir } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join, sep } from 'node:path';
import test from 'node:test';
import { setupPreviewBlocked } from '@dsh-mobile/protocol';
import { previewSetup } from '../src/environment-setup-preview.ts';
import { runSetup } from '../src/environment-setup-executor.ts';
import { setupFixture } from './fixtures/environment-setup-fixture.mjs';

// Windows chmod cannot deny directory traversal or creation. Inject the OS error
// only below the disposable volume, leaving journal and tool access intact.
async function restricted(t, volume, mode, run) {
  if (process.platform !== 'win32') {
    await chmod(volume, mode);
    try { return await run(); } finally { await chmod(volume, 0o755); }
  }
  const method = mode === 0 ? 'lstat' : 'mkdir';
  const original = fs[method];
  let denied = false;
  const spy = t.mock.method(fs, method, async (path, ...args) => {
    if (!path.startsWith(volume + sep)) return original(path, ...args);
    denied = true;
    throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
  });
  syncBuiltinESMExports();
  try {
    const result = await run();
    assert.ok(denied);
    return result;
  } finally { spy.mock.restore(); syncBuiltinESMExports(); }
}

test('Mac and Windows recipes stay isolated: interpreter layout, arch, path mapping and workspace registration', async t => {
  for (const [platform, dir, exe] of [['darwin', 'bin', 'python'], ['win32', 'Scripts', 'python.exe']]) {
    const f = await setupFixture(t, { platform });
    const r = f.run();
    assert.equal(f.recipe.platform, platform);
    assert.equal(r.local.venvPath, join(f.targetPath, '.venv'));
    assert.equal(r.local.interpreter.arch, platform === 'darwin' ? 'arm64' : 'x64');
    assert.equal(f.manager, platform === 'darwin' ? 'uv' : 'poetry');
    const result = await runSetup(r.delivery, f.deps(r));
    assert.equal(result.report.state, 'succeeded');
    assert.ok(existsSync(join(f.venvPath, dir, exe)), `${platform}: interpreter at ${dir}/${exe}`);
    assert.equal(f.registry.get('ws1'), f.targetPath, `${platform}: registered workspace path`);
  }
});

test('an unreadable root is reported unknown (blocked) instead of being guessed approvable', async t => {
  if (process.getuid?.() === 0) return t.skip('root bypasses directory permissions');
  const f = await setupFixture(t);
  const r = f.run();
  const { preview } = await restricted(t, f.volume, 0o000, () => previewSetup(r.delivery, f.ctx));
  assert.ok(setupPreviewBlocked(preview), 'unknown steps block approval');
  assert.ok(preview.steps.some(s => s.status === 'unknown'));
  assert.ok(preview.steps.some(s => s.status === 'present') && preview.steps.length === 7);
});

test('a read-only root fails the first write with path-denied and leaves the volume unchanged', async t => {
  if (process.getuid?.() === 0) return t.skip('root bypasses directory permissions');
  const f = await setupFixture(t);
  const r = f.run();
  const before = await readdir(f.volume);
  const result = await restricted(t, f.volume, 0o555, () => runSetup(r.delivery, f.deps(r)));
  assert.equal(result.report.state, 'failed');
  assert.ok(result.report.steps.some(s => s.reason === 'path-denied'), JSON.stringify(result.report.steps));
  assert.deepEqual(await readdir(f.volume), before, 'no partial write left behind');
});
