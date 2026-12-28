import { spawnSync } from 'node:child_process';
import { closeSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { basename, delimiter, dirname, join, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const store = resolve(import.meta.dirname, '../../../node_modules/.pnpm');
const local = 'dsh-mobile-native';

// Resolve both lists the same way the stock Gradle settings do, before Gradle starts.
function inspect(app, env, phase) {
  function run(command) {
    const file = join(env.TEMP, `${phase}-${command}.json`);
    const fd = openSync(file, 'wx');
    try {
      const child = spawnSync(process.execPath, ['--no-warnings', '--eval', "require('expo/bin/autolinking')",
        'expo-modules-autolinking', command, '--platform', 'android', '--json'],
      { cwd: command === 'resolve' ? join(app, 'android') : app, env, stdio: ['ignore', fd, 'inherit'] });
      if (child.status !== 0) throw child.error ?? new Error('Android autolinking failed');
    } finally { closeSync(fd); }
    return JSON.parse(readFileSync(file, 'utf8'));
  }
  return { expo: run('resolve'), react: run('react-native-config') };
}

function inventory(app, { expo, react }) {
  const packages = new Map();
  for (const row of expo.modules) {
    if (row.projects.length !== 1 || packages.has(row.packageName)) throw new Error('Unexpected Expo project layout');
    const origin = dirname(row.projects[0].sourceDir);
    if (row.projects[0].sourceDir !== join(origin, 'android') || row.projects[0].aarProjects?.length) throw new Error('Unexpected Expo source');
    packages.set(row.packageName, origin);
    for (const plugin of row.plugins ?? []) {
      if (row.packageName !== 'expo-modules-core' || plugin.id !== 'expo-module-gradle-plugin'
        || plugin.sourceDir !== join(origin, plugin.id)) throw new Error('Unexpected included plugin');
    }
  }
  for (const [name, row] of Object.entries(react.dependencies)) {
    const android = row.platforms.android;
    if (!android) continue;
    if (android.sourceDir !== join(row.root, 'android') || packages.has(name) && packages.get(name) !== row.root) {
      throw new Error(`Conflicting Android source for ${name}`);
    }
    for (const file of [android.cmakeListsPath, android.cxxModuleCMakeListsPath]) {
      if (file && !resolve(file).startsWith(row.root + sep)) throw new Error('External CMake project');
    }
    packages.set(name, row.root);
  }
  if (packages.get(local) !== join(app, 'modules', local)) throw new Error('Missing private native module');
  packages.delete(local);
  return packages;
}

// No change to module classes, versions, generated code paths, Gradle plugins or repositories is allowed.
export function verifyAutolinking(app, before, after) {
  const original = inventory(app, before), staged = inventory(app, after);
  const paths = new Map();
  for (const [name, source] of original) {
    const dest = join(app, 'node_modules', name);
    if (staged.get(name) !== dest) throw new Error(`Unstaged Android package ${name}`);
    paths.set(source, dest);
    paths.set(source.replaceAll('\\', '/'), dest.replaceAll('\\', '/'));
  }
  const expected = JSON.parse(JSON.stringify(before, (_, value) => {
    if (typeof value === 'string') {
      for (const [source, dest] of paths) {
        if (value === source || value.startsWith(source + sep) || value.startsWith(source + '/')) return dest + value.slice(source.length);
      }
    }
    return value;
  }));
  if (!isDeepStrictEqual(expected, after)) throw new Error('Native module inventory changed');
  return staged.size;
}

export function copyNativePackage(source, target) {
  mkdirSync(dirname(target), { recursive: true });
  if (realpathSync.native(dirname(target)) !== dirname(target)) throw new Error('Unexpected native target link');
  mkdirSync(target);
  for (const part of ['android', 'common', 'src', 'scripts', 'config', 'bin', 'local-maven-repo', 'expo-module-gradle-plugin',
    'package.json', 'expo-module.config.json', 'react-native.config.js', 'config-plugins.js', 'bundledNativeModules.json']) {
    const path = join(source, part);
    if (!existsSync(path)) continue;
    cpSync(path, join(target, part), { recursive: true, force: false, errorOnExist: true, filter(file) {
      const name = basename(file);
      if (name.startsWith('.') || ['node_modules', 'build', 'local.properties', 'gradle.properties.local', 'google-services.json', 'keystore.properties'].includes(name)
        || /\.(keystore|jks|pem|p12|key)$/i.test(name)) return false;
      const st = lstatSync(file);
      if ((!st.isDirectory() && !st.isFile()) || realpathSync.native(file) !== file) throw new Error('Unexpected native source link');
      return true;
    } });
  }
}

export function stageAutolinkingProjects(root, env) {
  const app = join(root, 'apps/mobile');
  const modules = join(app, 'node_modules');
  if (realpathSync.native(app) !== app || env.HOME !== join(root, 'home') || env.TEMP !== join(root, 'tmp')) throw new Error('Expected private project');
  const before = inspect(app, env, 'original');
  const original = inventory(app, before);
  mkdirSync(modules);
  for (const [name, source] of original) {
    if (!/^(?:@[a-z0-9-]+\/)?[a-z0-9-]+$/.test(name) || !source.startsWith(store + sep) || realpathSync.native(source) !== source
      || !source.endsWith(join('node_modules', name))) throw new Error('Unexpected native dependency');
    copyNativePackage(source, join(modules, name));
  }
  // Keep Node-only dependencies resolvable from their installed pnpm locations.
  env.NODE_PATH = [env.NODE_PATH, dirname(original.get('expo')), dirname(original.get('expo-constants'))].join(delimiter);
  return verifyAutolinking(app, before, inspect(app, env, 'staged'));
}
