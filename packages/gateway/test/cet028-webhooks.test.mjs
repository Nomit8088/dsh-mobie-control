import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { after, before, test } from 'node:test';
import { BOT_GROUP_PUSH_KINDS, BOT_WEBHOOK_KINDS, PUSH_KINDS, WEBHOOK_CHANNELS, platformCanonicalJson } from '@dsh-mobile/protocol';
import { PlatformAuth } from '../lib/platform-auth.js';
import { PlatformHttpError, platformId } from '../lib/platform-common.js';
import { handleConsoleBrandAsset } from '../lib/platform-console-brand.js';
import { safeHeaders } from '../lib/platform-http-wire.js';
import { PlatformStore } from '../lib/platform-store.js';
import { PlatformWeb } from '../lib/platform-web.js';
import { PlatformWebhook, effectiveWebhookEvents, webhookPushEnabledFromEnv } from '../lib/platform-webhook.js';
import { evaluateWebhookResponse } from '../lib/platform-webhook-format.js';

const { chromium } = createRequire(new URL('../../bot-runtime/package.json', import.meta.url))('playwright-core');
const origin = 'https://console.example.test';
const list = '/me/webhooks';
const api = '/api/v1/me/webhooks';
const hosts = ['工作站', '笔记本', '工作站'].map((displayName, i) => ({ hostId: `h_${String(i + 1).repeat(32)}`, displayName }));
const ids = hosts.map(h => h.hostId);
const config = {
  schemaVersion: 1, webhookId: null, channel: 'feishu', name: '值班', enabled: true,
  url: 'https://receiver.example.com/hook/fake-target-1234?key=private-query', secret: 'private-token', clearSecret: false,
  hostIds: ids.slice(0, 2), kinds: ['approval/request', 'question/request'],
  includeBots: true, botKinds: ['bot/confirm-request'], includeGroups: true, groupKinds: ['bot/group-mention'],
  whenOfflineOnly: true, cooldownSeconds: 60,
};
let browser;
before(async () => { browser = await chromium.launch({ args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'] }); });
after(async () => { await browser?.close(); });

// Exercise the same-origin cookie, CSRF, CSP, form parser and SQLite transactions without opening a listener.
async function fixture(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cetus-wh-console-'));
  const initial = Date.now();
  const state = { now: initial, hosts: [...hosts], requests: [], errors: [], sent: [] };
  const store = new PlatformStore({ dbPath: join(root, 'test.sqlite'), witnessPath: join(root, 'witness.sqlite'),
    initialize: true, origin, clock: { wall: () => state.now, monotonic: () => state.now - initial } });
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block', ...options });
  t.after(async () => {
    await context.close();
    store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    assert.deepEqual(state.errors, []);
  });
  const auth = new PlatformAuth(store, () => {}, () => {});
  const login = async issue => {
    const password = platformId('pw_');
    await auth.completeCredential(issue.token, password, 'test', 'activate');
    if (issue.account.username === 'lihua') state.phone = async fingerprint =>
      auth.openApp(await auth.authenticate(issue.account.username, password, 'test'), fingerprint).principal;
    return auth.openWeb(await auth.authenticate(issue.account.username, password, 'test'));
  };
  const admin = await login(auth.bootstrap('admin', '管理员'));
  const user = await login(auth.createAccount(admin.principal, { username: 'lihua', displayName: '李华', role: 'user', requestId: platformId('op_') }));
  const { accountId } = user.principal.account;
  const control = {
    instances: id => id === accountId ? state.hosts : [],
    consoleHosts: id => control.instances(id).map(host => ({ host, displayName: host.displayName })),
    webhookAccountEligibility: (hostId, id) => id === accountId && state.hosts.some(h => h.hostId === hostId) && hostId !== state.revoked
      ? { policyRevision: 1, accountEpoch: 1, membershipEpoch: 1, hostEpoch: 1, expiresAt: state.now + 60_000 } : null,
    hostDisplayName: id => hosts.find(h => h.hostId === id).displayName,
  };
  const transport = { async send(req) { state.sent.push(req); await state.hold; return state.reply ?? { ok: true, status: 200, body: '{"code":0}' }; } };
  const hooks = new PlatformWebhook(store, control, { transport, hasOnlineAppStream: () => state.online });
  const web = new PlatformWeb(store, auth, control, undefined, undefined, hooks, {});
  const disabled = new PlatformWeb(store, auth, control, undefined, undefined, new PlatformWebhook(store, control, { enabled: false, transport }), {});
  const actAs = session => context.addCookies([{ name: '__Host-cetus-platform', value: session.accessToken, url: origin, secure: true, httpOnly: true }]);
  await actAs(user);
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => state.errors.push(error.message));
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    try {
      assert.equal(url.origin, origin);
      const body = request.postDataBuffer();
      const req = Readable.from(body ? [body] : []);
      req.method = request.method();
      req.headersDistinct = Object.fromEntries(Object.entries(await request.allHeaders()).map(([k, v]) => [k, [v]]));
      const headers = {};
      const res = { hasHeader: k => k in headers, getHeader: k => headers[k], setHeader: (k, v) => { headers[k] = v; },
        writeHead(status, extra) { this.status = status; Object.assign(headers, extra); }, end(value) { this.body = value; } };
      safeHeaders(res);
      try {
        assert(await handleConsoleBrandAsset(req, res, url.pathname) || await (state.off ? disabled : web).handle(req, res, url.pathname));
      } catch (error) {
        if (!(error instanceof PlatformHttpError)) throw error;
        res.writeHead(error.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: error.code }));
      }
      if (typeof res.body === 'string') assert(!/private-token|fake-target-1234|private-query|new-secret|other-secret/.test(res.body), 'raw credential leaked');
      if (body && url.pathname.startsWith(list)) state.requests.push({ action: url.pathname, body: body.toString(), status: res.status });
      if (state.drop?.(url.pathname, res)) return route.abort();
      await route.fulfill({ status: res.status, headers, body: res.body });
    } catch (error) { state.errors.push(error.message); await route.abort(); }
  });
  const visit = (path = list) => page.goto(origin + path);
  const read = () => page.evaluate(async path => (await (await fetch(path)).json()).webhooks, api);
  const post = (data, path = api) => page.evaluate(async ({ path, body }) => {
    const response = await fetch(path, { method: 'POST', body, headers: {
      'Content-Type': 'application/json', 'X-CSRF-Token': document.querySelector('[name=csrf]').value } });
    return { status: response.status, ...(await response.json()) };
  }, { path, body: platformCanonicalJson(data) });
  const row = id => store.db.prepare(`SELECT host_ids,kinds,include_bots,bot_kinds,include_groups,group_kinds,
    when_offline_only,cooldown_seconds,enabled,channel,url,secret FROM platform_push_webhooks WHERE webhook_id=?`).get(id);
  const eligible = () => ids.map(id => hooks.accountRecipients(id, 'approval/request', state.now).length);
  const replay = (body, action = `${list}/save`, accept = 'application/json') => page.evaluate(async args => {
    const response = await fetch(args.action, { method: 'POST', headers: {
      'Content-Type': 'application/x-www-form-urlencoded', Accept: args.accept }, body: args.body, redirect: 'manual' });
    return response.status;
  }, { body, action, accept });
  const serialize = selector => page.locator(selector).evaluate(form => new URLSearchParams(new FormData(form)).toString());
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const preview = async () => { await click('核对变更'); await page.locator('#wh-review:visible').waitFor(); };
  const save = async () => {
    await click('保存配置');
    await page.locator('#webhook-result, [data-wh-error]:visible').first().waitFor();
    assert.equal(await page.locator('#webhook-result[role=status]').count(), 1,
      [page.url(), ...await page.locator('[role=alert]:visible').allTextContents(), ...state.requests.map(r => r.status)].join(' '));
  };
  return Object.assign(state, { page, visit, actAs, admin, user, store, hooks, accountId, read, post, replay, serialize, row, eligible, click, preview, save });
}

