import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import * as p from '@dsh-mobile/protocol';
import { BotSandboxFs } from '../lib/capabilities/sandbox-fs.js';
import { deliverableWorkSource } from '../lib/work-deliverables.js';
import { evaluateWork } from '../lib/work-evidence.js';
import { WorkReader } from '../lib/work-read.js';
import { access } from './cet080-fixture.mjs';
import { setup } from './p2-engine-fixture.mjs';
import { IDS } from './p7-fixture.mjs';

const signal = new AbortController().signal, download = 'bot_browser_download', screenshot = 'bot_browser_screenshot';
const denied = { code: 'permission/denied' };

// No network. The browser adapter writes real sandbox files during a normal, approved Mastra execution.
async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'work-delivery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sandbox = new BotSandboxFs(dir);
  const state = { now: Date.now(), data: Buffer.from('甲,乙\n1,2'), checked: [] };
  const now = () => state.now;
  const owner = access(IDS.botId);
  owner.offered.push(p.BOT_CAP_BROWSER, p.BOT_CAP_PRIVATE_RECORDS, p.BOT_CAP_PRIVATE_APPROVAL);
  const context = { ...owner.context, nodeId: 'bn_0123456789abcdef0123456789abcdef', negotiatedCaps: owner.offered,
    privateRecords: true, privateApproval: true, capabilityPacks: ['core', 'browser'],
    leaseExpiresAt: now() + 60_000, policyExpiresAt: now() + 60_000 };
  const session = { ...context, context, loginSessionId: owner.loginSessionId, loginAbsoluteExpiresAt: context.leaseExpiresAt,
    workOffer: owner.offered };
  const browserToolsProvider = scope => ({
    [download]: createTool({ id: download, description: '下载文件', requireApproval: true,
      inputSchema: z.object({ url: z.string() }), execute: async () => {
        const { summary, savedRelPath } = await sandbox.registerDownloadDeliverable(scope,
          { fileName: '日结.csv', mimeType: 'text/csv', data: state.data, now: now() });
        state.path = join(dir, 'bots', scope.botId, 'users', scope.accountId, savedRelPath);
        return { deliverableId: summary.deliverableId, mediaType: summary.mimeType, fileName: summary.fileName,
          byteLength: summary.bytes, sha256: summary.sha256, savedPath: savedRelPath };
      } }),
    [screenshot]: createTool({ id: screenshot, description: '截图', requireApproval: false, inputSchema: z.object({}),
      execute: async () => {
        if (state.replay) return state.replay;
        const file = await sandbox.registerDeliverable(scope, { fileName: '快照.png', mimeType: 'image/png', data: state.data, now: now() });
        state.shot = { deliverableId: file.deliverableId, mediaType: file.mimeType, byteLength: file.bytes, width: 1, height: 1 };
        return { ...state.shot, ...state.override };
      } }),
  });
  const api = await setup(t, { spaces: false, accountId: context.accountId, engineOptions: { now, sandbox, browserToolsProvider },
    scopeOptions: { capabilityPacks: context.capabilityPacks, permissions: { browser: true, dshDispatch: true } },
    turnOptions: { privateRecords: true, privateApproval: true, dshSession: session, assertAccess: name => state.checked.push(name) } });
  const { ledger } = api.f;
  const threadId = ledger.threads.createThread(context.botId, context.accountId, '核对交付物').threadId;
  owner.threadId = context.threadsSummary.activeThreadId = threadId;
  owner.context = context;
  const scope = session.scope = api.scope(threadId);
  const source = deliverableWorkSource(ledger, sandbox, session, now);
  const page = (extra = {}) => source.page({ access: owner, across: false, now: now(), need: 'artifact',
    allows: (id, epoch) => id === 'bot-local' && epoch === 1, ...extra });
  const turn = (tool = download) => api.turn(threadId, tool === download ? '用浏览器下载这个文件' : '请用浏览器截图',
    { plan: [[tool, tool === download ? { url: 'https://example.test/report.csv' } : {}]] });
  return { ledger, state, sandbox, session, scope, owner, source, page, turn, now };
}

