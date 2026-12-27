import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile, rename, mkdir } from 'node:fs/promises';
import { environmentRepoKey, environmentRootIdentity } from '../lib/environment-probe.js';
import { taskEnvironments, sessionReady } from '../lib/task-environment.js';
import { git, syntheticRepo } from './fixtures/synthetic-repo.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { taskHash } from '@dsh-mobile/protocol/task-journal';
import { CordisTaskHost } from '../lib/task-cordis-host.js';
import { taskContext, taskRegistry, taskSession, taskWorkspace } from './fixtures/task-environment.mjs';

const scope = { platformId:'plat', accountId:'acc_owner', nodeId:'bn_node', botId:'bot', spaceId:'space', threadId:'main',
  deviceId:'dev', deviceEpoch:1, accountEpoch:1, nodeEpoch:1, botGrantEpoch:1 };
const now = 1700000000000, hostId = 'host';
async function fixture(t, workspaces, taskEnvironments) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'task-env-')));
  const calls = { create:0, prompt:0 }, agents = new Map();
  const registry = taskRegistry(workspaces);
  const idle = id => ({status:'idle',inbox:{nextStep:[],nextTurn:[]},
    session:{...taskSession(id,registry.resolveBySession(id)?.resources?.[0].path),id,seq:0,inheritedEventCount:0,snapshotEvents:()=>[]}});
  for (const ws of workspaces) for (const id of ws.sessionIds) agents.set(id,idle(id));
  const host = new CordisTaskHost({ hostId, dbPath:join(dir, 'host.sqlite'), now:() => now, grant:() => 5, controlPollAgeMs:() => 0,
    host:taskContext({get:id=>agents.get(id)?.session}),
    workspaceRegistry:() => registry, agents:() => agents, taskEnvironments,
    sessions:() => ({ get:id => agents.get(id)?.session, async flush(session) { return agents.get(session.id)?.session === session; } }),
    sessionController:{
      async create({sessionId,workspaceId}) { calls.create++; registry.get(workspaceId).sessionIds.push(sessionId); agents.set(sessionId,idle(sessionId)); return {sessionId}; },
      async prompt({sessionId}) { calls.prompt++; calls.last = sessionId; return {accepted:true}; },
    } });
  t.after(async () => { host.close(); await rm(dir, {recursive:true,force:true}); });
  await host.recover();
  const discover = async (filter={}) => (await host.discover({ accountId:scope.accountId, taskWrites:true, authorize(){}, trustedNow:() => now,
    taskLease:{payload:{purpose:'discover',botHostGrantEpoch:5,policyRevision:3,expiresAt:now+25000}} }, {scope,filter})).items;
  let n = 0;
  function send(target, taskId='task', check=()=>{}) {
    const kind = target.sessionId ? 'message' : 'bind';
    const payload = {scope, target, actions:['inspect'], expiresAt:now+20000, ...(kind==='message' && {messages:[{text:'inspect'}]})};
    const {platformId, accountId, nodeId, botId, spaceId} = scope;
    return host.run({platformId,accountId,nodeId,botId,spaceId,hostId,taskId,kind,commandId:taskHash([taskId,kind,++n]),revision:1,payloadDigest:taskHash(payload)},payload,false,check,scope);
  }
  return {discover,send,calls,agents};
}

test('legacy discovery is display-only and unverified targets cannot create or prompt', async t => {
  const {discover,send,calls} = await fixture(t,[{id:'ws',title:'Misleading',path:'/unused',sessionIds:['native']}]);
  const items = await discover();
  t.diagnostic(JSON.stringify(items[0]));
  assert.equal(items.length,2);
  for (const item of items) {
    assert.deepEqual(item.enforceableActions,[]);
    assert.notEqual(item.projectId,'Misleading');
    await assert.rejects(send(item));
  }
  assert.deepEqual(calls,{create:0,prompt:0});
});

