import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { consoleRelationships } from '../lib/platform-console-relationships.js';
import { accountNasSection } from '../lib/platform-console-control.js';
import { consoleNasDirectory, diagnoseNasAccount } from '../lib/platform-console-nas.js';
import { accountResources, resourceChanges, resourcePanel, resourceResult } from '../lib/platform-console-resources.js';
import { RESOURCE_DRAWER_SCRIPT } from '../lib/platform-console-resource-script.js';
import { page as consolePage } from '../lib/platform-console.js';
import { htmlResponse, safeHeaders } from '../lib/platform-http-wire.js';
import { NAS_SCHEMA, PlatformNas } from '../lib/platform-nas.js';
import { RESOURCE_SCHEMA } from '../lib/platform-control-schema.js';
import { PlatformResources } from '../lib/platform-resources.js';
import { PlatformWeb } from '../lib/platform-web.js';

const { chromium } = createRequire(new URL('../../bot-runtime/package.json', import.meta.url))('playwright-core');
const origin = 'https://assets.example.test';
const id = (prefix, n) => prefix + Buffer.alloc(16, n).toString('base64url');
const accounts = [1, 2].map(n => ({ accountId: id('acc_', n), username: `owner${n}`, displayName: '同名', role: n === 1 ? 'admin' : 'user', status: 'active' }));
const [admin, user] = accounts.map(a => a.accountId);
const context = { csrf: 'test', principal: { account: accounts[0] } };
const hostIds = ['1', '2'].map(n => 'h_' + n.repeat(32));
const phones = [1, 2].map(n => ({ accountId: admin, registrationId: id('reg_', n), alias: '手机', deviceId: `phone-${n}`,
  deviceKeyFingerprint: `key-${n}`, revision: 1, approval: 'approved', status: 'enabled', overlayStatus: n === 1 ? 'pending' : 'enrolled' }));
const permission = { accountId: admin, desired: 'enabled', applied: 'enabled', current: true };
const lastReport = Date.UTC(2026, 11, 24);
const hosts = hostIds.map((hostId, i) => ({
  view: { displayName: `电脑 ${i + 1}`, contact: 'online', policy: 'current', sync: 'synced', lastContactAt: lastReport,
    host: { hostId, mode: 'exclusive', exclusiveOwnerAccountId: admin, approval: 'approved', status: 'enabled', appliedRevision: 2, desiredRevision: 2 } },
  access: { members: [permission], grants: [{ ...permission, registrationId: phones[i].registrationId }] }, settled: true,
}));
const nas = { resourceId: id('nas_', 1), displayName: '归档 <NAS>', accounts: [admin, user], revision: 8,
  paths: hostIds.map((hostId, i) => ({ hostId, state: i ? 'stale' : 'ready', reportedAt: lastReport })) };
const node = { nodeId: 'bn_' + 'a'.repeat(32), displayName: '节点', approval: 'approved', status: 'enabled', contact: 'offline', policy: 'expired',
  assignedAccountCount: 3, groupCount: 2, dispatchGrantCount: 7, personalBotCount: 4, desiredRevision: 4, appliedRevision: 1, reportedAt: lastReport, models: [] };
const policy = new Map([[admin, { nodeId: node.nodeId, enabled: true, canCreate: false, used: 1, limit: 1, modelCount: 0 }]]);
const map = (registrations = phones, nodes = [node], resources = []) => consoleRelationships(context, accounts, hosts, registrations,
  resources, [nas], {}, nodes, policy);
const base = `/console/relationships/${admin}`;
const resource = { hostId: hostIds[0], hostApproved: true, resourceId: id('res_', 1), displayName: '归档', resourceType: '资料库', status: 'offline',
  revision: 5, lastReportedAt: lastReport, grants: [{ accountId: admin, desired: false, applied: true, pendingOperationId: id('op_', 1), pendingState: 'unknown' }] };

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => browser?.close());

// Route every browser request to the isolated fixture. Exercise the actual server CSP and inline scripts.
async function open(t, path, body, options = {}) {
  const page = await browser.newPage(options);
  const errors = [], posts = [], headers = {};
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  page.on('pageerror', err => errors.push(err.message));
  page.setDefaultTimeout(8000);
  const response = { hasHeader: name => name in headers, getHeader: name => headers[name], setHeader: (name, value) => { headers[name] = value; },
    writeHead(_status, extra) { Object.assign(headers, extra); }, end() {} };
  safeHeaders(response);
  const resolve = pathname => typeof body === 'function' ? body(pathname) : body;
  htmlResponse(response, 200, resolve(path.split('#')[0]));
  await page.route('**/*', route => {
    const req = route.request();
    if (new URL(req.url()).origin !== origin) { errors.push('unexpected network'); return route.abort(); }
    if (req.method() === 'POST') {
      posts.push(Object.fromEntries(new URLSearchParams(req.postData())));
      return route.fulfill({ status: 204 });
    }
    return req.resourceType() === 'document' ? route.fulfill({ body: resolve(new URL(req.url()).pathname), headers }) : route.abort();
  });
  await page.goto(origin + path);
  return { page, posts, panel: page.locator('#relationship-inspector') };
}

