import assert from 'node:assert/strict';
import test from 'node:test';
import * as p from '@dsh-mobile/protocol';
import { mount } from './p5-loop-ui.mjs';
import { privateRecordRows } from '../src/chat/bot-reply-records.ts';
import { buildBotTranscriptRows, botScrubTranscript } from '../src/ui/codex/bot-transcript.ts';
import { PrivateStepStore } from '../src/store/private-steps.ts';

process.env.EXPO_PUBLIC_CETUS_PRIVATE_CHAT_V2 = '1';
const { createTaskHarness, waitFor } = await import('./support/bot-task-harness.mjs');
const { approvalOptions, approvalProgress, pendingApprovalIds, reviewBasis } = await import('../src/chat/private-approval.ts');
const threadId = 'thr_main', turnId = 'turn1', requestId = 'req1';
const source = { threadId, turnId, requestId, sourceMessageId: 'user:turn1', sourceKind: 'user', sourceRevision: 1 };
const messages = [{ messageId: source.sourceMessageId, role: 'user', text: '核对议题', createdAt: 10 },
  { messageId: 'reply1', role: 'assistant', text: '已核对', createdAt: 30 }];
const now = Date.now();
const card = (n, pending = false) => ({ source, turnId, confirmId: `c${n}`, toolCallId: `call${n}`,
  mode: 'live', revision: 1, argsDigest: 'a'.repeat(64), updatedAt: now + n, expiresAt: now + 120000,
  title: '核对议题', target: `议题 #${n}`, risk: '项目成员可见', impact: '查看筛选结果',
  needsSecondCheck: pending, allowTurnGrant: false, decision: pending ? 'pending' : 'approved',
  execution: pending ? 'not_started' : 'succeeded',
  review: { mode: 'smart', hostId: 'Mac1', stage: 'enforce', kind: 'paginate', source: pending ? 'human' : 'ai',
    reviewModelId: 'model-a', reason: pending ? 'timeout' : 'low_risk' } });
const batch = () => Array.from({ length: 20 }, (_, i) => card(i + 1, i === 19));
const operation = cards => ({ source: { ...source, sourceKind: 'assistant', sourceMessageId: 'reply1' },
  operationId: 'op_AAECAwQFBgcICQoLDA0ODw', revision: cards.at(-1).revision, at: 25, label: '操作',
  total: cards.length, truncated: false, steps: cards.map((c, i) => ({ toolCallId: c.toolCallId, label: c.title,
    order: i + 1, state: c.decision === 'pending' ? 'waiting' : c.execution, revision: c.revision })) });
function project(cards, operations = [], stream) {
  const rows = buildBotTranscriptRows({ messageIds: messages.map(m => m.messageId), streaming: !!stream, confirmationIds: ['c20'] });
  return privateRecordRows(rows, new Map(messages.map(m => [m.messageId, m])), threadId, stream, operations, cards, () => undefined);
}
const groups = rows => rows.filter(r => r.kind === 'confirmation');

test('CET-057 19+1 与 20 项使用同一投影行，同号修订去重并只展示一次步骤与审批', () => {
  const items = batch();
  const live = project(items, [], turnId);
  assert.equal(groups(live).length, 1);
  const row = groups(live)[0];
  assert.equal(row.confirmId, 'c20');
  assert.equal(row.approvals.length, 20);
  assert.equal(live.find(r => r.kind === 'streaming').groupedSteps, true);
  assert.equal(botScrubTranscript(live, messages, '').filter(r => r.awaitingConfirmation).length, 1);
  const done = { ...items[19], revision: 2, decision: 'approved', execution: 'succeeded' };
  const history = project([...items, done, items[19]], [operation(items)]);
  assert.equal(groups(history).length, 1);
  assert.equal(groups(history)[0].key, row.key);
  assert.equal(groups(history)[0].approvals.length, 20);
  assert.equal(groups(history)[0].approvals.at(-1), done);
  assert.equal(history.find(r => r.messageId === 'reply1').groupedSteps, true);
  assert.ok(history.findIndex(r => r.messageId === 'reply1') < history.indexOf(groups(history)[0]));
  assert.equal(botScrubTranscript(history, messages, '').some(r => r.awaitingConfirmation), false);
  const standalone = project(items, [{ ...operation(items), source: { ...source, sourceKind: 'operation' } }]);
  assert.equal(groups(standalone).length, 1);
  assert.equal(standalone.find(r => r.kind === 'operation').groupedSteps, true);
});

