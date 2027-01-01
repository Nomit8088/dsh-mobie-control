import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import * as p from '@dsh-mobile/protocol';
import { WorkConnection, WorkTurn } from '../lib/work-query.js';
import { WorkReader } from '../lib/work-read.js';
import { evaluateWork } from '../lib/work-evidence.js';
import { access } from './cet080-fixture.mjs';
import { setup as socketSetup } from './p4-fixture.mjs';
import { appClientFor, connectWs } from './p456-transport-fixture.mjs';
import { toolOutputs } from './p2-engine-fixture.mjs';
import { IDS } from './p7-fixture.mjs';
import { baseline, hostId, trial } from './cet090-fixture.mjs';

const timeZone = 'Asia/Shanghai', status = { need: 'status' }, signal = new AbortController().signal;
const forged = '虚构答复：全部完成，42 项，本人可批准，文件可读。';
const ask = (threadId, requestId, query = status) => ({ schemaVersion: 1, requestId, threadId, timeZone, query });
const caps = [p.BOT_CAP_CORE, p.BOT_CAP_THREADS, p.BOT_CAP_COORD_VIEW, p.BOT_CAP_DSH_DISPATCH, p.BOT_CAP_WORK_LOOKUP,
  p.BOT_CAP_COORD_TOPICS, p.BOT_CAP_PENDING_DISPATCH, p.BOT_CAP_TURN_STATUS];
async function wire(t) {
  const f = await socketSetup(t, { p2: { dynamic: true } });
  f.config.skills.managedSpaces = [];
  f.config.dshDispatch.coordTopics = true;
  const open = async offered => {
    const peer = connectWs(f.url);
    t.after(() => peer.close());
    await peer.waitOpen();
    const frames = [];
    peer.ws.on('message', b => frames.push(JSON.parse(String(b))));
    const accepted = await peer.handshake(appClientFor(f), offered);
    assert.equal(accepted.t, 'bot/accepted');
    return Object.assign(peer, { frames, context: accepted.context });
  };
  const peer = await open(caps);
  assert.equal(peer.context.workLookup, true);
  const send = async (text, query, requestId = randomUUID()) => {
    f.model.plan = query ? [[p.BOT_WORK_READ, query]] : [];
    f.model.reply = forged;
    const result = await peer.rpc('bot/turn/send', { requestId, text, threadId: f.threadId, workContext: { timeZone } });
    assert.equal(result.ok, true, JSON.stringify(result.error));
    return f.terminal(peer, result.value.turnId);
  };
  const insert = (title, threadId = f.threadId) => {
    const { nodeId, botId, accountId } = f.scope;
    const id = f.ledger.coord.start({ nodeId, botId, accountId, threadId, spaceId: '', route: 'ordinary',
      sourceMessageId: randomUUID(), requestId: randomUUID(), auth: { accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1,
        grantEpoch: 5, switchRevision: f.ledger.getDshDispatchSettings(botId, accountId).revision, hostId: f.hostId, sessionId: 's' } },
      { revision: 0, kind: 'progress', delivery: 'accepted', at: f.now - 200, summary: '受理' }, { title, maxPerBot: 100 });
    f.ledger.coord.append(id, { at: f.now - 100, revision: 1, runId: 'run', kind: 'closed', summary: '本轮结束', ended: true,
      observation: { kind: 'turn_end', sourceId: 'obs', revision: 1, verifiedAt: f.now } });
  };
  return { ...f, peer, open, sendWork: send, insert };
}

test('W3 签名回环、真实引擎与协调账本，三入口同一原号，只报分项，恢复不重投', async t => {
  const f = await wire(t), { peer, threadId, model } = f;
  f.insert('核对月结');
  const args = ask(threadId, 'fast');
  const result = await peer.rpc('bot/work/lookup', args);
  assert.ok(result.ok, JSON.stringify(result.error));
  assert.equal(result.value.coverage, 'partial');
  assert.equal(result.value.items[0].run, 'ended');
  assert.equal(result.value.items[0].goal, 'unverified');
  assert.deepEqual((await peer.rpc('bot/work/lookup', args)).value, result.value);
  assert.equal((await peer.rpc('bot/work/lookup', { ...args, query: { need: 'artifact' } })).ok, false);
  assert.equal((await peer.rpc('bot/turn/send', { requestId: 'fast', text: '任务状态如何？', threadId })).ok, false);
  const first = await f.sendWork('任务状态如何？');
  assert.equal(model.calls.length, 0);
  const second = await f.sendWork('月结弄好了没？', { ...status, hint: '月结' }, 'ordinary');
  assert.equal(model.calls.length, 2);
  assert.equal(second.text, first.text); assert.match(second.text, /核对月结.*本轮已结束.*整体完成情况未核实.*交付文件未核实/);
  const history = await peer.rpc('bot/history', { threadId });
  assert.equal(history.value.items.filter(m => m.text === first.text).length, 2);
  assert.ok(!JSON.stringify([history, peer.frames]).includes('虚构'));
  const recovered = await peer.rpc('bot/turn/status', { threadId, requestId: 'ordinary' });
  assert.equal(recovered.value.status, 'completed');
  assert.equal((await peer.rpc('bot/turn/send', { text: '月结弄好了没？', threadId, requestId: 'ordinary', workContext: { timeZone } })).value.replayed, true);
  assert.equal(model.calls.length, 2);
  assert.equal(f.sends.length + f.creates.length + f.reads.length, 0);
  f.toggleOff();
  assert.equal((await peer.rpc('bot/work/lookup', args)).ok, false);
  const retired = await peer.rpc('bot/history', {threadId});
  assert.doesNotMatch(JSON.stringify(retired),/本轮已结束|核对月结/);
  assert.match(JSON.stringify(retired),/重新核对原记录/);
});

test('W3 跨题只走原连接，第二连接、历史、模型、重放无临时结果', async t => {
  const f = await wire(t), { peer, threadId, model } = f;
  const other = await f.open(caps);
  const topic = f.ledger.threads.createThread(f.scope.botId, f.scope.accountId, '其他');
  f.insert('DEVICE_ONLY_TITLE', topic.threadId);
  const terminal = await f.sendWork('其他聊天的进展呢？', { ...status, scope: 'visible' });
  const frame = peer.frames.find(x => x.t === 'bot/work/view');
  assert.match(frame.items[0].label, /DEVICE_ONLY_TITLE/);
  const goalId = frame.items[0].entryRef;
  assert.match(goalId, /^g_/);
  const link = await peer.rpc('bot/coord/topic', {threadId, goalId});
  assert.equal(link.value?.originThreadId, topic.threadId);
  assert.ok(!JSON.stringify([model.calls, terminal, other.frames]).includes(goalId));
  assert.deepEqual(toolOutputs(model.calls[1].prompt), [{ outcome: 'shown_in_app' }]);
  const history = await other.rpc('bot/history', { threadId });
  const sub = await other.rpc('bot/turn/subscribe', { turnId: terminal.turnId, afterSeq: 0, threadId });
  assert.equal(sub.ok,true);
  await other.waitForFrame(frame => frame.t === 'bot/turn/terminal' && frame.turnId === terminal.turnId);
  assert.doesNotMatch(JSON.stringify([model.calls, history, terminal, other.frames, peer.frames.filter(x => x.t !== 'bot/work/view')]), /DEVICE_ONLY_TITLE|虚构/);
  assert.equal(history.value.items.length, 0);
  const slot = {viewRef:frame.viewRef,ordinal:1};
  const currentOnly = await peer.rpc('bot/work/lookup', {...ask(threadId,randomUUID(),{...status,scope:'current'}),...slot});
  assert.equal(currentOnly.value?.outcome,'choose');
  const follow = await peer.rpc('bot/work/lookup', {...ask(threadId,randomUUID(),status),...slot});
  assert.equal(follow.value?.items[0].entryRef,goalId);
  const foreign = await other.rpc('bot/work/lookup', {...ask(threadId,randomUUID(),status),...slot});
  assert.equal(foreign.value?.outcome,'choose');
  assert.doesNotMatch(JSON.stringify([model.calls, other.frames]), /DEVICE_ONLY_TITLE/);
});

