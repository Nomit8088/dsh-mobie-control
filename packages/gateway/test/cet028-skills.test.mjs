import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test, { after, before } from 'node:test';
import { consoleSkills } from '../lib/platform-console-skills.js';

const { chromium } = createRequire(new URL('../../bot-runtime/package.json', import.meta.url))('playwright-core');
let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

const now = Date.UTC(2026, 1, 5, 12);
const principal = { account: { accountId: 'me', displayName: 'Admin', role: 'admin' }, loginSessionId: 'session' };
const health = { hostId: 'h_123456', enabled: true, configState: 'valid', platformControlEnabled: true, takenOver: true,
  gateway: 'supported', revoked: false, toolRegistered: true, approvalHookRegistered: true, nextAction: 'none', reportedAt: now };
const item = { skillId: 'skill_a', name: '示例甲', slug: 'alpha', ownerId: 'me', ownerKind: 'personal', revision: 7, role: 'maintain',
  publishMode: 'confirm', description: '说明', grants: [], targets: [], installs: [], candidates: [{ candidateId: 'candidate_a', version: '2', state: 'pending' }] };
const released = { ...item, currentReleaseId: 'release_b', currentVersion: '2', candidates: [], revision: 8 };
const diff = { files: [], scopeChanges: [], after: { name: '示例甲', description: '说明', version: '2', executors: ['dsh'], modelInvocable: true,
  resources: [], requiresSkills: [], requiredConnectors: [], platforms: ['linux'] } };
const preview = { confirmationId: 'confirmation_a', changeDigest: 'digest', revision: 7, expiresAt: now + 300000, diff };
const success = { revision: 8, state: 'published', releaseId: 'release_b' };
const unavailable = { status: 503, error: 'authority/unavailable' };

// All requests stay inside the browser fixture. Only the real console scripts run.
async function open(t, library, respond, names = { [health.hostId]: '我的电脑' }) {
  const page = await browser.newPage();
  t.after(() => page.close());
  const calls = [], errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  page.setDefaultTimeout(4000);
  await page.clock.install({ time: now - 10000 });
  await page.clock.pauseAt(now);
  await page.route('**/*', async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (path === '/console/skills') return route.fulfill({ contentType: 'text/html', body: consoleSkills({ principal, csrf: 'test' }, library, names) });
    if (!path.startsWith('/api/v1/admin/resources/skills/')) return route.abort();
    const method = path.split('/').at(-1), data = req.postDataJSON();
    calls.push({ method, data });
    const response = await respond(method, data);
    if (!response) return route.abort();
    if (response.text) return route.fulfill({ status: response.status, body: response.text });
    return route.fulfill({ status: response.status ?? 200, headers: { 'x-cetus-resources': 'resources/v1',
      ...(library ? { 'x-cetus-skill-library': 'resources/library/v1' } : {}) }, json: response });
  });
  const idle = () => page.locator('#skills:not([aria-busy])').waitFor();
  const click = async name => {
    const dialogs = page.locator('#skills dialog[open]');
    const scope = await dialogs.count() ? dialogs.last() : page;
    await scope.getByRole('button', { name, exact: true }).first().click();
    await idle();
  };
  const tab = name => page.getByRole('tab', { name, exact: true }).click();
  await page.goto('https://console.fixture.test/console/skills');
  await idle();
  return { page, calls, click, idle, tab, text: () => page.locator('main').innerText() };
}

for (const library of [false, true]) {
  test(`S20 ${library ? 'library' : 'standard'} keeps publication receipt when list fails and retries only the read`, async t => {
    let lists = 0;
    const { page, calls, click, tab, text } = await open(t, library, method => {
      if (method === 'list') return ++lists === 2 ? unavailable : { ...(library && { library }), items: [lists === 1 ? item : released] };
      return { preview, review: success, diff }[method];
    });
    if (await page.getByRole('tab').count()) await tab(library ? '冲突与待发布' : '候选审核');
    const publish = library ? '发布本机版' : '发布';
    await click('预览' + publish);
    await click('确认' + publish);
    const result = await text();
    assert.match(result, /列表未刷新/);
    for (const evidence of [publish + '成功', '修订 8', 'release_b', calls.find(c => c.method === 'review').data.operationId]) {
      assert.ok(result.includes(evidence), evidence);
    }
    assert.doesNotMatch(result, /未能取得可靠结果|结果未知|上次操作结果待核对/);
    assert.equal(await page.locator('#reconcile').isVisible(), false);
    assert.equal(await page.getByRole('button', { name: '确认' + publish }).count(), 0);
    await click('仅重读列表');
    assert.equal(lists, 3);
    assert.deepEqual(calls.filter(c => !['list', 'diff'].includes(c.method)).map(c => c.method), ['preview', 'review']);
    assert.doesNotMatch(await text(), /列表未刷新/);
  });
}

