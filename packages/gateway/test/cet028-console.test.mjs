import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { platformId } from '../src/platform-common.ts';
import { safeHeaders } from '../src/platform-http-wire.ts';
import { platformServices } from '../src/platform-server.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { PlatformWeb, platformWebSession } from '../src/platform-web.ts';

const origin = 'https://console.example.test';
const password = 'only used locally';
async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cetus-console-'));
  const store = new PlatformStore({ origin, initialize: true, dbPath: join(dir, 'test.sqlite'), witnessPath: join(dir, 'witness.sqlite') });
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const { control, auth, bots } = platformServices(store);
  const web = new PlatformWeb(store, auth, control, undefined, undefined, undefined, bots);
  const activate = async issue => {
    await auth.completeCredential(issue.token, password, 'fixture', 'activate');
    return auth.openWeb(await auth.authenticate(issue.account.username, password, 'fixture'));
  };
  const admin = await activate(auth.bootstrap('admin.one', '同名'));
  const invite = username => auth.createAccount(admin.principal, { username, displayName: '同名', role: 'user', requestId: platformId('op_') });
  async function call(path, form, login = admin) {
    const cookie = `__Host-cetus-platform=${login.accessToken}`;
    const headersDistinct = { cookie: [cookie], origin: [origin], 'content-type': ['application/x-www-form-urlencoded'] };
    const csrf = platformWebSession({ headersDistinct }).csrf;
    const req = Readable.from(form ? [Buffer.from(new URLSearchParams({ csrf, ...form }).toString())] : []);
    Object.assign(req, { headersDistinct, method: form ? 'POST' : 'GET' });
    const headers = {};
    const res = { headers, setHeader: (k, v) => { headers[k] = v; }, hasHeader: k => k in headers, getHeader: k => headers[k],
      writeHead(status, extras) { this.status = status; Object.assign(headers, extras); }, end(body) { this.body = body; } };
    safeHeaders(res);
    assert(await web.handle(req, res, path));
    return res;
  }
  return { admin, invite, activate, call, auth, control, db: store.db };
}

test('A18–21 disabled invitations cannot promise activation, restore an old code or replay an applied change', async t => {
  const { call, invite, activate, auth, admin } = await fixture(t);
  for (const invited of [true, false]) {
    const issue = invite(invited ? 'waiting.user' : 'active.user');
    if (!invited) await activate(issue);
    const target = issue.account.accountId;
    const path = `/console/users/${target}`;
    const revision = () => auth.listAccounts(admin.principal).find(a => a.accountId === target).accountRevision;
    const change = { type: 'user.status.set', operationId: platformId('op_'), expectedRevision: revision(), target, status: 'disabled', returnTo: path };
    assert.equal((await call('/admin/control', change)).status, 303);
    assert.equal((await call('/admin/control', change)).status, 303);
    assert.equal(revision(), change.expectedRevision + 1);
    const html = (await call(path)).body;
    const restore = { ...change, operationId: platformId('op_'), expectedRevision: revision(), status: 'active' };
    if (invited) {
      assert.ok(html.includes('停用前尚未激活') && !html.includes('name="status"'));
      assert.equal((await call('/admin/control', restore)).status, 409);
      await assert.rejects(activate(issue));
      assert.throws(() => auth.reinvite(admin.principal, target, platformId('op_')));
    } else {
      assert.ok(html.includes('name="status"'));
      assert.equal((await call('/admin/control', restore)).status, 303);
      assert.equal((await call('/admin/control', { ...change, operationId: platformId('op_') })).status, 409);
    }
  }
});