test('T43 irreversible node revocation has a separate preview and requires the exact node ID', async t => {
  const { page, panel, posts } = await open(t, `${base}#${node.nodeId}`, map());
  assert.equal(await panel.locator('select option[value=revoked]').count(), 0);
  const revoke = panel.getByRole('button', { name: '永久吊销节点', exact: true });
  await revoke.click();
  const preview = panel.locator('.relationship-confirm');
  assert.match(await preview.innerText(), /3 个账号.*4 个 Bot.*2 个群聊/s);
  assert.match(await preview.innerText(), /本地审核/);
  await page.keyboard.press('Escape');
  assert.equal(await preview.count(), 0);
  assert.deepEqual(posts, []);
  await revoke.click();
  const input = preview.locator('[name=confirmNodeId]');
  await input.fill('bn_' + 'b'.repeat(32));
  assert.equal(await input.evaluate(el => el.checkValidity()), false);
  await input.fill(node.nodeId);
  await Promise.all([page.waitForRequest(req => req.method() === 'POST'), preview.locator('[type=submit]').click()]);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].confirmNodeId, node.nodeId);
  assert.equal(posts[0].status, 'revoked');
  assert.equal(posts[0].expectedRevision, '4');
  assert.equal(posts[0].workspaceAccount, admin);
  const retired = await open(t, `${base}#${node.nodeId}`, map(phones, [{ ...node, status: 'revoked' }]));
  assert.equal(await retired.panel.locator('button, form').count(), 0);
});

test('N09 N07 NAS changes show scope and bind the reviewed directory revision', async t => {
  const { page, posts } = await open(t, `/console/nas#${nas.resourceId}`, consoleNasDirectory(context, [nas], hosts, accounts, phones));
  const revoke = page.locator('form:has([name=accountId][value="' + admin + '"]):has([name=granted][value=no])').first();
  const impact = await revoke.getAttribute('data-confirm');
  assert.ok(impact?.includes(nas.resourceId) && impact.includes(admin) && impact.includes('所有读取电脑'));
  for (const host of hostIds) assert.ok(impact.includes(host));
  assert.equal(await revoke.locator('[name=expectedRevision]').inputValue(), '8');
  const remove = page.locator('form:has([name=hostId][value="' + hostIds[0] + '"]):has([name=enabled][value=no])').first();
  assert.match(await remove.getAttribute('data-confirm'), /最后.*可读/);
  await remove.locator('button[type=submit]').click();
  assert.match(await page.locator('#confirm-impact').innerText(), /最后.*可读/);
  await page.keyboard.press('Escape');
  await revoke.locator('button[type=submit]').click();
  assert.equal(await page.locator('#confirm-impact').textContent(), impact);
  assert.deepEqual(posts, []);
  await Promise.all([page.waitForRequest(req => req.method() === 'POST'), page.locator('#confirm-apply').click()]);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].accountId, admin);
  assert.equal(posts[0].granted, 'no');
  assert.equal(posts[0].returnTo, `/console/nas#${nas.resourceId}`);
});

test('N10 a matching phone on another host cannot prove this device can read', () => {
  const split = diagnoseNasAccount(nas, admin, hosts, phones);
  assert.equal(split.appReachable, false);
  const result = diagnoseNasAccount(nas, admin, hosts, [{ ...phones[0], overlayStatus: 'enrolled' }, phones[1]]);
  assert.equal(result.appReachable, true);
  assert.match(result.summary, /符合条件.*实测/);
  assert.doesNotMatch(result.summary, /直接读取/);
});

test('T06 T36 T38 graph separates configuration, node receipt, contact and network enrollment', async t => {
  const { page, panel } = await open(t, `${base}#${node.nodeId}`, map());
  assert.match(await page.locator('#relationship-legend').innerText(), /已配置/);
  assert.doesNotMatch(await page.locator('#relationship-legend').innerText(), /已生效/);
  assert.match(await panel.innerText(), /离线.*已应用 r1.*目标 r4.*已过期/s);
  await page.locator('#relationship-instances').click();
  await page.locator(`[data-node="${phones[0].registrationId}"]`).click();
  assert.match(await panel.innerText(), /等待入网/);
  assert.doesNotMatch(await panel.innerText(), /待审核/);
});

test('X07 X12 unknown revocation keeps only original permissions and the unresolved action on personal pages', () => {
  const html = accountResources(admin, [resource], new Map(), false);
  assert.match(html, /已授权/);
  assert.match(html, /撤销.*待核实/);
  assert.doesNotMatch(html, /<form|管理访问|\/console\/operations/);
});

