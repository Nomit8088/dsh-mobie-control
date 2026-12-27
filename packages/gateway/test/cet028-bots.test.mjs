import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { BOT_MIN_APP_VERSION, BOT_QUOTA_BOUNDS, DEFAULT_BOT_ACCOUNT_PERMISSIONS, DEFAULT_BOT_ACCOUNT_QUOTAS } from '@dsh-mobile/protocol';
import { platformId } from '../lib/platform-common.js';
import { handleConsoleBrandAsset } from '../lib/platform-console-brand.js';
import { consoleAccountBots } from '../lib/platform-console-personal-bots.js';
import { controlAckResultDigest } from '../lib/platform-control-helpers.js';
import { wholeDomainConsent } from '../lib/platform-fixed-domain.js';
import { safeHeaders } from '../lib/platform-http-wire.js';
import { platformServices } from '../lib/platform-server.js';
import { ed25519Fingerprint, PlatformSigning } from '../lib/platform-signing.js';
import { PlatformStore } from '../lib/platform-store.js';
import { PlatformWeb } from '../lib/platform-web.js';

const { chromium } = createRequire(new URL('../../bot-runtime/package.json', import.meta.url))('playwright-core');
const origin = 'https://console.example.test';
const nodes = ['1', '2'].map(n => 'bn_' + n.repeat(32));
const now = 1800000000000;
const policy = { nodeId: nodes[0], expectedRevision: 0, status: 'enabled', canCreate: true, limit: 32,
  permissions: DEFAULT_BOT_ACCOUNT_PERMISSIONS, allowedModels: [], defaultModel: null, quotas: DEFAULT_BOT_ACCOUNT_QUOTAS };

