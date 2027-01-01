import { botDshTimelineConnectionScopeDigest, botDshTimelineScopeDigest, platformCanonicalJson } from '@dsh-mobile/protocol';
import { Bridge } from '../../src/bridge.ts';
import { configOwnerKey, configRpcId } from '../../src/dispatch-config.ts';
import { dispatchRpcId } from '../../src/dispatch-observation.ts';
import { sha256Hex } from '../../src/platform-http.ts';

// Only host services and the authenticated host lease are substituted. Bridge verifies the event trail.
export function timelineHost(binding, now) {
  const authEpoch = { account: 1, host: 2, membership: 3, node: 4 };
  const scope = { ...binding, authorize() {}, timelineAuthEpoch: authEpoch, timelinePolicyRevision: binding.policyRevision,
    timelineLeaseId: 'lease', timelineScope: botDshTimelineConnectionScopeDigest(authEpoch,
      botDshTimelineScopeDigest({ ...binding, leaseId: 'lease', authEpoch }, sha256Hex), sha256Hex) };
  const events = [];
  const add = (type, data, extra) => events.push({ type, data, seq: events.length, time: now ?? 100 + events.length, ...extra });
  const agent = { status: 'running', session: { id: binding.sessionId, get seq() { return events.length; }, snapshotEvents: () => events.slice() } };
  const state = { view: { trees: [], activeTreeId: 'tree', error: null }, calls: [] };
  const services = { workspaceRegistry: { resolveBySession: () => ({ id: binding.workspaceId }) },
    timeline: { available: () => true, stateOf: () => state } };
  const bridge = new Bridge({ get: key => services[key], sessionController: {
    list: async () => ({ items: [{ sessionId: binding.sessionId }] }), resolveAgent: async () => ({ agent }),
  } }, {}, { timelineBindingVerifier: () => true });
  bridge.sessions = {};
  const rpc = async (method, args) => (await bridge.handleBotDshRequest(scope, { t: 'req', id: 'query', method,
    args: { schemaVersion: 1, ...args } })).value;
  const locate = () => rpc('session/timeline/locate', { binding });
  const summary = () => rpc('session/timeline/summary', { binding: { ...binding, treeId: 'tree' },
    taskId: 'task', attemptId: 'attempt', sourceRef: 'session/timeline/summary' });
  function start(turn, requestId, legacy = false, text = '原始指令') {
    const owner = configOwnerKey(scope, { payload: { botId: binding.botId, route: 'ordinary' } });
    const rpcId = legacy ? dispatchRpcId(scope, requestId) : configRpcId(owner, 'ordinary', requestId);
    const message = { id: `msg${turn}`, source: { kind: 'user', rpcId }, role: 'user', content: [{ type: 'text', text }] };
    const runId = sha256Hex(platformCanonicalJson([rpcId, message.id, events.length]));
    add('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] });
    add('turn/start', { turn });
    add('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] });
    add('user/message', structuredClone(message));
    return runId;
  }
  function change(turn, units, title = '核对资料') {
    const callId = `call${turn}_${events.length}`, status = units === 10 ? 'done' : 'active';
    const tree = { id: 'tree', title: '计划', createdAt: 1, description: '', tasks: [{ id: 'leaf', parent: null, title,
      status, note: '结果', details: '内容', priority: null, done: [units, 10], description: '', timeShare: 1, createdAt: 1, updatedAt: 2 }] };
    const receipt = { version: 1, tree: 'tree', before: state.calls.at(-1)?.receipt.after ?? 0.2, after: units / 10, total: 1, tasks: [{ id: 'leaf', status, title }] };
    const source = events.length;
    add('tool/call', { turn, step: 1, callId, name: 'timeline_tasks' });
    add('plugin:timeline/tree', { version: 1, sessionId: binding.sessionId, callId, tree, receipt }, { ignorable: true });
    add('tool/result', { turn, step: 1, message: { role: 'tool', toolCallId: callId, source: { kind: 'tool', callId } } }, { sourceEventSeqs: [source] });
    state.view.trees = [structuredClone(tree)];
    state.calls.push({ id: callId, tree: 'tree', receipt: structuredClone(receipt) });
  }
  const end = (turn, kind = 'completed') => add('turn/end', { turn, reason: { kind } });
  return { events, state, start, change, end, locate, summary, rpc };
}
