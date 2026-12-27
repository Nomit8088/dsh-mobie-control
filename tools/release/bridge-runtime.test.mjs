import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { dshVersion, writePatchFile } from '../mobile-e2e/lib/dsh.mjs';

const dsh = '0.4.0-rc.1';
function runtime(t) {
  const base = realpathSync(tmpdir());
  const root = mkdtempSync(join(base, 'bridge-runtime-'));
  const previous = process.env.DSH_BIN;
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_BIN;
    else process.env.DSH_BIN = previous;
    assert.equal(dirname(realpathSync(root)), base);
    rmSync(root, { recursive: true, force: true });
  });
  const cli = join(root, 'cli');
  const history = join(root, 'history');
  mkdirSync(history);
  function pkg(dir, name, version) {
    mkdirSync(join(dir, 'lib'), { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version }));
    writeFileSync(join(dir, 'lib', 'index.js'), 'throw Error("do not load the host");');
  }
  const component = id => join(cli, 'node_modules', '@deepseek-ai', id);
  pkg(cli, '@deepseek-ai/dsh', dsh);
  process.env.DSH_BIN = join(cli, 'lib', 'bin.js');
  writeFileSync(process.env.DSH_BIN, 'throw Error("do not launch the host");');
  pkg(component('cordis'), '@deepseek-ai/cordis', '4.3.0');
  writeFileSync(join(root, 'cordis.patch.yml'), `platformOrigin: 'https://test.example.com'\nplatformId: 'fixture'\nruntimeRoot: '${cli}'\nplatformHistoryRoot: '${history}'\n`);
  const preflight = (...args) => {
    // A file descriptor also works in Windows test environments that disallow named pipes.
    const log = join(root, 'preflight.log');
    const fd = openSync(log, 'w');
    try {
      const result = spawnSync(process.execPath, ['--import',
        `data:text/javascript,globalThis.fetch = async () => Response.json({issuer: 'fixture'})`,
        fileURLToPath(new URL('../bridge-platform-preflight.mjs', import.meta.url)), ...args],
      { env: { ...process.env, DSH_PROFILE_DIR: root }, stdio: ['ignore', fd, fd] });
      if (result.error) throw result.error;
      return { status: result.status, stdout: readFileSync(log, 'utf8') };
    } finally { closeSync(fd); }
  };
  return { cli, root, component, pkg, preflight };
}

test('environment preflight and mobile E2E require matching DSH, Cordis and JSONL packages', t => {
  const { cli, component, pkg, preflight } = runtime(t);
  const backend = 'dsh-session-persistence-jsonl';
  const jsonl = component(backend);
  assert.equal(dshVersion(), 'unknown', 'missing backend');
  assert.equal(preflight().status, 1);
  pkg(jsonl, `@deepseek-ai/${backend}`, dsh);
  assert.equal(dshVersion(), dsh);
  assert.equal(dshVersion(join(cli, 'lib', 'index.js')), 'unknown', 'DSH_BIN must select the CLI entry');
  const good = preflight();
  assert.equal(good.status, 0, good.stdout);
  for (const [dir, name, version] of [[jsonl, `@deepseek-ai/${backend}`, '0.3.0-rc.4'], [jsonl, 'other', dsh],
    [component('cordis'), '@deepseek-ai/cordis', '4.2.1'], [cli, '@deepseek-ai/dsh', '0.4.0']]) {
    const manifest = join(dir, 'package.json');
    const original = readFileSync(manifest);
    pkg(dir, name, version);
    assert.equal(dshVersion(), 'unknown');
    const bad = preflight();
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /runtimeRoot unusable: Expected @deepseek-ai\//);
    writeFileSync(manifest, original);
  }
});

test('preflight uses the Bridge catalog rules for interrupted native publications and extra aliases', t => {
  const { root, component, pkg, preflight } = runtime(t);
  pkg(component('dsh-session-persistence-jsonl'), '@deepseek-ai/dsh-session-persistence-jsonl', dsh);
  const dir = join(root, 'history', 'project', 'session');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'session.v4.jsonl.zstd');
  writeFileSync(path, 'fixture');
  linkSync(path, `${path}.85c3f791cdb0.tmp`);
  const pair = preflight();
  assert.equal(pair.status, process.platform === 'win32' ? 1 : 0, pair.stdout);
  linkSync(path, join(root, 'extra'));
  const bad = preflight();
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /catalog would block: .*aliased-artifact/);
  assert.doesNotMatch(bad.stdout, /85c3f791cdb0/);
});

test('a JSONL package from a different installation cannot complete the runtime', t => {
  const { root, component, pkg, preflight } = runtime(t);
  const other = join(root, 'other');
  pkg(other, '@deepseek-ai/dsh-session-persistence-jsonl', dsh);
  symlinkSync(other, component('dsh-session-persistence-jsonl'), 'junction');
  assert.equal(dshVersion(), 'unknown');
  const result = preflight();
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Outside DSH installation/);
});

test('preflight checks the explicitly selected profile even when the default one is valid', t => {
  const { pkg, component, root, preflight } = runtime(t);
  pkg(component('dsh-session-persistence-jsonl'), '@deepseek-ai/dsh-session-persistence-jsonl', dsh);
  const empty = join(root, 'empty');
  mkdirSync(empty);
  assert.equal(preflight('--profile', empty).status, 2);
  assert.equal(preflight(`--profile=${empty}`).status, 2);
});

test('a matching old CLI and Bridge declaration cannot authorize an E2E patch', t => {
  const { root, cli, pkg } = runtime(t);
  const old = '0.3.0-rc.4';
  pkg(cli, '@deepseek-ai/dsh', old);
  const bridge = join(root, 'packages', 'dsh-mobile-bridge');
  mkdirSync(bridge, { recursive: true });
  writeFileSync(join(bridge, 'package.json'), JSON.stringify({ name: '@dsh-mobile/bridge', engines: { dsh: old } }));
  const patchPath = join(root, 'patch.yml');
  assert.throws(() => writePatchFile({ root, patchPath }), /Expected DSH 0\.4\.0-rc\.1/);
  assert.equal(existsSync(patchPath), false);
});
