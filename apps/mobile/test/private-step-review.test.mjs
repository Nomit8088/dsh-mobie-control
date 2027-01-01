import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import * as p from '@dsh-mobile/protocol';
import { mount } from './p5-loop-ui.mjs';

process.env.EXPO_PUBLIC_CETUS_PRIVATE_CHAT_V2 = '1';
const { createTaskHarness, waitFor, HOST_1 } = await import('./support/bot-task-harness.mjs');
const threadId = 'thr_main', turnId = 't1', requestId = 'r1', intentId = 'intent_abc';
const source = { threadId, turnId, requestId, sourceMessageId: 'm1', sourceKind: 'user', sourceRevision: 1 };
const operation = { operationId: 'op_AAECAwQFBgcICQoLDA0ODw', source, revision: 2, at: Date.now(), label: '步骤', total: 1, truncated: false,
  steps: [{ toolCallId: 'search', label: '网页搜索', order: 1, revision: 1, state: 'running' }] };
const failed = { ...operation, source: { ...source, turnId: 'previous', sourceMessageId: 'history' },
  steps: [{ ...operation.steps[0], toolCallId: 'previous-step', state: 'failed', retryable: true }] };

async function open(t, operations = [], cards) {
  const h = await createTaskHarness(t, {
    caps: [p.BOT_CAP_CORE, p.BOT_CAP_THREADS, p.BOT_CAP_PRIVATE_RECORDS, ...(cards ? [p.BOT_CAP_PRIVATE_APPROVAL] : []), p.BOT_CAP_PERSONAL, p.BOT_CAP_DSH_DISPATCH, p.BOT_CAP_ROUTE_OPTIONS, p.BOT_CAP_COMPUTER],
    markers: { threadsSummary: { activeThreadId: threadId, totalCount: 2 }, privateRecords: true, ...(cards && { privateApproval: true }), personal: true, dshDispatch: true, routeOptions: true,
      computer: { enabled: true, daemonOnline: true, displayReady: true, screenLocked: false, tccReady: true, execEnabled: true,
        controlMode: 'idle', display: { width: 1280, height: 800 } } },
    history: () => [{ messageId: 'history', role: 'assistant', text: '历史回复', createdAt: 1000 },
      { messageId: `user:${turnId}`, role: 'user', text: '开发项目', createdAt: 2000 }],
  });
  const { store } = h, active = () => store.getSnapshot().active;
  const expiresAt = Date.now() + 60000;
  h.setHandler(({ method, args }, reply, fail) => {
    if (method === 'bot/private/records') {
      if (h.denied) fail('permission/denied', '失权');
      else reply({ schemaVersion: 1, snapshotRevision: 2, serverTime: Date.now(), tasks: [],
        cards: args.filter === 'pending' ? cards.filter(c => c.decision === 'pending') : cards ?? [],
        operations: args.filter === 'pending' ? [] : operations });
    } else if (method === 'bot/private/card') reply({ schemaVersion: 1, card: cards.find(c => c.confirmId === args.confirmId), complete: false, details: [] });
    else if (method === 'bot/turn/subscribe') reply({ active: true, gap: false, lastSeq: 2, pendingConfirmations: [] });
    else if (method === 'bot/dsh/connection') reply({ botEnabled: true, hosts: [{ hostId: HOST_1, displayName: '甲', displayAlias: null, online: true }] });
    else if (method === 'bot/route/current') reply({ intentId, revision: 1, expiresAt });
    else if (method === 'bot/route/list') reply({ revision: 1, expiresAt, complete: true,
      options: [{ optionId: 'opt_a', mode: 'new', hostLabel: '甲', workspaceLabel: '项目', available: true }] });
    else return false;
    return true;
  });
  await store.openBot(h.nodeId, h.botId);
  await waitFor(() => active()?.privateCards && active().threads.length === 2);
  const push = frame => [...h.activeSockets].at(-1).send(JSON.stringify({ threadId, turnId, ...frame }));
  const progress = (seq, phase, toolCallId = 'search', toolName = 'bot_web_search') =>
    push({ t: 'bot/tool/progress', seq, phase, toolCallId, toolName, at: Date.now() });
  push({ t: 'bot/turn/started', seq: 1, requestId, startedAt: Date.now(), model: 'deepseek-chat' });
  if (!cards) progress(2, 'progress');
  const group = () => store.privateSteps.get(turnId);
  await waitFor(() => cards ? active().streaming : group());
  return Object.assign(h, { active, group, progress, push, operations });
}

