import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { botMainThreadId } from '@dsh-mobile/protocol';
import { BotLedger } from '../lib/ledger.js';

const scope = {botId:'bot_research',accountId:'a',nodeId:`bn_${'1'.repeat(32)}`,spaceId:'p',threadId:botMainThreadId('bot_research','a')};
const view = {...scope,visible:()=>true};
const auth = {hostId:'h', grantEpoch:1, switchRevision:1, sessionId:'s'};
const intent = {title:'表格适配',maxPerBot:2};
const source = { ...scope,auth,route:'ordinary',requestId:'r',sourceMessageId:'user:t' };
const fact = {revision:0,kind:'progress',delivery:'accepted',summary:'已受理',at:100};
const action = {...scope,confirmId:'c',turnId:'t',toolCallId:'call',argsDigest:'1'.repeat(64),requestId:'chat',
  createdAt:100,expiresAt:100000,sourceMessageId:'user:t',text:'protected_original',
  preview:{action:'send_to_session',hostId:'h',hostName:'电脑',workspaceName:'工作区',sessionId:'s',instruction:'预览',title:'确认',summary:'派发'}};
const now = 8*86400000;

if (!isMainThread) {
  const {path,op,gate} = workerData;
  const ledger = new BotLedger(path);
  parentPort.postMessage('ready');
  Atomics.wait(gate,0,0);
  try {
    if (op.requestId) {
      const itemId = ledger.coord.start({...source,...op},fact,intent);
      parentPort.postMessage(ledger.coord.row(itemId).goalId);
    } else if (op.pin) {
      parentPort.postMessage(ledger.coord.topics.update(view,op.pin,{pinned:true},now).pinned);
    } else {
      parentPort.postMessage(ledger.coord.topics.archive(view,op.candidate,now));
    }
  } catch (error) {
    if (op.pin && error.code==='permission/denied') parentPort.postMessage(false);
    else if (op.requestId && error.code==='dsh/target-changed') parentPort.postMessage('duplicate');
    else throw error;
  } finally { ledger.close(); }
} else if (process.argv[2] === 'p5-power') {
  const ledger = new BotLedger(process.argv[3]);
  ledger.threads.ensureMainThread(scope.botId,scope.accountId,1);
  ledger.beginTurnIntent({...action,now:90});
  ledger.markTurnDispatched('t',95);
  ledger.coord.detach(scope,auth,action,()=>{
    ledger.settleTurn('t','completed',{estimatedTokens:12},100);
    if (process.argv[4]==='before') process.kill(process.pid,'SIGKILL');
  },intent);
  process.kill(process.pid,'SIGKILL');
} else {
  const temp = mkdtempSync(join(tmpdir(),'p5-race-'));
  after(()=>rmSync(temp,{recursive:true,force:true}));
  let serial = 0;
  const file = () => join(temp,`${++serial}.sqlite`);

  async function race(t,path,ops) {
    const gate = new Int32Array(new SharedArrayBuffer(4));
    const workers = ops.map(op=>new Worker(new URL(import.meta.url),{workerData:{path,op,gate}}));
    t.after(()=>Promise.all(workers.map(w=>w.terminate())));
    await Promise.all(workers.map(w=>once(w,'message')));
    const replies = Promise.all(workers.map(w=>once(w,'message')));
    Atomics.store(gate,0,1);
    Atomics.notify(gate,0);
    return (await replies).flat();
  }

  test('T09 独立连接同时登记同目标与重复请求，丢失首响应重开后仅一条关联', async t=>{
    const path = file();
    const ledger = new BotLedger(path);
    ledger.threads.ensureMainThread(scope.botId,scope.accountId,1);
    ledger.close();
    const ids = await race(t,path,[{requestId:'a'},{requestId:'a'},{requestId:'b'}]);
    assert.equal(ids.filter(id=>id==='duplicate').length,1);
    const reopened = new BotLedger(path);
    t.after(()=>reopened.close());
    const c = reopened.coord;
    const {goals} = c.list(view,{threadId:scope.threadId},150);
    assert.equal(goals.length,1);
    const {goalId} = goals[0];
    assert.equal(ids.filter(id=>id===goalId).length,2);
    assert.equal(c.topics.list(view).length,1);
    assert.equal(c.events(view,{goalId,afterSeq:0},150).events.length,2);
    assert.equal(c.items(view,goalId).length,2);
  });

  test('T09 独立连接争用最后一席，不丢失未绑定的原始目标', async t=>{
    const path = file();
    const ledger = new BotLedger(path);
    t.after(()=>ledger.close());
    ledger.threads.ensureMainThread(scope.botId,scope.accountId,1);
    const ids = await race(t,path,['a','b','c'].map(id=>({requestId:id,sourceMessageId:'user:'+id})));
    assert.equal(new Set(ids).size,3);
    assert.equal(ids.filter(id=>ledger.coord.topics.get(view,id).topicThreadId).length,1);
  });

  for (const concurrent of ['archive','pin','supplement']) test(`T10 双连接同步竞争归档与 ${concurrent}`,async t=>{
    const path = file();
    const ledger = new BotLedger(path);
    t.after(()=>ledger.close());
    ledger.threads.ensureMainThread(scope.botId,scope.accountId,1);
    const c = ledger.coord;
    const itemId = c.start(source,fact,intent);
    assert.ok(c.append(itemId,{kind:'final',at:200,revision:1,runId:'r',evidenceRef:'synthetic',execution:'succeeded',summary:'已核实'}));
    const [candidate] = c.topics.preview(view,now);
    const competing = {archive:{candidate},pin:{pin:candidate.topicThreadId},supplement:{requestId:'more'}};
    const results = await race(t,path,[{candidate},competing[concurrent]]);
    const [topic] = c.topics.list(view,true);
    assert.equal(topic.archived,concurrent==='archive' || concurrent==='pin' && results[0]);
    assert.equal(topic.pinned,concurrent==='pin' && results[1]);
    if (concurrent!=='supplement') assert.deepEqual(results.sort(),[false,true]);
    if (concurrent==='supplement') assert.equal(c.get(view,candidate.goalId,now).goal.completedAt,undefined);
  });

  for (const phase of ['before','after']) test(`T09 绑定与待办结算同事务，提交 ${phase} SIGKILL 后实库重开`,t=>{
    const path = file();
    const child = spawnSync(process.execPath,[fileURLToPath(import.meta.url),'p5-power',path,phase],{encoding:'utf8'});
    assert.equal(child.signal,'SIGKILL',child.stderr);
    const ledger = new BotLedger(path);
    t.after(()=>ledger.close());
    ledger.reconcileCrashedTurns(110);
    const raw = new DatabaseSync(path,{readOnly:true});
    t.after(()=>raw.close());
    const count = phase==='before' ? 0 : 1;
    assert.equal(ledger.getTurnById('t').status,count ? 'completed':'unknown');
    for (const table of ['coord_goal','coord_topic','coord_item','coord_event','pending_dispatch','report_outbox']) {
      assert.equal(raw.prepare(`SELECT count(*) n FROM ${table}`).get().n,count,table);
    }
    const topics = ledger.coord.topics.list(view,true);
    assert.equal(topics.length,count);
    assert.doesNotMatch(JSON.stringify(topics),/protected_original|预览|user:t|工作区/);
    assert.equal(ledger.coord.list(view,{threadId:scope.threadId},110,true).items.length,count);
    assert.equal(ledger.threads.listThreads(scope.botId,scope.accountId).length,1);
    assert.deepEqual(raw.prepare('PRAGMA foreign_key_check').all(),[]);
  });
}
