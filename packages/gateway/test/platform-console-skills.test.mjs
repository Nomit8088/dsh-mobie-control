import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { platformCanonicalJson } from '@dsh-mobile/protocol';
import { PlatformApi } from '../src/platform-api.ts';
import { platformId, sha256 } from '../src/platform-common.ts';
import { consoleSkills, LIBRARY_SCRIPT } from '../src/platform-console-skills.ts';
import { runInNewContext } from 'node:vm';
import { safeHeaders } from '../src/platform-http-wire.ts';
import { platformServices } from '../src/platform-server.ts';
import { PlatformSigning } from '../src/platform-signing.ts';
import { PlatformSkillUploads } from '../src/platform-skill-uploads.ts';
import { PlatformStore } from '../src/platform-store.ts';
import { packSkillBundle, verifySkillBundle } from '../src/skill-bundle.ts';

const hostname = 'console.fixture.example.com';
const origin = `https://${hostname}`;
const operationId = () => `operation_${randomBytes(16).toString('hex')}`;
const denied = { code: 'permission/denied' };
function fixture(t) {
  const temp = mkdtempDisposableSync(join(tmpdir(),'cetus-console-skills-'));
  const root = temp.path, dbPath = join(root,'data/platform.sqlite');
  const store = new PlatformStore({origin, dbPath, witnessPath:join(root,'witness.sqlite'),initialize:true});
  t.after(() => { store.close(); temp.remove(); });
  const signing = new PlatformSigning(store,generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'pem'}));
  signing.initialize();
  const {auth, control} = platformServices(store,undefined,signing);
  const service = new PlatformSkillUploads(store,signing);
  const {db} = store;
  const now = Date.now(), expiresAt = now + 600000;
  function login(role) {
    const accountId = platformId('acc_'), loginSessionId = platformId('ls_'), token = randomBytes(32).toString('base64url');
    db.prepare(`INSERT INTO platform_users VALUES (?,?,?,?,'active',1,1,'fixture',?,?)`).run(accountId,role,role,role,now,now);
    db.prepare(`INSERT INTO platform_login_sessions VALUES (?,?,'web',NULL,?,NULL,1,?,?,?,?,NULL)`).run(loginSessionId,accountId,sha256(token),now,now,expiresAt,expiresAt);
    return { actor:{accountId,loginSessionId}, token };
  }
  const admin = login('admin'), user = login('user'), {accountId} = admin.actor;
  const hostId = `h_${'1'.repeat(32)}`, keyFingerprint = sha256(hostId);
  const target = { targetKind:'host',targetId:hostId,accountId };
  const member = {accountId,status:'enabled',membershipEpoch:1};
  const policy = {schemaVersion:1,hostId,policyRevision:1,mode:'exclusive',hostEpoch:1,hostStatus:'enabled',hostApproval:'approved',
    exclusiveOwnerAccountId:accountId,issuedAt:now,expiresAt,members:[member],phoneGrants:[],subjectEpochs:[],revokedLoginSessions:[],fixedOwnerDomainId:keyFingerprint};
  db.prepare('INSERT INTO platform_control_hosts(host_id,entity) VALUES (?,?)').run(hostId,JSON.stringify({approval:'approved',status:'enabled',
    hostKeyFingerprint:keyFingerprint,mode:'exclusive',exclusiveOwnerAccountId:accountId,pendingModeOperationId:null,hostEpoch:1,
    desiredRevision:1,appliedRevision:1,policyExpiresAt:expiresAt}));
  db.prepare('INSERT INTO platform_fixed_claims VALUES (?,?,?,?,?,1)').run(keyFingerprint,hostId,accountId,hostId,accountId);
  db.prepare('INSERT INTO platform_control_members VALUES (?,?,?)').run(hostId,accountId,JSON.stringify(member));
  db.prepare('INSERT INTO platform_control_policies VALUES (?,1,?)').run(hostId,platformCanonicalJson(policy));
  const metadata = {slug:'synthetic',name:'Demo',description:'Synthetic <em>fixture</em>'};
  const item = service.create(admin.actor,{operationId:operationId(),expectedRevision:0,newSkill:{...metadata,ownerKind:'personal',ownerId:accountId,targets:[]}});
  async function candidate(version) {
    const source = join(root,version);
    mkdirSync(join(source,'scripts'),{recursive:true});
    writeFileSync(join(source,'SKILL.md'),'Synthetic test ' + version);
    writeFileSync(join(source,'scripts','demo.sh'),'# Synthetic ' + version);
    writeFileSync(join(source,'manifest.yaml'),JSON.stringify({...metadata,schema:1,executors:['dsh'],version,platforms:['darwin'],resources:['project.root'],requiredConnectors:[],requiresSkills:[],modelInvocable:true}));
    const bytes = await packSkillBundle(source), facts = verifySkillBundle(bytes);
    mkdirSync(join(`${dbPath}.skills`,'sha256'),{recursive:true});
    writeFileSync(join(`${dbPath}.skills`,'sha256',facts.bundleDigest),bytes);
    const [{revision,releaseId}] = service.list(admin.actor);
    return service.candidate(admin.actor,{operationId:operationId(),expectedRevision:revision,skillId:item.skillId,
      ...(releaseId ? {baseReleaseId:releaseId} : {}),manifest:facts.manifest,treeDigest:facts.treeDigest,bundleDigest:facts.bundleDigest,bytes:bytes.length});
  }
  const run = (actor,method,params) => service.execute(actor,method,params,() => {});
  const pull = (method,params) => run({hostId,keyFingerprint},method,params);
  const list = async (actor = admin.actor) => (await run(actor,'list',{})).items;
  function confirm(change) {
    const request = {...change,skillId:item.skillId,operationId:operationId(),expectedRevision:service.list(admin.actor)[0].revision};
    const {confirmationId,changeDigest} = service.preview(admin.actor,request);
    return service.commit(admin.actor,{...request,confirmationId,changeDigest,operationId:operationId()});
  }
  return { root,db,admin,user,candidate,list,confirm,target,pull,service,item,api:new PlatformApi(store,auth,control,signing) };
}

