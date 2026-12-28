import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, cpSync, existsSync, lstatSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { verifyAndroidElf, verifyNativeCode } from './native.mjs';
import { checkPlatformBundle, writePlatformPreset } from '../check-platform-bundle.mjs';
import { managedFixture } from './bundle.mjs';
import { buildNative, builtLibraries, stageMakeLibraries } from './make.mjs';
import { verifyDebugApplication, verifyDebugManifest, verifyPreset, verifyPrivateResources } from './isolation.mjs';

// Included builds create their own .gradle directories. Stage only the small plugin sources.
function stagePlugins(root, project) {
  const req = createRequire(resolve(import.meta.dirname, '../../../apps/mobile/package.json'));
  function stage(from, dependency, suffix) {
    const owner = createRequire(req.resolve(`${from}/package.json`));
    const source = join(dirname(owner.resolve(`${dependency}/package.json`)), suffix);
    const target = join(root, basename(source));
    if (!realpathSync.native(source).startsWith(resolve(import.meta.dirname, '../../../node_modules/.pnpm') + sep)) {
      throw new Error('Unexpected native plugin location');
    }
    cpSync(source, target, { recursive: true, filter(path) {
      const name = basename(path);
      if (name.startsWith('.') || ['build', 'test', 'node_modules', 'local.properties'].includes(name)) return false;
      if (realpathSync.native(path) !== path) return false;
      const type = lstatSync(path);
      return type.isDirectory() || type.isFile() && /\.(kt|kts|java|toml|gradle|properties|json)$/.test(name);
    } });
    return target.replaceAll('\\', '/');
  }
  const react = stage('react-native', '@react-native/gradle-plugin', '');
  const expo = stage('expo', 'expo-modules-autolinking', 'android/expo-gradle-plugin');
  const settings = join(project, 'settings.gradle');
  const original = readFileSync(settings, 'utf8');
  const configured = original.replace(/includeBuild\((?:reactNativeGradlePlugin|expoAutolinking.reactNativeGradlePlugin)\)/g,
    `includeBuild('${react}')`).replace('includeBuild(expoPluginsPath)', `includeBuild('${expo}')`);
  if (configured === original) throw new Error('Unexpected Expo settings template');
  writeFileSync(settings, configured);
  return expo;
}

