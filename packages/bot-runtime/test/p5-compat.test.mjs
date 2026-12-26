import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_DSH_DISPATCH, BOT_CAP_COORD_VIEW, BOT_CAP_COORD_TOPICS,
  BOT_COORD_TOPICS_RESET, botMainThreadId } from '@dsh-mobile/protocol';
import { validateBotRuntimeConfig } from '../lib/config.js';
import { BotLedger } from '../lib/ledger.js';
import { appClientFor, connectWs, createTaskServerFixture } from './p456-transport-fixture.mjs';
import { setup } from './p4-fixture.mjs';

const caps = [BOT_CAP_CORE, BOT_CAP_THREADS, BOT_CAP_DSH_DISPATCH, BOT_CAP_COORD_VIEW, BOT_CAP_COORD_TOPICS];
async function open(t, f, offered = caps) {
  const peer = connectWs(f.url);
  t.after(() => peer.close());
  await peer.waitOpen();
  const reply = await peer.handshake(appClientFor(f), offered);
  assert.equal(reply.t, 'bot/accepted');
  return Object.assign(peer, { ctx: reply.context });
}

test('T09/T12 签名协商依赖视图、话题、授权及 Bot 开关，旧端不能用新查询', async t => {
  const f = await createTaskServerFixture(t);
  const dsh = f.config.dshDispatch;
  assert.ok(!dsh.coordTopics && !dsh.autoCreateTopics && !dsh.autoArchiveTopics && !dsh.taskWrites);
  for (const bad of [{ coordTopics: 1 }, { autoCreateTopics: 'yes' }, { autoArchiveTopics: [] },
    ...[0, 0.5, '7', Number.MAX_SAFE_INTEGER].map(topicArchiveDays => ({ topicArchiveDays }))]) {
    assert.throws(() => validateBotRuntimeConfig({ ...f.config, dshDispatch: { ...dsh, ...bad } }), { code: 'protocol/args-invalid' });
  }
  dsh.coordView = true;
  assert.equal((await open(t, f)).ctx.coordTopics, undefined);
  dsh.coordTopics = true;
  for (const omit of caps.slice(1)) {
    const peer = await open(t, f, caps.filter(c => c !== omit));
    assert.ok(!peer.ctx.coordTopics && !peer.ctx.negotiatedCaps.includes(BOT_CAP_COORD_TOPICS));
    assert.equal((await peer.rpc('bot/coord/topic', { threadId: f.threadId, goalId: 'g1' })).ok, false);
    assert.equal((await peer.rpc('bot/coord/list', { threadId: f.threadId, across: true })).ok, false);
    peer.close();
  }
  const modern = await open(t, f);
  assert.equal(modern.ctx.coordTopics, true);
  assert.ok((await modern.rpc('bot/coord/watch', { threadId: f.threadId, enabled: true })).ok);
  f.toggleOff();
  await f.server.enforcePolicyNow();
  const reset = await modern.waitForFrame(x => x.t === 'bot/coord/changed');
  assert.deepEqual(reset, { t: 'bot/coord/changed', goalId: BOT_COORD_TOPICS_RESET, revision: 0, lastSeq: 0 });
  assert.equal((await modern.rpc('bot/coord/list', { threadId: f.threadId, across: true })).ok, false);
  assert.equal((await open(t, f)).ctx.coordTopics, undefined);
});

test('T09 旧端与未命中的进度问句含动作动词也不能生成免确认派发或静默写入', async t => {
  const queries = ['修复首页任务进度到哪了', '修复首页的任务进展到哪了', '新建会话的任务做到哪里了', '执行测试任务做完了吗？',
    '请用普通派发修复首页的任务做到哪一步了', '修复首页的任务进展怎样了'];
  // Dynamic mode keeps regex intent gating so progress questions never expose bot_dsh_dispatch or emit pending cards.
  const dyn = await setup(t, { p2: { dynamic: true } });
  const dynClient = await dyn.connect();
  for (const text of queries) {
    dyn.model.plan = [['bot_dsh_dispatch', { action: 'send_to_session', sessionId: dyn.session.sessionId, hostId: dyn.hostId, instruction: '修复首页' }]];
    const turn = await dyn.send(dynClient, text);
    const end = await dynClient.waitForFrame(x => x.turnId === turn && ['bot/turn/terminal', 'bot/confirm/request'].includes(x.t));
    assert.equal(end.t, 'bot/turn/terminal', text);
    assert.equal((await dyn.pending(dynClient)).length, 0, text);
    assert.equal(dyn.creates.length + dyn.sends.length, 0);
  }
  // Default static mode mounts approval-gated bot_dsh_dispatch by authorization facts; without explicit approval, zero writes occur.
  const f = await setup(t);
  const client = await f.connect();
  for (const text of queries) {
    f.model.plan = [['bot_dsh_dispatch', { action: 'send_to_session', sessionId: f.session.sessionId, hostId: f.hostId, instruction: '修复首页' }]];
    const turn = await f.send(client, text);
    const end = await client.waitForFrame(x => x.turnId === turn && ['bot/turn/terminal', 'bot/confirm/request'].includes(x.t));
    assert.equal(end.t, 'bot/turn/terminal', text);
    assert.equal(f.creates.length + f.sends.length, 0, text);
  }
});

