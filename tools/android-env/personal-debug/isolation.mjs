import { copyFileSync, lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join, delimiter, resolve, sep } from 'node:path';
import { checkPlatformBundle } from '../check-platform-bundle.mjs';

export function debugEnvironment(root, jdk, sdk, deps, cache) {
  const home = join(root, 'home');
  const tmp = join(root, 'tmp');
  const system = process.env.SystemRoot;
  return {
    SystemRoot: system, ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT,
    PATH: [dirname(process.execPath), join(jdk, 'bin'), system && join(system, 'System32'), system].filter(Boolean).join(delimiter),
    HOME: home, USERPROFILE: home, APPDATA: join(home, 'roaming'), LOCALAPPDATA: join(home, 'local'), TEMP: tmp, TMP: tmp,
    GRADLE_USER_HOME: join(home, 'gradle'), GRADLE_RO_DEP_CACHE: cache, JAVA_HOME: jdk,
    ANDROID_HOME: sdk, ANDROID_SDK_ROOT: sdk, ANDROID_USER_HOME: join(home, '.android'),
    NODE_PATH: deps, NODE_ENV: 'development', CI: '1', EXPO_NO_DOTENV: '1', EXPO_OFFLINE: '1', EXPO_NO_TELEMETRY: '1',
    EXPO_HOME: join(home, '.expo'), CETUS_PLATFORM_PRESET: 'none',
  };
}