test('原题下载从批准原卡到真实文件，声明、打开和完整正文各自取证，旧位置不借用替换版', async t => {
  const f = await fixture(t);
  assert.equal(f.page().partial, false);
  const result = await f.turn();
  assert.equal(result.terminal.status, 'completed');
  assert.equal(result.confirmations.length, 1);
  assert.ok(f.state.checked.filter(x => x === 'browser').length >= 2);
  const records = f.ledger.privateRecords, outbox = records.outbox();
  const [receipt] = records.workReceipts(f.scope, 0);
  assert.equal(receipt.toolName, download);
  assert.equal(receipt.card.execution, 'succeeded');
  assert.equal(receipt.operation.source.turnId, result.terminal.turnId);
  assert.deepEqual(records.workReceipts(f.scope, 1), []);
  assert.deepEqual(records.workReceipts({ ...f.scope, botGrantEpoch: 2 }, 0), []);
  assert.deepEqual(records.workReceipts({ ...f.scope, accountId: IDS.otherAccountId }, 0), []);
  const { rows: [row], partial } = f.page();
  assert.equal(partial, false);
  assert.equal(row.binding.runId, receipt.card.toolCallId);
  const proof = evaluateWork(row, [], f.now(), true);
  assert.equal(proof.item.artifact, 'declared');
  assert.equal(proof.item.goal, 'unverified');
  assert.equal(proof.finishedAt, f.now());
  assert.equal(proof.file.file.version, result.terminal.deliverables[0].sha256);
  const reader = new WorkReader(() => ({ access: f.owner, hosts: [{ hostId: 'bot-local', grantEpoch: 1,
    label: '本机', actions: ['artifact', 'content'] }] }), [f.source], f.now);
  const lookup = reader.begin('lookup', { timeZone: 'UTC' });
  const first = await lookup.read({ need: 'artifact' }, signal);
  assert.equal(first.items[0].artifact, 'readable');
  assert.doesNotMatch(JSON.stringify(first), /甲|dlv_|downloads\//);
  const content = () => lookup.read({ need: 'content', targetRef: first.items[0].ref }, signal);
  const actual = await content();
  assert.equal(actual.items[0].facts.find(x => x.kind === 'content').text, '甲,乙\u20281,2');
  writeFileSync(f.state.path, Buffer.from('甲,乙\n3,4'));
  const changed = await content();
  assert.equal(changed.items[0].artifact, 'declared');
  assert.doesNotMatch(JSON.stringify(changed), /甲|乙/);
  assert.deepEqual(records.outbox(), outbox);
  reader.close();
  records.purge(f.scope.botId, f.scope.accountId, f.scope.threadId, f.now());
  assert.deepEqual(f.page().rows, []);
  assert.deepEqual(records.workReceipts(f.scope, 0), []);
  await assert.rejects(f.source.inspect(row.binding, 'content', signal, row), denied);
});

test('截图不能提供文字，重用旧号、残缺结构和失败回执都不会新建交付证明', async t => {
  const f = await fixture(t);
  await f.turn(screenshot);
  const [row] = f.page().rows;
  const read = await f.source.inspect(row.binding, 'content', signal, row);
  assert.deepEqual(read.map(x => x.kind), ['opened']);
  f.state.replay = f.state.shot;
  await f.turn(screenshot);
  delete f.state.replay;
  for (const override of [{ width: 0 }, { error: true }, { byteLength: 1 }]) {
    f.state.override = override;
    await f.turn(screenshot);
  }
  assert.deepEqual(f.page().rows, [row]);
  assert.equal(f.page().partial, true);
  assert.deepEqual(f.page({ across: true }).rows, []);
  assert.throws(() => f.page({ access: { ...f.owner, loginSessionId: 'other' } }), denied);
  assert.throws(() => f.page({ access: { ...f.owner, spaceId: 'other' } }), denied);
  for (const field of ['requestId', 'threadId', 'accountId', 'botId', 'sessionId', 'runId', 'attemptId']) {
    await assert.rejects(f.source.inspect({ ...row.binding, [field]: 'other' }, 'content', signal, row), denied);
  }
  f.scope.permissions.browser = false;
  assert.throws(() => f.page(), denied);
  f.scope.permissions.browser = true;
  f.ledger.spaces.bindThread(f.scope.botId, f.scope.accountId, f.scope.threadId, IDS.dev);
  assert.throws(() => f.page(), denied);
});

test('实读中撤权阻断迟到正文，重新授权不会恢复原交付', async t => {
  const f = await fixture(t);
  await f.turn();
  const [row] = f.page().rows;
  const read = f.sandbox.readVerifiedDeliverable.bind(f.sandbox);
  f.sandbox.readVerifiedDeliverable = async (...args) => {
    const data = await read(...args);
    f.ledger.setGrantStatus(f.scope.botId, f.scope.accountId, 'revoked', 2, f.now());
    return data;
  };
  await assert.rejects(f.source.inspect(row.binding, 'content', signal, row), denied);
  f.ledger.setGrantStatus(f.scope.botId, f.scope.accountId, 'enabled', 3, f.now());
  assert.throws(() => f.page(), denied);
  assert.deepEqual(f.ledger.privateRecords.workReceipts({ ...f.scope, botGrantEpoch: 3 }, 0), []);
});