function storage(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE platform_users(account_id TEXT PRIMARY KEY, role TEXT, status TEXT);
    CREATE TABLE platform_control_hosts(host_id TEXT PRIMARY KEY);
    CREATE TABLE platform_audit(id INTEGER PRIMARY KEY, event TEXT, actor TEXT, subject TEXT, detail TEXT);
    ${NAS_SCHEMA} ${RESOURCE_SCHEMA}`);
  for (const a of accounts) db.prepare('INSERT INTO platform_users VALUES (?,?,?)').run(a.accountId, a.role, a.status);
  for (const host of hostIds) db.prepare('INSERT INTO platform_control_hosts VALUES (?)').run(host);
  const store = { db, transaction: fn => fn(lastReport), audit(_, event, actor, subject, detail = null) {
    db.prepare('INSERT INTO platform_audit(event,actor,subject,detail) VALUES (?,?,?,?)').run(event, actor, subject, detail);
  } };
  const allowed = new Set(hostIds);
  const control = { hostShareKey: host => allowed.has(host), hostContact: () => ({ contact: 'online' }), resourceEligibility: lease => lease };
  return { db, allowed, directory: new PlatformNas(store, control), resources: new PlatformResources(store, control) };
}

test('N02 N05–N09 N15 N18 directory revisions fence stale changes, not heartbeats or other directories', t => {
  const { db, allowed, directory } = storage(t);
  const rid = nas.resourceId;
  const read = (age = 0) => directory.console(admin, lastReport + age).find(n => n.resourceId === rid);
  const path = (host, enabled = true, revision = read().revision) => directory.setPath(admin, rid, host, enabled, revision);
  const grant = (account, on = true, revision = read().revision) => directory.setGrant(admin, rid, account, on, revision);
  const report = (host, resources = [{ resourceId: rid, readable: true }]) => directory.report(host, { resources }, lastReport);
  const authorize = (hostId, accountId) => directory.authorize(hostId, { hostId, accountId, authEpoch: {}, policyRevision: 1, expiresAt: lastReport + 1 }, rid, lastReport);
  assert.throws(() => directory.create(user, rid, '目录'), /permission\/denied/);
  assert.throws(() => directory.create(admin, rid, ' 空白'), /request\/invalid/);
  assert.throws(() => directory.create(admin, rid, '字'.repeat(129)), /request\/invalid/);
  directory.create(admin, rid, '目录');
  const initial = read().revision;
  directory.create(admin, rid, '目录');
  directory.create(admin, id('nas_', 2), '目录');
  assert.equal(read().revision, initial);
  assert.equal(directory.console(admin, lastReport).length, 2);
  const [a, b] = hostIds;
  allowed.delete(b);
  assert.throws(() => path(b), /permission\/denied/);
  grant(user);
  assert.equal(read().paths.length, 0);
  assert.throws(() => path(a, true, initial), /revision\/conflict/);
  allowed.add(b);
  path(a); path(b);
  assert.deepEqual(read().paths.map(p => p.state), ['waiting', 'waiting']);
  const before = read().revision;
  report(a); report(b);
  assert.equal(read().revision, before);
  assert.equal(read(89_999).paths[0].state, 'ready');
  assert.equal(read(90_000).paths[0].state, 'stale');
  report(a, []);
  assert.deepEqual(read().paths.map(p => p.state), ['unavailable', 'ready']);
  report(a);
  grant(admin); grant(user, false);
  assert.throws(() => grant(user, true, before), /revision\/conflict/);
  for (const host of hostIds) {
    assert.throws(() => authorize(host, user), /permission\/denied/);
    assert.equal(authorize(host, admin).resources[0].resourceId, rid);
    path(host, false);
  }
  assert.deepEqual(read().accounts, [admin]);
  assert.equal(read().paths.length, 0);
  path(a);
  assert.equal(read().paths[0].state, 'waiting');
  db.prepare("UPDATE platform_users SET status='disabled' WHERE account_id=?").run(user);
  assert.throws(() => grant(user), /permission\/denied/);
  for (let i = 2; i <= 33; i++) {
    const r = id('nas_', i);
    directory.create(admin, r, '目录');
    const add = () => directory.setPath(admin, r, a, true, directory.console(admin, lastReport).find(n => n.resourceId === r).revision);
    if (i === 33) assert.throws(add, /request\/invalid/); else add();
  }
});

test('N11 A82–A85 account tab keeps the selected directory ID, diagnostics, grant and revocation scope', async t => {
  const vacant = { ...nas, resourceId: id('nas_', 2), accounts: [], paths: [], revision: 3 };
  const render = (account, list) => accountNasSection(context, account, list, hosts, phones);
  assert.match(render(accounts[0], []), /href="\/console\/nas"/);
  assert.doesNotMatch(render({ ...accounts[0], status: 'disabled' }, [nas, vacant]), /<form/);
  assert.match(render(accounts[0], [{ ...vacant, accounts: [admin] }]), /缺少可读挂载电脑/);
  const html = render(accounts[0], [nas, vacant]);
  assert.match(html, /缺少有效成员或获权入网手机/);
  const { page, posts } = await open(t, `/console/users/${admin}#tab-resources`, consolePage('账号', html, context));
  const rows = page.locator('tbody tr');
  assert.equal(await rows.nth(1).getByText('配置读取路径').getAttribute('href'), `/console/nas#paths-${vacant.resourceId}`);
  await rows.first().getByText('撤销读取').click();
  for (const key of [admin, nas.resourceId, ...hostIds]) assert.ok((await page.locator('#confirm-impact').innerText()).includes(key));
  await page.keyboard.press('Escape');
  await rows.nth(1).getByText('授予读取').click();
  assert.match(await page.locator('#confirm-impact').innerText(), /尚未配置/);
  await Promise.all([page.waitForRequest(req => req.method() === 'POST'), page.locator('#confirm-apply').click()]);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].accountId, admin);
  assert.equal(posts[0].resourceId, vacant.resourceId);
  assert.equal(posts[0].returnTo, `/console/users/${admin}#tab-resources`);
});

