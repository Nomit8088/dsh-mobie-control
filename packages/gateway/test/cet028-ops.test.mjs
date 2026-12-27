import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { PlatformHttpError } from '../lib/platform-common.js';
import { auditIdCheck, consoleAudit } from '../lib/platform-console-audit.js';
import { PlatformReleaseCatalog } from '../lib/platform-release.js';
import { PlatformReleaseWeb } from '../lib/platform-release-web.js';
import { consoleUpgrades, queryUpgrades } from '../lib/platform-upgrades.js';
import { PlatformVersionInventory } from '../lib/platform-version.js';
import { PLATFORM_VERSION_SCHEMA } from '../lib/platform-version-schema.js';
import { PlatformWeb, platformWebSession } from '../lib/platform-web.js';

const now = 1_800_000_000_000;
const principal = { account: { accountId: 'acc_' + 'A'.repeat(22), role: 'admin', displayName: 'Administrator' } };
const auth = { webPrincipal: () => principal, confirmPassword() {} };
const store = { origin: 'https://console.invalid', trustedNow: () => now, rate() {}, transaction: fn => fn(now) };
const context = { principal, csrf: 'fixture' };
const digest = 'b'.repeat(64);
const operationId = 'op_' + 'A'.repeat(22);
const releaseId = 'release_aaaaaaaa-0000-4000-8000-000000000000';
const nodeId = 'bn_' + '1'.repeat(32);
const upgradeId = 'uop_' + 'A'.repeat(22);

async function request(web, path, fields) {
  const headersDistinct = { cookie: ['__Host-cetus-platform=' + 'A'.repeat(43)], origin: [store.origin],
    'content-type': ['application/x-www-form-urlencoded'] };
  const { csrf } = platformWebSession({ headersDistinct });
  const req = Object.assign(Readable.from(fields ? [new URLSearchParams({ csrf, ...fields }).toString()] : []),
    { headersDistinct, method: fields ? 'POST' : 'GET' });
  const res = { setHeader() {}, hasHeader: () => false, writeHead(status, headers) { this.status = status; this.headers = headers; },
    end(html) { this.html = html?.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1] ?? html; } };
  assert.equal(await web.handle(req, res, path), true);
  return res;
}

function catalogFixture() {
  const release = { product: 'app', releaseId, version: '1.1.0', versionCode: 101, status: 'draft', revision: 6,
    compatibility: { protocol: 'mobile/v3' }, validatedAt: now - 100, publishedAt: null, withdrawnAt: null,
    expiresAt: now + 60_000, artifacts: [] };
  const feed = { product: 'app', releaseId: null, revision: 4, digest, frozen: false };
  const op = { operationId, product: 'app', action: 'publish', releaseId, createdAt: now - 50, finishedAt: null,
    actor: principal.account.accountId, expectedRevision: 6, expectedFeedRevision: 4, phase: 'prepared',
    previousFeedDigest: digest, targetFeedDigest: 'd'.repeat(64), error: null };
  const snapshot = { releases: [release], feeds: [feed], operations: [op] };
  const catalog = { list: () => snapshot, apkObjectStatus: () => 'available', consoleLiveDigest: () => digest,
    consoleOperationTarget: () => op.action === 'publish' ? releaseId : null };
  return { release, feed, op, snapshot, catalog, web: new PlatformReleaseWeb(store, auth, {}, {}, catalog) };
}

test('V24 persistent unknown freezes just its product and never offers recovery', async () => {
  const { web, feed, op } = catalogFixture();
  op.phase = 'unknown';
  op.error = 'release/live-diverged';
  feed.frozen = true;
  const receipt = await request(web, '/console/releases/operations/' + operationId);
  assert.equal(receipt.status, 200);
  assert.doesNotMatch(receipt.html, /核对并恢复|<form\b/);
  for (const text of ['冻结', '运维', op.previousFeedDigest, op.targetFeedDigest, op.error]) assert.ok(receipt.html.includes(text), text);
  const detail = await request(web, '/console/releases/items/' + releaseId);
  assert.doesNotMatch(detail.html, /<form\b/);
  assert.ok(detail.html.includes(operationId));
});

