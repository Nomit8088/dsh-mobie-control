/**
 * P2 spike — static evidence collector (no device, no Android SDK needed).
 *
 * Reads the installed Expo SDK 58 / React Native 0.88 packages plus the
 * `expo` prebuild template and records, with exact file/line evidence:
 *   - RN `fetch`/`WebSocket` cannot customise the TLS trust store from JS
 *     (the native hooks are @JvmStatic-only, not bridged to JS);
 *   - Hermes / RN 0.88 / Expo 58 provide no `crypto.getRandomValues` or
 *     `crypto.subtle` (so Ed25519 needs @noble/hashes' pure JS SHA-512 and
 *     native entropy; signing-key bytes must not rely on JS RNG);
 *   - Expo SDK 58 Android build toolchain defaults (compileSdk/minSdk/
 *     targetSdk/buildTools/NDK/AGP/Kotlin/Gradle/hermesc);
 *   - local Expo module directory convention (`./modules`, expo-module.config.json).
 *
 * Optional deep checks run only if the git-ignored `.tmp` spike workspace has
 * the npm tarballs extracted (see tools/mobile-spikes/README.md):
 *   - react-native-ssl-pinning@1.6.0 (no WebSocket API, stale Android build);
 *   - expo-secure-store@58.0.2 (AES-GCM Keystore wrapping + backup exclusion).
 *
 * Run from repo root:  node tools/mobile-spikes/static/check-rn-and-build-facts.mjs
 * Exit 0 = all required checks pass. Writes out/static-evidence-report.json.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..', '..');
const APP_ROOT = path.join(REPO_ROOT, 'apps', 'mobile');
const TMP = process.env.SPIKES_TMP || path.join(REPO_ROOT, '.tmp', 'mobile-spikes');
const OUT_DIR = path.join(REPO_ROOT, 'tools', 'mobile-spikes', 'out');
const OUT_FILE = path.join(OUT_DIR, 'static-evidence-report.json');
const requireFromApp = createRequire(path.join(APP_ROOT, 'package.json'));

function pkgDir(name) {
  return path.dirname(requireFromApp.resolve(name + '/package.json'));
}
function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function read(file) {
  return fs.readFileSync(file, 'utf8');
}
function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function snippetAround(text, needle, before = 300, after = 500) {
  const index = text.indexOf(needle);
  if (index < 0) return null;
  const start = Math.max(0, index - before);
  const end = Math.min(text.length, index + needle.length + after);
  return text.slice(start, end).replace(/\r\n/g, '\n');
}
/** Returns first matching line with its number. */
function findLine(file, pattern) {
  const lines = read(file).split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    if (pattern.test(lines[i])) return { line: i + 1, text: lines[i].trim() };
  }
  return null;
}
function walkFiles(root, extensions, limit = 20000) {
  const found = [];
  const stack = [root];
  while (stack.length && found.length < limit) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'build') continue;
        stack.push(full);
      } else if (extensions.some((ext) => entry.name.endsWith(ext))) {
        found.push(full);
      }
    }
  }
  return found;
}
function countPattern(root, extensions, regex) {
  const hits = [];
  for (const file of walkFiles(root, extensions)) {
    let text;
    try {
      text = read(file);
    } catch {
      continue;
    }
    const matches = text.match(regex);
    if (matches) hits.push({ file, count: matches.length });
  }
  return hits;
}

const checks = [];
const facts = {};
function check(id, passed, detail) {
  checks.push({ id, passed: Boolean(passed), detail });
  console.log((passed ? '[PASS] ' : '[FAIL] ') + id + (detail === undefined ? '' : ' — ' + JSON.stringify(detail).slice(0, 300)));
}
function fact(key, value) {
  facts[key] = value;
  return value;
}

// ---------------------------------------------------------------- packages
const rnDir = pkgDir('react-native');
const expoDir = pkgDir('expo');
const rnPkg = readJson(path.join(rnDir, 'package.json'));
const expoPkg = readJson(path.join(expoDir, 'package.json'));
const appPkg = readJson(path.join(APP_ROOT, 'package.json'));
fact('packages', {
  reactNative: rnPkg.version,
  expo: expoPkg.version,
  react: appPkg.dependencies.react,
  node: process.version,
  nodeEngines: rnPkg.engines,
});
check(
  'packages.expo58-rn088',
  expoPkg.version.startsWith('58.') && rnPkg.version === '0.88.0',
  { expo: expoPkg.version, reactNative: rnPkg.version, react: appPkg.dependencies.react }
);
check(
  'packages.node-engine-ok',
  (() => {
    const major = Number(process.versions.node.split('.')[0]);
    return major === 22 || major === 24 || major >= 26;
  })(),
  { node: process.version, engines: rnPkg.engines?.node }
);