test('X05 X07 X08 X10 X12 X15 X16 failed, unknown and removed grants retain distinct evidence', t => {
  const { resources, db } = storage(t);
  const { resourceId, resourceType, displayName, hostId } = resource;
  const report = { resourceId, resourceType, displayName, status: 'online', reportRevision: 1 };
  resources.report(hostId, report);
  const set = (granted, revision) => resources.setGrant(admin, { accountId: user, resourceId, hostId, granted, operationId: id('op_', revision), expectedRevision: revision });
  const ack = (op, status) => resources.ack(hostId, { accountId: user, resourceId, granted: op.granted, operationId: op.operationId, revision: op.revision, status });
  const grant = set(true, 0);
  assert.deepEqual(resources.list(user), []);
  resources.poll(hostId); ack(grant, 'applied');
  const revoke = set(false, 1);
  resources.poll(hostId);
  const unknown = ack(revoke, 'unknown');
  assert.equal(resources.list(user)[0].grants[0].pendingState, 'unknown');
  assert.equal(resources.list(user)[0].grants[0].applied, true);
  assert.deepEqual(resources.poll(hostId), { operations: [] });
  assert.throws(() => set(false, 2), /operation\/conflict/);
  const detail = resourceResult(context, unknown);
  assert.match(detail, /已停止下发/);
  assert.ok(detail.includes(`/console/audit/${revoke.operationId}`));
  ack(revoke, 'failed');
  assert.equal(resources.list(user)[0].grants[0].applied, true);
  const last = set(false, 2);
  resources.poll(hostId); ack(last, 'unknown');
  resources.report(hostId, { ...report, reportRevision: 2, status: 'removed' });
  assert.deepEqual(resources.list(user), []);
  assert.throws(() => ack(last, 'applied'), /operation\/conflict/);
  resources.report(hostId, { ...report, resourceId: id('res_', 2) });
  assert.deepEqual(resources.list(user), []);
  db.prepare("UPDATE platform_users SET status='disabled' WHERE account_id=?").run(admin);
  assert.throws(() => resources.list(admin), /permission\/denied/);
});

test('X03 X04 X06 X11 A86 A87 resource drawer scopes, filters and restores the original row', async t => {
  const { hostId, resourceId } = resource;
  const back = `/console/instances/${hostId}/resources`;
  const detail = `${back}/${resourceId}`;
  const selected = { ...resource, grants: [...resource.grants, { accountId: user, desired: true, applied: true, pendingOperationId: null }] };
  const waiting = { ...resource, resourceId: id('res_', 2), grants: [{ accountId: user, desired: true, applied: false, pendingOperationId: id('op_', 3) }] };
  const list = accountResources(user, [selected, waiting], new Map(), true);
  assert.ok(list.includes(`href="${detail}#${user}"`));
  assert.equal(list.match(/管理访问/g).length, 1);
  assert.match(list, /尚未生效的授予请求/);
  const html = location => consolePage('接入资源', resourcePanel(context, hostId, '电脑', [selected, waiting], [],
    accounts, hosts[0].access, location === detail ? selected : undefined), context, '/console/instances', `<script>${RESOURCE_DRAWER_SCRIPT}</script>`);
  const { page, posts } = await open(t, `${detail}#${user}`, html, { viewport: { width: 390, height: 844 } });
  const drawer = page.locator('dialog[aria-labelledby=resource-title]');
  assert.equal(await drawer.evaluate(d => d.scrollWidth <= d.clientWidth), true);
  assert.equal(await drawer.getByText('返回账号资源页').getAttribute('href'), `/console/users/${user}#tab-resources`);
  const find = drawer.locator('input[type=search]');
  assert.equal(await find.inputValue(), user);
  const row = drawer.locator(`[data-account-id="${user}"]`);
  assert.match(await row.innerText(), /仅资源访问/);
  await row.locator('summary').click();
  await row.locator('[data-cancel]').click();
  assert.equal(await row.locator('summary').evaluate(el => document.activeElement === el), true);
  await find.fill('OWNER1');
  const pending = drawer.locator(`[data-account-id="${admin}"]`);
  assert.equal(await pending.isVisible(), true);
  assert.match(await pending.innerText(), /撤销结果未知/);
  assert.equal(await pending.locator('form').count(), 0);
  await find.fill('没有此人');
  assert.equal(await drawer.locator('[data-empty]').isVisible(), true);
  await find.fill('');
  assert.equal(await drawer.locator('[data-account]:visible').count(), 2);
  await Promise.all([page.waitForURL(origin + back + '#' + resourceId), page.keyboard.press('Escape')]);
  assert.equal(await page.evaluate(() => document.activeElement.id), resourceId);
  assert.deepEqual(posts, []);
});

