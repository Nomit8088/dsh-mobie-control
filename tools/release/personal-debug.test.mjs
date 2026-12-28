import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { debugEnvironment, copySources, isolatedAar, verifyDebugApplication, verifyPreset, verifyPrivateResources } from '../android-env/personal-debug/isolation.mjs';
import { managedFixture, verifyAndroidBundle } from '../android-env/personal-debug/bundle.mjs';
import { seedGradleCache } from '../android-env/personal-debug/cache.mjs';
import { copyNativePackage, verifyAutolinking } from '../android-env/personal-debug/autolink.mjs';
import { verifyNativeCode } from '../android-env/personal-debug/native.mjs';
import { debugTools, verifyAssetSwitch, verifyDebugSigner, verifyDexClasses, verifyPackagedCode, verifyPackagedLibraries } from '../android-env/personal-debug/assemble.mjs';
import { builtLibraries, stageMakeLibraries } from '../android-env/personal-debug/make.mjs';

test('apksigner accepts one isolated certificate with known SDK labels, never extra signers', () => {
  const fingerprint = 'a'.repeat(64);
  const digest = `certificate SHA-256 digest: ${fingerprint}`;
  const line = `V3.0 Signer: ${digest}`;
  verifyDebugSigner(`${line}\r\n`, fingerprint);
  verifyDebugSigner(`V2 Signer: ${digest}\r\n`, fingerprint);
  verifyDebugSigner(`Signer #1 ${digest}`, fingerprint);
  for (const invalid of ['', digest, line + '0', line + '\nSigner #2 ' + digest, line + '\n' + line,
    line.replace(fingerprint, 'b'.repeat(64)), 'Unexpected ' + line]) assert.throws(() => verifyDebugSigner(invalid, fingerprint));
});

test('linked DEX checks require actual definitions in the correct merge output, once each', () => {
  const descriptor = name => `  Class descriptor  : 'Ldev/dshmobile/${name};'\r\n`;
  const app = ['app/MainApplication', 'app/MainActivity'].map(descriptor);
  const lib = ['PersonalTransport', 'PersonalRevocation', 'PersonalOnlineService', 'PersonalAlertTapActivity',
    'PersonalExportPicker'].map(name => descriptor('nativemod/' + name));
  const verify = (a, b) => verifyDexClasses(task => task === 'mergeProjectDexDebug' ? a : b);
  verify(app, [lib.join('')]);
  for (const name of lib) {
    assert.throws(() => verify(app, lib.map(v => v === name ? `reference ${v}` : v)), /Missing/);
    assert.throws(() => verify(app, [...lib, name]), /duplicated/);
    assert.throws(() => verify([...app, name], lib), /Misplaced/);
  }
  assert.throws(() => verify([], lib), /Missing/);
});

test('same-cache asset check rejects stale merges in either direction and external projects', t => {
  const base = resolve(import.meta.dirname, '../../.tmp');
  mkdirSync(base, { recursive: true });
  assert.equal(realpathSync.native(base), base);
  const root = mkdtempSync(join(base, 'cet078-'));
  t.after(() => { assert.equal(realpathSync.native(root), root); rmSync(root, { recursive: true }); });
  const project = join(root, 'apps/mobile/android');
  const source = join(project, 'app/src/main/assets/cetus-platform.json');
  const target = join(project, 'app/build/intermediates/assets/debug/mergeDebugAssets/cetus-platform.json');
  const empty = '{"schema":1,"kind":"none"}';
  for (const path of [source, target]) mkdirSync(dirname(path), { recursive: true });
  for (const failure of ['managed', 'none', null]) {
    for (const path of [source, target]) writeFileSync(path, empty);
    const seen = [];
    const run = () => verifyAssetSwitch(project, () => {
      const data = readFileSync(source, 'utf8'), { kind } = JSON.parse(data);
      seen.push(kind);
      if (kind !== failure) writeFileSync(target, data);
    });
    if (failure) assert.throws(run, /Stale/);
    else {
      run();
      assert.deepEqual(seen, ['managed', 'none']);
      assert.equal(readFileSync(target, 'utf8'), empty);
    }
  }
  assert.throws(() => verifyAssetSwitch(resolve('apps/mobile/android'), assert.fail), /private/);
});