test('console scopes install evidence, redacts failure text and rechecks exact deliveries without advancing the stream',async t => {
  const {db,admin,user,candidate,list,confirm,target,pull} = fixture(t);
  const publish = async version => confirm({action:'publish',candidateId:(await candidate(version)).candidateId});
  await publish('1');
  assert.deepEqual(await list(user.actor),[]);
  const grants = [{subjectId:user.actor.accountId,role:'use',allowFork:false}];
  confirm({action:'configure',publishMode:'confirm',grants,targets:[target]});
  const [shared] = await list(user.actor);
  assert.equal(shared.grants,undefined);
  assert.deepEqual(shared.targets,[]);
  assert.deepEqual(shared.installs,[]);
  const plan = {targetId:target.targetId,sinceRevision:0};
  const current = async () => (await pull('plan',plan)).signedChanges[0].payload;
  const inspect = d => pull('plan',{...plan,inspectDeliveryId:d.deliveryId});
  const report = ({deliveryId,desiredRevision,releaseId},fields) => pull('report',{deliveryId,desiredRevision,releaseId,operationId:operationId(),...fields});
  const one = await current();
  await report(one,{state:'applied',observedDigest:one.treeDigest});
  // P1-G: cursor 0 (no local evidence) re-offers the applied delivery; the stream cursor itself returns nothing.
  const again = await pull('plan',plan);
  assert.deepEqual(again.signedChanges.map(change => change.payload.deliveryId),[one.deliveryId]);
  assert.deepEqual((await pull('plan',{...plan,sinceRevision:again.nextRevision})).signedChanges,[]);
  const proof = await inspect(one);
  assert.deepEqual(proof.inspection,{ownerKind:'personal',state:'applied'});
  assert.equal(proof.signedChanges.length,1);
  assert.equal(proof.signedChanges[0].payload.deliveryId,one.deliveryId);
  assert.equal(proof.releases[0].payload.releaseId,one.releaseId);
  assert.equal(proof.nextRevision,0);
  await publish('2');
  await assert.rejects(inspect(one),denied);
  const two = await current();
  await report(two,{state:'failed',error:'sensitive-user-supplied-text'});
  // A failed update still proves the skill is authorized for its retained version, but never reopens the download.
  const download = d => pull('download',{deliveryId:d.deliveryId,releaseId:d.releaseId,offset:0,length:32});
  assert.equal((await inspect(two)).inspection.state,'failed');
  await assert.rejects(download(two),denied);
  const [item] = await list(admin.actor);
  assert.equal(item.currentVersion,'2');
  assert.deepEqual(item.grants,grants);
  assert.deepEqual(item.installs,[{target,desiredVersion:'2',desiredReleaseId:two.releaseId,desiredRevision:two.desiredRevision,
    appliedVersion:'1',appliedReleaseId:one.releaseId,appliedRevision:one.desiredRevision,observedDigest:one.treeDigest,state:'failed',action:'install',error:'install-failed'}]);
  await publish('3');
  const three = await current();
  await report(three,{state:'unknown'});
  assert.equal((await inspect(three)).inspection.state,'unknown');
  await assert.rejects(download(three),denied);
  assert.deepEqual((await pull('plan',plan)).signedChanges,[]);
  assert.equal((await list())[0].installs[0].state,'unknown');
  await publish('4');
  const four = await current();
  assert.equal((await inspect(four)).inspection.state,'pending');
  db.prepare(`UPDATE platform_control_members SET entity='{}'`).run();
  await assert.rejects(inspect(four),denied);
  assert.equal((await list())[0].installs[0].state,'revoked');
});

