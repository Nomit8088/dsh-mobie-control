import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import {
  CAP_ENVIRONMENTS_V1, CAP_ENVIRONMENT_SETUP_V1, ENVIRONMENT_HEADER, ENVIRONMENT_SETUP_HEADER,
  ENVIRONMENT_PATHS, ENVIRONMENT_SETUP_PATHS, buildSetupRecipe, environmentDigest, parseEnvironmentSetupRequest, platformCanonicalJson,
} from '@dsh-mobile/protocol';
import { renderEnvironmentPage, environmentPage } from '../lib/platform-environment-web.js';
import { safeHeaders } from '../lib/platform-http-wire.js';

const { chromium } = createRequire(new URL('../../bot-runtime/package.json', import.meta.url))('playwright-core');
const origin = 'https://console.example.test';
const account = { accountId: 'acc_demo', username: 'owner', displayName: 'Owner', role: 'user' };
const template = { templateId: 'et_' + '1'.repeat(32), revision: 1, projectId: 'project', versionFamily: '5.x', platforms: ['darwin'],
  requirements: { inspect: [], test: ['uv'], deliver: [] } };
const hosts = ['a', 'b'].map(id => ({ hostId: 'h_' + id.repeat(32), revision: 1, platform: 'darwin', arch: 'arm64',
  roots: [{ ref: 'src', path: '/private/hidden' }, { ref: 'wt' }], worktreeRootRef: 'wt', maxParallel: 1, maxWriters: 1 }));
const instances = hosts.map(({ hostId }, i) => ({ hostId, instanceId: 'ei_' + String(i + 1).repeat(32), revision: 1, projectId: template.projectId,
  templateId: template.templateId, workspaceId: 'work-' + i, repoKey: 'e'.repeat(64), rootRef: 'src', runtime: 'native', preferred: true }));
const request = { recipeId: 'uv-python311-darwin', scope: 'test', target: { relativePath: 'target' } };
const available = { environmentRevision: 4, recipes: [{ recipeId: request.recipeId, scopes: ['inspect', 'test'] }] };
const setupHeaders = { [ENVIRONMENT_SETUP_HEADER]: CAP_ENVIRONMENT_SETUP_V1 };
const envHeaders = { [ENVIRONMENT_HEADER]: CAP_ENVIRONMENTS_V1 };
const runId = 'es_' + 'c'.repeat(32);
const recipe = buildSetupRecipe({ instance: instances[0], host: hosts[0], template, environmentRevision: 4 }, request);
const setupReceipt = '/api/v1/me/resources/environments/setup/receipt';
const acks = ['network-access', 'shared-registry'];
function run(state, changes = {}) {
  const now = Date.now();
  const occupied = ['approved','running','paused','waiting-login','waiting-manual','needs-verification','cancel-requested','rolling-back'].includes(state);
  return { state, runId, hostId: hosts[0].hostId, instanceId: instances[0].instanceId, createdAt: now, updatedAt: now,
    request, recipe, recipeDigest: 'a'.repeat(64), environmentRevision: 4, revision: 'f'.repeat(64),
    derived: { authority: 'active', approvable: state === 'previewed' }, occupied, sealed: false,
    ...(state === 'previewed' ? { preview: { observedAt: now, previewedAt: now, expiresAt: now + 600_000, previewDigest: 'b'.repeat(64),
      disk: 'sufficient', executor: 'enabled', steps: recipe.steps.map(({ stepId }) => ({ stepId, status: 'absent' })),
      risks: [], blocking: [], acknowledgements: acks } } : {}),
    ...(occupied ? { approval: { approvedAt: now, expiresAt: now + 600_000, approvalId: 'ea_' + '1'.repeat(32), acknowledgements: acks } } : {}), ...changes };
}
const status = (...items) => ({ headers: setupHeaders, json: { items, available } });

function documentResponse() {
  const headers = {};
  const res = { headers, hasHeader: key => key in headers, getHeader: key => headers[key], setHeader(key, value) { headers[key] = value; },
    writeHead(status, extra) { this.status = status; Object.assign(headers, extra); }, end(body) { this.body = body; } };
  safeHeaders(res);
  renderEnvironmentPage(res, { principal: { account, loginSessionId: 'ls_demo' }, csrf: 'env-csrf' });
  return { status: res.status, body: res.body, headers };
}

