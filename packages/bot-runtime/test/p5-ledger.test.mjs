import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { botMainThreadId, isBotCoordTopicId, isBotThreadSummary } from '@dsh-mobile/protocol';
import { BotLedger } from '../lib/ledger.js';

const bot = 'bot_research', account = 'a', threadId = botMainThreadId(bot,account);
const scope = { accountId:account, botId:bot, nodeId:`bn_${'1'.repeat(32)}`, spaceId:'p', threadId };
const auth = {hostId:'h', grantEpoch:1, switchRevision:1, sessionId:'s'};
const view = {...scope, visible:()=>true};
const intent = {title:'表格适配', maxPerBot:10};
const day = 86400000;
const fact = {revision:0,kind:'progress',at:100,delivery:'accepted',summary:'已受理'};
const final = {revision:1,kind:'final',at:200,execution:'succeeded',runId:'run',evidenceRef:'synthetic',summary:'已核实'};
const denied = {code:'permission/denied'};
const source = (requestId, message = requestId) => ({...scope,auth,route:'ordinary',sourceMessageId:`user:${message}`,requestId});
const temp = mkdtempSync(join(tmpdir(),'p5-ledger-'));
after(()=>rmSync(temp,{recursive:true,force:true}));
let serial = 0;
const dbFile = () => join(temp,`${++serial}.sqlite`);
function open(t, file = ':memory:') {
  const ledger = new BotLedger(file);
  t.after(()=>ledger.close());
  ledger.threads.ensureMainThread(bot,account,1);
  return ledger;
}
function completed(c,id = 'one') {
  const itemId = c.start(source(id),fact,intent);
  assert.ok(c.append(itemId,final));
  return c.row(itemId).goalId;
}

test('T09 首次登记按目标唯一绑定，原话题、消息和事件不复制，查询不补建', t=>{
  const {coord:c,threads} = open(t);
  const a = c.start(source('first'),fact,intent);
  const goalId = c.row(a).goalId;
  assert.equal(c.get(view,goalId,100).goal.title,intent.title);
  const link = c.topics.get(view,goalId);
  assert.ok(isBotCoordTopicId(link.topicThreadId));
  assert.throws(()=>c.start(source('first'),fact,intent),{code:'dsh/target-changed'});
  const b = c.start(source('second','first'),fact,{...intent,title:'其他标题'});
  assert.equal(c.row(b).goalId,goalId);
  assert.equal(c.topics.get(view,goalId).topicThreadId,link.topicThreadId);
  assert.equal(c.events(view,{goalId,afterSeq:0},200).events.length,2);
  const [topic] = c.topics.list(view);
  assert.ok(isBotThreadSummary(topic));
  assert.equal(topic.title,intent.title);
  assert.equal(topic.messageCount,0);
  assert.equal(threads.getThread(bot,account,topic.threadId),null);
  assert.equal(threads.countThreads(bot,account),1);
  assert.throws(()=>threads.resolveOwnedThread(bot,account,topic.threadId));
  const short = c.row(c.start(source('short'),fact)).goalId;
  assert.equal(c.topics.get(view,short).topicThreadId,undefined);
  c.start(source('more','short'),fact,intent);
  assert.equal(c.topics.get(view,short).topicThreadId,undefined);
  assert.equal(c.topics.list(view).length,1);
});

test('T09 仅显式跨话题可列出获准目标，源话题详情、事件和待办不放宽，游标绑定筛选', t=>{
  const {coord:c,threads} = open(t);
  const other = threads.createThread(bot,account,'另一话题').threadId;
  const across = {...view,threadId:other};
  const args = {threadId:other,across:true};
  const a = c.row(c.start(source('a'),fact,intent)).goalId;
  c.start(source('b'),{...fact,at:110},intent);
  assert.equal(c.list(across,args,200).goals.length,2);
  assert.deepEqual(c.list(across,{threadId:other},200).goals,[]);
  assert.deepEqual(c.list(across,args,200,true).items,[]);
  assert.throws(()=>c.get(across,a,200),denied);
  assert.throws(()=>c.events(across,{goalId:a,afterSeq:0},200),denied);
  const {topicThreadId} = c.topics.get(across,a);
  for (const filter of [{topicThreadId},{since:100,until:110}]) {
    assert.deepEqual(c.list(across,{...args,...filter},200).goals.map(g=>g.goalId),[a]);
  }
  const range = {...args,since:0,until:150,limit:1};
  const {nextCursor:cursor} = c.list(across,range,200);
  assert.ok(cursor);
  assert.throws(()=>c.list(across,{...range,since:1,cursor},200));
  c.start({...source('more','a'),auth:{...auth,hostId:'other'}},fact,intent);
  for (const changed of [{nodeId:'n'},{accountId:'b'},{botId:'b'},{spaceId:'z'},{visible:r=>r.auth.hostId==='h'}]) {
    const hidden = {...across,...changed};
    assert.deepEqual(c.list(hidden,{...args,topicThreadId},200).goals,[]);
    assert.throws(()=>c.topics.get(hidden,a),denied);
    assert.throws(()=>c.topics.get(hidden,'missing'),denied);
    assert.ok(!c.topics.list(hidden,true).some(r=>r.threadId===topicThreadId));
  }
});

