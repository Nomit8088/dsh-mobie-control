import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { BOT_CAP_BROWSER } from '@dsh-mobile/protocol';
import { BotBrowserManager } from '../../../packages/bot-runtime/lib/index.js';
import { waitFor } from './support/bot-task-harness.mjs';
import { phone } from './support/work-loop.mjs';

const url = 'https://example.org/report.txt', fileName = '核验报告.txt';
const original = '回款金额为 743 元', replacement = '回款金额为 962 元';

async function download(t, fromDraft = false, variant) {
  const visits = [];
  // Only DNS and the browser page are offline fixtures. Use the production approval and download tool.
  const browserTools = ({ scope, ledger, sandbox, now, cleanup }) => {
    const manager = new BotBrowserManager({ nodeId: scope.nodeId, ledger, sandbox, now: () => now,
      resolve: async () => [{ address: '93.184.216.34', family: 4 }], connect: () => assert.fail('unexpected network') });
    const page = { on() {}, off() {}, url: () => 'about:blank', isClosed: () => false, async close() {},
      waitForEvent: async () => null,
      async goto(target) {
        visits.push(target);
        return { status: () => 200, url: () => target, headers: () => ({ 'content-type': 'text/plain' }),
          body: async () => Buffer.from(original) };
      } };
    const entry = { activeOperations: 0, context: { newPage: async () => page } };
    t.mock.method(manager, 'acquireContext', async (botId, accountId) => {
      assert.equal(botId, scope.botId);
      assert.equal(accountId, scope.accountId);
      return entry;
    });
    cleanup.defer(() => { clearTimeout(entry.idleTimer); return manager.closeAll(); });
    return manager.createToolsForTurn.bind(manager);
  };
  const f = await phone(t, false, undefined, false, browserTools);
  assert.equal(f.active().context.privateApproval, true);
  assert.ok(f.active().context.negotiatedCaps.includes(BOT_CAP_BROWSER));
  f.model.plan = [['bot_browser_download', { url: variant === 'wrong' ? `${url}2` : url, fileName }]];
  f.model.reply = '请核对文件。';
  const text = `请用浏览器下载 ${url}，保存为${fileName}。`;
  let file;
  if (fromDraft) {
    const scope = f.store.privateDraftScope();
    f.drafts.edit(scope, variant === 'missing' ? '请下载这份报告。' : variant === 'withdrawn' ? `${text}算了先别下载。` : text);
    assert.equal(await f.drafts.send(scope), undefined);
    assert.ok(f.calls.at(-1).args.workContext);
    await waitFor(() => f.active().pendingConfirmations.length || !f.active().streaming && !f.active().inFlightRequest);
    const card = f.active().pendingConfirmations[0]?.confirmation;
    if (['missing', 'wrong', 'withdrawn'].includes(variant)) {
      assert.equal(card, undefined);
      if (variant === 'missing') assert.match(f.active().messages.at(-1).text, /完整网址/);
      assert.deepEqual(visits, []);
      return;
    }
    assert.equal(card?.toolName, 'bot_browser_download', JSON.stringify(f.active().lastError));
    assert.deepEqual(visits, []);
    const key = { schemaVersion: 1, threadId: f.threadId, confirmId: card.confirmId };
    const rpc = f.store.connection.rpc.bind(f.store.connection);
    const details = await rpc('bot/private/card', key);
    assert.equal(details.complete, true);
    const decide = { ...key, turnId: card.turnId, toolCallId: card.toolCallId, argsDigest: card.argsDigest,
      expectedRevision: details.card.revision, operationId: `op_${randomBytes(16).toString('base64url')}`, decision: { approved: true, grantScope: 'once' } };
    await assert.rejects(rpc('bot/private/decide', { ...decide, argsDigest: 'f'.repeat(64) }));
    assert.deepEqual(visits, []);
    if (variant === 'decline') {
      const declined = await rpc('bot/private/decide', { ...decide, decision: { approved: false } });
      assert.notEqual(declined.card.decision, 'approved');
      await waitFor(() => !f.active().streaming && !f.active().inFlightRequest);
      await assert.rejects(rpc('bot/private/decide', decide));
      assert.deepEqual(visits, []);
      return;
    }
    assert.equal((await rpc('bot/private/decide', decide)).card.decision, 'approved');
    await waitFor(() => !f.active().streaming && !f.active().inFlightRequest);
    assert.equal((await rpc('bot/private/decide', decide)).card.decision, 'approved');
    assert.deepEqual(visits, [url]);
    file = f.ledger.privateRecords.workDeliveries(f.scope, f.active().context.authEpoch, 0)[0]?.file;
  } else {
    const peer = await f.connect();
    assert.equal(peer.context.workLookup, undefined);
    assert.equal(peer.context.privateApproval, true);
    const sent = await peer.rpc('bot/turn/send', { requestId: randomUUID(), threadId: f.threadId, text });
    assert.ok(sent.ok, JSON.stringify(sent.error));
    const event = await peer.waitForFrame(v => v.turnId === sent.value.turnId && ['bot/confirm/request', 'bot/turn/terminal'].includes(v.t));
    assert.equal(event.confirmation?.toolName, 'bot_browser_download', JSON.stringify([event, f.model.calls.map(c => c.tools)]));
    const { confirmId, turnId, toolCallId, argsDigest } = event.confirmation;
    const key = { schemaVersion: 1, threadId: f.threadId, confirmId };
    const details = await peer.rpc('bot/private/card', key);
    assert.equal(details.value?.complete, true, JSON.stringify(details));
    assert.deepEqual(visits, []);
    const decision = await peer.rpc('bot/private/decide', { ...key, turnId, toolCallId, argsDigest,
      expectedRevision: details.value.card.revision, operationId: `op_${randomBytes(16).toString('base64url')}`, decision: { approved: true, grantScope: 'once' } });
    assert.equal(decision.value?.card.decision, 'approved', JSON.stringify(decision));
    const result = await f.terminal(peer, turnId);
    assert.deepEqual(visits, [url]);
    [file] = result.deliverables ?? [];
  }
  assert.equal(file?.fileName, fileName);
  const path = join(f.config.dataDir, 'bots', f.scope.botId, 'users', f.scope.accountId, 'downloads', `${file.deliverableId}_${fileName}`);
  assert.equal(await readFile(path, 'utf8'), original);
  if (variant === 'read-only') return { f, path, visits };
  await f.send('打开核验报告。', { need: 'artifact', hint: fileName });
  assert.match(f.display(), /核验报告.*文件可打开/s);
  assert.doesNotMatch(f.display(), /回款金额/);
  const ref = f.state().view.viewRef;
  await f.send('里面写了什么？');
  assert.equal(f.calls.at(-1).method, 'bot/work/lookup');
  assert.equal(f.calls.at(-1).args.viewRef, ref);
  assert.equal(f.calls.at(-1).args.query.need, 'content');
  assert.ok(f.display().includes(original));
  const history = await f.store.connection.rpc('bot/history', { threadId: f.threadId });
  assert.doesNotMatch(JSON.stringify([history, f.model.calls, f.active().messages, [...f.storage.map]]), /回款金额/);
  return { f, path, visits };
}