test('T01 T19 T20 P13 changed phone keys require the matching registration detail, including a global queue switch', async t => {
  const replacement = { ...phones[0], accountId: user, approval: 'pending' };
  const old = { ...phones[1], accountId: user, status: 'revoked', deviceId: replacement.deviceId };
  const { page, panel } = await open(t, `${base}#${replacement.registrationId}`, map([replacement, old]));
  assert.equal(await panel.locator('code').first().innerText(), admin);
  await page.locator('#relationship-review').click();
  await panel.getByRole('button', { name: /换钥需核对/ }).click();
  assert.equal(await page.locator('#relationship-account').inputValue(), user);
  for (const p of [old, replacement]) {
    assert.ok((await panel.innerText()).includes(p.registrationId));
    assert.ok((await panel.innerText()).includes(p.deviceKeyFingerprint));
  }
  assert.equal(await panel.getByRole('button', { name: '批准手机登记' }).count(), 0);
  assert.equal(await panel.getByText('打开登记详情核对指纹').getAttribute('href'), `/console/devices/${replacement.registrationId}`);
  assert.equal(page.url(), origin + `/console/relationships/${user}#${replacement.registrationId}`);
});

test('T02 T03 T07 T09–T12 T17 T45 keyboard and drag previews never follow a different account', async t => {
  const { page, panel, posts } = await open(t, base, map(), { viewport: { width: 1450, height: 940 } });
  await page.locator('#relationship-account-filter').fill(user);
  assert.equal(await page.locator('#relationship-account').inputValue(), admin);
  assert.match(await page.locator('#relationship-matches').innerText(), /匹配 1/);
  const receiver = phones[0].registrationId;
  await page.locator('#relationship-receiver').selectOption(receiver);
  const source = page.locator(`[data-source="${hostIds[1]}"]`);
  await source.focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'relationship-confirm');
  assert.ok((await panel.innerText()).includes(receiver));
  await page.keyboard.press('Escape');
  assert.equal(await source.evaluate(el => document.activeElement === el), true);
  await source.dragTo(page.locator(`[data-node="${admin}"]`));
  assert.equal(await panel.locator('form').count(), 0);
  await source.dragTo(page.locator(`[data-node="${receiver}"]`));
  assert.equal(await panel.locator('[name=registrationId]').inputValue(), receiver);
  assert.equal(await panel.locator('[name=target]').inputValue(), hostIds[1]);
  assert.equal(await panel.locator('[name=expectedRevision]').inputValue(), '2');
  await page.locator('#relationship-resources').click();
  assert.equal(await panel.locator('form').count(), 0);
  await page.locator('#relationship-instances').click();
  await page.locator('#relationship-receiver').selectOption(receiver);
  await source.click();
  await page.locator('#relationship-account').selectOption(user);
  assert.equal(await panel.locator('form').count(), 0);
  assert.equal(await page.locator('#relationship-create [name=workspaceAccount]').inputValue(), user);
  assert.equal(page.url(), origin + '/console/relationships/' + user + '#instances');
  assert.deepEqual(posts, []);
});

