import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { stageBridge } from './bridge-stage.mjs';

function temporary(t) {
  const parent = realpathSync(tmpdir());
  const dir = mkdtempSync(join(parent, 'cetus-stage-'));
  t.after(() => {
    assert.equal(dirname(realpathSync(dir)), parent);
    assert.equal(realpathSync(dir), dir);
    rmSync(dir, { recursive: true });
  });
  return dir;
}

test('Git distribution builds from source with embedded protocol and no workspace or install scripts', async t => {
  const out = join(temporary(t), 'bridge');
  const read = file => readFileSync(join(out, file), 'utf8');
  const original = readFileSync(resolve('packages/dsh-mobile-bridge/package.json'), 'utf8');
  const source = JSON.parse(original);
  const result = stageBridge(out);
  assert.deepEqual(result, { name: source.name, version: source.version, directory: out, dsh: source.engines.dsh });
  const pkg = JSON.parse(read('package.json'));
  assert.deepEqual(pkg.engines, source.engines);
  assert.deepEqual(pkg.dsh, source.dsh);
  assert(!pkg.scripts && !pkg.exports['./src/*'] && !pkg.dependencies['@dsh-mobile/protocol']);
  assert.deepEqual(Object.keys(pkg.dependencies), Object.keys(source.dependencies).filter(name => name !== '@dsh-mobile/protocol'));
  for (const version of Object.values(pkg.dependencies)) assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(readdirSync(out).sort(), ['client', 'cordis.patch.yml', 'lib', 'package.json']);
  for (const item of Object.values(pkg.exports)) {
    for (const file of typeof item === 'string' ? [item] : Object.values(item)) assert(existsSync(join(out, file)), file);
  }
  const lib = join(out, 'lib');
  for (const file of readdirSync(lib, { recursive: true, withFileTypes: true })) {
    if (file.isDirectory()) continue;
    assert(file.isFile() && /\.(d\.ts|js)$/.test(file.name));
    assert.doesNotMatch(readFileSync(join(file.parentPath, file.name), 'utf8'), /@dsh-mobile\/protocol/);
  }
  assert.match(read('lib/platform-skills.js'), /import\(["']#protocol\/skill-consumer["']\)/);
  const local = createRequire(join(lib, 'index.js'));
  for (const sub of ['', '/task-journal', '/skill-bundle', '/skill-consumer', '/personal-network', '/personal-store', '/personal-target', '/personal-vpn']) {
    const path = local.resolve('#protocol' + sub);
    assert.equal(path, join(lib, 'protocol', (sub.slice(1) || 'index') + '.js'));
    await import(pathToFileURL(path));
  }
  assert.equal((await import(pathToFileURL(join(lib, 'types.js')))).BRIDGE_VERSION, pkg.version);
  assert.equal((await import(pathToFileURL(join(lib, 'host-version.js')))).supportedDsh, pkg.engines.dsh);
  assert.throws(() => stageBridge(out), { code: 'EEXIST' });
  assert.equal(readFileSync(resolve('packages/dsh-mobile-bridge/package.json'), 'utf8'), original);
});

test('a version mismatch is rejected before any release output', t => {
  const root = temporary(t);
  const dir = join(root, 'packages/dsh-mobile-bridge');
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@dsh-mobile/bridge', version: '0.2.1' }));
  writeFileSync(join(dir, 'src/types.ts'), 'export const BRIDGE_VERSION = "0.2.0";');
  assert.throws(() => stageBridge(join(root, 'out'), root), /version .* differs/);
  assert(!existsSync(join(root, 'out')));
});

test('a non-RC1 Bridge target is refused before compilation or output', t => {
  const root = temporary(t);
  const dir = join(root, 'packages/dsh-mobile-bridge');
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@dsh-mobile/bridge', version: '2.0.0', engines: { dsh: '0.3.0-rc.4' } }));
  writeFileSync(join(dir, 'src/types.ts'), 'export const BRIDGE_VERSION = "2.0.0";');
  assert.throws(() => stageBridge(join(root, 'out'), root), /engines\.dsh/);
  assert(!existsSync(join(root, 'out')));
});