test('Webhook W14 · six channels preserve two of three hosts, filters and credentials on rename at desktop and mobile widths', async t => {
  const { visit, page, post, read, row, eligible, preview, save, sent } = await fixture(t, { hasTouch: true });
  await visit(`${list}/new`);
  let webhookId = null;
  for (const width of [1440, 390]) for (const channel of WEBHOOK_CHANNELS) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    const seeded = await post({ ...config, webhookId, channel });
    assert.equal(seeded.status, webhookId ? 200 : 201);
    webhookId = seeded.webhook.webhookId;
    const before = row(webhookId);
    assert.deepEqual(eligible(), [1, 1, 0]);
    await visit();
    const edit = page.getByRole('link', { name: '编辑', exact: true });
    if (width === 390) await edit.tap(); else await edit.press('Enter');
    assert.equal(await page.locator('#webhook-editor').evaluate(el => el.scrollWidth - el.clientWidth), 0);
    assert.equal(await page.locator('#wh-hosts input:checked').count(), 2);
    await page.locator('#wh-name').fill('只改名');
    await preview();
    assert.match(await page.locator('#wh-review').innerText(), /工作站、笔记本/);
    assert.equal(await page.locator('[name=confirmScope]:visible').count(), 0);
    await save();
    assert.deepEqual((await read())[0], { ...seeded.webhook, name: '只改名' });
    assert.deepEqual(row(webhookId), before);
    assert.deepEqual(eligible(), [1, 1, 0]);
    assert.equal(await page.locator('#webhook-result:focus').count(), 1);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
  }
  assert.equal(sent.length, 0);
});