test('M06 pins the current browser beyond 100 logins and keeps personal navigation separate', async t => {
  const { db, call, activate, invite } = await fixture(t);
  const user = await activate(invite('member.one'));
  const { account, loginSessionId } = user.principal;
  const insert = db.prepare(`INSERT INTO platform_login_sessions (login_session_id,account_id,client_type,
    access_token_hash,rotation,created_at,last_active_at,access_expires_at,absolute_expires_at)
    VALUES (?,?,'web',?,1,?,?,?,?)`);
  const start = Date.now() + 100;
  for (let i = 0; i < 100; i++) insert.run(platformId('ls_'), account.accountId, randomBytes(32).toString('hex'), start+i, start+i, start+60_000, start+120_000);
  db.prepare(`UPDATE platform_login_sessions SET access_expires_at=0 WHERE created_at=?`).run(start);
  db.prepare(`UPDATE platform_login_sessions SET access_expires_at=0,absolute_expires_at=0 WHERE created_at=?`).run(start+1);
  db.prepare(`UPDATE platform_login_sessions SET revoked_at=? WHERE created_at=?`).run(start+2, start+2);
  const html = (await call('/me', undefined, user)).body;
  assert.ok(html.includes('当前浏览器') && html.includes(loginSessionId) && html.includes('最近 100 条'));
  assert.equal((html.match(/<code>ls_/g) ?? []).length, 101);
  for (const status of ['访问已到期', '已到期', '已撤销', '有效']) assert.ok(html.includes(`>${status}</td>`), status);
  for (const path of ['/api/v1/me', '/api/v1/me/registrations', '/api/v1/me/instances']) {
    const data = JSON.parse((await call(path, undefined, user)).body);
    if (path === '/api/v1/me') assert.equal(data.account.accountId, account.accountId);
    else assert.deepEqual(data, []);
  }
  assert.doesNotMatch(html, /href="\/console/);
  await assert.rejects(call('/console/users', undefined, user), { code: 'permission/denied' });
});

test('J05 receipt reads keep unresolved deliveries separate from the main status and deny ordinary users', async t => {
  const { call, control, activate, invite } = await fixture(t);
  const user = await activate(invite('member.one'));
  const operationId = platformId('op_');
  const path = `/api/v1/admin/operations/${operationId}/receipt`;
  control.consoleOperation = () => ({ operation: { operationId, status: 'applied' }, deliveryTracking: 'recorded',
    deliveries: [{ state: 'applied' }, { state: 'unknown', raw: 'not public' }] });
  await assert.rejects(call(path, undefined, user), { code: 'permission/denied' });
  const result = JSON.parse((await call(path)).body);
  assert.deepEqual(result, { operationId, status: 'applied', tracking: 'recorded', deliveries: ['applied', 'unknown'] });
});

test('L13–19 A03 A15 keyboard navigation, cancel, focus, large type and role-specific search', async t => {
  const { call, admin } = await fixture(t);
  const { chromium } = createRequire(new URL('../../bot-runtime/package.json', import.meta.url))('playwright-core');
  const browser = await chromium.launch(process.env.CETUS_TEST_REAL_CHROME ? { channel: 'chrome' } : {});
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, offline: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(3500);
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || url.pathname.startsWith('/assets/')) return route.abort();
    assert.equal(route.request().method(), 'GET');
    const { status, headers, body } = await call(url.pathname);
    await route.fulfill({ status, headers, body });
  });
  await page.goto(origin + '/console/users');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#main:focus').count(), 1);
  await page.locator('#console-nav-open').tap();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#console-nav-open:focus').count(), 1);
  await page.keyboard.press('/');
  const jump = page.getByRole('dialog', { name: '快速前往' });
  await jump.getByRole('searchbox').fill('账号与配额');
  assert.equal(await jump.getByRole('link').count(), 1);
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: '创建账号', exact: true }).click();
  await page.locator('#new-account-username:focus').waitFor();
  await page.keyboard.press('Escape');
  await page.goto(`${origin}/console/users/${admin.principal.account.accountId}#tab-phones`);
  const tab = page.locator('[data-tab-target=phones]');
  await tab.press('ArrowRight');
  const next = page.locator('[data-tab-target=hosts]');
  assert.equal(await next.evaluate(el => el === document.activeElement), true);
  await next.press('Enter');
  const panel = page.getByRole('tabpanel');
  assert.equal(await panel.getAttribute('id'), await next.getAttribute('aria-controls'));
  assert.equal(await panel.getAttribute('aria-labelledby'), await next.getAttribute('id'));
  await page.locator('[data-tab-target=profile]').click();
  await page.locator('select[name=role]').selectOption('user');
  await page.getByRole('button', { name: '保存角色' }).click();
  await page.getByRole('dialog').getByText(/admin\.one/).waitFor();
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 320, height: 720 });
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  assert.deepEqual(errors, []);
});

