import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  BOT_CAP_DISPATCH_CONFIG, BOT_CAP_DISPATCH_PLAN, BOT_CAP_DSH_DISPATCH,
  botMainThreadId,
} from '@dsh-mobile/protocol';
import { BotLedger } from '../lib/ledger.js';
import { DispatchConfigService } from '../lib/dispatch-config-service.js';
import { createDshDispatchTools } from '../lib/capabilities/dsh-dispatch.js';
import { ActionTools } from '../lib/engine/action-tools.js';

const id = () => `op_${randomBytes(16).toString('base64url')}`;
const [mac, win] = ['1', '2'].map(n => `h_${n.repeat(32)}`);
const botId = 'bot_a', accountId = 'acc_1x29g0LUVdokhBee3LukMw';
const threadId = botMainThreadId(botId, accountId), turnId = 'turn_1';
const topic = { threadId, schemaVersion: 1 };
const delegation = '让 Mac mini 调整官网移动端导航，Windows 同步检查兼容性。等新版可用后跑回归测试，再整理一份测试报告。';
const choice = { provider: 'test', model: 'a', effortMode: 'explicit', reasoningEffort: 'high' };
const authorization = ({ previewId, confirmId, bindingDigest, choice, revision: expectedRevision }) =>
  ({ previewId, confirmId, bindingDigest, choice, expectedRevision });
const args = {
  action: 'create_and_send', hostId: mac, workspaceId: 'site', instruction: '适配移动导航',
  additionalItems: [
    { hostId: win, sessionId: 'windows', instruction: '检查兼容性', dependsOn: [] },
    { hostId: win, workspaceId: 'test', instruction: '回归验证', dependsOn: [1, 2] },
    { hostId: mac, workspaceId: 'report', instruction: '整理报告', dependsOn: [3] },
  ],
};