test('T24 T25 T28 T29 T31–T34 N12–N14 X13 resource and NAS previews distinguish IDs, same-host access and receipts', async t => {
  const selected = { ...resource, grants: [] };
  const combined = `${selected.hostId}_${selected.resourceId}`;
  const { page, panel, posts } = await open(t, `${base}#${nas.resourceId}`, map(phones, [node], [selected]));
  const view = page.getByRole('combobox', { name: '查看 NAS 共享目录' });
  await view.selectOption(nas.resourceId);
  assert.match(await panel.innerText(), /无匹配登记.*读取上报已过期/s);
  assert.equal(await panel.getByText('查看 NAS 审计').getAttribute('href'), `/console/audit/${nas.resourceId}`);
  await panel.getByText('撤销当前账号读取权限').click();
  assert.equal(await panel.locator('[name=expectedRevision]').inputValue(), String(nas.revision));
  for (const key of [nas.resourceId, admin, ...hostIds]) assert.ok((await panel.innerText()).includes(key));
  await panel.getByText('取消').click();
  await panel.getByText('移除此读取路径').first().click();
  assert.match(await panel.innerText(), /最后一台可读电脑/);
  await page.keyboard.press('Escape');
  await page.locator(`[data-source="${combined}"]`).click();
  assert.equal(await panel.locator('[name=target]').inputValue(), selected.hostId);
  assert.equal(await panel.locator('[name=resourceId]').inputValue(), selected.resourceId);
  await Promise.all([page.waitForRequest(req => req.method() === 'POST'), panel.locator('button[type=submit]').click()]);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].type, 'resource.grant.set');
  assert.equal(posts[0].workspaceAccount, admin);
  assert.match(posts[0].operationId, /^op_[\w-]{22}$/);
  const original = await open(t, `${base}#${combined}`, map(phones, [node], [resource]));
  assert.match(await original.panel.innerText(), /撤销结果未知/);
  assert.equal(await original.panel.getByText('打开完整详情').getAttribute('href'), `/console/instances/${selected.hostId}/resources/${selected.resourceId}#${admin}`);
  assert.equal(await original.page.locator(`[data-source="${combined}"]`).count(), 0);
});

test('T46–T48 T50 accessible zoom limits, fit, per-account viewport and no-script fallback', async t => {
  const { page } = await open(t, base, map(), { viewport: { width: 390, height: 844 } });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  for (const [direction, expected] of [['in', '150%'], ['out', '55%']]) {
    const button = page.locator('#relationship-zoom-' + direction);
    for (let i = 0; i < 12 && await button.isEnabled(); i++) await button.click();
    assert.equal(await page.locator('#relationship-zoom').innerText(), expected);
    assert.equal(await button.isDisabled(), true);
  }
  await page.locator('#relationship-fit').click();
  assert.equal(await page.locator('#relationship-canvas').evaluate(el => el.scrollLeft), 0);
  await page.evaluate(account => sessionStorage.setItem('cetus-relationship-viewport:' + account, JSON.stringify({ zoom: 1.4, left: 40, top: 0 })), admin);
  await page.reload();
  assert.equal(await page.locator('#relationship-zoom').innerText(), '140%');
  assert.equal(await page.locator('#relationship-canvas').evaluate(el => el.scrollLeft), 40);
  await page.locator('#relationship-account').selectOption(user);
  assert.notEqual(await page.locator('#relationship-zoom').innerText(), '140%');
  await page.locator('#relationship-account').selectOption(admin);
  assert.equal(await page.locator('#relationship-zoom').innerText(), '140%');
  const { page: plain } = await open(t, base, map(), { javaScriptEnabled: false });
  assert.equal(await plain.locator('#relationship').isVisible(), false);
  assert.equal(await plain.locator('noscript a:visible').count(), 3);
});

test('N01 N03 N04 N10 N16 directory filter, keyboard creation, clipboard fallback and per-host diagnostics', async t => {
  const second = { ...nas, resourceId: id('nas_', 2) };
  const html = consoleNasDirectory(context, [nas, second], hosts, accounts, [{ ...phones[0], overlayStatus: 'enrolled' }, phones[1]]);
  const { page } = await open(t, '/console/nas', html, { viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  await page.locator('#main a[href="#create-nas"]').press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'nas-create-name');
  await page.keyboard.press('Escape');
  const table = page.locator('#nas-index');
  await table.locator('[type=search]').fill(second.resourceId);
  assert.equal(await table.locator('tbody tr:visible').count(), 1);
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('denied')) } }));
  await table.locator('[data-copy]:visible').click();
  assert.match(await page.locator('#console-toast').textContent(), /手动选中复制/);
  await table.getByRole('link', { name: '可达性自检' }).click();
  const panel = page.locator('#' + second.resourceId);
  await panel.waitFor();
  assert.equal(await panel.getByText('查看审计').getAttribute('href'), `/console/audit/${second.resourceId}`);
  assert.equal(await panel.locator('[data-paths]').isHidden(), true);
  const trigger = panel.locator('summary').filter({ hasText: '逐机核对' }).first();
  await trigger.click();
  const dialog = page.locator('dialog:modal');
  const text = await dialog.innerText();
  for (const value of [admin, second.resourceId, ...hostIds, phones[0].registrationId, '读取上报已过期']) assert.ok(text.includes(value));
  assert.equal(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth), true);
  await page.keyboard.press('Escape');
  await panel.getByRole('link', { name: '读取路径' }).click();
  await panel.locator('[data-paths]').waitFor();
  assert.equal(await panel.locator('[data-grants]').isHidden(), true);
  assert.equal(await panel.locator('[name=returnTo]').first().inputValue(), `/console/nas#paths-${second.resourceId}`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await Promise.all([page.waitForEvent('load'), panel.getByText('刷新状态').click()]);
  assert.equal(page.url(), origin + `/console/nas#paths-${second.resourceId}`);
  assert.equal(await panel.locator('[data-grants]').isHidden(), true);
});

