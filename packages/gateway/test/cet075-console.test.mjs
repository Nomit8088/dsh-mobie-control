import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import { BOT_LOCAL_REVIEW_TTL_MS, parseBotLocalReviewUpdate, platformCanonicalJson } from '@dsh-mobile/protocol';
import { consoleBots } from '../src/platform-console-bots.ts';
import { htmlResponse, safeHeaders } from '../src/platform-http-wire.ts';

const { chromium } = createRequire(new URL('../../bot-runtime/package.json', import.meta.url))('playwright-core');
const origin = 'https://console.example.test';
const nodeId = 'bn_' + 'a'.repeat(32), otherId = 'bn_' + 'b'.repeat(32);
const first = 'lr_' + '1'.repeat(32), second = 'lr_' + '2'.repeat(32);
const amy = 'acc_' + Buffer.alloc(16).toString('base64url'), bob = 'acc_' + Buffer.alloc(16, 1).toString('base64url');
const csrf = 'test-review-token';
const api = id => '/api/v1/admin/bot-nodes/' + id + '/review';
const sampleTime = 1798200000000;
const initial = () => ({
  supported: true, contact: 'online', nodeEnabled: true, policyCurrent: true, fresh: true, remainingMs: BOT_LOCAL_REVIEW_TTL_MS,
  eligibleAccounts: [{ accountId: bob, username: 'bob' }, { accountId: amy, username: 'amy' }],
  settings: { revision: 0, enabled: false, reviewerKey: null, accountIds: [] },
  desiredRevision: 18, appliedRevision: 17, appliedReviewRevision: null, receivedAt: sampleTime + 100,
  observation: { schemaVersion: 1, nodeEpoch: 3, sampledAt: sampleTime, engine: 'ollama', stage: 'shadow', state: 'ready',
    latencyMs: 0, stats: { calls: 20, timeouts: 1, manual: 2 }, models: [
      { key: first, name: 'Review A', version: 'v1', ready: true }, { key: second, name: 'Review B', version: 'v2', ready: true },
    ] },
});

function render() {
  const context = { csrf, principal: { account: { role: 'admin', displayName: 'Amy', accountId: amy } } };
  const nodes = [nodeId, otherId].map((id, i) => ({ nodeId: id, approval: 'approved', status: 'enabled', contact: 'online',
    displayName: i ? 'Other' : 'Home </script><b>test</b>', runtimeVersion: '1', capabilities: i ? {} : { localReview: true },
    models: [], personalBotCount: 0, assignedAccountCount: 2, lastContactAt: sampleTime, appliedRevision: 17, desiredRevision: 18 }));
  const body = consoleBots(context, nodes, [], { items: [], page: 1, pages: 1, total: 0 });
  const headers = {};
  const response = { hasHeader: key => key in headers, getHeader: key => headers[key], setHeader: (key, value) => { headers[key] = value; },
    writeHead(status, extra) { this.status = status; Object.assign(headers, extra); }, end(html) { this.body = html; } };
  safeHeaders(response);
  htmlResponse(response, 200, body);
  assert.doesNotMatch(headers['Content-Security-Policy'], /unsafe-inline/);
  assert.equal([...body.matchAll(/<script>/g)].length, 2);
  for (const script of body.matchAll(/<script>([\s\S]*?)<\/script>/g)) assert.ok(!script[1].includes(csrf));
  return { status: response.status, body: response.body, headers };
}

let browser;
before(async () => { browser = await chromium.launch(process.env.CETUS_TEST_REAL_CHROME === '1' ? { channel: 'chrome' } : {}); });
after(async () => browser?.close());