test('CET-057 不跨话题、回合、请求、空间、上下文或电脑归并，旧单条仍可定位', () => {
  const legacy = { ...card(20, true), review: undefined };
  assert.equal(groups(project([legacy]))[0].key, 'confirm:c20');
  const other = (n, patch) => ({ ...card(n), turnId: patch.turnId ?? turnId, source: { ...source, ...patch } });
  const items = [legacy, card(1), { ...card(2), review: { ...card(2).review, hostId: 'Mac2' } },
    other(3, { turnId: 'turn2' }), other(4, { requestId: 'different' }), other(5, { spaceId: 'different' }),
    other(6, { contextId: 'different' }), other(7, { threadId: 'other' }), { ...card(8), turnId: 'invalid' }];
  const result = groups(project(items));
  assert.equal(result.length, 7);
  assert.equal(new Set(result.map(row => row.key)).size, 7);
  assert.equal(result.filter(r => r.splitHosts).length, 3);
  assert.ok(result.every(row => row.approvals.length === 1));
  const active = { context: { threadId }, connectionState: 'connected', privateCards: [legacy, other(20, { threadId: 'other' })] };
  assert.deepEqual(pendingApprovalIds(active, []), ['c20']);
});

test('CET-057 20 步含 9 次自动和 1 次人工，未审批步骤与不同状态的复核都可回看', () => {
  const all = batch();
  const cards = all.slice(0, 9);
  cards[0] = { ...cards[0], review: { ...cards[0].review, source: 'rule' } };
  cards[1] = { ...cards[1], review: { ...cards[1].review, source: 'trust', mode: 'trust', scopeId: 'task' } };
  cards.push({ ...all[19], decision: 'approved', execution: 'waiting' });
  const { steps } = operation(all);
  const progress = approvalProgress(cards, steps, 20);
  assert.equal(progress.auto, 9);
  assert.equal(progress.human, 1);
  assert.equal(progress.completed, 19);
  assert.equal(progress.calls.length, 20);
  assert.equal(progress.calls[9].step, steps[9]);
  assert.equal(progress.running.confirmId, 'c20');
  assert.match(reviewBasis(cards[0]), /规则审批/);
  assert.match(reviewBasis(cards[1]), /任务授权/);
  const failed = { ...cards[9], execution: 'failed', confirmId: 'retry' };
  const retry = approvalProgress([...cards, failed], steps, 20);
  assert.equal(retry.calls.length, 20);
  assert.equal(retry.calls.at(-1).cards.length, 2);
  assert.equal(retry.issue, '执行失败');
});

// Execute actual TSX hooks, leaving native views as inspectable leaves, as in the chat screen harness.
const nodes = n => Array.isArray(n) ? n.flatMap(nodes) : n?.props ? [n, ...nodes(n.props.children)] : [];
function renderers() {
  let hooks, index;
  function useState(initial) {
    const slot = index++, state = hooks;
    if (!(slot in state)) state[slot] = typeof initial === 'function' ? initial() : initial;
    return [state[slot], next => { state[slot] = typeof next === 'function' ? next(state[slot]) : next; }];
  }
  const react = { memo: fn => fn, useCallback: fn => fn, useMemo: fn => fn(), useSyncExternalStore: (_, read) => read(),
    useState, useRef: current => useState({ current })[0], useEffect: fn => { fn(); }, useLayoutEffect(fn, deps) {
      const before = useState({})[0];
      if (!before.deps || deps.some((d, i) => d !== before.deps[i])) { before.deps = deps; fn(); }
    } };
  const loaded = mount({ variant: true, renderer: {
    configure() {}, react: () => react,
    load(component, modules) {
      const approval = modules['PrivateApproval.tsx'] = component('ui/codex/PrivateApproval');
      return { ...approval, ...component('ui/codex/PrivateApprovalHistory'), ...component('ui/codex/PrivateApprovalLocation') };
    },
  } });
  const state = new Map();
  const render = (fn, props) => {
    if (!state.has(fn)) state.set(fn, []);
    hooks = state.get(fn); index = 0;
    return fn(props);
  };
  return { ...loaded, render, draw: props => nodes(render(loaded.PrivateApprovalHistory, props)) };
}
function fixture(cards) {
  const active = { privateCards: cards, context: { threadId }, connectionState: 'connected', pendingConfirmations: [] };
  const store = { privateSteps: new PrivateStepStore(), getSnapshot: () => ({ active }), subscribe() {} };
  store.privateSteps.restore(operation(cards), cards);
  return { active, store, props: { cards, store, turnId } };
}

