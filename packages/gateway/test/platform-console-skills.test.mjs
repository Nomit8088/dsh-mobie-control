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
  await login(user.token);
  assert.equal((await page.goto(url)).status(),403);
  await login(admin.token);
  assert.equal((await page.goto(url)).status(),200);
  const click = name => page.getByRole('button',{name,exact:true}).first().click();
  const feedback = text => page.locator('#feedback').filter({hasText:text}).waitFor();
  await feedback('本页共 1 项');
  assert.equal(await page.locator('#catalog em').count(),0);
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
  await click('预览拒绝');
  await click('确认拒绝');
  await feedback('拒绝成功');
  await page.getByText('授权、目标与发布策略').click();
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
  await page.getByText('等待实装').waitFor();
  assert.equal((await list())[0].publishMode,'auto');
  await candidate('3');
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
  assert.equal(await page.locator('#catalog section').count(),0);
  await click('刷新');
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
    feedback: text => page.locator('#feedback').filter({hasText:text}).waitFor() };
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
  const {page,errors,click,feedback} = await browse(t,f,url => url.endsWith('/rollback') && ++lost === 1);
  await feedback('本页共 1 项');
  // Rollback: preview shows both versions; the acknowledgement is lost and reconciled without a second rollback.
  await page.getByText('版本历史、回退与下架').click();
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
  await page.getByText('已实装 · 回退').waitFor();

  // Local uninstall of this account's own target, then restore from the removal record.
  await click('预览本机卸载');
  await click('确认移除');
  await feedback('移除成功');
  await page.getByText('等待移除').waitFor();
  await apply();
  await click('刷新');
  await page.getByText('已移除 · 移除').waitFor();
  await page.getByText('本机卸载 · 生效中').waitFor();
  await publish('3');
  await click('刷新');
  assert.equal((await list())[0].installs[0].state,'removed','a new version does not reinstall a local uninstall');
  await click('预览恢复本机安装');
  // A concurrent change between preview and confirmation is a revision conflict.
  await page.getByRole('button',{name:'确认恢复'}).waitFor();
  db.exec('UPDATE platform_skills SET revision=revision+1');
  await click('确认恢复');
  await feedback('修订冲突');
  await click('刷新');
  await click('预览恢复本机安装');
  await click('确认恢复');
  await feedback('恢复成功');
  await page.getByText('本机卸载 · 已恢复').waitFor();
  await apply();

  // Retirement removes every target and hides publishing; restore puts it back.
  await click('刷新');
  await page.getByText('版本历史、回退与下架').click();
  await click('预览全局下架');
  await page.locator('#preview').getByText(target.targetId).waitFor();
  await click('确认移除');
  await feedback('移除成功');
  await page.getByText(/已全局下架 · 删除修订/).waitFor();
  assert.equal(await page.getByRole('button',{name:'预览全局下架'}).count(),0);
  await apply();
  await click('预览恢复上架');
  await click('确认恢复');
  await feedback('恢复成功');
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
  await page.getByText('已跟踪最新上游').waitFor();
  assert.deepEqual(errors,[]);
});
