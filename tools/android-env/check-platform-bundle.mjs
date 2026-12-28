import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPublicPlatformOrigin } from '../../packages/mobile-protocol/lib/platform.js';

const presetAsset = 'assets/cetus-platform.json';
const platformKeys = ['EXPO_PUBLIC_PLATFORM_ORIGIN', 'EXPO_PUBLIC_PLATFORM_ID'];
const managedInputs = [...platformKeys, 'CETUS_PLATFORM_ENV_FILE'];

function platformPreset(env) {
  const { CETUS_PLATFORM_PRESET: kind = 'managed' } = env;
  if (kind === 'none') {
    for (const key of managedInputs) {
      if (env[key] !== undefined) throw new Error(`${key} conflicts with CETUS_PLATFORM_PRESET=none`);
    }
    return { schema: 1, kind };
  }
  if (kind !== 'managed') throw new Error('CETUS_PLATFORM_PRESET must be managed or none');
  const { EXPO_PUBLIC_PLATFORM_ORIGIN: origin, EXPO_PUBLIC_PLATFORM_ID: issuer } = env;
  if (!isPublicPlatformOrigin(origin)) throw new Error('EXPO_PUBLIC_PLATFORM_ORIGIN must be a canonical public HTTPS origin');
  if (typeof issuer !== 'string' || !issuer || issuer.length > 512 || issuer !== issuer.trim() || /[\p{Cc}\p{Cs}]/u.test(issuer)) {
    throw new Error('EXPO_PUBLIC_PLATFORM_ID must contain a valid platform issuer');
  }
  return { schema: 1, kind, origin, issuer };
}

// Expo runs this after loading its environment, before Android merges and signs the assets.
export function writePlatformPreset(androidRoot, env) {
  const target = join(androidRoot, 'app/src/main', presetAsset);
  // Both Release scripts set the kind. An unconfigured development prebuild must not inherit a stale asset.
  if (env.CETUS_PLATFORM_PRESET === undefined && env.DSH_REQUIRE_RELEASE_SIGNING !== '1'
    && managedInputs.every(key => env[key] === undefined)) {
    rmSync(target, { force: true });
    return;
  }
  const preset = platformPreset(env);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, JSON.stringify(preset), 'utf8');
}

export function checkPlatformBundle(env, bundle, asset) {
  const preset = platformPreset(env);
  if (arguments.length === 1) return preset; // Only preflight may omit both APK entries.
  // Exact bytes also reject duplicate keys, extra fields, invalid UTF-8 and concatenated entries.
  if (!Buffer.isBuffer(asset) || !asset.equals(Buffer.from(JSON.stringify(preset)))) {
    throw new Error(`${presetAsset} missing or different from build inputs`);
  }
  // The JS bundle must use the native reader, never the former Expo environment fallback.
  if (!Buffer.isBuffer(bundle) || !bundle.includes('readPlatformPreset') || platformKeys.some(key => bundle.includes(key))) {
    throw new Error('Android bundle missing native preset reader or contains legacy platform settings');
  }
  return preset;
}

export function checkPlatformApk(env, apk, run = execFileSync) {
  const [tool, flag] = process.platform === 'win32' ? ['tar.exe', '-xOf'] : ['unzip', '-p'];
  function readEntry(name, maxBuffer) {
    try {
      return run(tool, [flag, resolve(apk), name], { maxBuffer, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (error) {
      throw new Error(`Cannot read ${name} from APK with ${tool} (${error.code ?? error.status})`);
    }
  }
  const asset = readEntry(presetAsset, 4096);
  const bundle = readEntry('assets/index.android.bundle', 256 * 1024 * 1024);
  checkPlatformBundle(env, bundle, asset);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    checkPlatformBundle(process.env);
    if (process.argv.length > 2) checkPlatformApk(process.env, process.argv[2]);
  } catch (error) {
    console.error(`Release blocked: ${error.message}`);
    process.exitCode = 1;
  }
}