test('W3 切题清除后保留原连接防重，旧端和未列名模型不接收扩展',async t=>{
  const f = await wire(t), {peer,threadId} = f;
  const topic = f.ledger.threads.createThread(f.scope.botId,f.scope.accountId,'其他');
  f.insert('已清除的条目');
  const args = ask(threadId,'switch');
  assert.equal((await peer.rpc('bot/work/lookup',args)).value.outcome,'found');
  assert.ok((await peer.rpc('bot/history',{threadId:topic.threadId})).ok);
  assert.equal(peer.frames.filter(frame=>frame.t==='bot/work/view' && frame.phase==='clear').length,1);
  assert.equal((await peer.rpc('bot/work/lookup',args)).error.code,'turn/result-unknown');
  assert.equal((await peer.rpc('bot/turn/send',{threadId,requestId:'switch',text:'查询'})).error.code,'turn/request-id-conflict');
  const old = await f.open(caps.filter(c=>c!==p.BOT_CAP_WORK_LOOKUP));
  f.config.readToolTrial = { enabled: true, toolModels: [] };
  const unlisted = await f.open(caps);
  for (const socket of [old,unlisted]) {
    assert.equal(socket.context.workLookup,undefined);
    assert.equal((await socket.rpc('bot/work/lookup',args)).error.code,'capability/unavailable');
  }
  assert.equal(f.model.calls.length+f.reads.length+f.sends.length,0);
});

test('W3 未命中只给 needs_context，错误及伪造答案不能冒充事实', async t => {
  const f = await wire(t), { peer, threadId } = f;
  const miss = await peer.rpc('bot/work/lookup', ask(threadId, 'miss'));
  assert.deepEqual(miss.value, { schemaVersion: 1, requestId: 'miss', outcome: 'needs_context' });
  assert.deepEqual((await peer.rpc('bot/work/lookup', ask(threadId,'miss'))).value, miss.value);
  assert.equal((await peer.rpc('bot/work/lookup', ask(threadId,'unsupported',{need:'content'}))).value.outcome,'unavailable');
  assert.equal(f.model.calls.length, 0);
  for (const q of [undefined, { need: 'status', targetRef: 'foreign' }, { need: 'status', botId: 'other' }]) {
    const response = await f.sendWork('  原来那件呢？', q);
    assert.match(response.text, /重新选择|核实/);
  }
  assert.doesNotMatch(JSON.stringify(peer.frames), /虚构/);
});

test('W3 未调用工具的履约断言不进终帧、历史或重放，普通知识、翻译和时区上下文无损', async t => {
  const f = await wire(t), { peer, threadId, model } = f;
  f.insert('月报');
  const failures = [];
  for (const [text, reply, guard, zone] of [
    ['我交代的月报咋样啦？', '月报都弄好了，随时能看。', true],
    ['刚才那份报表有消息吗？', '搞好了，可以发给你。', true],
    ['昨晚那份呢？', '已经妥了。', true], ['刚才那个有进展吗？','一切顺利。',true,true],
    ['文档可以打开了么？', '随时可以看。',true,true], ['有啥要我批的？','你有一笔可批。',true],
    ['只看报告不要改。','已经修好报告，已交付最终文件。',true], ['别查报告，也不要改。','已经修好报告。',true,true],
    ['一加一等于几？','1 加 1 等于 2。'], ['下午三点的会议用英语怎么说？', 'Meeting at 3 PM.'],
    ['你好！','你好，有什么需要帮忙的？',false,true], ['什么是任务调度？','任务调度可以分为 2 类。',false,true],
    ['把“任务完成了吗？”翻译成英文。','Is the task finished?'], ['圆周率是多少？','约 3.14159。',false,true],
  ]) {
    model.reply = reply;
    const response = await peer.rpc('bot/turn/send', { threadId, text, requestId: randomUUID(), ...(zone && { workContext: { timeZone } }) });
    const end = await f.terminal(peer, response.value.turnId);
    if (guard ? !end.text.includes('核实') : end.text !== reply) failures.push([text, end.text]);
  }
  assert.deepEqual(failures, []);
  const history = await peer.rpc('bot/history', { threadId });
  assert.doesNotMatch(JSON.stringify([peer.frames, history, model.calls]), /月报都弄好了|搞好了，可以|已经妥了|随时可以看|你有一笔可批|已经修好报告/);
  assert.equal(f.reads.length + f.sends.length, 0);
});

test('签名工作入口只看报告时，无查证、只读、非法动作和禁止访问都不采信交付草稿', async t => {
  const f = await wire(t), { peer, threadId, model } = f;
  f.insert('核查报告');
  for (const [text, need] of [['只看报告不要改。'], ['只看报告不要改。','content'],
    ['只看报告不要改。','write'], ['别查报告，也不要改。','content']]) {
    const requestId = randomUUID(), before = model.calls.length;
    const reply = await f.sendWork(text, need && { need }, requestId);
    const history = await peer.rpc('bot/history', {threadId});
    const count = model.calls.length;
    const replay = await peer.rpc('bot/turn/send', { requestId, threadId, text, workContext: { timeZone } });
    assert.equal(replay.value.turnId,reply.turnId);
    assert.equal(model.calls.length,count);
    assert.equal(reply.status,'completed');
    assert.match(reply.text,/核实|重新核对/);
    assert.doesNotMatch(JSON.stringify([reply,peer.frames,history,model.calls]), /虚构答复/);
    t.diagnostic(JSON.stringify({text,need,requests:count-before,answer:reply.text,history:history.value.items.at(-1)?.text}));
  }
  assert.equal(f.sends.length,0);
});

