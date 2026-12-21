import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BOT_CAP_DSH_DISPATCH, BOT_CAP_PERSONAL } from '@dsh-mobile/protocol';
import { BotDshDispatch } from '../lib/dsh-dispatch.js';
import { setup, toolOutputs } from './p2-engine-fixture.mjs';
import { IDS } from './p7-fixture.mjs';

const hostId = `h_${'a'.repeat(32)}`, workspaceId = 'w1', sessionId = 'home01', sessionName = '首页';
const resolver = 'bot_resolve_execution_target', instruction = '修复首页';
const cases = [
  ['改派 Mac mini', 'Cetus'],
  ['请 Mac mini 来改', 'Cetus'],
  ['版本为「2.0」', 'Cetus 1.0'],
  ['版本号为“2.0”', 'Cetus 1.0'],
  ['版本为「2.0」，使用会话「首页」', 'Cetus 1.0'],
  ['改派给 Mac mini', 'Cetus'],
  ['发到 Mac mini 上执行', 'Cetus'],
  ['版本号为2.0', 'Cetus 1.0'],
  ['改派 Mac mini', 'Cetus', true, 'Mac mini'],
  ['版本为「2.0」', 'Cetus 2.0', true],
  ['版本号为1.0', 'Cetus 1.0', true],
  ['版本为「1.0」，使用会话「首页」', 'Cetus 1.0', true],
];
const wireCases = [cases[0], cases[2], cases[5], ['版本为2.0', 'Cetus 1.0'], ['版本为「1.0」', 'Cetus 1.0', true]];

