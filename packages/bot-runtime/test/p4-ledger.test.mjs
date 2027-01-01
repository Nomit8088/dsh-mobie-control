import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { writeSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { defer, fixtureDir } from './fixture-cleanup.mjs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BotLedger } from '../lib/ledger.js';
import { CoordLedger } from '../lib/coord-ledger.js';
import { CoordService } from '../lib/coord-service.js';

const scope = { accountId:'a', botId:'bot_research', nodeId:`bn_${'1'.repeat(32)}`, spaceId:'p', threadId:'t' };
const auth = {hostId:'h', grantEpoch:1, switchRevision:1, sessionId:'s'};
const view = {...scope, visible:()=>true};
const card = { confirmId:'c', turnId:'turn', toolCallId:'call', argsDigest:'1'.repeat(64) };
const action = {...scope, ...card, requestId:'chat', createdAt:100, expiresAt:100000, sourceMessageId:'user:turn',
  preview:{action:'send_to_session',hostId:'h',hostName:'电脑',workspaceName:'工作区',sessionId:'s',instruction:'预览',title:'确认',summary:'派发'},
  text:'protected_original'};
const decide = {...card,threadId:'t',operationId:'op',expectedRevision:1,approved:true};
function save(ledger, fail = false) {
  ledger.beginTurnIntent({...action,accountQuotas:{maxDailyTurns:10,maxDailyTokens:5000},now:90});
  ledger.markTurnDispatched('turn',95);
  ledger.coord.detach(scope,auth,action,()=>{
    ledger.settleTurn('turn','completed',{estimatedTokens:12},100);
    if (fail) throw Error('power');
  });
}
function source(requestId) { return {...scope,auth,route:'ordinary',sourceMessageId:`m_${requestId}`,requestId}; }
const fact = {revision:0,kind:'progress',at:100,delivery:'accepted',summary:'已受理'};
if (process.argv[2] === 'p4-crash-child') {
  const [, , , path, phase] = process.argv;
  const ledger = new BotLedger(path);
  if (phase === 'inline') {
    ledger.coord.trackInline(scope,{...auth,sessionId:undefined,workspaceId:'ws'},'original','sending');
    ledger.coord.trackInline(scope,auth,'original','created','s');
    writeFileSync(path+'.sent','original',{flag:'wx'});
  } else if (phase === 'sync') ledger.coord.start(source('sync'),{...fact,delivery:'sending'});
  else {
    save(ledger);
    if (phase !== 'pending') {
      const {row} = ledger.coord.decide(view,decide,101,()=>true);
      if (phase === 'sent') writeFileSync(path+'.sent',row.requestId,{flag:'wx'});
      if (phase === 'erasing') {
        ledger.coord.beginErase(scope.botId,scope.accountId,scope.threadId);
        writeFileSync(path+'.sent',row.requestId,{flag:'wx'});
      }
      if (phase === 'cleared') {
        ledger.coord.purge(scope.botId,scope.accountId,scope.threadId);
        writeFileSync(path+'.sent',row.requestId,{flag:'wx'});
      }
    }
  }
  writeSync(1, phase);
  process.kill(process.pid,'SIGKILL');
} else {
  function crashLedger(t, phase) {
    const path = join(fixtureDir(t, 'p4-power-'), 'test.db');
    const child = spawnSync(process.execPath,[fileURLToPath(import.meta.url),'p4-crash-child',path,phase],{encoding:'utf8',timeout:15000});
    assert.ifError(child.error);
    assert.equal(child.stdout, phase, child.stderr);
    if (process.platform === 'win32') assert.deepEqual([child.status, child.signal], [1, null], child.stderr);
    else assert.equal(child.signal,'SIGKILL',child.stderr);
    const ledger = new BotLedger(path);
    defer(t, () => ledger.close());
    return { ledger, path };
  }
  for (const phase of ['erasing','cleared']) test(`A 清空已认领项 ${phase} 时强杀，仅保留不可见原请求并只读结算`, t => {
    const { ledger, path } = crashLedger(t, phase);
    ledger.reconcileCrashedTurns(105);
    const c=ledger.coord;
    assert.deepEqual(c.list(view,{},106).goals,[]);
    assert.deepEqual(c.list(view,{},106,true).items,[]);
    assert.throws(()=>c.decide(view,decide,107,()=>true));
    const rows = c.following(scope);
    assert.equal(rows.length,1);
    const [row] = rows;
    assert.equal(row.delivery,'unknown');
    assert.equal(row.auth.sessionId,'s');
    assert.equal(row.requestId,readFileSync(path+'.sent','utf8'));
    assert.doesNotMatch(JSON.stringify(row),/protected_original|预览|工作区|user:turn|receipt|goalId/);
    assert.equal(c.row(row.itemId),undefined);
    assert.deepEqual(c.following({...scope,accountId:'other'}),[]);
    assert.equal(c.append(row.itemId,{...fact,revision:12,snapshot:true,runId:'original',execution:'running'}),true);
    assert.equal(c.following(scope)[0].delivery,'accepted');
    assert.equal(c.append(row.itemId,{...fact,revision:13,kind:'failure',ended:true,runId:'original'}),true);
    assert.deepEqual(c.following(scope),[]);
    assert.deepEqual(c.list(view,{},120).goals,[]);
    assert.deepEqual(c.due(120),[]);
  });
  test('A 两库清理期间禁止未开始的写，删除前明确失败可以恢复原待办', t=>{
    const ledger=new BotLedger(':memory:');
    t.after(()=>ledger.close());
    const c=ledger.coord;
    save(ledger);
    const args=[scope.botId,scope.accountId,scope.threadId];
    c.beginErase(...args);
    assert.throws(()=>c.beginErase(...args));
    assert.throws(()=>c.decide(view,decide,101,()=>true));
    c.cancelErase(...args);
    assert.equal(c.list(view,{},102,true).items.length,1);
    const {row}=c.decide(view,decide,103,()=>true);
    c.beginErase(...args);
    assert.equal(c.claimed(card.confirmId,row.requestId),false);
  });
  for(const mode of ['unsent','sent','uncertain','denied','disabled','account']) test(`A 撤销不依赖公开事项 ${mode}`, t=>{
    const dir=fixtureDir(t,'p4-revoke-');
    const path=join(dir,'test.db');
    let ledger=new BotLedger(path,{now:()=>102});
    defer(t, () => ledger.close());
    save(ledger);
    const [r]=ledger.coord.due(101);
    if(mode!=='unsent') ledger.coord.report(r,'pending',3000);
    if(mode!=='unsent' && mode!=='uncertain') ledger.coord.report({...r,attempts:1},'sent',0);
    if(mode==='denied') ledger.coord.decide(view,{...decide,approved:false},102,()=>true);
    else if(mode==='disabled') ledger.setDshDispatchEnabled(scope.botId,scope.accountId,false);
    else if(mode==='account') ledger.purgeAccountRecords(scope.accountId,102);
    else ledger.coord.purge(scope.botId,scope.accountId,scope.threadId);
    ledger.close(); ledger=new BotLedger(path);
    const c=ledger.coord;
    assert.deepEqual(c.list(view,{},103,true).items,[]);
    const due=c.due(3100);
    assert.deepEqual(due.map(x=>[x.eventId,x.status]),mode==='unsent'?[]:[[r.eventId,'revoke']]);
    if(!due.length)return;
    assert.equal(c.report(due[0],'revoke',4000),true);
    assert.deepEqual(c.due(3900),[]);
    assert.equal(c.report(c.due(4000)[0],'suppressed',0),true);
    assert.deepEqual(c.due(4100),[]);
  });
  test('S128 旧同步新建后中途崩溃，重启只保留原号，切换独立卡仍挡同一会话', t => {
    const {ledger,path}=crashLedger(t,'inline');
    ledger.reconcileCrashedTurns(105);
    const c=ledger.coord;
    const original=c.unsettled(scope);
    assert.equal(original.delivery,'unknown');
    assert.equal(original.requestId,readFileSync(path+'.sent','utf8'));
    assert.equal(original.auth.sessionId,'s');
    assert.deepEqual(c.list(view,{},106).goals,[]);
    for (const foreign of [{nodeId:'other'},{accountId:'other'},{botId:'other'},{threadId:'other'}]) {
      assert.equal(c.unsettled({...scope,...foreign}),undefined);
    }
    assert.equal(c.unsettled(scope,{hostId:'h',sessionId:'elsewhere'}),undefined);
    save(ledger);
    assert.throws(()=>c.decide(view,decide,107,()=>true),{code:'turn/busy'});
    assert.equal(c.list(view,{},107,true).items.length,1);
    assert.equal(c.append(original.itemId,{...fact,revision:10,snapshot:true,runId:'run',ended:true}),true);
    assert.equal(c.unsettled(scope),undefined);
    assert.equal(c.decide(view,decide,108,()=>true).value.state,'claimed');
  });
  for (const phase of ['pending','claimed','sent','sync']) test(`T30 SQLite WAL SIGKILL ${phase}`, t => {
    const { ledger, path } = crashLedger(t, phase);
    ledger.reconcileCrashedTurns(105);
    const db = ledger.coord;
    assert.equal(ledger.getActiveTurn(scope.botId,'a'),null);
    if (phase !== 'sync') assert.equal(ledger.getTurnById('turn').status,'completed');
    if (phase === 'pending') {
      assert.equal(db.list(view,{},106,true).items.length,1);
      assert.equal(db.decide(view,decide,107,()=>true).action.text,action.text);
      db.finish('c','settled',108);
    }
    if (phase !== 'sync') {
      const replay = db.decide(view,decide,109,()=>true);
      assert.equal(replay.action,undefined);
      assert.equal(replay.value.state,'claimed');
      assert.throws(()=>db.decide(view,{...decide,approved:false},110,()=>true));
      assert.throws(()=>db.decide(view,{...decide,operationId:'another'},110,()=>true));
    }
    assert.equal(existsSync(path+'.sent'),phase === 'sent');
    const rows = db.following(scope);
    assert.equal(rows.length,1);
    assert.equal(rows[0].delivery,phase === 'pending' ? 'accepted':'unknown');
    assert.equal(rows[0].auth.sessionId,'s');
    const raw = new DatabaseSync(path,{readOnly:true});
    assert.equal(raw.prepare('SELECT count(*) n FROM pending_dispatch WHERE body IS NOT NULL').get().n,0);
    assert.equal(raw.prepare('SELECT count(*) n FROM account_token_reservations').get().n,0);
    raw.close();
  });
  test('原回合、配额、待办、投递原子回滚，重启保留旧表和旧数据', async () => {
    const ledger = new BotLedger(':memory:');
    let notices = 0;
    ledger.coord.onChange=()=>notices++;
    assert.throws(()=>save(ledger,true),/power/);
    await Promise.resolve();
    assert.equal(notices,0);
    assert.equal(ledger.getActiveTurn(scope.botId,'a').status,'dispatched');
    assert.deepEqual(ledger.coord.due(101),[]);
    assert.deepEqual(ledger.coord.list(view,{},102).goals,[]);
    ledger.close();
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE legacy(value INTEGER); INSERT INTO legacy VALUES(31)');
    new CoordLedger(db).start(source('r1'),fact);
    const second = new CoordLedger(db);
    assert.equal(second.list(view,{},102).goals.length,1);
    assert.equal(db.prepare('SELECT value FROM legacy').get().value,31);
    db.close();
  });
  test('T07 同会话异请求、乱序、矛盾、缺口、旧轮和静默补录', () => {
    const db = new DatabaseSync(':memory:');
    const c = new CoordLedger(db);
    const a = c.start(source('a'),fact), b = c.start(source('b'),fact);
    assert.throws(()=>c.start(source('a'),fact));
    const stage = {kind:'milestone',revision:1,stageId:'st1',runId:'run1',evidenceRef:'ev',summary:'已定位原因，下一步验证修复',at:200};
    assert.equal(c.append(a,{...stage,revision:3}),false);
    assert.equal(c.append(a,{...stage,evidenceRef:undefined}),false);
    assert.equal(c.append(a,stage),true);
    assert.equal(c.append(a,{...stage,summary:'篡改'}),false);
    assert.equal(c.append(a,{...stage,revision:2}),false);
    assert.equal(c.append(a,{...stage,revision:2,stageId:'st2',runId:'run2'}),false);
    assert.equal(c.due(1800).length,1);
    assert.equal(c.append(a,{...stage,revision:2,kind:'pending',pending:'approval',summary:'等待本人',at:210}),true);
    assert.deepEqual(c.due(2000).map(r=>r.kind),['bot/task-attention']);
    assert.equal(c.append(b,{...stage,historical:true}),true);
    assert.equal(c.append(a,{...stage,kind:'closed',pending:'none',revision:3,ended:true,summary:'本轮结束',at:230}),true);
    assert.equal(c.append(a,{...fact,revision:4,execution:'running'}),false);
    assert.equal(c.row(b).revision,2);
    assert.equal(c.due(2000).length,0);
    const goalId = c.row(a).goalId;
    assert.equal(c.get(view,goalId,250).goal.completedAt,undefined);
    assert.equal(c.append(a,{...stage,kind:'final',execution:'succeeded',revision:4,at:260}),true);
    assert.equal(c.due(2000)[0].kind,'bot/task-result');
    assert.equal(c.get(view,goalId,300).goal.completedAt,260);
    assert.throws(()=>c.get({...view,visible:()=>false},goalId,300));
    assert.deepEqual(c.list({...view,visible:()=>false},{},300).goals,[]);
    assert.equal(c.events(view,{goalId,afterSeq:7},300).resetRequired,true);
    db.prepare('DELETE FROM coord_event WHERE goalId=? AND seq=2').run(goalId);
    assert.equal(c.events(view,{goalId,afterSeq:0},300).resetRequired,true);
    db.close();
  });
  test('W0 S004/S017/S020/S098 结轮、缺证和冲突不得由读取补成目标终态', t => {
    const db = new DatabaseSync(':memory:');
    t.after(() => db.close());
    const c = new CoordLedger(db), id = c.start(source('B'), fact);
    const goalId = c.row(id).goalId;
    const final = { kind: 'final', revision: 2, at: 220, runId: 'B', execution: 'succeeded', evidenceRef: 'synthetic', summary: '仅供负例' };
    assert.equal(c.append(id, { ...fact, revision: 1, kind: 'closed', ended: true, runId: 'B', summary: '本轮结束' }), true);
    const before = c.row(id);
    for (const patch of [{ runId: 'A' }, { runId: undefined }, { evidenceRef: undefined }, { pending: 'approval' }, { delivery: 'queued' }]) {
      assert.equal(c.append(id, { ...final, ...patch }), false);
    }
    assert.equal(c.get(view, goalId, 230).goal.completedAt, undefined);
    assert.deepEqual(c.list(view, { filter: 'completed' }, 240).goals, []);
    assert.equal(c.events(view, { goalId, afterSeq: 0 }, 250).events.some(e => e.kind === 'final'), false);
    assert.deepEqual(c.row(id), before);
  });

  test('T07 多事项必须全部核实，拒绝重复终态和伪成功', () => {
    const db = new DatabaseSync(':memory:');
    const c = new CoordLedger(db);
    const a = c.start(source('first'),fact), b = c.start({...source('second'),sourceMessageId:'m_first'},fact);
    const goal = c.row(a).goalId;
    const end = {at:205,kind:'final',execution:'succeeded',revision:1,runId:'one',evidenceRef:'ev',summary:'已验证目标'};
    assert.equal(c.append(a,{...end,kind:'progress'}),false);
    assert.equal(c.append(a,end),true);
    assert.equal(c.append(a,{...end,revision:2}),false);
    assert.equal(c.get(view,goal,220).goal.completedAt,undefined);
    assert.deepEqual(c.due(220),[]);
    assert.equal(c.append(b,{...end,runId:'two'}),true);
    assert.equal(c.get(view,goal,220).goal.completedAt,205);
    assert.equal(c.due(220).length,1);
    db.close();
  });
  test('T08 原请求补查解除未知，重启只续同一条通知，撤权作废材料', () => {
    const db = new DatabaseSync(':memory:');
    let c = new CoordLedger(db);
    const id = c.start(source('lost'),{...fact,delivery:'unknown',kind:'failure'});
    const [attempt] = c.due(200);
    assert.equal(c.report(attempt,'pending',400),true);
    c = new CoordLedger(db);
    assert.deepEqual(c.due(399),[]);
    const [retry] = c.due(400);
    assert.equal(retry.attempts,1);
    assert.equal(retry.eventId,attempt.eventId);
    c.append(id,{...fact,execution:'running',at:401,revision:1});
    assert.equal(c.report(retry,'sent',0),false);
    assert.equal(c.due(402)[0].status,'revoke');
    c.detach(scope,auth,action,()=>{});
    c.revalidate(500,()=>false);
    assert.equal(db.prepare('SELECT body FROM pending_dispatch').get().body,null);
    assert.throws(()=>c.decide(view,decide,501,()=>true));
    db.close();
  });
  for (const result of ['denied','unsupported','recorded','revoked']) test(`A 首发丢回执，重试 ${result} 后清空，撤销失败只重试原事件`, async t=>{
    const ledger = new BotLedger(':memory:');
    t.after(()=>ledger.close());
    save(ledger);
    let now=1000;
    const service = new CoordService(ledger,{coordEnabled:()=>true,loadFreshPolicy:()=>({ok:true})},{},()=>now,()=>null,()=>undefined);
    service.allowed = () => 1;
    const sends=[], revokes=[];
    const publisher={
      publishTaskOnce: async r=>{ sends.push(r.eventId); if(sends.length===1) throw Error('lost'); return result; },
      revokeTaskOnce: async r=>{ revokes.push(r.eventId); if(revokes.length===1) throw Error('offline'); },
    };
    await service.drain(publisher,[]);
    now=3100;
    await service.drain(publisher,[]);
    ledger.coord.purge(scope.botId,scope.accountId,scope.threadId);
    await service.drain(publisher,[]);
    now=5500;
    await service.drain(publisher,[]);
    now=12500;
    await service.drain(publisher,[]);
    assert.equal(sends.length,2);
    assert.equal(sends[0],sends[1]);
    assert.deepEqual(revokes,result==='revoked'?[]:sends);
    assert.deepEqual(ledger.coord.due(now),[]);
  });
  test('T06 个人原请求和受管命令各自更新到原轮，不借同一会话相互结算', () => {
    const ledger = new BotLedger(':memory:');
    save(ledger);
    new CoordService(ledger,{coordEnabled:()=>true,managedSkillSpace:()=>({spaceId:'p'})},{},()=>300,()=>null,()=>undefined);
    const e = {...scope, ...auth, authEpoch:{account:1,node:1},botGrantEpoch:1,epoch:'personal',sourceTurnId:'turn',sourceMessageId:'user:turn',requestId:'personal',itemId:'q'};
    const cmd = {...auth,scope,taskId:'task',commandId:'cmd',requestId:'managed',sourceMessageId:'other'};
    ledger.personal.onObservation({...e,revision:1,phase:'waiting'});
    ledger.tasks.onObservation({...cmd,phase:'recorded'});
    const queued = ledger.coord.list(view,{},300).goals.flatMap(g=>ledger.coord.items(view,g.goalId)).find(r=>r.route==='personal');
    assert.equal(queued.delivery,'queued');
    assert.equal(queued.execution,'unknown');
    ledger.personal.onObservation({...e,revision:2,phase:'running'});
    ledger.tasks.onObservation({...cmd,phase:'completed',turnId:'managed-run',sourceSeq:7});
    const items = () => ledger.coord.list(view,{},400).goals.flatMap(g=>ledger.coord.items(view,g.goalId));
    assert.equal(items().find(r=>r.route==='personal').execution,'running');
    assert.equal(items().find(r=>r.route==='managed').ended,true);
    ledger.personal.onObservation({...e,revision:3,phase:'turn_end'});
    assert.equal(items().find(r=>r.route==='personal').ended,true);
    assert.ok(items().every(r=>r.execution==='unknown'));
    assert.deepEqual(ledger.coord.list(view,{filter:'completed'},400).goals,[]);
    assert.equal(ledger.coord.list(view,{},400,true).items.length,1);
    ledger.close();
  });
  test('分页绑定身份、条件和版本；旧项可轮转核实', () => {
    const db = new DatabaseSync(':memory:');
    const c = new CoordLedger(db);
    for(let i=0;i<53;i++) c.start(source(String(i)),fact);
    const {goals,nextCursor:cursor}=c.list(view,{},200);
    assert.equal(goals.length,20);
    assert.equal(c.list(view,{cursor},200).goals.length,20);
    assert.throws(()=>c.list({...view,spaceId:'x'},{cursor},200));
    assert.throws(()=>c.list(view,{cursor,filter:'active'},200));
    c.start(source('additional'),fact);
    assert.throws(()=>c.list(view,{cursor},200));
    const all = new Set();
    for(let i=0;i<20;i++) for(const r of c.following(scope)) all.add(r.itemId);
    assert.equal(all.size,54);
    db.close();
  });
}