test('R7 同一授权重连续订后没有新帧也恢复当前步骤与手动展开，失权和换登录清除', async t => {
  const h = await open(t);
  h.store.privateSteps.toggle(turnId);
  h.operations.push(operation);
  h.dropSockets();
  await waitFor(() => h.active().connectionState === 'offline');
  assert.equal(h.group(), undefined);
  await h.store.reconnectActive();
  await h.store.refreshPrivateRecords();
  assert.equal(h.rpcCalls.find(c => c.method === 'bot/turn/subscribe').args.afterSeq, 2);
  assert.equal(h.active().streaming.turnId, turnId);
  assert.equal(h.group()?.steps[0].state, 'running');
  assert.equal(h.group().expanded, true);
  h.denied = true;
  await h.store.refreshPrivateRecords();
  assert.equal(h.group(), undefined);
  h.denied = false;
  await h.store.refreshPrivateRecords();
  assert.ok(!h.group().expanded);
  h.store.privateSteps.toggle(turnId);
  h.replaceLogin();
  h.store.syncSession();
  assert.equal(h.group(), undefined);
});

test('R7 读回补齐缺失步骤，旧快照和乱序帧不能覆盖新进度或终态', async t => {
  const h = await open(t);
  h.store.privateSteps.toggle(turnId);
  await h.store.reconnectActive();
  h.progress(5, 'completed');
  h.progress(4, 'started');
  h.progress(6, 'progress', 'later');
  await waitFor(() => h.group()?.steps.length === 2);
  h.operations.push({ ...operation, total: 2, steps: [...operation.steps, { ...operation.steps[0], order: 2, toolCallId: 'missing' }] });
  await h.store.refreshPrivateRecords();
  const states = () => Object.fromEntries(h.group().steps.map(s => [s.toolCallId, s.state]));
  assert.deepEqual(states(), { search: 'succeeded', missing: 'running', later: 'running' });
  h.push({ t: 'bot/turn/terminal', seq: 7, status: 'cancelled', requestId, finishedAt: Date.now(), text: '已停止' });
  await waitFor(() => !h.active().streaming);
  await h.store.refreshPrivateRecords();
  assert.deepEqual(states(), { search: 'succeeded', missing: 'stopped', later: 'stopped' });
  assert.equal(h.group().expanded, true);
});

test('R7 同号话题和回合在授权代次变更后重新折叠', async t => {
  const h = await open(t, [operation]);
  h.store.privateSteps.toggle(turnId);
  assert.equal(h.group().expanded, true);
  h.setGrantEpoch(4);
  await h.store.reconnectActive();
  await h.store.refreshPrivateRecords();
  assert.equal(h.active().context.authEpoch.botGrant, 4);
  assert.equal(h.group().expanded, false);
});

function stepButtons(h, id, inline = false) {
  const { PrivateSteps } = mount({ ...h, variant: true, renderer: {
    configure(m) {
      const { jsx } = m['react/jsx-runtime'];
      const render = (type, props) => typeof type === 'function' ? type(props) : jsx(type, props);
      m['react/jsx-runtime'] = { jsx: render, jsxs: render };
    },
    react: () => ({ memo: fn => fn, useCallback: fn => fn, useSyncExternalStore: (_, read) => read() }),
    load: component => component('ui/codex/PrivateSteps'),
  } });
  const buttons = n => Array.isArray(n) ? n.flatMap(buttons) : !n?.props ? [] :
    n.type === 'Pressable' ? [n.props] : buttons(n.props.children);
  return () => buttons(PrivateSteps({ store: h.store, turnId: id, inline }));
}