// The signed-in document and CSP are real. No request reaches a network or a host.
async function fixture(t, withClock = false) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  const errors = [], calls = [], writes = [];
  const f = { page, calls, writes, errors, items: [{ kind: 'template', value: template }, ...hosts.flatMap((value, i) => [
    { kind: 'candidate', value: { hostId: value.hostId } }, { kind: 'host', value },
    { kind: 'instance', value: instances[i], environmentRevision: 4, stale: true, readiness: {} },
  ])], status: () => ({ headers: setupHeaders, json: { items: [], available } }), write: () => ({ status: 502, body: 'private error' }) };
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === environmentPage) return route.fulfill(documentResponse());
    if (!url.pathname.startsWith('/api/')) return route.abort();
    const data = req.postDataJSON(), headers = req.headers();
    const method = Object.keys(ENVIRONMENT_SETUP_PATHS).find(key => ENVIRONMENT_SETUP_PATHS[key] === url.pathname);
    calls.push({ method: method ?? url.pathname, headers, data, body: req.postData() });
    assert.equal(headers['x-csrf-token'], 'env-csrf');
    assert.equal(req.postData(), platformCanonicalJson(data));
    if (url.pathname === ENVIRONMENT_PATHS.list) return route.fulfill(f.list?.(data) ?? { headers: envHeaders, json: { items: f.items } });
    if (url.pathname === setupReceipt) {
      const last = writes.at(-1);
      assert.equal(headers[ENVIRONMENT_SETUP_HEADER], CAP_ENVIRONMENT_SETUP_V1);
      assert.deepEqual(data, { operationId: last.data.operationId, digest: environmentDigest(last.data), method: last.method,
        hostId: hosts[0].hostId, instanceId: instances[0].instanceId, ...(last.data.runId ? { runId: last.data.runId } : {}) });
      return route.fulfill(f.receipt?.(data) ?? { headers: setupHeaders, json: { ...data, receipt: null } });
    }
    assert.ok(method && parseEnvironmentSetupRequest(method, data), url.pathname);
    assert.equal(headers[ENVIRONMENT_SETUP_HEADER], CAP_ENVIRONMENT_SETUP_V1);
    assert.equal(headers[ENVIRONMENT_HEADER], undefined);
    if (method === 'status') return route.fulfill(await f.status(data));
    writes.push({ method, data });
    const response = await f.write(method, data);
    return response ? route.fulfill(response) : route.abort();
  });
  f.button = name => page.getByRole('button', { name, exact: typeof name === 'string' });
  f.click = name => f.button(name).click();
  f.main = () => page.locator('main').innerText();
  f.open = index => f.button('初始化').nth(index).click();
  f.setRun = value => { f.status = data => data.instanceId === instances[1].instanceId ? status() : status(value); };
  f.prepare = async () => {
    await f.open(0);
    await page.locator('[name="relativePath"]').fill('target');
    await f.click('生成计划');
  };
  if (withClock) await page.clock.install();
  await page.goto(origin + environmentPage);
  await f.click('项目');
  return f;
}

test('CET-028 E40 keeps the original operation after a headerless 502 and requires a read before any resend', async t => {
  const f = await fixture(t);
  await f.prepare();
  await f.page.getByText(/结果未知|不支持初始化/).first().waitFor();
  const text = await f.main();
  assert.match(text, /结果未知/);
  assert.doesNotMatch(text, /不支持初始化|private error/);
  assert.ok(text.includes(f.writes[0].data.operationId));
  assert.equal(await f.button(/重试原操作/).count(), 0);
  assert.equal(f.writes.length, 1);
  f.receipt = () => ({ status: 404, body: '' });
  await f.click('查询原操作');
  await f.page.getByText(/网关不支持原号查询/).waitFor();
  assert.equal(await f.button(/重试原操作/).count(), 0);
  f.receipt = undefined;
  await f.click('查询原操作');
  await f.button(/重试原操作/).waitFor();
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.calls.slice(-2).map(c => c.method), [setupReceipt, 'status']);
  f.write = () => ({ headers: setupHeaders, json: run('awaiting-preview') });
  await f.click('重试原操作 · 生成计划');
  await f.page.getByText(/计划已生成/).waitFor();
  assert.deepEqual(f.writes[1], f.writes[0]);
  assert.deepEqual(f.errors, []);
});