test('V24 stale web draft writes recheck the selected product inside authorization, including after validation', async () => {
  const { web, catalog, release, feed, op } = catalogFixture();
  const writes = [];
  Object.assign(catalog, {
    getRelease: () => release, ensureOpen() {},
    feed: product => product === 'app' ? feed : { frozen: false },
    pending: product => product === 'app' && op.phase === 'prepared' ? op : undefined,
    requireConsoleDraftWrite: PlatformReleaseCatalog.prototype.requireConsoleDraftWrite,
    createDraft(input, _, authorize) { authorize(); writes.push(input.product); return release; },
    discardDraft(id, revision, _, authorize) { authorize(); writes.push(id); },
    async validate(id, _, authorize) {
      authorize();
      await Promise.resolve();
      feed.frozen = true;
      authorize();
      writes.push(id);
    },
  });
  const draft = '/console/releases/draft';
  const item = '/console/releases/items/' + releaseId;
  const fields = { product: 'app', version: '1.2.0', versionCode: '123', protocol: 'mobile/v3' };
  assert.match((await request(web, draft, fields)).html, /release\/operation-pending/);
  op.phase = 'failed';
  assert.match((await request(web, item + '/validate', {})).html, /release\/feed-frozen/);
  assert.match((await request(web, draft, fields)).html, /release\/feed-frozen/);
  assert.match((await request(web, item + '/discard-draft', { expectedRevision: '6' })).html, /release\/feed-frozen/);
  assert.equal((await request(web, draft, { product: 'gateway', version: '1.0.0', protocol: 'platform/v1', instructions: 'Manual' })).status, 303);
  assert.deepEqual(writes, ['gateway']);
});

test('V23 pending recovery preserves both revisions, original action and initiating identity', async () => {
  const { web, feed, op, catalog } = catalogFixture();
  const read = async () => (await request(web, '/console/releases/operations/' + operationId)).html;
  for (op.phase of ['prepared', 'materialized', 'activated']) {
    const html = await read();
    for (const field of ['operationId', 'releaseId', 'action', 'expectedRevision', 'expectedFeedRevision']) {
      assert.ok(html.includes(`name="${field}" value="${op[field]}"`), field);
    }
  }
  feed.frozen = true;
  assert.doesNotMatch(await read(), /核对并恢复/);
  feed.frozen = false;
  catalog.consoleLiveDigest = () => 'unreadable';
  const unreadable = await read();
  assert.match(unreadable, /暂不可读/);
  assert.doesNotMatch(unreadable, /核对并恢复|已冻结/);
  catalog.consoleLiveDigest = () => op.targetFeedDigest;
  assert.match(await read(), /核对并恢复/);
  feed.revision++;
  assert.doesNotMatch(await read(), /核对并恢复/);
  feed.revision--;
  for (op.actor of ['another-admin', 'service:app-release-key']) assert.doesNotMatch(await read(), /核对并恢复/);
});

test('V19–V22 distinguish withdrawing the current publication from a historical one and link the receipt ledger', async () => {
  const { web, release, feed, snapshot, op } = catalogFixture();
  op.phase = 'reconciled';
  const read = async () => (await request(web, '/console/releases/items/' + releaseId)).html;
  assert.match(await read(), /发布版本[\s\S]*data-confirm=/);
  release.publishedAt = now - 1;
  release.status = 'published';
  feed.releaseId = releaseId;
  const current = await read();
  assert.match(current, /撤回当前版本[\s\S]*清空当前指针[\s\S]*404/);
  feed.releaseId = releaseId.replace('aaaaaaaa', 'bbbbbbbb');
  snapshot.releases.unshift({ ...release, releaseId: feed.releaseId, version: '1.1.1', versionCode: 102 });
  const historic = await read();
  assert.match(historic, /撤回历史版本[\s\S]*1\.1\.1[\s\S]*当前指针保持不变/);
  assert.doesNotMatch(historic, /清空当前指针/);
  const list = await request(web, '/console/releases');
  assert.match(list.html, /历史最高构建号 102[\s\S]*历史发布/);
  const ledger = await request(web, '/console/releases/operations');
  assert.ok(ledger.html.includes('/console/releases/operations/' + operationId));
  const lookup = await request(web, '/console/releases/operations/lookup', { operationId });
  assert.equal(lookup.headers.Location, '/console/releases/operations/' + operationId);
  const missing = await request(web, '/console/releases/operations/op_missing');
  assert.equal(missing.status, 404);
  assert.match(missing.html, /未找到该发布操作/);
});

