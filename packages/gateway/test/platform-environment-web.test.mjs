import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { environmentDigest, parseEnvironmentRequest, platformCanonicalJson } from '@dsh-mobile/protocol';
import { environmentReceiptPath } from '../src/platform-environments.ts';
import { PlatformWeb, platformWebSession } from '../src/platform-web.ts';
import { safeHeaders } from '../src/platform-http-wire.ts';

const token = Buffer.alloc(32, 1).toString('base64url');
const headersDistinct = { cookie: [`__Host-cetus-platform=${token}`] };
const csrf = platformWebSession({ headersDistinct }).csrf;
const origin = 'https://console.example.test';
const api = '/api/v1/me/resources/environments/';
const hostId = 'h_' + 'a'.repeat(32);
const templateId = 'et_' + 'b'.repeat(32);
const requirements = { inspect: ['git', 'repoIdentity', 'versionMatch'], test: ['python', 'uv'], deliver: ['glab'] };
const template = { templateId, revision: 2, projectId: 'demo', versionFamily: '5.x', platforms: ['darwin'], requirements };
const host = { hostId, revision: 3, platform: 'darwin', arch: 'arm64', roots: [{ ref: 'repo', path: '/mock drive/private' }, { ref: 'wt' }], worktreeRootRef: 'wt', maxParallel: 2, maxWriters: 1 };
const instance = { instanceId: 'ei_' + 'c'.repeat(32), revision: 1, hostId, templateId, projectId: 'demo', workspaceId: 'ws-demo', repoKey: 'd'.repeat(64), rootRef: 'repo', runtime: 'native', preferred: true };

// Exercise the real page handler and CSP with an isolated Web principal. All network requests are intercepted.
async function render(path, signedIn = true) {
  const account = { accountId: 'acc_demo', displayName: 'Demo', username: 'demo', status: 'active', role: 'user', createdAt: 1 };
  const store = { transaction: fn => fn(1), db: { prepare: () => ({ all: () => [], get: () => account }) } };
  const web = new PlatformWeb(store, { webPrincipal: () => ({ account, loginSessionId: 'ls_demo' }) },
    { consolePhones: () => [], consoleHosts: () => [] }, { list: () => ({ items: [], nextCursor: null }) }, undefined, {}, {});
  const headers = {};
  const response = { headers, status: 404, body: '', hasHeader: key => key in headers, getHeader: key => headers[key],
    setHeader(key, value) { headers[key] = value; }, writeHead(status, extra) { this.status = status; Object.assign(headers, extra); },
    end(body) { this.body = body ?? ''; } };
  safeHeaders(response);
  await web.handle({ method: 'GET', headersDistinct: signedIn ? headersDistinct : {} }, response, path);
  return { status: response.status, body: response.body, headers };
}

test('personal page links to a session-only environment console with nonce-protected scripts', async () => {
  assert.match((await render('/me')).body, /href="\/me\/environments"/);
  const guest = await render('/me/environments', false);
  assert.equal(guest.status, 303);
  assert.equal(guest.headers.Location, '/login');
  const owner = await render('/me/environments');
  assert.equal(owner.status, 200);
  const nonce = owner.headers['Content-Security-Policy'].match(/script-src 'nonce-([^']+)'/)[1];
  assert.ok(nonce && !owner.headers['Content-Security-Policy'].includes('unsafe-inline'));
  assert.deepEqual(Array.from(owner.body.matchAll(/<script nonce="([^"]+)"/g), m => m[1]), [nonce, nonce]);
  assert.doesNotMatch(owner.body, /mock drive|\/api\/v1\/admin\/resources\/environments/);
});