// Reuse the workspace's pinned browser runtime without adding a production Gateway dependency.
test('Chromium exercises the authenticated console, exact confirmation, lost response, conflict, rejection and configuration',async t => {
  const {chromium} = createRequire(new URL('../../bot-runtime/package.json',import.meta.url))('playwright-core');
  const {root,api,admin,user,candidate,target,list,db} = fixture(t);
  await candidate('1');
  await candidate('2');
  const key = join(root,'test.pem');
  const cert = execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj',`/CN=${hostname}`,'-keyout',key],{stdio:['ignore','pipe','ignore']});
  let reviews = 0;
  const server = createServer({cert,key:readFileSync(key)},(req,res) => {
    safeHeaders(res);
    if (req.url.endsWith('/review') && ++reviews === 1) {
      // Lose only the acknowledgement, after the server has durably committed.
      res.writeHead = () => res;
      res.end = () => res.destroy();
    }
    api.handle(req,res,req.url).catch(error => {
      res.writeHead(error.status || 500);
      res.end(JSON.stringify({error:error.code}));
    });
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ignoreHTTPSErrors:true});
  await context.route('**/*',async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    try {
      const response = await route.fetch({url:`https://127.0.0.1:${server.address().port}${url.pathname}`,headers:await route.request().allHeaders(),maxRedirects:0});
      await route.fulfill({response});
    } catch { await route.abort(); }
  });
  const login = token => context.addCookies([{name:'__Host-cetus-platform',url:origin,value:token,secure:true,httpOnly:true}]);
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror',err => errors.push(err.message));
  const url = origin + '/console/skills';
  const guest = await context.request.get(`https://127.0.0.1:${server.address().port}/console/skills`, {maxRedirects:0});
  assert.equal(guest.headers().location, '/login');
  await login(user.token);
  assert.equal((await page.goto(url)).status(),403);
  await login(admin.token);
  assert.equal((await page.goto(url)).status(),200);
  const click = name => page.getByRole('button',{name,exact:true}).first().click();
  const feedback = text => page.locator('#skills:not([aria-busy]) #feedback').filter({hasText:text}).waitFor();
  const tab = name => page.getByRole('tab',{name,exact:true}).click();
  await feedback('本页共 1 项');
  assert.equal(await page.locator('#catalog em').count(),0);
  await tab('候选审核');
  await click('预览发布');
  await page.getByText('确认发布',{exact:true}).waitFor();
  const preview = await page.locator('#preview').innerText();
  for (const text of ['脚本','scripts/demo.sh','资源','project.root','执行端','dsh','变更摘要']) assert.ok(preview.includes(text),text);
  assert.equal(reviews,0);
  await page.getByRole('button',{name:'确认发布'}).evaluate(button => {button.click(); button.click();});
  await feedback('请查询原操作');
  assert.equal(reviews,1);
  await page.reload();
  await feedback('上次操作结果待核对');
  await click('查询原操作');
  await feedback('已核实原操作成功');
  assert.equal(reviews,1);
  assert.equal(await page.getByRole('button',{name:'预览发布'}).count(),0);
  await click('与当前版比较');
  await page.locator('#preview').getByText('修改 · scripts/demo.sh').waitFor();
  await page.locator('#preview').getByRole('button',{name:'预览拒绝'}).click();
  await click('确认拒绝');
  await feedback('拒绝成功');
  await tab('技能目录');
  await click('权限与目标');
  await page.getByRole('heading',{name:'授权、目标与发布策略'}).waitFor();
  await click('添加授权');
  await page.getByLabel('账号 ID').fill(user.actor.accountId);
  await click('添加目标');
  await page.getByLabel('目标 ID').fill(target.targetId);
  await page.getByLabel('发布模式').selectOption('auto');
  await click('预览配置');
  await page.locator('#preview').getByText('确认保存配置').waitFor();
  const config = await page.locator('#preview').innerText();
  for (const text of [target.targetId,user.actor.accountId,'逐次确认','低风险自动发布']) assert.ok(config.includes(text),text);
  await click('确认保存配置');
  await feedback('保存配置成功');
  await tab('目标实装');
  await page.getByText('等待实装').waitFor();
  assert.equal((await list())[0].publishMode,'auto');
  await candidate('3');
  await tab('候选审核');
  await click('刷新');
  await click('预览发布');
  await page.getByRole('button',{name:'确认发布'}).waitFor();
  db.exec('UPDATE platform_skills SET revision=revision+1');
  await click('确认发布');
  await feedback('修订冲突');
  assert.equal((await list())[0].currentVersion,'2');
  await click('刷新');
  await click('预览发布');
  await page.getByRole('button',{name:'确认发布'}).waitFor();
  db.exec(`UPDATE platform_control_members SET entity='{}'`);
  await click('确认发布');
  await feedback('权限或目标已失效');
  assert.equal(await page.locator('[data-tab-panel] tbody tr, #skill-detail > *, #preview > *, #skill-receipt > *').count(),0);
  await click('刷新');
  await tab('目标实装');
  await page.getByText('授权已失效').waitFor();
  assert.equal((await list())[0].currentVersion,'2');
  assert.deepEqual(errors,[]);
});