test('CET-028 E41 opening another instance cannot submit the first instance’s pending plan', async t => {
  const f = await fixture(t);
  f.write = () => ({ status: 502, headers: setupHeaders, json: {} });
  await f.prepare();
  await f.page.getByText(/结果未知/).first().waitFor();
  await f.click('返回');
  await f.open(1);
  await f.page.getByRole('heading', { name: /初始化.*work-1/ }).waitFor();
  assert.equal(await f.button(/重试原操作/).count(), 0);
  assert.equal(await f.button('生成计划').count(), 0);
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].data.instanceId, instances[0].instanceId);
  await f.click('返回 work-0 核对原操作');
  f.setRun(run('awaiting-preview'));
  f.receipt = data => ({ headers: setupHeaders, json: { ...data, receipt: { runId, state: 'awaiting-preview' } } });
  await f.click('查询原操作');
  await f.page.getByText(/计划已生成/).waitFor();
  assert.equal(f.writes.length, 1);
  assert.equal(await f.button(/重试原操作/).count(), 0);
  assert.deepEqual(f.errors, []);
});

test('CET-028 E25 E40 E41 a late status, pending receipt or changed revision never enables another action', async t => {
  const f = await fixture(t), { page, click, button } = f;
  const started = Promise.withResolvers(), response = Promise.withResolvers();
  f.status = data => {
    if (data.instanceId !== instances[0].instanceId) return status();
    started.resolve();
    return response.promise;
  };
  await f.open(0);
  await started.promise;
  await click('返回');
  await f.open(1);
  await button('生成计划').waitFor();
  const arrived = page.waitForResponse(r => r.url().endsWith('/setup/status') && r.request().postDataJSON().instanceId === instances[0].instanceId);
  response.resolve(status(run('previewed')));
  await arrived;
  assert.equal(await button('确认并执行').count(),0);
  await click('返回');
  const current = run('waiting-manual');
  f.setRun(current);
  f.write = () => ({ headers:setupHeaders,json:{runId:'es_' + 'e'.repeat(32),state:'waiting-manual',resume:1} });
  await f.open(0);
  await click('已完成登记或人工步骤，继续');
  await page.getByText(/结果未知/).waitFor();
  f.receipt = data => ({ headers:setupHeaders,json:{...data,digest:'0'.repeat(64),receipt:null} });
  await click('查询原操作');
  await page.getByText(/未能核实原回执/).waitFor();
  assert.equal(await button(/重试原操作/).count(),0);
  f.receipt = undefined;
  f.setRun({...current,revision:'9'.repeat(64)});
  await click('查询原操作');
  await page.getByText(/当前条件已变化/).waitFor();
  assert.equal(await button(/重试原操作|取消初始化|已完成登记/).count(),0);
  assert.equal(f.writes.length,1);
  assert.equal(f.writes[0].method,'resume');
  assert.deepEqual(f.errors,[]);
});