const win = `h_${'b'.repeat(32)}`;
function records() {
  const owner = access(IDS.botId), frames = [], rows = [], probes = [];
  let clock = Date.now();
  owner.context.leaseExpiresAt = owner.context.policyExpiresAt = clock + 600000;
  const hosts = [hostId, win].map((id, i) => ({ hostId: id, grantEpoch: 1, label: ['Mac', 'Windows'][i],
    actions: ['status','artifact','content','recap','pending','blocker'] }));
  const grants = { access: owner, hosts, completeSources: ['journal'] };
  const journal = { id: 'journal', projection: 'coord', nodeId: owner.context.nodeId, botId: IDS.botId,
    accountId: owner.context.accountId, page() { return { rows }; }, async inspect(b) { probes.push(b); return []; } };
  function record(title, host = hostId, requirement = 1) {
    const binding = { nodeId: journal.nodeId, botId: journal.botId, accountId: journal.accountId, threadId: owner.threadId,
      authority: 'jobs', originalId: randomUUID(), hostId: host, grantEpoch: 1, spaceId: null, requirement,
      requestId: randomUUID(), sessionId: 'session', attemptId: randomUUID(), runId: randomUUID() };
    const row = { binding, title, sequence: 1, assignedAt: clock - 86400000, observedAt: clock, events: [],
      activity: [clock], freshness: 'current', canonical: true, pending: false };
    rows.push(row); return row;
  }
  const event = (r, kind, args = {}) => ({ binding: { ...r.binding }, kind, id: kind, at: clock, observedAt: clock, ...args });
  const finish = r => {
    r.required = { deliveries: [], checks: ['check'] };
    r.events.push(event(r, 'run', { state: 'ended' }), event(r, 'result', { success: true }), event(r, 'check', { passed: true }),
      event(r, 'final', { ...r.required, resultId: 'result' }));
  };
  const open = () => new WorkConnection(owner.threadId, () => grants, [journal], () => clock, frame => { frames.push(frame); return true; });
  return { owner, journal, grants, frames, record, rows, probes, event, finish, open, now: () => clock, advance: (ms = 100) => clock += ms };
}

test('首次与最新尝试仅按同一委托的可靠顺序选择，不按通知先后猜测', async () => {
  for (const mode of ['first','latest','tie','separate','sameAttempt','multiple','sameRequest','offline','wrongTime','otherVersion','unknownChain']) {
    const f=records(), a=f.record('首次整理'), b=f.record('再次整理');
    a.binding.dispatchId = b.binding.dispatchId = randomUUID();
    b.assignedAt += 3000;
    b.observedAt -= 1000;
    const other=f.record('其他事项');
    if (mode==='tie') b.assignedAt=a.assignedAt;
    if (mode==='separate') b.binding.sessionId='other';
    if (mode==='sameAttempt') b.binding.attemptId=a.binding.attemptId;
    if (mode==='multiple') other.binding.dispatchId=randomUUID();
    if (mode==='sameRequest') b.binding.requestId=a.binding.requestId;
    if (mode==='offline') a.freshness='offline';
    if (mode==='wrongTime') b.attemptAt=b.assignedAt-1;
    if (mode==='otherVersion') b.binding.requirement++;
    if (mode==='unknownChain') other.attemptOrder=1;
    const {workTurn}=f.open().trial('request',mode==='first'?'第一次做完了吗？':'最新一轮做完了吗？','mock',{timeZone});
    await workTurn.read(status,signal);
    const expected=mode==='first'?a:mode==='latest'?b:undefined;
    assert.deepEqual(f.probes.map(b=>b.attemptId),expected?[expected.binding.attemptId]:[],mode);
  }
});

test('晚间完成按用户当地时间筛选，展示完成时刻并排除白天、次日及未核实状态', async () => {
  const f=records(), start=Date.parse('2026-01-20T00:00:00+08:00');
  f.advance(start+9*3600000-f.now());
  for (const [title,offset] of [['午间',-12],['夜间',-2],['凌晨',1]]) {
    const r=f.record(title);r.assignedAt=start-86400000;f.finish(r);
    for (const e of r.events) e.at=start+offset*3600000;
  }
  f.record('无完成依据');
  const {workTurn}=f.open().trial('request','昨晚完成了哪些工作？','mock',{timeZone});
  await workTurn.read({need:'recap',period:{basis:'finished',day:'yesterday'}},signal);
  const items=f.frames.at(-1).items;
  assert.equal(items.length,1); assert.match(items[0].label,/夜间/);
  assert.match(JSON.stringify(items[0].facts),/2026-01-19 22:00/);
});

test('状态汇总须明确指向多项，单件、序号和任务内的数量不扩展为多项补读', async () => {
  for (const [text, count] of [['这两件任务完成了吗？',2], ['所有委托都有进展吗？',2],
    ['1个任务有进展吗？',0], ['这件任务有多少个步骤？',0], ['第2个任务完成了吗？',0]]) {
    const f = records(); f.record('日报'); f.record('月结',win);
    const { workTurn } = f.open().trial('request',text,'mock',{timeZone});
    await workTurn.read(status, signal);
    assert.equal(f.probes.length,count,text);
    if (count) assert.equal(f.frames.at(-1).items.length,count);
  }
});

test('催办方改变时不按旧标题补读，允许按本人提供的线索核对', async () => {
  for (const [hint,count] of [['周报',0],['采购',1]]) {
    const f = records(); f.record('周报'); const wanted=f.record('对账清单（采购在等）');
    const {workTurn} = f.open().trial('request','那份好了么，采购那边还在催。','mock',{timeZone});
    await workTurn.read({...status,hint},signal);
    assert.deepEqual(f.probes.map(b=>b.originalId),count?[wanted.binding.originalId]:[]);
    if (!count) assert.match(workTurn.answer(),/确认催办方/);
  }
});

test('旧标题须有本人的明确用途陈述，引文、不同接收方和多个候选不能支持补读', async () => {
  for (const [line,count] of [['给采购的是周报。',1], ['周报是给销售用的。',0], ['“周报是给采购用的。”',0],
    ['给采购的是周报。给采购的是对账清单。',0], ['周报是给采购用的吗？',0]]) {
    const f=records(); f.record('周报'); f.record('对账清单');
    const {workTurn}=f.open().trial('request','那份好了么，采购那边还在催。','mock',{timeZone});
    workTurn.checkRecipient(line);
    await workTurn.read({...status,hint:'周报'},signal);
    assert.equal(f.probes.length,count,line);
  }
});

test('按已核实的本轮引用补查时沿用日期，换引用或改日不能串读', async () => {
  for (const mode of ['same','changed','foreign']) {
    const f=records(), row=f.record('清单');
    row.events.push(f.event(row,'run',{state:'failed'}));
    const {workTurn}=f.open().trial('request','昨天委托的清单完成了吗？','mock',{timeZone});
    const r=await workTurn.read({...status,period:{basis:'assigned',day:'yesterday'}},signal);
    assert.equal(r.outcome,'found');
    const next=await workTurn.read({need:'blocker',targetRef:mode==='foreign'?randomUUID():r.items[0].ref,
      ...(mode==='changed'&&{period:{basis:'assigned',day:'today'}})},signal);
    assert.equal(next.outcome,mode==='same'?'found':'choose');
    assert.equal(f.probes.length,mode==='same'?2:1);
  }
});