function sampleElf(machine = 183) {
  const elf = Buffer.alloc(256);
  elf.set([127, 69, 76, 70, 2, 1, 1]);
  elf.writeUInt16LE(3, 16);
  elf.writeUInt16LE(machine, 18);
  elf.writeBigUInt64LE(64n, 32);
  elf.writeUInt16LE(56, 54);
  elf.writeUInt16LE(2, 56);
  for (const p of [64, 120]) {
    elf.writeUInt32LE(1, p);
    elf.writeUInt32LE(p === 64 ? 4 : 5, p + 4);
    for (const field of [8, 16]) elf.writeBigUInt64LE(p === 64 ? 0n : 192n, p + field);
    for (const field of [32, 40]) elf.writeBigUInt64LE(32n, p + field);
    elf.writeBigUInt64LE(16384n, p + 48);
  }
  return elf;
}

test('APK native libraries must keep executable bytes, machine type and all 16 KiB load alignments', () => {
  const elf = sampleElf();
  verifyNativeCode('arm64-v8a', elf, elf.subarray(0, 224));
  assert.throws(() => verifyNativeCode('x86_64', elf, elf));
  for (const size of [0, 63, 175, 223]) assert.throws(() => verifyNativeCode('arm64-v8a', elf, elf.subarray(0, size)));
  for (const pos of [0, 18, 54, 57, 113, 124, 136, 152, 169, 192]) {
    const changed = Buffer.from(elf);
    changed[pos] ^= 1;
    assert.throws(() => verifyNativeCode('arm64-v8a', elf, changed), `byte ${pos}`);
  }
});

test('packaged DEX matches every merge output including multiplicity and checks other native dependencies', t => {
  const base = realpathSync.native(tmpdir()), root = mkdtempSync(join(base, 'dex-'));
  t.after(() => { assert.equal(realpathSync.native(root), root); rmSync(root, { recursive: true }); });
  const contents = ['app', 'lib', 'lib', 'synthetic'];
  for (const [i, part] of ['dex/debug/mergeProjectDexDebug', 'dex/debug/mergeLibDexDebug', 'dex/debug/mergeExtDexDebug',
    'global_synthetics_dex/debug/generateDebugGlobalSynthetics'].entries()) {
    mkdirSync(join(root, part), { recursive: true });
    writeFileSync(join(root, part, 'classes.dex'), contents[i]);
  }
  const files = { 'classes.dex': 'lib', 'classes2.dex': 'app', 'classes3.dex': 'synthetic', 'classes4.dex': 'lib',
    'lib/arm64-v8a/other.so': sampleElf() };
  const verify = set => verifyPackagedCode(root, Object.keys(set).join('\n'), key => set[key]);
  assert.deepEqual(verify(files), { dex: 4, libraries: 1 });
  assert.throws(() => verify({ ...files, 'classes2.dex': 'different' }), /content/);
  assert.throws(() => verify({ ...files, 'classes5.dex': 'lib' }), /content/);
  assert.throws(() => verify({ ...files, 'lib/x86_64/other.so': sampleElf() }), /Unexpected Android/);
  assert.throws(() => verify({ ...files, 'assets/other.dex': 'app' }), /path/);
  delete files['classes4.dex'];
  assert.throws(() => verify(files), /Incomplete/);
});

