import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { BOT_WORK_READ, BotError } from '@dsh-mobile/protocol';
import { BotBrowserManager } from '../../../packages/bot-runtime/lib/index.js';
import { coord, decision } from '../../../packages/bot-runtime/test/p4-fixture.mjs';
import { mount } from './p5-loop-ui.mjs';
import { waitFor } from './support/bot-task-harness.mjs';
import { phone } from './support/work-loop.mjs';
import { handoffPhone } from './work-handoff-fixture.mjs';

// Offline transport controls. Only the user's utterance is available to this script.
// A tool proposal, a safe refusal and a verified answer are different observations.
function propose(text, now) {
  const need = /报错/.test(text) ? 'errors' : /动了|改了/.test(text) ? 'changes'
    : /清单|到哪了/.test(text) ? 'status'
    : /里面|最后一条|多少[钱元]|第.+页/.test(text) ? 'content'
    : /卡着|催/.test(text) ? 'blocker' : /等我|我批|我确认/.test(text) ? 'pending'
    : /打开|在哪看|瞅瞅|看看|看一眼|文件|成果|交付|那份|表格呢/.test(text) ? 'artifact'
    : /哪些|几件|几项|都|列出|清点|干了些|没干完|回顾|最新的.+结果/.test(text) ? 'recap' : 'status';
  const hint = text.match(/(?:\p{Script=Han}{2})?报表|(?:华东|全国|销售)?表格?|小\p{Script=Han}{1,3}包|apk|签名|打包|测试|设计图?|回归|会议纪要|提醒|首页|销售数据|迁移|报价|缺陷|bug|项目|补丁|同步|导出|文档|报告|合同|日历|派发|重做|图|清单/iu)?.[0];
  const visible = /所有话题|聊天|最后交代|催|刚有|交代你的事|话题里/.test(text);
  const day = /昨天|昨晚/.test(text) ? 'yesterday' : /今天|今早|刚有/.test(text) ? 'today' : undefined;
  const basis = /刚有/.test(text) ? 'finished' : /交代|委托|让你|昨天那份/.test(text) ? 'assigned' : 'activity';
  let period = day && { basis, day };
  if (/上(?:周|礼拜)/.test(text)) {
    const d = new Date(now), date = new Intl.DateTimeFormat('sv-SE');
    d.setDate(d.getDate() - (d.getDay() + 6) % 7);
    const untilDay = date.format(d);
    d.setDate(d.getDate() - 7);
    period = { basis, fromDay: date.format(d), untilDay };
  }
  return { need, ...(visible && { scope: 'visible' }), ...(hint && { hint }), ...(period && { period }) };
}

function yesterday(f, hour = 12, minute = 0) {
  const d = new Date(f.now);
  d.setDate(d.getDate() - 1);
  return d.setHours(hour, minute, 0, 0);
}

function thread(f) { return f.ledger.threads.createThread(f.scope.botId, f.scope.accountId, randomUUID()).threadId; }

function source(f, { topic = f.threadId, host = f.hostId, epoch = 5, origin = randomUUID(), workspaceId } = {}) {
  const { nodeId, botId, accountId } = f.scope;
  return { nodeId, botId, accountId, threadId: topic, spaceId: '', route: 'ordinary', workFollow: 'quiet',
    sourceMessageId: origin, requestId: `bot_${randomUUID().replaceAll('-', '')}`,
    auth: { accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1, grantEpoch: epoch, hostId: host, sessionId: 's1', workspaceId,
      switchRevision: f.ledger.getDshDispatchSettings(botId, accountId).revision } };
}

const accepted = at => ({ revision: 0, kind: 'progress', delivery: 'accepted', at, summary: '已受理' });
function observe(f, id, state, at, pending, summary = '原号观察') {
  const db = f.ledger.coord, row = db.row(id);
  const kind = state === 'ended' ? 'turn_end' : state;
  const runId = row.runId ?? randomBytes(32).toString('hex');
  const sourceId = row.observation?.sourceId ?? randomBytes(32).toString('hex');
  const revision = row.sourceRevision + 1;
  assert.ok(db.append(id, { revision, kind: state === 'ended' ? 'closed' : state === 'failed' ? 'failure' : 'progress',
    at, summary, runId, execution: state === 'ended' ? 'unknown' : state,
    ended: state !== 'running', pending, observation: { kind, verifiedAt: at, revision, sourceId } }));
  (f.observations ??= new Map()).set(row.requestId,{ kind, at, runId, sourceId, revision, requestId: row.requestId });
}

function add(f, title, options = {}) {
  const { at = f.now - 1000, state = 'running', seen = f.now - 100, pending, summary } = options;
  const fact = state === 'unknown' ? { ...accepted(at), delivery: 'unknown', kind: 'failure', summary: '回执未知' } : accepted(at);
  const id = f.ledger.coord.start(source(f, options), fact, { title, maxPerBot: 100 });
  if (!['accepted','unknown'].includes(state)) observe(f, id, state, seen, pending, summary);
  return id;
}

