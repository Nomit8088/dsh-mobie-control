import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { verifyAndroidElf } from './native.mjs';

const packages = ['react-android-0.88.0-debug', 'kolibri-android-0.2.3', 'fbjni-0.7.0', 'hermes-android-260318099.0.4-debug'];
const abis = ['arm64-v8a', 'x86_64'];
export const builtLibraries = ['libappmodules.so', 'libreact_codegen_rnsvg.so', 'libexpo-modules-v2.so'];

function checked(path) {
  if (realpathSync.native(path) !== path) throw new Error('Unexpected native build path');
  return path;
}

// Resolve only debug Prefab inputs from the current Gradle invocation. Do not reuse other builds' outputs.
function prefabs(cache) {
  const transforms = checked(join(cache, '9.4.1/transforms'));
  const paths = new Map();
  for (const id of readdirSync(transforms)) {
    if (!/^[a-f0-9]{32}$/.test(id)) continue;
    const dir = join(transforms, id, 'transformed');
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(checked(dir))) {
      const prefab = join(dir, name, 'prefab');
      if (!existsSync(prefab)) continue;
      if (!packages.includes(name) || paths.has(name)) throw new Error('Unexpected or ambiguous Prefab dependency');
      paths.set(name, checked(prefab));
    }
  }
  if (paths.size !== packages.length) throw new Error('Missing Gradle Prefab inputs');
  return packages.map(name => paths.get(name));
}

function privateApp(root, env) {
  const repo = resolve(import.meta.dirname, '../../..');
  if (!root.startsWith(join(repo, '.tmp') + sep) || !/^cet078-[\w-]+$/.test(root.slice(join(repo, '.tmp').length + 1))
    || env.GRADLE_USER_HOME !== join(root, 'home/gradle') || env.TEMP !== join(root, 'tmp')) throw new Error('Expected a private project');
  return checked(join(root, 'apps/mobile'));
}

export function buildNative(root, env) {
  const repo = resolve(import.meta.dirname, '../../..');
  const app = privateApp(root, env);
  const android = checked(join(app, 'android'));
  const expo = checked(join(app, 'node_modules/expo-modules-core/android'));
  const rn = realpathSync.native(join(repo, 'apps/mobile/node_modules/react-native'));
  if (!rn.startsWith(join(repo, 'node_modules/.pnpm') + sep)) throw new Error('Unexpected React Native SDK');
  const cache = checked(join(root, 'home/gradle/caches'));
  const deps = prefabs(cache);
  const cli = checked(join(cache, 'modules-2/files-2.1/com.google.prefab/cli/2.1.0/aa32fec809c44fa531f01dcfb739b5b3304d3050/cli-2.1.0-all.jar'));
  const ndk = join(env.ANDROID_HOME, 'ndk/27.1.12297006');
  const cmake = join(env.ANDROID_HOME, 'cmake/3.22.1/bin/cmake.exe');
  const base = join(root, 'make');
  mkdirSync(base);
  function run(command, args) {
    const child = spawnSync(command, args.map(arg => arg.replaceAll('\\', '/')), { cwd: base, env, stdio: ['ignore', 'inherit', 'inherit'] });
    if (child.status !== 0) throw child.error ?? new Error(`Native build failed (${child.status})`);
  }
  for (const abi of abis) {
    const out = join(base, 'jni', abi);
    for (const name of ['expo', 'app']) {
      const prefab = join(base, 'prefab-' + name + '-' + abi);
      run(join(env.JAVA_HOME, 'bin/java.exe'), ['--enable-native-access', 'ALL-UNNAMED', '--class-path', cli, 'com.google.prefab.cli.AppKt',
        '--build-system', 'cmake', '--platform', 'android', '--abi', abi, '--os-version', '24', '--stl', 'c++_shared',
        '--ndk-version', '27', '--output', prefab, ...deps.slice(0, name === 'app' ? 4 : 3)]);
      const build = join(base, name + '-' + abi);
      const source = name === 'app' ? join(rn, 'ReactAndroid/cmake-utils/default-app-setup') : expo;
      const flags = name === 'app' ? [`-DPROJECT_BUILD_DIR=${android}/app/build`, `-DPROJECT_ROOT_DIR=${android}`, `-DREACT_ANDROID_DIR=${rn}/ReactAndroid`]
        : [`-DREACT_NATIVE_DIR=${rn}`, '-DREACT_NATIVE_TARGET_VERSION=88', '-DUSE_HERMES=false', '-DUNIT_TEST=false',
          `-DEXPO_MODULES_V2_CPP_DIR=${expo}/build/expo-modules-v2-cpp`, `-DEXPO_PREBUILT_NATIVE_LIBS_DIR=${expo}/build/expo-prebuilt-natives`];
      run(cmake, ['-S', source, '-B', build, '-G', 'MinGW Makefiles', `-DCMAKE_MAKE_PROGRAM=${ndk}/prebuilt/windows-x86_64/bin/make.exe`,
        `-DANDROID_ABI=${abi}`, '-DANDROID_PLATFORM=android-24', `-DCMAKE_TOOLCHAIN_FILE=${ndk}/build/cmake/android.toolchain.cmake`,
        '-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON', '-DANDROID_STL=c++_shared', '-DCMAKE_BUILD_TYPE=Debug', `-DCMAKE_FIND_ROOT_PATH=${prefab}`,
        `-DCMAKE_LIBRARY_OUTPUT_DIRECTORY=${out}`, `-DCMAKE_RUNTIME_OUTPUT_DIRECTORY=${out}`, ...flags]);
      run(cmake, ['--build', build, '--parallel', '2']);
    }
    for (const file of builtLibraries) verifyAndroidElf(abi, readFileSync(checked(join(out, file))));
    console.log('Verified CMake debug targets', abi);
  }
}

// Only after successful native compilation, supply the same targets via the private debug source set.
export function stageMakeLibraries(root, env) {
  const app = privateApp(root, env);
  const jni = checked(join(root, 'make/jni'));
  if (readdirSync(jni).sort().join() !== abis.join()) throw new Error('Unexpected native ABIs');
  for (const abi of abis) {
    const out = checked(join(jni, abi));
    if (readdirSync(out).sort().join() !== [...builtLibraries].sort().join()) throw new Error('Unexpected native targets');
    for (const file of builtLibraries) verifyAndroidElf(abi, readFileSync(checked(join(out, file))));
  }
  const scripts = ['android/app/build.gradle', 'node_modules/expo-modules-core/android/build.gradle'].map(name => {
    const file = checked(join(app, name));
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || readFileSync(file, 'utf8').includes('Cetus isolated Make')) throw new Error('Expected fresh private Gradle script');
    return file;
  });
  for (const [index, file] of scripts.entries()) {
    appendFileSync(file, `
// Cetus isolated Make outputs are valid for this debug build only.
if (!gradle.startParameter.offline || gradle.startParameter.taskNames != [':app:assembleDebug']) throw new GradleException('Expected offline debug task')
androidComponents.finalizeDsl { dsl ->
  if (dsl.externalNativeBuild.cmake.path == null) throw new GradleException('Missing original CMake project')
  dsl.externalNativeBuild.cmake.path = null
  ${index === 0 ? "dsl.sourceSets.getByName('debug').jniLibs.srcDir(new File(System.getenv('HOME')).parentFile.toPath().resolve('make/jni').toFile())" : ''}
}
`);
  }
}