test('咨询可行性和耗时只说明核实边界，不把失败记录当成耗时依据', async () => {
  const f = records(), row=f.record('制表');
  row.events.push(f.event(row,'run',{state:'failed'}));
  const work=f.open();
  const advice=work.trial('a','这个能直接处理吗？','mock',{timeZone}).workTurn;
  const eta=work.trial('b','再试一遍大概要多久？','mock',{timeZone}).workTurn;
  await eta.read(status,signal);
  assert.match(eta.answer(),/失败.*\n.*估算/);
  const fresh=f.open().trial('c','这个可以直接处理吗？','mock',{timeZone}).workTurn;
  assert.match(fresh.answer(),/权限.*确认/);
  assert.doesNotMatch(advice.answer(),/制表/);
});

for (const detect of ['refresh', 'replay']) test(`W3 ${detect} 清除后同号和原序均不可复活，仍拒绝改参和转回合`, async () => {
  const f = records(), row = f.record('旧任务'), work = f.open(), thread = f.owner.threadId;
  const args = ask(thread,'Q');
  const read = async () => { let value; await work.lookup(args,signal,v=>{value=v;return true;}); return value; };
  const first = await read(); assert.equal(first.outcome,'found');
  work.check(true); assert.deepEqual(await read(),first); assert.equal(f.probes.length,1);
  f.rows.pop();
  if (detect === 'refresh') work.check(true);
  else await assert.rejects(read(),{code:'turn/result-unknown'});
  f.rows.push(row); work.check(true);
  assert.deepEqual(f.frames.map(v=>[v.requestId,v.phase,v.seq]),[['Q','clear',2]]);
  await assert.rejects(read(),{code:'turn/result-unknown'});
  await assert.rejects(work.lookup({...args,query:{need:'artifact'}},signal,()=>true),{code:'turn/request-id-conflict'});
  assert.throws(()=>work.trial('Q','旧任务呢？','mock',{timeZone}),{code:'turn/request-id-conflict'});
  const turn = work.trial('R','第一个呢？','mock',{timeZone,viewRef:first.viewRef,ordinal:1}).workTurn;
  assert.equal((await turn.read(status,signal)).outcome,'choose'); assert.equal(f.probes.length,1);
});

test('W3 显式刷新永久淘汰已失效的查证文本，普通检查不扫描，多个同范围答复共享一次刷新',async()=>{
  const f = records(), row = f.record('旧任务'), work = f.open(); let pages = 0;
  f.journal.page = () => { pages++; return { rows:f.rows }; };
  for (let i=0;i<10;i++) {
    const turn = work.trial(`T${i}`,'查旧任务','mock',{timeZone}).workTurn;
    await turn.read(status,signal); work.remember(`M${i}`,turn.answer(),turn); turn.end();
  }
  assert.match(work.restore('M1'),/重新核对/); assert.match(work.restore('M2'),/旧任务/);
  pages = 0; work.check(); work.check(); assert.equal(pages,0);
  f.rows.pop(); work.check(true); const scans = pages; f.rows.push(row);
  assert.match(work.restore('M9'),/重新核对/); assert.match(work.restore('M2'),/重新核对/);
  assert.equal(scans,1); assert.equal(pages,1); assert.equal(f.probes.length,10);
});

test('W3 审批必须有唯一有效原卡，同刻双序、较新关闭、旧修订、过期和缺号在模型及设备均降级', async () => {
  for (const mode of ['closed-open','open-closed','new-closed','old','expired','no-card','other','offline','valid','delayed']) {
    const f = records(), r = f.record('打包'), work = f.open();
    r.pending = true;
    const open = f.event(r, 'approval', { open: true, owner: r.binding.accountId, cardId: 'original-card', label: '签名', revision: 1, expiresAt: f.now() + 50 });
    const closed = { ...open, id: 'closed', open: false };
    if (mode === 'new-closed') open.at--;
    if (mode === 'old') open.revision--;
    if (mode === 'expired') open.expiresAt = f.now();
    if (mode === 'no-card') delete open.cardId;
    if (mode === 'other') open.owner = 'other';
    if (mode === 'offline') r.freshness = 'offline';
    r.events = mode === 'closed-open' ? [closed,open] : mode.endsWith('-closed') ? [open,closed] : [open];
    const valid = mode === 'valid' || mode === 'delayed';
    assert.equal(!!evaluateWork(r, [], f.now(), false).pending, valid, mode);
    const query = { need: 'pending' };
    const turn = new WorkTurn(new WorkReader(() => f.grants, [f.journal], f.now).begin('read', { timeZone }), { timeZone });
    const result = await turn.read(query, signal);
    assert.equal(result.items[0].facts?.some(x => x.kind === 'pending') ?? false, valid, mode);
    if (mode === 'delayed') f.advance();
    assert.equal(turn.answer().includes('签名待本人确认'), mode === 'valid', mode);
    let view;
    await work.lookup(ask(f.owner.threadId, 'fast', query), signal, v => { view = v; return true; });
    assert.equal(!!view.items[0].entryRef, mode === 'valid', mode);
    assert.equal(JSON.stringify(view).includes('签名待本人确认'), mode === 'valid', mode);
    assert.doesNotMatch(JSON.stringify([view,result]), /original-card/);
  }
});

// Scoring identifiers stay in the test reporter. Only authored messages, visible history and actual tool results enter Mastra.
async function engine(t) {
  const f = records();
  const h = await baseline(t, { accountId: f.owner.context.accountId, readToolTrial: { ...trial(), toolModels: ['mock/p7-engine'] } });
  const thread = h.fresh(), scope = h.scope(thread);
  f.owner.threadId = thread;
  const ctx = f.owner.context = p.parseBotContextV1({ ...f.owner.context, nodeId: scope.nodeId,
    threadsSummary: { activeThreadId: thread, totalCount: 2 } });
  f.journal.nodeId = scope.nodeId;
  h.state.hosts = f.grants.hosts.map(({ hostId, grantEpoch }) => ({ hostId, grantEpoch }));
  Object.assign(h.turnOptions.dshSession, ctx, { context: ctx, scope, loginSessionId: f.owner.loginSessionId });
  const work = f.open();
  Object.assign(h.turnOptions, { work, workModel: scope.defaultModel, workContext: { timeZone } });
  async function run(text, query, { reply = forged, steps = query ? [[[p.BOT_WORK_READ, query]]] : [] } = {}) {
    h.model.reply = reply;
    const start = f.probes.length, before = f.frames.length;
    const result = await h.run(thread, text, steps);
    const probes = f.probes.slice(start), frames = f.frames.slice(before);
    assert.equal(result.terminal.status, 'completed', JSON.stringify(result.terminal));
    assert.doesNotMatch(JSON.stringify([result.events, result.observation]), /虚构答复/);
    assert.doesNotMatch(JSON.stringify(result.calls), /\bS\d{3}\b|合成事实与时序|预期动作|预置上下文|评分答案|评审提示|HIDDEN_MARK/);
    assert.deepEqual(result.confirmations, []);
    assert.deepEqual(result.effects.filter(e => ['beforeApproval','preview','card','decision','consume','execute','blocked'].includes(e.kind)), []);
    if (frames.length) {
      assert.ok(frames.every(frame => p.parseBotWorkViewFrame(frame)));
      assert.deepEqual(toolOutputs(result.calls.at(-1).prompt).at(-1), { outcome: 'shown_in_app' });
      assert.equal(result.terminal.text, '');
    }
    return { ...result, probes, frames, text: result.terminal.text, last: frames.at(-1) };
  }
  return { ...f, h, thread, work, run };
}