// Set CETUS_P5_BASE to an isolated, built checkout to exercise the actual previous reader and writer.
if (process.env.CETUS_P5_BASE) test('T10 BASE 有数据升级、旧版重开后再升级，原事件和话题引用不丢失', async () => {
  const base = resolve(process.env.CETUS_P5_BASE);
  const { BotLedger: Previous } = await import(pathToFileURL(join(base, 'packages/bot-runtime/lib/ledger.js')));
  assert.notEqual(Previous, BotLedger);
  const file = join(mkdtempSync(join(tmpdir(), 'cetus-p5-upgrade-')), 'ledger.sqlite');
  const threadId = botMainThreadId('bot1', 'acc1');
  const scope = { accountId: 'acc1', botId: 'bot1', nodeId: `bn_${'1'.repeat(32)}`, threadId, spaceId: 'personal' };
  const view = { ...scope, visible: () => true };
  const source = { ...scope, route: 'ordinary', requestId: 'r1', sourceMessageId: 'user:t1', auth: { hostId: 'h' } };
  const fact = { revision: 0, kind: 'progress', at: 10, delivery: 'accepted', summary: '已受理' };
  let db = new Previous(file);
  assert.equal(db.coord.topics, undefined);
  db.threads.ensureMainThread('bot1', 'acc1', 1);
  const ordinary = db.threads.createThread('bot1', 'acc1', '已有话题', 10, 2);
  const oldItem = db.coord.start(source, fact);
  const oldGoal = db.coord.row(oldItem).goalId;
  const events = { threadId, goalId: oldGoal, afterSeq: 0 };
  const before = db.coord.events(view, events, 20);
  db.close();
  db = new BotLedger(file);
  assert.deepEqual(db.coord.events(view, events, 20), before);
  assert.equal(db.coord.topics.get(view, oldGoal).topicThreadId, undefined);
  const item = db.coord.start({ ...source, requestId: 'r2', sourceMessageId: 'user:t2' }, fact, { title: '表格适配', maxPerBot: 10 });
  const goalId = db.coord.row(item).goalId;
  const link = db.coord.topics.get(view, goalId);
  assert.ok(link.topicThreadId);
  assert.ok(db.coord.append(item, { revision: 1, at: 25, kind: 'final', execution: 'succeeded',
    runId: 'synthetic_run', evidenceRef: 'synthetic_proof', summary: '隔离终态' }));
  db.coord.topics.update(view, link.topicThreadId, { archived: true }, 30);
  db.close();
  db = new Previous(file);
  assert.deepEqual(db.coord.events(view, events, 40), before);
  assert.equal(db.coord.row(item).goalId, goalId);
  assert.deepEqual(db.threads.listThreads('bot1', 'acc1', { includeArchived: true }).map(t => t.threadId), [threadId, ordinary.threadId]);
  db.threads.updateThread('bot1', 'acc1', ordinary.threadId, { pinned: true }, 50);
  db.close();
  db = new BotLedger(file);
  assert.ok(db.threads.getThread('bot1', 'acc1', ordinary.threadId).pinned);
  assert.equal(db.coord.topics.get(view, goalId).archived, true);
  const restored = db.coord.topics.update(view, link.topicThreadId, { archived: false }, 60);
  assert.equal(restored.threadId, link.topicThreadId);
  assert.equal(restored.archived, false);
  assert.equal(db.coord.row(item).requestId, 'r2');
  db.close();
});