// Run the real console and CSP with isolated HTTP fixtures. No node or inference service is contacted.
async function open(t, overrides = {}) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(4000);
  const errors = [], reads = [], writes = [];
  const state = Object.assign(initial(), overrides);
  const mock = {};
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  const html = render();
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) { errors.push(url.origin); return route.abort(); }
    if (url.pathname === '/console/bots') return route.fulfill(html);
    if (url.pathname === '/assets/cetus-whale-maid.svg') return route.abort();
    if (![api(nodeId), api(otherId)].includes(url.pathname)) { errors.push(url.pathname); return route.abort(); }
    if (req.method() === 'GET') {
      reads.push(url.pathname);
      if (mock.read) return mock.read(route, url.pathname);
      return route.fulfill({ json: state });
    }
    const update = req.postDataJSON();
    writes.push(update);
    if (req.method() !== 'POST' || req.headers()['x-csrf-token'] !== csrf || req.headers().origin !== origin
        || req.postData() !== platformCanonicalJson(update) || !parseBotLocalReviewUpdate(update)) errors.push('invalid review POST');
    if (mock.write) return mock.write(route);
    const { expectedRevision, ...settings } = update;
    state.settings = { ...settings, revision: expectedRevision + 1 };
    state.desiredRevision++;
    if (mock.lost) return route.abort();
    const { desiredRevision, appliedRevision } = state;
    return route.fulfill({ json: { settings: state.settings, desiredRevision, appliedRevision } });
  });
  await page.goto(origin + '/console/bots');
  assert.deepEqual(reads, []);
  const field = name => page.locator('#review-' + name);
  const account = id => field('accounts').locator('input[value="' + id + '"]');
  const wait = () => field('content').waitFor();
  const click = async name => {
    await field(name).click();
    if (await field('confirm').isVisible()) await field('apply').click();
    await wait();
  };
  await page.locator('[data-review-node="' + nodeId + '"]').click();
  await wait();
  return { page, state, mock, reads, writes, field, account, click, wait };
}

test('local review drawer separates node ACK, settings, model health and administrator grants', async t => {
  const { page, state, writes, field, account, click } = await open(t);
  assert.equal(await field('node').locator('b').count(), 0);
  assert.equal(await page.locator('#bot-review').evaluate(el => el.scrollWidth <= el.clientWidth), true);
  assert.match(await field('stage').innerText(), /仅建议.*仍需本人确认/);
  assert.equal(await field('revisions').isVisible(), true);
  assert.equal(await field('policy').isVisible(), true);
  await field('models').locator('xpath=ancestor::details/summary').click();
  assert.equal(await field('audit').getAttribute('href'), '/console/audit/' + nodeId);
  assert.match(await field('engine').innerText(), /ollama · 0 ms/);
  assert.match(await field('stats').innerText(), /调用 20 · 超时 1 · 转人工 2/);
  assert.match(await field('models').textContent(), /Review B · v2/);
  assert.equal(await field('model').inputValue(), '');
  await field('enabled').check();
  await field('model').selectOption(first);
  assert.equal(await field('save').isDisabled(), true);
  await account(amy).check();
  assert.match(await field('hint').innerText(), /已有的智能审批偏好/);
  await click('save');
  assert.deepEqual(writes, [{ expectedRevision: 0, enabled: true, reviewerKey: first, accountIds: [amy] }]);
  assert.match(await field('sync').innerText(), /待同步/);
  assert.doesNotMatch(await field('availability').innerText(), /可供/);
  state.appliedReviewRevision = 1;
  await click('refresh');
  assert.match(await field('policy').textContent(), /期望 r19 · 已应用 r17/);
  assert.match(await field('sync').innerText(), /已应用/);
  assert.match(await field('availability').innerText(), /节点策略仍待同步/);
  state.appliedRevision = state.desiredRevision;
  await click('refresh');
  assert.match(await field('availability').innerText(), /可供获准账号使用/);
  state.policyCurrent = false;
  await click('refresh');
  assert.match(await field('availability').innerText(), /暂不可用/);
  state.policyCurrent = true;
  state.observation.stage = false;
  await click('refresh');
  assert.match(await field('availability').innerText(), /已关闭智能审批/);
  await account(bob).check();
  await field('model').selectOption(second);
  await click('save');
  assert.deepEqual(writes[1], { expectedRevision: 1, enabled: true, reviewerKey: second, accountIds: [amy, bob] });
  state.observation.models.pop();
  state.observation.stage = 'enforce';
  await click('refresh');
  assert.match(await field('stage').innerText(), /按规则自动执行/);
  assert.equal(await field('health').innerText(), '默认模型不可用');
  assert.match(await field('availability').innerText(), /默认模型已移除或不可用.*转人工/);
  assert.equal(await field('model').inputValue(), second);
  assert.equal(await field('save').isDisabled(), true);
});