test('A04–08 A16–17 A21–24 issue and recover only the original account, reject stale changes, retain a last admin', async t => {
  const { call, admin, auth, activate } = await fixture(t);
  const url = '/admin/users/create';
  const create = { username: 'member.two', role: 'user', displayName: '同名', requestId: platformId('op_') };
  const first = (await call(url, create)).body;
  const extract = html => html.match(/class="secret-code-row"><code>([^<]+)<\/code>/)?.[1];
  const code = extract(first);
  assert.equal(code.length, 43);
  const target = auth.listAccounts(admin.principal).find(a => a.username === create.username);
  const path = `/console/users/${target.accountId}`;
  assert.ok(first.includes(`href="${path}"`) && first.includes('href="/activate"') && first.includes('已关联资产'));
  assert.ok(!first.includes(`/activate?`) && !first.includes(`/activate#${code}`));
  const replay = (await call(url, create)).body;
  assert.ok(replay.includes('已处理') && !replay.includes(code) && !extract(replay));
  await assert.rejects(call(url, { ...create, role: 'admin' }), { code: 'operation/conflict' });
  const reissue = '/admin/users/' + target.accountId;
  const next = extract((await call(reissue + '/reinvite', { requestId: platformId('op_') })).body);
  assert.ok(next && next !== code);
  await assert.rejects(activate({ token: code, account: target }));
  const member = await activate({ token: next, account: target });
  const revision = () => auth.listAccounts(admin.principal).find(a => a.accountId === target.accountId).accountRevision;
  const make = role => ({ type: 'user.role.set', target: target.accountId, role, expectedRevision: revision(), returnTo: path, operationId: platformId('op_') });
  const promote = make('admin');
  const crossed = await call('/admin/control', { ...promote, returnTo: `/console/users/${admin.principal.account.accountId}` });
  assert.equal(crossed.status, 400);
  assert.equal(revision(), promote.expectedRevision);
  const receipt = await call('/admin/control', promote);
  assert.equal(receipt.headers.Location, `${path}/receipt/${promote.operationId}#review-receipt`);
  assert.equal((await call('/me', undefined, member)).status, 303);
  const result = (await call(receipt.headers.Location.split('#')[0])).body;
  assert.ok(result.includes(promote.operationId) && result.includes('/console/audit/'));
  await assert.rejects(call(`/console/users/${admin.principal.account.accountId}/receipt/${promote.operationId}`), { code: 'resource/not-found' });
  await assert.rejects(call(`/console/relationships/${target.accountId}/${promote.operationId}`), { code: 'resource/not-found' });
  const stale = { ...promote, role: 'user', operationId: platformId('op_') };
  const conflict = await call('/admin/control', stale);
  assert.equal(conflict.status, 409);
  assert.ok(conflict.body.includes(stale.operationId) && conflict.body.includes(`href="${path}"`));
  const elevated = auth.openWeb(await auth.authenticate(create.username, password, 'fixture'));
  assert.equal((await call('/console/users', undefined, elevated)).status, 200);
  assert.equal((await call('/admin/control', make('user'))).status, 303);
  assert.equal((await call('/console/users', undefined, elevated)).status, 303);
  const sole = await call('/admin/control', { ...make('user'), target: admin.principal.account.accountId,
    returnTo: '/console/users/' + admin.principal.account.accountId, expectedRevision: admin.principal.account.accountRevision });
  assert.ok(sole.body.includes('至少一名有效管理员'));
  const reset = () => call(reissue + '/reset', { requestId: platformId('op_') });
  const a = extract((await reset()).body), b = await reset();
  assert.ok(b.body.includes('href="/reset"') && !b.body.includes(a));
  await assert.rejects(auth.completeCredential(a, 'new password', 'fixture', 'password-reset'));
  await auth.completeCredential(extract(b.body), 'new password', 'fixture', 'password-reset');
  await assert.rejects(auth.completeCredential(extract(b.body), 'invalid retry', 'fixture', 'password-reset'));
});