test('Make packaging requires private debug scripts and exact native targets for both ABIs', t => {
  const base = resolve(import.meta.dirname, '../../.tmp');
  mkdirSync(base, { recursive: true });
  assert.equal(realpathSync.native(base), base);
  const root = mkdtempSync(join(base, 'cet078-'));
  t.after(() => { assert.equal(realpathSync.native(root), root); rmSync(root, { recursive: true }); });
  const env = debugEnvironment(root, 'jdk', 'sdk', 'modules', 'cache');
  const scripts = ['android/app', 'node_modules/expo-modules-core/android'].map(name => join(root, 'apps/mobile', name, 'build.gradle'));
  for (const file of scripts) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '// private\n');
  }
  assert.throws(() => stageMakeLibraries(resolve('.'), env), /private/);
  assert.throws(() => debugTools(root, env, '--release'), /mode/);
  for (const [abi, machine] of [['arm64-v8a', 183], ['x86_64', 62]]) {
    const out = join(root, 'make/jni', abi);
    mkdirSync(out, { recursive: true });
    assert.throws(() => stageMakeLibraries(root, env), /Unexpected native/);
    for (const file of builtLibraries) writeFileSync(join(out, file), sampleElf(machine));
    const entries = [...builtLibraries, 'libexpo-modules-core.so', 'libexpo-modules-jsi.so', 'libc++_shared.so', 'libfbjni.so',
      'libjsi.so', 'libreactnative.so', 'libhermesvm.so', 'libgojni.so'].map(name => `lib/${abi}/${name}`).join('\n');
    const strip = file => readFileSync(file);
    verifyPackagedLibraries(root, abi, entries, () => sampleElf(machine), strip);
    assert.throws(() => verifyPackagedLibraries(root, abi, entries.replace('libhermesvm.so', 'libother.so'), assert.fail), /Missing/);
    assert.throws(() => verifyPackagedLibraries(root, abi, entries, () => sampleElf(40), strip), /Unexpected Android/);
    assert.throws(() => verifyPackagedLibraries(root, abi, entries, () => sampleElf(machine).subarray(0, 224), strip), /differs from stripped/);
  }
  for (const file of scripts) assert.equal(readFileSync(file, 'utf8'), '// private\n');
  stageMakeLibraries(root, env);
  for (const file of scripts) {
    const script = readFileSync(file, 'utf8');
    assert.match(script, /startParameter.offline/);
    assert.match(script, /\[':app:assembleDebug'\]/);
    assert.doesNotMatch(script, /assembleRelease/);
  }
  assert.throws(() => stageMakeLibraries(root, env), /fresh/);
});

test('private Android dependency copy excludes prior outputs, local settings, keys and nested dependencies', t => {
  const base = realpathSync.native(tmpdir()), root = mkdtempSync(join(base, 'native-copy-'));
  t.after(() => { assert.equal(dirname(realpathSync.native(root)), base); rmSync(root, { recursive: true }); });
  const source = join(root, 'input'), target = join(root, 'output');
  const allowed = ['android/build.gradle', 'android/src/main/K.kt', 'src/codegen.ts', 'common/cpp/code.cpp',
    'expo-module-gradle-plugin/src/main/Plugin.kt', 'scripts/create.js', 'local-maven-repo/module.aar', 'package.json'];
  const ignored = ['android/build/generated/Old.kt', 'android/.cxx/index', 'android/.gradle/state', 'android/key.jks',
    'android/google-services.json', 'android/local.properties', 'android/.env', 'expo-module-gradle-plugin/build/classes/A.class',
    'scripts/node_modules/other/index.js', 'other/private.txt'];
  for (const file of [...allowed, ...ignored]) {
    mkdirSync(dirname(join(source, file)), { recursive: true });
    writeFileSync(join(source, file), 'fixture');
  }
  copyNativePackage(source, target);
  for (const file of allowed) assert.equal(readFileSync(join(target, file), 'utf8'), 'fixture');
  for (const file of ignored) assert.equal(existsSync(join(target, file)), false, file);
  writeFileSync(join(target, allowed[0]), 'local edit');
  assert.equal(readFileSync(join(source, allowed[0]), 'utf8'), 'fixture');
  assert.throws(() => copyNativePackage(source, target), { code: 'EEXIST' });
});

test('autolinking must preserve both native inventories and move every Gradle and CMake project', () => {
  const app = resolve('private/app'), store = resolve('installed');
  const manifest = dir => {
    const core = join(dir, 'expo-modules-core'), root = join(dir, 'svg');
    const android = { sourceDir: join(root, 'android'), cmakeListsPath: join(root, 'android/build/generated/CMakeLists.txt').replaceAll('\\', '/') };
    return { expo: { modules: [
      { packageName: 'dsh-mobile-native', projects: [{ sourceDir: join(app, 'modules/dsh-mobile-native/android') }] },
      { packageName: 'expo-modules-core', projects: [{ sourceDir: join(core, 'android'), modules: ['Core'] }], packageVersion: '58',
        plugins: [{ id: 'expo-module-gradle-plugin', sourceDir: join(core, 'expo-module-gradle-plugin') }] },
    ] }, react: { dependencies: { svg: { root, platforms: { android } } } } };
  };
  const original = manifest(store), staged = manifest(join(app, 'node_modules'));
  assert.equal(verifyAutolinking(app, original, staged), 2);
  for (const edit of [
    v => v.expo.modules.shift(), v => v.expo.modules[1].plugins.pop(), v => v.expo.modules[1].projects[0].modules.pop(),
    v => { v.expo.modules[1].packageVersion = '59'; }, v => { v.expo.modules[1].plugins[0].sourceDir = store; },
    v => { v.react.dependencies.svg = original.react.dependencies.svg; },
    v => { v.react.dependencies.svg.platforms.android.cmakeListsPath = join(store, 'CMakeLists.txt'); },
    v => { v.react.dependencies.svg.platforms.android.cxxModuleCMakeListsPath = join(store, 'CMakeLists.txt'); },
  ]) {
    const changed = structuredClone(staged);
    edit(changed);
    assert.throws(() => verifyAutolinking(app, original, changed));
  }
});