test('T10 预演只读，按全部可信终态、授权和时间筛选，既有终态不随浏览变旧', t=>{
  const file = dbFile();
  const {coord:c} = open(t,file);
  const reader = new DatabaseSync(file,{readOnly:true});
  t.after(()=>reader.close());
  const goalId = completed(c);
  const first = c.items(view,goalId)[0];
  c.start(source('short'),fact);
  const incomplete = [{},{pending:'approval'},{execution:'running'},{execution:'failed',ended:true},
    {delivery:'unknown'},{pending:'question'},{ended:true},{execution:'interrupted',ended:true}];
  for (const [i,extra] of incomplete.entries()) {
    c.start(source('incomplete'+i),{...fact,...extra},intent);
  }
  const due = 200+7*day;
  const version = () => reader.prepare('PRAGMA data_version').get().data_version;
  const before = version();
  assert.deepEqual(c.topics.preview(view,due-1),[]);
  assert.deepEqual(c.topics.preview({...view,visible:()=>false},due),[]);
  assert.deepEqual(c.topics.preview(view,due,8),[]);
  assert.deepEqual(c.topics.preview(view,due).map(p=>p.goalId),[goalId]);
  assert.equal(c.topics.get(view,goalId).archived,false);
  assert.equal(c.get(view,goalId,due).items[0].freshness,'current');
  assert.equal(version(),before);
  c.contact(first.itemId,first.revision,'stale');
  assert.equal(c.get(view,goalId,due).items[0].freshness,'stale');
  assert.deepEqual(c.topics.preview(view,due),[]);
});

test('T09 话题配额含默认、普通和已建任务，超限保留原委托，清空时阻断旧来源复活', t=>{
  const file = dbFile();
  const {coord:c,threads} = open(t,file);
  const origin = threads.createThread(bot,account,'普通话题').threadId;
  const limited = {...intent,maxPerBot:3};
  const initial = {...source('initial'),threadId:origin};
  const goalId = c.row(c.start(initial,fact,limited)).goalId;
  const other = c.row(c.start(source('other'),fact,limited)).goalId;
  assert.equal(c.topics.list(view).length,1);
  assert.equal(c.topics.get(view,other).topicThreadId,undefined);
  assert.equal(c.list(view,{threadId,across:true},300).goals.length,2);
  const {topicThreadId} = c.topics.get(view,goalId);
  c.beginErase(bot,account,origin);
  assert.deepEqual(c.topics.list(view),[]);
  assert.throws(()=>c.start({...initial,requestId:'during'},fact,limited));
  threads.clearThreadData(bot,account,origin);
  const reopened = open(t,file).coord;
  assert.throws(()=>reopened.topics.get(view,goalId),denied);
  assert.throws(()=>reopened.topics.update(view,topicThreadId,{pinned:true},400),denied);
  assert.throws(()=>reopened.start({...initial,requestId:'late'},fact,limited));
  assert.equal(reopened.topics.get(view,other).topicThreadId,undefined);
  const next = {...source('next'),threadId:origin};
  reopened.start(next,fact,limited);
  assert.equal(reopened.topics.list(view).length,1);
  threads.deleteThreadRecord(bot,account,origin);
  assert.deepEqual(reopened.topics.list(view,true),[]);
  const raw = new DatabaseSync(file,{readOnly:true});
  t.after(()=>raw.close());
  const erased = () => raw.prepare('SELECT * FROM coord_erased').all();
  assert.equal(erased().length,2);
  assert.doesNotMatch(JSON.stringify(erased()),/user:|表格适配|initial|next/);
  c.purge(null,account);
  assert.deepEqual(erased(),[]);
});