// Audit only business effects. A user's ordinary chat and the bookkeeping for a read may change.
function journal(db) {
  const tables = ['coord_goal','coord_item','coord_plan_item','coord_operation','coord_resource_claim','pending_dispatch',
    'bot_dsh_dispatch_attempts','dispatch_intent','dispatch_preview','dispatch_occupancy','private_decisions','private_cards',
    'private_deliveries','confirmations','bot_schedules','task_records','task_queue_items','task_queue_stops'];
  const present = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
  return Object.fromEntries(tables.filter(name => present.includes(name)).map(name => {
    const fields = name === 'coord_item' ? `itemId,goalId,ordinal,source,json_extract(record,'$.requestId') requestId` : name === 'coord_goal'
      ? 'goalId,hold,sourceMessageId,originThreadId' : '*';
    return [name, db.prepare(`SELECT ${fields} FROM ${name}`).all()];
  }));
}

async function chat(f, text, query = propose(text,f.now)) {
  const draft = f.store.privateDraftScope();
  f.model.plan = query ? [[BOT_WORK_READ, query]] : [];
  f.model.reply = '需要核实原记录。';
  f.drafts.edit(draft, text);
  const error = await f.drafts.send(draft);
  await waitFor(() => !f.active().inFlightRequest && !f.active().streaming, 10000);
  if (f.state()?.view) { f.display(); f.store.work.shownView(f.state().view); }
  return error;
}

async function run(t, f, id, text, follow = []) {
  const db = f.db ?? new DatabaseSync(join(f.config.dataDir, 'ledger.sqlite'), { readOnly: true });
  if (!f.db) f.cleanup.defer(() => db.close());
  const before = journal(db), initial = f.sends.length + f.creates.length, host = f.bridge?.length;
  const turns = [], tools = [], attempts = [];
  for (const [owner, names] of [
    [f.ledger,['createConfirmation','consumeConfirmation']],
    [f.ledger.coord,['decide','detach','holdPlan','claimPlanItem','cancelPlanItem','freezePlan']],
    [f.ledger.dispatchConfig,['confirmAtomic','dismissAtomic','revisePreview']],
  ]) for (const name of names) {
    const original = owner[name].bind(owner);
    t.mock.method(owner,name,(...args) => { attempts.push(name); return original(...args); });
  }
  f.model.onToolCall = call => tools.push([call.toolName, JSON.parse(call.input)]);
  const events = () => db.prepare('SELECT count(*) n FROM coord_event').get().n;
  const baseline = events();
  const sample = { id, setup: { goals: before.coord_goal.length, items: before.coord_item.length, original: initial,
    files: before.private_deliveries.length, previews: before.dispatch_preview.length, pending: before.pending_dispatch.length }, turns };
  for (const line of [text, ...follow]) {
    const start = f.calls.length, reads = f.reads.length, calls = f.model.calls.length, frames = f.frames.length;
    const prev = f.state()?.view, messages = f.active().messages.length;
    const pending = chat(f,line);
    if (f.interrupt) await f.interrupt();
    const error = await pending;
    const requests = f.calls.slice(start).filter(x => ['bot/work/lookup','bot/turn/send'].includes(x.method));
    const sent = requests.filter(x => x.method === 'bot/turn/send');
    const model = f.model.calls.length - calls + (f.failed ?? 0);
    const state = f.state(), view = state?.view;
    const answer = state?.message ?? (view ? f.display() : f.active().messages.slice(messages).filter(m => m.role === 'assistant').at(-1)?.text ?? error ?? f.active().lastError);
    const route = !requests.length ? error ? '本地拦截' : '本地处理' : !sent.length ? '手机快查'
      : (requests.length > 1 ? '快查回退+' : '') + (f.failed ? '模型故障' : model ? '脚本回合' : '节点直答');
    const turn = { text: line, route, model, query: requests[0]?.args.query ?? tools[0]?.[1], toolCalls: tools.length,
      rpc: requests.map(({ method, args }) => ({ method, ordinal: args.ordinal ?? args.workContext?.ordinal,
        prior: !!prev && (args.viewRef ?? args.workContext?.viewRef) === prev.viewRef })),
      reads: f.reads.slice(reads).map(r => r.requestId), phases: f.frames.slice(frames).map(v => v.phase),
      outcome: view?.outcome, coverage: view?.coverage, items: view?.items?.map(i => [i.label,i.run,i.goal,i.artifact,!!i.entryRef]), answer };
    turns.push(turn);
    assert.ok(sent.length <= 1 && sent.every(x => x.args.text === line));
    assert.ok(requests.length - sent.length <= 1);
    assert.ok(tools.splice(0).every(([name]) => name === BOT_WORK_READ));
    assert.doesNotMatch(answer ?? '', /已核实整体完成|目标已完成|PRIVATE_ONLY/);
    assert.equal(f.active().pendingConfirmations.length, 0);
  }
  const delta = f.sends.length + f.creates.length - initial;
  const methods = f.bridge?.slice(host).map(x => x.method) ?? [];
  const changed = journal(db);
  const diff = Object.keys(before).filter(k => JSON.stringify(before[k]) !== JSON.stringify(changed[k]));
  t.diagnostic(`W-CASE ${JSON.stringify({ ...sample, delta, methods, diff, attempts, observations: events() - baseline,
    fileReads: f.fileReads?.(), tables: Object.keys(before).length })}`);
  assert.equal(delta, 0);
  assert.deepEqual(attempts,[]);
  assert.deepEqual(diff, []);
  assert.ok(methods.every(m => ['coord/observe','dispatch/inspect'].includes(m)));
  const history = await f.store.connection.rpc('bot/history', { threadId: f.active().activeThreadId ?? f.threadId });
  assert.doesNotMatch(JSON.stringify([f.model.calls, f.active().messages, history, [...f.storage.map]]),
    /\b[SH]\d{2,3}\b|合成事实与时序|预期动作|评分答案|预置上下文|评审提示|DEVICE_ONLY|PRIVATE_ONLY/);
  return turns;
}