test('工作连接普通草稿发起下载，原卡逐笔核实后才访问文件', async t => { await download(t, true); });
test('签名私聊只读报告，同版摘录只进当次回复，历史及另一连接订阅要求重查', async t => {
  const { f, visits } = await download(t, true, 'read-only');
  const before = f.model.calls.length;
  await f.send('只看报告不要改。', { need: 'content', hint: fileName }, '已经修改并发送文件。');
  const requestId = f.calls.at(-1).args.requestId;
  const turnId = f.ledger.getTurnByRequestId(f.scope.botId, f.scope.accountId, requestId)?.turnId;
  assert.ok(turnId);
  const current = f.active().messages.find(m => m.role === 'assistant' && m.messageId?.endsWith(turnId));
  const history = await f.store.connection.rpc('bot/history', { threadId: f.threadId });
  const peer = await f.connect();
  const sub = await peer.rpc('bot/turn/subscribe', { threadId: f.threadId, turnId, afterSeq: 0 });
  assert.ok(sub.value?.replayed > 0);
  const replay = await peer.waitForFrame(frame => frame.t === 'bot/turn/terminal' && frame.turnId === turnId);
  const saved = history.items.find(m => m.messageId?.endsWith(turnId) && m.role === 'assistant');
  t.diagnostic(JSON.stringify({ current: current?.text, saved: saved?.text, replay: replay.text,
    requests: f.model.calls.length - before, visits: visits.length, cards: f.active().pendingConfirmations.length }));
  assert.match(current?.text ?? '', /回款金额为 743 元/);
  assert.match(saved?.text ?? '', /重新核对/);
  assert.match(replay.text, /重新核对/);
  assert.doesNotMatch(JSON.stringify([history, peer.frames, [...f.storage.map]]), /回款金额|已经修改并发送/);
  assert.doesNotMatch(current.text, /已经修改并发送/);
  assert.equal(f.active().pendingConfirmations.length, 0);
  assert.deepEqual(visits, [url]);
});
for (const variant of ['missing', 'wrong', 'withdrawn', 'decline']) {
  test(`工作连接下载无地址、模型换址、撤回或拒绝时零访问 ${variant}`, t => download(t, true, variant));
}