test('A01–15 L14–20 M01–03 filter, deep links, clipboard fallback, no script and blocked storage', async t => {
  const { call, invite, activate, admin } = await fixture(t);
  const member = await activate(invite('member.three'));
  const { account } = member.principal;
  for (let i = 0; i < 24; i++) invite('member.' + i);
  const { chromium } = createRequire(new URL('../../bot-runtime/package.json', import.meta.url))('playwright-core');
  const browser = await chromium.launch(process.env.CETUS_TEST_REAL_CHROME ? { channel: 'chrome' } : {});
  t.after(() => browser.close());
  const errors = [];
  async function open(login, options = {}) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, offline: true, timezoneId: 'Europe/London', ...options });
    page.setDefaultTimeout(8000);
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin || req.resourceType() !== 'document') return route.abort();
      const form = req.method() === 'POST' ? Object.fromEntries(new URLSearchParams(req.postData())) : undefined;
      const { status, headers, body } = await call(url.pathname, form, login);
      await route.fulfill({ status, headers, body });
    });
    return page;
  }
  const path = '/console/users/' + account.accountId;
  const page = await open(admin);
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.testCopy = value; } } }));
  await page.goto(origin + '/console/users');
  const search = page.getByRole('searchbox', { name: '查找账号' });
  assert.equal(await page.locator('tbody tr:visible').count(), 25);
  await page.getByText('下一页', { exact: true }).click();
  assert.equal(await page.locator('tbody tr:visible').count(), 1);
  await search.fill('同名 MEMBER.THREE');
  assert.equal(await page.locator('tbody tr:visible').count(), 1);
  await page.getByRole('link', { name: '重命名 同名' }).click();
  await page.waitForURL(`**${path}#name-editor`);
  await page.locator('dialog[open] input[name=displayName]:focus').waitFor();
  const change = page.getByRole('dialog');
  assert.ok((await change.innerText()).includes(account.accountId));
  const input = change.locator('input[name=displayName]');
  for (const value of [' ', '甲'.repeat(81)]) {
    await input.fill(value);
    assert.equal(await input.evaluate(i => i.checkValidity()), false);
  }
  await input.fill('林海 ❄');
  await change.getByRole('button', { name: '保存显示名称' }).click();
  await page.waitForURL(`**${path}#name-saved`);
  assert.ok((await page.locator('.entity-hero').innerText()).includes('林海 ❄'));
  assert.equal((await call('/me', undefined, member)).status, 200);
  const links = page.locator('.entity-hero');
  for (const [name, suffix] of [['拓扑视图', 'relationships'], ['查看审计', 'audit']]) {
    assert.equal(await links.getByRole('link', { name }).getAttribute('href'), `/console/${suffix}/${account.accountId}`);
  }
  await links.getByRole('button', { name: '复制 ID' }).click();
  assert.equal(await page.evaluate(() => window.testCopy), account.accountId);
  await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(Error()); });
  await links.getByRole('button', { name: '复制 ID' }).click();
  await page.getByText('复制失败，请手动选中复制').waitFor();
  await page.getByText(/技术元数据/).click();
  const time = page.locator('[data-tab-panel=profile] time').first();
  await time.tap();
  assert.match(await time.innerText(), /Europe\/London.*Z/);
  for (const tab of ['phones','hosts','resources','bots','profile','personal-bots']) {
    await page.goto(origin + path + '#' + (tab === 'personal-bots' ? tab : 'tab-' + tab));
    const target = tab === 'personal-bots' ? 'bots' : tab;
    await page.locator(`[data-tab-target=${target}][aria-selected=true]`).waitFor();
    assert.equal(await page.getByRole('tabpanel').count(), 1);
  }
  await page.locator('#console-nav-open').tap();
  await page.locator('#console-nav-drawer .person-link').tap();
  await page.waitForURL('**/me');
  assert.ok((await page.locator('main').innerText()).includes(admin.principal.account.accountId));
  const plain = await open(admin, { javaScriptEnabled: false });
  await plain.goto(origin + path);
  assert.ok(await plain.locator('.sidebar a[href="/console/users"]').isVisible());
  assert.equal(await plain.locator('[data-tab-panel]:visible').count(), 5);
  assert.ok(await plain.locator('form:has(select[name=role]) input[type=checkbox][required]').isVisible());
  const user = await open(member);
  await user.addInitScript(() => {
    for (const name of ['sessionStorage', 'localStorage']) Object.defineProperty(window, name, { get() { throw Error('denied'); } });
  });
  await user.goto(origin + '/');
  assert.equal(await user.locator('a[href^="/console"]').count(), 0);
  await user.locator('#console-theme-toggle').tap();
  assert.equal(await user.locator('html').getAttribute('data-theme'), 'dark');
  await user.locator('#console-font-toggle').tap();
  assert.equal(await user.evaluate(() => getComputedStyle(document.documentElement).fontSize), '20px');
  await user.keyboard.press('/');
  await user.getByRole('searchbox').fill('审计');
  assert.equal(await user.getByRole('dialog').getByRole('link').count(), 0);
  await user.keyboard.press('Escape');
  const passwordAction = user.locator('#change-password summary');
  await passwordAction.tap();
  await user.locator('#current-password').fill('not-real');
  await user.keyboard.press('Escape');
  await passwordAction.tap();
  assert.equal(await user.locator('#current-password').inputValue(), '');
  await page.goto(origin + '/console/users');
  assert.equal(await search.inputValue(), '同名 MEMBER.THREE');
  await page.getByRole('link', { name: '创建账号', exact: true }).click();
  const username = page.locator('#new-account-username');
  for (const value of ['ab', 'X Y', '-bad']) {
    await username.fill(value);
    assert.equal(await username.evaluate(i => i.checkValidity()), false);
  }
  await username.fill('temporary.admin');
  await page.locator('#new-account-name').fill('同名');
  await page.locator('#new-account-role').selectOption('admin');
  const submit = page.getByRole('button', { name: '创建账号并签发激活码' });
  await submit.click();
  assert.match(await page.locator('#confirm-impact').innerText(), /temporary\.admin.*全站/);
  await page.keyboard.press('Escape');
  assert.equal(page.url(), origin + '/console/users');
  await submit.click();
  await page.locator('#confirm-apply').click();
  const oneTime = page.locator('.secret-code-row');
  await oneTime.getByRole('button').click();
  assert.equal(await oneTime.evaluate(row => row.querySelector('code').textContent === window.testCopy && window.testCopy.length === 43), true);
  await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(Error()); });
  await oneTime.getByRole('button').click();
  await page.getByText('复制失败，请手动选中复制').waitFor();
  await page.locator('.secret-box time').tap();
  assert.match(await page.locator('.secret-box time').innerText(), /Europe\/London.*Z/);
  await page.getByRole('link', { name: /打开该账号配置权限/ }).click();
  await page.locator('.entity-hero').filter({ hasText: 'temporary.admin' }).waitFor();
  assert.equal(await oneTime.count(), 0);
  for (const path of ['/activate', '/reset']) {
    await user.goto(origin + path);
    await user.locator('#credential-token').fill('test-only');
    await user.locator('#credential-password').fill('test-only');
    await user.getByRole('link', { name: '返回登录' }).click();
    await user.waitForURL('**/login');
    await user.goBack();
    assert.equal(await user.locator('#credential-token').inputValue(), '');
    assert.equal(await user.locator('#credential-password').inputValue(), '');
  }
  assert.deepEqual(errors, []);
});
