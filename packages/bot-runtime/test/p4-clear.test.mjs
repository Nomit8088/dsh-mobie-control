import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { BotLedger } from '../lib/ledger.js';
import { setup, coord, decision } from './p4-fixture.mjs';

const decide = 'bot/dispatch/decide';
const list = 'bot/coord/list';
const get = 'bot/coord/get';

async function prepare(t, mode = 'clear', create = false) {
  const f = await setup(t);
  Object.assign(f.host, { create, offline: true });
  const client = await f.connect();
  const peer = await f.connect();
  let threadId = f.threadId;
  if (mode === 'delete') {
    const newTopic = await client.rpc('bot/thread/create', { title: '普通话题' });
    assert.equal(newTopic.ok, true);
    threadId = newTopic.value.thread.threadId;
    await coord(client, 'bot/coord/watch', { threadId, enabled: true });
  }
  const card = await f.detach(client, threadId);
  assert.deepEqual(await f.pending(peer, threadId), [card]);
  const { goals } = await coord(client, list, { threadId });
  assert.equal(goals.length, 1);
  const key = { threadId, goalId: goals[0].goalId };
  const { items } = await coord(client, get, key);
  const itemId = items[0].itemId;
  const row = f.ledger.coord.row(itemId);
  const approve = decision(threadId, card, true);
  const calls = f.model.calls.length;
  async function clear() {
    const response = await peer.rpc(`bot/thread/${mode}`, { threadId });
    assert.equal(response.ok, true, JSON.stringify(response.error));
    if (mode === 'clear') assert.ok(response.value.clearedMessages > 0);
    else assert.equal(response.value.deleted, true);
  }
  async function hidden(expectedCalls = calls) {
    assert.equal(f.ledger.coord.row(itemId), undefined);
    assert.equal((await client.rpc(get, key)).ok, false);
    assert.equal((await client.rpc('bot/coord/events', { ...key, afterSeq: 0 })).ok, false);
    assert.equal((await client.rpc(decide, { ...approve, operationId: 'op_late' })).ok, false);
    const replay = await client.rpc('bot/turn/subscribe', { turnId:card.turnId, afterSeq:0 });
    assert.equal(replay.ok, true);
    assert.equal(replay.value.replayed, 0, '不得通过旧回合订阅恢复已清空的内容');
    const history = await client.rpc('bot/history', { threadId });
    if (mode === 'delete') {
      assert.equal(history.ok, false);
      assert.equal((await peer.rpc(list, { threadId })).ok, false);
    } else {
      assert.equal(history.ok, true);
      assert.deepEqual(history.value.items, []);
      assert.deepEqual((await coord(peer, list, { threadId })).goals, []);
      assert.deepEqual(await f.pending(client, threadId), []);
    }
    assert.equal(f.model.calls.length, expectedCalls);
  }
  return { ...f, client, peer, topic: threadId, card, key, row, approve, clear, hidden };
}

// Copy the committed SQLite state while the fixture is still online, then open
// that independent database through the production crash-recovery entry point.
function restart(f, name, check) {
  const copy = join(f.config.dataDir, `${name}.sqlite`);
  const raw = new DatabaseSync(join(f.config.dataDir, 'ledger.sqlite'));
  try {
    assert.equal(raw.prepare('SELECT count(*) AS n FROM pending_dispatch WHERE confirmId=? AND body IS NOT NULL').get(f.card.confirmId).n, 0);
    raw.prepare('VACUUM INTO ?').run(copy);
  } finally { raw.close(); }
  const reopened = new BotLedger(copy);
  try {
    reopened.reconcileCrashedTurns(f.now + 1);
    assert.equal(reopened.coord.row(f.row.itemId), undefined);
    check(reopened.coord);
  } finally { reopened.close(); }
}

function privateRequest(f, db, expected) {
  const rows = db.following(f.scope);
  assert.equal(rows.length, 1, '原请求的私有查证记录应保持唯一');
  const [r] = rows;
  assert.equal(r.requestId, f.row.requestId);
  assert.equal(r.auth.hostId, f.hostId);
  assert.equal(r.auth.grantEpoch, f.row.auth.grantEpoch);
  assert.equal(r.auth.sessionId, f.host.create ? 'created' : 's1');
  assert.ok(expected.includes(r.delivery), `意外投递状态 ${r.delivery}`);
  assert.doesNotMatch(JSON.stringify(r), /首页|Cetus|preview|instruction|catalog|workspaceName|hostName/);
  assert.equal(db.following({ ...f.scope, accountId: 'another' }).length, 0);
  assert.equal(db.following({ ...f.scope, botId: 'another' }).length, 0);
  return r;
}

for (const mode of ['clear', 'delete']) {
  for (const create of [false, true]) test(`A ${mode} ${create ? '新建' : '续发'}丢回执，保留原请求并在重启后只读核对`, async t => {
    const f = await prepare(t, mode, create);
    f.host.loseReceipt = true;
    assert.equal((await coord(f.client, decide, f.approve)).state, 'claimed');
    const view = await coord(f.client, get, f.key);
    assert.equal(view.items[0].delivery, 'unknown');
    assert.equal(f.sends[0].requestId, f.row.requestId);
    assert.equal(f.sends[0].sessionId, create ? 'created' : 's1');
    assert.equal(f.ledger.coord.following(f.scope).length, 1);
    await f.clear();
    await f.hidden();
    t.diagnostic(`创建 ${f.creates.length} 发送 ${f.sends.length}，查证 1 → ${f.ledger.coord.following(f.scope).length}，公开事项 0`);
    assert.equal(f.creates.length, Number(create));
    assert.equal(f.sends.length, 1);
    privateRequest(f, f.ledger.coord, ['unknown']);
    restart(f, 'after-loss', db => privateRequest(f, db, ['unknown']));
  });
}

