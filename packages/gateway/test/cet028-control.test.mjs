import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PlatformAuth } from '../lib/platform-auth.js';
import { PlatformBots } from '../lib/platform-bots.js';
import { platformId, sha256 } from '../lib/platform-common.js';
import {
  accountHostsTab, accountPhonesTab, consoleDevices, consoleInstance, consoleOverview, consolePhone,
  hostDiagnosticStrip, reviewReceipt,
} from '../lib/platform-console-control.js';
import { controlAckResultDigest, PlatformControl } from '../lib/platform-control.js';
import { safeHeaders } from '../lib/platform-http-wire.js';
import { PlatformStore } from '../lib/platform-store.js';
import { PlatformWeb } from '../lib/platform-web.js';

const now = 1_800_000_000_000;
const accountId = platformId('acc_');
const account = { accountId, username: 'tester', displayName: '审核员', status: 'active', role: 'admin' };
const context = { csrf: 'fixture', principal: { account } };
const deviceId = `d_${'1'.repeat(32)}`;
const hostId = `h_${'2'.repeat(32)}`;
const host = { hostId, displayName: '工作站', desiredRevision: 3, appliedRevision: 3, status: 'enabled',
  approval: 'approved', mode: 'exclusive', pendingModeOperationId: null, exclusiveOwnerAccountId: accountId,
  osVersion: 'fixture', bridgeVersion: 'fixture', dshVersion: 'fixture', description: '', hostKeyFingerprint: '3'.repeat(64) };
const view = { host, displayName: host.displayName, policy: 'current', contact: 'online', sync: 'synced', lastContactAt: now };
const member = { accountId, current: true, desired: 'enabled', applied: 'enabled' };
const access = { members: [member], grants: [] };
const phone = { accountId, registrationId: platformId('reg_'), deviceId, deviceKeyFingerprint: 'a'.repeat(64),
  revision: 0, status: 'enabled', approval: 'pending', createdAt: now, lastAppActivityAt: null, alias: '手机' };
const original = { ...phone, registrationId: platformId('reg_'), deviceKeyFingerprint: 'b'.repeat(64), status: 'revoked' };

function instance(phones, grants = access, current = view, tab = 'overview', receipt) {
  return consoleInstance(context, current, [current], [account], phones, grants,
    { coordinated: false, claimed: true }, { supported: false }, null, tab, '', [], receipt);
}

function approvals(html) {
  return [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)].map(match => match[0])
    .filter(row => row.includes('value="registration.approval.set"') && row.includes('name="approval" value="yes"'));
}

