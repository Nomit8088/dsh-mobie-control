import assert from 'node:assert/strict';
import test from 'node:test';
import { checkPlatformBundle } from '../android-env/check-platform-bundle.mjs';

const env = { EXPO_PUBLIC_PLATFORM_ORIGIN: 'https://gateway.example.com', EXPO_PUBLIC_PLATFORM_ID: 'fixture-issuer' };

test('Android Release requires both bootstrap values and a canonical public platform origin', () => {
  checkPlatformBundle(env);
  for (const origin of [undefined, '', 'http://gateway.example.com', 'https://gateway.example.com/',
    'https://127.0.0.1', 'https://host.ts.net', 'https://gateway.example.com:443', 'https://Example.com']) {
    assert.throws(() => checkPlatformBundle({ ...env, EXPO_PUBLIC_PLATFORM_ORIGIN: origin }), /PLATFORM_ORIGIN/);
  }
  for (const id of [undefined, '', ' ', ' fixture-issuer']) {
    assert.throws(() => checkPlatformBundle({ ...env, EXPO_PUBLIC_PLATFORM_ID: id }), /PLATFORM_ID/);
  }
});

test('Android Release checks the bundled origin and issuer independently of cached Gradle output', () => {
  const bundle = Buffer.from(`\0${env.EXPO_PUBLIC_PLATFORM_ORIGIN}\0${env.EXPO_PUBLIC_PLATFORM_ID}\0`);
  checkPlatformBundle(env, bundle);
  assert.throws(() => checkPlatformBundle(env, Buffer.alloc(0)), /PLATFORM_ORIGIN/);
  assert.throws(() => checkPlatformBundle({ ...env, EXPO_PUBLIC_PLATFORM_ORIGIN: 'https://new.example.com' }, bundle), /PLATFORM_ORIGIN/);
  assert.throws(() => checkPlatformBundle({ ...env, EXPO_PUBLIC_PLATFORM_ID: 'changed' }, bundle), /PLATFORM_ID/);
});
