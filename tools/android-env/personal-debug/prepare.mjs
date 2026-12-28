import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { copySources, debugEnvironment, isolatedAar, verifyPreset } from './isolation.mjs';
import { stageAutolinkingProjects } from './autolink.mjs';
import { assemble } from './assemble.mjs';
import { seedGradleCache } from './cache.mjs';
import { compileAndroid, managedFixture } from './bundle.mjs';

if (process.platform !== 'win32') throw new Error('Requires the local Windows Android toolchain');
const gradle = ['--assemble', '--assemble-make', '--link'].includes(process.argv[2]);
if (process.argv.length > (gradle ? 4 : 3)
  || (!gradle && ![undefined, '--resources', '--bundle', '--autolink'].includes(process.argv[2]))) throw new Error('Invalid mode');
const repo = resolve(import.meta.dirname, '../../..');
const scratch = join(repo, '.tmp');
mkdirSync(scratch, { recursive: true });
if (realpathSync.native(scratch) !== scratch) throw new Error('Unexpected scratch location');
const override = process.argv[3] === undefined ? undefined : isolatedAar(scratch, process.argv[3]);
const root = mkdtempSync(join(scratch, 'cet078-'));
console.log('Private debug workspace', root);
const mobile = join(repo, 'apps/mobile');
const app = join(root, 'apps/mobile');
const modules = join(mobile, 'node_modules');
const expo = realpathSync.native(join(modules, 'expo'));
if (!expo.startsWith(join(repo, 'node_modules/.pnpm') + sep)) throw new Error('Expected workspace Expo dependency');
const env = debugEnvironment(root, 'D:/dev/jdk-17', 'D:/dev/android-sdk', modules, join(scratch, 'gradle-home/caches'));
for (const dir of [dirname(app), env.HOME, env.TEMP, env.ANDROID_USER_HOME, env.GRADLE_USER_HOME]) mkdirSync(dir, { recursive: true });
copySources(mobile, app);
// Mount dependencies next to the project, outside all writable prebuild paths.
if (realpathSync.native(modules) !== modules) throw new Error('Unexpected dependency location');
const mount = join(dirname(app), 'node_modules');
symlinkSync(modules, mount, 'junction');
process.on('exit', () => {
  if (realpathSync.native(mount) !== modules) throw new Error('Unexpected dependency junction');
  rmdirSync(mount); // Non-recursive, disconnect the junction only.
  // Each prebuild also expands a stock Expo template under the private temporary directory.
  if (realpathSync.native(env.TEMP) !== join(root, 'tmp')) throw new Error('Unexpected temporary directory');
  const templates = readdirSync(env.TEMP, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && /^[0-9a-f]{32}$/.test(entry.name))
    .map(entry => join(env.TEMP, entry.name, 'android/app/debug.keystore'));
  for (const file of [join(env.HOME, 'test.keystore'), join(app, 'android/app/debug.keystore'), ...templates]) {
    if (!existsSync(file)) continue;
    if (realpathSync.native(file) !== file || !lstatSync(file).isFile()) throw new Error('Unexpected debug key location');
    unlinkSync(file);
  }
});
const checker = join(repo, 'tools/android-env/check-platform-bundle.mjs');
mkdirSync(join(root, 'tools/android-env'), { recursive: true });
writeFileSync(join(root, 'tools/android-env/check-platform-bundle.mjs'), `export * from '${pathToFileURL(checker)}';\n`);
// Node's file permissions protect the existing pnpm dependencies from writes during prebuild.
const prebuild = join(import.meta.dirname, 'prebuild.mjs');
const bundle = process.argv[2] === '--bundle';
const protocol = join(repo, 'packages/mobile-protocol');
const read = [root, modules, join(repo, 'node_modules'), checker, bundle ? protocol : join(protocol, 'lib'), prebuild];
// Expo probes absent optional dependencies (such as react-dom) at each ancestor.
for (let dir = scratch; ; dir = dirname(dir)) {
  const candidate = join(dir, 'node_modules');
  if (!existsSync(candidate)) read.push(join(candidate, '*'));
  if (dirname(dir) === dir) break;
}
if (bundle) {
  env.NODE_ENV = 'production';
  const pnpm = join(repo, 'node_modules/.pnpm');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ private: true, workspaces: ['apps/mobile'] }));
  // The copied project and the physical pnpm store are separate Metro roots.
  env.EXPO_OVERRIDE_METRO_CONFIG = join(app, 'metro.offline.js');
  writeFileSync(env.EXPO_OVERRIDE_METRO_CONFIG, `const config = require('./metro.config.js');
config.watchFolders = [__dirname, ${JSON.stringify(pnpm)}, ${JSON.stringify(protocol)}];
config.resolver.useWatchman = false;
config.resolver.nodeModulesPaths.push(${JSON.stringify(join(pnpm, 'node_modules'))});
config.resolver.blockList.push(/[\\\\/](?:build\\\\intermediates|\\.gradle|\\.cxx)[\\\\/]/);
module.exports = config;\n`);
}
for (const settings of bundle ? [{ ...env, ...managedFixture }, env] : [env]) {
  const child = spawnSync(process.execPath, ['--permission', ...read.map(file => `--allow-fs-read=${file}`),
    ...[app, env.HOME, env.TEMP].map(file => `--allow-fs-write=${file}`), prebuild, expo, ...(bundle ? ['--bundle'] : [])],
  { cwd: app, env: settings, stdio: ['ignore', 'inherit', 'inherit'] });
  if (child.error) throw child.error;
  if (child.status !== 0) process.exit(child.status ?? 1);
  const asset = readFileSync(join(app, 'android/app/src/main/assets/cetus-platform.json'));
  if (bundle) compileAndroid(app, settings, asset);
  else verifyPreset(asset);
  console.log('Verified Android preset after offline prebuild', settings.CETUS_PLATFORM_PRESET);
}
if (process.argv[2] === '--resources') assemble(root, env, '--resources');
if (gradle || process.argv[2] === '--autolink') {
  console.log('Verified private autolinking sources', stageAutolinkingProjects(root, env));
}
if (gradle) {
  const aar = 'modules/cetus-tailnet-go/android/build/outputs/cetus-tailnet.aar';
  const source = override ?? join(mobile, aar);
  if (realpathSync.native(source) !== source) throw new Error('Unexpected AAR path');
  mkdirSync(dirname(join(app, aar)), { recursive: true });
  copyFileSync(source, join(app, aar));
  if (!readFileSync(source).equals(readFileSync(join(app, aar)))) throw new Error('Staged AAR differs');
  console.log('Verified staged Tailnet AAR', override ? 'isolated build' : 'existing module output');
  const secondary = join(scratch, 'gradle-user-home/caches');
  if (existsSync(join(secondary, 'modules-2/metadata-2.107'))) {
    console.log('Verified private Gradle cache', await seedGradleCache(env, secondary));
  }
  assemble(root, env, process.argv[2]);
}