function cacheFixture(t) {
  const base = realpathSync.native(tmpdir());
  const root = mkdtempSync(join(base, 'debug-cache-'));
  t.after(() => { assert.equal(dirname(realpathSync.native(root)), base); rmSync(root, { recursive: true, force: true }); });
  const secondary = join(root, 'secondary'), primary = join(root, 'primary');
  const env = debugEnvironment(root, 'jdk', 'sdk', 'deps', primary);
  mkdirSync(env.GRADLE_USER_HOME, { recursive: true });
  const put = (dir, file, value) => {
    const path = join(dir, 'modules-2', file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, value, { flag: 'wx' });
  };
  const artifact = value => `files-2.1/org.example/plugin/1/${createHash('sha1').update(value).digest('hex')}/plugin-1.jar`;
  const index = 'metadata-2.107/module-artifact.bin';
  for (const dir of [primary, secondary]) {
    put(dir, index, dir === primary ? 'partial' : 'complete');
    put(dir, artifact('shared'), 'shared');
    put(dir, 'gc.properties', 'excluded');
    put(dir, 'modules-2.lock', 'excluded');
  }
  return { env, secondary, primary, put, index, artifact };
}

test('offline Gradle snapshot preserves a single repository index, fills missing bytes and never shares writable files', async t => {
  const { env, secondary, primary, put, index, artifact } = cacheFixture(t);
  put(primary, artifact('extra'), 'extra');
  const out = join(env.GRADLE_USER_HOME, 'caches/modules-2');
  assert.deepEqual(await seedGradleCache(env, secondary), { artifacts: 2, added: 1, metadata: 1 });
  assert.equal(readFileSync(join(out, index), 'utf8'), 'complete');
  assert.equal(readFileSync(join(out, artifact('extra')), 'utf8'), 'extra');
  for (const file of ['modules-2.lock', 'gc.properties']) assert.equal(existsSync(join(out, file)), false);
  writeFileSync(join(out, index), 'mutated');
  assert.equal(readFileSync(join(secondary, 'modules-2', index), 'utf8'), 'complete');
  await assert.rejects(seedGradleCache(env, secondary), { code: 'EEXIST' });
});

test('offline Gradle snapshot rejects a shared destination, foreign entries and damaged cache objects', async t => {
  for (const kind of ['home', 'foreign', 'corrupt']) {
    const { env, secondary, primary, put, artifact } = cacheFixture(t);
    if (kind === 'home') env.GRADLE_USER_HOME = secondary;
    if (kind === 'foreign') put(primary, 'files-2.1/init.gradle', 'foreign');
    if (kind === 'corrupt') put(secondary, artifact('intended'), 'corrupt');
    await assert.rejects(seedGradleCache(env, secondary), /private Gradle home|artifact layout|cache address/);
  }
});

test('isolated debug tools see an explicit empty preset, private homes and no inherited workspace credentials', () => {
  const env = debugEnvironment('private', 'jdk', 'sdk', 'deps', 'cache');
  assert.equal(env.CETUS_PLATFORM_PRESET, 'none');
  assert.equal(env.EXPO_NO_DOTENV, '1');
  assert.equal(env.EXPO_OFFLINE, '1');
  assert.equal(env.GRADLE_RO_DEP_CACHE, 'cache');
  for (const key of ['HOME', 'USERPROFILE', 'ANDROID_USER_HOME', 'TEMP', 'GRADLE_USER_HOME']) assert.ok(env[key].startsWith('private'));
  for (const key of ['CETUS_PLATFORM_ENV_FILE', 'EXPO_PUBLIC_PLATFORM_ID', 'EXPO_PUBLIC_PLATFORM_ORIGIN', 'NODE_OPTIONS',
    'DSH_REQUIRE_RELEASE_SIGNING', 'CETUS_FCM_ENABLED', 'GRADLE_OPTS', 'HTTP_PROXY']) assert.equal(env[key], undefined);
});