async function repositories(t) {
  const volume = await realpath(await mkdtemp(join(tmpdir(), 'task-volume-')));
  t.after(() => rm(volume,{recursive:true,force:true}));
  const file = join(volume,'local.json'), plans = [], workspaces = [];
  const mapping = { roots:{disk:{path:volume, identity:await environmentRootIdentity(volume)}}, projects:{} };
  const remote = 'https://example.invalid/team/demo.git', repoKey = environmentRepoKey(remote);
  const auth = { accountId:scope.accountId, hostId, hostEpoch:1, grantEpoch:2, policyRevision:3, time:{trusted:true,now} };
  for (const [id,version,revision] of [['wa','4.5.x',7],['wb','5.3.x',9]]) {
    const root = join(volume,id), branch = `release/${version}`;
    await mkdir(root);
    await syntheticRepo(root,branch,remote);
    mapping.projects[id] = {root,repoKey,version,runtime:'none',workspaceIdentity:await environmentRootIdentity(root)};
    workspaces.push({...taskWorkspace(id,[`native_${id}`],root),title:'SameTitle'});
    plans.push({ accountId:scope.accountId, hostEpoch:1, grantEpoch:2, policyRevision:3, issuedAt:now-1000, expiresAt:now+30000,
      configDigest:taskHash([id,revision]),environmentRevision:revision,
      host:{hostId,platform:process.platform,arch:process.arch,roots:[{ref:'disk'}],worktreeRootRef:'disk'},
      template:{projectId:'demo',templateId:id,versionFamily:version,platforms:[process.platform],requirements:{inspect:[],test:[],deliver:[]}},
      instance:{hostId,instanceId:id,projectId:'demo',templateId:id,workspaceId:id,repoKey,rootRef:'disk',runtime:'none',branch} });
  }
  const save = () => writeFile(file,JSON.stringify(mapping));
  await save();
  // Synthetic verified-plan boundary. Use the production parser, Git probe, host journal and public Cordis adapter.
  const refresh = async probe => { for (const plan of plans) await probe(structuredClone(plan)); };
  const sessionPaths = new Map();
  const registry = taskRegistry(workspaces);
  const sessions = {get:id=>f.agents.get(id)?.session};
  const query = { async observeSession(id) {
    const session = sessions.get(id);
    session.states.workingDirectory = sessionPaths.get(id) ?? session.header.cwd;
    return { source:'live',header:session.header,cursor:-1,data:session.readonlyView(),[Symbol.dispose](){} };
  } };
  const controller = { async state() { this.sampled = true; return {cursor:-1,running:false,pendingInput:[],active:true,queue:[]}; } };
  const provider = taskEnvironments({authority:()=>auth},refresh,file,id=>registry.get(id)?.resources[0].path,
    sessionReady(()=>query,controller,()=>registry,taskContext(sessions)));
  const f = await fixture(t,workspaces,provider);
  const report = (label,create,prompt) => {
    assert.deepEqual([f.calls.create,f.calls.prompt],[create,prompt]);
    t.diagnostic(`${label} create=${f.calls.create} prompt=${f.calls.prompt}`);
  };
  return {...f,plans,workspaces,save,mapping,remote,auth,report,sessionPaths,controller};
}

test('two versions, stable rediscovery, create once and resume native without creating', async t => {
  const {discover,send,workspaces,report,calls} = await repositories(t);
  const items = await discover();
  assert.deepEqual(items.filter(i=>!i.sessionId).map(i=>[i.projectId,i.versionFamily,i.environmentRevision]),[['demo','4.5.x',7],['demo','5.3.x',9]]);
  assert.ok(!JSON.stringify(items).includes(workspaces[0].resources[0].path));
  const target = items[0];
  workspaces.reverse();
  const filter = {projectId:'demo',versionFamily:'4.5.x',workspaceId:'wa'};
  assert.deepEqual((await discover(filter))[0],target);
  const bound = await send(target);
  assert.equal(bound.phase,'bound');
  assert.equal((await send({...target,sessionId:bound.sessionId})).phase,'accepted');
  assert.equal(calls.last,bound.sessionId);
  report('create',1,1);
  const native = items.find(i=>i.sessionId==='native_wb');
  assert.equal((await send(native,'resume')).phase,'accepted');
  assert.equal(calls.last,native.sessionId);
  report('create + resume',1,2);
});