test('V3 每笔人工请求在最后一项处理后仍保留原来位置和顺序', () => {
  const { draw, PrivateApprovalCard } = renderers();
  const before = [card(1, true), card(2, true)].map(({ review, ...rest }) => rest);
  const after = before.map((item, i) => ({ ...item, decision: 'declined', execution: 'not_executed', revision: 2, updatedAt: now + 10 - i }));
  const op = operation(before);
  assert.deepEqual(project(before, [op]).map(row => row.key), project(after, [op]).map(row => row.key));
  const { props } = fixture(after);
  assert.deepEqual(draw(props).filter(n => n.type === PrivateApprovalCard).map(n => n.props.confirmId), ['c1', 'c2']);
});

test('CET-057 生产组件逐笔展示多项待办、保留已核实位置、过期与失联时不再提交', () => {
  const { draw, PrivateApprovalCard, PrivateApprovalDetails, render } = renderers();
  const { active, props } = fixture([card(1, true), card(2, true), card(3)]);
  const current = () => draw(props).filter(n => n.type === PrivateApprovalCard).map(n => n.props.confirmId);
  assert.deepEqual(current(), ['c1', 'c2']);
  const fold = () => draw(props).find(n => n.props.accessibilityLabel?.startsWith('相关操作')).props.onPress();
  fold(); assert.deepEqual(current(), []); fold();
  active.privateChecking = ['c2'];
  assert.deepEqual(current(), ['c1', 'c2']);
  active.privateServerOffset = 200000;
  assert.deepEqual(pendingApprovalIds(active, []), []);
  assert.equal(approvalOptions(active, { card: props.cards[0], complete: true, details: [{}] }).canApprove, false);
  active.connectionState = 'offline';
  assert.deepEqual(draw(props), []);
});

test('CET-057 逐项拒绝只提交选中请求，审核范围变化后旧预览立即失效', async () => {
  for (const reject of [true, false]) {
    const { draw, PrivateApprovalCard, PrivateApprovalDetails, render } = renderers();
    const { active, props, store } = fixture([card(1, true), card(2, true)]);
    const writes = [];
    store.loadPrivateCard = async id => ({ card: active.privateCards.find(c => c.confirmId === id),
      details: [{ label: '原操作', value: '筛选议题' }], complete: true });
    store.decidePrivateCard = async (card, decision) => { writes.push([card.confirmId, decision]); return false; };
    const chosen = draw(props).find(n => n.type === PrivateApprovalCard && n.props.confirmId === 'c2');
    const buttons = () => nodes(render(PrivateApprovalCard, chosen.props));
    const inline = buttons().find(n => n.type?.name === 'DecisionControls');
    const choices = () => nodes(render(inline.type, inline.props));
    assert.equal(choices().some(n => n.props.label === '允许'), false);
    if (reject) {
      const deny = choices().find(n => n.props.label === '拒绝').props.onPress;
      await Promise.all([deny(), deny()]);
      assert.deepEqual(writes, [['c2', { approved: false }]]);
      assert.ok(!buttons().some(n => n.type === PrivateApprovalDetails));
      continue;
    }
    choices().find(n => n.props.label === '核对操作').props.onPress();
    const detail = buttons().find(n => n.type === PrivateApprovalDetails);
    render(detail.type, detail.props);
    await Promise.resolve();
    const controls = nodes(render(detail.type, detail.props)).find(n => n.type?.name === 'DecisionControls');
    const actions = () => nodes(render(controls.type, controls.props));
    assert.deepEqual(writes, []);
    const send = actions().find(n => n.props.label === '允许').props.onPress;
    const item = active.privateCards[1];
    active.privateCards = [active.privateCards[0], { ...item, review: { ...item.review, hostId: 'Mac2' } }];
    await send();
    assert.deepEqual(writes, []);
  }
});