/** Serve the console over HTTPS to Chromium. `lose(url)` drops one acknowledgement after the server committed. */
async function browse(t, f, lose = () => false) {
  const {chromium} = createRequire(new URL('../../bot-runtime/package.json',import.meta.url))('playwright-core');
  const key = join(f.root,'browse.pem');
  const cert = execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj',`/CN=${hostname}`,'-keyout',key],{stdio:['ignore','pipe','ignore']});
  const server = createServer({cert,key:readFileSync(key)},(req,res) => {
    safeHeaders(res);
    if (lose(req.url)) { res.writeHead = () => res; res.end = () => res.destroy(); }
    f.api.handle(req,res,req.url).catch(error => { res.writeHead(error.status || 500); res.end(JSON.stringify({error:error.code})); });
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ignoreHTTPSErrors:true});
  await context.route('**/*',async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    try {
      const response = await route.fetch({url:`https://127.0.0.1:${server.address().port}${url.pathname}`,headers:await route.request().allHeaders(),maxRedirects:0});
      await route.fulfill({response});
    } catch { await route.abort(); }
  });
  await context.addCookies([{name:'__Host-cetus-platform',url:origin,value:f.admin.token,secure:true,httpOnly:true}]);
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror',err => errors.push(err.message));
  assert.equal((await page.goto(origin + '/console/skills')).status(),200);
  return { page, errors, click: name => page.getByRole('button',{name,exact:true}).first().click(),
    feedback: text => page.locator('#skills:not([aria-busy]) #feedback').filter({hasText:text}).waitFor(),
    tab: name => page.getByRole('tab',{name,exact:true}).click() };
}