test('T09 不可见任务和其他空间不消耗可见容量，不持久化授权回调', t=>{
  const c = open(t).coord;
  const limited = {...intent,maxPerBot:2,visible:r=>r.auth.hostId==='h'};
  c.start({...source('hidden'),auth:{...auth,hostId:'revoked'}},fact,intent);
  c.start({...source('other'),spaceId:'elsewhere'},fact,intent);
  const item = c.start(source('visible'),fact,limited);
  c.start(source('full'),fact,limited);
  assert.equal(c.topics.list({...view,visible:limited.visible}).length,1);
  assert.equal(c.topics.list(view).length,2);
  assert.equal(c.topics.list({...view,spaceId:'elsewhere'}).length,1);
  assert.equal('visible' in c.row(item),false);
});

test('T10 归档重新核验置顶、撤权、补充和版本，恢复同一引用并重算时间', t=>{
  const file = dbFile();
  const c = open(t,file).coord, peer = open(t,file).coord;
  const goalId = completed(c);
  const due = 200+7*day;
  const [first] = c.topics.preview(view,due);
  const id = first.topicThreadId;
  const events = () => c.events(view,{goalId,afterSeq:0},due);
  const before = events();
  assert.equal(c.topics.archive(view,first,due-1),false);
  assert.equal(c.topics.archive(view,first,due,8),false);
  assert.equal(c.topics.archive({...view,visible:()=>false},first,due),false);
  peer.topics.update(view,id,{pinned:true},due);
  assert.deepEqual(c.topics.preview(view,due),[]);
  assert.equal(c.topics.archive(view,first,due),false);
  assert.throws(()=>c.topics.update(view,id,{archived:true},due),denied);
  peer.topics.update(view,id,{pinned:false},due);
  assert.equal(c.topics.archive(view,first,due),false);
  const [current] = c.topics.preview(view,due);
  assert.equal(c.topics.archive(view,current,due),true);
  assert.equal(peer.topics.archive(view,current,due),false);
  assert.throws(()=>peer.topics.update(view,id,{pinned:true},due),denied);
  assert.equal(c.topics.get(view,goalId).archived,true);
  assert.deepEqual(c.topics.list(view),[]);
  assert.equal(c.topics.list(view,true)[0].threadId,id);
  assert.equal(c.list(view,{threadId,across:true,filter:'archived'},due).goals[0].goalId,goalId);
  assert.deepEqual(events(),before);
  const restoreAt = due+100;
  assert.equal(peer.topics.update(view,id,{archived:false},restoreAt).threadId,id);
  assert.equal(c.topics.archive(view,current,restoreAt+8*day),false);
  assert.equal(c.topics.get(view,goalId).archived,false);
  assert.deepEqual(events(),before);
  assert.deepEqual(c.topics.preview(view,restoreAt+7*day-1),[]);
  const [after] = c.topics.preview(view,restoreAt+7*day);
  assert.equal(after.topicThreadId,id);
  const at = restoreAt+7*day;
  const supplement = peer.start(source('more','one'),{...fact,at},intent);
  assert.equal(c.topics.archive(view,after,at),false);
  assert.equal(c.get(view,goalId,at).goal.completedAt,undefined);
  assert.throws(()=>c.topics.update(view,id,{archived:true},at),denied);
  assert.deepEqual(c.topics.preview(view,at+30*day),[]);
  assert.ok(peer.append(supplement,{...final,at:at+1}));
  assert.ok(c.topics.update(view,id,{archived:true},at+2).archived);
  peer.start(source('again','one'),{...fact,at:at+3});
  assert.equal(c.topics.get(view,goalId).archived,false);
  assert.equal(c.get(view,goalId,at+4).goal.completedAt,undefined);
  assert.equal(c.get(view,goalId,at+4).goal.revision,5);
});

