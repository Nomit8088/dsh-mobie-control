import assert from 'node:assert/strict';
import { createHash, sign } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { connect } from 'node:tls';
import { BotError, platformCanonicalJson, platformSigningBytes } from '@dsh-mobile/protocol';
import { BotDshDispatch } from '../../../packages/bot-runtime/lib/dsh-dispatch.js';
import { openDirectDshSocket } from '../../../packages/bot-runtime/lib/dsh-transport.js';
import { Bridge } from '../../../packages/dsh-mobile-bridge/src/bridge.ts';
import { FileService } from '../../../packages/dsh-mobile-bridge/src/files.ts';
import { fixture, id, listener } from '../../../packages/dsh-mobile-bridge/test/bot-dsh-fixture.mjs';
import { originalFileFixture } from '../../../packages/dsh-mobile-bridge/test/support/work-original-files.mjs';
import { handoffPhone, observeTurn } from './work-handoff-fixture.mjs';

const name = '采购.csv';
const csv = '订单号,金额\n001,80\n001,90\n';
const incomplete = csv + '002,"未完';
const consent = `生成采购表。允许核验本次交付的「${name}」用于查重。`;

test('原件核验经成对签名租约和回环 TLS，Bridge 冲突、拒绝与缺证只返回对应 Bot 错误', async t => {
  const f = await fixture(t);
  const { hostId, accountId } = f;
  const { nodeId, botHostGrantEpoch: grantEpoch } = f.lease().payload;
  const permissions = { dshDispatch: true };
  const actor = { accountId, nodeId, botId: 'bot', scope: { permissions }, context: { dshDispatch: true, workLookup: true } };
  const source = originalFileFixture(t, { ...actor, hostId, grantEpoch }, consent, [{ name, text: csv }]);
  const services = { agents: { get: source.deps.agent }, sessions: { flush: source.deps.flush } };
  const bridge = new Bridge({ sessionController: {}, get: key => services[key] }, { dataDir: source.root });
  bridge.sessions = source.deps.sessions;
  bridge.workspaces = { ...source.deps.workspaces, available: true };
  bridge.pending = { botSnapshot: () => ({ items: [] }) };
  bridge.files = new FileService({ fs: source.fs, sessions: bridge.sessions, workspaceRoot: async () => source.root });
  bridge.platformPlane = f.plane;
  t.after(() => { bridge.dispatchConfig?.close(); bridge.sessions.dispose(); });
  const calls = [], replies = [];
  let omitResult = false;
  const { port, pin } = await listener(t, f, { allowConfig: true, configRoute: 'ordinary',
    onRequest(scope, frame) {
      calls.push([frame.method, scope.configLease.payload.allowedMethods, scope.workDetailClient, frame.args]);
      return bridge.handleBotDshRequest(scope, frame);
    } });
  const grant = { hostId, grantEpoch, displayName: 'Host', displayAlias: null,
    tailnetEndpoint: `wss://100.64.0.1:${port}/mobile/bot-v1`, tlsSpkiSha256B64: pin };
  const dispatch = new BotDshDispatch({
    admission: { checkRuntimeAccess: () => ({ allowed: true, policy: {} }),
      getAccountPolicy: () => ({ status: 'enabled', permissions, dshHosts: [grant] }) },
    ledger: { getDshDispatchSettings: () => ({ enabled: true, revision: 1 }) }, nodeKeyPair: f.node,
    issueLease: async () => assert.fail('原件不能降级为普通租约'),
    issueConfigLeasePair: async request => {
      const lease = f.lease();
      const { signature, ...base } = lease;
      const config = { ...base, purpose: 'bot-dsh-config-lease', payload: { ...lease.payload, leaseId: id('lease_'),
        pairedLeaseId: lease.payload.leaseId, pairedLeaseDigest: createHash('sha256').update(platformCanonicalJson(lease)).digest('hex'),
        botId: request.botId, route: request.route, allowedMethods: request.requestedCaps, enforcementMode: 'mandatory' } };
      return { lease, configLease: { ...config, signature: sign(null, platformSigningBytes(config), f.gateway.privateKey).toString('base64url') } };
    },
    dial: async (target, signal) => {
      const socket = await openDirectDshSocket(target, signal, { connectTls: options => connect({ ...options, host: '127.0.0.1' }) });
      const next = socket.next.bind(socket);
      socket.next = async stop => {
        const text = await next(stop), frame = JSON.parse(text);
        if (frame.t !== 'res') return text;
        replies.push(frame);
        if (!omitResult) return text;
        const { result, ...partial } = frame.value;
        return JSON.stringify({ ...frame, value: partial });
      };
      return socket;
    },
  });
  t.after(() => dispatch.close());
  const read = (files = source.args) => dispatch.originalFiles(actor, hostId, files, AbortSignal.timeout(5000));
  assert.deepEqual((await read()).result, { kind: 'duplicates', rows: 2, duplicates: 1 });
  const denied = { ...source.args, purpose: 'records' };
  const rejected = code => error => error instanceof BotError && error.code === code;
  await assert.rejects(read(denied), rejected('permission/denied'));
  const fault = t.mock.method(bridge.files, 'declaredTarget', async () => { throw Error('private host detail'); });
  await assert.rejects(read(), rejected('dsh/unavailable'));
  fault.mock.restore();
  writeFileSync(join(source.root, name), incomplete);
  await assert.rejects(read(), rejected('dsh/unavailable'));
  omitResult = true;
  const list = { ...source.args, purpose: 'list' };
  await assert.rejects(read(list), rejected('dsh/result-unknown'));
  assert.deepEqual(calls, [source.args, denied, source.args, source.args, list].map(files => ['dispatch/inspect', ['dispatch/inspect'], true, { files }]));
  assert.deepEqual(replies.map(r => r.error?.code), [undefined, 'permission/denied', 'internal/bridge-error', 'file/conflict', undefined]);
  assert.doesNotMatch(JSON.stringify(replies), /private host detail|original-files-|未完|订单号|金额/);
  assert.equal(dispatch.hasActiveOperation, false);
});