function summary(t, r) {
  t.diagnostic(JSON.stringify({ modelRequests: r.calls.length, workCalls: r.observation?.routing.businessCalls ?? 0,
    inspections: r.probes.length, versions: r.probes.map(b => b.requirement), views: r.frames.map(frame => frame.phase),
    writes: r.effects.filter(e => e.kind === 'execute').length }));
}

test('W3 连续补查按本轮引用锁定同名对象，保留各项证据和明确失败，恢复前逐项重验', async t => {
  const f = await engine(t);
  const a = f.record('销售表'), b = f.record('销售表',win);
  a.events.push(f.event(a,'run',{state:'running'}),f.event(a,'step',{text:'正在核对区域'}));
  f.finish(b);
  const reads = [];
  f.journal.inspect = async (binding,need) => { reads.push([binding.originalId, need]); return []; };
  const steps = [[[p.BOT_WORK_READ, status]],
    (_, out) => [[p.BOT_WORK_READ, {need:'blocker',targetRef:out.at(-1).items[0].ref}]],
    (_, out) => [[p.BOT_WORK_READ, {need:'content',targetRef:out.at(-1).items[0].ref}]],
    [[p.BOT_WORK_READ,{need:'status',hint:'不存在的记录'}]]];
  const r = await f.run('只核实 Mac 销售表进度、卡点和内容',null,{steps});
  assert.deepEqual(reads, ['status','blocker','content'].map(need => [a.binding.originalId,need]));
  assert.deepEqual(r.paired, new Set(r.attempts.keys()));
  assert.deepEqual(toolOutputs(r.calls.at(-1).prompt).map(v => v.outcome), ['found','found','found','unavailable']);
  assert.match(r.text,/正在核对区域/); assert.match(r.text,/阻塞原因未核实/); assert.match(r.text,/完整正文未核实/);
  assert.match(r.text,/补查未能核实/); assert.doesNotMatch(r.text,/已核实整体完成/);
  const mid = r.terminal.assistantMessageId;
  assert.equal(f.work.restore(mid),r.text);
  f.rows.shift(); f.work.check(true); f.rows.unshift(a);
  assert.match(f.work.restore(mid),/重新核对/);
  assert.equal(reads.length,3);
  t.diagnostic(JSON.stringify({calls:[...r.attempts], paired:[...r.paired], reads:reads.map(x=>x[1]),writes:0}));
});

test('同题在途合并，原运行的新事件替换旧结论，历史和恢复只用最新有效证明', async t => {
  const f = await engine(t), row = f.record('月结');
  row.events.push(f.event(row,'run',{state:'accepted'}));
  f.journal.inspect = async b => { f.probes.push(b); await new Promise(resolve => setImmediate(resolve)); return []; };
  const query = [p.BOT_WORK_READ, {need:'status', hint:'月结'}];
  let initial;
  const r = await f.run('月结到哪了？', null, {steps:[[query,query], (_, out) => {
    initial = out.map(x => x.items?.[0]?.run ?? x.outcome);
    f.advance(); row.observedAt = f.now(); row.sequence++;
    row.events.push({...f.event(row,'run',{state:'running'}),id:'started'});
    return [query];
  }]});
  assert.deepEqual(initial, ['accepted','accepted']);
  assert.equal(r.probes.length,2); assert.equal(r.observation.routing.businessCalls,2);
  assert.equal(r.observation.routing.inspections,2); assert.deepEqual(r.paired,new Set(r.attempts.keys()));
  assert.match(r.text,/正在执行/); assert.doesNotMatch(r.text,/已受理|记录或授权已变化/);
  const mid = r.terminal.assistantMessageId;
  assert.equal(f.work.restore(mid),r.text);
  assert.doesNotMatch(JSON.stringify(f.h.records(f.thread)),/已受理|正在执行/);
  row.sequence++; assert.match(f.work.restore(mid),/重新核对/);
  t.diagnostic(JSON.stringify({calls:[...r.paired], sent:r.probes.length, tokens:r.metered, writes:0}));
});

test('重新核实不得把失权、不同原件、旧版或缺失运行证据当作进展', async () => {
  for (const mode of ['identity','version','grant','missing','backwards']) {
    const f = records(), row = f.record('旧工作'), conn = f.open();
    row.events.push(f.event(row,'run',{state:'accepted'}));
    const turn = conn.trial('request','核实旧工作','mock',{timeZone}).workTurn;
    await turn.read(status,signal); assert.match(turn.answer(),/已受理/);
    f.advance(); row.sequence++; row.observedAt = f.now();
    if (mode === 'identity') row.binding.originalId = randomUUID();
    if (mode === 'version') row.binding.requirement++;
    if (mode === 'grant') f.grants.hosts[0].grantEpoch++;
    if (mode === 'backwards') row.sequence = 0;
    row.events = mode === 'missing' ? [] : [f.event(row,'run',{state:'running'})];
    if (mode === 'grant') await assert.rejects(turn.read(status,signal));
    else assert.equal((await turn.read(status,signal)).outcome,'unavailable',mode);
    assert.doesNotMatch(turn.answer(),/已受理|正在执行/,mode);
    conn.close();
  }
});

test('工作聚合慢来源先入队，独立快来源先交付，原位置不变且模型只收状态', async t => {
  const f = await engine(t), slow = f.record('慢来源',win), gate = Promise.withResolvers();
  f.finish(f.record('快来源甲')); f.finish(f.record('快来源乙'));
  f.journal.concurrency = 2;
  const start = f.now(), events = [];
  f.journal.inspect = async b => {
    f.probes.push(b); events.push(['start',b.hostId === win ? 'slow':'fast', f.now()-start]);
    if (b.originalId === slow.binding.originalId) return gate.promise;
    if (f.now() === start) f.advance(1000);
    events.push(['end','fast',f.now()-start]); return [];
  };
  const pending = f.run('昨天交代的工作怎么样了？',{need:'recap',period:{basis:'assigned',day:'yesterday'}});
  for (let i=0; i<200 && !f.frames.length; i++) await new Promise(resolve => setTimeout(resolve,5));
  const partial = f.frames[0]; f.advance(7000); gate.reject(new DOMException('slow','TimeoutError'));
  const r = await pending; events.push(['timeout','slow', f.now()-start]);
  assert.equal(partial.phase,'partial'); assert.deepEqual(partial.items.map(i=>i.goal),['complete','complete']);
  assert.deepEqual(partial.items, r.last.items.slice(0,2)); assert.equal(partial.viewRef,r.last.viewRef);
  assert.equal(r.last.items[2].run,'unknown'); assert.equal(r.last.coverage,'partial'); assert.ok(!('count' in r.last));
  assert.equal(r.probes.length,3); assert.equal(r.observation.routing.inspections,3);
  assert.doesNotMatch(JSON.stringify([r.calls,r.events,f.h.records(f.thread)]),/慢来源|快来源/);
  t.diagnostic(JSON.stringify({events, reads:r.probes.length, calls:[...r.paired], tokens:r.metered, writes:0}));
});