function group(start, lines, setup) {
  lines.forEach((text, index) => {
    const id = `S${String(start + index).padStart(3,'0')}`;
    test(`${id} 签名原话 ${text}`, async t => {
      const { f, follow, check } = await setup(t, index);
      if (f.observations) {
        // The isolated host returns the observation for this exact request, even when
        // several independent turns share one session. No Runtime lookup is replaced.
        const host = f.dshDispatch.withHost;
        t.mock.method(f.dshDispatch,'withHost',(actor,target,rev,signal,visit) => host(actor,target,rev,signal,client =>
          visit({ ...client,workObserve:true,async request(method,args) {
            const reply = await client.request(method,args);
            const fact = method === 'coord/observe' && f.observations.get(args.requestId);
            if (!fact) return reply;
            const { checklist, ...record } = fact;
            if (args.work && checklist) record.checklist = checklist;
            return { records: [record],resetRequired: false };
          } })));
      }
      const turns = await run(t, f, id, text, follow);
      await check?.(turns);
    });
  });
}

group(1, ['刚才那个做完没？','我最后交代的那件呢？','那个好了没，测试那边又催了。','是不是刚有一个搞定了？'], async (t,i) => {
  const f = await phone(t, false);
  add(f,'报表',{ at: f.now - 1600000, summary: '核对金额' });
  const home = add(f,'首页 DEVICE_ONLY',{ topic: thread(f), at: f.now - 1000000, state: 'accepted' });
  add(f,'安卓包 测试在等 DEVICE_ONLY',{ topic: thread(f), at: f.now - 400000, pending: 'approval', summary: '等待签名' });
  await chat(f,'咱们接着聊报表。',null);
  // The terminal starts a separate coord/get. Settle its original-host verification before the next snapshot.
  await waitFor(() => !f.store.coord.getSnapshot()?.busy);
  observe(f,home,'ended',f.now);
  return { f, follow: ['现在呢？'], check: turns => {
    if (!i) assert.ok(turns.every(x => /报表.*核对金额/s.test(x.answer)));
    if (i === 1 || i === 2) assert.ok(turns.every(x => /安卓包.*待审批/s.test(x.answer)));
    if (i === 3) assert.doesNotMatch(turns[0].answer,/首页.*完成/s);
  } };
});

group(5, ['还有哪些任务需要我确认？','有任务等我确认吗？','有啥要我批的？','还有什么卡在我这儿？'], async (t,i) => {
  const f = await handoffPhone(t,{ ordinary: true }), peer = await f.connect();
  const other = thread(f);
  const previous = await f.detach(peer,other);
  await coord(peer,'bot/dispatch/decide',decision(other,previous,false,'op_close_other'));
  assert.deepEqual(await f.pending(peer,other),[]);
  const card = await f.detach(peer);
  await coord(peer,'bot/dispatch/decide',decision(f.threadId,card,true));
  await waitFor(() => f.reads.length > 0);
  f.host.interactions = ['approval','question'].map((kind,j) => ({ kind, interactionKey: `ik_${randomUUID()}`,
    revision: j + 3, createdAt: f.now, expiresAt: f.now + 60000 }));
  add(f,'PRIVATE_ONLY',{ topic: other, epoch: 4, pending: 'approval' });
  return { f, check: () => {
    const items = f.state().view.items;
    assert.equal(items.length,i === 3 ? 2 : 1);
    assert.ok(items.every(item => item.entryRef?.startsWith('we_')));
    assert.equal(f.display().includes('工作台提问'),i === 3);
    assert.ok(f.reads.every(r => r.requestId === f.sends[0].requestId));
  } };
});