test('CET-028 E30–41 E44 lost apply, resume, cancel and attest stay on their own run, action and original operation', async t => {
  const f = await fixture(t);
  const { page, click, button } = f;
  for (const [method, state, action, final] of [
    ['apply','previewed','确认并执行','approved'], ['resume','waiting-login','已完成登录，继续','waiting-login'],
    ['cancel','running','取消初始化','cancel-requested'], ['attest','needs-verification','结清并允许重新预览','abandoned'],
  ]) {
    const active = run(state);
    if (method === 'attest') Object.assign(active,{ sealed: true, evidence: { evidenceId: '3'.repeat(64), expiresAt: Date.now() + 120_000 } });
    f.setRun(active);
    f.write = () => null;
    const n = f.writes.length;
    await f.open(0);
    await button(action).waitFor();
    if (method === 'apply') {
      await click(action);
      assert.equal(f.writes.length, n);
      for (const input of await page.locator('[name=ack]').all()) await input.check();
      await page.locator('[name=ttl]').selectOption('3600000');
    }
    if (method === 'attest') {
      await click(action);
      assert.equal(f.writes.length, n);
      await page.locator('[name=confirmed]').check();
    }
    await click(action);
    if (method === 'cancel') {
      assert.equal(f.writes.length, n);
      await click('确认取消初始化');
    }
    await page.getByText(/结果未知/).waitFor();
    assert.equal(f.writes.length, n + 1);
    const first = f.writes.at(-1);
    assert.equal(first.method, method);
    assert.equal(first.data.runId, runId);
    if (method === 'apply') assert.equal(first.data.ttlMs, 3_600_000);
    await click('返回');
    await f.open(1);
    await button('返回 work-0 核对原操作').waitFor();
    assert.equal(await button(/重试原操作|查询原操作|生成计划/).count(), 0);
    await click('返回 work-0 核对原操作');
    await click('查询原操作');
    await button(/重试原操作/).waitFor();
    assert.equal(f.writes.length, n + 1);
    f.write = () => {
      const next = run(final);
      f.setRun(next);
      const approval = { ...next.approval, runId, hostId: hosts[0].hostId, accountId: account.accountId,
        recipeDigest: active.recipeDigest, previewDigest: active.preview?.previewDigest };
      return { headers: setupHeaders, json: { runId, state: final, approval, resume: 1 } };
    };
    await click(/重试原操作/);
    await page.locator('#environment-status').filter({hasText:/回执/}).waitFor();
    assert.equal(f.writes.length, n + 2);
    assert.deepEqual(f.writes.at(-1), first);
    await click('返回');
  }
  assert.deepEqual(f.errors, []);
});

test('CET-028 E25–30 E38–39 E46 E48–54 paginates 21 runs, finds one by ID and displays all seven steps on narrow screens', async t => {
  const f = await fixture(t), { page, click, button } = f;
  const modal = page.locator('#environment-drawer');
  const history = Array.from({ length: 21 }, (_, i) => run('rolled-back', { runId: 'es_' + i.toString(16).padStart(32, '0') }));
  const cursor = 'f'.repeat(64), old = history.at(-1);
  old.journal = { state: 'rolled-back', journalSeq: 17, steps: recipe.steps.map(({ stepId }, i) => ({ stepId, state: i ? 'rolled-back' : 'rollback-skipped',
    updatedAt: Date.now(), attempt: 2, reason: i ? undefined : 'external-change' })) };
  f.status = data => {
    if (data.runId) return status(...history.filter(r => r.runId === data.runId));
    if (data.instanceId === instances[1].instanceId) return status();
    if (data.cursor) { assert.equal(data.cursor, cursor); return status(old); }
    return { headers: setupHeaders, json: { items: history.slice(0, 20), available, nextCursor: cursor } };
  };
  await page.setViewportSize({ width: 360, height: 760 });
  await f.open(0);
  await button('加载更早记录').waitFor();
  assert.equal(await modal.getByText(/已回退 · es_/).count(), 20);
  for (const value of ['/test', 'a/b/c/d/e','d:/test','src/..','src/aux']) {
    await modal.locator('[name=relativePath]').fill(value);
    await click('生成计划');
    assert.match(await modal.innerText(), /合法相对路径/);
  }
  assert.equal(f.writes.length, 0);
  await click('加载更早记录');
  await modal.getByText(/运行记录 · 21/).waitFor();
  await modal.locator('[name=runId]').fill(old.runId);
  await modal.getByRole('button', { name: '查找运行' }).click();
  await modal.getByText(/步骤回执 · 序号 17/).waitFor();
  assert.deepEqual(f.calls.at(-1).data, { runId: old.runId, instanceId: instances[0].instanceId });
  await modal.getByText('计划详情 · 七步').click();
  assert.deepEqual(await modal.locator('ol > li > strong').allTextContents(), ['预检','工具','仓库','独立运行环境','依赖','工作区注册','自检']);
  const text = await modal.innerText();
  for (const name of ['卷','Git 登录','uv.lock','Python 3.11','工作区登记需人工撤销','仓库身份','仍占磁盘','检测到外部改动','未回退']) assert.ok(text.includes(name), name);
  assert.doesNotMatch(text, /private\/hidden/);
  assert.ok(await modal.evaluate(d => d.scrollWidth <= d.clientWidth + 1));
  assert.equal(await button(/确认并执行|取消初始化|生成计划/).count(), 0);
  await click('返回');
  await f.open(1);
  await modal.getByText('暂无初始化记录。').waitFor();
  assert.deepEqual(f.calls.at(-1).data, { instanceId: instances[1].instanceId });
  assert.equal(await button('加载更早记录').count(), 0);
  await click('刷新清单');
  await modal.waitFor({ state: 'hidden' });
  assert.equal(f.writes.length, 0);
  assert.deepEqual(f.errors, []);
});