test('non-RC1 Bridge records remain accessible for audit, draft disposal and withdrawal only', async () => {
  const { web, release, feed, op } = catalogFixture();
  op.phase = 'reconciled';
  op.product = feed.product = release.product = 'bridge';
  release.compatibility.dsh = '0.3.0-rc.4';
  const read = async () => (await request(web, '/console/releases/items/' + releaseId)).html;
  const draft = await read();
  assert.match(draft, /仅供查证/);
  assert.match(draft, /废弃整个草稿/);
  assert.doesNotMatch(draft, /发布版本|登记签名制品|再次校验制品/);
  release.status = 'published';
  feed.releaseId = releaseId;
  const current = await read();
  assert.match(current, /当前发布 · 宿主不兼容，仅供查证/);
  assert.match(current, /撤回当前版本/);
  assert.match(current, /0\.3\.0-rc\.4/);
});

test('V01 V04 V14 V25 draft errors, archived sources and an unmounted catalog keep read-only recovery links', async () => {
  const { web, catalog, release, op } = catalogFixture();
  const path = '/console/releases/items/' + releaseId;
  op.phase = 'reconciled';
  const draft = (await request(web, path)).html;
  assert.match(draft, /废弃整个草稿/);
  assert.doesNotMatch(draft, /移除暂存文件/);
  release.validatedAt = null;
  release.artifacts = [{ target: 'android', kind: 'apk', sha256: digest, reference: digest, sizeBytes: 1024 }];
  const pending = (await request(web, path)).html;
  assert.match(pending, /移除暂存文件/);
  assert.doesNotMatch(pending, /确认撤回版本|发布版本/);
  release.status = 'withdrawn';
  release.publishedAt = now - 60_000;
  for (const [state, expected] of [['available', 'APK 对象摘要已核实'], ['archived', '历史 APK 已归档'],
    ['missing', 'APK 对象意外缺失'], ['invalid', 'APK 对象损坏或不可读']]) {
    catalog.apkObjectStatus = () => state;
    const view = (await request(web, path)).html;
    assert.ok(view.includes(expected));
    assert.doesNotMatch(view, /<form\b/);
  }
  const fields = { product: 'bot-runtime', protocol: 'bot/v1', version: '1.2.3', instructions: 'test', minDatabaseVersion: '7' };
  assert.equal((await request(web, '/console/releases/draft', { ...fields, dsh: '1.0.0' })).status, 400);
  assert.equal((await request(web, '/console/releases/draft', { ...fields, versionCode: 5 })).status, 400);
  assert.match((await request(web, '/console/releases/draft', { product: 'gateway', artifacts: '[bad]' })).html, /制品 JSON 无法解析/);
  const unmounted = new PlatformReleaseWeb(store, auth, {}, { list: () => ({ items: [], nextCursor: null }) });
  assert.match((await request(unmounted, '/console/releases')).html, /发布目录未启用/);
  assert.match((await request(unmounted, '/console/versions')).html, /当前分发版本/);
  assert.equal((await request(unmounted, '/console/releases/draft', fields)).status, 404);
});

test('U29 only a newer authorized target observation allows manual resolution; degraded health stays visible', () => {
  const op = { operationId: upgradeId, phase: 'unknown', actor: principal.account.accountId, targetId: nodeId, releaseId,
    createdAt: now - 100, updatedAt: now - 10, preflightExpiresAt: now, intentExpiresAt: now, lastReportAt: now - 20 };
  const node = { nodeId, product: 'bot-runtime', hostContact: 'online', version: '1.0.0', authorized: true,
    lastSeenAt: now, observedAt: now - 9, observation: { health: 'degraded', actualReference: 'sha256:' + digest, upgradeCapabilities: [] } };
  const view = override => consoleUpgrades(context, queryUpgrades([{ ...node, ...override }], undefined, undefined, now,
    { agents: [], operations: [op] })).split('<main')[1].split('</main>')[0];
  for (const change of [{ observedAt: now - 11 }, { observedAt: op.updatedAt }, { observedAt: null }, { authorized: false },
    { hostContact: 'offline' }, { observation: null }, { nodeId: 'another' }, { version: null }]) {
    const html = view(change);
    assert.equal(html.includes('/resolve"'), false, JSON.stringify(change));
    assert.match(html, /节点已锁定/);
  }
  const eligible = view({});
  assert.ok(eligible.includes(upgradeId + '/resolve"'));
  for (const text of ['降级', '唯一写者', '停止', '不代表业务恢复']) assert.ok(eligible.includes(text), text);
});