test('T04 T05 T08 T13–T16 T18 T21–T23 distinguish unsynced restrictions, member, phone and computer review', async t => {
  const lagging = { ...hosts[0], settled: false, view: { ...hosts[0].view, sync: 'unverified' } };
  const unassigned = { ...hosts[1], access: { members: [], grants: [] } };
  const body = consoleRelationships(context, accounts, [lagging, unassigned], phones, [], []);
  const { page, panel, posts } = await open(t, base, body);
  const tray = page.locator('#relationship-host-tray');
  assert.match(await tray.textContent(), /等待 Bridge 策略同步/);
  await tray.locator('[data-source]').click();
  assert.equal(await panel.locator('[name=type]').inputValue(), 'instance.member.set');
  assert.equal(await panel.locator('[name=status]').inputValue(), 'enabled');
  await page.keyboard.press('Escape');
  await panel.locator('.relationship-access-link').click();
  assert.match(await panel.innerText(), /待 Bridge 回执/);
  assert.equal(await panel.getByText('查看同步记录').getAttribute('href'), `/console/instances/${hostIds[0]}/operations`);
  assert.equal(await panel.getByText('刷新状态').getAttribute('href'), `${base}#${hostIds[0]}`);
  await Promise.all([page.waitForEvent('load'), panel.getByText('刷新状态').click()]);
  assert.equal(page.url(), origin + `${base}#${hostIds[0]}`);
  assert.equal(await panel.getByText('授权此手机', { exact: true }).count(), 0);
  for (const [title, type] of [['停用实例成员', 'instance.member.set'], ['停用手机授权', 'instance.phone-grant.set'], ['拒绝电脑登记', 'instance.approval.set']]) {
    await panel.getByRole('button', { name: title }).click();
    assert.equal(await panel.locator('[name=type]').inputValue(), type);
    assert.equal(await panel.locator('[name=target]').inputValue(), hostIds[0]);
    await page.keyboard.press('Escape');
  }
  await page.locator(`[data-node="${phones[0].registrationId}"]`).click();
  await panel.getByText('拒绝手机登记').click();
  assert.match(await panel.innerText(), /入网节点.*清理/);
  assert.equal(await panel.locator('[name=approval]').inputValue(), 'no');
  assert.deepEqual(posts, []);
});

test('T20 T22 T26 T27 T30 T35 T49 pending approvals, NAS additions and original operation deep links', async t => {
  const pendingHost = { ...hosts[1], view: { ...hosts[1].view, host: { ...hosts[1].view.host, approval: 'pending', mode: null } } };
  const vacant = { ...nas, accounts: [], paths: [] };
  const op = { operationId: id('op_', 4), accountId: admin, resourceId: resource.resourceId, granted: true, state: 'unknown' };
  const body = consoleRelationships(context, accounts, [hosts[0], pendingHost], [{ ...phones[0], approval: 'pending' }], [resource], [vacant], { resourceOperation: op });
  const { page, panel, posts } = await open(t, `${base}#${nas.resourceId}`, body);
  assert.equal(await page.getByText('查看操作与审计').getAttribute('href'), `/console/operations/${op.operationId}`);
  const create = page.locator('#relationship-create');
  assert.equal(await create.locator('[name=workspaceAccount]').inputValue(), admin);
  await create.locator('summary').click();
  await create.locator('[name=displayName]').fill('第二目录');
  const newId = await create.locator('[name=resourceId]').inputValue();
  await Promise.all([page.waitForRequest(req => req.method() === 'POST'), create.locator('button[type=submit]').click()]);
  assert.equal(posts[0].type, 'nas.create');
  assert.equal(posts[0].resourceId, newId);
  assert.equal(posts[0].workspaceAccount, admin);
  await panel.getByText('授予账号读取权限').click();
  assert.match(await panel.innerText(), /尚未配置/);
  assert.equal(await panel.locator('[name=granted]').inputValue(), 'yes');
  await page.keyboard.press('Escape');
  assert.equal(await panel.getByText('添加读取路径').isDisabled(), true);
  await panel.locator('select').selectOption(hostIds[0]);
  await panel.getByText('添加读取路径').click();
  assert.equal(await panel.locator('[name=hostId]').inputValue(), hostIds[0]);
  assert.equal(await panel.locator('[name=expectedRevision]').inputValue(), '8');
  for (const [kind, target] of [['手机', phones[0].registrationId], ['电脑', hostIds[1]]]) {
    await page.locator('#relationship-review').click();
    await panel.locator('button').filter({ hasText: kind }).click();
    await panel.getByText('批准' + kind + '登记').click();
    assert.equal(await panel.locator('[name=approval]').inputValue(), 'yes');
    assert.equal(await panel.locator('[name=target]').inputValue(), target);
  }
  assert.equal(posts.length, 1);
  const error = consoleRelationships(context, accounts, hosts, phones, [], [nas], { error: { message: '未保存', node: nas.resourceId, operationId: op.operationId } });
  assert.ok(error.includes(`${base}#${nas.resourceId}`));
  assert.ok(error.includes(`/console/audit/${op.operationId}`));
});