test('B05 停止请求只说明请求已处理，重连兼容旧步骤，取消和待审批均不声称会话已停', async t => {
  const h = await open(t, [], []);
  const draw = stepButtons(h, turnId);
  h.progress(2, 'awaiting_confirmation', 'stop', 'bot_dsh_stop');
  await waitFor(() => h.group()?.steps[0]?.state === 'waiting');
  assert.match(draw()[0].accessibilityLabel, /提交会话停止请求.*等待确认/);
  h.progress(3, 'completed', 'stop', 'bot_dsh_stop');
  await waitFor(() => h.group()?.steps[0]?.state === 'succeeded');
  assert.match(draw()[0].accessibilityLabel, /请求已处理，是否停止待核实/);
  const step = { ...operation.steps[0], toolCallId: 'stop', label: '停止电脑任务', state: 'succeeded' };
  h.operations.push({ ...operation, steps: [step] });
  h.dropSockets();
  await waitFor(() => h.active().connectionState === 'offline');
  await h.store.reconnectActive();
  await h.store.refreshPrivateRecords();
  assert.equal(h.group().steps[0].label, '提交会话停止请求');
  assert.match(draw()[0].accessibilityLabel, /请求已处理，是否停止待核实/);
  for (const [state, expected] of [['waiting', /等待确认/], ['failed', /失败/], ['stopped', /请求已取消或被拒绝/], ['unknown', /待核实/]]) {
    h.operations[0] = { ...operation, revision: h.operations[0].revision + 1, steps: [{ ...step, toolCallId: `stop_${state}`, state }] };
    await h.store.refreshPrivateRecords();
    assert.match(draw()[0].accessibilityLabel, expected);
    assert.doesNotMatch(draw()[0].accessibilityLabel, /已停止|停止电脑任务/);
  }
  const other = { ...step, label: '停止电脑任务说明', state: 'failed' };
  h.operations[0] = { ...operation, revision: 99, steps: [other] };
  await h.store.refreshPrivateRecords();
  assert.equal(h.group().steps[0].label, other.label);
});

test('B04 打开派发配置卡后实时步骤保留等待确认', async t => {
  const h = await open(t, [], []);
  h.push({ t: 'bot/tool/progress', seq: 2, toolCallId: 'dispatch', toolName: 'bot_dsh_dispatch', phase: 'completed',
    summary: '已准备派发配置，等待确认', at: Date.now() });
  await waitFor(() => h.group()?.steps[0]?.state === 'succeeded');
  assert.match(stepButtons(h, turnId)()[0].accessibilityLabel, /^已准备派发配置，等待确认/);
});

test('H15 旧实时发现只推进序号，原题真实步骤可查，重连的通用标签不推定业务完成', async t => {
  const h = await open(t, [], []);
  const draw = stepButtons(h, turnId);
  const inline = stepButtons(h, turnId, true);
  assert.deepEqual(draw(), []);
  const steps = [];
  for (const [toolName, label] of [['bot_discover_capabilities', '调用工具'], ['bot_google_workspace', '查询 Google 应用']]) {
    const order = steps.length + 1, toolCallId = `call_${order}_0`;
    h.progress(order * 2, 'started', toolCallId, toolName);
    h.progress(order * 2 + 1, 'completed', toolCallId, toolName);
    steps.push({ toolCallId, label, order, revision: 2, state: 'succeeded' });
    await waitFor(() => h.store.turnProgress.get(turnId)?.seq === order * 2 + 1);
    assert.deepEqual(inline(), []);
    if (order === 1) assert.equal(h.group(), undefined);
    else assert.deepEqual(h.group().steps.map(s => s.toolCallId), [toolCallId]);
  }
  h.operations.push({ ...operation, total: 2, steps });
  h.dropSockets();
  await waitFor(() => h.active().connectionState === 'offline');
  await h.store.reconnectActive();
  await h.store.refreshPrivateRecords();
  assert.deepEqual(inline(), []);
  assert.equal(draw()[0].accessibilityLabel, '操作记录');
  assert.deepEqual(h.group().steps.map(s => s.toolCallId), steps.map(s => s.toolCallId));
});

const approval = (toolCallId, execution = 'running') => ({
  confirmId: `cf_${toolCallId}`, toolCallId, turnId, source, argsDigest: 'a'.repeat(64), mode: 'live',
  title: '审批', target: '文件', impact: '下载', risk: '低', needsSecondCheck: true, allowTurnGrant: false,
  expiresAt: Date.now() + 60000, updatedAt: Date.now(), decision: execution === 'not_started' ? 'pending' : 'approved', execution, revision: 3,
});
const download = { ...operation.steps[0], toolCallId: 'download', label: '下载文件' };
const downloading = { ...operation, steps: [download] };