test('S40 age crosses exactly five minutes without fetching and preserves concurrent conflict', async t => {
  const edge = { ...health, reportedAt: now - 300000 };
  const { page, calls } = await open(t, true, () => ({ items: [], library: true, hostsHealth: [edge, {
    ...edge, hostId: 'h_654321', skillsCount: { managed: 1, conflict: 1, excluded: 0, unmanaged: 0 }, nextAction: 'resolve-conflicts',
  }] }));
  const panel = page.locator('#hosts-health');
  assert.doesNotMatch(await panel.innerText(), /心跳超时/);
  await page.clock.fastForward(1000);
  const updated = await panel.innerText();
  assert.match(updated, /心跳超时/);
  assert.match(updated, /有冲突/);
  assert.ok(updated.match(/心跳超时/g).length >= 2);
  assert.equal(calls.length, 1);
});

test('S18 S41 stale health is marked on a failed read, then a non-JSON 403 clears all restricted views', async t => {
  let reads = 0;
  const { page, click, text } = await open(t, true, () => [
    { items: [item], library: true, hostsHealth: [health] }, unavailable, { status: 403, text: 'Forbidden' },
  ][reads++]);
  await click('刷新');
  const old = await page.locator('#hosts-health').innerText();
  assert.match(old, /旧快照/);
  assert.match(old, /最后成功读取/);
  assert.doesNotMatch(old, /(?:^|\s)健康(?:\s|$)|暂无电脑上报/);
  await click('仅重读列表');
  assert.match(await text(), /权限/);
  assert.doesNotMatch(await page.locator('#skills').textContent(), /我的电脑|示例甲|暂无电脑上报|candidate_a/);
  assert.equal(await page.locator('#skills').getAttribute('data-hosts'), null);
});

test('S03 S35 empty personal page, isolated kind lookup failure and previous page keep the cursor', async t => {
  const { page, click, text, calls } = await open(t, true, (method, data) => {
    if (method === 'diff') return data.skillId === 'skill_b' ? unavailable : diff;
    if (!data.cursor) return { library: true, items: [{ ...released, ownerId: 'other' }], nextCursor: 'page2' };
    return { library: true, items: [released, { ...released, skillId: 'skill_b', name: '示例乙' },
      { ...released, skillId: 'skill_c', name: '示例丙' }], nextCursor: 'page3' };
  });
  assert.doesNotMatch(await text(), /暂无技能|示例甲/);
  await click('下一页');
  for (const part of ['示例甲', '示例乙', '种类暂不可读', '示例丙']) assert.ok((await text()).includes(part), part);
  assert.equal(await page.locator('#next').isVisible(), true);
  await click('上一页');
  assert.deepEqual(calls.filter(c => c.method === 'list').map(c => c.data.cursor), [undefined, 'page2', undefined]);
});

test('S17 S19 S20 lost preview keeps the same operation, rejects mismatched receipts and never commits on lookup', async t => {
  let lookup = 0, ticket;
  const { page, calls, click, idle, tab, text } = await open(t, false, method => {
    if (method === 'list') return lookup === 3 ? unavailable : { items: [item] };
    if (method === 'preview') return null;
    if (++lookup === 1) return { state: 'unknown' };
    return { state: 'succeeded', receipt: { ...ticket, parameterDigest: lookup === 2 ? 'wrong' : ticket.parameterDigest, result: preview } };
  });
  await tab('候选审核');
  await click('预览发布');
  ticket = await page.evaluate(() => JSON.parse(sessionStorage.getItem('skill-operation-' + document.getElementById('skills').dataset.session)));
  assert.deepEqual(Object.keys(ticket).sort(), ['method','operationId','parameterDigest']);
  assert.equal(ticket.method, 'preview');
  assert.equal(ticket.operationId, calls[1].data.operationId);
  await page.reload();
  await idle();
  await click('查询原操作');
  assert.match(await text(), /结果未知/);
  await click('预览发布');
  assert.equal(calls.filter(c => c.method === 'preview').length, 1);
  await click('查询原操作');
  assert.match(await text(), /参数摘要不匹配/);
  await click('查询原操作');
  assert.match(await text(), /原预览已生成，尚未提交/);
  assert.match(await text(), /列表未刷新/);
  assert.equal(await page.locator('#reconcile').isVisible(), false);
  assert.equal(await page.locator('#preview').isVisible(), false);
  assert.equal(calls.some(c => c.method === 'review'), false);
  for (const status of calls.filter(c => c.method === 'status')) assert.deepEqual(status.data, { method: ticket.method, operationId: ticket.operationId });
});

