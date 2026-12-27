import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPublicPlatformOrigin } from '../../packages/mobile-protocol/lib/platform.js';

// Validate once before prebuild and again against the final APK, even on a Gradle cache hit.
export function checkPlatformBundle(env, bundle) {
  const { EXPO_PUBLIC_PLATFORM_ORIGIN: origin, EXPO_PUBLIC_PLATFORM_ID: issuer } = env;
  if (!isPublicPlatformOrigin(origin)) throw new Error('EXPO_PUBLIC_PLATFORM_ORIGIN must be a canonical public HTTPS origin');
  if (!issuer?.trim() || issuer !== issuer.trim()) throw new Error('EXPO_PUBLIC_PLATFORM_ID must contain the platform issuer');
  if (bundle !== undefined) {
    if (!bundle.includes(Buffer.from(origin))) throw new Error('EXPO_PUBLIC_PLATFORM_ORIGIN missing from Android bundle');
    if (!bundle.includes(Buffer.from(issuer))) throw new Error('EXPO_PUBLIC_PLATFORM_ID missing from Android bundle');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    checkPlatformBundle(process.env);
    if (process.argv.length > 2) {
      const apk = resolve(process.argv[2]);
      const [tool, flag] = process.platform === 'win32' ? ['tar.exe', '-xOf'] : ['unzip', '-p'];
      const bundle = execFileSync(tool, [flag, apk, 'assets/index.android.bundle'], { maxBuffer: 256 * 1024 * 1024 });
      checkPlatformBundle(process.env, bundle);
    }
  } catch (error) {
    console.error(`Release blocked: ${error.message}`);
    process.exitCode = 1;
  }
}