test('Webhook W18 · rename a Bot-only, group-only or combined channel without introducing any DSH event', async t => {
  const { visit, page, post, read, row, preview, save, eligible } = await fixture(t);
  await visit(`${list}/new`);
  let webhookId = null;
  for (const [includeBots, includeGroups] of [[true, false], [false, true], [true, true]]) {
    const seeded = await post({ ...config, webhookId, kinds: [], includeBots, includeGroups });
    webhookId = seeded.webhook.webhookId;
    const before = row(webhookId);
    await visit(`${list}/${webhookId}`);
    await page.locator('#wh-name').fill('只改名');
    await preview();
    await save();
    assert.deepEqual((await read())[0], { ...seeded.webhook, name: '只改名' });
    assert.deepEqual(row(webhookId), before);
    assert.deepEqual(eligible(), [0, 0, 0]);
  }
});

test('Webhook W11 W12 W14 Q04 · changing destination, retained secret and wider scope require a matching review and independent confirmations', async t => {
  const { page, hooks, accountId, visit, preview, save, read, row, serialize, replay, eligible } = await fixture(t);
  const { webhook } = hooks.save(accountId, config);
  const id = webhook.webhookId, before = row(id);
  await visit(`${list}/${id}`);
  assert.equal(await page.locator('#wh-secret').inputValue(), '');
  assert.equal(await page.locator('#wh-url').inputValue(), '');
  await page.locator('#wh-channel').selectOption('generic');
  await page.locator('#wh-url').fill('https://other.example.com/notify?token=private-query');
  await page.locator('#wh-range').selectOption('all');
  await preview();
  assert.match(await page.locator('#wh-review').innerText(), /主机 ID.*节点 ID.*群 ID/);
  const review = new URLSearchParams(await serialize('#wh-review'));
  for (const flag of ['confirmScope', 'confirmReuse']) {
    assert(await page.locator(`[name=${flag}]`).evaluate(el => el.required && !el.checked));
    const partial = new URLSearchParams(review);
    partial.set(flag, 'yes');
    assert.equal(await replay(partial.toString()), 400);
    assert.deepEqual(row(id), before);
  }
  review.set('confirmScope', 'yes');
  review.set('confirmReuse', 'yes');
  review.set('url', 'https://different.example.com/notify');
  assert.equal(await replay(review.toString()), 409);
  assert.deepEqual(row(id), before);
  await page.getByRole('link', { name: '返回修改' }).click();
  assert.equal(await page.locator('#wh-range').inputValue(), 'all');
  await preview();
  await page.locator('[name=confirmScope]').check();
  await page.locator('[name=confirmReuse]').check();
  await save();
  assert.deepEqual(eligible(), [1, 1, 1]);
  assert.equal(row(id).secret, config.secret);
  assert.equal((await read())[0].channel, 'generic');
  await visit(`${list}/${id}`);
  await page.locator('#wh-target summary').click();
  await page.locator('[name=clearSecret]').check();
  await page.locator('#wh-secret').fill('new-secret');
  assert.equal(await replay(await serialize('#wh-editor-form')), 400);
  await page.locator('#wh-secret').clear();
  await preview();
  await save();
  assert.equal(row(id).secret, null);
  await visit(`${list}/${id}`);
  await page.locator('#wh-channel').selectOption('gotify');
  assert(await page.locator('#wh-secret').evaluate(input => input.required));
  assert.equal(await replay(await serialize('#wh-editor-form')), 400);
  await page.locator('#wh-secret').fill('new-secret');
  await preview();
  await save();
  assert.equal(row(id).secret, 'new-secret');
  await visit(`${list}/${id}`);
  const clear = new URLSearchParams(await serialize('#wh-editor-form'));
  clear.set('clearSecret', 'yes');
  assert.equal(await replay(clear.toString()), 400);
  assert.equal(row(id).secret, 'new-secret');
});