test('S09 S17 S42 S43 S44 three-way conflict preserves identities, cancels, expires and rejects only the selected candidate', async t => {
  const conflict = { ...released, candidates: [{ candidateId: 'candidate_a', version: '2', baseReleaseId: 'release_a', state: 'conflict' }, ...item.candidates.map(c => ({ ...c, candidateId: 'candidate_b' }))] };
  const threeWay = { baseId: 'release_a', theirsId: 'release_b', oursId: 'candidate_a',
    theirs: [{ change: 'added', path: 'references/first.md' }], ours: [{ change: 'modified', path: 'scripts/action.sh' }] };
  const { page, calls, click, tab, text } = await open(t, true, (method, data) => {
    if (method === 'list') return { library: true, items: [conflict] };
    if (method === 'preview') return { ...preview, diff: { ...diff, threeWay }, expiresAt: data.action === 'reject' ? now + 600000 : now + 300000 };
    if (method === 'review') return { state: 'rejected', revision: 9 };
    return diff;
  });
  await tab('冲突与待发布');
  assert.equal(await page.getByRole('button',{ name: '预览保留 Gateway 版' }).count(),1);
  await click('与 Gateway 版比较');
  assert.equal(calls.at(-1).data.toId, 'candidate_a');
  await click('预览发布本机版');
  const shown = await page.locator('#preview').innerText();
  for (const part of ['基线 → Gateway 版','基线 → 本机候选','release_a','release_b','candidate_a','references/first.md','scripts/action.sh']) {
    assert.ok(shown.includes(part), part);
  }
  await click('取消');
  await click('预览发布本机版');
  await page.clock.fastForward(300000);
  await click('确认发布本机版');
  assert.match(await text(), /过期/);
  assert.equal(calls.some(c => c.method === 'review'), false);
  await click('预览保留 Gateway 版');
  await click('确认保留 Gateway 版');
  const reviews = calls.filter(c => c.method === 'review');
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].data.action, 'reject');
  assert.equal(reviews[0].data.candidateId, 'candidate_a');
  assert.match(await text(), /候选已拒绝，当前版未变。请到原电脑核对/);
});

test('S21 S22 S45 S46 matches exact applied release and separates older versions, removals, missing and revoked targets', async t => {
  const rows = [['applied','release_b'],['applied','release_a'],['pending','release_b','remove'],['failed','release_a'],['unknown','release_b'],['revoked','release_b'],['deferred','release_a'],['conflict','release_b']];
  const installs = rows.map(([state,appliedReleaseId,action = 'install'],i) => ({ target:{targetKind:'host',targetId:'h_'+i,accountId:'me'},
    desiredRevision: 90, desiredVersion: '2', action, state, appliedVersion:'2', appliedReleaseId, ...(i === 0 && {appliedRevision:88}) }));
  const { page, tab, click } = await open(t, true, method => method === 'list' ? { library:true,items:[{ ...released,installs }] } : diff,
    { h_0:'同名',h_1:'同名', h_8:'未上报' });
  await tab('电脑实装');
  const panel = page.locator('#skills-computers');
  const shown = await panel.innerText();
  assert.equal(shown.match(/与当前版一致/g).length,1);
  for (const part of ['版本待核对','等待移除','实装失败','结果未知','授权已失效','已延后','冲突或依赖不可用','无安装记录','修订 90','修订 88','修订 未知']) {
    assert.ok(shown.includes(part),part);
  }
  assert.deepEqual(await panel.getByRole('link',{name:/同名/}).evaluateAll(nodes => nodes.map(node => node.pathname)), ['/console/instances/h_0','/console/instances/h_1']);
  await click('查看回报');
  assert.match(await page.locator('#skill-detail').innerText(),/release_b/);
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => document.activeElement.textContent),'查看回报');
});