async function run(t, flags, [suffix, workspaceName, match = false, hostName = 'Office']) {
  const { dynamic, aggregate, personal, wire } = flags;
  const text = `帮我修复 Cetus 首页，${suffix}`;
  const host = { hostId, displayName: hostName, online: true, grantEpoch: 1, tailnetEndpoint: 'offline.invalid', tlsSpkiSha256B64: 'synthetic' };
  const workspace = { workspaceId, title: workspaceName, path: '/fixture/w1' };
  const session = { workspaceId, sessionId, title: sessionName, running: false };
  const permissions = { dshDispatch: true };
  const service = new BotDshDispatch({
    ledger: { getDshDispatchSettings: () => ({ enabled: true, revision: 1 }) },
    admission: { checkRuntimeAccess: () => ({ allowed: true }), getAccountPolicy: () => ({ status: 'enabled', permissions, dshHosts: [host] }) },
  });
  const reads = [], writes = [];
  const control = args => {
    if (args.action === 'discover') { reads.push('discover'); return { personal: true }; }
    writes.push(args);
    throw new Error(args.action);
  };
  service.withHost = async (_, target, revision, signal, invoke) => {
    reads.push('connect');
    return invoke({ request: async (method, args) => {
      if (method === 'personal/control') return control(args);
      if (method === 'session/send') {
        writes.push({ action: method, hostId: target.hostId, ...args });
        return { accepted: true };
      }
      reads.push(method);
      if (method === 'workspace/list') return { items: [workspace] };
      if (method === 'session/list/page') return { items: [session], hasMore: false };
      if (method === 'pending/snapshot') return { items: [] };
      writes.push({ action: method, ...args });
      throw new Error(method);
    } });
  };
  if (!wire) {
    service.read = async (_, args) => {
      reads.push(args.action);
      if (args.action === 'list_hosts') return { hosts: [host] };
      if (args.action === 'list_workspaces') return { workspaces: [workspace] };
      if (args.action === 'list_sessions') return { sessions: [{ ...session, status: 'idle' }], hasMore: false };
      throw new Error(args.action);
    };
    service.personal = async (_, id, args) => control(args);
    service.prepare = async () => ({ host, switchRevision: 1, workspaceId, workspaceName, sessionId, sessionName });
    service.execute = async (_, args, target, signal, consume) => {
      consume();
      writes.push(args);
      return { hostId, hostName, workspaceName, sessionId };
    };
  }
  const dshSession = { accountId: IDS.accountId, botId: IDS.botId, nodeId: 'bn_0123456789abcdef0123456789abcdef',
    scope: { permissions, personalDefinitionRevision: 1 }, context: { dshDispatch: true, personal,
      negotiatedCaps: personal ? [BOT_CAP_DSH_DISPATCH, BOT_CAP_PERSONAL] : [BOT_CAP_DSH_DISPATCH] } };
  const { f, model, scope, turn } = await setup(t, { spaces: false, p2: { dynamic },
    engineOptions: { executionTargets: aggregate, dshDispatch: service }, scopeOptions: { permissions },
    turnOptions: { dshSession, assertAccess() {} } });
  f.ledger.personal.request = async (_, args) => {
    writes.push(args);
    return { paused: false, items: [{ id: args.id, state: 'queued' }] };
  };
  const threadId = f.ledger.threads.createThread(IDS.botId, IDS.accountId, '改派核对').threadId;
  const tool = personal ? 'bot_dsh_personal' : 'bot_dsh_dispatch';
  const write = target => [[tool, personal ? { action: 'route', ...target } : { action: 'send_to_session', instruction, ...target }]];
  const steps = aggregate ? [[[resolver, { intent: instruction }]]] : [
    [['bot_dsh_read', { action: 'list_hosts' }]],
    ...(personal ? [[[tool, { action: 'inspect', hostId }]], [[tool, { action: 'sessions', hostId, workspaceId }]]] : []),
    write({ hostId, sessionId, ...(personal && { workspaceId, choice: 'only_match' }) }),
  ];
  const stream = model.doStream;
  let resolution, selected;
  model.doStream = async options => {
    const last = toolOutputs(options.prompt).at(-1);
    if (aggregate && last?.candidates && !resolution) {
      resolution = last;
      if (last.complete && !last.requiresClarification && last.candidates.length) {
        selected = last.candidates[0];
        model.steps = [write({ targetRef: selected.targetRef })];
      }
    }
    return stream(options);
  };
  const previewTarget = ({ argsPreview: p }) => [p.hostId, p.hostName, p.workspaceName, p.sessionId, p.sessionName];
  const { calls, confirmations, terminal } = await turn(threadId, text, { steps, async onApproval({ confirmation }, engine) {
    assert.deepEqual(writes, []);
    if (match && !personal) {
      assert.deepEqual(previewTarget(confirmation), [hostId, hostName, workspaceName, sessionId, sessionName]);
      return; // The fixture approves the original card through respondConfirmation.
    }
    const { turnId, confirmId, toolCallId, argsDigest } = confirmation;
    await engine.respondConfirmation({ scope: scope(threadId), turnId, confirmId, toolCallId, argsDigest, decision: { approved: false } });
    return true;
  } });
  t.diagnostic(JSON.stringify({ ...flags, suffix, hostName, workspaceName, match, requests: calls.length, reads: reads.length,
    auto: Number(!!selected), candidate: selected && [selected.host, selected.project, selected.session],
    previews: confirmations.map(previewTarget), writes: writes.map(w => [w.action, w.hostId, w.sessionId]),
    retries: Math.max(0, writes.length - 1) }));
  assert.equal(calls[0].tools.includes(resolver), aggregate);
  assert.ok(calls[0].tools.includes(tool));
  assert.ok(reads.includes(wire ? 'connect' : 'list_hosts'));
  // Direction A: standard approval-gated dispatch (non-aggregate, non-personal) relies on live
  // prepare + explicit human approval card rather than regex pre-blocking; rejected cards never write.
  assert.equal(confirmations.length, !personal && (match || !aggregate) ? 1 : 0);
  assert.equal(writes.length, Number(match));
  if (aggregate) {
    assert.equal(resolution?.requiresClarification, !match);
    if (match) assert.deepEqual([selected.host, selected.project, selected.session], [hostName, workspaceName, sessionName]);
    else assert.deepEqual(resolution.candidates, []);
  }
  if (!match) return;
  const [sent] = writes;
  assert.deepEqual([sent.hostId, sent.sessionId], [hostId, sessionId]);
  if (personal) {
    assert.deepEqual([sent.action, sent.text], ['enqueue', text]);
  } else {
    if (wire) assert.deepEqual([sent.action, sent.content], ['session/send', [{ type: 'text', text: instruction }]]);
    else assert.deepEqual([sent.action, sent.instruction], ['send_to_session', instruction]);
  }
  assert.deepEqual(terminal.dshDispatches, [{ hostId, hostName, workspaceName, sessionId }]);
}

for (const wire of [false, true]) for (const dynamic of wire ? [true] : [false, true]) {
  for (const aggregate of [false, true]) for (const personal of [false, true]) {
    const flags = { wire, dynamic, aggregate, personal };
    for (const row of wire ? wireCases : cases) {
      test(`B12 ${wire ? '本地传输' : '引擎'} 动态=${dynamic} 聚合=${aggregate} 个人=${personal} ${row[0]} @ ${row[3] ?? 'Office'} ${row[1]}`,
        t => run(t, flags, row));
    }
  }
}