test('P13 changed key requires comparing both registrations on every phone approval surface', () => {
  const phones = [phone, original];
  const pages = {
    overview: consoleOverview(context, [view], phones, [], [], '', [], '', [account]),
    directory: consoleDevices(context, [account], [view], phones, new Map()),
    phones: accountPhonesTab(context, account, phones),
    hosts: accountHostsTab(context, account, [{ view, access }], phones),
    wizard: instance(phones),
    members: instance(phones, access, view, 'members'),
  };
  for (const [name, html] of Object.entries(pages)) {
    for (const id of [phone, original].flatMap(p => [p.registrationId, p.deviceKeyFingerprint])) {
      assert.ok(html.includes(id), `${name} must identify both keys and registrations`);
    }
    assert.equal(approvals(html).length, 0, `${name} offered a shortcut for a replacement key`);
    assert.ok(html.includes(`/console/devices/${phone.registrationId}`));
  }
  const detail = consolePhone(context, phone, phones, [account], '', undefined);
  assert.equal(approvals(detail).length, 1);
  assert.match(approvals(detail)[0], /type="checkbox"[^>]*name="verifiedFingerprint"[^>]*required/);
  assert.ok(approvals(detail)[0].includes(phone.deviceKeyFingerprint));
  for (const peer of [{ ...original, accountId: platformId('acc_') }, { ...original, deviceKeyFingerprint: phone.deviceKeyFingerprint }]) {
    const ordinary = consoleDevices(context, [account], [], [phone, peer], new Map());
    assert.equal(approvals(ordinary).length, 1);
    assert.doesNotMatch(ordinary, /name="verifiedFingerprint"|已更换密钥指纹/);
  }
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cet028-control-'));
  const store = new PlatformStore({ dbPath: join(dir, 'authority.sqlite'), witnessPath: join(dir, 'witness.sqlite'),
    initialize: true, origin: 'https://gateway.fixture.example.com' });
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  store.transaction(time => store.db.prepare(`INSERT INTO platform_users
    (account_id,username,display_name,role,status,account_epoch,password_hash,created_at,updated_at)
    VALUES(?,'tester','Reviewer','admin','active',1,'fixture',?,?)`).run(accountId, time, time));
  const control = new PlatformControl(store);
  const register = n => control.registerPhone(accountId, { deviceId, publicKey: Buffer.alloc(32, n).toString('base64url') });
  return { store, control, register };
}

function acknowledge(control, hostId, status = 'applied') {
  const [delivery] = control.poll(hostId).deliveries;
  assert.ok(delivery);
  const result = { operationId: delivery.operationId, status, resultRevision: status === 'applied' ? delivery.desiredRevision : null,
    controlCursor: delivery.cursor, error: null };
  control.ack(hostId, { ...result, resultDigest: controlAckResultDigest(hostId, delivery, result) });
  return delivery;
}

function registerHost(control, hostId, domainId, n) {
  control.registerHost({ hostId, publicKey: Buffer.alloc(32, n).toString('base64url'), displayName: '工作站', description: '',
    osVersion: 'fixture', bridgeVersion: 'fixture', dshVersion: 'fixture', fixedOwnerDomainId: domainId,
    endpoint: { socketUrl: `wss://fixture-${n}.ts.net/mobile/v3`, tlsSpkiSha256B64: Buffer.alloc(32, n).toString('base64') } });
  control.noteHostContact(hostId, Date.now());
}

test('P02 P13 P19 P23 web review checks the replacement fingerprint inside the mutation and preserves idempotency', t => {
  const { control, register } = fixture(t);
  const first = register(1);
  assert.equal(register(1).registrationId, first.registrationId);
  assert.throws(() => register(2), { code: 'operation/conflict' });
  control.submit(accountId, { operationId: platformId('op_'), type: 'registration.status.set', expectedRevision: 0,
    payload: { registrationId: first.registrationId, status: 'revoked' } });
  const next = register(2);
  const review = { operationId: platformId('op_'), type: 'registration.approval.set', expectedRevision: 0,
    payload: { registrationId: next.registrationId, approved: true } };
  const submit = (input, verifiedFingerprint) => control.submit(accountId, input, { verifiedFingerprint });
  assert.throws(() => submit(review), { code: 'request/invalid' });
  assert.throws(() => submit(review, first.deviceKeyFingerprint), { code: 'request/invalid' });
  assert.equal(control.operation(accountId, review.operationId), null);
  const reject = { ...review, operationId: platformId('op_'), payload: { ...review.payload, approved: false } };
  assert.equal(submit(reject).resultRevision, 1);
  assert.throws(() => submit(review, next.deviceKeyFingerprint), { code: 'revision/conflict' });
  const reapprove = { ...review, expectedRevision: 1 };
  assert.throws(() => submit(reapprove), { code: 'request/invalid' });
  assert.equal(submit(reapprove, next.deviceKeyFingerprint).resultRevision, 2);
  assert.equal(submit(reapprove).resultRevision, 2);
  const updated = control.consolePhones(accountId).find(p => p.registrationId === next.registrationId);
  assert.equal(updated.approval, 'approved');
  assert.equal(updated.reviewedBy, accountId);
  assert.equal(updated.revision, 2);
  assert.equal(updated.overlayStatus, undefined);
});

test('H17 H23 no business connectivity claim or new grant before membership applies', () => {
  const ready = { ...phone, approval: 'approved', overlayStatus: 'enrolled' };
  const granted = { ...access, grants: [{ ...member, registrationId: phone.registrationId }] };
  const strip = hostDiagnosticStrip({ ...view, contact: 'offline' }, granted, account, [ready]);
  assert.ok(!strip.includes('可直接连接') && strip.includes('离线') && strip.includes('实测'));
  const pending = { members: [{ ...member, current: false, applied: null }], grants: [] };
  assert.ok(!instance([ready], pending, view, 'members').includes('value="instance.phone-grant.set"'));
  assert.ok(!accountHostsTab(context, account, [{ view, access: pending }], [ready]).includes('value="instance.phone-grant.set"'));
});

test('J04 J05 mixed Bridge receipts keep the original ID, unresolved target and read-only lookup', () => {
  const operationId = platformId('op_');
  const second = `h_${'3'.repeat(32)}`;
  const receipt = reviewReceipt({ operation: { operationId, type: 'registration.status.set', status: 'applied',
    payload: { registrationId: phone.registrationId, status: 'disabled' } }, deliveryTracking: 'recorded', deliveries: [
    { hostId, kind: 'policy', state: 'applied' }, { hostId: second, kind: 'policy', state: 'unknown' },
  ] });
  assert.ok(receipt.includes(`data-poll-op="${operationId}"`));
  for (const value of [operationId, hostId, second, phone.registrationId, 'Gateway 已记录', '结果未知']) {
    assert.ok(receipt.replace(/<[^>]*>/g, '').includes(value), `receipt lacks ${value}`);
  }
  assert.ok(receipt.includes(`href="/console/operations/${operationId}"`));
  assert.doesNotMatch(receipt, /<form|全部生效/);
});

test('O03 O07 Q03 overview keeps one account and one host for each readiness result', () => {
  const peer = { ...account, accountId: platformId('acc_'), username: 'peer' };
  const third = { ...account, accountId: platformId('acc_'), username: 'third' };
  const enrolled = { ...phone, approval: 'approved', overlayStatus: 'enrolled' };
  const granted = { ...access, grants: [{ ...member, registrationId: phone.registrationId }] };
  const summary = new Map([[third.accountId, { enabled: true, used: 1, limit: 3, modelCount: 2, nodeId: 'missing' }]]);
  const overview = (registration, current = view) => consoleOverview(context, [current], [registration], [], [], '', [], '',
    [account, peer, third], undefined, [{ view: current, access: granted }], [], summary);
  const split = overview({ ...enrolled, accountId: peer.accountId });
  assert.ok(!split.includes('满足前置条件') && split.includes('已用 1 / 3'));
  assert.ok(!overview(enrolled, { ...view, contact: 'offline' }).includes('满足前置条件'));
  assert.equal(overview(enrolled).match(/满足前置条件/g)?.length, 1);
  assert.ok(overview(enrolled).includes('仍需本人实测'));
});

test('O01–08 O11–18 overview scopes statistics, queue and links to real object IDs', () => {
  const host2 = `h_${'4'.repeat(32)}`;
  const pending = { ...view, contact: 'unobserved', host: { ...host, approval: 'pending', hostId: host2 } };
  const offline = { ...view, contact: 'offline', host: { ...host, hostId: `h_${'5'.repeat(32)}`, mode: null } };
  const current = { ...phone, registrationId: platformId('reg_'), approval: 'approved', overlayStatus: 'enrolled' };
  const node = { nodeId: `bn_${'1'.repeat(32)}`, approval: 'pending', status: 'enabled', displayName: '节点', runtimeVersion: '1',
    transport: 'public-wss', keyFingerprint: '1'.repeat(64), desiredRevision: 4, appliedRevision: 3, contact: 'offline' };
  const versions = [1, 1, 2].map(versionCode => ({ product: 'app', version: '1.0', versionCode }));
  const html = consoleOverview(context, [view, pending, offline], [current, phone, original], [], versions, '', [node], '', [account],
    undefined, [{ view, access }]);
  const stats = html.match(/<nav class="stats"[^>]*>(.*?)<\/nav>/s)[1];
  assert.deepEqual([...stats.matchAll(/<strong>([^<>]+)<\/strong>/g)].map(m => m[1]), ['5', '1 / 3', '1 / 3', '1']);
  for (const target of ['/console/users#create-account', '/console/relationships', '#pending-devices', '/console/devices',
    `/console/devices/${phone.registrationId}`, `/console/instances/${host2}`, `/console/bots#node-${node.nodeId}`, '/console/versions']) {
    assert.ok(html.includes(`href="${target}"`), target);
  }
  for (const text of ['待放行手机', '待绑定归属', '批准并进入向导', '批准节点', '已应用 r3 / 期望 r4',
    'App 1.0 · 构建 1 · 2 条上报', 'App 1.0 · 构建 2 · 1 条上报']) {
    assert.ok(html.includes(text), text);
  }
  assert.ok(consoleOverview(context, [], [], [], []).includes('当前没有待审核或待接入的对象'));
});

test('H04 H07 H12 H18 H29 same-name hosts, setup blockers and shared fixtures stay distinct', () => {
  const unassigned = { ...view, host: { ...host, mode: null, exclusiveOwnerAccountId: null } };
  const other = { ...view, host: { ...host, hostId: `h_${'4'.repeat(32)}`, hostKeyFingerprint: '9'.repeat(64) } };
  const render = (mode, accounts = [account]) => consoleInstance(context, unassigned, [unassigned, other], accounts, [],
    { members: [], grants: [] }, mode, { supported: false }, null);
  const missingDomain = render({});
  assert.ok(missingDomain.includes('等待 Bridge 上报物理桌面域') && !missingDomain.includes('申请共享模式'));
  for (const h of [unassigned.host, other.host]) assert.ok(missingDomain.includes(h.hostId) && missingDomain.includes(h.hostKeyFingerprint));
  const missingAccount = render({ domainId: '8'.repeat(64) }, []);
  assert.ok(missingAccount.includes('暂无已启用账号') && !missingAccount.includes('等待 Bridge 上报物理桌面域'));
  assert.ok(render({ coordinated: true }).includes('申请共享模式'));
  const rejected = { ...view, host: { ...host, approval: 'rejected' } };
  assert.ok(instance([], access, rejected).includes('重新批准'));
  assert.ok(!instance([], access, { ...rejected, host: { ...rejected.host, status: 'revoked' } }).includes('重新批准'));
  assert.ok(instance([], access, { ...view, policy: 'expired' }).includes('策略已过期'));
});

// Exercise the real Web handler, CSP, session, POST validation and SQLite ledger behind a loopback-only test origin.
async function browserFixture(t) {
  const env = fixture(t);
  const { store, control } = env;
  const web = new PlatformWeb(store, new PlatformAuth(store, () => {}, () => {}), control);
  const session = randomBytes(32).toString('base64url');
  store.transaction(at => store.db.prepare(`INSERT INTO platform_login_sessions VALUES(?,?,'web',NULL,?,NULL,1,?,?,?,?,NULL)`)
    .run(platformId('ls_'), accountId, sha256(session), at, at, at + 600000, at + 900000));
  const errors = [];
  const server = createServer(async (req, res) => {
    safeHeaders(res);
    if (req.headersDistinct.origin?.[0] === origin) req.headersDistinct.origin = [store.origin];
    req.headersDistinct.cookie = [`__Host-cetus-platform=${session}`];
    try {
      if (!await web.handle(req, res, req.url)) res.writeHead(404).end();
    } catch (error) {
      if (!error.status || error.status >= 500) errors.push(error.message);
      res.writeHead(error.status ?? 500).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const { chromium } = createRequire(new URL('../../bot-runtime/package.json', import.meta.url))('playwright-core');
  const browser = await chromium.launch(process.env.CETUS_TEST_REAL_CHROME ? { channel: 'chrome' } : {});
  t.after(async () => { await browser.close(); assert.deepEqual(errors, []); });
  const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
  page.setDefaultTimeout(12_000);
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const open = async path => {
    const res = await page.goto(origin + path);
    assert.equal(res.status(), 200, `GET ${path}`);
    await checkWidth(page);
  };
  return { ...env, page, open, origin };
}

async function checkWidth(page) {
  const extra = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(extra <= 1, `${page.url()} overflows by ${extra}px`);
}

test('O10–O15 A27 A28 overview decisions return to the reviewed phone, host and Bot node', async t => {
  const { store, control, register, page, open } = await browserFixture(t);
  const { registrationId } = register(1);
  registerHost(control, hostId, 'a'.repeat(64), 3);
  const bots = new PlatformBots(store, control);
  const nodeId = `bn_${'4'.repeat(32)}`;
  bots.registerNode({ schemaVersion: 1, nodeId, publicKey: Buffer.alloc(32, 5).toString('base64url'), displayName: '节点',
    transport: 'public-wss', endpoint: 'wss://bots.example.test/bot/v1', tlsSpkiSha256B64: null, runtimeVersion: '1.0.0' });
  await page.setViewportSize({ width: 1366, height: 900 });
  const inbox = page.locator('#pending-devices');
  const commit = async (button, id, path) => {
    await button.click();
    assert.ok((await page.locator('#confirm-impact').innerText()).includes(id));
    await page.locator('#confirm-apply').click();
    await page.waitForURL(`**${path}`);
  };
  await open('/console');
  await inbox.locator('summary', { hasText: '核对登记' }).click();
  await commit(page.getByRole('button', { name: '拒绝', exact: true }), registrationId, '/console/receipt/*#review-receipt');
  assert.equal(control.consolePhones(accountId)[0].approval, 'rejected');
  assert.equal(await inbox.locator('.inbox-row').count(), 2);
  const userPath = `/console/users/${accountId}`;
  await open(`${userPath}#tab-phones`);
  await page.locator('summary', { hasText: '管理登记' }).click();
  await commit(page.getByRole('button', { name: '重新批准' }), registrationId, `${userPath}/receipt/*#tab-phones`);
  assert.equal(control.consolePhones(accountId)[0].approval, 'approved');
  await open('/console');
  await commit(inbox.getByRole('button', { name: '批准并进入向导' }), hostId, `/console/instances/${hostId}/review/*#review-receipt`);
  await open('/console');
  assert.ok((await inbox.innerText()).includes('待绑定归属'));
  await commit(inbox.getByRole('button', { name: '批准节点' }), nodeId, `/console/bots/saved#node-${nodeId}`);
  const [node] = store.transaction(time => bots.consoleBotNodes(accountId, time));
  assert.equal(node.approval, 'approved');
  assert.ok(node.appliedRevision < node.desiredRevision);
  await page.locator('dialog.drawer[open]').waitFor();
  assert.ok((await page.locator('dialog.drawer[open]').innerText()).includes(nodeId));
});

test('P05 P13 A26 O09 at 320 and 390px replacement approval requires exact confirmation and respects lost rights', async t => {
  const { store, control, register, page, open } = await browserFixture(t);
  const prior = register(1);
  control.submit(accountId, { operationId: platformId('op_'), type: 'registration.status.set', expectedRevision: 0,
    payload: { registrationId: prior.registrationId, status: 'revoked' } });
  const changed = register(2);
  const normal = control.registerPhone(accountId, { deviceId: `d_${'9'.repeat(32)}`, publicKey: Buffer.alloc(32, 4).toString('base64url') });
  const detail = `/console/devices/${changed.registrationId}`;
  const base = `/console/users/${accountId}`;
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 850 });
    for (const path of ['/console', `${base}#tab-phones`, '/console/devices']) {
      await open(path);
      const text = await page.locator('main').innerText();
      assert.ok(text.includes(prior.deviceKeyFingerprint) && text.includes(changed.deviceKeyFingerprint), path);
    }
  }
  const find = page.locator('main input[type=search]');
  await find.fill(`tester ${changed.registrationId}`);
  assert.equal(await page.locator('tbody tr:visible').count(), 1);
  await page.getByRole('link', { name: '核对登记与指纹' }).click();
  await page.waitForURL(`**${detail}#key-review`);
  await checkWidth(page);
  const verify = page.locator('input[name=verifiedFingerprint]');
  assert.equal(await verify.evaluate(el => el.checkValidity()), false);
  const fields = await verify.evaluate(el => Object.fromEntries(new FormData(el.form)));
  const post = data => page.evaluate(async data => (await fetch('/admin/control', { method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(data).toString() })).status, data);
  assert.equal(await post(fields), 400);
  assert.equal(await post({ ...fields, verifiedFingerprint: prior.deviceKeyFingerprint }), 400);
  assert.equal(await post({ ...fields, verifiedFingerprint: changed.deviceKeyFingerprint, csrf: 'invalid' }), 403);
  const approve = page.getByRole('button', { name: '批准接入', exact: true });
  await verify.check();
  await approve.click();
  assert.ok((await page.locator('#confirm-impact').innerText()).includes(changed.registrationId));
  await page.keyboard.press('Escape');
  assert.equal(control.operation(accountId, fields.operationId), null);
  await approve.click();
  await page.locator('#confirm-apply').click();
  await page.waitForURL(`**${detail}/review/${fields.operationId}#review-receipt`);
  assert.ok((await page.locator('#review-receipt').innerText()).includes(fields.operationId));
  assert.equal(control.operation(accountId, fields.operationId).status, 'applied');
  for (const action of ['review', 'receipt']) {
    const path = `/console/devices/${normal.registrationId}/${action}/${fields.operationId}`;
    assert.equal(await page.evaluate(async url => (await fetch(url)).status, path), 404);
  }
  await open('/console/devices');
  assert.equal(await find.inputValue(), `tester ${changed.registrationId}`);
  await find.fill(normal.registrationId);
  await page.locator('main summary', { hasText: '核对登记' }).click();
  assert.ok((await page.locator('dialog.drawer[open]').innerText()).includes(normal.registrationId));
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('main summary:focus').count());
  await open(`${base}#tab-phones`);
  await page.locator('main summary:visible', { hasText: '核对登记' }).click();
  await page.locator('dialog.drawer[open]').getByRole('button', { name: '批准接入' }).click();
  await page.locator('#confirm-apply').click();
  await page.waitForURL(`**${base}/receipt/*#tab-phones`);
  assert.equal(control.consolePhones(accountId).find(p => p.registrationId === normal.registrationId).approval, 'approved');
  store.transaction(() => store.db.prepare("UPDATE platform_users SET role='user' WHERE account_id=?").run(accountId));
  assert.equal(await post({ ...fields, operationId: platformId('op_'), approval: 'no', expectedRevision: 1 }), 403);
  assert.equal(await page.evaluate(async () => (await fetch('/console/instances')).status), 403);
});