test('Chromium console rolls back, uninstalls and restores a target, retires and restores, forks, and reconciles a lost lifecycle response',async t => {
  const f = fixture(t), {db,pull,list,confirm,target} = f;
  const publish = async version => {
    const candidate = await f.candidate(version);
    confirm({action:'publish',candidateId:candidate.candidateId});
  };
  await publish('1');
  confirm({action:'configure',targets:[target],grants:[],publishMode:'confirm'});
  await publish('2');
  const apply = async () => {
    const plan = await pull('plan',{targetId:target.targetId,sinceRevision:0});
    for (const {payload} of plan.signedChanges) await pull('report',payload.action === 'remove'
      ? {operationId:operationId(),deliveryId:payload.deliveryId,desiredRevision:payload.desiredRevision,state:'removed'}
      : {operationId:operationId(),deliveryId:payload.deliveryId,desiredRevision:payload.desiredRevision,releaseId:payload.releaseId,state:'applied',observedDigest:payload.treeDigest});
  };
  await apply();
  let lost = 0;
  const {page,errors,click,feedback,tab} = await browse(t,f,url => url.endsWith('/rollback') && ++lost === 1);
  await feedback('本页共 1 项');
  // Rollback: preview shows both versions; the acknowledgement is lost and reconciled without a second rollback.
  await tab('版本与下架');
  await click('历史与恢复');
  await click('预览回退至 1');
  await page.getByRole('button',{name:'确认回退'}).waitFor();
  const preview = await page.locator('#preview').innerText();
  for (const text of ['原值','新值','本次分发',target.targetId]) assert.ok(preview.includes(text),text);
  await page.getByRole('button',{name:'确认回退'}).evaluate(button => {button.click(); button.click();});
  await feedback('请查询原操作');
  await click('查询原操作');
  await feedback('已核实原操作成功');
  assert.equal(lost,1);
  assert.equal((await list())[0].currentVersion,'1');
  assert.equal(db.prepare("SELECT count(*) AS n FROM platform_skill_deliveries WHERE action='rollback'").get().n,1);
  await apply();
  await click('刷新');
  await tab('目标实装');
  await click('查看回报');
  await page.getByText('已实装 · 回退').waitFor();

  // Local uninstall of this account's own target, then restore from the removal record.
  await click('预览本机卸载');
  await click('确认本机卸载');
  await feedback('本机卸载成功');
  await page.getByText('等待移除').waitFor();
  await apply();
  await click('刷新');
  await click('查看回报');
  await page.getByText('已移除 · 移除').waitFor();
  await page.keyboard.press('Escape');
  await tab('版本与下架');
  await click('历史与恢复');
  await page.getByText('本机卸载 · 生效中').waitFor();
  await page.keyboard.press('Escape');
  await publish('3');
  await click('刷新');
  assert.equal((await list())[0].installs[0].state,'removed','a new version does not reinstall a local uninstall');
  await click('历史与恢复');
  await click('预览恢复本机安装');
  // A concurrent change between preview and confirmation is a revision conflict.
  await page.getByRole('button',{name:'确认恢复本机安装'}).waitFor();
  db.exec('UPDATE platform_skills SET revision=revision+1');
  await click('确认恢复本机安装');
  await feedback('修订冲突');
  await click('刷新');
  await click('历史与恢复');
  await click('预览恢复本机安装');
  await click('确认恢复本机安装');
  await feedback('恢复本机安装成功');
  await click('历史与恢复');
  await page.getByText('本机卸载 · 已恢复').waitFor();
  await page.keyboard.press('Escape');
  await apply();

  // Retirement removes every target and hides publishing; restore puts it back.
  await click('刷新');
  await click('预览全局下架');
  await page.locator('#preview').getByText(target.targetId).waitFor();
  await click('确认全局下架');
  await feedback('全局下架成功');
  await page.locator('#skills-history').getByText(/已全局下架 · 删除修订/).waitFor();
  assert.equal(await page.getByRole('button',{name:'预览全局下架'}).count(),0);
  await apply();
  await click('预览恢复上架');
  await click('确认恢复上架');
  await feedback('恢复上架成功');
  const [after] = await list();
  assert.equal(after.retiredRevision,undefined);
  assert.equal(after.installs[0].state,'pending');

  // Fork: another account shares a skill with fork permission. The copy is owned by this account and not installed.
  const shared = f.service.create(f.user.actor,{operationId:operationId(),expectedRevision:0,
    newSkill:{slug:'shared-fixture',name:'Shared',description:'Synthetic fixture',ownerKind:'personal',ownerId:f.user.actor.accountId,targets:[]}});
  const source = join(f.root,'shared');
  mkdirSync(source);
  writeFileSync(join(source,'SKILL.md'),'Shared synthetic');
  writeFileSync(join(source,'manifest.yaml'),JSON.stringify({slug:'shared-fixture',name:'Shared',description:'Synthetic fixture',schema:1,executors:['dsh'],version:'1',platforms:['darwin'],resources:[],requiredConnectors:[],requiresSkills:[],modelInvocable:true}));
  const bytes = await packSkillBundle(source), facts = verifySkillBundle(bytes);
  writeFileSync(join(f.root,'data/platform.sqlite.skills','sha256',facts.bundleDigest),bytes);
  const pending = f.service.candidate(f.user.actor,{operationId:operationId(),expectedRevision:1,skillId:shared.skillId,manifest:facts.manifest,
    treeDigest:facts.treeDigest,bundleDigest:facts.bundleDigest,bytes:bytes.length});
  const review = {skillId:shared.skillId,operationId:operationId(),expectedRevision:1,action:'publish',candidateId:pending.candidateId};
  const p1 = f.service.preview(f.user.actor,review);
  const published = f.service.commit(f.user.actor,{...review,operationId:operationId(),confirmationId:p1.confirmationId,changeDigest:p1.changeDigest});
  const share = {skillId:shared.skillId,operationId:operationId(),expectedRevision:published.revision,action:'configure',targets:[],publishMode:'confirm',
    grants:[{subjectId:f.admin.actor.accountId,role:'use',allowFork:true}]};
  const p2 = f.service.preview(f.user.actor,share);
  f.service.commit(f.user.actor,{...share,operationId:operationId(),confirmationId:p2.confirmationId,changeDigest:p2.changeDigest});
  await tab('技能目录');
  await click('刷新');
  await click('创建个人副本');
  await page.locator('#preview').getByText('不会自动安装').waitFor();
  await click('确认创建副本');
  await feedback('已创建个人副本');
  const copies = (await list()).filter(entry => entry.slug === 'shared-fixture');
  assert.deepEqual(copies.map(entry => entry.ownerId).sort(),[f.admin.actor.accountId,f.user.actor.accountId].sort());
  const mine = copies.find(entry => entry.ownerId === f.admin.actor.accountId);
  assert.deepEqual(mine.upstream,{state:'current',releaseId:published.releaseId,version:'1',modified:false});
  assert.deepEqual(mine.targets,[]);
  await tab('副本与上游');
  await page.locator('#skills-upstream').getByText('已跟踪最新上游').waitFor();
  assert.deepEqual(errors,[]);
});