for (const hold of ['holdSend', 'holdCreate', 'holdList']) test(`A ${hold} 另一连接清空，旧决定不越过下一个写入边界`, {timeout: 15000}, async t => {
  const f = await prepare(t, 'clear', hold === 'holdCreate');
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  f.host[hold] = async () => { entered.resolve(); await resume.promise; };
  let during;
  try {
    assert.equal((await coord(f.client, decide, f.approve)).state, 'claimed');
    await entered.promise;
    assert.equal(f.ledger.coord.row(f.row.itemId).delivery, 'sending');
    assert.equal(f.ledger.coord.claimed(f.card.confirmId, f.row.requestId), true);
    await f.clear();
    during = f.ledger.coord.following(f.scope);
    if (hold === 'holdSend' && during.length) {
      restart(f, 'during-send', db => privateRequest(f, db, ['unknown']));
    }
  } finally { resume.resolve(); }
  await f.hidden();
  assert.equal(f.creates.length, Number(hold === 'holdCreate'));
  assert.equal(f.sends.length, Number(hold === 'holdSend'));
  const after = f.ledger.coord.following(f.scope);
  t.diagnostic(`创建 ${f.creates.length} 发送 ${f.sends.length}，挂起时查证 ${during.length}，迟到后 ${after.length}，公开事项 0`);
  if (hold === 'holdSend') {
    assert.equal(f.sends[0].requestId, f.row.requestId);
    assert.equal(during.length, 1);
    assert.equal(during[0].requestId, f.row.requestId);
    privateRequest(f, f.ledger.coord, ['accepted']);
    restart(f, 'after-send', db => privateRequest(f, db, ['accepted']));
  } else if (hold === 'holdCreate') {
    privateRequest(f, f.ledger.coord, ['unknown']);
    restart(f, 'after-create', db => privateRequest(f, db, ['unknown']));
  } else assert.deepEqual(after, []);
});

for (const mode of ['clear', 'delete']) test(`A ${mode} 未决定项立即作废，另一话题的合法卡不受影响`, async t => {
  const f = await prepare(t, mode);
  const other = mode === 'delete' ? f.threadId : (await f.peer.rpc('bot/thread/create', { title: '其他任务' })).value.thread.threadId;
  const kept = await f.detach(f.peer, other);
  const calls = f.model.calls.length;
  await f.clear();
  await f.hidden(calls);
  assert.deepEqual(await f.pending(f.peer, other), [kept]);
  assert.equal((await coord(f.peer, decide, decision(other, kept, false, 'op_other'))).state, 'denied');
  assert.deepEqual(f.sends, []);
  assert.deepEqual(f.creates, []);
  restart(f, 'pending', db => assert.deepEqual(db.following(f.scope), []));
});

for (const mode of ['clear', 'delete']) test(`A ${mode} 仅通知当前仍在看原话题的已协商连接`, async t => {
  const f = await prepare(t, mode);
  const legacy = await f.connect(false);
  const switched = await f.connect();
  const other = (await switched.rpc('bot/thread/create', { title: '无关话题' })).value.thread.threadId;
  await coord(switched, 'bot/coord/watch', { threadId: other, enabled: true });
  const clients = [f.client, legacy, switched];
  const offsets = clients.map(c => c.frames.length);
  await f.clear();
  // A round trip on each socket drains earlier invalidations without a timer.
  await Promise.all(clients.map(c => c.rpc('bot/history', { threadId: f.threadId })));
  const changes = clients.map((c,i) => c.frames.slice(offsets[i]).filter(x => x.t === 'bot/coord/changed'));
  t.diagnostic(`原话题、旧端、其他话题收到失效帧 ${changes.map(c => c.length).join('/')}`);
  assert.deepEqual(changes.map(c => c.length), [1,0,0]);
  const [frame] = changes[0];
  assert.notEqual(frame.goalId, f.key.goalId);
  assert.equal(frame.goalId, createHash('sha256').update(f.topic).digest('hex'));
  assert.equal(frame.lastSeq,0);
  assert.equal(frame.revision,0);
  assert.doesNotMatch(JSON.stringify(frame), /首页|Cetus|preview|instruction|catalog|workspaceName|hostName/);
  assert.deepEqual(f.sends, []);
});

test('A 真实发送挂起后清空、关闭调度、迟到回执和重新开启不恢复原授权', { timeout: 15000 }, async t => {
  const f = await prepare(t);
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  f.host.holdSend = async () => { entered.resolve(); await resume.promise; };
  const { botId, accountId } = f.scope;
  try {
    assert.equal((await coord(f.client, decide, f.approve)).state, 'claimed');
    await entered.promise;
    await f.clear();
    f.toggleOff();
  } finally { resume.resolve(); }
  assert.equal((await f.client.rpc(get, f.key)).ok, false);
  f.ledger.setDshDispatchEnabled(botId, accountId, true);
  assert.notEqual(f.ledger.getDshDispatchSettings(botId, accountId).revision, f.row.auth.switchRevision);
  const fresh = await f.connect();
  assert.equal((await fresh.rpc(decide, f.approve)).ok, false);
  assert.deepEqual(await f.pending(fresh), []);
  assert.deepEqual((await coord(fresh, list, { threadId:f.threadId })).goals, []);
  assert.equal(f.ledger.coord.row(f.row.itemId), undefined);
  assert.equal(f.sends.length, 1);
  assert.equal(f.creates.length, 0);
  assert.equal(f.sends[0].requestId, f.row.requestId);
  assert.deepEqual(f.reads, []);
});