test('签名手机实读已批准下载，原件同长替换后不再显示任何版本正文', async t => {
  const { f, path, visits } = await download(t);
  assert.equal(Buffer.byteLength(original), Buffer.byteLength(replacement));
  await writeFile(path, replacement);
  await assert.rejects(f.store.connection.rpc('bot/work/lookup', f.calls.at(-1).args), { code: 'turn/result-unknown' });
  await f.send('里面写了什么？');
  assert.doesNotMatch(f.display(), /回款金额|文件可打开/);
  assert.equal(f.state().view.items[0].artifact, 'declared');
  assert.deepEqual(visits, [url]);
});

test('电脑记录与本地下载同名时不能仅凭文件名读取本地正文', async t => {
  const { f, visits } = await download(t);
  const { nodeId, accountId, botId, threadId } = f.scope;
  f.ledger.coord.start({ nodeId, accountId, botId, threadId, spaceId: '', route: 'ordinary', sourceMessageId: randomUUID(),
    requestId: `bot_${randomBytes(16).toString('hex')}`, auth: { accountEpoch: 1, nodeEpoch: 1, botGrantEpoch: 1, grantEpoch: 5,
      switchRevision: f.ledger.getDshDispatchSettings(botId, accountId).revision, hostId: f.hostId, sessionId: 's1' } },
    { revision: 0, kind: 'progress', delivery: 'accepted', at: f.now, summary: '受理' }, { title: fileName, maxPerBot: 100 });
  const result = await f.store.connection.rpc('bot/work/lookup', { threadId, schemaVersion: 1, requestId: randomUUID(),
    timeZone: 'Asia/Shanghai', query: { need: 'content', hint: fileName } });
  assert.equal(result.outcome, 'choose');
  assert.doesNotMatch(JSON.stringify(result), /回款金额|readable/);
  assert.deepEqual(visits, [url]);
});

test('签名手机实读后撤销浏览器授权，清除临时正文及原位置', async t => {
  const { f, visits } = await download(t);
  const state = f.state(), calls = f.calls.length;
  await f.revokeBrowser();
  await waitFor(() => !f.state());
  await f.store.work.choose(state, 1);
  assert.equal(f.calls.length, calls);
  assert.equal(f.state(), null);
  assert.deepEqual(visits, [url]);
});