test('K09 revocation feedback independently checks the planner, current keyset and same signing domain', async () => {
  const kid = 'a'.repeat(64);
  const key = { kid, domain: 'dsh', state: 'revoked', notBefore: now - 100, signUntil: now + 100, publishedAt: now - 200, verifyUntil: now + 500 };
  const status = { now, issuer: 'test', level: 'red', impactAt: now, impactReason: 'dsh-signing', root: { kid: digest, sequence: 0 },
    planner: { lastError: 'planner-failed', lastRunAt: now, lastOkAt: now - 200 }, nextActions: [],
    keyset: { version: 2, issuedAt: now, expiresAt: now + 1000, nextResignAt: now + 500 },
    keys: [key, { ...key, kid: 'c'.repeat(64), state: 'active', domain: 'bot' }] };
  const web = Object.assign(Object.create(PlatformWeb.prototype), { auth, store, trust: { revoke: () => ({ status }) } });
  const revoke = async () => (await request(web, '/admin/trust', { action: 'revoke', password: 'fixture-only',
    reason: 'isolated', kid, kidPrefix: kid.slice(0, 12) })).html;
  const failed = await revoke();
  assert.doesNotMatch(failed, /替代密钥已启用|替代密钥立即启用/);
  assert.match(failed, /密钥已撤销[\s\S]*替代签发能力未确认/);
  status.planner.lastError = null;
  assert.match(await revoke(), /替代签发能力未确认/);
  status.keys.push({ ...key, kid: 'f'.repeat(64), state: 'active' });
  assert.match(await revoke(), /同域已有签发密钥[\s\S]*客户端/);
  status.keyset.expiresAt = now;
  assert.match(await revoke(), /替代签发能力未确认/);
  status.keys.shift();
  assert.match(await revoke(), /未找到撤销记录/);
  assert.doesNotMatch(await revoke(), /密钥已撤销/);
});

test('K07 K08 K15 reject whitespace, wrong prefixes, rate limits and stale credentials without echo', async () => {
  const kid = 'f'.repeat(64);
  const key = { kid, domain: 'dsh', state: 'pending', notBefore: now + 200, signUntil: now + 400, publishedAt: now - 200, verifyUntil: now + 500 };
  const status = { now, issuer: 'test', level: 'yellow', impactAt: now + 12000, impactReason: 'dsh-signing', root: { kid: digest, sequence: 1 },
    planner: { lastError: 'planner-failed', lastRunAt: now, lastOkAt: now - 200 }, nextActions: [], keyset: null, keys: [key] };
  const trust = { status: () => status, run: () => ({ status }), revoke: () => assert.fail('revoke should have been refused') };
  const web = Object.assign(Object.create(PlatformWeb.prototype), { auth, store, trust });
  const view = await request(web, '/admin/trust', { action: 'run' });
  assert.match(view.html, /规划器运行失败/);
  assert.match(view.html, /不足 1 小时/);
  assert.match(view.html, /已有后继/);
  assert.doesNotMatch(view.html, /提前轮换 DSH 电脑 密钥/);
  const fields = { action: 'revoke', password: 'never-echo-fixture', reason: 'sensitive-reason', kid, kidPrefix: kid.slice(0, 12) };
  for (const override of [{ reason: ' ' }, { reason: 'x'.repeat(201) }, { kidPrefix: '0'.repeat(12) }]) {
    const res = await request(web, '/admin/trust', { ...fields, ...override });
    assert.equal(res.status, 400);
    assert.doesNotMatch(res.html, /never-echo-fixture|sensitive-reason/);
  }
  web.store = { ...store, rate() { throw new PlatformHttpError('rate/limited'); } };
  const limited = await request(web, '/admin/trust', fields);
  assert.equal(limited.status, 429);
  assert.match(limited.html, /操作过于频繁/);
  assert.doesNotMatch(limited.html, /never-echo-fixture|sensitive-reason/);
  web.store = store;
  let active = true;
  web.auth = { webPrincipal: () => active ? principal : null, confirmPassword() { active = false; } };
  await assert.rejects(request(web, '/admin/trust', fields), error => error.code === 'permission/denied');
});