test('H03 H06 H11 H13 H14 H15 H16 H23 H26 wizard continues only the confirmed claim, then grants one phone', async t => {
  const { control, register, page, open } = await browserFixture(t);
  const registration = register(1);
  const other = control.registerPhone(accountId, { deviceId: `d_${'8'.repeat(32)}`, publicKey: Buffer.alloc(32, 8).toString('base64url') });
  const domainId = 'b'.repeat(64);
  const base = `/console/instances/${hostId}`;
  const activate = type => page.locator(`form:has(input[name=type][value="${type}"])`).first();
  const run = async (form, path) => {
    const id = await form.locator('input[name=operationId]').inputValue();
    await form.locator('button[type=submit]').click();
    if (await form.locator('select[name=accountId]').count()) {
      const impact = await page.locator('#confirm-impact').innerText();
      assert.ok(impact.includes(accountId) && impact.includes(domainId) && impact.includes(hostId));
    }
    await page.locator('#confirm-apply').click();
    await page.waitForURL(`**${base}/${path}/${id}#*`);
    return id;
  };
  const ack = () => acknowledge(control, hostId);
  registerHost(control, hostId, domainId, 7);
  await page.setViewportSize({ width: 320, height: 800 });
  await open('/console/instances');
  await page.getByRole('link', { name: '接入向导', exact: true }).click();
  await run(activate('instance.approval.set'), 'review');
  await checkWidth(page);
  const claim = activate('fixed-owner.claim');
  await claim.locator('select').selectOption(accountId);
  assert.equal(await claim.evaluate(form => form.checkValidity()), false);
  await claim.locator('input[name=consent]').check();
  const id = await run(claim, 'receipt');
  assert.equal(await page.locator('[data-poll-op]').getAttribute('data-poll-op'), id);
  assert.equal(await activate('instance.member.set').count(), 0);
  assert.equal(ack().operationId, id);
  await page.waitForURL(url => url.pathname.startsWith(`${base}/receipt/`) && !url.pathname.endsWith(id));
  const memberOp = control.consoleOperations(accountId).filter(op => op.type === 'instance.member.set');
  assert.equal(memberOp.length, 1);
  assert.equal(memberOp[0].status, 'pending_sync');
  assert.equal(await activate('instance.phone-grant.set').count(), 0);
  await open(`${base}#auto-member`);
  assert.equal(await page.locator('[data-poll-op]').getAttribute('data-poll-op'), memberOp[0].operationId);
  assert.equal(ack().operationId, memberOp[0].operationId);
  await open(base);
  const approve = page.locator(`form:has(input[name=target][value="${registration.registrationId}"])`).first();
  await run(approve, 'receipt');
  assert.equal(control.poll(hostId).phoneBindings.length, 0);
  await run(activate('instance.phone-grant.set'), 'receipt');
  assert.equal(ack().snapshot.phoneGrants.length, 1);
  await open(base);
  const bindings = control.poll(hostId).phoneBindings;
  assert.deepEqual(bindings.map(b => b.registrationId), [registration.registrationId]);
  const content = await page.locator('main').innerText();
  assert.ok(content.includes('尚未入网') && content.includes('实测') && content.includes(other.registrationId));
  assert.ok(!content.includes('可直接连接'));
  await page.setViewportSize({ width: 390, height: 850 });
  for (const path of [`${base}/members`, `${base}/operations`, '/console/operations', `/console/operations/${id}`]) await open(path);
});

