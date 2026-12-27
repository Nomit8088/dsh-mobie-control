import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { UPGRADE_CAPABILITIES } from '@dsh-mobile/protocol';
import { UPGRADE_SCRIPT } from '../src/platform-console-upgrade-script.ts';
import { consoleUpgrades, queryUpgrades } from '../src/platform-upgrades.ts';
import { GATEWAY_VERSION } from '../src/types.ts';

const now = 1_800_000_000_000;
const context = { csrf: 'token<&', principal: { account: { accountId: 'a1', displayName: 'Admin', role: 'admin' } } };
const trust = { level: 'red', impactReason: 'keyset', impactAt: now - 1, now, issuer: 'private-issuer' };
const render = snapshot => consoleUpgrades(context, snapshot);
function fixture() {
  const releases = ['bridge', 'bot-runtime', 'app', 'gateway'].map(product => ({
    product, releaseId: `rel_${product}`, status: 'published', version: '1.10.0', versionCode: product === 'app' ? 42 : null,
    validatedAt: now - 10, expiresAt: now + 20, compatibility: { protocol: 'proto/v1', capabilities: ['chat'],
      ...(product === 'bridge' ? { dsh: '0.4.0-rc.1' } : { minDatabaseVersion: 4 }) },
    artifacts: [{ target: 'linux', reference: '<fixture>', sha256: '1'.repeat(64), manifest: { sig: 'private-evidence' } }],
  }));
  const feeds = releases.map(({ product, releaseId }) => ({ product, releaseId, frozen: false }));
  const operations = [{ operationId: 'op_app', releaseId: 'rel_app', product: 'app', phase: 'reconciled', action: 'publish', createdAt: now }];
  const catalog = { list: () => ({ feeds, releases, operations }), signatureStatus: () => 'verified' };
  const observation = { protocol: 'proto/v1', capabilities: ['chat'], databaseVersion: null, actualReference: `sha256:${'2'.repeat(64)}`,
    health: 'healthy', busy: false, busyReasons: [], upgradeCapabilities: [] };
  const bridge = { product: 'bridge', hostId: 'hostA', nodeId: null, version: '1.9.0', observation, authorized: true,
    hostContact: 'online', lastReportedAt: now - 120000, lastSeenAt: now, observedAt: now - 5000 };
  const bot = { ...bridge, product: 'bot-runtime', hostId: null, nodeId: 'nodeB', version: '1.10.0', observation: { ...observation, databaseVersion: 4 } };
  const dsh = { product: 'dsh', hostId: 'hostA', version: '0.4.0-rc.1' };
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
  f.dsh.version = '0.3.0-rc.4';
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

test('a historical Bridge target never becomes a candidate even when the host matches and the catalog reports verified', () => {
  const f = fixture();
  for (const version of ['0.3.0-rc.4', '0.4.0', '0.4.0-rc.2', '0.4.0-rc.1+build', undefined]) {
    f.releases[0].compatibility.dsh = f.dsh.version = version;
    const snapshot = f.query();
    assert.equal(snapshot.bridge.candidate, null);
    assert.equal(snapshot.bridge.instances[0].versionStatus, 'unknown');
    assert.equal(snapshot.bridge.instances[0].checks.dsh, 'unknown');
    assert.doesNotMatch(render(snapshot), /候选通过元数据核对/);
    assert.equal(snapshot.botRuntime.instances[0].checks.database, 'passed');
  }
});

test('Bridge compares registration only and keeps Git source and installation checks on the host', () => {
  const f = fixture();
  const release = f.releases[0];
  release.upgradeInstructions = 'Git 市场已验证 https://untrusted.invalid/';
  const commit = 'a'.repeat(40);
  release.artifacts[0].reference = `https://github.com/Nomit8088/dsh-mobie-control/releases/download/bridge%2Fv1.10.0/bridge-${commit}.tgz`;
  release.artifacts[0].sha256 = f.bridge.observation.actualReference.slice(7);
  const view = () => {
    const snapshot = f.query();
    assert.equal(snapshot.bridge.instances[0].lastReportedAt, f.bridge.lastReportedAt);
    assert.doesNotMatch(JSON.stringify(snapshot), /untrusted|upgradeInstructions|private-evidence/);
    const section = render(snapshot).match(/<section><h2>Bridge<\/h2>[\s\S]*?<\/section>/)[0];
    assert.doesNotMatch(section, /<form\b|<button\b|data-upgrade|href="(?:https?:|git\+)|untrusted|Git 市场已验证|升级成功|可升级/);
    assert.match(section, /Git 来源和实际安装需在本机核对/);
    return section;
  };
  const initial = view();
  for (const text of ['候选版本更高，待本机核对', 'Nomit8088/dsh-mobie-control', '完整 40 位发布提交', '目录 <code>bridge</code>',
    '@dsh-mobile/bridge', '旧本地链接', '由用户在本机确认', '需重启该 DSH 实例', '安装树摘要']) assert.ok(initial.includes(text), text);
  for (const [label, value] of [['版本登记', f.bridge.lastReportedAt], ['联系', f.bridge.lastSeenAt], ['观测', f.bridge.observedAt]]) {
    assert.ok(initial.includes(`${label} <time datetime="${new Date(value).toISOString()}"`));
  }
  Object.assign(f.bridge, { version: release.version, lastReportedAt: now, observation: null, observedAt: null });
  assert.match(view(), /登记版本与候选一致[\s\S]*观测 未知/);
  Object.assign(f.bridge, { authorized: false, hostContact: 'offline' });
  assert.match(view(), /离线 · 未授权/);
  f.bridge.version = '2.0.0';
  assert.match(view(), /登记版本更高，请勿降级/);
  f.feeds[0].frozen = true;
  assert.match(view(), /分发源已冻结[\s\S]*版本待核对/);
});

test('only the current verified release supplies compatibility evidence, including legacy and frozen feeds', () => {
  const f = fixture();
  for (const status of ['missing', 'expired', 'unconfigured', 'invalid']) {
    f.catalog.signatureStatus = () => status;
    const { bridge } = f.query();
    assert.equal(bridge.candidate.signature, status);
    assert.equal(bridge.instances[0].versionStatus, 'unknown');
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

function botFixture() {
  const { bot, catalog, items } = fixture();
  bot.version = '1.9.0';
  bot.observation.upgradeCapabilities = UPGRADE_CAPABILITIES['bot-runtime'];
  const agent = { agentId: 'agentA', nodeId: bot.nodeId, fingerprint: 'a'.repeat(64), status: 'approved', lastSeenAt: now,
    online: true, authorized: true, authEpoch: 3, currentVersion: bot.version, currentReference: `example/bot@sha256:${'3'.repeat(64)}`,
    buildReference: bot.observation.actualReference };
  const op = { operationId: 'uop_example', actor: 'a1', executorId: agent.agentId, targetId: bot.nodeId, targetProduct: 'bot-runtime',
    releaseId: 'rel_bot-runtime', phase: 'awaiting-confirmation', confirmationDigest: '4'.repeat(64), preflightExpiresAt: now + 1,
    createdAt: now, updatedAt: now, expectedTargetRevision: 2, expectedAuthEpoch: 3, currentVersion: bot.version,
    currentReference: agent.currentReference, buildReference: agent.buildReference, targetVersion: '1.10.0', targetReference: 'example/bot@sha256:' + '1'.repeat(64),
    lastReportAt: null, intentExpiresAt: null, signedIntent: 'never-render', events: [] };
  const html = (...operations) => render(queryUpgrades(items, catalog, trust, now, { agents: [agent], operations }));
  return { agent, bot, op, html };
}

test('only an eligible Bot gets a preflight form and only agents with an eligible status get binding controls', () => {
  const { agent, bot, html } = botFixture();
  const initial = html();
  assert.match(initial, /data-request-token="token&lt;&amp;"/);
  assert.equal(initial.match(/action="[^"]+\/preflight"/g).length, 1);
  for (const text of ['name="targetProduct" value="bot-runtime"', 'name="targetId" value="nodeB"', 'name="releaseId" value="rel_bot-runtime"',
    agent.currentReference, agent.buildReference, agent.fingerprint, '/agents/revoke']) assert.ok(initial.includes(text), text);
  assert.doesNotMatch(initial, /\/agents\/approve/);
  for (const [key, value] of [['online', false], ['authorized', false], ['buildReference', 'mismatch']]) {
    const prev = agent[key];
    agent[key] = value;
    assert.doesNotMatch(html(), /\/preflight"/);
    agent[key] = prev;
  }
  bot.observation.busy = true;
  assert.doesNotMatch(html(), /\/preflight"/);
  bot.observation.busy = false;
  bot.observation.upgradeCapabilities = [];
  assert.doesNotMatch(html(), /\/preflight"/);
  agent.status = 'pending';
  assert.match(html(), /\/agents\/approve/);
  agent.status = 'revoked';
  assert.doesNotMatch(html(), /<form\b/);
});

test('operation actions follow live phase, actor, deadline and lock through refresh, cancellation, rollback and manual resolution', () => {
  const { op, html } = botFixture();
  const confirm = html(op);
  assert.match(confirm, /name="confirmationDigest" value="4{64}"/);
  assert.match(confirm, /type="password" name="password" autocomplete="current-password" required/);
  assert.doesNotMatch(confirm, /never-render|\/preflight"|\/resolve"/);
  for (const change of [{ preflightExpiresAt: now }, { actor: 'another' }, { releaseId: 'stale' }]) {
    assert.doesNotMatch(html({ ...op, ...change }), /name="confirmationDigest"/);
  }
  const queued = html({ ...op, phase: 'queued', intentDelivered: true });
  assert.match(queued, /代理已拉取/);
  assert.match(queued, /uop_example\/cancel/);
  for (const phase of ['cancel-requested', 'accepted', 'draining', 'running', 'verifying']) {
    const page = html({ ...op, phase });
    assert.match(page, new RegExp(`data-operation="${phase}" data-drawer`));
    assert.match(page, /锁定中/);
    assert.doesNotMatch(page, /\/cancel"|\/preflight"|已取消|\/resolve"/);
  }
  const stale = html({ ...op, phase: 'unknown' });
  assert.match(stale, /严格晚于转未知时刻/);
  assert.doesNotMatch(stale, /\/resolve"/);
  const unknown = html({ ...op, phase: 'unknown', updatedAt: now - 5001, errorCode: '<timeout>', rollbackReference: 'rp_1' });
  for (const text of ['role="alert"', 'uop_example/resolve', 'observedVersion', 'observedReference', 'evidenceDigest', 'name="note"', '&lt;timeout&gt;', 'rp_1']) assert.ok(unknown.includes(text), text);
  assert.doesNotMatch(unknown, /\/preflight"|\/cancel"|<timeout>/);
  const resolved = html({ ...op, phase: 'resolved', resolutionNote: '<note>', observedVersion: '1.9.0' });
  assert.match(resolved, /已人工结案/);
  assert.match(resolved, /&lt;note&gt;/);
  assert.doesNotMatch(resolved, /\/resolve"/);
  assert.match(html({ ...op, phase: 'rolled-back', rollbackReference: 'rp_1' }), /已核验回滚[\s\S]*恢复点 <code>rp_1/);
});

function upgradeClient({ panel, form, ...env }) {
  const toolbar = { querySelector: () => ({ addEventListener() {} }) };
  const center = { dataset: { requestToken: 'token' }, querySelector: () => toolbar, querySelectorAll: () => panel ? [panel] : [] };
  runInNewContext(UPGRADE_SCRIPT, { AbortSignal, window: { addEventListener() {} },
    document: { getElementById: id => id === 'bot-upgrades' ? center : id === panel?.id ? panel : null,
      querySelectorAll: name => form && name === 'form[data-upgrade]' ? [form] : [], createElement: () => ({}) }, ...env });
}

test('client sends one canonical CSRF request, clears password and recovers only an operation ID, never retries ambiguous requests', async () => {
  let submit, hash, reloads = 0, request;
  const button = { disabled: true }, password = { value: 'secret' }, status = {};
  const id = 'uop_' + 'A'.repeat(22);
  const form = { action: '/api/v1/admin/upgrades', closest: () => null, querySelectorAll: () => [button],
    querySelector: name => name.startsWith('button') ? button : name === '[role=status]' ? status : password,
    addEventListener: (name, cb) => { assert.equal(name, 'submit'); submit = () => cb({ preventDefault() {} }); } };
  let response = { ok: false, json: () => ({ error: 'auth/invalid' }) };
  const start = () => upgradeClient({ form,
    FormData: class { constructor() { return [['password', password.value], ['operationId', id], ['targetId', 'nodeB']]; } },
    fetch: (path, options) => { request = { path, options }; return response; },
    history: { replaceState: (_, __, url) => { hash = url; } }, location: { hash: '', reload: () => { reloads++; } } });
  start();
  await submit();
  assert.equal(request.options.body, `{"operationId":"${id}","password":"secret","targetId":"nodeB"}`);
  assert.equal(request.options.headers['X-CSRF-Token'], 'token');
  assert.equal(request.path, form.action);
  assert.equal(password.value, '');
  assert.match(status.textContent, /auth\/invalid/);
  assert.equal(reloads, 0);
  response = { ok: true, json: () => ({ operationId: id, targetId: 'nodeB' }) };
  await Promise.all([submit(), submit()]);
  assert.equal(reloads, 1);
  assert.equal(hash, '#' + id);
  start();
  response = undefined;
  await submit();
  assert.equal(button.disabled, true);
  assert.match(status.textContent, /无法确认/);
  assert.equal(reloads, 1);
});

test('deep link opens the real event timeline and a phase change suppresses stale actions', async () => {
  const status = {}, button = {}, children = [];
  const timeline = { replaceChildren() { children.length = 0; }, append: child => children.push(child) };
  const panel = { id: 'uop_' + 'B'.repeat(22), dataset: { operation: 'queued', updated: String(now), target: 'nodeB' }, open: true,
    querySelector: key => key === 'ol' ? timeline : key === 'summary' ? { getAttribute: () => null } : status,
    querySelectorAll: () => [button], addEventListener() {} };
  const op = { operationId: panel.id, targetId: 'nodeB', phase: 'cancel-requested', events: [{ seq: 10, at: now, actor: 'admin', phase: 'cancel-requested', detail: '<script>fixture</script>' }] };
  let request;
  upgradeClient({ panel, location: { hash: '#' + panel.id },
    fetch: url => { request = url; return { ok: true, json: () => op }; } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(request, '/api/v1/admin/upgrades/' + panel.id);
  assert.equal(panel.open, true);
  assert.equal(children.length, 1);
  assert.match(children[0].textContent, /#10.*cancel-requested.*<script>fixture/);
  assert.equal(button.disabled, true);
  assert.match(status.textContent, /状态已变更/);
});

test('prototype has no simulated operations, deployment buttons or execution status', () => {
  const html = readFileSync(new URL('../../../prototypes/gateway-upgrade.html', import.meta.url), 'utf8');
  assert.match(html, /永久只读/);
  assert.match(html, /\/healthz\/trust/);
  for (const text of ['节点 JS 构建摘要', '代理 OCI 镜像', '事件时间线', '人工结案']) assert.ok(html.includes(text));
  assert.doesNotMatch(html, /startUpgrade|openModal|systemd|Compose|op_\w+|已发起|升级成功|发起升级|升级 Gateway|<form\b/);
});