test('Webhook W13 W16 W17 W19 Q04 · stale authorization, missing single host, SQL NULL, empty and legacy filters never broaden silently', async t => {
  const f = await fixture(t);
  const { page, hooks, accountId, store, visit, read, preview, save, row, replay, serialize, eligible } = f;
  const id = hooks.save(accountId, { ...config, hostIds: [ids[0]] }).webhook.webhookId;
  const edit = () => visit(`${list}/${id}`);
  await edit();
  await preview();
  f.hosts = hosts.slice(1);
  assert.equal(await replay(await serialize('#wh-review')), 409);
  assert.deepEqual((await read())[0].hostIds, [ids[0]]);
  await edit();
  assert.match(await page.locator('#wh-hosts').innerText(), /授权失效/);
  assert.equal(await page.locator('#wh-hosts input:checked').count(), 1);
  await page.locator('#wh-name').fill('保留离线电脑');
  await preview();
  await save();
  assert.deepEqual((await read())[0].hostIds, [ids[0]]);
  assert.deepEqual(eligible(), [0, 0, 0]);
  f.hosts = [...hosts];
  f.revoked = ids[1];
  await edit();
  assert.equal(await page.locator(`#wh-hosts input[value="${ids[1]}"]`).count(), 0);
  assert.throws(() => hooks.save(accountId, { ...config, webhookId: id },
    { revision: hooks.consoleRevision(), confirmScope: true, confirmReuse: true }), { code: 'permission/denied' });
  f.revoked = null;
  for (const values of [[null, null, null, null], [0, '[]', 0, '[]'], [1, null, 1, null], [1, '[]', 1, '[]'],
    [null, '["bot/turn-ended"]', 0, '["bot/group-message"]'], [1, '["bot/confirm-request", "bot/turn-ended"]', 1, '["bot/group-mention"]']]) {
    store.db.prepare(`UPDATE platform_push_webhooks SET include_bots=?,bot_kinds=?,include_groups=?,group_kinds=? WHERE webhook_id=?`).run(...values, id);
    const prior = row(id);
    await edit();
    await page.locator('#wh-name').fill('保留空值');
    await preview();
    await save();
    assert.deepEqual(row(id), prior);
  }
  store.db.prepare('UPDATE platform_push_webhooks SET include_bots=NULL,bot_kinds=NULL WHERE webhook_id=?').run(id);
  await edit();
  await page.locator('#wh-range').selectOption('all');
  await preview();
  assert.match(await page.locator('#wh-review').innerText(), /沿用旧规则 · 确认请求/);
  await page.locator('[name=confirmScope]').check();
  await save();
  assert.equal(row(id).include_bots, null);
  const legacy = (await read())[0];
  assert.deepEqual(effectiveWebhookEvents(legacy).bots, ['bot/confirm-request']);
  assert.deepEqual(effectiveWebhookEvents({ ...legacy, kinds: [...PUSH_KINDS] }).bots, BOT_WEBHOOK_KINDS);
  assert.deepEqual(effectiveWebhookEvents({ ...legacy, includeBots: false }).bots, []);
  await edit();
  await page.locator('#wh-range').selectOption('subset');
  await page.locator(`#wh-hosts input[value="${ids[1]}"]`).check();
  await page.locator('[name=includeBots]').selectOption('off');
  await page.locator('[name=includeGroups]').selectOption('on');
  await page.locator('#wh-groups input').nth(1).check();
  await preview();
  await page.locator('[name=confirmScope]').check();
  await save();
  assert.deepEqual(eligible(), [0, 1, 0]);
  const edited = (await read())[0];
  assert.equal(edited.includeBots, false);
  assert.equal(edited.includeGroups, true);
  assert.deepEqual(edited.groupKinds, [BOT_GROUP_PUSH_KINDS[1]]);
});