for (const first of ['等待帧', '运行快照']) test(`R7 ${first}先到，审批关闭和运行凭证同步原步骤及汇总，重连保留展开`, async t => {
  const card = approval('download');
  const cards = first === '等待帧' ? [] : [card];
  const h = await open(t, cards.length ? [downloading] : [], cards);
  const draw = stepButtons(h, turnId);
  const toolName = 'bot_browser_download';
  const { turnId: turn, confirmId, toolCallId, argsDigest, expiresAt } = card;
  h.progress(2, 'awaiting_confirmation', toolCallId, toolName);
  h.push({ t: 'bot/confirm/request', seq: 3, confirmation: { turnId: turn, confirmId, toolCallId, argsDigest, toolName,
    argsPreview: {}, title: '下载', summary: download.label, expiresAt, createdAt: Date.now() } });
  await waitFor(() => h.active().pendingConfirmations.length === 1);
  if (!cards.length) assert.match(draw()[0].accessibilityLabel, /等待确认/);
  draw()[0].onPress();
  h.push({ t: 'bot/confirm/closed', seq: 4, confirmId, reason: 'approved', at: Date.now() });
  await waitFor(() => !h.active().pendingConfirmations.length);
  if (!cards.length) {
    assert.equal(h.group().steps[0].state, 'waiting');
    cards.push(approval('download', 'waiting'));
    h.operations.push({ ...operation, steps: [{ ...download, state: 'waiting' }] });
    await h.store.refreshPrivateRecords();
    assert.equal(h.group().steps[0].state, 'waiting');
    cards[0] = { ...card, revision: 4 };
    h.operations[0] = { ...downloading, revision: 3 };
  }
  await h.store.refreshPrivateRecords();
  assert.equal(h.active().privateCards[0].execution, 'running');
  assert.equal(h.active().privateOperations[0].steps[0].state, 'running');
  const check = () => {
    assert.equal(h.group().steps[0].state, 'running');
    assert.match(draw()[0].accessibilityLabel, /下载文件 · 进行中/);
    assert.equal(draw()[0].accessibilityState.expanded, true);
  };
  check();
  h.dropSockets();
  await waitFor(() => h.active().connectionState === 'offline');
  await h.store.reconnectActive();
  await h.store.refreshPrivateRecords();
  check();
  h.progress(5, 'awaiting_confirmation', toolCallId, toolName);
  h.progress(6, 'completed', toolCallId, toolName);
  await waitFor(() => h.group().steps[0].state === 'succeeded');
  await h.store.refreshPrivateRecords();
  assert.match(draw()[0].accessibilityLabel, /已完成/);
});

test('R7 同回合多卡只推进匹配运行证据的调用，迟到等待帧不回退，其他回合不串用', async t => {
  const cards = [approval('other', 'not_started'),
    { ...approval('download'), confirmId: 'cf_old', turnId: 'old', source: { ...source, turnId: 'old' } }];
  const h = await open(t, [], cards);
  h.progress(2, 'awaiting_confirmation', 'download');
  h.progress(3, 'awaiting_confirmation', 'other');
  await waitFor(() => h.group()?.steps.length === 2);
  const other = h.group().steps[1];
  h.operations.push({ ...operation, total: 2, steps: [download, { ...download, order: 2, state: 'waiting', toolCallId: 'other' }] });
  await h.store.refreshPrivateRecords();
  assert.equal(h.group().steps[0].state, 'waiting');
  cards.push(approval('download'));
  await h.store.refreshPrivateRecords();
  assert.equal(h.group().steps[0].state, 'running');
  const group = h.group();
  h.progress(4, 'awaiting_confirmation', 'download');
  h.progress(5, 'started', 'barrier');
  await waitFor(() => h.group().steps.length === 3);
  assert.equal(h.group().steps[0], group.steps[0]);
  assert.equal(h.group().steps[1], other);
  assert.match(stepButtons(h, turnId)()[0].accessibilityLabel, /等待确认/);
  cards[0] = { ...approval('other'), revision: 4 };
  h.operations[0] = { ...h.operations[0], revision: 3, steps: [download,
    { ...download, order: 2, toolCallId: 'other', label: '下载附件' }] };
  h.progress(6, 'completed', 'barrier');
  await waitFor(() => h.group().steps[2].state === 'succeeded');
  await h.store.refreshPrivateRecords();
  assert.equal(h.group().steps[0], group.steps[0]);
  assert.equal(h.group().steps[1].state, 'running');
  assert.match(stepButtons(h, turnId)()[0].accessibilityLabel, /下载附件 · 进行中/);
});