export function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dispatch-plan-'));
  const session = {
    botId, accountId, nodeId: `bn_${'1'.repeat(32)}`, deviceId: 'dev1', loginSessionId: 's1', registrationId: 'r1',
    bindingId: 'b1', deviceKeyFingerprint: 'key1', loginAbsoluteExpiresAt: 9_000_000, leaseExpiresAt: 1_500_000,
    scope: { threadId, botGrantEpoch: 1, permissions: { dshDispatch: true } },
    authEpoch: { account: 1, node: 1, botGrant: 1, registration: 1 },
    context: { dispatchConfig: true, dispatchPlan: true, dshDispatch: true, negotiatedCaps: [BOT_CAP_DSH_DISPATCH, BOT_CAP_DISPATCH_CONFIG, BOT_CAP_DISPATCH_PLAN] },
  };
  const data = { time: 1_000_000, visible: new Set([mac, win]), opened: [], sent: [], inspected: [], hints: [], states: new Map(), policy: 1 };
  const hosts = [mac, win].map((hostId, i) => ({ hostId, displayName: ['Mac', 'Windows'][i], grantEpoch: 1 }));
  const signal = new AbortController().signal;
  const dsh = {
    supportsDispatchConfig: true, authorizedHosts: () => hosts, canSee: (_, host) => data.visible.has(host),
    switchRevision: () => ({ enabled: true, revision: 1 }),
    async prepare(_, target) {
      return { host: hosts.find(h => target.hostId === h.hostId), workspaceId: target.workspaceId ?? 'client',
        sessionId: target.sessionId, workspaceName: target.workspaceId ?? 'client' };
    },
    async configCatalog(_, { target }) {
      if (data.fail === target.workspaceId) throw Error('offline');
      return { grantEpoch: 1, switchRevision: 1, catalog: {
        catalogRevision: '1'.repeat(64), configRevision: '2'.repeat(64), selected: choice,
        origin: target.mode === 'create' ? 'host_default' : 'session', partial: false, busy: false, expiresAt: data.time + 30_000,
        models: [{ provider: 'test', model: 'a', name: 'A', efforts: ['low', 'high'], defaultEffort: 'high', effortSupport: 'selectable' }],
      } };
    },
    async configOpen(_, { bound }) {
      data.opened.push(bound);
      return { sessionId: `s_${bound.attemptId}`, boundConfigRevision: '3'.repeat(64) };
    },
    async configSend(_, input) {
      data.sent.push(input);
      if (input.text === data.lost) throw Error('receipt lost');
      return { applied: input.bound.choice, revision: 1 };
    },
    async observeSessionTimeline(_, hostId, sessionId) {
      const { bound } = data.sent.find(item => item.sessionId === sessionId && item.bound.target.hostId === hostId);
      const common = { taskId: `task_${bound.attemptId}`, attemptId: bound.attemptId, freshness: 'fresh', truncated: false };
      const completed = data.states.get(bound.attemptId) === 'completed';
      return { ...common, summary: { ...common, sessionId, treeId: `tree_${bound.attemptId}`, observedAt: data.time,
        status: completed ? 'done' : 'active', evidence: { requestId: bound.sendRequestId, runId: `run_${bound.attemptId}`, revision: 6, completed } } };
    },
    async configInspect(_, hostId, route, input) {
      data.inspected.push(input);
      const sent = data.sent.find(item => item.bound.attemptId === input.attemptId);
      assert.equal(sent.bound.target.hostId, hostId);
      assert.equal(sent.bound.sendRequestId, input.sendRequestId);
      const state = data.states.get(input.attemptId);
      return { sessionId: input.sessionId, delivery: 'accepted', verification: 'matched', revision: 5, observedAt: ++data.time,
        runId: `run_${input.attemptId}`, sessionBusy: !state, executionEnded: !!state, turnOutcome: state,
        actual: [{ step: 1, attempt: 1, headerSeq: 1, eventSeq: 2, eventKind: 'assistant/message', choice: sent.bound.choice }] };
    },
  };
  const start = () => {
    const ledger = new BotLedger(join(root, 'db.sqlite'));
    ledger.dispatchConfig.recover(data.time);
    const service = new DispatchConfigService({ ledger, dsh, now: () => ++data.time,
      onDispatchPreview: notice => data.hints.push(notice), admission: { checkRuntimeAccess: s => ({
        allowed: s.leaseExpiresAt > data.time, code: 'auth/expired', policy: { expiresAt: 8_000_000, policyRevision: data.policy },
      }) },
    });
    return { service, ledger };
  };
  let current = start();
  const stop = async () => { await current.service.close(); current.ledger.close(); };
  t.after(async () => { await stop(); rmSync(root, { recursive: true, force: true }); });
  const rpc = (method, input, actor = session) => current.service.rpc(actor, `bot/dispatch/${method}`, { ...topic, ...input }, signal);
  const plan = (input = { turnId }, actor) => rpc('plan', input, actor);
  const control = (view, action, fields = {}, operationId = id(), actor) => rpc('control', {
    turnId, expectedRevision: view.revision, operationId, action, ...fields,
  }, actor);
  const inspect = ({ dispatchId, attemptId }, state) => {
    if (state) data.states.set(attemptId, state);
    return rpc('inspect', { dispatchId, attemptId });
  };
  const issue = async (request = args) => {
    const { tools } = createDshDispatchTools({ service: dsh, session, signal, hosts: data.visible,
      presentDispatchSheet: selected => current.service.presentVerified(session, topic, turnId, `user:${turnId}`, selected, signal),
      onReceipt: assert.fail, consumeApproval: assert.fail });
    const projected = new ActionTools().project(tools, delegation, 'scope', true, undefined, data.visible);
    const result = await projected.tools.bot_dsh_dispatch.beforeApproval(request, {});
    assert.equal(result.proceed, false);
    return result.output;
  };
  const prepare = async (request = args) => {
    const output = await issue(request);
    assert.equal(output.opened, true, JSON.stringify(output));
    assert.equal(data.hints.length, 1);
    assert.equal(data.sent.length + data.opened.length, 0);
    const view = await plan({ previewId: data.hints[0].previewId });
    const previews = await Promise.all(view.items.map(({ previewId }) => rpc('preview', { previewId }).then(v => v.preview)));
    return { view, previews, items: previews.map(authorization) };
  };
  return { session, rpc, plan, prepare, issue, control, inspect, dsh, data,
    locks: () => current.ledger.dispatchConfig.db.prepare('SELECT resource_key FROM dispatch_occupancy').all(),
    get service() { return current.service; }, async restart() { await stop(); current = start(); } };
}

export { args, topic, threadId, turnId, mac, win, accountId, delegation, id, authorization };