test('Webhook W01 W03 W10 W26 W27 W28 · first create, lost receipt, quota, CSRF, object ownership and concurrent API edits', async t => {
  const f = await fixture(t);
  const { page, visit, hooks, accountId, preview, read, replay, serialize, click, post, row } = f;
  await visit();
  assert.equal(await page.locator('#webhook-editor').count(), 0);
  assert.match(await page.locator('main').innerText(), /尚未配置/);
  await page.getByRole('link', { name: '新增通道' }).click();
  await page.locator('#wh-name').fill('值班');
  await page.locator('#wh-url').fill(config.url);
  await page.locator('#wh-secret').fill(config.secret);
  const source = new URLSearchParams(await serialize('#wh-editor-form'));
  assert.equal(await replay(`${source}&hostId=${ids[0]}&hostId=${ids[1]}`), 400);
  const forged = new URLSearchParams(source);
  forged.set('csrf', 'invalid');
  assert.equal(await replay(forged.toString()), 403);
  assert.equal(await replay(`${source}&ignored=yes`), 400);
  await preview();
  const create = await serialize('#wh-review');
  f.drop = path => path.endsWith('/save');
  await click('保存配置');
  await page.getByText(/操作结果未知/).waitFor();
  assert(await page.getByRole('button', { name: '保存配置' }).isDisabled());
  f.drop = null;
  assert.equal(await replay(create), 409);
  await visit();
  const current = await read();
  assert.equal(current.length, 1);
  const { webhookId } = current[0];
  assert.deepEqual(current[0].hostIds, []);
  assert.deepEqual(current[0].kinds, config.kinds);
  assert.equal(current[0].cooldownSeconds, 0);
  assert(current[0].enabled && current[0].whenOfflineOnly);
  assert.equal(current[0].includeBots, false);
  assert.equal(current[0].includeGroups, false);
  await page.locator(`#wh-edit-${webhookId}`).press('Enter');
  await page.keyboard.press('Escape');
  await page.locator(`#wh-edit-${webhookId}:focus`).waitFor();
  await visit(`${list}/${webhookId}`);
  await page.locator('#wh-name').fill('过期草稿');
  await preview();
  const newer = { ...config, webhookId, secret: 'other-secret', url: null };
  assert.equal((await post(newer, `${api}/${webhookId}`)).status, 200);
  await click('保存配置');
  await page.getByText(/旧表单不能覆盖/).waitFor();
  assert.deepEqual((await read())[0].hostIds, config.hostIds);
  assert.equal(row(webhookId).secret, 'other-secret');
  assert.equal((await post({ ...newer, hostIds: [ids[0], ids[0]] })).status, 400);
  assert.equal((await post({ ...newer, hostIds: [`h_${'f'.repeat(32)}`] })).status, 403);
  f.hosts = Array.from({ length: 65 }, (_, i) => ({ displayName: '同名', hostId: `h_${i.toString(16).padStart(32, '0')}` }));
  const all = f.hosts.map(item => item.hostId);
  assert.equal((await post({ ...newer, hostIds: all })).status, 400);
  assert.equal((await post({ ...newer, hostIds: all.slice(1) })).status, 200);
  f.hosts = [...hosts];
  await visit(`${list}/${webhookId}`);
  const pending = await serialize('#wh-editor-form');
  hooks.remove(accountId, webhookId);
  assert.equal(await replay(pending), 404);
  for (let i = 0; i < 8; i++) hooks.save(accountId, config);
  assert.throws(() => hooks.save(accountId, config), { code: 'rate/limited' });
  await visit();
  assert.equal(await page.locator('article').count(), 8);
  assert.equal(await page.locator('#wh-new').count(), 0);
  const item = (await read())[0];
  await f.actAs(f.admin);
  await visit();
  assert.equal(await page.locator('article').count(), 0);
  assert.equal((await visit(`${list}/${item.webhookId}`)).status(), 404);
  assert.equal(f.sent.length, 0);
});

test('Webhook W02 W23 W24 W25 · provider rejection, timeout, recovery, test throttle and deletion when globally disabled', async t => {
  const f = await fixture(t);
  const { visit, page, hooks, store, accountId, sent, click, read, serialize, replay } = f;
  const id = hooks.save(accountId, config).webhook.webhookId;
  const other = hooks.save(accountId, { ...config, channel: 'generic' }).webhook.webhookId;
  const card = page.locator(`#${id}`);
  const trip = () => store.db.prepare(`UPDATE platform_push_webhooks SET consecutive_failures=5,circuit_open_until=?,
    last_error_code='circuit_open' WHERE webhook_id=?`).run(f.now + 300_000, id);
  trip();
  const testSend = async (reply, pattern) => {
    f.reply = reply;
    await visit();
    await card.locator('summary').filter({ hasText: '试发测试提醒' }).click();
    await click('确认试发');
    await page.locator('#webhook-result, [data-wh-error]:visible').first().waitFor();
    assert.match(await page.locator('#webhook-result, [data-wh-error]:visible').first().innerText(), pattern);
  };
  await testSend({ ok: true, status: 200, body: '{"code":40001,"msg":"private-token"}' }, /provider_rejected.*HTTP 200/);
  assert.match(await card.innerText(), /已熔断[\s\S]*连续失败 5 次/);
  f.now += 10_001;
  await testSend({ ok: false, errorCode: 'timeout' }, /请求超时/);
  assert.equal((await read()).find(h => h.webhookId === id).consecutiveFailures, 5);
  f.now += 10_001;
  await testSend({ ok: true, status: 200, body: '{"code":0}' }, /接收服务已受理.*终端/);
  const item = (await read()).find(h => h.webhookId === id);
  const receipt = new URL(page.url()).pathname;
  await f.actAs(f.admin);
  assert.equal((await visit(receipt)).status(), 404);
  await f.actAs(f.user);
  assert.equal(item.circuitOpenUntil, null);
  assert.equal(item.consecutiveFailures, 0);
  assert.equal(item.lastDeliveredAt, f.now);
  await testSend(null, /频率限制/);
  assert.equal(sent.length, 3);
  trip();
  await visit(`${list}/${id}`);
  await page.locator('#wh-name').fill('仅改名');
  await f.preview();
  await f.save();
  assert.equal((await read()).find(h => h.webhookId === id).circuitOpenUntil, null);
  for (const value of ['1', 'Yes', ' TRUE ']) assert.equal(webhookPushEnabledFromEnv({ CETUS_WEBHOOK_PUSH_DISABLED: value }), false);
  f.off = true;
  await visit(`${list}/${id}`);
  assert.equal(await page.locator('#wh-new, #webhook-editor, [data-wh=test], [id^=wh-edit-]').count(), 0);
  assert.match(await card.innerText(), /全局关闭/);
  const del = card.locator('summary').filter({ hasText: '删除' });
  await del.click();
  await del.click();
  assert.equal((await read()).length, 2);
  await del.click();
  const body = await serialize(`#${id} [data-wh=delete]`);
  await click('确认删除');
  await page.getByText(/通道已删除/).waitFor();
  assert.equal(await replay(body, `${list}/delete`), 409);
  assert.deepEqual((await read()).map(h => h.webhookId), [other]);
  assert.equal(sent.length, 3);
  f.off = false;
  await visit();
  assert.equal(await page.locator(`#wh-edit-${other}`).count(), 1);
});