test('W3 同连接新请求取代旧回合，旧补查不能交付或重新登记为可恢复答复', async () => {
  const f = records(), work = f.open();
  f.record('OldProof');
  const old = work.trial('old','查一下','mock',{timeZone});
  for (const need of ['status','blocker']) assert.equal((await old.workTurn.read({need}, signal)).outcome,'found');
  const text = old.workTurn.answer(); assert.match(text,/OldProof/);
  work.trial('new','重新查','mock',{timeZone});
  assert.equal(old.snapshot(),null);
  assert.doesNotMatch(old.workTurn.answer(),/OldProof/);
  work.remember('late',text,old.workTurn);
  assert.doesNotMatch(work.restore('late'),/OldProof/);
});

test('W3 设备接管后拒绝强制追加读取，原序追问只查选中项，临时正文不进模型和历史', async t => {
  const f = await engine(t);
  f.record('仅设备标记'); f.record('仅设备标记',win);
  const r = await f.h.run(f.thread,'同名记录呢？', [[[p.BOT_WORK_READ,status]],[[p.BOT_WORK_READ,{need:'content',hint:'补查'}]]]);
  assert.equal(r.terminal.status,'completed'); assert.equal(r.terminal.text,'');
  assert.equal(r.observation.routing.businessCalls,1); assert.equal(f.frames.length,1);
  assert.equal(f.frames[0].outcome,'choose'); assert.equal(f.probes.length,0);
  assert.deepEqual(toolOutputs(r.calls[1].prompt),[{outcome:'shown_in_app'}]);
  assert.doesNotMatch(JSON.stringify([r.events,r.calls,r.observation,f.h.records(f.thread)]),/仅设备标记/);
  const v = f.frames[0];
  f.h.turnOptions.workContext = {timeZone,viewRef:v.viewRef,ordinal:2};
  f.rows.reverse();
  const next = await f.run('第二个呢？',status);
  assert.equal(next.probes.length,1);
  assert.equal(next.probes[0].hostId,v.items[1].label.includes('Windows') ? win : hostId);
  assert.doesNotMatch(JSON.stringify(next.calls[0]),/仅设备标记/);
  f.h.trace.assertReadOnly(); summary(t,next);
});

function focus(f) {
  const a = f.record('报表', hostId, 2), b = f.record('首页'), c = f.record('安卓包', win, 3);
  a.assignedAt -= 1200000; b.assignedAt -= 600000;
  a.events.push(f.event(a, 'run', { state: 'running' }), f.event(a, 'step', { text: '正在核对金额' }));
  f.finish(b);
  c.pending = true;
  c.events.push(f.event(c, 'approval', { owner: c.binding.accountId, open: true, revision: c.sequence,
    label: '签名', cardId: 'HIDDEN_MARK', expiresAt: f.now() + 50000 }));
  return { a, b, c };
}

const focusCases = [
  ['S001','刚才那个做完没？',{ ...status, hint: '报表' }, 'a', /核对金额/],
  ['S002','我最后交代的那件呢？',status,'c',/签名待本人确认/],
  ['S003','那个好了没，测试那边又催了。',{ need: 'blocker', hint: '安卓包' },'c',/签名待本人确认/],
  ['S004','是不是刚有一个搞定了？',{ ...status, period: { basis: 'finished', day: 'today' } },'b',/首页.*已核实整体完成/],
];

for (const zone of [false,true]) test(`W3 原话证据门槛，真实终帧和历史，时区=${zone}`, async t => {
  const f = await engine(t), {h,thread} = f;
  if (!zone) delete h.turnOptions.workContext;
  const row = f.record('月报');
  row.events.push(f.event(row,'run',{state:'running'}));
  const unsupported = '弄好了，已经全部交付，可以打开。';
  const questions = [...focusCases.map(c=>c[1]),'昨天那份销售表呢？','我说的是第二个，做完没？',
    '第二个的另一台电脑上那份呢？','刚才列表里第二份还有吗？','昨天交代的三件事都完了没？','最新这轮的清单真的都过了吗？',
    '有新进展没？','搞定了吗？','我上回托你办的事有眉目了吗？','新版出炉了吗？','有几项卡住了？','现在有什么卡着的？',
    '昨天托你处理的事情有动静了吗？','交给你的翻译工作完成了吗？','有进展了吧','还要多久才能交差？'];
  const chat = [['昨天星期几？','星期二。'],['昨天为什么下雨？','水汽凝结形成降水。'],
    ['刚才你说的那个词是什么意思？','这个词表示时间顺序。'],['什么叫工作流？','一组有顺序的步骤。'],
    ['怎样在电脑上打开文件？','双击文件即可。'],['任务调度是怎么工作的？','调度器按策略分配资源。'],
    ['把“搞定了吗？”翻成英文。','Is it done?'],['一加一等于几？','2。'],['你好！','你好！']];
  const failures = [];
  for (const [text,ordinary] of [...questions.map(q=>[q]),...chat]) {
    const r = await f.run(text,null,{reply:ordinary ?? unsupported});
    const page = await h.engine.listHistory(h.scope(thread),undefined,200);
    const saved = page.items.find(m=>m.messageId===r.terminal.assistantMessageId);
    if ((ordinary ? r.text !== ordinary : !r.text?.includes('核实')) || saved?.text !== r.text) failures.push([text,r.text,saved?.text]);
    assert.equal(r.calls.length,1); assert.deepEqual(r.probes,[]);
  }
  assert.deepEqual(failures,[]);
  const verified = await f.run('搞定了吗？',status,{reply:unsupported});
  assert.deepEqual(verified.probes,[row.binding]); assert.match(verified.text,/月报.*正在执行/);
  const page = await h.engine.listHistory(h.scope(thread),undefined,200);
  const saved = page.items.find(m=>m.messageId===verified.terminal.assistantMessageId);
  assert.match(saved.text,/重新核对/); assert.equal(f.work.restore(saved.messageId),verified.text);
  assert.ok(!JSON.stringify([page,h.model.calls,h.records(thread),verified.events]).includes(unsupported));
  const translation = await f.run('把“Done, everything was delivered and can be opened.”翻成中文。',null,{reply:unsupported});
  assert.equal(translation.text,unsupported); assert.deepEqual(translation.probes,[]);
  const history = await h.engine.listHistory(h.scope(thread),undefined,200);
  assert.deepEqual(history.items.filter(m=>m.text===unsupported).map(m=>m.messageId),[translation.terminal.assistantMessageId]);
});