test('T37–T42 T44 node actions preview global scope, keep revision and preserve node deep links', async t => {
  const second = { ...node, status: 'disabled', approval: 'pending', nodeId: 'bn_' + 'b'.repeat(32), desiredRevision: 9 };
  const { page, panel, posts } = await open(t, `${base}#${node.nodeId}`, map(phones, [node, second]));
  assert.equal(await page.getByText('配置 Bot 权限与模型 →').getAttribute('href'), `/console/users/${admin}#tab-bots`);
  for (const [target, title, field, value] of [[node, '拒绝节点', 'approval', 'no'], [node, '停用节点', 'status', 'disabled'],
    [second, '启用节点', 'status', 'enabled'], [second, '批准节点', 'approval', 'yes']]) {
    await page.getByLabel('查看 Bot 节点', { exact: true }).selectOption(target.nodeId);
    assert.equal(await panel.getByText('前往 Bot 管理总览 →').getAttribute('href'), `/console/bots#node-${target.nodeId}`);
    await panel.getByRole('button', { name: title, exact: true }).click();
    assert.equal(await panel.locator(`[name=${field}]`).inputValue(), value);
    assert.equal(await panel.locator('[name=nodeId]').inputValue(), target.nodeId);
    assert.equal(await panel.locator('[name=expectedRevision]').inputValue(), String(target.desiredRevision));
    assert.match(await panel.innerText(), /全站.*本地审核.*逐机授权/s);
    await panel.getByRole('button', { name: '取消' }).click();
  }
  assert.deepEqual(posts, []);
});

test('X01 X09 X10 one host keeps the last three changes, all records and original operation states separate', () => {
  const { hostId, resourceId } = resource;
  const changes = ['pending', 'unknown', 'applied', 'failed', 'removed'].map((state, i) => ({ hostId, resourceId, state,
    actorAccountId: admin, accountId: user, operationId: id('op_', i + 3), requestedAt: lastReport - i, ackAt: null,
    expectedRevision: 5 - i, revision: 6 - i, granted: true }));
  const all = resourceChanges(changes, [resource], accounts);
  const recent = resourcePanel(context, hostId, '电脑', [resource], changes, accounts, hosts[0].access);
  for (const [i, op] of changes.entries()) {
    const url = '/console/operations/' + op.operationId;
    assert.ok(all.includes(url));
    assert.equal(recent.includes(url), i < 3);
    const html = resourceResult(context, op);
    assert.ok(html.includes(`/console/audit/${op.operationId}`));
    assert.ok(html.includes(url));
    assert.ok(html.includes(`/console/instances/${hostId}/resources/${resourceId}`));
    assert.ok(html.includes(['待实例同步', '等待核实', '已生效', '失败', '资源已移除'][i]));
  }
  assert.ok(recent.includes(`/console/instances/${hostId}/operations`));
  const removed = { ...resource, status: 'removed', grants: [] };
  const history = resourcePanel(context, hostId, '电脑', [removed], changes, accounts, hosts[0].access, removed);
  assert.match(history, /原授权已清除/);
  assert.doesNotMatch(history, /resource\.grant\.set/);
});

test('X02 the overview routes an offline same-name resource to its reporting host', async t => {
  const { resources } = storage(t);
  const { displayName, resourceType, resourceId } = resource;
  for (const host of hostIds) resources.report(host, { displayName, resourceType, resourceId, reportRevision: 1, status: host === hostIds[0] ? 'online' : 'offline' });
  const web = new PlatformWeb({ transaction: fn => fn(lastReport) }, { listAccounts: () => accounts }, {
    consoleHosts: () => [], consolePhones: () => [], consoleOperations: () => [],
  }, {}, undefined, {}, { consoleBotNodes: () => [], accountBotSummary: () => ({}) });
  web.resources = resources;
  web.versionItems = () => [];
  const body = web.browserPage(context, '/console');
  assert.throws(() => web.browserPage({ ...context, principal: { account: accounts[1] } }, '/console'), /permission\/denied/);
  const { page } = await open(t, '/console', body);
  const offline = page.getByRole('link', { name: displayName, exact: true });
  assert.equal(await offline.count(), 1);
  const target = `/console/instances/${hostIds[1]}/resources/${resourceId}`;
  assert.equal(await offline.getAttribute('href'), target);
  await Promise.all([page.waitForURL(origin + target), offline.click()]);
});