test('unsupported, stale and offline nodes block new grants but allow reductions and closure', async t => {
  const { state, field, account, writes, click } = await open(t, { settings: { revision: 2, enabled: true, reviewerKey: first, accountIds: [amy, bob] }, contact: 'offline' });
  assert.equal(await field('health').innerText(), '离线');
  assert.equal(await field('model').isDisabled(), true);
  await account(bob).uncheck();
  await click('save');
  assert.deepEqual(writes[0], { expectedRevision: 2, enabled: true, reviewerKey: first, accountIds: [amy] });
  assert.equal(await account(bob).isDisabled(), true);
  state.supported = false;
  state.contact = 'online';
  await click('refresh');
  assert.equal(await field('health').innerText(), '需升级');
  assert.equal(await field('probe').isDisabled(), true);
  await field('enabled').uncheck();
  await click('save');
  assert.deepEqual(writes[1], { expectedRevision: 3, enabled: false, reviewerKey: first, accountIds: [amy] });
  assert.match(await field('sync').innerText(), /期望关闭 · 待同步/);
  assert.equal(await field('enabled').isDisabled(), true);
  Object.assign(state, { supported: true, fresh: false });
  await click('refresh');
  assert.equal(await field('health').innerText(), '状态未知');
  assert.equal(await field('enabled').isDisabled(), true);
  Object.assign(state, { fresh: true });
  await click('refresh');
  await field('enabled').check();
  await click('save');
  await account(amy).uncheck();
  assert.match(await field('hint').innerText(), /移除最后一个账号将同时关闭/);
  await click('save');
  assert.deepEqual(writes[3], { expectedRevision: 5, enabled: false, reviewerKey: first, accountIds: [] });
});

test('live expiry and unavailable observations never permit activation or retain an unsaved grant', async t => {
  const { page, state, field, account, click, writes } = await open(t);
  await page.clock.install();
  state.remainingMs = 10000;
  await click('refresh');
  await field('enabled').check();
  await field('model').selectOption(first);
  await account(amy).check();
  await page.clock.fastForward(11000);
  assert.equal(await field('health').innerText(), '状态未知');
  assert.equal(await account(amy).isChecked(), false);
  assert.equal(await field('save').isDisabled(), true);
  for (const [status, expected] of Object.entries({ absent: '未安装', preparing: '准备中', unavailable: '不可用', invalid_config: '配置错误' })) {
    Object.assign(state.observation, { state: status, models: [], engine: null, latencyMs: null });
    await click('refresh');
    assert.equal(await field('health').innerText(), expected);
    assert.equal(await field('enabled').isDisabled(), true);
  }
  Object.assign(state, { observation: null, receivedAt: null, fresh: false, remainingMs: 0 });
  await click('refresh');
  assert.equal(await field('health').innerText(), '状态未知');
  assert.match(await field('sample').innerText(), /尚无报告/);
  assert.deepEqual(writes, []);
});

test('R01 R14 R17 removal of the final reviewer needs the original node and an explicit confirmation', async t => {
  const { page, writes, field, account, wait } = await open(t, {
    settings: { revision: 2, enabled: true, reviewerKey: first, accountIds: [amy] }, contact: 'offline',
  });
  await account(amy).uncheck();
  await field('save').click();
  const dialog = field('confirm');
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /最后一.*关闭/);
  assert.ok((await dialog.innerText()).includes(nodeId));
  assert.ok((await dialog.innerText()).includes(amy));
  await page.keyboard.press('Escape');
  assert.deepEqual(writes, []);
  await field('save').click();
  await field('apply').click();
  await wait();
  assert.deepEqual(writes, [{ expectedRevision: 2, enabled: false, reviewerKey: first, accountIds: [] }]);
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('[data-review-node="' + nodeId + '"]').evaluate(el => document.activeElement === el));
});

test('R02 cancel dropping a draft, then refresh after session loss without resubmitting', async t => {
  const { page, field, writes, reads, mock, account } = await open(t);
  await field('enabled').check();
  await field('model').selectOption(first);
  await account(amy).check();
  await field('refresh').click();
  await field('confirm').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await account(amy).isChecked(), true);
  assert.equal(reads.length, 1);
  mock.read = route => route.fulfill({ status: 401, json: { error: 'auth/invalid' } });
  await field('refresh').click();
  await field('apply').click();
  await field('message').filter({ hasText: '登录已失效' }).waitFor();
  assert.equal(await field('content').isVisible(), false);
  assert.equal(await field('accounts').locator('input').count(), 0);
  assert.deepEqual(writes, []);
});