const node = { targetKind:'node',targetId:'node1',accountId:'me',botId:'bot1',spaceId:'space1' };
const other = { ...node, spaceId:'space2' };
test('S24 S27 S53 local uninstall and retirement expose every affected scope before confirmation', async t => {
  const host = { targetKind:'host',targetId:'h_123456',accountId:'me' };
  const installs = [node,other,host].map(target => ({target,state:'pending',action:'install',desiredRevision:1,desiredVersion:'2'}));
  const { page, calls, click, tab } = await open(t, false, (method,data) => method === 'list' ? {items:[{...released,installs}]} :
    { ...preview,diff:{...diff,targets:data.change.mode === 'local' ? [node,other] : [node,other,host]} });
  await tab('目标实装');
  await click('查看回报');
  await click('预览本机卸载');
  const local = await page.locator('#preview').innerText();
  for (const part of ['影响范围 · 2 项','space1','space2','确认本机卸载']) assert.ok(local.includes(part),part);
  assert.deepEqual(calls.at(-1).data.change,{mode:'local',targetId:'node1',skillId:'skill_a'});
  await click('取消');
  await page.keyboard.press('Escape');
  await tab('版本与下架');
  await click('预览全局下架');
  const all = await page.locator('#preview').innerText();
  for (const part of ['待移除范围 · 3 项','space1','space2','h_123456','确认全局下架']) assert.ok(all.includes(part),part);
  await click('取消');
  assert.equal(calls.some(c => c.method === 'remove'),false);
});

test('S47 S48 S49 S50 S51 kind preview hides removed Bot inputs, shows rebuild or scope-only impact and refuses empty dispatch', async t => {
  const direct = { ...diff, after:{ ...diff.after, executors:['bot','dsh'] } };
  const {page,calls,click} = await open(t,true,(method,data) => {
    if (method === 'list') return {library:true,items:[{...released,targets:[node]}]};
    if (method === 'diff') return direct;
    return { ...preview,diff:{...diff,scopeChanges:data.change.executors.includes('bot') ? ['targets'] : ['executors'],targets:data.change.bots} };
  });
  await click('修改种类');
  const dialog = page.locator('#skill-detail');
  await dialog.getByLabel('种类').selectOption('computer');
  assert.equal(await dialog.getByLabel('Bot ID').isVisible(),false);
  await click('预览修改种类');
  assert.deepEqual(calls.at(-1).data.change, {bots:[],executors:['dsh'],skillId:'skill_a'});
  const impact = await page.locator('#preview').innerText();
  for (const part of ['Bot 直接执行','仅电脑','重新打包','节点副本待移除','space1']) assert.ok(impact.includes(part),part);
  await click('取消');
  await dialog.getByLabel('种类').selectOption('bot');
  await dialog.getByLabel('空间 ID').fill('space2');
  await click('预览修改种类');
  assert.match(await page.locator('#preview').innerText(),/保留发布 ID/);
  assert.deepEqual(calls.at(-1).data.change.bots,[other]);
  await click('取消');
  await dialog.getByLabel('种类').selectOption('dispatch');
  await click('移除 Bot');
  await click('预览修改种类');
  assert.match(await dialog.innerText(),/请添加允许发起的 Bot/);
  assert.equal(calls.filter(c => c.method === 'preview').length,2);
  assert.equal(calls.some(c => c.method === 'kind'),false);
});

test('S02 S03 S04 S05 S06 ownership, candidate visibility, page grouping, keyboard and long IDs follow the selected page', async t => {
  const long = 'long-name-'.repeat(6);
  const candidates = Array.from({length:50},(_,i) => ({candidateId:'candidate_' + String(i).padStart(32,'0'),version:'v' + i,state:'pending'}));
  const row = { ...released, name:long,skillId:'skill_' + 'f'.repeat(32),slug:long,ownerKind:'shared',role:'suggest', candidates, grants:undefined };
  const {page,click,tab,calls,idle,text} = await open(t,false,(method,data) => {
    if (method === 'diff') return diff;
    if (data.cursor) return {status:409,error:'revision/conflict'};
    return {items:data.ownerKind === 'personal' ? [] : [row],nextCursor:data.ownerKind === 'shared' ? 'more' : undefined};
  });
  await page.emulateMedia({colorScheme:'dark'});
  await page.setViewportSize({ width:360,height:740 });
  await page.evaluate(() => document.documentElement.classList.add('large-text'));
  for (const value of ['personal','builtin','','shared']) {
    await page.locator('#ownership').selectOption(value);
    await idle();
    assert.equal(calls.at(-1).data.ownerKind,value || undefined);
    if (value === 'personal') assert.match(await text(),/暂无可见技能/);
  }
  const baseline = page.getByRole('tab',{name:'技能目录'});
  await baseline.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  assert.equal(await page.getByRole('tab',{name:'候选审核'}).getAttribute('aria-selected'),'true');
  for (const size of [20,20,10]) {
    assert.equal(await page.locator('#skills-review tbody tr').count(),size);
    if (size === 20) await click('后一组');
  }
  await page.locator('#skills-review input[type=search]').fill('0000049');
  assert.equal(await page.locator('#skills-review tbody tr').count(),1);
  assert.equal(await page.getByRole('button',{name:/预览发布|预览拒绝|权限与目标/}).count(),0);
  await click('与当前版比较');
  assert.equal(calls.at(-1).data.toId,candidates[49].candidateId);
  const layout = await page.evaluate(() => ({
    overflow: [...document.querySelectorAll('html,#skills,#skills-review .frame,#preview')].filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.id || el.className),
    labels:[...document.querySelectorAll('#skills-review tbody td')].map(cell => cell.dataset.label),
    layout:getComputedStyle(document.querySelector('#skills-review tbody tr')).display,
  }));
  assert.deepEqual(layout.overflow,[]);
  assert.equal(layout.layout,'block');
  assert.deepEqual(layout.labels,['技能','候选','基线','当前版本','核对与处理']);
  await page.keyboard.press('Escape');
  await tab('技能目录');
  await click('下一页');
  assert.match(await text(),/分页修订冲突/);
  await click('仅重读列表');
  assert.deepEqual(calls.at(-1).data,{ownerKind:'shared'});
});