test('personal console paginates, edits each kind, isolates paths and drops stale or revoked facts', async t => {
  const { chromium } = createRequire(new URL('../../bot-runtime/package.json', import.meta.url))('playwright-core');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(3500);
  const errors = [], saves = [], calls = [];
  let mode = 'ok';
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/me/environments') return route.fulfill(await render(url.pathname));
    if (!url.pathname.startsWith(api)) return route.abort();
    const data = req.postDataJSON();
    calls.push({ path: url.pathname, method: req.method(), headers: req.headers(), data, body: req.postData() });
    const headers = mode === 'legacy' ? {} : { 'x-cetus-environments': 'environments/v1' };
    if (mode === 'denied') return route.fulfill({ status: 403, headers, json: { error: 'permission/denied', detail: 'SECRET' } });
    if (url.pathname === environmentReceiptPath) {
      assert.deepEqual(data, { method: 'save', operationId: saves.at(-1).operationId, digest: environmentDigest(saves.at(-1)) });
      return route.fulfill({ headers, json: { ...data, receipt: null } });
    }
    if (url.pathname === api + 'save') {
      saves.push(data);
      if (mode === 'lost') return route.abort();
      if (mode === 'conflict') return route.fulfill({ status: 409, headers, json: { error: 'revision/conflict' } });
      const id = data.kind === 'host' ? data.value.hostId : data.kind === 'template' ? data.value.templateId ?? 'et_' + 'e'.repeat(32) : data.value.instanceId ?? 'ei_' + 'f'.repeat(32);
      return route.fulfill({ headers, json: { id, revision: data.expectedRevision + 1 } });
    }
    if (mode === 'empty') return route.fulfill({ headers, json: { items: [] } });
    if (mode === 'initial') return route.fulfill({ headers, json: { items: [{ kind: 'candidate', value: { hostId } }] } });
    const json = data.cursor ? { items: [{ kind: 'host', value: host }, { kind: 'instance', value: instance,
      environmentRevision: 4, stale: mode === 'stale', remainingMs: mode === 'stale' ? 0 : 300_000, readiness: { inspect: 'ready', test: 'blocked', deliver: 'blocked', overall: 'partial' },
      probe: { observedAt: 1700000000000, checks: [{ name: 'privateDependencies', state: 'blocked' }, { name: 'gitlabAuth', state: 'blocked', reason: 'SECRET' }] } }] }
      : { items: [{ kind: 'candidate', value: { hostId } }, { kind: 'template', value: template }], nextCursor: 'f'.repeat(64) };
    if (mode === 'expiring' && data.cursor) json.items[1].remainingMs = 500;
    if (mode === 'multiple' && data.cursor) json.items.push({ kind: 'instance', environmentRevision: 5, stale: true,
      value: { ...instance, instanceId: 'ei_' + 'd'.repeat(32), workspaceId: 'ws-other', preferred: false },
      readiness: { inspect: 'unknown', test: 'unknown', deliver: 'unknown', overall: 'unknown' } });
    return route.fulfill({ headers, json });
  });
  await page.goto(origin + '/me/environments');
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const field = name => page.locator('[name="' + name + '"]');
  const note = page.locator('#environment-status');
  await click('编辑模板');
  assert.deepEqual(calls.map(c => c.data), [{}, { cursor: 'f'.repeat(64) }]);
  await field('versionFamily').fill('5.3.x');
  await click('保存模板');
  assert.deepEqual(errors, []);
  assert.deepEqual(await page.locator('dialog[open] :invalid').evaluateAll(nodes => nodes.map(n => [n.name,n.validationMessage])), []);
  await click('主机');
  await click('编辑主机');
  await field('maxWriters').fill('3');
  await click('保存主机');
  assert.match(await note.innerText(), /并发/);
  assert.equal(saves.length, 1);
  await field('maxWriters').fill('2');
  await click('保存主机');
  await click('项目');
  const text = await page.locator('main').innerText();
  assert.match(text, /可分析|分析.*就绪/);
  assert.match(text, /私有依赖/);
  assert.match(text, /登录/);
  assert.doesNotMatch(text, /mock drive|SECRET/);
  await click('新建实例');
  await field('workspaceId').fill('ws-new');
  await field('repoKey').fill('e'.repeat(64));
  await field('preferred').check();
  await click('保存实例');
  assert.match(await note.innerText(), /取消.*默认实例/);
  assert.equal(saves.length, 2);
  await field('preferred').uncheck();
  mode = 'lost';
  await click('保存实例');
  await page.getByText(/保存实例结果未知/).waitFor();
  assert.equal(await page.getByRole('button', { name: /重试原操作/ }).count(), 0);
  mode = 'ok';
  await click('查询原操作');
  await click('重试原操作 · 保存实例');
  await click('编辑实例');
  mode = 'conflict';
  await click('保存实例');
  await page.getByText(/修订冲突/).waitFor();
  assert.deepEqual(saves.map(s => [s.kind, s.expectedRevision]), [['template', 2], ['host', 3], ['instance', 0], ['instance', 0], ['instance', 1]]);
  assert.deepEqual(saves[0].value.requirements, requirements);
  assert.equal(saves[0].value.versionFamily, '5.3.x');
  assert.deepEqual(saves[1].value.roots, host.roots);
  assert.equal(saves[1].value.maxWriters, 2);
  assert.equal(saves[2].value.instanceId, undefined);
  assert.deepEqual(saves[2], saves[3]);
  for (const save of saves) {
    assert.match(save.operationId, /^op_[0-9a-f]{32}$/);
    assert.equal(save.value.revision, undefined);
  }
  mode = 'expiring';
  await click('刷新');
  await page.getByText(/分析.*就绪/).first().waitFor();
  await page.getByText(/已过期/).first().waitFor();
  assert.doesNotMatch(await page.locator('main').innerText(), /分析.*就绪/);
  mode = 'stale';
  await click('刷新');
  await page.getByText(/已过期/).first().waitFor();
  assert.doesNotMatch(await page.locator('main').innerText(), /分析.*就绪/);
  mode = 'multiple';
  await click('刷新');
  await page.getByText(/ws-other/).waitFor();
  assert.match(await page.locator('main').innerText(), /尚未检测/);
  await field('filter').fill('other');
  assert.doesNotMatch(await page.locator('main').innerText(), /ws-demo/);
  assert.match(await page.locator('main').innerText(), /ws-other/);
  mode = 'denied';
  await click('刷新');
  await page.getByText(/授权已失效/).waitFor();
  assert.doesNotMatch(await page.locator('main').innerText(), /ws-demo|SECRET/);
  mode = 'legacy';
  await click('刷新');
  await page.getByText(/不支持/).waitFor();
  assert.equal(await page.getByRole('button', { name: '模板', exact: true }).isDisabled(), true);
  mode = 'empty';
  await click('刷新');
  await page.getByText(/暂无已获授权/).waitFor();
  await click('模板');
  assert.equal(await page.getByRole('button', { name: '新建模板' }).count(), 0);
  mode = 'initial';
  await click('刷新');
  await click('模板');
  await click('新建模板');
  await field('projectId').fill('demo');
  await field('versionFamily').fill('4.5.x');
  await page.getByLabel('Windows').check();
  await page.locator('summary').filter({ hasText: '测试附加检查' }).click();
  await page.locator('[name="test"][value="poetry"]').check();
  await click('保存模板');
  await click('主机');
  await click('新建主机');
  await field('platform').selectOption('win32');
  await field('arch').selectOption('x64');
  await click('保存主机');
  await page.getByText(/已保存/).waitFor();
  assert.deepEqual(saves.slice(5).map(s => [s.kind, s.expectedRevision]), [['template', 0], ['host', 0]]);
  assert.equal(saves[5].value.templateId, undefined);
  assert.deepEqual(saves[5].value.requirements.test, ['poetry']);
  assert.equal(saves[6].value.hostId, hostId);
  assert.deepEqual(saves[6].value.roots, [{ ref: 'project.root' }, { ref: 'workspace.worktreeRoot' }]);
  for (const call of calls) {
    assert.ok([api + 'list', api + 'save', environmentReceiptPath].includes(call.path));
    if (call.path !== environmentReceiptPath) assert.ok(parseEnvironmentRequest(call.path.slice(api.length), call.data));
    assert.equal(call.body, platformCanonicalJson(call.data));
    assert.equal(call.method, 'POST');
    assert.equal(call.headers['x-cetus-environments'], 'environments/v1');
    assert.equal(call.headers['x-csrf-token'], csrf);
    assert.equal(call.headers['content-type'], 'application/json');
  }
  assert.deepEqual(errors, []);
});
