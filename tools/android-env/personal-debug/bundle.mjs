import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve, sep } from 'node:path';
import { checkPlatformBundle } from '../check-platform-bundle.mjs';

export const managedFixture = Object.freeze({ CETUS_PLATFORM_PRESET: 'managed',
  EXPO_PUBLIC_PLATFORM_ORIGIN: 'https://cet078-fixture.invalid', EXPO_PUBLIC_PLATFORM_ID: 'cet078-never-issued' });

export function verifyAndroidBundle(env, bundle, asset) {
  checkPlatformBundle(env, bundle, asset);
  for (const method of ['inspectInstall', 'compareAndSetActive', 'retireAccess']) {
    if (!bundle.includes(method)) throw new Error(`Missing native access method ${method}`);
  }
  for (const marker of [managedFixture.EXPO_PUBLIC_PLATFORM_ORIGIN, managedFixture.EXPO_PUBLIC_PLATFORM_ID,
    'EXPO_PUBLIC_PLATFORM_ORIGIN', 'EXPO_PUBLIC_PLATFORM_ID', '-----BEGIN PRIVATE KEY-----']) {
    if (bundle.includes(marker) || bundle.includes(Buffer.from(marker, 'utf16le'))) throw new Error('Unexpected embedded platform input or private material');
  }
}

export function compileAndroid(app, env, asset) {
  const req = createRequire(join(app, 'package.json'));
  const rn = createRequire(req.resolve('react-native/package.json'));
  const compiler = realpathSync.native(join(dirname(rn.resolve('hermes-compiler/package.json')), 'hermesc/win64-bin/hermesc.exe'));
  if (!compiler.startsWith(resolve(import.meta.dirname, '../../../node_modules/.pnpm') + sep)) throw new Error('Unexpected Hermes installation');
  const cwd = join(env.TEMP, env.CETUS_PLATFORM_PRESET);
  const source = readFileSync(join(cwd, 'index.android.js'));
  verifyAndroidBundle(env, source, asset);
  // Hermes embeds the input name. Use identical relative names before comparing both builds.
  execFileSync(compiler, ['-emit-binary', '-O', '-w', '-out', 'index.android.bundle', 'index.android.js'],
    { cwd, env, stdio: ['ignore', 'inherit', 'inherit'] });
  const bytecode = readFileSync(join(cwd, 'index.android.bundle'));
  if (bytecode.readBigUInt64LE() !== 0x1f1903c103bc1fc6n) throw new Error('Invalid Hermes bytecode');
  verifyAndroidBundle(env, bytecode, asset);
  writeFileSync(join(cwd, 'cetus-platform.json'), asset, { flag: 'wx' });
  if (env.CETUS_PLATFORM_PRESET === 'none') {
    const managed = join(env.TEMP, 'managed');
    if (!source.equals(readFileSync(join(managed, 'index.android.js'))) || !bytecode.equals(readFileSync(join(managed, 'index.android.bundle')))) {
      throw new Error('Android JS or Hermes differs between platform presets');
    }
  }
  console.log('Verified native access in JS and Hermes', env.CETUS_PLATFORM_PRESET, source.length, bytecode.length);
}