export function verifyDebugSigner(verified, fingerprint) {
  const lines = verified.split(/\r?\n/).filter(line => line.includes('certificate SHA-256 digest:'));
  const match = /^(?:Signer #1|V2 Signer:|V3(?:\.[01])? Signer:) certificate SHA-256 digest: ([a-f0-9]{64})$/.exec(lines[0]);
  if (lines.length !== 1 || !match || match[1] !== fingerprint) throw new Error('Unexpected APK signer');
}

export function debugTools(root, env, mode) {
  if (!['--assemble', '--assemble-make', '--resources', '--link'].includes(mode)) throw new Error('Unexpected Android build mode');
  const make = mode === '--assemble-make';
  const resourcesOnly = mode === '--resources';
  const project = join(root, 'apps/mobile/android');
  const scratch = resolve(import.meta.dirname, '../../../.tmp');
  if (!/^cet078-[\w-]+$/.test(root.slice(scratch.length + 1)) || !root.startsWith(scratch + '\\') ||
    realpathSync.native(join(project, 'app')) !== join(project, 'app') || env.CETUS_PLATFORM_PRESET !== 'none' ||
    env.HOME !== join(root, 'home') || realpathSync.native(env.HOME) !== env.HOME ||
    env.TEMP !== join(root, 'tmp') || realpathSync.native(env.TEMP) !== env.TEMP) {
    throw new Error('Expected private Android project');
  }
  verifyPreset(readFileSync(join(project, 'app/src/main/assets/cetus-platform.json')));
  env.JAVA_TOOL_OPTIONS = `-XX:-UsePerfData -Dfile.encoding=UTF-8 -Duser.language=en "-Duser.home=${env.HOME}" "-Djava.io.tmpdir=${env.TEMP}"`;
  function run(command, args, out = 'inherit') {
    const child = spawnSync(command, args, { cwd: project, env, stdio: ['ignore', out, 'inherit'] });
    if (child.error) throw child.error;
    if (child.status !== 0) throw new Error(`Debug step failed (${child.status})`);
  }
  // Fresh debug-only key using the public Android template alias and passwords.
  const key = join(env.HOME, 'test.keystore');
  if (existsSync(key)) throw new Error('Expected a fresh debug workspace');
  const keytool = join(env.JAVA_HOME, 'bin/keytool.exe');
  const tools = join(env.ANDROID_HOME, 'build-tools/37.0.0');
  const aapt = join(tools, 'aapt2.exe');
  const settings = JSON.parse(readFileSync(join(env.TEMP, 'private-settings.json'), 'utf8'));
  if (!/^sha256:[0-9a-f]{64}$/.test(settings.retirement) || settings['android:allowBackup'] !== 'false' ||
    settings['android:fullBackupContent'] !== '@xml/cetus_backup_rules' || settings['android:dataExtractionRules'] !== '@xml/cetus_data_extraction_rules') {
    throw new Error('Unexpected privacy settings');
  }
  const java = join(env.JAVA_HOME, 'bin/java.exe');
  const signer = join(tools, 'lib/apksigner.jar');
  function createKey() {
    if (mode === '--link') throw new Error('Resource linking does not use signing');
    const target = join(project, 'app/debug.keystore');
    const existing = lstatSync(target, { throwIfNoEntry: false });
    if (existing && (!existing.isFile() || existing.nlink !== 1 || realpathSync.native(target) !== target)) throw new Error('Unexpected debug key path');
    run(keytool, ['-genkeypair', '-keystore', key, '-alias', 'androiddebugkey',
      '-storepass', 'android', '-keypass', 'android', '-dname', 'CN=Isolated Debug', '-keyalg', 'RSA', '-validity', '7']);
    if (!resourcesOnly) copyFileSync(key, target);
  }
  const evidence = mkdtempSync(join(env.TEMP, 'evidence-'));
  function output(name, command, args) {
    if (name !== basename(name)) throw new Error('Unexpected evidence name');
    const path = join(evidence, name);
    const fd = openSync(path, 'wx');
    try { run(command, args, fd); } finally { closeSync(fd); }
    return readFileSync(path);
  }
  function verify(apk, cert = output('debug.der', keytool, ['-exportcert', '-keystore', key, '-storepass', 'android', '-alias', 'androiddebugkey'])) {
    const fingerprint = createHash('sha256').update(cert).digest('hex');
    const verified = output('debug-cert.log', java, ['-jar', signer, 'verify', '--print-certs', apk]).toString('utf8');
    verifyDebugSigner(verified, fingerprint);
    verifyPreset(output('preset.json', join(env.SystemRoot, 'System32/tar.exe'), ['-xOf', apk, 'assets/cetus-platform.json']));
    const manifest = verifyResources(apk, aapt, (name, ...args) => output('apk-' + name, ...args), settings.retirement);
    if (!resourcesOnly) {
      const entries = output('entries.log', join(env.SystemRoot, 'System32/tar.exe'), ['-tf', apk]).toString('utf8');
      verifyDebugApplication(manifest, entries, JSON.parse(readFileSync(join(project, '../app.json'), 'utf8')).expo);
      run(join(tools, 'zipalign.exe'), ['-c', '-P', '16', '4', apk]);
      const extract = file => output(file.replaceAll('/', '-'), join(env.SystemRoot, 'System32/tar.exe'), ['-xOf', apk, file]);
      const inventory = verifyPackagedCode(join(project, 'app/build/intermediates'), entries, extract);
      console.log('Verified packaged DEX and ELF files', inventory);
      const aar = join(project, '../modules/cetus-tailnet-go/android/build/outputs/cetus-tailnet.aar');
      for (const abi of ['arm64-v8a', 'x86_64']) {
        const library = name => readFileSync(join(evidence, `lib-${abi}-${name}`));
        const original = output(`jni-${abi}.so`, join(env.SystemRoot, 'System32/tar.exe'), ['-xOf', aar, `jni/${abi}/libgojni.so`]);
        verifyNativeCode(abi, original, library('libgojni.so'));
        if (make) verifyPackagedLibraries(root, abi, entries, library, (source, name) => {
          // AGP strips debug symbols. ELF section-table offsets can be inside the executable LOAD segment.
          const dest = join(evidence, `stripped-${abi}-${name}`);
          run(join(env.ANDROID_HOME, 'ndk/27.1.12297006/toolchains/llvm/prebuilt/windows-x86_64/bin/llvm-strip.exe'),
            ['--strip-unneeded', '-o', dest, source]);
          return readFileSync(dest);
        });
      }
      console.log('Verified debug identity, component visibility, Tailnet executable segments, ELF and APK alignment');
    }
    console.log('Verified binary manifest, retirement index and 9 exclusions in each of 3 backup policies');
    console.log('Verified temporary certificate and empty platform preset', apk);
  }
  return { run, createKey, verify, output, project, scratch, key, tools, aapt, java, signer, settings, evidence };
}

export function assemble(root, env, mode) {
  const { run, createKey, verify, output, project, scratch, key, tools, aapt, java, signer, settings, evidence } = debugTools(root, env, mode);
  const make = mode === '--assemble-make', linkOnly = mode === '--link';
  if (mode === '--resources') {
    createKey();
    // Isolate packaging from Gradle. This APK contains no app code or activities.
    const manifest = join(root, 'AndroidManifest.xml');
    writeFileSync(manifest, '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="dev.cetus.resources.test">' +
      '<uses-sdk android:minSdkVersion="26"/><application android:testOnly="true" android:hasCode="false" ' +
      ['android:allowBackup', 'android:fullBackupContent', 'android:dataExtractionRules'].map(key => `${key}="${settings[key]}"`).join(' ') +
      `><meta-data android:name="dev.dshmobile.nativemod.RETIREMENT_INDEX" android:value="${settings.retirement}"/></application></manifest>`, { flag: 'wx' });
    const linked = join(root, 'resource-test-unsigned.apk');
    const apk = join(root, 'resource-test.apk');
    const zip = join(root, 'compiled-resources.zip');
    run(aapt, ['compile', '--dir', 'app/src/main/res', '-o', zip]);
    const policies = ['xml_cetus_backup_rules.xml.flat', 'xml_cetus_data_extraction_rules.xml.flat'];
    for (const file of policies) output(file, join(env.SystemRoot, 'System32/tar.exe'), ['-xOf', zip, file]);
    run(aapt, ['link', '--manifest', manifest, '-I', join(env.ANDROID_HOME, 'platforms/android-37.0/android.jar'),
      '--debug-mode', '-A', 'app/src/main/assets', '-o', linked, ...policies.map(file => join(evidence, file))]);
    run(java, ['-jar', signer, 'sign', '--ks', key, '--ks-pass', 'pass:android', '--out', apk, linked]);
    return verify(apk);
  }
  const expo = stagePlugins(root, project);
  const distribution = join(scratch, 'gradle-home/wrapper/dists/gradle-9.4.1-bin');
  const launcher = readdirSync(distribution).map(name => join(distribution, name, 'gradle-9.4.1/lib/gradle-launcher-9.4.1.jar'))
    .find(file => existsSync(file) && realpathSync.native(file) === file);
  if (!launcher) throw new Error('No local Gradle 9.4.1 distribution');
  const guard = join(root, 'private.gradle');
  writeFileSync(guard, `if (!gradle.startParameter.offline) throw new GradleException('Only offline builds are allowed')
def root = new File(System.getenv('HOME')).parentFile.canonicalFile.toPath()
gradle.beforeSettings { s ->
  if (!s.settingsDir.canonicalFile.toPath().startsWith(root)) throw new GradleException('External included build requires a private source copy')
}

gradle.beforeProject { p ->
  if (!p.projectDir.canonicalFile.toPath().startsWith(root)) throw new GradleException('External native module requires a private source copy')
  // These repository identities select existing cached metadata. No requests or version overrides.
  if (p == p.rootProject && p.projectDir.canonicalFile.toPath() == root.resolve('apps/mobile/android')) {
    p.allprojects { sub ->
      sub.repositories.maven { url = new URI('https://maven.aliyun.com/repository/google') }
      sub.repositories.maven { url = new URI('https://maven.aliyun.com/repository/public') }
    }
  }
}
gradle.afterProject { p ->
  if (!p.layout.buildDirectory.get().asFile.canonicalFile.toPath().startsWith(root)) throw new GradleException('External build output refused')
}
`);
  const gradle = tasks => run(java, ['-classpath', launcher, 'org.gradle.launcher.GradleMain', '--offline', '--no-daemon', '--no-watch-fs',
    '-Dorg.gradle.jvmargs=-Xmx3072m -XX:MaxMetaspaceSize=1024m -Dfile.encoding=UTF-8',
    `-Pexpo.precompileAndroid.expoPlugin=${expo}`,
    '--max-workers=2', '--init-script', guard, '-Pandroid.builder.sdkDownload=false', '-Pkotlin.compiler.execution.strategy=in-process',
    '-Porg.gradle.java.installations.auto-download=false', ...tasks]);
  if (linkOnly || make) {
    gradle([':app:processDebugResources', ':app:mergeProjectDexDebug', ':app:mergeLibDexDebug', ':app:mergeDebugAssets',
      ...(make ? [':app:mergeExtDexDebug', ':app:generateAutolinkingNewArchitectureFiles', ':expo-modules-core:unpackExpoModulesV2Cpp'] : [])]);
    verifyLinked(project, tools, output, settings.retirement);
    if (linkOnly) return verifyAssetSwitch(project, () => gradle([':app:mergeDebugAssets']));
    buildNative(root, env);
    stageMakeLibraries(root, env);
  }
  createKey();
  gradle([':app:assembleDebug', '-x', 'lint']);
  verify(join(project, 'app/build/outputs/apk/debug/app-debug.apk'));
}

export function verifyPackagedCode(intermediate, entries, extract) {
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const pending = new Map();
  for (const task of ['dex/debug/mergeProjectDexDebug', 'dex/debug/mergeLibDexDebug', 'dex/debug/mergeExtDexDebug',
    'global_synthetics_dex/debug/generateDebugGlobalSynthetics']) {
    const dir = join(intermediate, task);
    if (realpathSync.native(dir) !== dir) throw new Error('Unexpected DEX directory');
    for (const name of readdirSync(dir, { recursive: true }).filter(f => f.endsWith('.dex'))) {
      const file = join(dir, name);
      if (realpathSync.native(file) !== file) throw new Error('Unexpected DEX file');
      const id = hash(readFileSync(file));
      pending.set(id, (pending.get(id) ?? 0) + 1);
    }
  }
  let dex = 0, libraries = 0;
  for (const file of entries.split(/\r?\n/)) {
    if (file.endsWith('.dex')) {
      if (!/^classes\d*\.dex$/.test(file)) throw new Error('Unexpected packaged DEX path');
      const id = hash(extract(file)), count = pending.get(id);
      if (!count) throw new Error('Unexpected packaged DEX content');
      if (count === 1) pending.delete(id);
      else pending.set(id, count - 1);
      dex++;
    } else if (file.endsWith('.so')) {
      const match = /^lib\/(arm64-v8a|x86_64)\/[\w.+-]+\.so$/.exec(file);
      if (!match) throw new Error('Unexpected packaged native path');
      verifyAndroidElf(match[1], extract(file));
      libraries++;
    }
  }
  if (pending.size || !dex || !libraries) throw new Error('Incomplete APK code inventory');
  return { dex, libraries };
}

export function verifyPackagedLibraries(root, abi, entries, extract, strip) {
  const names = new Set(entries.split(/\r?\n/));
  const required = [...builtLibraries, 'libexpo-modules-core.so', 'libexpo-modules-jsi.so', 'libc++_shared.so',
    'libfbjni.so', 'libjsi.so', 'libreactnative.so', 'libhermesvm.so', 'libgojni.so'];
  for (const name of required) {
    if (!names.has(`lib/${abi}/${name}`)) throw new Error(`Missing ${abi} ${name}`);
  }
  for (const name of builtLibraries) {
    const expected = strip(join(root, 'make/jni', abi, name), name);
    const actual = extract(name);
    verifyNativeCode(abi, expected, actual);
    if (!expected.equals(actual)) throw new Error(`Packaged ${abi} ${name} differs from stripped CMake output`);
  }
}

// Exercise the same generated asset writer as the Expo plugin, keeping the Gradle inputs and caches in place.
export function verifyAssetSwitch(project, merge) {
  const scratch = resolve(import.meta.dirname, '../../../.tmp');
  const root = resolve(project, '../../..');
  if (dirname(root) !== scratch || !/^cet078-[\w-]+$/.test(basename(root)) || project !== join(root, 'apps/mobile/android')) {
    throw new Error('Expected private Android project');
  }
  const source = join(project, 'app/src/main/assets/cetus-platform.json');
  const target = join(project, 'app/build/intermediates/assets/debug/mergeDebugAssets/cetus-platform.json');
  function check(file) {
    const stat = lstatSync(file);
    if (realpathSync.native(file) !== file || !stat.isFile() || stat.nlink !== 1) throw new Error('Unexpected shared platform asset');
    return readFileSync(file);
  }
  verifyPreset(check(source));
  verifyPreset(check(target));
  for (const fixture of [managedFixture, { CETUS_PLATFORM_PRESET: 'none' }]) {
    check(source);
    writePlatformPreset(project, fixture);
    const expected = Buffer.from(JSON.stringify(checkPlatformBundle(fixture)));
    if (!check(source).equals(expected)) throw new Error('Unexpected generated platform asset');
    merge();
    if (!check(target).equals(expected)) throw new Error('Stale merged platform asset');
    console.log('Verified Gradle asset switch', fixture.CETUS_PLATFORM_PRESET);
  }
}

function verifyResources(apk, aapt, output, retirement) {
  const tree = file => output(basename(file) + '.tree', aapt, ['dump', 'xmltree', '--file', file, apk]).toString('utf8');
  const manifest = tree('AndroidManifest.xml');
  const resources = output('resource-table.log', aapt, ['dump', 'resources', apk]).toString('utf8');
  const legacy = tree('res/xml/cetus_backup_rules.xml');
  const modern = tree('res/xml/cetus_data_extraction_rules.xml');
  verifyPrivateResources({ manifest, resources, legacy, modern }, retirement);
  return manifest;
}

export function verifyLinked(project, tools, output, retirement) {
  const intermediate = join(project, 'app/build/intermediates');
  verifyPreset(readFileSync(join(intermediate, 'assets/debug/mergeDebugAssets/cetus-platform.json')));
  const linked = join(intermediate, 'linked_resources_binary_format/debug/processDebugResources/linked-resources-binary-format-debug.ap_');
  const manifest = verifyResources(linked, join(tools, 'aapt2.exe'), output, retirement);
  verifyDebugManifest(manifest, JSON.parse(readFileSync(join(project, '../app.json'), 'utf8')).expo);
  verifyDexClasses(function* (task) {
    const dir = join(intermediate, 'dex/debug', task);
    const files = readdirSync(dir, { recursive: true }).filter(name => name.endsWith('.dex'));
    for (const [i, name] of files.entries()) {
      const file = join(dir, name);
      if (realpathSync.native(file) !== file) throw new Error('Unexpected DEX path');
      yield output(`${task}-${i}.log`, join(tools, 'dexdump.exe'), [file]).toString('utf8');
    }
    console.log('Read merged DEX', task, files.length);
  });
  console.log('Verified linked Android manifest, backup policies and merged preset. No APK assembled.');
}

export function verifyDexClasses(dumps) {
  const groups = {
    mergeProjectDexDebug: ['app/MainActivity', 'app/MainApplication'],
    mergeLibDexDebug: ['nativemod/PersonalTransport', 'nativemod/PersonalRevocation', 'nativemod/PersonalOnlineService',
      'nativemod/PersonalAlertTapActivity', 'nativemod/PersonalExportPicker'],
  };
  const owners = new Map(Object.entries(groups).flatMap(([task, names]) => names.map(name => [name, task])));
  const found = new Set();
  for (const task of Object.keys(groups)) {
    for (const dump of dumps(task)) {
      for (const [, id] of dump.matchAll(/^ +Class descriptor +: 'Ldev\/dshmobile\/([^';\r\n]+);' *\r?$/gm)) {
        if (!owners.has(id)) continue;
        if (owners.get(id) !== task || found.has(id)) throw new Error('Misplaced or duplicated DEX class');
        found.add(id);
      }
    }
  }
  if (found.size !== owners.size) throw new Error('Missing DEX class');
}