test('CET-028 E29–32 E34–35 E37–39 E42–45 E47 stale preview, blocked checks, expired seal and revoked owner stay read-only', async t => {
  const f = await fixture(t,true), { page, click, button } = f;
  const modal = page.locator('#environment-drawer');
  const refresh = async (value, expected) => {
    f.setRun(value);
    await click('刷新初始化状态');
    await modal.getByText(expected).first().waitFor();
  };
  f.setRun(run('awaiting-preview'));
  await f.open(0);
  await modal.getByText(/等待主机只读预览/).waitFor();
  await click('取消初始化');
  assert.match(await modal.innerText(), /无需主机回收/);
  await click('暂不取消');
  const { preview } = run('previewed');
  for (const data of [{ executor:'disabled' }, { disk:'insufficient' }, { blocking:['occupancy-unknown'] },
    { steps:[{ stepId:'precheck',status:'unknown' },...preview.steps.slice(1)] },{ expiresAt:Date.now() - 1 }]) {
    await refresh(run('previewed',{preview:{...preview,...data}}), /预览有效至/);
    assert.equal(await button('确认并执行').count(), 0);
  }
  await refresh(run('previewed',{preview:{...preview,expiresAt:Date.now() + 60000}}), /预览有效至/);
  await button('确认并执行').waitFor();
  await page.clock.fastForward(62000);
  await modal.getByText(/预览已过期/).waitFor();
  assert.equal(await button('确认并执行').count(), 0);
  await refresh(run('waiting-manual'), /等待人工步骤/);
  assert.equal(await button('已完成登记或人工步骤，继续').count(), 1);
  await refresh(run('waiting-login',{ derived:{ authority:'active',reason:'approval-expired',approvable:false } }), /确认已过期/);
  assert.equal(await button('已完成登录，继续').count(), 0);
  await refresh(run('paused',{ contact:'offline',offlineMs:180000,lastContactAt:Date.now() - 180000,
    derived:{authority:'active',reason:'environment-changed',approvable:false} }), /离线约 3 分钟/);
  assert.match(await modal.innerText(), /配置已变更，不再下发/);
  assert.equal(await button('取消初始化').count(), 1);
  await refresh(run('cancel-requested'), /已请求取消/);
  assert.equal(await button(/取消初始化|生成计划/).count(), 0);
  await refresh(run('rolling-back'), /回退中/);
  assert.match(await modal.innerText(), /同卷隔离区/);
  await refresh(run('needs-verification',{ sealed:true,evidence:{ evidenceId:'4'.repeat(64),expiresAt:await page.evaluate(() => Date.now() + 60000) } }), /证据有效期/);
  await button('结清并允许重新预览').waitFor();
  await page.clock.fastForward(62000);
  await modal.getByText(/当前证据不可用/).waitFor();
  assert.equal(await button(/结清并允许|取消初始化|继续/).count(), 0);
  f.status = () => ({ headers:setupHeaders, json:{ available:{recipes:[]},items:[run('running',{derived:{authority:'revoked',reason:'revoked',approvable:false}})] } });
  await click('刷新初始化状态');
  await modal.getByText(/主机已失去授权/).waitFor();
  assert.doesNotMatch(await f.main(), /work-0|target|private\/hidden/);
  assert.equal(await button(/确认并执行|结清并允许|继续|生成计划/).count(), 0);
  assert.equal(f.writes.length, 0);
  assert.deepEqual(f.errors, []);
});