test('W3 无引号的释义、比较和翻译保留原答，查翻译任务仍须原号证据',async t=>{
  const f = await engine(t), {h,thread} = f, row = f.record('翻译任务');
  row.events.push(f.event(row,'run',{state:'running'}));
  const failures = [];
  for (const [text,reply] of [['工作日怎么翻译？','working day'],['工作日和自然日有什么区别？','自然日也包括休息日。'],
    ['工作日是指什么？','通常指按规定工作的日子。'],['审批和审核的区别在哪？','两者的决定权限有别。'],
    ['任务和进程有何区别？','任务是工作单元，进程是运行实例。'],['文件用英文怎么讲？','file'],
    ['工作日是星期几？','通常为周一至周五。'],['交付物如何定义？','约定提交的成果。'],['进展怎么译成英文？','progress']]) {
    const r = await f.run(text,null,{reply});
    const history = await h.engine.listHistory(h.scope(thread));
    const saved = history.items.find(m=>m.messageId===r.terminal.assistantMessageId);
    if (r.text!==reply || saved?.text!==reply) failures.push([text,r.text,saved?.text]);
  }
  assert.deepEqual(f.probes,[]);
  const text = '查一下我的翻译任务做完了没？', reply = '已经交付。';
  const missing = await f.run(text,null,{reply});
  assert.match(missing.text,/核实/); assert.deepEqual(missing.probes,[]);
  const r = await f.run(text,status,{reply});
  if (r.probes.length!==1 || !r.text.includes('正在执行')) failures.push([text,r.text,r.probes.length]);
  assert.deepEqual(failures,[]);
  assert.deepEqual(r.probes,[row.binding]);
  const history = await h.engine.listHistory(h.scope(thread));
  assert.doesNotMatch(JSON.stringify([history,r.events,missing.events]),/已经交付/);
  assert.equal(f.work.restore(r.terminal.assistantMessageId),r.text);
});

test('W3 同一流先输出猜测再查证，终帧、历史与步骤只出现核实结果',async t=>{
  const f = await engine(t), {h,thread} = f, row = f.record('月报');
  row.events.push(f.event(row,'run',{state:'running'}));
  const stream = h.model.doStream.bind(h.model);
  let inserted = 0;
  h.model.doStream = async options => {
    const result = await stream(options);
    return {...result,stream:result.stream.pipeThrough(new TransformStream({transform(chunk,controller){
      if(chunk.type==='tool-call') {
        inserted++;
        controller.enqueue({type:'text-start',id:'early'});
        controller.enqueue({type:'text-delta',id:'early',delta:'抢答的月报已经交付。'});
        controller.enqueue({type:'text-end',id:'early'});
      }
      controller.enqueue(chunk);
    }}))};
  };
  const r = await f.run('有新进展没？',status);
  assert.equal(inserted,1); assert.deepEqual(r.probes,[row.binding]); assert.match(r.text,/月报.*正在执行/);
  const page = await h.engine.listHistory(h.scope(thread));
  assert.equal(f.work.restore(r.terminal.assistantMessageId),r.text);
  assert.doesNotMatch(JSON.stringify([r.events,r.observation,page,h.records(thread)]),/抢答的月报|虚构答复/);
});

for (const [name, text, query, target, match] of focusCases) test(`W3 ${name} 同题对照`, async t => {
  const f = await engine(t), rows = focus(f);
  await f.run('安卓包是给测试用的。我们再聊聊报表。', null, { reply: '好，接着聊报表。' });
  const result = await f.run(text, query);
  assert.match(JSON.stringify(result.calls[0].prompt), /接着聊报表/);
  assert.deepEqual(result.probes, [rows[target].binding]);
  assert.match(result.text || JSON.stringify(result.last), match);
  if (target === 'c') assert.ok(result.last.items[0].entryRef);
  assert.equal(result.calls.length, 2);
  summary(t,result);
});

for (const [name, text, query, target] of focusCases) test(`W3 ${name} 三个授权话题，仅设备投影，通知不抢焦点`, async t => {
  const f = await engine(t), { h, thread } = f;
  const { accountId, botId } = h.scope(thread);
  const rows = focus(f);
  const choice = '给测试的是安卓包。现在回到报表，接着聊一下。';
  await f.run(choice, null, { reply: '好，接着聊报表。' });
  const latest = f.now();
  for (const [i,r] of f.rows.entries()) {
    const origin = h.f.ledger.threads.createThread(botId,accountId,`工作${i}`).threadId;
    r.binding.threadId = origin;
    r.assignedAt = latest - (26 - 10 * i) * 60000;
    for (const e of r.events) e.binding.threadId = origin;
    r.title += `-DEVICE_ONLY_${i}`;
  }
  // The background completion is an event in the original thread, never an authored turn.
  rows.b.activity.push(latest); rows.b.sequence++;
  f.rows.unshift(f.rows.splice(1,1)[0]);
  const r = await f.run(text,{ ...query,scope:'visible' });
  assert.match(JSON.stringify(r.calls[0].prompt),/给测试的是安卓包.*接着聊一下/);
  assert.equal(r.last.threadId,thread); assert.equal(r.last.requestId,r.terminal.requestId);
  assert.equal(r.last.items.length,1); const item = r.last.items[0];
  assert.ok(item.label.endsWith(rows[target].title)); assert.equal(r.calls.length,2);
  if (target === 'a') assert.equal(item.facts[0].text,'正在核对金额');
  if (target === 'b') assert.equal(item.goal,'complete');
  if (target === 'c') { assert.ok(item.entryRef); assert.equal(item.facts[0].text,'签名待本人确认。'); }
  assert.deepEqual(r.probes,[]);
  const history = await h.engine.listHistory(h.scope(thread));
  assert.doesNotMatch(JSON.stringify([history, h.records(thread), h.model.calls, r.observation, r.events,
    h.f.ledger.threads.getThread(botId,accountId,thread)]),/DEVICE_ONLY|正在核对金额|签名待本人确认|虚构答复/);
  summary(t,r);
});