test('R15 R17 a late write cannot replace another node and denial hides the original choices', async t => {
  const { page, writes, field, mock, account, wait } = await open(t);
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  mock.write = async route => {
    started.resolve();
    await resume.promise;
    return route.fulfill({ status: 409, json: { error: 'revision/conflict' } });
  };
  await field('enabled').check();
  await field('model').selectOption(first);
  await account(amy).check();
  await field('save').click();
  await started.promise;
  await field('close').click();
  await page.locator('[data-review-node="' + otherId + '"]').click();
  await wait();
  const late = page.waitForResponse(r => r.url() === origin + api(nodeId) && r.request().method() === 'POST');
  resume.resolve();
  await (await late).finished();
  assert.ok((await field('node').innerText()).includes(otherId));
  assert.equal(await field('message').isVisible(), false);
  mock.write = mock.read = route => route.fulfill({ status: 403, json: { error: 'permission/denied' } });
  await field('enabled').check();
  await field('model').selectOption(second);
  await account(bob).check();
  await field('save').click();
  await field('message').filter({ hasText: '权限不足' }).waitFor();
  assert.equal(await field('content').isVisible(), false);
  assert.equal(await field('accounts').locator('input').count(), 0);
  assert.equal(writes.length, 2);
});

test('GET reconciles concurrent changes, rejection and a lost POST without replay or leaking raw errors', async t => {
  const { state, mock, field, account, click, reads, writes } = await open(t);
  await field('enabled').check();
  await field('model').selectOption(first);
  await account(amy).check();
  state.settings = { revision: 1, enabled: true, reviewerKey: second, accountIds: [bob] };
  mock.write = route => route.fulfill({ status: 409, json: { error: 'revision/conflict' } });
  await click('save');
  assert.match(await field('message').innerText(), /修订冲突.*已重新读取/);
  assert.equal(await field('model').inputValue(), second);
  assert.equal(await account(bob).isChecked(), true);
  assert.equal(await account(amy).isChecked(), false);
  mock.write = route => route.fulfill({ status: 503, json: { error: 'bot/personal-unavailable' } });
  await account(amy).check();
  await click('save');
  assert.match(await field('message').innerText(), /重新测试连通性/);
  mock.write = null;
  mock.lost = true;
  await field('enabled').uncheck();
  await click('save');
  assert.match(await field('message').innerText(), /保存结果未知.*已重新读取/);
  assert.equal(await field('enabled').isChecked(), false);
  assert.deepEqual(writes.map(w => w.expectedRevision), [0, 1, 1]);
  assert.deepEqual(reads, Array(4).fill(api(nodeId)));
  mock.read = route => route.fulfill({ status: 403, json: { error: 'permission/denied', detail: 'SECRET' } });
  await field('refresh').click();
  await field('message').filter({ hasText: '权限不足' }).waitFor();
  assert.doesNotMatch(await field('message').innerText(), /SECRET/);
  assert.equal(await field('content').isVisible(), false);
});

test('connectivity waits for a newer sample, expires to unknown and ignores late reads for another node', async t => {
  const { page, state, mock, field, reads, writes, wait } = await open(t);
  await page.clock.install();
  const probe = async () => {
    await field('probe').click();
    await field('message').filter({ hasText: '已读取当前报告' }).waitFor();
  };
  state.observation.sampledAt++;
  await probe();
  state.observation.sampledAt++;
  await page.clock.fastForward(2100);
  await wait();
  assert.match(await field('message').innerText(), /连通性正常/);
  await page.clock.fastForward(BOT_LOCAL_REVIEW_TTL_MS + 1);
  assert.match(await field('message').innerText(), /已过期/);
  await probe();
  await page.clock.fastForward(31000);
  await wait();
  assert.equal(await field('health').innerText(), '状态未知');
  assert.match(await field('message').innerText(), /超时/);
  assert.equal(await field('enabled').isDisabled(), true);
  const pending = Promise.withResolvers(), release = Promise.withResolvers();
  mock.read = async (route, path) => {
    if (path === api(otherId)) return route.fulfill({ json: { ...initial(), supported: false } });
    pending.resolve();
    await release.promise;
    return route.fulfill({ json: initial() });
  };
  await field('refresh').click();
  await pending.promise;
  await field('close').click();
  await page.locator('[data-review-node="' + otherId + '"]').click();
  await wait();
  const late = page.waitForResponse(r => r.url() === origin + api(nodeId));
  release.resolve();
  await (await late).finished();
  assert.equal(reads.at(-1), api(otherId));
  assert.equal(await field('health').innerText(), '需升级');
  assert.deepEqual(writes, []);
});