test('Webhook W15 W18 W22 W26 · native form errors retain only safe drafts, preview and redirect work with JavaScript off', async t => {
  const { page, visit, hooks, accountId, row, preview, click, requests } = await fixture(t, { javaScriptEnabled: false });
  const id = hooks.save(accountId, config).webhook.webhookId;
  await visit(`${list}/${id}`);
  await page.locator('#wh-name').fill('无脚本草稿');
  await page.locator('#wh-target summary').click();
  await page.locator('#wh-secret').fill('other-secret');
  for (const box of await page.locator('[name^=kind]').all()) await box.uncheck();
  await page.locator('[name=includeBots]').selectOption('off');
  await page.locator('[name=includeGroups]').selectOption('off');
  await click('核对变更');
  await page.locator('#webhook-result[role=alert]').waitFor();
  assert.match(await page.locator('#webhook-result').innerText(), /至少订阅/);
  assert.equal(await page.locator('#wh-name').inputValue(), '无脚本草稿');
  assert.equal(await page.locator('#wh-secret').inputValue(), '');
  assert.equal(row(id).secret, config.secret);
  await page.locator('[name=includeBots]').selectOption('on');
  await page.locator('#wh-cooldown').clear();
  await preview();
  assert.match(await page.locator('#wh-review').innerText(), /不订阅[\s\S]*确认请求[\s\S]*无冷却/);
  await click('保存配置');
  assert.equal(requests.at(-1).status, 303);
  assert.equal(row(id).kinds, '[]');
  assert.equal(row(id).cooldown_seconds, 0);
});

test('Webhook W15 W16 W17 W22 W26 · edit each independent event family, validate intervals and reject empty subsets', async t => {
  const { page, visit, hooks, accountId, serialize, replay, click, preview, save, read, row } = await fixture(t);
  const id = hooks.save(accountId, config).webhook.webhookId;
  await visit(`${list}/${id}`);
  const initial = new URLSearchParams(await serialize('#wh-editor-form'));
  for (const cooldown of ['-1', '1.1', '1e2', '3601']) {
    initial.set('cooldownSeconds', cooldown);
    assert.equal(await replay(initial.toString()), 400);
  }
  await page.locator('#wh-cooldown').fill('3600');
  for (const box of await page.locator('#wh-hosts input').all()) await box.uncheck();
  await click('核对变更');
  await page.getByText(/至少选一台电脑/).waitFor();
  assert.deepEqual(JSON.parse(row(id).host_ids), config.hostIds);
  await page.locator('#wh-hosts input').last().check();
  await page.locator('[name=kind0]').check();
  await page.locator('[name=kind1]').uncheck();
  await page.locator('[name=kind2]').uncheck();
  await page.locator('[name=bot1]').uncheck();
  await click('核对变更');
  await page.getByText(/请勾选至少一项 Bot/).waitFor();
  await page.locator('[name=bot2]').check();
  await page.locator('[name=group1]').uncheck();
  await click('核对变更');
  await page.getByText(/请勾选至少一项群聊/).waitFor();
  await page.locator('[name=group0]').check();
  await page.locator('[name=group2]').check();
  await page.locator('[name=whenOfflineOnly]').uncheck();
  await preview();
  await page.locator('[name=confirmScope]').check();
  await save();
  const item = (await read())[0];
  assert.deepEqual(item.hostIds, [ids[2]]);
  assert.deepEqual(item.kinds, ['session/turn-ended']);
  assert.deepEqual(item.botKinds, ['bot/schedule-fired']);
  assert.deepEqual(item.groupKinds, ['bot/group-message', 'bot/group-confirm-request']);
  assert.equal(item.cooldownSeconds, 3600);
  assert.equal(item.whenOfflineOnly, false);
});