test('only allowlisted source trees enter the fresh debug snapshot and an existing project cannot be reused', t => {
  const base = realpathSync(tmpdir());
  const dir = mkdtempSync(join(base, 'debug-isolation-'));
  t.after(() => { assert.equal(dirname(realpathSync(dir)), base); rmSync(dir, { recursive: true, force: true }); });
  const input = join(dir, 'source');
  const output = join(dir, 'copy');
  const allowed = ['app.json', 'package.json', 'App.tsx', 'index.ts', 'metro.config.js', 'src/sample.ts', 'assets/icon.png',
    'plugins/withReleaseSigning.js', 'modules/dsh-mobile-native/index.ts', 'modules/dsh-mobile-native/push.ts',
    'modules/dsh-mobile-native/android/src/main/java/test.kt'];
  const denied = ['.env', '.env.production', 'keystore.properties', 'android/app/debug.keystore', 'android/build.gradle',
    'modules/dsh-mobile-native/android/build/secret.kt', 'assets/secrets.jks', 'plugins/.env', 'src/key.pem', 'node_modules/pkg/index.js'];
  for (const file of [...allowed, ...denied]) {
    mkdirSync(dirname(join(input, file)), { recursive: true });
    writeFileSync(join(input, file), 'fixture');
  }
  copySources(input, output);
  for (const file of allowed) assert.ok(existsSync(join(output, file)), file);
  for (const file of denied) assert.ok(!existsSync(join(output, file)), file);
  assert.throws(() => copySources(input, output));
});

test('both Android export variants read only the native asset and retain access-switch methods', () => {
  const none = { CETUS_PLATFORM_PRESET: 'none' };
  const empty = Buffer.from('{"schema":1,"kind":"none"}');
  const managed = Buffer.from(JSON.stringify({ schema: 1, kind: 'managed', origin: managedFixture.EXPO_PUBLIC_PLATFORM_ORIGIN,
    issuer: managedFixture.EXPO_PUBLIC_PLATFORM_ID }));
  const markers = ['readPlatformPreset', 'inspectInstall', 'compareAndSetActive', 'retireAccess'];
  const native = Buffer.from(markers.join('\0'));
  verifyAndroidBundle(none, native, empty);
  verifyAndroidBundle(managedFixture, native, managed);
  assert.throws(() => verifyAndroidBundle(none, native, managed));
  assert.throws(() => verifyAndroidBundle(managedFixture, native, empty));
  for (const key of markers) assert.throws(() => verifyAndroidBundle(none, Buffer.from(markers.filter(x => x !== key).join('\0')), empty));
  for (const value of [managedFixture.EXPO_PUBLIC_PLATFORM_ORIGIN, managedFixture.EXPO_PUBLIC_PLATFORM_ID,
    'EXPO_PUBLIC_PLATFORM_ORIGIN', 'EXPO_PUBLIC_PLATFORM_ID', '-----BEGIN PRIVATE KEY-----']) {
    for (const encoding of ['utf8', 'utf16le']) {
      assert.throws(() => verifyAndroidBundle(none, Buffer.concat([native, Buffer.from(value, encoding)]), empty));
    }
  }
});

test('debug AAR override only accepts a regular, nonempty private module output', t => {
  const base = realpathSync.native(tmpdir());
  const root = mkdtempSync(join(base, 'debug-aar-'));
  t.after(() => { assert.equal(dirname(realpathSync.native(root)), base); rmSync(root, { recursive: true, force: true }); });
  const dir = join(root, 'private'), path = join(dir, 'cetus-tailnet.aar');
  mkdirSync(dir);
  writeFileSync(path, 'fixture');
  assert.equal(isolatedAar(dir, path), path);
  assert.throws(() => isolatedAar(dir, join(root, 'cetus-tailnet.aar')), /private/);
  assert.throws(() => isolatedAar(dir, join(dir, 'other.aar')), /private/);
  writeFileSync(path, '');
  assert.throws(() => isolatedAar(dir, path), /Invalid/);
});

test('debug readback requires the exact empty preset independently of a JS bundle', () => {
  verifyPreset(Buffer.from('{"schema":1,"kind":"none"}'));
  for (const invalid of ['', '{}', '{"schema":1,"kind":"managed"}', '{"schema":1,"kind":"none","issuer":""}']) {
    assert.throws(() => verifyPreset(Buffer.from(invalid)));
  }
});

