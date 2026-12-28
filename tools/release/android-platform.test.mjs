import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import withReleaseSigning from '../../apps/mobile/plugins/withReleaseSigning.js';
import { readAccess } from '../../apps/mobile/src/access/startup.ts';
import { checkPlatformApk, checkPlatformBundle, writePlatformPreset } from '../android-env/check-platform-bundle.mjs';

const env = { EXPO_PUBLIC_PLATFORM_ORIGIN: 'https://gateway.example.com', EXPO_PUBLIC_PLATFORM_ID: 'fixture-issuer' };
const managed = { schema: 1, kind: 'managed', origin: env.EXPO_PUBLIC_PLATFORM_ORIGIN, issuer: env.EXPO_PUBLIC_PLATFORM_ID };
const none = { CETUS_PLATFORM_PRESET: 'none' };
const empty = { schema: 1, kind: 'none' };
const bundle = Buffer.from('\0readPlatformPreset\0');
const bytes = preset => Buffer.from(JSON.stringify(preset));

function fixture(t) {
  const parent = realpathSync(tmpdir());
  const root = mkdtempSync(join(parent, 'cetus-preset-'));
  t.after(() => {
    assert.equal(dirname(realpathSync(root)), parent);
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

test('Android Release requires both bootstrap values and a canonical public platform origin', () => {
  assert.deepEqual(checkPlatformBundle(env), managed);
  assert.deepEqual(checkPlatformBundle({ ...env, CETUS_PLATFORM_PRESET: 'managed' }), managed);
  for (const origin of [undefined, '', 'http://gateway.example.com', 'https://gateway.example.com/',
    'https://127.0.0.1', 'https://host.ts.net', 'https://gateway.example.com:443', 'https://Example.com']) {
    assert.throws(() => checkPlatformBundle({ ...env, EXPO_PUBLIC_PLATFORM_ORIGIN: origin }), /PLATFORM_ORIGIN/);
  }
  for (const id of [undefined, '', ' ', ' fixture-issuer', 'x\ny', 'x'.repeat(513), '\ud800']) {
    assert.throws(() => checkPlatformBundle({ ...env, EXPO_PUBLIC_PLATFORM_ID: id }), /PLATFORM_ID/);
  }
});

test('only explicit none accepts no platform, with no deployment file or residual Expo fields', () => {
  assert.deepEqual(checkPlatformBundle(none), empty);
  assert.throws(() => checkPlatformBundle({}), /PLATFORM_ORIGIN/);
  for (const value of ['', 'NONE', ' none', 'other']) {
    assert.throws(() => checkPlatformBundle({ ...env, CETUS_PLATFORM_PRESET: value }), /CETUS_PLATFORM_PRESET/);
  }
  for (const name of [...Object.keys(env), 'CETUS_PLATFORM_ENV_FILE']) {
    for (const value of ['', 'sensitive-value']) {
      assert.throws(() => checkPlatformBundle({ ...none, [name]: value }),
        error => error.message.includes(name) && !error.message.includes('sensitive-value'));
    }
  }
});

test('the shared CLI rejects mixed input before prebuild without printing values', t => {
  const root = fixture(t);
  const log = join(root, 'preflight.log');
  const checker = join(import.meta.dirname, '../android-env/check-platform-bundle.mjs');
  for (const [input, expected] of [[env, 0], [none, 0], [{}, 1], [{ ...none, ...env }, 1],
    [{ ...none, CETUS_PLATFORM_ENV_FILE: 'sensitive-file' }, 1]]) {
    const fd = openSync(log, 'w');
    try {
      const result = spawnSync(process.execPath, [checker], { cwd: root, env: input, stdio: ['ignore', fd, fd] });
      assert.ifError(result.error);
      assert.equal(result.status, expected);
    } finally { closeSync(fd); }
    const output = readFileSync(log, 'utf8');
    if (expected) assert.match(output, /Release blocked: .*PLATFORM_/);
    assert.doesNotMatch(output, /gateway\.example\.com|fixture-issuer|sensitive-file/);
  }
});

test('the Expo resource mod replaces the UTF-8 asset on incremental builds and rejects injected values', async t => {
  const root = fixture(t);
  const asset = join(root, 'app/src/main/assets/cetus-platform.json');
  const { dangerous } = withReleaseSigning({}).mods.android;
  const original = process.env;
  t.after(() => { process.env = original; });
  const generate = input => {
    process.env = { ...input };
    return dangerous({ modRequest: { platformProjectRoot: root } });
  };
  for (const [input, expected] of [[env, managed], [none, empty], [env, managed]]) {
    await generate(input);
    assert.deepEqual(readFileSync(asset), bytes(expected));
  }
  await assert.rejects(generate({ ...none, ...env }), /PLATFORM_ORIGIN/);
  await assert.rejects(generate({ CETUS_PLATFORM_PRESET: 'managed' }), /PLATFORM_ORIGIN/);
  await assert.rejects(generate({ DSH_REQUIRE_RELEASE_SIGNING: '1' }), /PLATFORM_ORIGIN/);
  await generate({}); // Plain Expo debug prebuild has no preset and cannot reuse an old one.
  assert.equal(existsSync(asset), false);
});

test('Release checks the actual preset, both managed values and the native reader in the JS bundle', () => {
  checkPlatformBundle(env, bundle, bytes(managed));
  checkPlatformBundle(none, bundle, bytes(empty));
  assert.throws(() => checkPlatformBundle(none, undefined, undefined), /cetus-platform.json/);
  for (const invalid of [undefined, 'bad', Buffer.from('{'), bytes({ ...empty, schema: 2 }), bytes({ ...empty, issuer: '' }),
    bytes(managed), Buffer.from('{"schema":1,"kind":"managed","kind":"none"}')]) {
    assert.throws(() => checkPlatformBundle(none, bundle, invalid), /cetus-platform.json/);
  }
  for (const stale of [empty, { ...managed, origin: 'https://new.example.com' }, { ...managed, issuer: 'changed' }]) {
    assert.throws(() => checkPlatformBundle(env, bundle, bytes(stale)), /cetus-platform.json/);
  }
  const legacy = Buffer.from(`\0${managed.origin}\0${managed.issuer}\0`);
  for (const stale of [Buffer.alloc(0), legacy, Buffer.concat([bundle, Buffer.from('EXPO_PUBLIC_PLATFORM_ID')])]) {
    assert.throws(() => checkPlatformBundle(none, stale, bytes(empty)), /bundle/);
  }
});

test('the APK checker and startup agree on both presets extracted from isolated ZIPs', async t => {
  const root = fixture(t);
  const cwd = join(root, 'app/src/main');
  function archive(name) {
    const apk = join(root, name);
    if (process.platform === 'win32' || process.platform === 'darwin') {
      execFileSync(process.platform === 'win32' ? 'tar.exe' : 'tar', ['--format=zip', '-cf', apk, 'assets'], { cwd, stdio: 'ignore' });
    } else {
      execFileSync('zip', ['-qr', apk, 'assets'], { cwd, stdio: 'ignore' });
    }
    return apk;
  }
  // Windows test sandboxes can block child-process pipes. Use a file handle for tar stdout.
  let preset;
  function extract(tool, args) {
    const file = join(root, 'entry');
    const fd = openSync(file, 'w');
    try { execFileSync(tool, args, { stdio: ['ignore', fd, 'ignore'] }); }
    finally { closeSync(fd); }
    const entry = readFileSync(file);
    if (args.at(-1) === 'assets/cetus-platform.json') preset = entry.toString('utf8');
    return entry;
  }
  writePlatformPreset(root, none);
  const partial = archive('no-bundle.apk');
  assert.throws(() => checkPlatformApk(none, partial, extract), /bundle/);
  assert.throws(() => checkPlatformApk(none, join(root, 'missing.apk'), extract), /cetus-platform.json/);
  writeFileSync(join(cwd, 'assets/index.android.bundle'), bundle);
  const native = { inspectInstall: async () => ({ state: 'absent' }), readPlatformPreset: async () => preset };
  for (const [input, expected, wrong] of [[env, managed, none], [none, empty, env]]) {
    writePlatformPreset(root, input);
    const apk = archive(`${expected.kind}.apk`);
    checkPlatformApk(input, apk, extract);
    assert.deepEqual(await readAccess(native), { kind: 'choose', hasPreset: expected.kind === 'managed' });
    if (expected.kind === 'managed') {
      assert.deepEqual((await readAccess(native, { kind: 'preset' })).source, { origin: managed.origin, issuer: managed.issuer });
    }
    assert.throws(() => checkPlatformApk(wrong, apk, extract), /cetus-platform.json/);
  }
  writePlatformPreset(root, {});
  const legacy = archive('no-preset.apk');
  assert.throws(() => checkPlatformApk(none, legacy, extract), /cetus-platform.json/);
});