async function fixture(t, sign = false) {
  const root = mkdtempSync(join(tmpdir(), 'cet028-bots-'));
  const store = new PlatformStore({ dbPath: join(root, 'test.sqlite'), witnessPath: join(root, 'witness.sqlite'),
    initialize: true, origin, clock: { wall: () => now, monotonic: () => 0 } });
  t.after(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  const signing = sign ? new PlatformSigning(store, generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' })) : undefined;
  signing?.initialize();
  const { bots, auth, control } = platformServices(store, undefined, signing);
  const issue = auth.bootstrap('admin', '管理员');
  await auth.completeCredential(issue.token, 'ExampleTestPass123!', 'fixture', 'activate');
  const session = auth.openWeb(await auth.authenticate('admin', 'ExampleTestPass123!', 'fixture'));
  const { principal } = session, admin = principal.account.accountId;
  const context = { principal, csrf: 'fixture' };
  for (const [i, nodeId] of nodes.entries()) {
    bots.registerNode({ schemaVersion: 1, nodeId, publicKey: Buffer.alloc(32, i + 1).toString('base64url'), displayName: '同名托管节点',
      transport: 'public-wss', endpoint: 'wss://bots.example.test/bot/v1', tlsSpkiSha256B64: null, runtimeVersion: '1.0.0' });
    bots.approveNode(admin, { nodeId, approved: true, expectedRevision: 0, operationId: platformId('op_') });
    store.transaction(time => bots.reportCatalog(nodeId, { schemaVersion: 1, reportRevision: 1,
      capabilities: { webSearch: true, webRead: true, browser: false, schedules: false, googleConnector: false, computer: !i, dshDispatch: true },
      models: ['a', 'b'].map(s => ({ id: `pool${i}/${s}`, displayName: '同名模型', source: 'config', inputModalities: ['text'] })) }, time));
  }
  const addAccount = (username, displayName = '同名成员') => auth.createAccount(principal,
    { username, displayName, role: 'user', requestId: platformId('op_') }).account;
  const addBot = (owner, index, state, label = '同名助手') => store.db.prepare(`INSERT INTO platform_bot_personal_items
    (node_id,bot_id,owner_account_id,display_name,avatar,current_operation_id,state,revision,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,1,?,?)`).run(nodes[0], 'bot_' + String(index).padStart(32, '0'), owner, label, 'star:teal', platformId('op_'), state, now, now);
  return { store, auth, bots, control, admin, context, session, addAccount, addBot };
}

test('A43 B20 M19 historical binding and quota count agree with the service for each state', async t => {
  const { bots, admin, context, addAccount, addBot } = await fixture(t);
  const errors = [];
  for (const [i, state] of ['none', 'deleted', 'failed', 'ready', 'disabled', 'deleting', 'preparing'].entries()) {
    const { accountId } = addAccount('owner' + i);
    bots.setAccountBotPolicy(admin, accountId, policy);
    if (i) addBot(accountId, i, state);
    const view = bots.accountBotView(accountId, now);
    assert.equal(view.used, i < 3 ? 0 : 1, state);
    assert.equal(view.bots.length, i ? 1 : 0, state);
    const html = consoleAccountBots(context, accountId, view);
    const choices = html.match(/<select id="bot-policy-node"[^>]*>([\s\S]*?)<\/select>/)[1];
    assert.equal(choices.includes(nodes[1]), !i, state);
    const move = () => bots.setAccountBotPolicy(admin, accountId, { ...policy, nodeId: nodes[1], expectedRevision: 1 });
    if (!i) assert.equal(move().policy.nodeId, nodes[1]);
    else {
      assert.throws(move, { status: 409, code: 'revision/conflict' });
      assert.equal(bots.accountBotView(accountId, now).policy.nodeId, nodes[0]);
      if (html.includes('删除全部 Bot') || !html.includes('历史记录') || !html.includes('不能直接更换')) errors.push(state);
    }
  }
  const overflowOwner = addAccount('oldbots').accountId;
  bots.setAccountBotPolicy(admin, overflowOwner, policy);
  for (let i = 10; i < 140; i++) addBot(overflowOwner, i, 'deleted');
  const history = bots.accountBotView(overflowOwner, now);
  assert.equal(history.used, 0);
  assert.equal(history.bots.length, 128);
  assert.equal(history.historyCount, 130);
  assert.match(consoleAccountBots(context, overflowOwner, history), /128 \/ 130 条历史记录/);
  assert.deepEqual(errors, [], 'explain the history lock without suggesting deletion');
});

test('A75 A77 B53 B54 B55 B56 confirm the selected machine and both revisions', () => {
  const account = { accountId: 'acc_' + '1'.repeat(22), username: 'owner', displayName: '同名成员' };
  const dshGrants = [0, 1, 2].map(i => ({ nodeId: nodes[0], hostId: 'h_' + String(i).repeat(32), name: '同名工作站', revision: i + 1,
    configPolicy: i === 2 ? null : { mandatory: !!i, revision: 7 + i, acknowledged: !i } }));
  const html = consoleAccountBots({ csrf: 'fixture' }, account.accountId,
    { nodes: [], bots: [], policy: null, used: 0, dayKey: '2027-01-15', usageToday: null }, { dshGrants, account });
  const forms = [...html.matchAll(/<form [^>]*>[\s\S]*?<\/form>/g)].map(match => match[0]);
  for (const grant of dshGrants) {
    const target = forms.filter(form => form.includes(`value="${grant.hostId}"`));
    assert.equal(target.length, grant.configPolicy ? 2 : 1);
    for (const form of target) {
      const confirmation = /data-confirm="([^"]+)"/.exec(form)?.[1];
      for (const id of [account.accountId, grant.nodeId, grant.hostId]) assert.ok(confirmation?.includes(id), `missing ${id}`);
      if (form.includes('value="dsh-config"')) {
        assert.ok(form.includes(`name="expectedGrantRevision" value="${grant.revision}"`));
        assert.ok(form.includes(`name="expectedRevision" value="${grant.configPolicy.revision}"`));
        assert.match(confirmation, /主机确认/);
      } else assert.match(confirmation, /固定所有者.*App.*重新授权/);
    }
  }
});