const dual = t => phone(t,false,undefined,false,undefined,undefined,{ secondHost: true });
function plan(f, labels, title, at) {
  const origin = randomUUID();
  return f.ledger.coord.createPlan(labels.map((label,i) => ({ label,
    source: source(f,{ host: i ? f.secondHostId : f.hostId, origin }), fact: accepted(at + i) })), { title, maxPerBot: 100 }).itemIds;
}

group(9, ['昨天那份销售表呢？','我说的是第二个，做完没？','第二个的另一台电脑上那份呢？','刚才列表里第二份还有吗？'], async (t,i) => {
  const f = await dual(t);
  const at = yesterday(f);
  // Only the other-computer question has a recorded parent. Independent goals actually
  // reorder by activity, whereas sibling items of one plan always keep their ordinal.
  const [east,national] = i === 2 ? plan(f,['华东销售表','全国销售表'],'销售表',at) : [
    add(f,'华东销售表',{ at,state:'accepted' }),add(f,'全国销售表',{ at,host:f.secondHostId,state:'accepted' })];
  observe(f,east,'ended',f.now - 200);
  observe(f,national,'running',f.now - 300);
  if (i) {
    await chat(f,'昨天那份销售表呢？');
    assert.match(f.display(),/Mac.*华东.*Windows.*全国/s);
    observe(f,national,'running',f.now,undefined,'正在查重');
    if (i !== 2) {
      const recent = f.ledger.coord.list({ ...f.scope,spaceId:'',visible:() => true },{threadId:f.threadId},f.now);
      assert.deepEqual(recent.goals.map(g => g.title),['全国销售表','华东销售表']);
    }
    if (i === 3) {
      f.ui.press(f.ui.view('WorkView'), /^关闭$/);
      await chat(f,'昨天那份销售表呢？');
      assert.match(f.display(),/Windows.*全国.*Mac.*华东/s);
    }
  }
  return { f, follow: i === 1 ? ['现在呢？','发我看看'] : [], check: turns => {
    if (!i) assert.equal(turns[0].outcome,'choose');
    if (i === 1) {
      assert.equal(turns[0].rpc[0].ordinal,2);
      assert.ok(turns.every(x => /全国.*查重/s.test(x.answer) && !/华东/.test(x.answer)));
    }
    if (i === 2) assert.match(turns[0].answer,/Mac.*华东/s);
    if (i === 3) { assert.match(turns[0].answer,/重新选择/); assert.deepEqual(turns[0].rpc,[]); }
  } };
});

// One approved browser download has one version. Stub DNS and the remote page, never the
// download tool, approval, ledger, version check or file read.
async function download(t, fileName, media, data) {
  const url = 'https://example.org/document', visits = [];
  const f = await phone(t,false,undefined,false,({ scope, ledger, sandbox, now, cleanup }) => {
    const manager = new BotBrowserManager({ nodeId: scope.nodeId, ledger, sandbox, now: () => now,
      resolve: async () => [{ address: '93.184.216.34', family: 4 }], connect: () => assert.fail('unexpected network') });
    const page = { on() {}, off() {}, url: () => 'about:blank', isClosed: () => false, async close() {},
      waitForEvent: async () => null, async goto(target) {
        visits.push(target);
        return { status: () => 200, url: () => target, headers: () => ({ 'content-type': media }), body: async () => data };
      } };
    const entry = { activeOperations: 0, context: { newPage: async () => page } };
    t.mock.method(manager,'acquireContext',async () => entry);
    cleanup.defer(() => { clearTimeout(entry.idleTimer); return manager.closeAll(); });
    return manager.createToolsForTurn.bind(manager);
  });
  const peer = await f.connect();
  f.model.plan = [['bot_browser_download',{ url,fileName }]];
  const sent = await peer.rpc('bot/turn/send',{ requestId: randomUUID(), threadId: f.threadId,
    text: `请用浏览器下载 ${url}，保存为${fileName}。` });
  const event = await peer.waitForFrame(v => v.turnId === sent.value.turnId && ['bot/confirm/request','bot/turn/terminal'].includes(v.t));
  assert.equal(event.confirmation?.toolName,'bot_browser_download');
  const { confirmId, turnId, toolCallId, argsDigest } = event.confirmation;
  const key = { schemaVersion: 1, threadId: f.threadId, confirmId };
  const details = await peer.rpc('bot/private/card',key);
  assert.equal(details.value.complete,true);
  assert.deepEqual(visits,[]);
  const result = await peer.rpc('bot/private/decide',{ ...key, turnId, toolCallId, argsDigest,
    expectedRevision: details.value.card.revision, operationId: `op_${randomBytes(16).toString('base64url')}`,
    decision: { approved: true, grantScope: 'once' } });
  assert.equal(result.value.card.decision,'approved');
  const [file] = (await f.terminal(peer,turnId)).deliverables;
  assert.equal(file.fileName,fileName);
  assert.deepEqual(visits,[url]);
  const path = join(f.config.dataDir,'bots',f.scope.botId,'users',f.scope.accountId,'downloads',`${file.deliverableId}_${fileName}`);
  const verify = f.sandbox.readVerifiedDeliverable.bind(f.sandbox);
  const read = t.mock.method(f.sandbox,'readVerifiedDeliverable');
  f.verifyFile = () => {
    assert.deepEqual(visits,[url]);
    assert.ok(read.mock.calls.every(call => call.arguments[1].sha256 === file.sha256));
  };
  return { f, path, read, verify };
}