test('Chromium library console renders host health states safely without XSS and keeps non-library console clean', async t => {
  const temp = mkdtempDisposableSync(join(tmpdir(), 'cetus-console-health-'));
  const root = temp.path, dbPath = join(root, 'data/platform.sqlite');
  const store = new PlatformStore({ origin, dbPath, witnessPath: join(root, 'witness.sqlite'), initialize: true });
  t.after(() => { store.close(); temp.remove(); });
  const signing = new PlatformSigning(store, generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }));
  signing.initialize();
  const { auth, control } = platformServices(store, undefined, signing);
  const api = new PlatformApi(store, auth, control, signing, undefined, undefined, undefined, undefined, undefined, { skillLibrary: true });
  const { db } = store, now = Date.now(), expiresAt = now + 600000;
  const accountId = platformId('acc_'), loginSessionId = platformId('ls_'), token = randomBytes(32).toString('base64url');
  db.prepare(`INSERT INTO platform_users VALUES (?,'admin','Admin','admin','active',1,1,'fixture',?,?)`).run(accountId, now, now);
  db.prepare(`INSERT INTO platform_login_sessions VALUES (?,?,'web',NULL,?,NULL,1,?,?,?,?,NULL)`).run(loginSessionId, accountId, sha256(token), now, now, expiresAt, expiresAt);
  const addHost = (hex, alias) => {
    const hostId = `h_${hex.repeat(32)}`, publicKey = randomBytes(32).toString('base64url'), keyFingerprint = sha256(publicKey);
    const member = { accountId, status: 'enabled', membershipEpoch: 1 };
    db.prepare('INSERT INTO platform_control_hosts(host_id,entity,display_alias) VALUES (?,?,?)').run(hostId, JSON.stringify({
      schemaVersion: 1, hostId, publicKey, displayName: 'Fixture', description: '', osVersion: 'Linux',
      dshVersion: '0.3.0-rc.4', bridgeVersion: '0.2.0', createdAt: now, updatedAt: now, policyIssuedAt: now,
      approval: 'approved', status: 'enabled', hostKeyFingerprint: keyFingerprint, mode: 'exclusive', exclusiveOwnerAccountId: accountId,
      pendingModeOperationId: null, hostEpoch: 1, desiredRevision: 1, appliedRevision: 1, policyExpiresAt: expiresAt,
    }), alias);
    db.prepare('INSERT INTO platform_fixed_claims VALUES (?,?,?,?,?,1)').run(keyFingerprint, hostId, accountId, hostId, accountId);
    db.prepare('INSERT INTO platform_control_members VALUES (?,?,?)').run(hostId, accountId, JSON.stringify(member));
    return { hostId, keyFingerprint };
  };
  const hHealthy = addHost('1', '主机 <img src=x onerror="window.__xss=1">');
  const hConflict = addHost('2', '冲突电脑');
  const hPaused = addHost('3', '暂停电脑');
  const hInvalid = addHost('4', '配置电脑');
  const hDegraded = addHost('5', '降级电脑');
  const hDisabled = addHost('6', '未启用电脑');

  const nonLibraryHtml = consoleSkills({ principal: { account: { accountId, displayName: 'Admin', role: 'admin', status: 'active' }, loginSessionId }, csrf: 'csrf' }, false);
  assert.ok(!nonLibraryHtml.includes('id="hosts-health"'));

  const { page, errors, click, feedback, tab } = await browse(t, { root, api, admin: { token } });
  await feedback('暂无技能。');
  await page.locator('#hosts-health').getByText('暂无电脑上报个人技能库健康状态。').waitFor();

  const report = (actor, fields) => api.skillUploads.reportLibraryHealth(actor, {
    enabled: true, configState: 'valid', platformControlEnabled: true, takenOver: true, gateway: 'supported',
    revoked: false, toolRegistered: true, approvalHookRegistered: true, nextAction: 'none', reportedAt: now, ...fields,
  });
  report(hHealthy, { skillsCount: { managed: 3, conflict: 0, unmanaged: 0, excluded: 2 } });
  report(hConflict, { skillsCount: { managed: 3, conflict: 1, unmanaged: 0, excluded: 0 }, nextAction: 'resolve-conflicts' });
  report(hPaused, { paused: 'root-unavailable', revoked: true, nextAction: 'restore-user-root' });
  report(hInvalid, { configState: 'invalid', configIssue: 'root-overlap', nextAction: 'separate-roots' });
  report(hDegraded, { takenOver: false, toolRegistered: false, approvalHookRegistered: true, gateway: 'offline', nextAction: 'check-host-tools' });
  report(hDisabled, { enabled: false, configState: 'disabled', nextAction: 'enable-library' });

  await click('刷新');
  await tab('各电脑同步健康度');
  await page.locator('#skills-health tbody tr').nth(5).waitFor();
  const healthText = await page.locator('#skills-health').innerText();
  for (const text of ['各电脑同步健康度', '健康', '有冲突', '已暂停', '配置错误', '部分降级', '未启用',
    '库模式', '接管', '授权', '工具/审批钩子', '已吊销', '工具缺失', '暂停原因 · root-unavailable',
    '根目录重叠', '处理技能冲突', '恢复用户技能根目录', '分离私有目录与用户技能目录', '检查主机工具注册状态', '启用个人技能库',
    '托管 3 · 冲突 0 · 未接管 0 · 排除 2', '托管 3 · 冲突 1 · 未接管 0 · 排除 0', '最近心跳 ·', '秒前', '主机 <img src=x onerror="window.__xss=1">']) {
    assert.ok(healthText.includes(text), text);
  }
  assert.equal(await page.locator('#hosts-health img, #skills-health img').count(), 0);
  assert.equal(await page.evaluate(() => window.__xss ?? null), null);
  assert.deepEqual(errors, []);
});