for (const [reason, instruction, text, request, purpose, code] of [
  ['查重末行残缺', consent, incomplete, '看看表格有没有问题，有重复就帮我改。', 'duplicates', 'file/conflict'],
  ['未授权查重', consent.replace('查重', '检查记录核对'), csv, '有重复的话再处理，没问题就算了。', 'duplicates', 'permission/denied'],
  ['检查记录不明', consent.replace('查重', '检查记录核对'), csv.replace('金额', '检查记录'), '没有现成记录就跑一次测试，报错再改。', 'records', 'file/conflict'],
  ['报告结论不全', '生成采购表和报告。允许核验本次交付的「采购.csv」和「报告.txt」用于提取结论。', csv,
    '把第二份的结论加到第一份，原件留着。', 'conclusion', 'file/conflict'],
]) test(`签名手机原件${reason}，本轮只说明未核实，不预览或执行`, async t => {
  const f = await handoffPhone(t);
  f.files.push({ name, text });
  if (purpose === 'conclusion') f.files.push({ name: '报告.txt', text: '分析中\n结论：待定' });
  const original = await f.seed(instruction);
  await f.ask('查看本次交付的文件列表');
  const list = f.state().view;
  assert.deepEqual(list.items.map(i => i.label), f.files.map(file => file.name));
  f.store.work.shownView(list);
  const row = await observeTurn(t, f, request);
  const [send] = row.requests.filter(x => x.method === 'bot/turn/send');
  assert.equal(send.args.workContext.viewRef, list.viewRef);
  assert.equal(row.terminal.requestId, send.args.requestId);
  assert.equal(row.terminal.status, 'completed');
  assert.equal(row.answer, f.terminal().text);
  const message = f.active().messages.find(m => m.messageId === f.terminal().assistantMessageId);
  assert.equal(message?.role, 'assistant');
  assert.equal(message.text, row.answer);
  assert.match(row.answer, /尚未核实/);
  assert.doesNotMatch(row.answer, /无需修改|没有发现|已交回|未完|采购|订单号/);
  assert.deepEqual(row.bridge.map(({ method, args, error }) => [method, args.files?.purpose, args.files?.attemptId, error]),
    [['dispatch/inspect', purpose, original.attemptId, code]]);
  assert.equal(row.model, 0);
  assert.deepEqual(row.notices, []);
  assert.deepEqual(row.entries, []);
  assert.deepEqual(row.after.previews, row.before.previews);
  assert.equal(f.store.privateDispatch.getSnapshot().sheet.open, false);
});