test('R7 单卡详情晚到也能核实执行，只有批准没有派发不能解除等待', async t => {
  const cards = [];
  const h = await open(t, [], cards);
  h.progress(2, 'awaiting_confirmation', 'download');
  await waitFor(() => h.group()?.steps[0].state === 'waiting');
  h.operations.push(downloading);
  await h.store.refreshPrivateRecords();
  cards.push(approval('download', 'waiting'));
  assert.equal((await h.store.loadPrivateCard('cf_download')).card.execution, 'waiting');
  assert.equal(h.group().steps[0].state, 'waiting');
  cards[0] = { ...cards[0], revision: 4, execution: 'running' };
  assert.equal((await h.store.loadPrivateCard('cf_download')).card.execution, 'running');
  assert.equal(h.group().steps[0].state, 'running');
});

test('R7 当前忙碌时历史重查不可点击且无 RPC，回合结束后恢复', async t => {
  const h = await open(t, [failed]);
  const draw = stepButtons(h, 'previous');
  draw()[0].onPress();
  const retry = draw()[1];
  assert.match(retry.accessibilityLabel, /^重新查询/);
  assert.equal(retry.disabled, true);
  assert.equal(retry.accessibilityState.disabled, true);
  assert.equal(await h.store.retryPrivateRead('previous', h.store.privateSteps.get('previous').steps[0]), false);
  assert.equal(h.rpcCalls.some(c => c.method === 'bot/private/retryRead'), false);
  h.push({ t: 'bot/turn/terminal', seq: 3, status: 'cancelled', requestId, finishedAt: Date.now(), text: '已停止' });
  await waitFor(() => !h.active().streaming);
  assert.equal(draw()[1].disabled, false);
});

test('R7 私聊屏挂载电脑预览和执行目标选择器，焦点不变', async t => {
  const h = await open(t);
  const ui = mount({ ...h, variant: true });
  ui.get('PrivateComposer').props.onFocusChange(true);
  h.progress(3, 'started', 'mac', 'bot_computer_click');
  h.progress(4, 'progress', 'mac', 'bot_computer_click');
  h.progress(5, 'progress', intentId, 'bot_resolve_execution_target');
  await waitFor(() => h.active().routeChoice);
  const { data, renderItem } = ui.get('FlatList').props;
  const index = data.findIndex(row => row.kind === 'streaming');
  const row = renderItem({ item: data[index], index });
  assert.ok(row.props.steps.props.children.some(child => child?.type === 'BotComputerPreviewCard' && child.props.onPress));
  assert.equal(ui.get('BotRouteChoicePanel').props.choice.options[0].optionId, 'opt_a');
  assert.equal(ui.get('PrivateChatHeader').props.signals.composing, true);
});