test('S11 S12 S13 S15 S16 complete configuration shows revoked targets, limits maintain and discards cancelled confirmation', async t => {
  const previous = {skillId:'skill_a',targets:[node,other],grants:[{subjectId:'subject1',role:'suggest',allowFork:false}],publishMode:'confirm'};
  const {page,calls,click} = await open(t,false,(method,data) => method === 'list' ? {items:[{...released,...previous}]} :
    { ...preview,diff:{files:[],scopeChanges:['grants','targets'],configuration:{previous,proposed:data.change}} });
  await click('权限与目标');
  const settings = page.locator('#skill-detail');
  assert.equal(await settings.locator('option[value=maintain]').count(),0);
  await settings.getByLabel('复制').selectOption('yes');
  await settings.getByLabel('目标类型').first().selectOption('host');
  await settings.getByLabel('目标 ID').first().fill('h_new');
  await click('预览配置');
  const change = calls.at(-1).data.change;
  assert.deepEqual(change.targets,[{targetKind:'host',targetId:'h_new',accountId:'me'},other]);
  assert.deepEqual(change.grants,[{subjectId:'subject1',role:'suggest',allowFork:true}]);
  const review = await page.locator('#preview').innerText();
  for (const part of ['停止许可','已有目录仍保留','可复制','禁止复制','space1','space2','h_new','整份替换']) assert.ok(review.includes(part),part);
  await click('取消');
  await settings.getByLabel('账号 ID').fill('subject2');
  assert.equal(await page.locator('#preview button').count(),0);
  assert.equal(calls.some(c => c.method === 'configure'),false);
});

test('S30 S31 S32 S33 S34 upstream decisions separate changed and unchanged copies and discard revoked comparisons', async t => {
  const up = {releaseId:'release_upstream',version:'4',state:'available'};
  const copies = [true,false].map((modified,i) => ({...released,skillId:'copy_' + i,upstreamId:'skill_parent',baseReleaseId:'release_base',upstream:{...up,modified}}));
  let revoked = false;
  const {page,calls,click,tab,idle} = await open(t,false, (method,data) => {
    if (method === 'list') return {items:copies};
    if (method === 'diff') return diff;
    if (revoked) return {status:403,error:'permission/denied'};
    return {...preview,diff:{...diff,threeWay:{baseId:'release_base',theirsId:up.releaseId,oursId:data.change.skillId,theirs:[],ours:[]}}};
  });
  await tab('副本与上游');
  await click('比较上游');
  assert.deepEqual(calls.at(-1).data,{skillId:'copy_0',fromId:'release_base',toId:up.releaseId});
  await click('预览采用上游');
  assert.match(await page.locator('#preview').innerText(),/仅更新跟踪基线/);
  await click('取消');
  await page.getByRole('button',{name:'预览采用上游'}).last().click();
  await idle();
  assert.match(await page.locator('#preview').innerText(),/生成副本新发布版并按目标分发/);
  await click('取消');
  await click('预览忽略本次更新');
  assert.match(await page.locator('#preview').innerText(),/仅忽略上游 release_upstream/);
  await click('取消');
  await click('比较上游');
  revoked = true;
  await click('预览采用上游');
  assert.doesNotMatch(await page.locator('#skills').textContent(),/release_upstream|release_base|copy_0/);
  assert.equal(calls.some(c => c.method === 'track'),false);
});