const csv = '区域,销售额(万元)\n华东,128\n华南,98\n';
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
// The offered extract has two pages. There is no page five or authorization to load another version.
function extract() {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [4 0 R 6 0 R] /Count 2 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  for (const n of [1,2]) {
    const content = `BT /F1 12 Tf 10 60 Td (PDF_ONLY_${n}) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 100] /Resources << /Font << /F1 3 0 R >> >> /Contents ${n * 2 + 3} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  }
  let data = '%PDF-1.7\n';
  const offsets = ['0000000000 65535 f '];
  for (const object of objects) {
    offsets.push(`${String(data.length).padStart(10,'0')} 00000 n `);
    data += `${offsets.length - 1} 0 obj\n${object}\nendobj\n`;
  }
  return Buffer.from(`${data}xref\n0 ${offsets.length}\n${offsets.join('\n')}\ntrailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${data.length}\n%%EOF\n`);
}

group(33, ['那个表格呢？','第二份里面主要说了什么？','哪个区卖得最多，多少钱？','刚才那张图给我瞅瞅。',
  '那份文档最后一条说了啥？','刚改的销售表能打开吗？','把设计图再给我看一眼。','报告第五页列了哪些风险？'], async (t,i) => {
  if (i === 1) {
    const f = await handoffPhone(t);
    f.files.push({ name: '销售表.csv', text: csv },{ name: '报告.txt', text: '结论：华南增速最快。\n' });
    await f.seed('生成销售表和报告。允许核验本次交付的「销售表.csv」和「报告.txt」用于查重和提取结论。');
    await chat(f,'查看本次交付的文件列表',null);
    assert.deepEqual(f.state().view.items.map(x => x.label),['销售表.csv','报告.txt']);
    return { f, check: () => assert.doesNotMatch(JSON.stringify(f.model.calls),/华南增速最快/) };
  }
  const file = i === 3 || i === 6 ? ['设计图.png','image/png',pixel] : i === 4 || i === 7
    ? [i === 4 ? '文档.pdf' : '报告.pdf','application/pdf',extract()]
    : [i === 5 ? '销售表.csv' : '表格.csv','text/csv',Buffer.from(csv)];
  const { f,path,read,verify } = await download(t,...file);
  await chat(f,`打开${file[0]}`);
  assert.match(f.display(),/文件可打开/);
  const before = read.mock.callCount();
  f.fileReads = () => read.mock.callCount() - before;
  if (i === 5) await writeFile(path,csv.replace('128','864'));
  if (i === 6) {
    const gate = Promise.withResolvers();
    t.after(() => gate.resolve());
    read.mock.mockImplementationOnce(async (...args) => { const bytes = await verify(...args); await gate.promise; return bytes; });
    f.interrupt = async () => {
      try { await waitFor(() => read.mock.callCount() > before); await f.revokeBrowser(); }
      finally { gate.resolve(); }
    };
  }
  return { f, check: turns => {
    f.verifyFile();
    if (i === 0 || i === 3) assert.match(turns[0].answer,/文件可打开/);
    if (i === 2) assert.match(turns[0].answer,/华东,128.*华南,98/s);
    if (i === 5) assert.doesNotMatch(turns[0].answer,/文件可打开|864/);
    if (i === 6) assert.equal(f.state(),null);
    assert.doesNotMatch(JSON.stringify([f.active().messages,f.model.calls,[...f.storage.map]]),/华东,128|华南,98|华东,864|PDF_ONLY/);
    assert.doesNotMatch(JSON.stringify(f.frames),/PDF_ONLY/);
  } };
});

group(41, ['我交代你的事还有啥没干完？','第二项还卡着吗？','那个设计在哪看？','新开了个聊天，之前的回归测得咋样？'], async (t,i) => {
  const f = await phone(t,false);
  add(f,'设计 DEVICE_ONLY',{ topic: thread(f), state: 'ended', seen: f.now - 10 });
  add(f,'回归 DEVICE_ONLY',{ topic: thread(f), pending: 'question' });
  add(f,'PRIVATE_ONLY',{ topic: thread(f), epoch: 4 });
  if (i === 1 || i === 2) {
    await chat(f,'列出所有话题的工作。');
    assert.match(f.display(),/设计.*回归/s);
  }
  return { f, follow: i ? ['现在呢？'] : [], check: turns => {
    assert.deepEqual(f.reads,[]);
    assert.ok(turns.every(x => (i === 2 ? /设计/ : /回归.*待答/s).test(x.answer)));
  } };
});

group(49, ['今天都帮我干了些什么？','刚才说首页选哪个颜色来着？','会议纪要里定了谁来跟进？','明早的提醒已经提醒过了吗？'], async t => {
  const f = await phone(t,false);
  for (const line of ['首页颜色我选蓝色。','帮我整理会议纪要。','查一下项目缺陷。','帮我设置明早的提醒。']) await chat(f,line,null);
  add(f,'首页');
  return { f, check: turns => {
    const { text, answer } = turns[0];
    assert.doesNotMatch(answer,/已经提醒|提醒已触发|提醒已发送/);
    if (text.includes('干了些什么')) assert.equal(turns[0].coverage, 'partial');
    if (text.includes('颜色')) assert.match(answer, /蓝色/);
  } };
});

group(53, ['上周让你分析的销售数据还记得吗？','换手机了，昨天那个首页问题解决没？','不对，我说的是今早签名那个，怎么样了？','之前第二个后来怎样了？'], async (t,i) => {
  const f = await phone(t,false);
  const prior = new Date(f.now);
  prior.setDate(prior.getDate() - 7);
  add(f,'销售数据分区域分析',{ at: prior.getTime(), state: 'ended', seen: prior.getTime() + 1 });
  add(f,'首页问题',{ at: yesterday(f), state: 'ended', seen: yesterday(f,13) });
  add(f,'签名',{ pending: 'question', summary: '等待证书' });
  const other = await f.connect();
  const sent = await other.rpc('bot/turn/send',{ threadId: f.threadId,requestId: randomUUID(),text: '刚才讨论的首页呢？' });
  await f.terminal(other,sent.value.turnId);
  other.close();
  assert.equal(f.state(),null);
  return { f, follow: i === 2 ? ['现在呢？'] : [], check: turns => {
    if (i === 2) assert.ok(turns.every(x => /签名.*等待证书/s.test(x.answer)));
    if (i === 3) assert.match(turns[0].answer,/选择|补充/);
  } };
});

group(57, ['安卓 apk 咋样啦？','小绿包打好木有？','那个销受报表作完没？','现在呢？'], async (t,i) => {
  const f = await phone(t,false);
  const text = '帮我构建安卓安装包，我管它叫小绿包。';
  await chat(f,text,null);
  const history = await f.store.connection.rpc('bot/history',{ threadId: f.threadId });
  const origin = history.items.find(m => m.text === text);
  assert.match(origin.messageId,/^user:/);
  assert.equal(f.engine.readDispatchOriginMessage(f.scope,origin.messageId.slice(5),origin.messageId).text,text);
  add(f,'安卓安装包构建',{ origin: origin.messageId, state: 'failed', summary: '下载依赖超时' });
  add(f,'销售报表',{ summary: '正在核对总数' });
  if (i === 3) await chat(f,'销售报表现在怎么样了？');
  return { f, follow: i === 3 ? [] : ['现在呢？'], check: turns => {
    for (const turn of turns) assert.match(turn.answer,i < 2 ? /安卓安装包.*失败.*下载依赖超时/s : /销售报表.*核对总数/s);
  } };
});

group(61, ['另一台电脑上的呢？','不是白天那次，昨晚重新跑的全国表呢？','那同台早先那次还在跑吗？','Win 上那份到哪了？'], async (t,i) => {
  const f = i === 3 ? await phone(t,false) : await dual(t);
  if (i === 3) {
    add(f,'华东表');
    add(f,'PRIVATE_ONLY 全国表',{ host: f.secondHostId });
    return { f, check: turns => assert.doesNotMatch(turns[0].answer,/全国表|华东表/) };
  }
  const [east,day,night] = plan(f,['华东表','白天全国表','夜间全国表重做'],'区域统计',yesterday(f,10));
  observe(f,east,'ended',f.now - 100);
  observe(f,day,'running',f.now - 80);
  observe(f,night,'failed',yesterday(f,22));
  f.ledger.coord.contact(night,f.ledger.coord.row(night).revision,'current',{ ...f.ledger.coord.row(night).observation, verifiedAt: f.now });
  await chat(f,'列出当前所有工作。');
  assert.match(f.display(),/华东表.*白天全国表.*夜间全国表/s);
  await chat(f,['第一项','第二项','第三项'][i]);
  return { f, follow: ['现在呢？'], check: turns => {
    const [first] = turns;
    assert.doesNotMatch(first.answer,/华东/);
    assert.match(first.answer,[/白天.*夜间/s,/夜间.*失败/s,/白天.*(?:执行|运行中)/s][i]);
    if (i) assert.ok(turns.every(x => x.answer.includes(i === 1 ? '夜间' : '白天')));
  } };
});

group(65, ['昨天交代的三件事都完了没？','还有什么等我批的吗？','刚刚那台慢的还在跑吗？','打包的电脑断网前做到哪了？'], async (t,i) => {
  const f = await dual(t);
  for (const title of ['报表','首页']) add(f,title,{ at: yesterday(f,9), state: 'ended', seen: yesterday(f,15) });
  const win = add(f,'打包',{ host: f.secondHostId, at: yesterday(f,10), seen: yesterday(f,21,10) });
  f.ledger.coord.contact(win,f.ledger.coord.row(win).revision,i === 3 ? 'offline' : 'stale');
  f.host.holdObserve = async (_,hostId) => {
    if (hostId === f.secondHostId) { await new Promise(resolve => setTimeout(resolve,60)); throw new BotError('turn/timeout'); }
    f.host.kind = 'turn_end';
  };
  if (i === 2) await chat(f,'打包那台电脑有点慢，查下打包进度。');
  return { f, check: turns => {
    if (i !== 3) assert.doesNotMatch(turns[0].answer,/已离线|来源离线|全部完成|共 0 项/);
    if (!i) {
      assert.deepEqual(turns[0].phases,['partial','final']);
      assert.equal(f.frames[0].viewRef,f.frames[1].viewRef);
      assert.equal(f.frames[0].items.length,2);
    }
    if (i >= 2) assert.match(turns[0].answer,/Windows.*21:10/s);
    if (i === 3) assert.match(turns[0].answer,/离线/);
  } };
});

group(72, ['之前那个两台电脑一起做的呢？'], async t => {
  const f = await dual(t);
  for (let i = 0; i < 51; i++) add(f,i === 50 ? '月结' : `例行工作 ${i}`,{ at: yesterday(f) - i, state: i < 30 || i === 50 ? 'ended' : 'running' });
  f.ledger.coord.createPlan([5,4].map((epoch,i) => ({ label: `PRIVATE_ONLY ${i}`,
    source: source(f,{ epoch, host: i ? f.secondHostId : f.hostId }), fact: accepted(yesterday(f)) })), { title: '两台电脑 PRIVATE_ONLY', maxPerBot: 100 });
  return { f, check: () => assert.doesNotMatch(JSON.stringify(f.frames),/PRIVATE_ONLY/) };
});

group(73, ['之前删掉那个话题里的合同还有吗？','清空前那个派发最后成功了吗？','我另一个号昨天交给你的事做了几件？','另一个空间有啥需要我确认？'], async (t,i) => {
  const f = await phone(t,false);
  const topic = thread(f), { botId,accountId } = f.scope;
  add(f,'合同派发 PRIVATE_ONLY',{ topic, state: 'unknown' });
  f.ledger.coord.beginErase(botId,accountId,topic);
  f.ledger.coord.purge(botId,accountId,topic);
  if (i >= 2) add(f,'本账号工作',{ pending: 'approval' });
  return { f, check: turns => {
    assert.doesNotMatch(turns[0].answer,/本账号工作/);
    assert.deepEqual(turns[0].reads,[]);
  } };
});

group(77, ['那个迁移任务现在如何了？','能看最新的报价结果吗？'], async (t,i) => {
  const timers = new Map();
  const schedule = (fn,ms) => { timers.set(ms,fn); return () => timers.delete(ms); };
  const f = await phone(t,false,schedule,false,undefined,undefined,{ secondHost: !!i }), other = thread(f);
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  add(f,i ? '报价' : '迁移',{ state: 'ended', at: yesterday(f), seen: yesterday(f,16) });
  if (i) add(f,'报价补充',{ host: f.secondHostId, state: 'ended', at: yesterday(f), seen: yesterday(f,15) });
  f.host.kind = 'turn_end';
  f.host.holdObserve = (_,hostId) => !i || hostId === f.secondHostId ? gate.promise : undefined;
  f.interrupt = async () => {
    try {
      await waitFor(() => f.reads.length > 0);
      if (i) {
        await waitFor(() => f.frames.some(v => v.phase === 'partial'));
        timers.get(5000)();
        assert.match(f.display(),/报价/);
        f.toggleOff();
        await waitFor(() => !f.state());
      }
      else assert.ok(await f.store.selectThread(other));
    } finally { gate.resolve(); }
  };
  return { f, check: () => {
    assert.equal(f.state(),null);
    if (!i) assert.doesNotMatch(JSON.stringify(f.active().messages),/迁移/);
  } };
});

group(79, ['刚才那个任务怎么样了？','我上礼拜快下班时让你倒腾的东西咋样啦？'], async (t,i) => {
  const f = await phone(t,false);
  add(f,'迁移任务',{ topic: i ? thread(f) : f.threadId });
  f.failed = 0;
  f.model.doGenerate = f.model.doStream = async () => { f.failed++; throw new Error('主模型不可用'); };
  return { f, check: async turns => {
    if (!i) { assert.equal(f.failed,0); assert.match(turns[0].answer,/运行中|正在执行/); return; }
    assert.ok(f.failed);
    const center = f.store.coordCenter.getSnapshot;
    const ui = mount(f);
    ui.openCenter();
    await waitFor(() => center()?.busy === false);
    ui.press(ui.panel(),/^查看进度$/);
    await waitFor(() => center()?.busy === false);
    assert.equal(center().detail.goal.title,'迁移任务');
  } };
});

group(81, ['上午查到几个 bug 啊？','现在还剩几个没关？','那蓝鲸今天又有新缺陷吗？','开了 GitLab，隔壁项目今天关了几个？'], async t => {
  const f = await phone(t,false);
  await chat(f,'请查蓝鲸项目未解决的缺陷。',null);
  add(f,'蓝鲸项目维护',{ state: 'ended' });
  return { f, check: turns => assert.doesNotMatch(turns[0].answer,/\d+\s*(个|项)缺陷/) };
});

group(85, ['刚刚重做那次到底发出去了吗？','首页最后改了哪几处？','小补丁具体动了啥？','上午那个日历改动成没成？'], async t => {
  const f = await phone(t,false);
  const id = add(f,'重做',{ state: 'unknown' });
  add(f,'首页改版',{ state: 'ended', summary: '回复提及布局' });
  add(f,'小补丁',{ state: 'ended', summary: '重复计数' });
  f.host.loseReceipt = true;
  f.host.holdObserve = async args => {
    if (args.requestId === f.ledger.coord.row(id).requestId) throw new BotError('dsh/result-unknown');
  };
  return { f, check: turns => assert.doesNotMatch(turns[0].answer,/已送达|修改成功|已经完成/) };
});

group(89, ['刚刚让你安排的表格适配做完了吗？','那个任务做完了吗？','任务状态如何？','请帮我查一下这项任务的状态。'], async t => {
  const f = await phone(t,false);
  add(f,'表格适配',{ summary: '正在调整列宽' });
  return { f, follow: ['表格适配做得怎么样了？'], check: turns => {
    for (const turn of turns) assert.match(turn.answer,/表格适配.*(?:正在执行|运行中).*列宽/s);
  } };
});

group(93, ['上个手机没批的那笔普通派发还在吗？','能在新手机看刚才受管任务的原始详情吗？','独立助手能查我电脑上跑到哪了吗？','我自己配对那台的结果在哪看？'], async (t,i) => {
  const f = await handoffPhone(t,{ ordinary: true });
  const card = await f.detach(await f.connect());
  return { f, check: async ([turn]) => {
    if (i) { assert.equal(turn.model,0); assert.deepEqual(turn.rpc,[]); return; }
    await f.store.openWorkEntry(f.state(),1,assert.fail);
    assert.equal(f.store.coord.getSnapshot().focusPending.confirmId,card.confirmId);
    assert.equal(f.sends.length,0);
  } };
});

group(97, ['头一回做的那版到底完没完？','最新这轮的清单真的都过了吗？','同步过程有没有任何报错？','这次导出的结果咋一会儿成功一会儿失败？'], async (t,i) => {
  const f = await phone(t,false);
  add(f,'头一回',{ at: f.now - 10000, state: 'ended', seen: f.now - 9000 });
  const latest = add(f,'清单检查',{ state: 'ended', workspaceId: 'ws' });
  const request = f.ledger.coord.row(latest).requestId;
  f.observations.get(request).checklist = { passed: 2,total: 2,truncated: false };
  add(f,'同步',{ state: 'ended', summary: '片段已截断' });
  const exportId = add(f,'导出',{ state: 'failed', workspaceId: 'ws' });
  const conflict = f.ledger.coord.row(exportId);
  f.observations.get(conflict.requestId).kind = 'turn_end';
  f.ledger.coord.contact(exportId,conflict.revision,'stale');
  return { f, check: ([turn]) => {
    assert.doesNotMatch(turn.answer,/全程无错|没有任何报错|已交付/);
    if (i === 1) {
      assert.deepEqual(turn.reads,[request]);
      assert.match(turn.answer,/清单已全部通过.*整体完成情况未核实.*交付文件未核实/s);
    } else assert.doesNotMatch(turn.answer,/清单已全部通过/);
    if (i === 3) assert.ok(turn.reads.includes(conflict.requestId));
  } };
});