// --------------------------------------- RN WebSocket / fetch trust-store
const wsJsPath = path.join(rnDir, 'Libraries', 'WebSocket', 'WebSocket.js');
const wsJs = read(wsJsPath);
const connectCall = snippetAround(wsJs, 'NativeWebSocketModule.connect(', 100, 320);
const wsOptionsMatch = /NativeWebSocketModule\.connect\(\s*url,\s*protocolList,\s*\{([\s\S]*?)\},/.exec(wsJs);
const wsOptionKeys = wsOptionsMatch ? wsOptionsMatch[1] : '';
fact('rnWebSocketJs', {
  path: path.relative(REPO_ROOT, wsJsPath),
  connectCall: connectCall,
  connectOptionsLiteral: wsOptionKeys,
  documentedOptionsType: (snippetAround(wsJs, 'options: ?{headers?', 0, 200) || '').split('\n')[0],
});
check(
  'rnWebSocketJs.optionsOnlyHeaders',
  /headers/.test(wsOptionKeys) && !/\b(tls|trust|certificate|ssl|socketFactory|pin)\b/i.test(wsOptionKeys),
  { optionKeys: wsOptionKeys.trim() }
);
check(
  'rnWebSocketJs.noTlsOptionInConnectSignature',
  !/NativeWebSocketModule\.connect\(([\s\S]{0,200})(tls|trust|certificate|ssl|pin)/i.test(wsJs),
  'WebSocket constructor options only support { headers, origin } — no trust-store parameter'
);

const wsModuleKtPath = path.join(
  rnDir,
  'ReactAndroid',
  'src',
  'main',
  'java',
  'com',
  'facebook',
  'react',
  'modules',
  'websocket',
  'WebSocketModule.kt'
);
const wsModuleKt = read(wsModuleKtPath);
const globalClientLine = findLine(wsModuleKtPath, /OkHttpClientProvider\.getOkHttpClient\(\)/);
const nativeHook = {
  setCustomClientBuilder: findLine(wsModuleKtPath, /fun setCustomClientBuilder\(/),
  jvmStaticAnnotation: findLine(wsModuleKtPath, /@JvmStatic/),
  companionObject: findLine(wsModuleKtPath, /companion object/),
};
fact('rnWebSocketAndroid', {
  path: path.relative(REPO_ROOT, wsModuleKtPath),
  globalOkHttpClientLine: globalClientLine,
  nativeOnlyHooks: nativeHook,
});
check(
  'rnWebSocketAndroid.usesGlobalOkHttpClient',
  Boolean(globalClientLine) && globalClientLine.line > 0,
  globalClientLine
);
check(
  'rnWebSocketAndroid.hooksAreNativeOnly',
  Boolean(nativeHook.setCustomClientBuilder) && Boolean(nativeHook.jvmStaticAnnotation),
  {
    note: 'setCustomClientBuilder/@JvmStatic are Java-only static APIs; a JSI/TurboModule could call them, plain JS cannot. Applying them would mutate the process-wide RN networking client.',
    hooks: nativeHook,
  }
);

const networkingKtPath = path.join(
  rnDir,
  'ReactAndroid',
  'src',
  'main',
  'java',
  'com',
  'facebook',
  'react',
  'modules',
  'network',
  'NetworkingModule.kt'
);
const networkingKt = read(networkingKtPath);
const createClientLine = findLine(networkingKtPath, /OkHttpClientProvider\.createClient\(/);
fact('rnFetchAndroid', {
  path: path.relative(REPO_ROOT, networkingKtPath),
  createClientLine,
  customClientBuilder: findLine(networkingKtPath, /fun setCustomClientBuilder\(/),
});
check(
  'rnFetchAndroid.usesGlobalOkHttpProvider',
  Boolean(createClientLine),
  createClientLine
);
check(
  'rnFetchAndroid.customClientBuilderNativeOnly',
  /@JvmStatic/.test(networkingKt) && /customClientBuilder/.test(networkingKt),
  {
    note: 'fetch()/XHR trust store is configured only by native code via the process-wide static OkHttpClientProvider; JS has no per-request TLS control.',
    customClientBuilder: findLine(networkingKtPath, /fun setCustomClientBuilder\(/),
  }
);

// ------------------------------------------------------- no WebCrypto/crypto
const rnCryptoHits = countPattern(rnDir, ['.js', '.ts', '.kt', '.java', '.cpp', '.h'], /getRandomValues|crypto\.subtle/g);
const expoCryptoHits = countPattern(expoDir, ['.js', '.ts', '.mjs'], /getRandomValues|crypto\.subtle/g);
fact('webCryptoScan', {
  rnFilesWithHits: rnCryptoHits,
  expoFilesWithHits: expoCryptoHits,
  note: 'zero hits ⇒ no RN/Expo JS polyfill installs crypto.getRandomValues or crypto.subtle; @noble/ed25519 README explicitly requires a polyfill for React Native.',
});
check('rn.noGetRandomValuesPolyfill', rnCryptoHits.length === 0, { hits: rnCryptoHits.length });
check('expo.noCryptoGlobalPolyfill', expoCryptoHits.length === 0, { hits: expoCryptoHits.length });

const winterRuntimePath = path.join(expoDir, 'build', 'winter', 'runtime.native.js');
const winterRuntime = read(winterRuntimePath);
const winterGlobals = [...winterRuntime.matchAll(/install\('([^']+)'/g)].map((match) => match[1]);
fact('expoWinterRuntime', {
  path: path.relative(REPO_ROOT, winterRuntimePath),
  installedGlobals: winterGlobals,
  installsCrypto: /install\('crypto'/.test(winterRuntime),
});
check(
  'expoWinter.doesNotInstallCryptoGlobal',
  !winterGlobals.includes('crypto') && !/getRandomValues/.test(winterRuntime),
  { installedGlobals: winterGlobals }
);

// ---------------------------------------- Expo SDK 58 build toolchain facts
const autolinkingDir = path.join(path.dirname(expoDir), 'expo-modules-autolinking');
const rootPluginPath = path.join(
  autolinkingDir,
  'android',
  'expo-gradle-plugin',
  'expo-autolinking-plugin',
  'src',
  'main',
  'kotlin',
  'expo',
  'modules',
  'plugin',
  'ExpoRootProjectPlugin.kt'
);
const rootPlugin = read(rootPluginPath);
function expoDefault(name) {
  const match = new RegExp('getVersionOrDefault\\("' + name + '", "([^"]+)"\\)').exec(rootPlugin);
  return match ? match[1] : null;
}
const expoDefaults = fact('expoSdk58GradleDefaults', {
  path: path.relative(REPO_ROOT, rootPluginPath),
  minSdk: expoDefault('minSdk'),
  compileSdk: expoDefault('compileSdk'),
  targetSdk: expoDefault('targetSdk'),
  buildTools: expoDefault('buildTools'),
  ndkVersion: expoDefault('ndkVersion'),
  note: 'defaults are overridden by the React Native version catalog when it is available (expo-modules-autolinking README), which is the case for Expo SDK 58.',
});
check(
  'expoGradle.defaultsPresent',
  expoDefaults.minSdk === '24' && expoDefaults.compileSdk === '37' && expoDefaults.targetSdk === '36' && expoDefaults.buildTools === '37.0.0',
  expoDefaults
);

const rnVersionsPath = path.join(rnDir, 'gradle', 'libs.versions.toml');
const rnVersions = read(rnVersionsPath);
const versionOf = (key) => {
  const match = new RegExp('^' + key + '\\s*=\\s*"([^"]+)"', 'm').exec(rnVersions);
  return match ? match[1] : null;
};
const rnCatalog = fact('rn088VersionCatalog', {
  path: path.relative(REPO_ROOT, rnVersionsPath),
  minSdk: versionOf('minSdk'),
  targetSdk: versionOf('targetSdk'),
  compileSdk: versionOf('compileSdk'),
  agp: versionOf('agp'),
  kotlin: versionOf('kotlin'),
});
check(
  'rn088.versionCatalog',
  rnCatalog.minSdk === '24' &&
    rnCatalog.targetSdk === '36' &&
    rnCatalog.compileSdk === '37' &&
    rnCatalog.agp === '9.2.1' &&
    rnCatalog.kotlin === '2.2.0',
  rnCatalog
);

// expo prebuild template (android files generated by `expo prebuild`).
const templateTgz = path.join(expoDir, 'template.tgz');
const templateDir = path.join(TMP, 'expo-template');
let templateFacts = { tgz: path.relative(REPO_ROOT, templateTgz), sha256: sha256File(templateTgz) };
try {
  if (!fs.existsSync(path.join(templateDir, 'package', 'android', 'build.gradle'))) {
    fs.mkdirSync(templateDir, { recursive: true });
    execFileSync('tar', ['-xzf', templateTgz, '-C', templateDir], { stdio: 'ignore' });
  }
  const wrapper = read(path.join(templateDir, 'package', 'android', 'gradle', 'wrapper', 'gradle-wrapper.properties'));
  const gradleProps = read(path.join(templateDir, 'package', 'android', 'gradle.properties'));
  const appGradle = read(path.join(templateDir, 'package', 'android', 'app', 'build.gradle'));
  templateFacts = {
    ...templateFacts,
    extracted: true,
    gradleDistribution: /distributionUrl=(.+)/.exec(wrapper)?.[1]?.trim() ?? null,
    newArchEnabled: /newArchEnabled=true/.test(gradleProps),
    hermesEnabled: /hermesEnabled=true/.test(gradleProps),
    agp9OptOuts: {
      builtInKotlinFalse: /android\.builtInKotlin=false/.test(gradleProps),
      newDslFalse: /android\.newDsl=false/.test(gradleProps),
    },
    hermesCommand: /hermesCommand = .*?(hermes-compiler[^\n]*)/.exec(appGradle)?.[0] ?? null,
    compileSdkFromRoot: /compileSdk rootProject\.ext\.compileSdkVersion/.test(appGradle),
    minSdkFromRoot: /minSdkVersion rootProject\.ext\.minSdkVersion/.test(appGradle),
  };
} catch (error) {
  templateFacts = { ...templateFacts, extracted: false, error: error.message };
}
fact('expoPrebuildTemplate', templateFacts);
check(
  'expoPrebuildTemplate.gradle941-agp9-hermescompiler',
  templateFacts.extracted === true &&
    templateFacts.gradleDistribution === 'https\\://services.gradle.org/distributions/gradle-9.4.1-bin.zip' &&
    templateFacts.newArchEnabled === true &&
    templateFacts.hermesEnabled === true &&
    /hermes-compiler/.test(templateFacts.hermesCommand || ''),
  {
    gradle: templateFacts.gradleDistribution,
    newArchEnabled: templateFacts.newArchEnabled,
    hermesEnabled: templateFacts.hermesEnabled,
    hermesCommand: (templateFacts.hermesCommand || '').slice(0, 220),
  }
);

// ----------------------------- local Expo module autolinking convention
const autolinkingOptionsPath = path.join(autolinkingDir, 'src', 'commands', 'autolinkingOptions.ts');
const autolinkingOptions = read(autolinkingOptionsPath);
const defaultModulesDirLine = findLine(autolinkingOptionsPath, /resolvePathMaybe\('\.\/modules'/);
fact('localExpoModuleConvention', {
  path: path.relative(REPO_ROOT, autolinkingOptionsPath),
  defaultNativeModulesDirLine: defaultModulesDirLine,
  appAutolinkingConfig: appPkg.expo?.autolinking ?? null,
  note: "create-expo-module --local writes <appRoot>/modules/<module>/{expo-module.config.json,android,ios,src,index.ts}; autolinking searches ./modules by default (or expo.autolinking.nativeModulesDir), then expo prebuild generates android/ios.",
});
check(
  'autolinking.defaultModulesDir',
  Boolean(defaultModulesDirLine) && /'\.\/modules'/.test(defaultModulesDirLine.text),
  defaultModulesDirLine
);

// --------------------------------------------------- optional deep checks
const secureStoreDir = path.join(TMP, 'secure-store-extract', 'package');
const sslPinningDir = path.join(TMP, 'ssl-pinning-extract', 'package');
const optional = {};

if (fs.existsSync(secureStoreDir)) {
  const aes = read(path.join(secureStoreDir, 'android', 'src', 'main', 'java', 'expo', 'modules', 'securestore', 'encryptors', 'AESEncryptor.kt'));
  const module = read(path.join(secureStoreDir, 'android', 'src', 'main', 'java', 'expo', 'modules', 'securestore', 'SecureStoreModule.kt'));
  const backupRules = read(path.join(secureStoreDir, 'android', 'src', 'main', 'res', 'xml', 'secure_store_backup_rules.xml'));
  const extractionRules = read(path.join(secureStoreDir, 'android', 'src', 'main', 'res', 'xml', 'secure_store_data_extraction_rules.xml'));
  optional.expoSecureStore = {
    version: readJson(path.join(secureStoreDir, 'package.json')).version,
    aesGcmKeystore: /AES\/GCM\/NoPadding/.test(aes) && /KeyGenParameterSpec/.test(aes) && /setUserAuthenticationRequired/.test(aes),
    prefsPath: /getSharedPreferences|PreferenceManager/.test(module),
    backupExcludesSecureStore: /exclude domain="sharedpref" path="SecureStore"/.test(backupRules) && /exclude domain="sharedpref" path="SecureStore"/.test(extractionRules),
    configPlugin: fs.existsSync(path.join(secureStoreDir, 'app.plugin.js')),
  };
  check(
    'expoSecureStore.aesGcmKeystore+backupExclusion',
    optional.expoSecureStore.aesGcmKeystore && optional.expoSecureStore.backupExcludesSecureStore,
    optional.expoSecureStore
  );
}

if (fs.existsSync(sslPinningDir)) {
  const dts = read(path.join(sslPinningDir, 'index.d.ts'));
  const gradle = read(path.join(sslPinningDir, 'android', 'build.gradle'));
  const utils = read(path.join(sslPinningDir, 'android', 'src', 'main', 'java', 'com', 'toyberman', 'Utils', 'OkHttpUtils.java'));
  optional.reactNativeSslPinning = {
    version: readJson(path.join(sslPinningDir, 'package.json')).version,
    exports: [...dts.matchAll(/export declare function (\w+)/g)].map((match) => match[1]),
    hasWebSocketApi: /websocket|WebSocket/i.test(dts),
    agp2_3: /com\.android\.tools\.build:gradle:2\.3\.0/.test(gradle),
    compileSdk30: /compileSdkVersion 30/.test(gradle),
    okhttpVersion: /okhttp:([0-9.]+)/.exec(gradle)?.[1] ?? null,
    namespaceDeclared: /\bnamespace\b/.test(gradle),
    staticAssetCertPinning: /getResourceAsStream\("assets\//.test(utils),
    usesCertificatePinner: /CertificatePinner/.test(utils),
  };
  check(
    'reactNativeSslPinning.noWebSocketApi',
    optional.reactNativeSslPinning.hasWebSocketApi === false,
    optional.reactNativeSslPinning
  );
  check(
    'reactNativeSslPinning.legacyAndroidBuildUnfit',
    optional.reactNativeSslPinning.agp2_3 === true && optional.reactNativeSslPinning.namespaceDeclared === false,
    {
      agp: '2.3.0',
      compileSdk: 30,
      namespaceDeclared: optional.reactNativeSslPinning.namespaceDeclared,
      note: 'AGP 8+ requires a namespace; AGP 9.2.1 (RN 0.88) will not build this module as-is. Pinning source is static asset certs, not the per-QR SPKI pin.',
    }
  );
}

// ------------------------------------------------------------ report
const failed = checks.filter((entry) => !entry.passed);
const report = {
  name: 'mobile-spikes/static/check-rn-and-build-facts',
  collectedAt: new Date().toISOString(),
  repo: { appRoot: path.relative(REPO_ROOT, APP_ROOT), tmpWorkspace: path.relative(REPO_ROOT, TMP) },
  checks,
  facts,
  optional,
  verdict: failed.length === 0 ? 'PASS' : 'FAIL',
  failedChecks: failed.map((entry) => entry.id),
};
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(OUT_FILE, JSON.stringify(report, null, 2) + '\n');
console.log(
  '=== SUMMARY === ' +
    JSON.stringify({
      verdict: report.verdict,
      pass: checks.length - failed.length,
      fail: failed.length,
      report: path.relative(REPO_ROOT, OUT_FILE),
    })
);
process.exitCode = failed.length === 0 ? 0 : 1;