test('CET-057 双待办拒绝一项后，异常标明原目标，剩余请求仍可处理', () => {
  const { draw, PrivateApprovalCard, PrivateApprovalDetails, render } = renderers();
  const { props } = fixture([card(19, true), { ...card(20, true), decision: 'declined', execution: 'not_executed' }]);
  const tree = draw(props);
  assert.equal(tree.find(n => n.type === PrivateApprovalCard).props.confirmId, 'c19');
  const done = tree.find(n => n.type === PrivateApprovalCard && n.props.confirmId === 'c20');
  const receipt = () => nodes(render(done.type, done.props));
  receipt().find(n => n.props.accessibilityLabel?.includes('议题 #20，已拒绝')).props.onPress();
  assert.equal(receipt().find(n => n.type === PrivateApprovalDetails).props.confirmId, 'c20');
});

test('CET-057 同卡非首项通知只在指定详情真正可见后确认，不测量邻项', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  const { store, props } = fixture([card(1, true), card(2, true), card(20)]);
  const { render, usePrivateApprovalLocation } = renderers();
  const results = [];
  const options = { store, scope: 'active', threadId, rows: project(props.cards), foreground: true, allowLookup: true,
    navigation: { threadId, confirmId: 'c2', sequence: 1, isCurrent: () => true, finish: value => results.push(value) },
    reading: { gesture: () => 0, capture: () => ({}), scrollToIndex: () => assert.fail('不能定位整组后清读') } };
  render(usePrivateApprovalLocation, options);
  t.mock.timers.tick(110);
  const detail = render(usePrivateApprovalLocation, options).detail;
  assert.equal(detail.confirmId, 'c2');
  assert.deepEqual(results, []);
  detail.onShown();
  assert.deepEqual(results, ['visible']);
});

test('CET-057 审核依据、目标变化、失败、待核实、拒绝有独立标识，自动决定不算执行成功', () => {
  const { draw } = renderers();
  for (const [patch, expected] of [[{ execution: 'failed' }, '执行失败'], [{ execution: 'unknown' }, '执行结果待核实'],
    [{ execution: 'not_executed', reasonCode: 'target_changed' }, '目标已变化'], [{ execution: 'not_executed', decision: 'declined' }, '已拒绝'],
    [{ execution: 'not_executed', decision: 'expired' }, '已过期']]) {
    const { props } = fixture([{ ...card(1), ...patch }]);
    const tree = draw(props);
    assert.ok(tree.some(n => n.props.accessibilityLabel?.includes(expected)));
    assert.equal(tree.some(n => n.type === 'CheckIcon'), false);
  }
  assert.match(reviewBasis(card(1, true)), /人工确认.*审核超时/);
  assert.match(reviewBasis(card(1)), /智能审批.*低风险/);
  assert.match(reviewBasis({ review: { source: 'human', reason: 'low_risk', stage: 'shadow' } }), /未自动放行/);
});