test('Webhook W04–W09 W30 · provider success, business rejection, redirect and TLS errors are distinct', () => {
  const evaluate = (channel, body) => evaluateWebhookResponse(channel, { ok: true, status: 200, body }).outcome;
  for (const [channel, body] of [['feishu', '{"StatusCode":0}'], ['wecom', '{"errcode":0}'], ['dingtalk', '{"errcode":0}'],
    ['bark', '{"code":200}'], ['bark', ''], ['gotify', ''], ['generic', '']]) assert.equal(evaluate(channel, body), 'accepted');
  for (const channel of ['feishu', 'wecom', 'dingtalk', 'bark']) assert.equal(evaluate(channel, '{"code":1,"errcode":1}'), 'failed');
  for (const errorCode of ['redirect_blocked', 'tls_error', 'ssrf_blocked']) {
    assert.equal(evaluateWebhookResponse('generic', { ok: false, errorCode }).outcome, 'failed');
  }
});

test('Webhook W20 W21 W22 W31 · online state and cooldown suppress DSH, three queues share a budget and toggling invalidates pending sends', async t => {
  const f = await fixture(t);
  const { hooks, accountId, store, page, visit, preview, save, sent, row } = f;
  const id = hooks.save(accountId, config).webhook.webhookId;
  const before = row(id);
  const hostId = ids[0], kind = 'approval/request';
  const execute = (sql, ...args) => store.db.prepare(sql).run(...args);
  const query = (sql, ...args) => store.db.prepare(sql).get(...args);
  execute(`INSERT INTO platform_control_hosts(host_id,entity) VALUES(?,'{}')`, hostId);
  const queue = (eventId, online = false) => store.transaction(now => {
    execute(`INSERT INTO platform_push_events(host_id,event_id,kind,session_id,expires_at,retain_until,revoked,policy_revision,authorized_until)
      VALUES(?,?,?,'private-session',?,?,0,1,?)`, hostId, eventId, kind, now + 120_000, now + 240_000, now + 60_000);
    hooks.enqueueForEvent(hostId, { eventId, kind, occurredAt: now, authorization: { policyRevision: 1, accountAuthorizations: [{ accountId, online }] } }, now);
    return hooks.eventStats(hostId, eventId).queued;
  });
  assert.equal(queue('reported-online', true), 0);
  f.online = true;
  assert.equal(queue('stream-online'), 0);
  f.online = false;
  await hooks.test(accountId, id);
  assert.equal(queue('during-cooldown'), 0);
  f.now += 60_000;
  assert.equal(queue('after-cooldown'), 1);
  // Exercise the shared reservation path for real rows from all three delivery tables.
  execute(`INSERT INTO platform_bot_nodes(node_id,public_key,key_fingerprint,transport,endpoint,display_name,approval,status,node_epoch,runtime_version,created_at,updated_at)
    VALUES('node','test','test','public-wss','wss://node.example.com/bot/v1','test','approved','enabled',1,'test',?,?)`, f.now, f.now);
  for (const suffix of ['', '_group']) {
    execute(`INSERT INTO platform_bot${suffix}_push_events(node_id,event_id,expires_at,retain_until,revoked) VALUES('node','pending',?,?,0)`, f.now + 60_000, f.now + 120_000);
    execute(`INSERT INTO platform_bot${suffix}_webhook_deliveries(delivery_id,node_id,event_id,webhook_id,account_id,account_epoch,node_epoch,
      ${suffix ? 'group_id,shared' : 'bot_id,grant_epoch'},state,next_at,attempt_id,attempts) VALUES(?,'node','pending',?,?,1,1,'test',1,'sending',?,'attempt',1)`,
      `delivery${suffix}`, id, accountId, f.now);
  }
  const claim = { deliveryId: 'delivery_group', attemptId: 'attempt', attempts: 1 };
  store.transaction(now => {
    for (let i = 0; i < 20; i++) assert(hooks.reserveDelivery(i % 2 ? 'dsh' : 'bot', { ...claim, deliveryId: 'delivery' }, id, now));
    assert.equal(hooks.reserveDelivery('botGroup', claim, id, now), false);
  });
  const pending = query('SELECT state,attempts,next_at FROM platform_bot_group_webhook_deliveries');
  assert.equal(pending.state, 'queued');
  assert.equal(pending.attempts, 0);
  assert(pending.next_at > f.now);
  for (const on of [false, true]) {
    await visit(`${list}/${id}`);
    await page.locator('#wh-editor-form [name=enabled]').setChecked(on);
    await preview();
    assert.match(await page.locator('#wh-review').innerText(), /作废三类待发提醒/);
    await save();
    for (const prefix of ['', 'bot_', 'bot_group_']) assert.equal(query(`SELECT state FROM platform_${prefix}webhook_deliveries`).state, 'invalidated');
  }
  assert.deepEqual(row(id), before);
  assert.equal(sent.length, 1);
});