// Send the browser's actual same-origin requests to the isolated Gateway, including form bodies and CSP.
async function browserFixture(t, f) {
  const web = new PlatformWeb(f.store, f.auth, f.control, undefined, undefined, undefined, f.bots);
  const browser = await chromium.launch(process.env.CETUS_TEST_REAL_CHROME === '1' ? { channel: 'chrome' } : {});
  const errors = [], writes = [];
  t.after(async () => { await browser.close(); assert.deepEqual(errors, []); });
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block', reducedMotion: 'reduce' });
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await page.context().addCookies([{ name: '__Host-cetus-platform', value: f.session.accessToken, url: origin, secure: true, httpOnly: true }]);
  await page.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    try {
      assert.equal(url.origin, origin);
      const body = request.postDataBuffer();
      if (body) writes.push(new URLSearchParams(body.toString()));
      const req = Readable.from(body ? [body] : []);
      req.method = request.method();
      req.headersDistinct = Object.fromEntries(Object.entries(await request.allHeaders()).map(([k, v]) => [k, [v]]));
      const headers = {};
      const res = { hasHeader: k => k in headers, getHeader: k => headers[k], setHeader: (k, v) => { headers[k] = v; },
        writeHead(status, extra) { this.status = status; Object.assign(headers, extra); }, end(data) { this.body = data; } };
      safeHeaders(res);
      assert.ok(await handleConsoleBrandAsset(req, res, url.pathname) || await web.handle(req, res, url.pathname));
      await route.fulfill({ status: res.status, headers, body: res.body });
    } catch (error) {
      errors.push(error.message);
      await route.abort();
    }
  });
  return { page, writes };
}

test('B16 B39 B40 filtered account page → server-scoped Bots → node drawer and back on desktop and mobile', async t => {
  const f = await fixture(t);
  const { page, writes } = await browserFixture(t, f);
  const long = '所属部门'.repeat(20);
  const owners = Array.from({ length: 26 }, (_, i) => f.addAccount('member' + String(i).padStart(2, '0'), i === 11 ? long : '同名成员'));
  for (const owner of owners) f.bots.setAccountBotPolicy(f.admin, owner.accountId, policy);
  const account = page.locator('[data-tab-panel=accounts]'), list = page.locator('[data-tab-panel=bots]');
  const keyword = account.locator('input[type=search]');
  const visible = panel => panel.locator('tbody tr:visible');
  const overflow = [];
  const checkWidth = async panel => {
    const sizes = await panel.locator('.frame').evaluate(el => ({ width: innerWidth, panel: el.closest('[data-tab-panel]').dataset.tabPanel,
      document: document.documentElement.scrollWidth - innerWidth, frame: el.scrollWidth - el.clientWidth }));
    if (sizes.document > 0 || sizes.frame > 1) overflow.push(sizes);
  };
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(origin + '/console/bots#tab-accounts');
    await keyword.fill('member 同名托管节点');
    assert.equal(await visible(account).count(), 25);
    await checkWidth(account);
    await account.getByRole('button', { name: '下一页' }).click();
    assert.equal(await visible(account).count(), 1);
    const ownerId = (await visible(account).locator('a[href*="/console/users/"]').first().getAttribute('href')).split('/').at(-1).split('#')[0];
    if (width === 1440) {
      for (let i = 1; i <= 26; i++) f.addBot(ownerId, i, i === 25 ? 'failed' : 'ready', i === 26 ? '次页独有' : '同名助手');
      f.addBot(ownerId, 27, 'deleted', '已删除不在清单');
      f.addBot(f.admin, 28, 'ready', '其他账号');
    }
    await visible(account).getByRole('link', { name: '查看 Bot', exact: true }).click();
    await page.waitForURL(`**/console/bots/list/${ownerId}/1#tab-bots`);
    assert.equal(await visible(list).count(), 25);
    assert.equal(await visible(list).filter({ hasText: '创建失败' }).count(), 1);
    assert.equal(await visible(list).filter({ hasText: '其他账号' }).count(), 0);
    assert.match(await list.innerText(), /26 条.*第 1 \/ 2 页/);
    await checkWidth(list);
    const search = list.locator('input[type=search]');
    await search.fill('次页独有');
    assert.equal(await visible(list).count(), 0);
    assert.match(await list.innerText(), /本页无匹配/);
    await search.fill('');
    await list.getByRole('link', { name: '下一页' }).click();
    await page.waitForURL(`**/console/bots/list/${ownerId}/2#tab-bots`);
    assert.match(await visible(list).innerText(), /次页独有/);
    const trigger = visible(list).getByText('同名托管节点', { exact: true });
    await trigger.click();
    const drawer = page.getByRole('dialog');
    assert.ok((await drawer.innerText()).includes(nodes[0]));
    assert.ok(!(await drawer.innerText()).includes(nodes[1]));
    assert.equal(await drawer.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
    assert.ok(await trigger.evaluate(el => el === document.activeElement));
    if (width === 390) {
      const action = visible(list).getByRole('button', { name: '停用此 Bot' });
      await action.click();
      assert.ok((await page.locator('#confirm-impact').innerText()).includes(ownerId));
      await page.keyboard.press('Escape');
      assert.equal(writes.length, 0);
      await action.click();
      await page.locator('#confirm-apply').click();
      await visible(list).getByText('已停用', { exact: true }).waitFor();
      assert.equal(new URL(page.url()).pathname, `/console/bots/list/${ownerId}/2`);
      assert.equal(writes.length, 1);
      const fields = Object.fromEntries(writes[0]);
      f.bots.disablePersonalBot(f.admin, ownerId, fields.nodeId, fields.botId, 1, fields.operationId);
      assert.throws(() => f.bots.disablePersonalBot(f.admin, ownerId, fields.nodeId, fields.botId, 1, platformId('op_')), { status: 409 });
      const after = f.bots.accountBotView(ownerId, now);
      assert.equal(after.bots.filter(bot => bot.state === 'disabled').length, 1);
      assert.equal(after.bots.filter(bot => bot.state === 'ready').length, 24);
      assert.equal(after.used, 25);
      assert.match(await visible(list).innerText(), /缺少 Bot 登记/);
    }
    await page.locator('[data-tab-target=accounts]').click();
    assert.equal(await keyword.inputValue(), 'member 同名托管节点');
    assert.equal(await visible(account).count(), 1);
    assert.ok((await visible(account).innerHTML()).includes(ownerId));
    await keyword.fill('member11');
    assert.ok((await visible(account).innerText()).includes(long));
    await checkWidth(account);
    await keyword.fill('never-matches');
    assert.equal(await visible(account).count(), 0);
    await keyword.fill('');
    assert.equal(await visible(account).count(), 25);
    await page.locator('[data-tab-target=nodes]').click();
    const nodeRows = page.locator('[data-tab-panel=nodes] tbody tr');
    await nodeRows.filter({ hasText: nodes[1] }).getByRole('link', { name: '查看 Bot' }).click();
    await page.waitForURL(`**/list/${nodes[1]}/1#tab-bots`);
    assert.match(await list.innerText(), /此范围内暂无 Bot/);
    await page.locator('[data-bot-scope]').selectOption(`/console/bots/list/${nodes[0]}/1#tab-bots`);
    await page.waitForURL(`**/list/${nodes[0]}/1#tab-bots`);
    assert.match(await list.innerText(), /共 27 条/);
    assert.match(await page.locator('[aria-label="Bot 运行概况"]').innerText(), /26 个 Bot 占用名额/);
  }
  assert.deepEqual(overflow, []);
});