test('consoleLibrary and LIBRARY_SCRIPT render hostsHealth panel safely without innerHTML or forbidden labels', async () => {
  const accountId = platformId('acc_'), loginSessionId = platformId('ls_');
  const hHealthy = `h_${'1'.repeat(32)}`, hConflict = `h_${'2'.repeat(32)}`, hPaused = `h_${'3'.repeat(32)}`;
  const hInvalid = `h_${'4'.repeat(32)}`, hDegraded = `h_${'5'.repeat(32)}`, hDisabled = `h_${'6'.repeat(32)}`;
  const hStale = `h_${'7'.repeat(32)}`;
  const names = {
    [hHealthy]: '主机 <img src=x onerror="window.__xss=1">', [hConflict]: '冲突电脑', [hPaused]: '暂停电脑',
    [hInvalid]: '配置电脑', [hDegraded]: '降级电脑', [hDisabled]: '未启用电脑', [hStale]: '超时电脑',
  };
  const principal = { account: { accountId, displayName: 'Admin', role: 'admin', status: 'active' }, loginSessionId };
  const html = consoleSkills({ principal, csrf: 'csrf' }, true, names);
  const healthIndex = html.indexOf('id="hosts-health"');
  const catalogIndex = html.indexOf('id="catalog"');
  assert.ok(healthIndex > 0 && catalogIndex > healthIndex, 'hosts-health must appear above catalog');
  assert.ok(html.includes('各电脑同步健康度'));
  assert.ok(!LIBRARY_SCRIPT.includes('innerHTML') && !LIBRARY_SCRIPT.includes('outerHTML') && !LIBRARY_SCRIPT.includes('insertAdjacentHTML'));

  // Minimal DOM stub to execute LIBRARY_SCRIPT without a browser binary.
  const makeNode = (tag = 'div', id = '') => {
    const node = {
      tagName: tag.toUpperCase(), id, textContent: '', className: '', title: '', value: '', hidden: false,
      children: [], dataset: {}, attrs: {},
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = [...items]; },
      setAttribute(k, v) { this.attrs[k] = v; },
      removeAttribute(k) { delete this.attrs[k]; },
      focus() {}, querySelectorAll() { return []; },
    };
    return node;
  };
  const collectText = node => [node.textContent || '', ...(node.children || []).map(collectText)].join(' ');
  const all = (node, tag) => [...(node.tagName === tag ? [node] : []), ...node.children.flatMap(child => all(child, tag))];
  const healthRows = () => all(elements.get('skills-health'), 'TBODY')[0].children;
  const elements = new Map([
    ['skills', Object.assign(makeNode('div', 'skills'), { dataset: { account: accountId, csrf: 'csrf', session: 's', hosts: JSON.stringify(names) } })],
    ['catalog', makeNode('div', 'catalog')], ['preview', makeNode('div', 'preview')],
    ['feedback', makeNode('p', 'feedback')], ['hosts-health', makeNode('section', 'hosts-health')],
    ['next', makeNode('button', 'next')], ['reload', makeNode('button', 'reload')], ['reconcile', makeNode('button', 'reconcile')],
    ...['skills-health','skills-conflicts','skills-computers','skills-library-history','skill-state','skill-receipt','skill-detail',
      'skill-page','previous','retry-list'].map(id => [id, makeNode('div',id)]),
  ]);
  const now = Date.now();
  let fetchImpl = async () => ({
    ok: true, status: 200,
    headers: { get: k => k === 'x-cetus-resources' ? 'resources/v1' : null },
    json: async () => response,
  });
  let response = { items: [], library: true };
  const flush = async () => {
    for (let i = 0; i < 4; i += 1) await new Promise(resolve => setImmediate(resolve));
  };
  const runScript = async () => {
    runInNewContext(LIBRARY_SCRIPT, {
      document: { getElementById: id => elements.get(id), createElement: tag => makeNode(tag), addEventListener() {} },
      setInterval() {},
      sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      AbortSignal: { timeout: () => undefined },
      Date, Array, Object, Map, Set, JSON, Math, Number, Error,
      fetch: (...args) => fetchImpl(...args),
    });
    await flush();
  };

  await runScript();
  assert.ok(collectText(elements.get('hosts-health')).includes('暂无电脑上报个人技能库健康状态。'));

  const base = {
    enabled: true, configState: 'valid', platformControlEnabled: true, takenOver: true, gateway: 'supported',
    revoked: false, toolRegistered: true, approvalHookRegistered: true, nextAction: 'none', reportedAt: now - 5_000,
  };

  // Every exact Bridge nextAction code must render a Chinese label (no raw kebab-case leak).
  const expectedNextActions = {
    'enable-library': '启用个人技能库',
    'set-private-root': '设置私有根目录绝对路径',
    'set-user-root': '设置用户技能根目录绝对路径',
    'separate-roots': '分离私有目录与用户技能目录',
    'enable-platform-control': '开启平台控制',
    'configure-platform': '配置平台控制面',
    'fix-config': '检查本机技能库配置',
    'restore-user-root': '恢复用户技能根目录',
    'restore-private-root': '恢复私有根目录',
    'recover-state': '恢复技能库状态文件',
    'repair-state': '修复技能库状态文件',
    'verify-user-root': '核验用户技能根目录',
    'review-missing-skills': '核查缺失技能',
    'resolve-pause': '解除同步暂停',
    'restore-authorization': '恢复电脑授权',
    'upgrade-gateway': '升级 Gateway 至支持个人技能库的版本',
    'check-gateway': '检查 Gateway 连接',
    'check-host-tools': '检查主机工具注册状态',
    'enable-approval-hook': '启用审批钩子',
    'takeover-required': '完成技能库接管',
    'resolve-conflicts': '处理技能冲突',
    'review-deletions': '核查待删除技能',
    'review-failures': '核查同步失败技能',
    'run-sync': '执行一次同步',
    none: '无需操作',
  };
  for (const start of [0, 20]) {
    const batch = Object.entries(expectedNextActions).slice(start, start + 20);
    response = { items: [], library: true,
      hostsHealth: batch.map(([code], idx) => ({ ...base, hostId: `h_${String(idx).padStart(32, '0')}`, nextAction: code })) };
    await runScript();
    const rows = healthRows();
    batch.forEach(([code, label], idx) => {
      const advice = rows[idx].children[5].children[0].textContent;
      assert.equal(advice, label, `${code} -> ${label}`);
    });
  }

  // Unknown nextAction falls back gracefully without matching Object prototype keys.
  response = {
    items: [], library: true,
    hostsHealth: [
      { ...base, hostId: hHealthy, skillsCount: { managed: 3, conflict: 0, unmanaged: 0, excluded: 2 }, nextAction: 'future-action' },
      { ...base, hostId: hConflict, skillsCount: { managed: 3, conflict: 1, unmanaged: 0, excluded: 0 }, nextAction: 'resolve-conflicts' },
      { ...base, hostId: hPaused, paused: 'root-unavailable', revoked: true, nextAction: 'restore-authorization', reportedAt: now - 10 * 60_000 },
      { ...base, hostId: hInvalid, configState: 'invalid', configIssue: 'root-overlap', nextAction: 'separate-roots' },
      { ...base, hostId: hDegraded, takenOver: false, toolRegistered: false, approvalHookRegistered: true, gateway: 'offline', nextAction: 'check-host-tools' },
      { ...base, hostId: hDisabled, enabled: false, configState: 'disabled', nextAction: 'enable-library' },
      { ...base, hostId: hStale, reportedAt: now - 6 * 60_000, nextAction: 'toString' },
    ],
  };
  await runScript();
  const healthNode = elements.get('skills-health');
  const cards = healthRows();
  const text = collectText(healthNode);
  for (const shown of ['各电脑同步健康度', '健康', '有冲突', '已暂停', '配置错误', '部分降级', '未启用',
    '库模式', '接管', '授权', '工具/审批钩子', '已吊销', '工具缺失', '暂停原因 · root-unavailable',
    '根目录重叠', '处理技能冲突', '恢复电脑授权', '分离私有目录与用户技能目录', '检查主机工具注册状态', '启用个人技能库',
    '未知建议（future-action）', '未知建议（toString）', '心跳超时', '6 分钟前',
    '托管 3 · 冲突 0 · 未接管 0 · 排除 2', '托管 3 · 冲突 1 · 未接管 0 · 排除 0', '最近心跳 ·', '秒前', '主机 <img src=x onerror="window.__xss=1">']) {
    assert.ok(text.includes(shown), shown);
  }
  assert.ok(collectText(cards[1]).includes('有冲突'));
  assert.ok(!collectText(cards[1]).includes(' 健康 '));
  assert.equal(cards[1].children[1].children[0].className, 'pill pending');
  // Pause/revoked priority preserved even when heartbeat is stale.
  assert.ok(collectText(cards[2]).includes('已暂停'));
  assert.ok(collectText(cards[2]).includes('心跳超时'));
  assert.equal(cards[2].children[1].children[0].className, 'pill off');
  // Healthy host with stale heartbeat flags 心跳超时.
  assert.ok(collectText(cards[6]).includes('心跳超时'));
  assert.equal(cards[6].children[1].children[0].className, 'pill pending');
  for (const hidden of ['归属', '授权、目标与发布策略', '创建个人副本', '预览拒绝', '待审核', '发布模式', '预览本机卸载', '共享', '上游']) {
    assert.ok(!text.includes(hidden), hidden);
  }
  // A host name is plain text in a button. Only the detail drawer can link to a computer.
  const hasTag = (node, tag) => node.tagName === tag || (node.children || []).some(child => hasTag(child, tag));
  assert.equal(hasTag(healthNode, 'IMG'), false);
  assert.equal(hasTag(healthNode, 'A'), false);

  // permission/denied must clear #hosts-health just like auth/invalid.
  fetchImpl = async () => ({
    ok: false, status: 403,
    headers: { get: () => null },
    json: async () => ({ error: 'permission/denied' }),
  });
  await elements.get('reload').onclick();
  await flush();
  assert.equal(elements.get('hosts-health').children.length, 0);
  assert.equal(elements.get('skills-health').children.length, 0);
  assert.match(collectText(elements.get('skill-state')), /权限/);
  assert.equal(elements.get('catalog').children.length, 0);
});