// An optional external test renderer can be supplied via NODE_PATH. Load its matching React copy.
let renderer;
try { renderer = createRequire(import.meta.url).resolve('react-test-renderer'); }
catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
const renderTest = (title, run) => test(title, { skip: !renderer && 'requires react-test-renderer' }, async t => {
  const require = createRequire(renderer), React = require('react'), Test = require(renderer);
  const { act, createElement: el } = React;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const h = await open(t, [failed]);
  const counts = {}, count = key => { counts[key] = (counts[key] ?? 0) + 1; };
  const speech = { phase: 'idle', availability: 'unavailable' };
  const generation = h.account.currentGeneration();
  const Chat = mount({ ...h, account: { ...h.account, currentGeneration: () => generation }, variant: true, renderer: {
    configure(m) {
      m['react/jsx-runtime'] = require('react/jsx-runtime');
      Object.assign(m['react-native'], { ScrollView: 'ScrollView', FlatList: ({ data, renderItem }) => data.map((item, index) =>
        el(React.Fragment, { key: item.key }, renderItem({ item, index }))),
      useWindowDimensions: () => ({ width: 360, height: 800, fontScale: 1 }) });
      m['react-native'].AppState.addEventListener = () => ({ remove() {} });
      m['react-native'].Keyboard.dismiss = () => count('dismiss');
      m['expo-file-system'] = {};
      m['index.ts'] = m['../../modules/dsh-mobile-native/index.ts'];
      m['picker.ts'] = {};
      m['useLayoutFrame.ts'] = { useKeyboardOpen: () => false };
      m['ChatEffects.tsx'] = { useLiveEdge: () => ({}), ChatReveal: 'Reveal', useComposerHeight: v => v,
        ComposerInput: props => { count('input'); return el('TextInput', props); } };
      m['Motion.tsx'].ScalePressable = 'Pressable';
      m['BotReplyGroup.tsx'] = { BotReplyGroup: props => { if (!props.streaming) count('history'); return props.steps; } };
      m['ChatBubbles.tsx'] = { ChatBubbleRow: () => { count('user'); return null; } };
      m['../../speech/native.ts'] = m['../speech/native.ts'] = { createNativeSpeechInput: () => ({ createSession: () => ({
        subscribe: () => () => {}, getSnapshot: () => speech, cancel() {}, refresh() {}, dispose() {}, setForeground() {}, sync() {},
      }) }) };
    },
    react(path) {
      if (path === 'screens/BotChatScreen') return { ...React, useEffect() {} }; // No screen startup/navigation effects.
      if (!path.endsWith('PrivateSteps')) return React;
      return { ...React, memo: fn => React.memo(props => { count(props.step?.toolCallId ?? props.turnId ?? props.messageId); return fn(props); }) };
    },
    load(component, m) {
      for (const name of ['Composer', 'PrivateComposer', 'PrivateSteps', 'BotTaskPushSettings']) m[name + '.tsx'] = component('ui/codex/' + name);
      return component('screens/BotChatScreen').BotChatScreen;
    },
  } });
  let tree;
  await act(async () => { tree = Test.create(el(Chat, { nodeId: h.nodeId, botId: h.botId })); });
  try {
    const button = pattern => tree.root.findAllByType('Pressable').find(n => pattern.test(n.props.accessibilityLabel));
    await act(async () => { button(/网页搜索/).props.onPress(); });
    assert.equal(button(/搜索公开资料/), undefined);
    await run({ ...h, tree, act, counts, button });
  } finally { await act(async () => tree.unmount()); }
});

renderTest('R7 电脑与选择器真实阶段变化只刷新对应步骤与汇总，输入和历史不重绘', async h => {
  const { tree, counts, act } = h;
  const input = () => tree.root.findByType('TextInput');
  const first = input();
  assert.equal(h.button(/^重新查询/).props.disabled, true);
  await act(async () => { first.props.onFocus(); first.props.onChangeText('保留草稿'); });
  assert.equal(first.props.value, '保留草稿');
  assert.ok(counts.history && counts['previous-step'] && counts.input);
  assert.equal(counts.search, undefined);
  const before = { ...counts };
  let seq = 2;
  for (const [id, name] of [['mac', 'bot_computer_click'], [intentId, 'bot_resolve_execution_target']]) {
    for (const [phase, state] of [['started', 'preparing'], ['progress', 'running'], ['completed', 'succeeded']]) {
      await act(async () => {
        h.progress(++seq, phase, id, name);
        await waitFor(() => h.group().steps.some(s => s.toolCallId === id && s.state === state));
        if (id === intentId && phase === 'progress') await waitFor(() => h.active().routeChoice);
      });
      assert.equal(input(), first);
      assert.equal(tree.root.findByType('PrivateChatHeader').props.signals.composing, true);
      assert.equal(input().props.value, '保留草稿');
      assert.equal(input().props.editable, true);
      if (id === 'mac') assert.equal(tree.root.findByType('BotComputerPreviewCard').props.mode, 'live_operating');
      if (id === intentId && phase === 'progress') assert.equal(tree.root.findByType('BotRouteChoicePanel').props.choice.intentId, id);
    }
  }
  const delta = Object.fromEntries(Object.entries(counts).map(([k, n]) => [k, n - (before[k] ?? 0)]));
  console.log('R7 render delta', delta);
  assert.deepEqual(delta, { history: 0, previous: 0, 'previous-step': 0, user: 0, input: 0, t1: 6,
    search: 1, mac: 3, [intentId]: 3 }, '电脑组展开时旧行只挂载一次，后续只重绘对应步骤及汇总');
});
