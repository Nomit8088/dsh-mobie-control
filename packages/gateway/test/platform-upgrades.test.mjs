import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { UPGRADE_CAPABILITIES } from '@dsh-mobile/protocol';
import { consoleUpgrades, queryUpgrades } from '../src/platform-upgrades.ts';
import { GATEWAY_VERSION } from '../src/types.ts';

const now = 1_800_000_000_000;
const context = { principal: { account: { displayName: 'Admin', role: 'admin' } } };
const trust = { level: 'red', impactReason: 'keyset', impactAt: now - 1, now, issuer: 'private-issuer' };
const render = snapshot => consoleUpgrades(context, snapshot);
function fixture() {
  const releases = ['bridge', 'bot-runtime', 'app', 'gateway'].map(product => ({
    product, releaseId: `rel_${product}`, status: 'published', version: '1.10.0', versionCode: product === 'app' ? 42 : null,
    validatedAt: now - 10, expiresAt: now + 20, compatibility: { protocol: 'proto/v1', capabilities: ['chat'],
      ...(product === 'bridge' ? { dsh: '0.3.0-rc.4' } : { minDatabaseVersion: 4 }) },
    artifacts: [{ target: 'linux', reference: '<fixture>', sha256: '1'.repeat(64), manifest: { sig: 'private-evidence' } }],
  }));
  const feeds = releases.map(({ product, releaseId }) => ({ product, releaseId, frozen: false }));
  const operations = [{ operationId: 'op_app', releaseId: 'rel_app', product: 'app', phase: 'reconciled', action: 'publish', createdAt: now }];
  const catalog = { list: () => ({ feeds, releases, operations }), signatureStatus: () => 'verified' };
  const observation = { protocol: 'proto/v1', capabilities: ['chat'], databaseVersion: null, actualReference: `sha256:${'2'.repeat(64)}`,
    health: 'healthy', busy: false, busyReasons: [], upgradeCapabilities: [] };
  const bridge = { product: 'bridge', hostId: 'hostA', nodeId: null, version: '1.9.0', observation, authorized: true, hostContact: 'online', lastSeenAt: now, observedAt: now };
  const bot = { ...bridge, product: 'bot-runtime', hostId: null, nodeId: 'nodeB', version: '1.10.0', observation: { ...observation, databaseVersion: 4 } };
  const dsh = { product: 'dsh', hostId: 'hostA', version: '0.3.0-rc.4' };
  const items = [bridge, bot, dsh];
  return { bridge, bot, dsh, items, releases, feeds, catalog, query: () => queryUpgrades(items, catalog, trust, now) };
}

test('metadata checks refresh against reported DSH, runtime, capability, digest and presence without granting execution', () => {
  const f = fixture();
  const first = f.query();
  assert.deepEqual(first.bridge.instances[0].checks, { dsh: 'passed', protocol: 'passed', capabilities: 'passed' });
  assert.deepEqual(first.botRuntime.instances[0].checks, { database: 'passed', protocol: 'passed', capabilities: 'passed' });
  assert.equal(first.bridge.instances[0].versionStatus, 'newer');
  assert.equal(first.botRuntime.instances[0].versionStatus, 'same');
  assert.deepEqual(first.bridge.instances[0].missingUpgradeCapabilities, UPGRADE_CAPABILITIES.bridge);
  assert.deepEqual(first.gateway, { version: GATEWAY_VERSION, trust: { status: 'red', reason: 'keyset', timeToImpactMs: 0 } });
  assert.doesNotMatch(JSON.stringify(first), /rel_gateway|private-evidence|private-issuer|confirmationDigest|executorId/);
  assert.match(render(first), /&lt;fixture&gt;/);
  assert.match(render(first), /缺少升级能力/);
  f.dsh.version = '0.3.0-rc.3';
  Object.assign(f.bot.observation, { databaseVersion: 3, protocol: 'proto/v2', capabilities: [], busy: true, busyReasons: ['chat'], health: 'degraded', actualReference: null });
  const changed = f.query();
  assert.equal(changed.bridge.instances[0].checks.dsh, 'incompatible');
  assert.deepEqual(changed.botRuntime.instances[0].checks, { database: 'incompatible', protocol: 'incompatible', capabilities: 'incompatible' });
  assert.deepEqual(changed.botRuntime.instances[0].missingCapabilities, ['chat']);
  for (const text of ['忙碌 · chat', '降级', '缺少运行摘要', '数据库 不兼容']) assert.ok(render(changed).includes(text));
  f.dsh.version = null;
  f.bot.observation.databaseVersion = null;
  assert.equal(f.query().botRuntime.instances[0].checks.database, 'unknown');
  f.bot.hostContact = 'offline';
  f.bot.observation = null;
  f.bridge.observation = null;
  const offline = f.query();
  assert.equal(offline.bridge.instances[0].checks.dsh, 'unknown');
  assert.equal(offline.botRuntime.instances[0].checks.protocol, 'unknown');
  assert.match(render(offline), /离线 · 已授权/);
  assert.match(render(offline), /忙闲未知/);
  assert.doesNotMatch(render(offline), /<form\b|<fixture>|发起升级|升级成功|\/preflight|\/confirm/);
});

test('only the current verified release supplies compatibility evidence, including legacy and frozen feeds', () => {
  const f = fixture();
  for (const status of ['missing', 'expired', 'unconfigured', 'invalid']) {
    f.catalog.signatureStatus = () => status;
    const { bridge } = f.query();
    assert.equal(bridge.candidate.signature, status);
    assert.equal(bridge.instances[0].checks.dsh, 'unknown');
  }
  f.catalog.signatureStatus = () => 'verified';
  f.releases[0].artifacts[0].sha256 = '';
  assert.match(render(f.query()), /缺少制品摘要/);
  assert.equal(f.query().bridge.instances[0].checks.protocol, 'unknown');
  f.feeds[1].frozen = true;
  assert.equal(f.query().botRuntime.instances[0].checks.database, 'unknown');
  f.releases[0].status = 'withdrawn';
  assert.equal(f.query().bridge.candidate, null);
});

test('App distribution counts registrations only and keeps offline and never reported distinct without a feed', () => {
  const f = fixture();
  for (const [registrationId, status, versionCode] of [['a', 'reported', 42], ['b', 'reported', 41], ['c', 'offline', 41], ['d', 'never', null], [null, 'reported', 41]]) {
    f.items.push({ product: 'app', registrationId, status, versionCode });
  }
  assert.deepEqual(f.query().app.distribution, { latest: 1, behind: 1, offline: 1, unreported: 1, unknown: 0 });
  assert.match(render(f.query()), /\/console\/releases\/operations\/op_app/);
  f.feeds[2].releaseId = null;
  assert.deepEqual(f.query().app.distribution, { latest: 0, behind: 0, offline: 1, unreported: 1, unknown: 2 });
  assert.equal(f.query().app.live, null);
  assert.match(render(queryUpgrades(f.items, undefined, undefined, now)), /发布目录未启用/);
});

test('prototype has no simulated operations, deployment buttons or execution status', () => {
  const html = readFileSync(new URL('../../../prototypes/gateway-upgrade.html', import.meta.url), 'utf8');
  assert.match(html, /永久只读/);
  assert.match(html, /\/healthz\/trust/);
  assert.doesNotMatch(html, /startUpgrade|openModal|systemd|Compose|op_\w+|已发起|升级成功|发起升级|升级 Gateway|<form\b/);
});