function connectTwoHosts({ control, register }) {
  const { registrationId } = register(1);
  const submit = (type, payload, expectedRevision) => control.submit(accountId, { type, payload, expectedRevision, operationId: platformId('op_') });
  submit('registration.approval.set', { registrationId, approved: true }, 0);
  const second = `h_${'3'.repeat(32)}`;
  const ids = [hostId, second];
  for (const [index, hostId] of ids.entries()) {
    const domainId = String(index + 1).repeat(64);
    registerHost(control, hostId, domainId, index + 5);
    submit('instance.approval.set', { hostId, approved: true }, 0);
    control.claimFixedOwner(accountId, { hostId, domainId, ownerAccountId: accountId, operationId: platformId('op_'),
      expectedRevision: 1, consent: 'all-existing-history-and-future-desktop-business' });
    acknowledge(control, hostId);
    submit('instance.member.set', { hostId, accountId, status: 'enabled' }, 2);
    acknowledge(control, hostId);
    submit('instance.phone-grant.set', { hostId, accountId, registrationId, deviceId, status: 'enabled' }, 3);
    acknowledge(control, hostId);
  }
  return { registrationId, second, submit };
}

test('A29–31 A35–38 P20–22 P27–29 H08–10 H20–25 restrictions affect exactly the reviewed scope', t => {
  const env = fixture(t);
  const { control, store } = env;
  const { registrationId, second, submit } = connectTwoHosts(env);
  const status = () => store.transaction(at => control.consoleHosts(accountId, at, true).map(view => ({ view,
    access: control.consoleHostAccess(accountId, view, true) })));
  const current = () => status().map(entry => entry.access.grants[0].current);
  const update = (type, status) => {
    const { host } = control.consoleHosts(accountId, Date.now(), true)[0];
    const payload = { hostId, status };
    if (type !== 'instance.status.set') payload.accountId = accountId;
    if (type === 'instance.phone-grant.set') Object.assign(payload, { registrationId, deviceId });
    submit(type, payload, host.desiredRevision);
    acknowledge(control, hostId);
  };
  assert.deepEqual(current(), [true, true]);
  const phones = control.consolePhones(accountId);
  const accountTab = accountHostsTab(context, account, status(), phones);
  assert.ok(accountTab.includes(hostId) && accountTab.includes(second) && accountTab.includes('暂停手机授权'));
  assert.ok(accountTab.includes('1 条手机授权') && accountTab.includes('本人在 App 重授'));
  for (const type of ['instance.phone-grant.set', 'instance.member.set', 'instance.status.set']) {
    for (const status of type === 'instance.status.set' ? ['disabled'] : ['disabled', 'revoked']) {
      update(type, status);
      assert.deepEqual(current(), [false, true]);
      assert.equal(control.consolePhones(accountId)[0].status, 'enabled');
      update(type, 'enabled');
      assert.deepEqual(current(), [true, true]);
    }
  }
  const pause = submit('registration.status.set', { registrationId, status: 'disabled' }, 1);
  assert.deepEqual(current(), [false, false]);
  assert.equal(control.consoleOperation(accountId, pause.operationId, Date.now()).deliveries.length, 2);
  assert.throws(() => submit('registration.status.set', { registrationId, status: 'enabled' }, 2), { code: 'revision/conflict' });
  for (const id of [hostId, second]) acknowledge(control, id);
  submit('registration.status.set', { registrationId, status: 'enabled' }, 2);
  for (const id of [hostId, second]) acknowledge(control, id);
  assert.deepEqual(current(), [true, true]);
  update('instance.status.set', 'revoked');
  assert.deepEqual(current(), [false, true]);
  assert.throws(() => update('instance.status.set', 'enabled'), { code: 'permission/denied' });
  submit('registration.status.set', { registrationId, status: 'revoked' }, 3);
  const replacement = env.register(3);
  assert.notEqual(replacement.registrationId, registrationId);
  assert.equal(replacement.approval, 'pending');
  assert.ok(status().every(({ access }) => access.grants.every(g => g.registrationId !== replacement.registrationId)));
});