test('CET-028 E03 E19 E25 E32 E40 E47 distinguishes unsupported, conflict, server loss, revocation and expired login', async t => {
  const f = await fixture(t);
  const { page, click, button } = f;
  for (const result of [{ status: 404, body: '' }, { json: { items: [] } }]) {
    f.status = () => result;
    await f.open(0);
    await page.getByText(/当前网关不支持初始化/).waitFor();
    assert.equal(await button('生成计划').count(), 0);
    await click('返回');
  }
  f.status = () => status();
  f.write = () => ({ status: 409, headers: setupHeaders, json: { error: 'revision/conflict' } });
  await f.prepare();
  await page.getByText(/状态或修订已变化/).waitFor();
  assert.equal(await button(/重试原操作|查询原操作|生成计划/).count(), 0);
  await click('刷新初始化状态');
  await button('生成计划').waitFor();
  f.write = () => {
    f.status = () => ({ status: 503, body: '' });
    return { headers: setupHeaders, json: run('awaiting-preview') };
  };
  await page.locator('[name=relativePath]').fill('target');
  await click('生成计划');
  await page.getByText(/计划已生成.*初始化状态读取失败/).waitFor();
  assert.equal(await button(/重试原操作|查询原操作/).count(), 0);
  f.status = () => ({ status: 403, json: { detail: 'private' } });
  await click('刷新初始化状态');
  await page.getByText(/授权已失效/).waitFor();
  assert.doesNotMatch(await f.main(), /work-0|private|计划已生成/);
  f.list = () => ({ status: 401, json: {} });
  await click('刷新');
  await page.getByText(/登录已过期/).waitFor();
  assert.equal(await button('项目').isDisabled(), true);
  assert.equal(f.writes.length, 2);
  assert.deepEqual(f.errors, []);
});

test('CET-028 E02 E11–18 E21–23 paginated catalogue, local filters, detection and discard keep the original row', async t => {
  const f = await fixture(t), { page, click } = f;
  const cursor = '6'.repeat(64), first = Array.from({ length:20 }, (_, i) => ({ kind:'template', value:{...template,projectId:'extra-' + i,templateId:'et_' + i.toString(16).padStart(32,'0')} }));
  const modal = page.locator('#environment-drawer');
  f.items[1].value.displayName = 'Original laptop';
  Object.assign(f.items[3],{ stale:false,remainingMs:300000,observedRevision:4,
    readiness:{overall:'partial',inspect:'ready',test:'blocked',deliver:'unknown'}, probe:{ observedAt:Date.now(),branch:'main',head:'f'.repeat(40),checks:[
      {name:'task',state:'blocked'},{name:'git',state:'ready'},{name:'suiteEvidence',state:'unknown'} ] } });
  f.list = data => ({headers:envHeaders,json:data.cursor ? {items:f.items} : {items:first,nextCursor:cursor}});
  await click('刷新');
  await page.getByText(/模板 21/).waitFor();
  assert.deepEqual(f.calls.slice(-2).map(c=>c.data),[{}, {cursor}]);
  const filter = page.locator('[name=filter]');
  await filter.fill('NO-SUCH-WORKSPACE');
  await page.getByText('没有匹配的实例。').waitFor();
  await filter.fill(instances[0].instanceId.toUpperCase());
  await click('检测');
  const facts = await modal.innerText();
  for (const label of ['Original laptop','分析 · 就绪','测试 · 受阻','交付 · 未知','项目测试证据','Task','修改情况未知','main','ffffffffffff']) assert.ok(facts.includes(label),label);
  assert.doesNotMatch(facts, /private\/hidden/);
  await page.keyboard.press('Escape');
  assert.equal(await filter.inputValue(),instances[0].instanceId.toUpperCase());
  assert.equal(await page.evaluate(() => document.activeElement.textContent),'检测');
  await click('编辑实例');
  assert.equal(await modal.locator('[name=hostId] option').count(),1);
  assert.equal(await modal.locator('[name=runtime] option').count(),4);
  await modal.locator('[name=workspaceId]').fill('changed');
  page.once('dialog', dialog => dialog.dismiss());
  await page.keyboard.press('Escape');
  assert.equal(await modal.locator('[name=workspaceId]').inputValue(),'changed');
  await click('取消');
  assert.doesNotMatch(await f.main(),/changed|work-1/);
  await click('主机');
  await f.button(/已绑定项目/).first().click();
  assert.equal(await filter.inputValue(),hosts[0].hostId);
  await click('检测');
  await click('刷新清单');
  await modal.waitFor({state:'hidden'});
  await page.getByText(/模板 21/).waitFor();
  f.list = data => ({headers:envHeaders,json:{items:data.cursor ? f.items : first,nextCursor:cursor}});
  await click('刷新');
  await page.getByText(/清单分页不完整/).waitFor();
  assert.doesNotMatch(await f.main(), /work-0|原主机|模板 21/);
  f.list = data => data.cursor ? { status:502,body:'' } : {headers:envHeaders,json:{items:first,nextCursor:cursor}};
  await click('刷新');
  await page.getByText(/清单读取失败/).waitFor();
  assert.equal(f.writes.length,0);
  assert.ok(f.calls.every(c => c.method === ENVIRONMENT_PATHS.list));
  assert.deepEqual(f.errors,[]);
});