test('CET-057 本地签名连接和真实聊天列表恢复 19+1，再折叠为 20 步，可回看任意一项，无写入重放', async t => {
  const cards = batch();
  const h = await createTaskHarness(t, {
    caps: [p.BOT_CAP_CORE, p.BOT_CAP_THREADS, p.BOT_CAP_PRIVATE_RECORDS, p.BOT_CAP_PRIVATE_APPROVAL, p.BOT_CAP_COMPUTER, p.BOT_CAP_AUTO_REVIEW],
    markers: { threadsSummary: { activeThreadId: threadId, totalCount: 2 }, privateRecords: true, privateApproval: true, autoReview: 'enforce',
      computer: { enabled: true, daemonOnline: true, displayReady: true, screenLocked: false, tccReady: true, execEnabled: true,
        controlMode: 'idle', display: { width: 1280, height: 800 } } }, history: () => messages,
  });
  h.setHandler(({ method, args }, reply) => {
    if (method !== 'bot/private/records') return false;
    const pending = args.filter === 'pending';
    reply({ schemaVersion: 1, cards: pending ? cards.filter(c => c.decision === 'pending') : cards,
      operations: pending ? [] : [operation(cards)], tasks: [], snapshotRevision: cards[19].revision, serverTime: Date.now() });
    return true;
  });
  const active = () => h.store.getSnapshot().active;
  await h.store.openBot(h.nodeId, h.botId);
  await waitFor(() => active()?.privateCards?.length === 20);
  const screen = mount({ ...h, active, variant: true });
  const groupProps = () => {
    const { data, renderItem } = screen.get('FlatList').props;
    assert.equal(groups(data).length, 1);
    const rendered = data.flatMap((item, index) => nodes(renderItem({ item, index })));
    const summaries = rendered.filter(n => n.type === 'PrivateApprovalHistory');
    assert.equal(summaries.length, 1);
    assert.equal(rendered.some(n => n.type === 'PrivateSteps' || n.type === 'BotConfirmationCard'), false);
    assert.equal(rendered.find(n => n.type === 'BotReplyGroup').props.steps, false);
    return summaries[0].props;
  };
  const { draw, PrivateApprovalCard, PrivateApprovalDetails } = renderers();
  assert.equal(draw(groupProps()).find(n => n.type === PrivateApprovalCard).props.confirmId, 'c20');
  h.dropSockets();
  await waitFor(() => active().connectionState === 'offline');
  assert.equal(groups(screen.get('FlatList').props.data).length, 0);
  await h.store.reconnectActive();
  await h.store.refreshPrivateRecords();
  assert.equal(groupProps().cards.length, 20);
  cards[19] = { ...cards[19], decision: 'approved', execution: 'succeeded', revision: 2 };
  await h.store.refreshPrivateRecords();
  const props = groupProps();
  const summary = draw(props).filter(n => n.type === 'Pressable');
  assert.equal(summary.length, 1);
  assert.match(summary[0].props.accessibilityLabel, /20 步 · 自动批准 19 次 · 人工 1 次/);
  summary[0].props.onPress();
  const records = draw(props).filter(n => n.type?.name === 'RecordRow');
  assert.equal(records.length, 20);
  records[12].props.open();
  assert.equal(draw(props).find(n => n.type === PrivateApprovalDetails).props.confirmId, 'c13');
  assert.ok(!h.rpcCalls.some(c => c.method === 'bot/private/decide' || c.method === 'bot/confirm/respond'));
});

test('CET-075 审批详情和历史行按原始回执呈现方式与结果，保留归因但不显示专用模型标识', async () => {
  const key = `local-review/lr_${'a'.repeat(32)}`;
  for (const [patch, label] of [[{ route: 'node', reviewModelId: key }, /跟随节点默认（本地独立审核）/],
    [{ route: 'selected' }, /指定已授权模型/], [{ route: 'current' }, /复用当前 Bot 模型/], [{}, /智能审批/]]) {
    const { render, draw, PrivateApprovalDetails } = renderers();
    const receipt = { ...card(1), execution: 'unknown', review: { ...card(1).review, ...patch } };
    const { store, props } = fixture([receipt]);
    store.loadPrivateCard = async () => ({ card: receipt, details: [], complete: true });
    draw(props).find(n => n.props.accessibilityLabel?.startsWith('操作记录')).props.onPress();
    const row = draw(props).find(n => n.type?.name === 'RecordRow');
    const status = render(row.type, row.props).props.accessibilityLabel;
    assert.match(status, label);
    assert.match(status, /已自动批准.*执行结果待核实.*低风险/);
    assert.doesNotMatch(status, /lr_|执行成功/);
    if (!patch.route) assert.doesNotMatch(status, /跟随节点|指定已授权|复用当前/);
    const detail = () => nodes(render(PrivateApprovalDetails, { store, confirmId: receipt.confirmId, onClose() {} }));
    detail(); await Promise.resolve();
    const fields = detail();
    const summary = fields.find(n => n.type?.name === 'Summary');
    const displayed = [...fields, ...nodes(render(summary.type, summary.props))].filter(n => n.type === 'Text')
      .map(n => [n.props.children].flat().join('')).join('\n');
    assert.match(displayed, label);
    assert.doesNotMatch(displayed, /lr_|local-review/);
    if (patch.route === 'node') assert.equal(receipt.review.reviewModelId, key);
    else assert.match(displayed, /审核模型 · model-a/);
  }
  assert.match(reviewBasis({ review: { ...card(1, true).review, route: 'node', reviewModelId: key } }), /转人工确认.*本地独立审核.*审核超时/);
  assert.match(reviewBasis({ review: { ...card(1, true).review, route: 'node', stage: 'shadow', reason: 'low_risk', suggestion: 'allow' } }), /建议允许，未自动放行/);
  const projected = approvalProgress([{ ...card(1), review: undefined }], [], 1);
  assert.equal(projected.completed, 1);
  assert.equal(projected.auto, 0);
  assert.equal(projected.human, 0);
});