// Only walk source directories. Never traverse a developer's Android project, local config or linked directories.
export function copySources(input, output) {
  mkdirSync(output);
  const native = 'modules/dsh-mobile-native';
  const files = new Set(['app.json', 'package.json', 'App.tsx', 'index.ts', 'metro.config.js', 'tsconfig.json', `${native}/package.json`,
    `${native}/index.ts`, `${native}/push.ts`, `${native}/expo-module.config.json`,
    `${native}/android/build.gradle`, `${native}/android/cetus-push.gradle`,
    `${native}/android/tailnet-consumer-rules.pro`]);
  const trees = ['src', 'plugins', 'assets', `${native}/android/src/main`, `${native}/android/src/pushNone`];
  function visit(dir) {
    if (realpathSync.native(join(input, dir)) !== resolve(input, dir)) throw new Error('Unexpected source link');
    for (const entry of readdirSync(join(input, dir), { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink() || ['node_modules', 'build'].includes(entry.name)) continue;
      const file = dir ? `${dir}/${entry.name}` : entry.name;
      const source = trees.some(tree => file === tree || file.startsWith(`${tree}/`));
      if (entry.isDirectory() && (source || trees.some(tree => tree.startsWith(`${file}/`)))) visit(file);
      if (entry.isFile() && (files.has(file) || (source && /\.(tsx?|js|xml|kt|png|webp|svg|ttf)$/.test(file))
        || file === `${native}/android/src/main/assets/cetus-tailnet-third-party-notices.txt`)) {
        if (realpathSync.native(join(input, file)) !== resolve(input, file)) throw new Error('Unexpected source file link');
        mkdirSync(dirname(join(output, file)), { recursive: true });
        copyFileSync(join(input, file), join(output, file));
      }
    }
  }
  visit('');
}

// The debug-only override may consume a private build without replacing the module's existing AAR.
export function isolatedAar(scratch, file) {
  const path = resolve(file);
  if (!path.startsWith(scratch + sep) || basename(path) !== 'cetus-tailnet.aar' || realpathSync.native(path) !== path) {
    throw new Error('Expected a private Tailnet AAR under the repository scratch directory');
  }
  const st = lstatSync(path);
  if (!st.isFile() || st.nlink !== 1 || st.size === 0) throw new Error('Invalid Tailnet AAR');
  return path;
}

export function verifyPreset(buffer) {
  const expected = checkPlatformBundle({ CETUS_PLATFORM_PRESET: 'none' });
  if (!Buffer.isBuffer(buffer) || !buffer.equals(Buffer.from(JSON.stringify(expected)))) throw new Error('Invalid debug preset');
}

// Read aapt2 dump xmltree, not the pre-link XML. Keep attributes attached to their own element.
function xmlTree(dump) {
  const stack = [], roots = [];
  for (const line of dump.split(/\r?\n/)) {
    const element = /^( *)E: ([^ ]+)/.exec(line);
    if (element) {
      const node = { depth: element[1].length, tag: element[2], attrs: new Map(), children: [] };
      while (stack.at(-1)?.depth >= node.depth) stack.pop();
      (stack.at(-1)?.children ?? roots).push(node);
      stack.push(node);
      continue;
    }
    const attr = /^\s*A: (?:http:\/\/schemas.android.com\/apk\/res\/android:)?([\w.-]+)(?:\(0x[\da-f]+\))?=(.*?)(?: \(Raw: .+\))?$/.exec(line);
    if (!attr) continue;
    const current = stack.at(-1);
    if (!current || current.attrs.has(attr[1])) throw new Error('Ambiguous Android attribute');
    current.attrs.set(attr[1], attr[2]);
  }
  if (roots.length !== 1) throw new Error('Invalid Android XML tree');
  return roots[0];
}

export function verifyDebugManifest(manifest, expo) {
  const root = xmlTree(manifest);
  const apps = root.children.filter(node => node.tag === 'application');
  const app = apps[0];
  const version = root.attrs.get('versionCode') ?? '';
  if (root.tag !== 'manifest' || root.attrs.get('package') !== JSON.stringify(expo.android.package)
    || !/^(?:\d+|0x[0-9a-f]+)$/i.test(version) || Number(version) !== expo.android.versionCode
    || root.attrs.get('versionName') !== JSON.stringify(expo.version) || apps.length !== 1
    || app.attrs.get('debuggable') !== 'true' || app.attrs.get('hasCode') === 'false') throw new Error('Unexpected debug application identity');
  for (const permission of ['CAMERA', 'INTERNET']) {
    if (!root.children.some(e => e.tag === 'uses-permission' && e.attrs.get('name') === `"android.permission.${permission}"`
      && !e.attrs.has('maxSdkVersion'))) throw new Error('Missing direct access permission');
  }
  for (const [tag, name, attrs] of [
    ['service', 'PersonalOnlineService', { stopWithTask: 'true' }],
    ['activity', 'PersonalAlertTapActivity', {}],
    ['service', 'CetusFcmMessagingService', { enabled: 'false' }],
  ]) {
    const components = app.children.filter(e => e.tag === tag && e.attrs.get('name') === `"dev.dshmobile.nativemod.${name}"`);
    if (components.length !== 1 || components[0].attrs.get('exported') !== 'false'
      || Object.entries(attrs).some(([key, value]) => components[0].attrs.get(key) !== value)) throw new Error(`Unsafe or missing ${name}`);
  }
}

export function verifyDebugApplication(manifest, entries, expo) {
  verifyDebugManifest(manifest, expo);
  const files = entries.split(/\r?\n/).filter(Boolean);
  if (new Set(files).size !== files.length || !files.includes('classes.dex') || !files.includes('assets/cetus-platform.json')
    || files.some(f => /\.(?:jks|keystore|pem|p12|key)$/i.test(f))
    || files.filter(f => f.endsWith('/libgojni.so')).sort().join() !== 'lib/arm64-v8a/libgojni.so,lib/x86_64/libgojni.so') {
    throw new Error('Invalid debug APK inventory');
  }
}

export function verifyPrivateResources({ manifest, resources, legacy, modern }, retirement) {
  const root = xmlTree(manifest);
  const apps = root.children.filter(e => e.tag === 'application');
  const app = apps[0];
  if (root.tag !== 'manifest' || apps.length !== 1 || app.attrs.get('allowBackup') !== 'false') throw new Error('Android backup enabled or unknown');
  const index = app.children.filter(e => e.tag === 'meta-data' && e.attrs.get('name') === '"dev.dshmobile.nativemod.RETIREMENT_INDEX"');
  if (index.length !== 1 || index[0].attrs.get('value') !== `"${retirement}"`) throw new Error('Retirement index mismatch');
  for (const [attr, name] of [['fullBackupContent', 'cetus_backup_rules'], ['dataExtractionRules', 'cetus_data_extraction_rules']]) {
    const matches = [...resources.matchAll(/^\s*resource (0x[0-9a-f]+) xml\/(\w+)\s*\r?\n +\(\) \(file\) res\/xml\/(\w+)\.xml type=XML\s*$/gm)]
      .filter(m => m[2] === name && m[3] === name);
    if (matches.length !== 1 || app.attrs.get(attr) !== `@${matches[0][1]}`) throw new Error(`Incorrect ${attr} reference`);
  }
  const old = xmlTree(legacy), current = xmlTree(modern);
  if (old.tag !== 'full-backup-content' || current.tag !== 'data-extraction-rules' ||
    current.children.map(e => e.tag).sort().join() !== 'cloud-backup,device-transfer') throw new Error('Missing backup policy');
  for (const group of [old, ...current.children]) {
    const domains = new Set(['root', 'file', 'database', 'sharedpref', 'external', 'device_root', 'device_file', 'device_database', 'device_sharedpref']);
    for (const e of group.children) {
      const domain = /^"(\w+)"$/.exec(e.attrs.get('domain'))?.[1];
      if (e.tag !== 'exclude' || e.attrs.get('path') !== '"."' || e.children.length || !domains.delete(domain)) throw new Error('Invalid backup exclusion');
    }
    if (domains.size) throw new Error('Incomplete backup exclusions');
  }
}