test('J11–J18 audit limits apply after exact filtering and receipts link by event source only', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE platform_audit(id INTEGER PRIMARY KEY,at,event,actor,subject,detail);
    CREATE TABLE platform_control_outbox(host_id,operation_id,parent_operation_id,body,ack);
    CREATE TABLE platform_control_operations(operation_id,body,host_id);
    CREATE TABLE platform_control_phones(account_id,registration_id)`);
  const record = db.prepare('INSERT INTO platform_audit(at,event,actor,subject,detail) VALUES(?,?,?,?,?)');
  const actor = principal.account.accountId;
  record.run(now, 'upgrade.resolved', actor, upgradeId, '{"note":"DO-NOT-ECHO"}');
  record.run(now, 'release/published', actor, releaseId, JSON.stringify({ operationId }));
  record.run(now, 'bot.node.review.set', actor, nodeId, '{"note":"DO-NOT-ECHO"}');
  for (let i = 0; i < 101; i++) record.run(now, `custom.${i}`, actor, 'service', 'DO-NOT-ECHO');
  const view = id => consoleAudit(context, { db }, id, { nodes: [{ nodeId, displayName: '<node>' }] }).split('<main')[1].split('</main>')[0];
  for (const id of [upgradeId, operationId, releaseId, nodeId, 'wh_' + 'A'.repeat(22)]) assert.ok(auditIdCheck(id), id);
  for (const id of ['uop_bad', 'node', 'release_/../bad', digest]) assert.equal(auditIdCheck(id), false);
  const latest = view();
  assert.equal(latest.match(/<tr><td[ >]/g).length, 100);
  assert.doesNotMatch(latest, /custom\.0<|DO-NOT-ECHO|upgrade\.resolved/);
  assert.match(latest, /&lt;node&gt;/);
  const upgrade = view(upgradeId);
  assert.ok(upgrade.includes('/console/upgrades#' + upgradeId));
  assert.doesNotMatch(upgrade, /DO-NOT-ECHO/);
  for (const id of [operationId, releaseId]) {
    const publication = view(id);
    assert.ok(publication.includes('/console/releases/operations/' + operationId));
    assert.ok(!publication.includes('/console/operations/' + operationId));
  }
  assert.match(view(nodeId), /bot\.node\.review\.set/);
  assert.doesNotMatch(view(nodeId), /DO-NOT-ECHO/);
});

test('Y01–Y08 both roles see only their own 51 phones and first-page computers; admin inventory retains filters', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE platform_users(account_id PRIMARY KEY);
    CREATE TABLE platform_control_hosts(host_id PRIMARY KEY,entity);
    CREATE TABLE platform_control_phones(registration_id,account_id,device_id,entity,status, UNIQUE(registration_id,account_id,device_id));
    CREATE TABLE platform_control_grants(registration_id,host_id);
    CREATE TABLE platform_bot_nodes(node_id,runtime_version,last_contact_at,approval,status,node_epoch);
    ${PLATFORM_VERSION_SCHEMA}`);
  const { catalog, release, feed } = catalogFixture();
  feed.releaseId = releaseId;
  release.status = 'published';
  const accountId = principal.account.accountId;
  const other = 'acc_' + Buffer.alloc(16, 21).toString('base64url');
  const hosts = [1, 2, 3].map(i => ({ host: { hostId: 'h_' + String(i).repeat(32), hostEpoch: 1, bridgeVersion: '2.0.0', dshVersion: '0.4.0-rc.1' } }));
  const control = { consoleHosts: () => hosts, consoleHostAccess: (_, host) => ({ members: [{ desired: host === hosts[2] ? 'disabled' : 'enabled' }] }),
    hostContact: () => ({ contact: 'unobserved' }) };
  const inventory = new PlatformVersionInventory({ ...store, db }, control);
  for (const { host } of hosts) {
    db.prepare('INSERT INTO platform_control_hosts VALUES(?,?)').run(host.hostId, JSON.stringify(host));
    inventory.recordHostRegistration(host, now - 60000);
    inventory.recordHostContact(host.hostId, now);
  }
  db.prepare('INSERT INTO platform_users VALUES(?),(?)').run(accountId, other);
  for (let i = 0; i < 52; i++) {
    const deviceId = 'd_' + i.toString(16).padStart(32, '0');
    const owner = i === 51 ? other : accountId;
    const report = { accountId: owner, deviceId, keyFingerprint: digest };
    inventory.recordApp(report, { versionName: i === 51 ? '9.9.9' : '1.1.0', versionCode: 99 + i }, i ? now : now - 86400000);
    if (i === 50) continue;
    const registrationId = 'reg_' + Buffer.alloc(16, i).toString('base64url');
    db.prepare('INSERT INTO platform_control_phones VALUES(?,?,?,?,?)').run(registrationId, owner, deviceId, '{}', 'enabled');
    db.prepare('INSERT INTO platform_control_grants VALUES(?,?)').run(registrationId, hosts[0].host.hostId);
    inventory.bindPhoneRegistration({ ...report, registrationId, deviceKeyFingerprint: digest });
  }
  const path = '/me/versions';
  const cursor = html => /name="cursor" value="([\w-]+)"/.exec(html)[1];
  for (const role of ['user', 'admin']) {
    const web = new PlatformReleaseWeb(store, { webPrincipal: () => ({ account: { ...principal.account, role } }) }, control, inventory, catalog);
    const first = (await request(web, path)).html;
    assert.equal(first.match(/<td[^>]*>App<small>/g).length, 50);
    for (const product of ['Bridge', 'DSH']) assert.equal(first.match(new RegExp(`<td[^>]*>${product}<small>`, 'g')).length, 2);
    assert.doesNotMatch(first, /9\.9\.9|\/console\/|name="accountId"/);
    for (const text of ['上报已过期', hosts[0].host.hostId, '启动后尚未联系', '请在 App 中检查更新', '暂无更新版本']) assert.ok(first.includes(text), text);
    assert.ok(!first.includes(hosts[2].host.hostId));
    const second = (await request(web, path, { cursor: cursor(first) })).html;
    assert.match(second, /未关联登记[\s\S]*上一页/);
    assert.doesNotMatch(second, /9\.9\.9|下一页|<td[^>]*>Bridge<small>/);
    assert.equal((await request(web, path, { cursor: 'bad' })).status, 400);
    assert.equal((await request(web, path, { accountId: other })).status, 400);
  }
  const web = new PlatformReleaseWeb(store, auth, control, inventory, catalog);
  const query = { product: 'app', accountId };
  const first = (await request(web, '/console/versions', query)).html;
  assert.ok(first.includes(`name="accountId" value="${accountId}"`));
  const end = (await request(web, '/console/versions', { ...query, cursor: cursor(first) })).html;
  assert.match(end, /未关联登记/);
  assert.doesNotMatch(end, /9\.9\.9|下一页/);
  const byHost = (await request(web, '/console/versions', { ...query, hostId: hosts[0].host.hostId })).html;
  assert.equal(byHost.match(/<td[^>]*>App<small>/g).length, 50);
  assert.doesNotMatch(byHost, /未关联登记|9\.9\.9/);
  feed.frozen = true;
  release.expiresAt = now;
  assert.match((await request(web, path)).html, /需核对分发源/);
  feed.frozen = false;
  assert.match((await request(web, path)).html, /签名更新清单已过期/);
  const visitor = new PlatformReleaseWeb(store, { webPrincipal: () => null }, control, inventory, catalog);
  assert.equal((await request(visitor, path)).headers.Location, '/login');
});
