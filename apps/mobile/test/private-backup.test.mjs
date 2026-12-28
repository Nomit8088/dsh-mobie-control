import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { PLATFORM_RETIREMENT_STORAGE_KEY } from '../src/agent/platform-account-wire.ts';

const req = createRequire(import.meta.url);
const { XML } = req('expo/config-plugins');
const config = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8')).expo;

test('the application owns backup policy independently of Expo SecureStore defaults', () => {
  const secure = config.plugins.find(plugin => plugin[0] === 'expo-secure-store');
  assert.equal(secure[1].configureAndroidBackup, false);
  assert.equal(config.plugins.filter(plugin => plugin === './plugins/withPrivateBackup.js').length, 1);
});

test('cold pushes recognize the exact existing retirement index before JS loads, including repeated prebuilds', async () => {
  const plugin = req('../plugins/withPrivateBackup.js');
  const name = 'dev.dshmobile.nativemod.RETIREMENT_INDEX';
  const other = { $: { 'android:name': 'example.OTHER', 'android:value': 'unchanged' } };
  const app = { $: { 'android:name': '.MainApplication' }, 'meta-data': [other, { $: { 'android:name': name, 'android:value': 'obsolete' } }] };
  const modResults = { manifest: { application: [app] } };
  const digest = createHash('sha256').update(PLATFORM_RETIREMENT_STORAGE_KEY).digest('hex');
  for (let run = 0; run < 2; run++) {
    await plugin({}).mods.android.manifest({ modRequest: {}, modResults });
    assert.deepEqual(app['meta-data'], [other, { $: { 'android:name': name, 'android:value': `sha256:${digest}` } }]);
    assert.equal(JSON.stringify(modResults).includes(PLATFORM_RETIREMENT_STORAGE_KEY), false);
  }
});

test('incremental prebuild disables backups and excludes all domains on old Android, cloud and device transfer', async t => {
  const base = realpathSync(tmpdir());
  const root = mkdtempSync(join(base, 'cetus-backup-'));
  t.after(() => { assert.equal(dirname(realpathSync(root)), base); rmSync(root, { recursive: true, force: true }); });
  const plugin = req('../plugins/withPrivateBackup.js');
  const attrs = { 'android:name': '.MainApplication', 'android:allowBackup': 'true',
    'android:fullBackupContent': '@xml/secure_store_backup_rules', 'android:dataExtractionRules': '@xml/secure_store_data_extraction_rules' };
  const modResults = { manifest: { application: [{ $: attrs }] } };
  const modRequest = { platformProjectRoot: root };
  for (let run = 0; run < 2; run++) {
    const mods = plugin({}).mods.android;
    await mods.manifest({ modRequest, modResults });
    await mods.dangerous({ modRequest });
    assert.deepEqual(attrs, { 'android:name': '.MainApplication', 'android:allowBackup': 'false',
      'android:fullBackupContent': '@xml/cetus_backup_rules', 'android:dataExtractionRules': '@xml/cetus_data_extraction_rules' });
    const xml = name => XML.parseXMLAsync(readFileSync(join(root, 'app/src/main/res/xml', `${name}.xml`), 'utf8'));
    const old = (await xml('cetus_backup_rules'))['full-backup-content'];
    const modern = (await xml('cetus_data_extraction_rules'))['data-extraction-rules'];
    for (const rules of [old, modern['cloud-backup'][0], modern['device-transfer'][0]]) {
      assert.deepEqual(Object.keys(rules), ['exclude']);
      const domains = ['root', 'file', 'database', 'sharedpref', 'external', 'device_root', 'device_file', 'device_database', 'device_sharedpref'];
      assert.deepEqual(rules.exclude.map(r => r.$.domain).sort(), domains.sort());
      assert.ok(rules.exclude.every(r => r.$.path === '.'));
    }
  }
});