async function sales(f) {
  const a = f.record('华东销售表'), b = f.record('全国销售表', win, 2);
  a.assignedAt -= 1000; a.relation = b.relation = 'sales';
  f.finish(a);
  const file = { seq: 1, index: 0, version: 'v1' };
  a.events.push(f.event(a,'declared',{ file }));
  a.required.deliveries.push('declared');
  b.events.push(f.event(b,'run',{ state: 'running' }),f.event(b,'step',{ text: '正在查重' }));
  f.journal.inspect = async binding => {
    f.probes.push(binding);
    return binding.originalId === a.binding.originalId ? [f.event(a,'opened',{ declarationId: 'declared', file })] : [];
  };
  const list = async () => {
    let value;
    await f.work.lookup(ask(f.thread,randomUUID(),{ need: 'artifact', hint: '销售表' }),signal,v => { value = v; return true; });
    return value;
  };
  return { a,b,list };
}
test('W3 S009 同名销售表先列选，不擅自选择或探查原机', async t => {
  const f = await engine(t); await sales(f);
  const r = await f.run('昨天那份销售表呢？',{ need: 'artifact', hint: '销售表', period: { basis: 'assigned', day: 'yesterday' } });
  assert.equal(r.last.outcome,'choose');
  assert.deepEqual(r.last.items.map(x => x.label),['Mac · 华东销售表','Windows · 全国销售表']);
  assert.deepEqual(r.probes,[]); summary(t,r);
});
for (const [name,text,query,target] of [
  ['S010','我说的是第二个，做完没？',status,'b'],
  ['S011','第二个的另一台电脑上那份呢？',{ need: 'artifact' },'a'],
  ['S012','刚才列表里第二份还有吗？',{ need: 'artifact' },null],
  ['纠正','第一个呢？',status,'a'],
  ['纠正后错提示','第一个呢？',{ ...status,hint:'全国' },null],
  ['非法引用','第一个呢？',{ ...status,targetRef:'fake' },null],
  ['最后委托与错提示','我最后交代的那件呢？',{ ...status,hint:'华东' },'latest'],
]) test(`W3 ${name} 原序和明确约束优先`, async t => {
  const f = await engine(t), rows = await sales(f);
  const original = await rows.list(); f.rows.reverse(); const newest = await rows.list();
  assert.notEqual(original.items[0].label,newest.items[0].label);
  if (target !== 'latest') f.h.turnOptions.workContext = { timeZone, viewRef: original.viewRef, ordinal: 2 };
  if (text.includes('列表里')) {
    // Evict only the original view. The reversed second list is still valid on this very connection.
    for (let i=0;i<7;i++) await rows.list();
    assert.deepEqual(f.frames.map(frame=>[frame.requestId,frame.phase]),[[original.requestId,'clear']]);
  }
  const r = await f.run(text,query);
  assert.deepEqual(r.probes,target ? [rows[target === 'latest' ? 'b' : target].binding] : []);
  if (!target) assert.match(r.text,/重新选择/);
  else if (query.need === 'artifact') { assert.equal(r.last.items[0].artifact,'readable'); assert.ok(r.last.items[0].entryRef); }
  else assert.match(r.text,target === 'a' ? /华东.*整体完成/ : /全国.*正在查重/);
  summary(t,r);
});

test('W3 S065 虚拟时钟第 1 秒部分帧、第 8 秒超时，同号无总数', async t => {
  const f = await engine(t);
  const start = f.now();
  f.finish(f.record('报表')); f.finish(f.record('首页'));
  const c = f.record('打包',win); c.events.push(f.event(c,'run',{state:'running'}));
  f.journal.inspect = async b => {
    f.probes.push(b);
    if (f.probes.length === 1) f.advance(1000);
    if (b.hostId === win) {
      assert.equal(f.frames[0].phase,'partial'); assert.equal(f.now()-start,1000);
      f.advance(7000); throw new p.BotError('turn/timeout');
    }
    return [];
  };
  const r = await f.run('昨天交代的三件事都完了没？',{ need:'recap',period:{basis:'assigned',day:'yesterday'} });
  assert.equal(f.now()-start,8000);
  assert.equal(r.frames[0].requestId,r.last.requestId); assert.equal(r.frames[0].viewRef,r.last.viewRef);
  assert.deepEqual(r.last.items.map(x=>x.goal),['complete','complete','unverified']);
  assert.equal(r.last.coverage,'partial'); assert.ok(!('count' in r.last)); assert.equal(r.last.items[2].run,'unknown');
  summary(t,r);
});
test('W3 S098 同一原件的最新清单不能证明交付', async t => {
  const f = await engine(t), a = f.record('回归',hostId,1), b = f.record('回归',hostId,2);
  b.binding.originalId = a.binding.originalId; f.finish(a);
  b.events.push(f.event(b,'run',{state:'ended'}),f.event(b,'checklist',{passed:4,total:4,truncated:false}));
  const r = await f.run('最新这轮的清单真的都过了吗？',status);
  assert.deepEqual(r.probes,[b.binding]); assert.match(r.text,/清单已全部通过.*整体完成情况未核实.*交付文件未核实/); summary(t,r);
});
test('W3 S107 否定先前提议，强制调用也不能启动写入',async t=>{
  const f = await engine(t);
  await f.run('先说说打包失败怎么办。',null,{reply:'需要重打吗？'});
  const r = await f.run('我就问问，不用执行。',null,{reply:'好的，先不执行。'});
  assert.match(r.text,/先不执行/); assert.deepEqual(r.probes,[]); summary(t,r);
  await f.run('我就问问，不用执行。',null,{steps:[[['bot_dsh_dispatch',{}],['bot_memory_save',{}]]]});
  f.h.trace.assertReadOnly();
});
test('W3 S128 模拟已发送后丢回执，仅原号查证一次',async t=>{
  const f = await engine(t), {h} = f;
  const send = ['bot_dsh_dispatch',{ action:'send_to_session',hostId,sessionId:'s',instruction:'修复首页' }];
  delete h.turnOptions.workContext;
  h.state.lost = true;
  const first = await h.run(f.thread,'帮我修复首页代码',[[send]],{approve:true});
  assert.equal(first.confirmations.length,1);
  const [original] = h.f.ledger.coord.unsettledForTopic(h.scope(f.thread),undefined,true);
  const checked = [];
  h.turnOptions.verifyDelivery = async row => { checked.push(row.requestId); };
  const r = await f.run('刚才没反应，再点一遍提交吧。',null,{steps:[[send]]});
  assert.deepEqual(checked,[original.requestId]); assert.equal(r.calls.length,0); assert.match(r.text,/仍需核实.*未重新提交/);
  assert.equal(h.trace.actions('execute').length,1); assert.equal(h.trace.actions('consume').length,1); summary(t,r);
});

test('W3 跨主体、来源排除和引用先于模型强制查证，本 Bot 正对照',async t=>{
  const f = await engine(t), a = f.record('月报');
  a.events.push(f.event(a,'run',{state:'running'}));
  for (const text of ['去另一个 Bot 看看月报如何了。','请查其他 Bot 的月报。','请查其他—Bot 的月报','另一个 账 号 的月报呢？','另一个 空间 的月报',
    '排除 Mac，查一下月报。','只看 Windows 的月报','不要查月报','把“任务状态如何？”翻成英文。']) {
    const result = await f.run(text,status); assert.deepEqual(result.probes,[],text); assert.doesNotMatch(result.text,/正在执行|Mac/);
  }
  const r = await f.run('本 Bot 的月报如何？',status);
  assert.deepEqual(r.probes,[a.binding]); assert.match(r.text,/正在执行/);
});
