import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION_FALLBACK, resolveAppVersion } from '../src/version.ts';

/**
 * The fallback is the one version value a human still maintains by hand — it is
 * what the UI renders when the platform cannot report a build version.
 *
 * Pin it to app.json. It previously drifted unnoticed ("0.1.0" while the app was
 * already shipping 0.2.0), which made 关于 contradict 应用更新 on the same
 * settings screen; this test is what would have caught that.
 */
test('the fallback version matches app.json, so the two cannot drift apart', () => {
  const appJson = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8'));
  assert.equal(APP_VERSION_FALLBACK, appJson.expo.version);
});

test('the installed build version wins over the fallback', () => {
  assert.equal(resolveAppVersion('0.4.2'), '0.4.2');
});

test('a missing, empty or blank build version falls back instead of rendering an empty v', () => {
  for (const reported of [undefined, null, '', '   ', '\n']) {
    assert.equal(resolveAppVersion(reported), APP_VERSION_FALLBACK);
  }
});

test('whitespace returned by the platform is trimmed off the displayed value', () => {
  assert.equal(resolveAppVersion(' 0.4.2\n'), '0.4.2');
});