test('CET-028 E04–16 validates platforms, mappings, dependent roots, workspace identity and host-linked choices', async t => {
  const f = await fixture(t), { page, click, button } = f;
  const modal = page.locator('#environment-drawer'), input = name => modal.locator('[name="' + name + '"]');
  await click('模板');
  await click('编辑模板');
  assert.match(await modal.innerText(), /更新 2 台主机上 2 个可见实例/);
  assert.ok(await input('projectId').evaluate(el => el.readOnly));
  await input('versionFamily').fill('bad');
  assert.ok(await input('versionFamily').evaluate(el => !el.checkValidity()));
  await input('versionFamily').fill('5.3.x');
  await modal.getByLabel('macOS').uncheck();
  await click('保存模板');
  assert.match(await modal.innerText(), /请选择适用平台/);
  await modal.getByLabel('Windows').check();
  await click('保存模板');
  assert.match(await modal.innerText(), /不能移除已绑定/);
  await click('取消');
  await click('主机');
  assert.doesNotMatch(await f.main(),/private\/hidden/);
  await button('编辑主机').first().click();
  assert.equal(await input('hostId').locator('option').count(),1);
  assert.equal(await input('path').first().inputValue(),'/private/hidden');
  await input('path').first().fill('C:/wrong/platform');
  await click('保存主机');
  assert.match(await modal.innerText(), /第 1 行.*绝对路径/);
  await input('path').first().fill('');
  await click('添加根引用');
  await input('ref').last().fill('src');
  await click('保存主机');
  assert.match(await modal.innerText(),/第 3 行根引用重复/);
  await button('移除此行').last().click();
  await button('移除此行').first().click();
  await click('保存主机');
  assert.match(await modal.innerText(),/仍在使用根引用/);
  await button('移除此行').click();
  await click('保存主机');
  assert.match(await modal.innerText(),/至少保留一行/);
  await click('取消');
  await button('编辑主机').first().click();
  assert.equal(await input('ref').count(),2);
  await input('maxParallel').fill('1.5');
  assert.equal(await input('maxParallel').evaluate(el => el.checkValidity()),false);
  await input('maxParallel').fill('0');
  assert.equal(await input('maxParallel').evaluate(el => el.checkValidity()),false);
  await modal.evaluate(el => {
    const more = [...el.querySelectorAll('button')].find(b => b.textContent === '添加根引用');
    for (let i = 0; i < 34; i++) more.click();
  });
  assert.equal(await input('ref').count(),32);
  assert.equal(await button('添加根引用').isDisabled(),true);
  await click('取消');
  f.items[5].value = {...hosts[1],platform:'win32',roots:[{ref:'other'}]};
  await click('刷新');
  await click('项目');
  await click('新建实例');
  await input('workspaceId').fill('work-0');
  await input('repoKey').fill('no URL');
  assert.equal(await input('repoKey').evaluate(el => el.checkValidity()),false);
  await input('repoKey').fill('1'.repeat(64));
  await click('保存实例');
  assert.match(await modal.innerText(), /不能重复登记/);
  await input('hostId').selectOption(hosts[1].hostId);
  assert.equal(await input('rootRef').inputValue(),'other');
  assert.equal(await input('templateId').inputValue(),'');
  assert.match(await modal.innerText(), /没有匹配平台/);
  await click('保存实例');
  assert.match(await modal.innerText(), /选择与主机匹配/);
  assert.equal(f.writes.length,0);
  assert.deepEqual(f.errors,[]);
});