test('T10 删除任务话题不删原事件、不复活，清理账号按范围删除', t=>{
  const file = dbFile();
  const c = open(t,file).coord;
  const goalId = completed(c);
  const [candidate] = c.topics.preview(view,8*day);
  const peer = open(t,file);
  const id = candidate.topicThreadId;
  assert.throws(()=>c.topics.delete({...view,visible:()=>false},id),denied);
  peer.coord.topics.delete(view,id);
  assert.equal(c.topics.archive(view,candidate,8*day),false);
  assert.throws(()=>c.topics.update(view,id,{archived:false},8*day),denied);
  assert.deepEqual(c.topics.list(view,true),[]);
  assert.equal(c.topics.get(view,goalId).topicThreadId,undefined);
  assert.equal(c.events(view,{goalId,afterSeq:0},8*day).events.length,2);
  c.start(source('late','one'),fact,intent);
  const reopened = open(t,file).coord;
  assert.deepEqual(reopened.topics.list(view,true),[]);
  assert.equal(reopened.topics.get(view,goalId).topicThreadId,undefined);
  completed(reopened,'another');
  peer.purgeUserRecords(bot,'other');
  assert.equal(c.topics.list(view).length,1);
  peer.purgeUserRecords(bot,account);
  assert.deepEqual(c.topics.list(view,true),[]);
  assert.throws(()=>c.topics.get(view,goalId),denied);
});

test('T10 未决派发、缺少终态事件、来源被清理和异常终态均阻止写入', t=>{
  const file = dbFile();
  const c = open(t,file).coord;
  const raw = new DatabaseSync(file);
  t.after(()=>raw.close());
  const goalId = completed(c);
  const due = 8*day;
  const [candidate] = c.topics.preview(view,due);
  const [row] = c.items(view,goalId);
  c.beginErase(bot,account,threadId);
  assert.equal(c.topics.archive(view,candidate,due),false);
  c.cancelErase(bot,account,threadId);
  for (const state of ['pending','claimed']) {
    raw.prepare(`INSERT INTO pending_dispatch VALUES('c',?,'[]','t','tool','r',?,1,100,'',NULL)`).run(row.itemId,state);
    assert.equal(c.topics.archive(view,candidate,due),false);
    raw.exec('DELETE FROM pending_dispatch');
  }
  raw.exec('UPDATE coord_goal SET hold=1');
  assert.equal(c.topics.archive(view,candidate,due),false);
  raw.exec('UPDATE coord_goal SET hold=0');
  assert.equal(c.topics.preview(view,due).length,1);
  const interrupted = c.start(source('bad'),{...fact,execution:'interrupted',ended:true},intent);
  assert.equal(c.append(interrupted,final),false);
  const active = c.start(source('active'),fact,intent);
  for (const extra of [{delivery:'unknown'},{pending:'approval'},{pending:'question'},{evidenceRef:''},{runId:''}]) {
    assert.equal(c.append(active,{...final,...extra}),false);
  }
  raw.prepare('DELETE FROM coord_event WHERE itemId=? AND seq=2').run(row.itemId);
  assert.equal(c.topics.archive(view,candidate,due),false);
  completed(c,'other');
  const [missingOrigin] = c.topics.preview(view,due);
  raw.exec('DELETE FROM bot_threads');
  assert.equal(c.topics.archive(view,missingOrigin,due),false);
});

if (process.env.CETUS_P5_BASE) test('T10 实际旧版追加事项，重新升级后沿原关联重开并清除完成时间', async t=>{
  const base = resolve(process.env.CETUS_P5_BASE,'packages/bot-runtime/lib/ledger.js');
  const {BotLedger:Previous} = await import(pathToFileURL(base));
  const file = dbFile();
  const current = new BotLedger(file);
  current.threads.ensureMainThread(bot,account,1);
  const goalId = completed(current.coord);
  const [candidate] = current.coord.topics.preview(view,8*day);
  assert.ok(current.coord.topics.archive(view,candidate,8*day));
  current.close();
  const previous = new Previous(file);
  assert.equal(previous.coord.topics,undefined);
  const second = previous.coord.start(source('second','one'),{...fact,at:9*day});
  assert.equal(previous.coord.row(second).goalId,goalId);
  assert.equal(previous.threads.listThreads(bot,account,{includeArchived:true}).length,1);
  previous.close();
  const c = open(t,file).coord;
  const reopened = c.topics.get(view,goalId);
  assert.equal(reopened.archived,false);
  assert.equal(reopened.topicThreadId,candidate.topicThreadId);
  assert.equal(c.get(view,goalId,10*day).goal.completedAt,undefined);
  assert.equal(c.events(view,{goalId,afterSeq:0},10*day).events.length,3);
  assert.equal(c.topics.archive(view,candidate,30*day),false);
});
