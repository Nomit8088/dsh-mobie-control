import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

// Use the installed Expo CLI prebuild entry directly, without starting the CLI event-log IPC server.
const app = process.cwd();
if (!['none', 'managed'].includes(process.env.CETUS_PLATFORM_PRESET) || !process.permission ||
  app !== resolve(process.env.HOME, '../apps/mobile') || !/[/\\]\.tmp[/\\]cet078-[\w-]+[/\\]apps[/\\]mobile$/.test(app)) {
  throw new Error('Only run through the isolated debug preparation command');
}
const req = createRequire(join(process.argv[2], 'package.json'));
const cli = dirname(req.resolve('@expo/cli/package.json'));
const { prebuildAsync } = req(join(cli, 'build/src/prebuild/prebuildAsync.js'));
await prebuildAsync(app, { platforms: ['android'], install: false, clean: false });

const main = join(app, 'android/app/src/main');
const { XML } = req('./config-plugins');
const xml = path => XML.parseXMLAsync(readFileSync(join(main, path), 'utf8'));
const application = (await xml('AndroidManifest.xml')).manifest.application[0];
const attrs = application.$;
const retirement = application['meta-data']?.filter(entry => entry.$['android:name'] === 'dev.dshmobile.nativemod.RETIREMENT_INDEX');
if (retirement?.length !== 1 || !/^sha256:[0-9a-f]{64}$/.test(retirement[0].$['android:value'])) {
  throw new Error('Missing or ambiguous platform retirement index');
}
if (attrs['android:allowBackup'] !== 'false' || attrs['android:fullBackupContent'] !== '@xml/cetus_backup_rules'
  || attrs['android:dataExtractionRules'] !== '@xml/cetus_data_extraction_rules') throw new Error('Incorrect backup manifest');
// Keep only the checked, public manifest entries used by the isolated code-free resource test.
writeFileSync(join(process.env.TEMP, 'private-settings.json'), JSON.stringify({
  'android:allowBackup': attrs['android:allowBackup'], 'android:fullBackupContent': attrs['android:fullBackupContent'],
  'android:dataExtractionRules': attrs['android:dataExtractionRules'], retirement: retirement[0].$['android:value'],
}));
const legacy = (await xml('res/xml/cetus_backup_rules.xml'))['full-backup-content'];
const modern = (await xml('res/xml/cetus_data_extraction_rules.xml'))['data-extraction-rules'];
for (const rules of [legacy, modern['cloud-backup'][0], modern['device-transfer'][0]]) {
  const excluded = new Set(rules.exclude.filter(r => r.$.path === '.').map(r => r.$.domain));
  if (rules.include || excluded.size !== 9 || !excluded.has('sharedpref') || !excluded.has('device_sharedpref')) {
    throw new Error('Incomplete private backup exclusions');
  }
}
const entries = readdirSync(join(main, 'assets'));
if (entries.length !== 1 || entries[0] !== 'cetus-platform.json') throw new Error('Unexpected Android asset');
console.log('Verified backup rules and Android asset boundary');

if (process.argv[3] === '--bundle') {
  // The JS realpath walker stats the entire drive root. Resolve the whitelisted entry directly on Windows.
  const fs = req('node:fs');
  const entryFile = join(app, 'index.ts');
  const realpath = fs.realpath;
  fs.realpath = Object.assign((file, ...args) => (file === entryFile ? realpath.native : realpath)(file, ...args), { native: realpath.native });
  // Expo's direct embedded bundle API uses an in-process Metro graph without a listener.
  const { createMetroServerAndBundleRequestAsync } = req(join(cli, 'build/src/export/embed/exportEmbedAsync.js'));
  const { server, bundleRequest } = await createMetroServerAndBundleRequestAsync(app, {
    platform: 'android', entryFile, maxWorkers: 1, dev: false, minify: false,
  });
  try {
    const { code, assets } = await server.build(bundleRequest, { withAssets: true });
    if (assets.some(asset => !['png', 'jpg', 'jpeg', 'webp', 'ttf', 'otf'].includes(asset.type))) {
      throw new Error('Unexpected Android asset type');
    }
    const out = join(process.env.TEMP, process.env.CETUS_PLATFORM_PRESET);
    mkdirSync(out);
    writeFileSync(join(out, 'index.android.js'), code, { flag: 'wx' });
    console.log('Android JS export', process.env.CETUS_PLATFORM_PRESET, assets.length, 'assets');
  } finally { await server.end(); }
}