test('stale authority, missing pins, ambiguity, wrong version, volume and origin changes fail closed', async t => {
  const {discover,send,plans,workspaces,save,mapping,report,auth,remote} = await repositories(t);
  const [target,native] = await discover({workspaceId:'wa'});
  assert.equal(target.environmentRevision,7);
  const root = workspaces[0].resources[0].path;
  const blocked = async label => {
    assert.deepEqual(await discover({workspaceId:'wa',projectId:'demo',versionFamily:'4.5.x'}),[],label);
    await assert.rejects(send(target));
    await assert.rejects(send(native));
    report(label,0,0);
  };
  auth.time.now += 30000;
  await blocked('expired');
  auth.time.now = now;
  plans.push(structuredClone(plans[0]));
  await blocked('ambiguous');
  plans.pop();
  const pin = mapping.projects.wa.workspaceIdentity;
  delete mapping.projects.wa.workspaceIdentity;
  await save(); await blocked('missing pin');
  mapping.projects.wa.workspaceIdentity = pin;
  const volume = mapping.roots.disk.identity;
  mapping.roots.disk.identity = '0'.repeat(64);
  await save(); await blocked('volume mismatch');
  mapping.roots.disk.identity = volume;
  await save();
  git(root,'remote','set-url','origin','https://example.invalid/other/demo.git');
  await blocked('same name different origin');
  git(root,'remote','set-url','origin',remote);
  await writeFile(join(root,'VERSION'),'5.3.1');
  await blocked('wrong version');
  await rename(root,`${root}-old`);
  await mkdir(root); await syntheticRepo(root,'release/4.5.x',remote);
  await blocked('replaced directory');
});

test('busy native, forged coordinates, revision drift after confirmation and drift after create', async t => {
  const {discover,send,agents,plans,report,sessionPaths} = await repositories(t);
  const [target,native] = await discover({workspaceId:'wa'});
  const original = agents.get(native.sessionId);
  agents.set(native.sessionId,{status:'running'});
  const [busy] = await discover({workspaceId:'wa',sessionId:native.sessionId});
  assert.equal(busy.running,true);
  assert.deepEqual(busy.enforceableActions,[]);
  await assert.rejects(send(native));
  await assert.rejects(send(target));
  agents.set(native.sessionId,original);
  sessionPaths.set(native.sessionId,'/different');
  await assert.rejects(send(native));
  sessionPaths.clear();
  for (const mismatch of [{projectId:'SameTitle'},{versionFamily:'5.3.x'},{environmentRevision:0},{policyRevision:2}]) {
    await assert.rejects(send({...target,...mismatch}));
  }
  plans[0].environmentRevision++;
  const [newTarget] = await discover({workspaceId:'wa'});
  assert.equal(newTarget.environmentRevision,8);
  await assert.rejects(send(target));
  await assert.rejects(send(native));
  report('busy, forged or stale',0,0);
  const bound = await send(newTarget,'created');
  plans[0].environmentRevision++;
  await assert.rejects(send({...newTarget,sessionId:bound.sessionId},'created'));
  report('drift between create and prompt',1,0);
});


test('revision rollback, replacement at equal revision, and last synchronous gate', async t => {
  const {discover,send,plans,report,controller,auth} = await repositories(t);
  const [target,native] = await discover({workspaceId:'wa'});
  const plan = plans[0], digest = plan.configDigest;
  plan.configDigest = taskHash('replacement');
  await assert.rejects(send(target));
  plan.configDigest = digest;
  plan.environmentRevision--;
  await assert.rejects(send({...target,environmentRevision:6}));
  plan.environmentRevision++;
  controller.sampled = false;
  await assert.rejects(send(native,'late',()=>{ if (controller.sampled) auth.time.trusted = false; }));
  assert.equal(auth.time.trusted,false);
  report('rollback, replacement or last-gate time loss',0,0);
});

test('M1-H inactive state is not idle even with matching cwd, cursor and no pending input', async t => {
  const {discover, controller, send, report} = await repositories(t);
  controller.state = async () => ({cursor:-1, active:false, running:false, queue:null, pendingInput:[]});
  const [native] = await discover({workspaceId:'wa',sessionId:'native_wa'});
  assert.deepEqual(native.enforceableActions,[]);
  assert.notEqual(native.running,false);
  await assert.rejects(send(native));
  report('cold',0,0);
});

test('M1-H losing an agent removes idle and actions for the workspace, bound session and managed root', async t => {
  const {discover, send, agents, report} = await repositories(t);
  const [workspace, native] = await discover({workspaceId:'wa'});
  const bound = await send(workspace);
  const target = {...workspace,sessionId:bound.sessionId};
  assert.equal((await send(target)).phase,'accepted');
  agents.delete(bound.sessionId);
  const items = await discover({workspaceId:'wa'});
  assert.equal(items.length,3);
  for (const item of items) {
    assert.equal(item.running,undefined);
    assert.deepEqual(item.enforceableActions,[]);
  }
  await assert.rejects(send(workspace,'new'));
  await assert.rejects(send(native,'native'));
  report('lost agent after acceptance',1,1);
});