test('only the expected debug APK may claim both ABIs, direct access permissions and private personal components', () => {
  const expo = { version: '1.2.3', android: { package: 'dev.example', versionCode: 57 } };
  const manifest = ['E: manifest', '  A: versionCode=0x39', '  A: package="dev.example"', '  A: versionName="1.2.3"',
    '  E: uses-permission', '    A: name="android.permission.CAMERA"', '  E: uses-permission', '    A: name="android.permission.INTERNET"',
    '  E: application', '    A: debuggable=true', '    E: service', '      A: name="dev.dshmobile.nativemod.PersonalOnlineService"',
    '      A: exported=false', '      A: stopWithTask=true', '    E: activity', '      A: name="dev.dshmobile.nativemod.PersonalAlertTapActivity"',
    '      A: exported=false', '    E: service', '      A: name="dev.dshmobile.nativemod.CetusFcmMessagingService"',
    '      A: exported=false', '      A: enabled=false'].join('\n');
  const files = 'classes.dex\nassets/cetus-platform.json\nlib/arm64-v8a/libgojni.so\nlib/x86_64/libgojni.so\n';
  verifyDebugApplication(manifest, files, expo);
  for (const [from, to] of [['0x39', '56'], ['dev.example', 'dev.other'], ['1.2.3', '1.2.4'], ['CAMERA', 'OTHER'], ['INTERNET', 'OTHER'],
    ['debuggable=true', 'hasCode=false'], ['stopWithTask=true', 'stopWithTask=false'], ['enabled=false', 'enabled=true'],
    ['exported=false', 'exported=true'], ['PersonalAlertTapActivity', 'Missing']]) {
    assert.throws(() => verifyDebugApplication(manifest.replace(from, to), files, expo));
  }
  for (const list of [files.replace('classes.dex', ''), files.replace('x86_64', 'x86'), files + 'classes.dex', files + 'assets/debug.keystore']) {
    assert.throws(() => verifyDebugApplication(manifest, list, expo));
  }
});

test('binary privacy check resolves manifest references and verifies all three Android policies independently', () => {
  const retirement = 'sha256:' + '1'.repeat(64);
  const manifest = ['E: manifest', '  E: application', '    A: allowBackup(0x01010280)=false',
    '    A: fullBackupContent(0x010104eb)=@0x7f010000', '    A: dataExtractionRules(0x0101063e)=@0x7f010001',
    '    E: meta-data', '      A: name="dev.dshmobile.nativemod.RETIREMENT_INDEX"', `      A: value="${retirement}"`].join('\r\n');
  const resources = ['cetus_backup_rules', 'cetus_data_extraction_rules'].map((name, i) =>
    `    resource 0x7f01000${i} xml/${name}\r\n      () (file) res/xml/${name}.xml type=XML`).join('\r\n');
  const rules = name => [`  E: ${name}`, ...['root', 'file', 'database', 'sharedpref', 'external',
    'device_root', 'device_file', 'device_database', 'device_sharedpref'].flatMap(domain =>
    ['    E: exclude', `      A: domain="${domain}" (Raw: "${domain}")`, '      A: path="." (Raw: ".")'])].join('\n');
  const legacy = rules('full-backup-content');
  const modern = ['E: data-extraction-rules', rules('cloud-backup'), rules('device-transfer')].join('\n');
  const fixture = { manifest, resources, legacy, modern };
  verifyPrivateResources(fixture, retirement);
  for (const change of [{ manifest: manifest.replace('false', 'true') }, { manifest: manifest.replace(retirement, 'old') },
    { manifest: manifest.replace('@0x7f010000', '@0x7f010001') }, { resources: resources.replace('backup_rules.xml', 'unrelated.xml') },
    { manifest: manifest.replace('    E: meta-data', '  E: meta-data') }, { legacy: legacy.replace('exclude', 'include') },
    { modern: modern.replace('device-transfer', 'cloud-backup') }, { modern: modern.replace('"root"', '"file"') },
    { modern: modern.replace('path="."', 'path="cache"') }, { modern: modern.slice(0, modern.lastIndexOf('    E: exclude')) }]) {
    assert.throws(() => verifyPrivateResources({ ...fixture, ...change }, retirement));
  }
});