test('A42 A56 A59–A71 B36 B37 select a pool, validate all quotas, save and reject a stale policy', async t => {
  const f = await fixture(t);
  const { page, writes } = await browserFixture(t, f);
  await page.setViewportSize({ width: 390, height: 844 });
  const path = origin + '/console/users/' + f.admin;
  await page.goto(path + '#personal-bots');
  const editor = page.locator('[data-bot-policy-form]');
  const edit = () => page.locator('#bot-policy summary').click();
  await edit();
  assert.equal(await page.getByRole('dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  const computer = editor.locator('[name=permComputer]'), node = editor.locator('[name=nodeId]');
  const defaultModel = editor.locator('[name=defaultModel]');
  const all = () => editor.getByRole('button', { name: '全选' }).click();
  const save = () => editor.getByRole('button', { name: '保存账号 Bot 策略' }).click();
  await computer.check();
  await all();
  await defaultModel.selectOption('pool0/b');
  await editor.locator('[value="pool0/b"][type=checkbox]').uncheck();
  assert.equal(await defaultModel.inputValue(), '');
  await node.selectOption(nodes[1]);
  assert.equal(await computer.isVisible(), false);
  assert.equal(await computer.isDisabled(), true);
  assert.equal(await computer.isChecked(), false);
  assert.equal(await editor.locator('[value="pool0/a"][type=checkbox]').isDisabled(), true);
  await all();
  await editor.getByRole('button', { name: '清空' }).click();
  assert.equal(await defaultModel.locator('option').count(), 1);
  await all();
  await defaultModel.selectOption('pool1/b');
  const quotas = {};
  for (const [key, { min, max }] of Object.entries({ limit: { min: 1, max: 32 }, ...BOT_QUOTA_BOUNDS })) {
    const field = editor.locator(`[name="${key}"]`);
    for (const value of [min - 1, min, max + 1, max]) {
      await field.fill(String(value));
      assert.equal(await field.evaluate(input => input.validity.valid), value === min || value === max, key);
    }
    if (key !== 'limit') quotas[key] = max;
  }
  await editor.locator('[name=permConnectors]').uncheck();
  await editor.locator('[name=permEnterpriseConnectors]').check();
  await editor.locator('[name=permIntranetConnectors]').check();
  await editor.locator('[name=permSearch]').uncheck();
  await editor.locator('[name=permBrowser]').check();
  await editor.locator('[name=permSchedules]').check();
  await editor.locator('[name=canCreate]').selectOption('no');
  await save();
  assert.match(await page.locator('#confirm-impact').innerText(), /总开关已关闭/);
  await page.keyboard.press('Escape');
  assert.equal(writes.length, 0);
  await save();
  await page.locator('#confirm-apply').click();
  await page.waitForURL(path + '#bot-saved-first');
  assert.ok((await page.locator('#bot-saved-first').innerText()).includes(BOT_MIN_APP_VERSION));
  assert.equal(await page.locator('#personal-bots .usage-card progress').count(), 0);
  const saved = f.bots.accountBotView(f.admin, now).policy;
  assert.equal(saved.revision, 1);
  assert.equal(saved.canCreate, false);
  assert.equal(saved.nodeId, nodes[1]);
  assert.deepEqual(saved.allowedModels, ['pool1/a', 'pool1/b']);
  assert.equal(saved.defaultModel, 'pool1/b');
  assert.deepEqual(saved.quotas, quotas);
  assert.equal(saved.permissions.connectors, false);
  assert.equal(saved.permissions.search, false);
  assert.equal(saved.permissions.browser, true);
  assert.equal(saved.permissions.schedules, true);
  assert.equal(saved.permissions.enterpriseConnectors, true);
  assert.equal(saved.permissions.intranetConnectors, true);
  assert.equal(writes[0].has('permComputer'), false);
  await edit();
  f.bots.setAccountBotPolicy(f.admin, f.admin, { ...saved, expectedRevision: 1, limit: 7 });
  await editor.locator('[name=limit]').fill('9');
  await save();
  const conflict = page.waitForResponse(r => r.status() === 409);
  await page.locator('#confirm-apply').click();
  await conflict;
  assert.equal(f.bots.accountBotView(f.admin, now).policy.limit, 7);
  assert.equal(writes.length, 2);
  await page.getByRole('link', { name: '返回账号 Bot 权限' }).click();
  await page.waitForURL(path + '#tab-bots');
  assert.ok((await page.locator('#personal-bots').innerText()).includes('0 / 7'));
});

test('B07 B10 B11 B12 B46 B47 isolate same-name nodes and groups through cancel, stale revision and confirmed retirement', async t => {
  const f = await fixture(t);
  const { page, writes } = await browserFixture(t, f);
  const addGroup = id => {
    const group = platformId('grp_');
    f.store.db.prepare(`INSERT INTO platform_bot_groups VALUES(?,?,?,'unpublished title','active',1,1,1,?,?)`).run(group, id, f.admin, now, now);
    f.store.db.prepare(`INSERT INTO platform_bot_group_members VALUES(?,?,'owner','active',1,NULL,?,?)`).run(group, f.admin, now, now);
    return group;
  };
  const [first, other, remaining] = [nodes[0], nodes[1], nodes[0]].map(addGroup);
  assert.equal(f.bots.accountBotView(f.admin, now).groupImpact.owned, 3);
  const base = origin + '/console/bots';
  const groups = page.locator('#shared-groups');
  const accept = () => page.locator('#confirm-apply').click();
  const dismiss = () => page.keyboard.press('Escape');
  await page.goto(base + '#shared-groups');
  assert.doesNotMatch(await groups.textContent(), /unpublished title/);
  const dissolve = () => groups.locator('tr').filter({ hasText: first }).getByRole('button', { name: '解散群聊' }).click();
  await dissolve();
  assert.ok((await page.locator('#confirm-impact').innerText()).includes(first));
  await dismiss();
  assert.equal(writes.length, 0);
  await dissolve();
  f.store.db.prepare('UPDATE platform_bot_groups SET revision=2 WHERE group_id=?').run(first);
  await accept();
  await page.getByRole('link', { name: '返回跨账号群聊' }).click();
  assert.equal(f.bots.groups.adminGroups().length, 3);
  await dissolve();
  await accept();
  await groups.locator('tr').filter({ hasText: first }).waitFor({ state: 'detached' });
  await page.waitForURL(base + '#shared-groups');
  assert.equal(f.bots.groups.adminGroups().length, 2);
  assert.equal(f.store.db.prepare('SELECT status FROM platform_bot_group_members WHERE group_id=?').get(first).status, 'removed');
  const path = '#node-' + nodes[0];
  await page.goto(base + path);
  const drawer = page.locator('dialog[open].drawer');
  const current = id => f.bots.consoleBotNodes(f.admin, now).find(node => node.nodeId === id);
  const initial = current(nodes[0]);
  assert.equal(initial.groupCount, 1);
  assert.ok((await drawer.innerText()).includes(initial.keyFingerprint));
  const pause = () => drawer.getByRole('button', { name: '暂停节点' }).click();
  await pause();
  assert.match(await page.locator('#confirm-impact').innerText(), /重置本地审核名单与模型.*逐机授权/);
  await dismiss();
  assert.equal(writes.length, 2);
  await pause();
  await accept();
  const saved = base + '/saved' + path;
  await page.waitForURL(saved);
  assert.equal(current(nodes[0]).nodeEpoch, initial.nodeEpoch + 1);
  assert.equal(current(nodes[1]).status, 'enabled');
  await drawer.getByRole('button', { name: '重新启用' }).click();
  await accept();
  await drawer.getByRole('button', { name: '暂停节点' }).waitFor();
  assert.equal(current(nodes[0]).nodeEpoch, initial.nodeEpoch + 2);
  await drawer.getByRole('button', { name: '撤回批准' }).click();
  await accept();
  await drawer.getByRole('button', { name: '批准接入' }).waitFor();
  assert.equal(current(nodes[0]).approval, 'rejected');
  await drawer.getByRole('button', { name: '批准接入' }).click();
  await accept();
  await drawer.getByRole('button', { name: '暂停节点' }).waitFor();
  assert.equal(current(nodes[0]).approval, 'approved');
  await drawer.locator('summary').filter({ hasText: '永久吊销节点' }).click();
  const input = drawer.locator('[name=confirmNodeId]');
  await input.fill(nodes[1]);
  assert.equal(await input.evaluate(el => el.checkValidity()), false);
  await input.fill(nodes[0]);
  await drawer.getByRole('button', { name: '确认永久吊销' }).click();
  await accept();
  await drawer.getByText('节点已永久吊销', { exact: false }).waitFor();
  assert.equal(current(nodes[0]).status, 'revoked');
  assert.equal(current(nodes[1]).groupCount, 1);
  assert.deepEqual(f.bots.groups.adminGroups().map(group => group.groupId), [other]);
  assert.equal(f.store.db.prepare('SELECT status FROM platform_bot_groups WHERE group_id=?').get(remaining).status, 'dissolved');
  await drawer.getByRole('link', { name: '查看审计' }).click();
  await page.waitForURL(origin + '/console/audit/' + nodes[0]);
  const audit = page.locator('main .table-card tbody');
  assert.ok((await audit.innerText()).includes(nodes[0]));
  assert.ok(!(await audit.innerText()).includes(nodes[1]));
});

test('M18 A41 A44 A47 A78 separate usage and delete ACK from quota and historical binding', async t => {
  const { bots, admin, context, addAccount, addBot } = await fixture(t, true);
  const invitee = addAccount('invited');
  bots.setAccountBotPolicy(admin, admin, { ...policy, canCreate: false });
  bots.setAccountBotPolicy(admin, invitee.accountId, policy);
  const revision = bots.consoleBotNodes(admin, now)[0].desiredRevision;
  const projected = bots.appliedSnapshot(nodes[0], revision).accountPolicies;
  assert.equal(projected.find(p => p.accountId === invitee.accountId).status, 'disabled');
  assert.equal(projected.find(p => p.accountId === admin).status, 'enabled');
  assert.equal(bots.personalAppDirectory(admin, now).creation, null);
  const read = () => bots.accountBotView(admin, now);
  const render = () => consoleAccountBots(context, admin, read(), { account: context.principal.account, botNodes: bots.consoleBotNodes(admin, now) });
  assert.match(render(), /今日尚无用量上报/);
  bots.reportUsage(nodes[0], { schemaVersion: 1, dayKey: read().dayKey,
    accounts: [{ accountId: admin, updatedAt: now, turnsCount: 0, tokensUsed: 0, browserPages: 0, searchCalls: 0, activeSchedules: 0 }] }, now);
  assert.equal((render().match(/<progress /g) ?? []).length, 5);
  assert.equal(bots.accountBotView(admin, now + 86400000).usageToday, null);
  for (const [i, outcome] of ['applied', 'failed'].entries()) {
    addBot(admin, i, 'ready');
    const { nodeId, botId } = read().bots.find(item => item.state === 'ready');
    const operationId = platformId('op_');
    const deleting = bots.mutatePersonalBot(admin, { type: 'delete', nodeId, botId, operationId, expectedRevision: 1 }, now);
    assert.equal(deleting.state, 'deleting');
    assert.equal(read().used, 1);
    assert.match(render(), /已排队，等待节点确认/);
    bots.syncPersonalBots(nodeId, { schemaVersion: 1, acknowledgements: [{ operationId, botId, revision: deleting.revision,
      status: outcome, descriptor: null, error: i ? 'apply-failed' : null }] }, now);
    const item = read().bots.find(bot => bot.botId === botId);
    assert.equal(item.state, i ? 'disabled' : 'deleted');
    assert.equal(item.operationStatus, outcome);
    assert.equal(read().used, i);
    assert.equal(read().historyCount, i + 1);
    if (i) {
      assert.match(render(), /最近操作失败/);
      assert.doesNotMatch(render(), /<button[^>]*>重新启用/);
    }
  }
});

test('A45 A58 B21 B45 loss of group access dissolves only owned groups and never restores old membership', async t => {
  const f = await fixture(t);
  const { admin, store, bots, addAccount } = f;
  const peer = addAccount('groupowner');
  const rights = { ...policy, canCreate: false, permissions: { ...policy.permissions, multiUserGroups: true } };
  bots.setAccountBotPolicy(admin, admin, rights);
  const owned = platformId('grp_'), joined = platformId('grp_');
  for (const [id, owner] of [[owned, admin], [joined, peer.accountId]]) {
    store.db.prepare(`INSERT INTO platform_bot_groups VALUES(?,?,?,'private','active',1,1,1,?,?)`).run(id, nodes[0], owner, now, now);
    for (const member of [admin, peer.accountId]) {
      store.db.prepare(`INSERT INTO platform_bot_group_members VALUES(?,?,?,'active',1,NULL,?,?)`)
        .run(id, member, member === owner ? 'owner' : 'member', now, now);
    }
  }
  const impact = () => ({ ...bots.accountBotView(admin, now).groupImpact });
  assert.deepEqual(impact(), { owned: 1, joined: 1 });
  const { page, writes } = await browserFixture(t, f);
  const path = origin + '/console/users/' + admin;
  await page.goto(path + '#tab-bots');
  await page.locator('#bot-policy summary').click();
  await page.locator('#bot-policy-status').selectOption('disabled');
  await page.getByRole('button', { name: '保存账号 Bot 策略' }).click();
  const preview = await page.locator('#confirm-impact').innerText();
  assert.match(preview, /创建 1 个群，加入 1 个群/);
  assert.match(preview, /重新授权不会恢复/);
  assert.equal(writes.length, 0);
  await page.locator('#confirm-apply').click();
  await page.waitForURL(path + '#bot-saved');
  assert.equal(writes.length, 1);
  assert.deepEqual(bots.groups.adminGroups().map(group => group.groupId), [joined]);
  assert.deepEqual(impact(), { owned: 0, joined: 0 });
  bots.setAccountBotPolicy(admin, admin, { ...rights, expectedRevision: 2 });
  assert.deepEqual(impact(), { owned: 0, joined: 0 });
});

test('B49–B59 A73–A77 Q08 one of two identical hosts, forced policy, delayed ACK, fallback and revoke', async t => {
  const f = await fixture(t, true);
  const { control, bots, admin } = f, nodeId = nodes[0];
  bots.setAccountBotPolicy(admin, admin, { ...policy, permissions: { ...policy.permissions, dshDispatch: true } });
  const accountId = admin;
  function enableHost(n) {
    const publicKey = Buffer.alloc(32, n).toString('base64url');
    const hostId = 'h_' + ed25519Fingerprint(publicKey).slice(0, 32), domainId = String(n).repeat(64);
    control.registerHost({ hostId, publicKey, displayName: '同名电脑', description: '', osVersion: 'macOS',
      dshVersion: '1', bridgeVersion: '1', fixedOwnerDomainId: domainId,
      endpoint: { socketUrl: `wss://100.64.0.${n}:8443/mobile/v3`, tlsSpkiSha256B64: Buffer.alloc(32, n).toString('base64') },
      botDshEndpoint: `wss://host${n}.tailnet.ts.net:8443/mobile/bot-v1` });
    let cursor = 0;
    function acknowledge() {
      let delivery;
      while ((delivery = control.poll(hostId, cursor, 1).deliveries[0])) {
        const ack = { operationId: delivery.operationId, controlCursor: delivery.cursor, status: 'applied', resultRevision: delivery.desiredRevision, error: null };
        control.ack(hostId, { ...ack, resultDigest: controlAckResultDigest(hostId, delivery, ack) });
        cursor = delivery.cursor;
      }
    }
    control.submit(admin, { operationId: platformId('op_'), type: 'instance.approval.set', expectedRevision: 0, payload: { hostId, approved: true } });
    control.claimFixedOwner(admin, { hostId, ownerAccountId: accountId, domainId, operationId: platformId('op_'), expectedRevision: 1, consent: wholeDomainConsent });
    acknowledge();
    control.submit(admin, { operationId: platformId('op_'), type: 'instance.member.set', expectedRevision: 2, payload: { hostId, accountId, status: 'enabled' } });
    acknowledge();
    control.setBotDshGrant(accountId, { nodeId, hostId, enabled: true, expectedRevision: 0, registrationId: platformId('reg_') });
    acknowledge();
    return { hostId, acknowledge };
  }
  const primary = enableHost(3), peer = enableHost(4);
  const snapshot = () => control.botDsh.activeForConsole(accountId, now);
  const peerGrant = snapshot().find(g => g.hostId === peer.hostId);
  const { page, writes } = await browserFixture(t, f);
  const path = origin + '/console/users/' + accountId;
  const primaryRow = page.locator('#personal-bots tr').filter({ hasText: primary.hostId });
  const approve = () => page.locator('#confirm-apply').click();
  const takeAction = async name => {
    await primaryRow.getByRole('button', { name, exact: true }).click();
    const prompt = await page.locator('#confirm-impact').innerText();
    assert.ok(prompt.includes(primary.hostId) && !prompt.includes(peer.hostId));
    assert.ok(prompt.includes(accountId) && prompt.includes(nodeId));
  };
  const lease = () => control.botDsh.lease(nodeId, bots.consoleBotNodes(admin, now)[0].keyFingerprint,
    { accountId, hostId: primary.hostId, grantEpoch: 1 }, now);
  const original = lease();
  await page.goto(path + '#tab-bots');
  await takeAction('强制派发前配置');
  await approve();
  await page.waitForURL(path + '#dsh-saved');
  assert.match(await primaryRow.innerText(), /策略版本 1 · 已提交，待主机确认/);
  assert.throws(lease, { code: 'permission/denied' });
  primary.acknowledge();
  await page.getByRole('link', { name: '刷新策略与主机回执' }).click();
  await primaryRow.getByText('策略版本 1 · 主机已确认生效').waitFor();
  assert.match(await primaryRow.innerText(), /策略版本 1 · 主机已确认生效/);
  assert.throws(lease, { code: 'permission/denied' });
  await takeAction('恢复兼容旧派发');
  await approve();
  await primaryRow.getByText('策略版本 2 · 已提交，待主机确认').waitFor();
  assert.throws(lease, { code: 'permission/denied' });
  primary.acknowledge();
  assert.ok(lease().policyRevision > original.policyRevision);
  await page.reload();
  await takeAction('撤销授权');
  await page.keyboard.press('Escape');
  assert.equal(writes.length, 2);
  assert.equal(snapshot().length, 2);
  await takeAction('撤销授权');
  await approve();
  await page.waitForURL(path + '#dsh-revoked');
  assert.deepEqual(snapshot(), [peerGrant]);
  assert.throws(lease, { code: 'permission/denied' });
  assert.equal(writes.length, 3);
});