test('O23 J04–J07 two-host receipts keep the original number through unknown, network timeout and 403', async t => {
  const env = await browserFixture(t);
  const { control, store, page, open } = env;
  const { registrationId, second, submit } = connectTwoHosts(env);
  const { operationId } = submit('registration.status.set', { registrationId, status: 'disabled' }, 1);
  const first = acknowledge(control, hostId);
  const pending = acknowledge(control, second, 'unknown');
  const receipt = `/console/devices/${registrationId}/receipt/${operationId}`;
  const requestPath = `**/operations/${operationId}/receipt`;
  const posts = [];
  page.on('request', req => { if (req.method() === 'POST') posts.push(req.url()); });
  await open(receipt);
  const line = page.locator('[data-poll-status]');
  await line.filter({ hasText: '结果未知' }).waitFor();
  const state = await page.locator('#review-receipt').innerText();
  assert.ok(state.includes(hostId) && state.includes(second) && state.includes(operationId) && state.includes('待核实 1 条'));
  await page.getByRole('link', { name: '按原号重新查询' }).click();
  assert.ok((await page.locator('article').first().textContent()).includes(first.operationId));
  assert.ok((await page.locator('article').last().textContent()).includes(pending.operationId));
  assert.match(await page.locator('article').last().textContent(), /Bridge 临时确认/);
  await page.addInitScript(() => {
    const schedule = window.setTimeout;
    window.setTimeout = (fn, ms, ...args) => schedule(fn, ms === 1500 ? 10 : ms, ...args);
  });
  await page.route(requestPath, route => route.abort('internetdisconnected'));
  await open(receipt);
  await line.filter({ hasText: '避免重复提交' }).waitFor();
  assert.ok((await page.locator('#review-receipt').innerText()).includes(operationId));
  await page.unroute(requestPath);
  await page.route(requestPath, async route => {
    store.transaction(() => store.db.prepare("UPDATE platform_users SET role='user' WHERE account_id=?").run(accountId));
    await route.continue();
  });
  await open(receipt);
  await page.getByRole('alert').filter({ hasText: '权限已失效' }).waitFor();
  assert.equal(await page.locator('form, #review-receipt, main').count(), 0);
  assert.deepEqual(posts, []);
});
