// Inspect an installation's disk configuration in a read-only Node process.
// Never mount plugins or call a persistence/controller method from this probe.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const packages = {
  stockJsonl: '@deepseek-ai/dsh-session-persistence-jsonl',
  controller: '@deepseek-ai/dsh-api-session-controller',
  workspace: '@deepseek-ai/dsh-workspace',
  projection: '@deepseek-ai/dsh-session-projection',
  scheduler: '@deepseek-ai/dsh-schedule',
};

// Project only known package counts. User-configured paths, tokens, patches,
// and diagnostics (which may contain their contents) stay out of the result.
export function summarizeRows(rows) {
  const enabled = rows.filter(row => row.disabled !== true);
  return Object.fromEntries(Object.entries(packages).map(([label, name]) =>
    [label, enabled.filter(row => row.name === name).length]));
}

async function inspect(runtime, home) {
  // loadProfileDirectory can normalize retired bundles by writing a manifest.
  // Refuse write grants, including scoped grants and grants via NODE_OPTIONS.
  if (!process.permission || process.env.NODE_OPTIONS ||
      !process.execArgv.every(arg => arg === '--permission' || arg.startsWith('--allow-fs-read='))) {
    throw new Error('readonly-node-required');
  }
  const anchor = path.join(runtime, 'package.json');
  const manifest = JSON.parse(await readFile(anchor, 'utf8'));
  if (manifest.name !== '@deepseek-ai/dsh') throw new Error('unexpected-installation');
  const deepseek = path.join(runtime, 'node_modules', '@deepseek-ai');
  const bootEntry = path.join(deepseek, 'dsh-app-boot/lib/index.js');
  const { loadProfileDirectory, readProfilePatches, composeEntries } = await import(pathToFileURL(bootEntry));
  const profiles = {};
  for (const name of ['web', 'headless']) {
    const dir = path.join(home, 'profiles', name);
    try {
      const profile = loadProfileDirectory(name, dir, anchor);
      const rows = readProfilePatches(name, {
        home, dir, patchPath: profile.patchPath, installAnchor: anchor, overlays: [],
        telemetryDisabledEnv: process.env.DSH_TELEMETRY_DISABLED,
      }, profile);
      let warnings = 0;
      const composed = composeEntries([rows], () => { warnings++; });
      profiles[name] = { status: 'disk-composed',
        hasBaseBundle: profile.layers.some(layer => layer.packageName === '@deepseek-ai/dsh-base'),
        bundles: profile.layers.length, skipped: profile.skippedBundles.length,
        warnings, rows: composed.length, enabledPackageRows: summarizeRows(composed) };
    } catch (error) {
      profiles[name] = { status: 'unverified', reason: error.code === 'ERR_ACCESS_DENIED'
        ? 'read-only-process-denied-operation' : 'profile-read-or-composition-failed' };
    }
  }
  const files = { appBoot: bootEntry,
    persistenceContract: path.join(deepseek, 'dsh-session-persistence/lib/types/index.d.ts'),
    stockJsonl: path.join(deepseek, 'dsh-session-persistence-jsonl/lib/index.js'),
    controller: path.join(deepseek, 'dsh-api-session-controller/lib/index.js') };
  const hashes = {};
  for (const [key, file] of Object.entries(files)) {
    hashes[key] = createHash('sha256').update(await readFile(file)).digest('hex');
  }
  return { scope: 'original-profile-files-before-launcher-overlays', runtime: manifest.version,
    node: process.version, hashes, profiles, liveParticipants: 'unverified', modeEligible: false };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [runtime, home] = process.argv.slice(2);
    if (!path.isAbsolute(runtime ?? '') || !path.isAbsolute(home ?? '')) throw new Error('absolute-paths-required');
    const evidence = await inspect(runtime, home);
    console.log(JSON.stringify(evidence, null, 2));
    if (Object.values(evidence.profiles).some(item => item.status !== 'disk-composed')) process.exitCode = 2;
  } catch {
    console.error('Composition unavailable. Supply absolute installation and home paths under read-only Node permissions.');
    process.exitCode = 1;
  }
}