test('Webhook W23 W24 W27 W32 · stale test replies cannot heal a new endpoint, alerts only reach eligible administrator channels', async t => {
  const f = await fixture(t);
  const { hooks, accountId, store, sent, admin } = f;
  const id = hooks.save(accountId, { ...config, hostIds: [ids[0]] }).webhook.webhookId;
  f.revoked = ids[0];
  const held = Promise.withResolvers();
  f.hold = held.promise;
  const pending = hooks.test(accountId, id);
  assert.equal(sent.length, 1);
  assert.doesNotMatch(sent[0].body, /工作站/);
  const changed = { ...config, webhookId: id, url: 'https://other.example.com/notify' };
  hooks.save(accountId, changed);
  const trip = target => store.db.prepare(`UPDATE platform_push_webhooks SET consecutive_failures=5,circuit_open_until=?,last_error_code='circuit_open' WHERE webhook_id=?`).run(f.now + 120_000, target);
  trip(id);
  held.resolve();
  await assert.rejects(pending, { code: 'revision/conflict' });
  assert.equal(hooks.list(accountId).webhooks[0].consecutiveFailures, 5);
  hooks.save(accountId, { ...config, hostIds: [] });
  const adminId = admin.principal.account.accountId;
  const make = enabled => hooks.save(adminId, { ...config, hostIds: [], kinds: [], enabled, channel: 'generic' }).webhook;
  make(false);
  trip(make(true).webhookId);
  make(true);
  const alert = { level: 'yellow', now: f.now, impactAt: f.now + 24 * 3600_000, reason: 'private-token' };
  hooks.notifyTrustHealth('green', alert);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent.length, 2);
  assert.equal(JSON.parse(sent[1].body).event, 'system/trust');
  assert.doesNotMatch(sent[1].body, /private-token|private-session|private-query/);
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM platform_audit WHERE event='webhook.trust-alert'").get().n, 1);
});

test('Webhook Q07 · a Web change to all three sources leaves two registered phones and their separate preferences intact', async t => {
  const { hooks, accountId, store, now, phone, visit, page, preview, save, read } = await fixture(t);
  const id = hooks.save(accountId, config).webhook.webhookId;
  const run = (sql, ...args) => store.db.prepare(sql).run(...args);
  run(`INSERT INTO platform_control_hosts(host_id,entity) VALUES(?,'{}')`, ids[0]);
  run(`INSERT INTO platform_bot_nodes(node_id,public_key,key_fingerprint,transport,endpoint,display_name,approval,status,node_epoch,runtime_version,created_at,updated_at)
    VALUES('node','test','test','public-wss','wss://node.example.com/bot/v1','test','approved','enabled',1,'test',?,?)`, now, now);
  run(`INSERT INTO platform_bot_registrations VALUES('node','bot','test','',NULL,'[]','[]','enabled',1,1,?)`, now);
  for (const i of [1, 2]) {
    const fingerprint = String(i).repeat(64), device = `d_${fingerprint.slice(0, 32)}`, registration = platformId('reg_');
    const { loginSessionId } = await phone(fingerprint);
    run(`INSERT INTO platform_control_phones(registration_id,account_id,device_id,status,entity) VALUES(?,?,?,'enabled','{}')`, registration, accountId, device);
    run(`INSERT INTO platform_push_channels VALUES(?,?,?,?,?,1,?,'fcm',?,?,NULL)`,
      registration, loginSessionId, accountId, device, fingerprint, i, `test-${i}`, now);
    run(`INSERT INTO platform_push_preferences VALUES(?,?,?,?)`, registration, ids[0], i, JSON.stringify([PUSH_KINDS[i]]));
    run(`INSERT INTO platform_bot_push_preferences VALUES(?,'node','bot',?,?)`, registration, i, JSON.stringify([i === 1 ? 'bot/turn-ended' : 'bot/task-milestone']));
    run(`INSERT INTO platform_bot_group_push_preferences VALUES(?,'node','group',1,?,?)`, registration, i, JSON.stringify([BOT_GROUP_PUSH_KINDS[i - 1]]));
  }
  const phones = () => store.db.prepare(`SELECT c.registration_id,c.login_id,c.generation,d.kinds AS dsh,b.kinds AS bot,g.kinds AS groups,
    d.revision AS dr,b.revision AS br,g.revision AS gr FROM platform_push_channels c
    JOIN platform_push_preferences d USING(registration_id) JOIN platform_bot_push_preferences b USING(registration_id)
    JOIN platform_bot_group_push_preferences g USING(registration_id) WHERE c.account_id=? ORDER BY c.generation`).all(accountId);
  const before = phones();
  assert.equal(before.length, 2);
  await visit(`${list}/${id}`);
  await page.locator('#wh-range').selectOption('all');
  await page.locator('[name=includeBots]').selectOption('off');
  await page.locator('[name=includeGroups]').selectOption('off');
  await preview();
  await page.locator('[name=confirmScope]').check();
  await save();
  assert.deepEqual((await read())[0].hostIds, []);
  assert.deepEqual(phones(), before);
});
