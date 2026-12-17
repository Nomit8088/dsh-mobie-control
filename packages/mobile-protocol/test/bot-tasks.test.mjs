import * as proto from '../src/index.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BOT_CAP_CORE,
  BOT_CAP_DSH_DISPATCH,
  BOT_CAP_MANAGED_SKILLS,
  BOT_CAP_TASKS,
  BOT_CAP_TASKS_EXECUTE,
  BOT_CAP_TASKS_VIEW,
  BOT_DEFAULT_LIMITS,
  BOT_PROTOCOL_VERSION,
  TASK_EXECUTE_RPC_METHODS,
  TASK_VIEW_RPC_METHODS,
  checkTaskArgs,
  isTaskExecuteRpcMethod,
  isTaskRpcMethod,
  isTaskViewRpcMethod,
  parseBotContextV1,
  parseBotTaskContextReadResponse,
  parseBotTaskEventsResponse,
  parseBotTaskGetResponse,
  parseBotTaskListResponse,
  parseBotTaskStatusReceipt,
  parseBotTaskView,
} from '../src/index.ts';

const digest = 'a'.repeat(64);
const spaceId = `space_${'b'.repeat(32)}`;
const hostId = `h_${'c'.repeat(32)}`;

function baseContext(extra = {}) {
  return {
    schemaVersion: 1,
    protocolVersion: BOT_PROTOCOL_VERSION,
    nodeId: `bn_${'1'.repeat(32)}`,
    botId: 'bot_1',
    accountId: `acc_${'A'.repeat(22)}`,
    registrationId: `reg_${'A'.repeat(22)}`,
    deviceId: `d_${'2'.repeat(32)}`,
    leaseId: `lease_${'A'.repeat(22)}`,
    bindingId: `bb_${'d'.repeat(32)}`,
    threadId: 'main:bot_1:acc_1',
    negotiatedCaps: [BOT_CAP_CORE, BOT_CAP_DSH_DISPATCH, BOT_CAP_MANAGED_SKILLS, BOT_CAP_TASKS, BOT_CAP_TASKS_VIEW],
    limits: {
      maxFrameBytes: BOT_DEFAULT_LIMITS.maxFrameBytes,
      maxAttachmentBytes: BOT_DEFAULT_LIMITS.maxAttachmentBytes,
      maxAttachmentChunkBytes: BOT_DEFAULT_LIMITS.maxAttachmentChunkBytes,
      maxDeliverableChunkBytes: BOT_DEFAULT_LIMITS.maxDeliverableChunkBytes,
      confirmationTtlMs: BOT_DEFAULT_LIMITS.confirmationTtlMs,
    },
    authEpoch: { account: 1, node: 1, registration: 1, botGrant: 1 },
    policyRevision: 1,
    leaseExpiresAt: 2000,
    policyExpiresAt: 2000,
    selectedModel: 'mock/a',
    modelCatalog: ['mock/a'],
    capabilityPacks: ['core'],
    activeTurn: null,
    pendingConfirmations: [],
    dshDispatch: true,
    managedSkillSpaceId: spaceId,
    tasks: true,
    tasksView: true,
    ...extra,
  };
}

function sampleTaskView(extra = {}) {
  return {
    taskId: 'task_1',
    originThreadId: 'main:bot_1:acc_1',
    spaceId,
    revision: 2,
    bindingRevision: 1,
    lastSeq: 3,
    state: 'verifying',
    recordState: 'authorized',
    title: 'Demo WS',
    target: {
      hostId,
      hostName: 'Mac mini',
      projectId: 'proj_1',
      versionFamily: '4.5',
      workspaceId: 'ws_1',
      sessionId: 'sess_1',
      title: 'Demo WS',
      hostOnline: true,
    },
    actions: ['inspect'],
    deniedActions: ['writeCode'],
    contextId: 'ctx_1',
    contextDigest: digest,
    contextRevision: 1,
    latestCommand: {
      commandId: 'c'.repeat(64),
      requestId: `task_${'d'.repeat(64)}`,
      kind: 'message',
      revision: 1,
      phase: 'unknown',
      sessionId: 'sess_1',
      needsVerification: true,
      verificationReason: 'receipt_unknown',
    },
    needsVerification: true,
    verificationReason: 'receipt_unknown',
    summary: '等待核对原命令回执',
    canExecute: false,
    canReconcileStatus: false,
    updatedAt: 1000,
    syncedAt: 1200,
    expiresAt: 5000,
    ...extra,
  };
}

test('task view methods are classified separately from task execute methods and validate args strictly', () => {
  assert.equal(BOT_CAP_TASKS_VIEW, 'bot/v1/tasks-view');
  assert.deepEqual(TASK_VIEW_RPC_METHODS, ['bot/task/list', 'bot/task/get', 'bot/task/events', 'bot/task/command/get']);
  assert.deepEqual(TASK_EXECUTE_RPC_METHODS, ['bot/task/send', 'bot/task/status']);
  for (const method of TASK_VIEW_RPC_METHODS) {
    assert.equal(isTaskRpcMethod(method), true);
    assert.equal(isTaskViewRpcMethod(method), true);
    assert.equal(isTaskExecuteRpcMethod(method), false);
  }
  assert.equal(isTaskViewRpcMethod('bot/task/status'), false);
  assert.equal(isTaskExecuteRpcMethod('bot/task/status'), true);

  assert.equal(checkTaskArgs('bot/task/list', { threadId: 'main:b:a' }), true);
  assert.equal(checkTaskArgs('bot/task/list', { threadId: 'main:b:a', hostId, state: 'active', limit: 20 }), true);
  assert.equal(checkTaskArgs('bot/task/list', { threadId: 'main:b:a', state: 'invalid_state' }), false);
  assert.equal(checkTaskArgs('bot/task/list', { threadId: 'group:g1' }), false);
  assert.equal(checkTaskArgs('bot/task/list', { threadId: 'main:b:a', extra: 1 }), false);

  assert.equal(checkTaskArgs('bot/task/get', { threadId: 'main:b:a', taskId: 'task_1' }), true);
  assert.equal(checkTaskArgs('bot/task/get', { threadId: 'main:b:a' }), false);

  assert.equal(checkTaskArgs('bot/task/events', { threadId: 'main:b:a', taskId: 'task_1', afterSeq: 0 }), true);
  assert.equal(checkTaskArgs('bot/task/events', { threadId: 'main:b:a', taskId: 'task_1', afterSeq: 5, limit: 50 }), true);
  assert.equal(checkTaskArgs('bot/task/events', { threadId: 'main:b:a', taskId: 'task_1', afterSeq: -1 }), false);
  assert.equal(checkTaskArgs('bot/task/events', { threadId: 'main:b:a', taskId: 'task_1' }), false);

  assert.equal(checkTaskArgs('bot/task/context/read', { threadId: 'main:b:a', contextId: 'ctx_1' }), true);
  assert.equal(checkTaskArgs('bot/task/context/read', { threadId: 'main:b:a', contextId: 'ctx_1', taskId: 'task_1', limit: 10 }), true);
  assert.equal(checkTaskArgs('bot/task/context/read', { threadId: 'main:b:a', contextId: 'ctx_1', taskId: '' }), false);
});

test('BotContextV1 enforces tasksView coupling independently from tasksExecute', () => {
  assert.ok(parseBotContextV1(baseContext()));
  assert.ok(parseBotContextV1(baseContext({
    negotiatedCaps: [BOT_CAP_CORE, BOT_CAP_DSH_DISPATCH, BOT_CAP_MANAGED_SKILLS, BOT_CAP_TASKS, BOT_CAP_TASKS_VIEW, BOT_CAP_TASKS_EXECUTE],
    tasksExecute: true,
  })));
  // Old P3 node echoing BOT_CAP_TASKS_VIEW without setting tasksView stays valid (App checks explicit marker).
  const oldEcho = baseContext();
  delete oldEcho.tasksView;
  assert.ok(parseBotContextV1(oldEcho));
  // Forged tasksView without cap or base tasks fails closed.
  assert.equal(parseBotContextV1(baseContext({
    negotiatedCaps: [BOT_CAP_CORE, BOT_CAP_DSH_DISPATCH, BOT_CAP_MANAGED_SKILLS, BOT_CAP_TASKS],
  })), null);
  const noBase = baseContext();
  delete noBase.tasks;
  assert.equal(parseBotContextV1(noBase), null);
  assert.equal(parseBotContextV1(baseContext({ tasksView: false })), null);
});

test('response parsers validate task list, get, events, evidence, and status receipts strictly', () => {
  const view = sampleTaskView();
  assert.deepEqual(parseBotTaskView(view), view);
  assert.equal(parseBotTaskView({ ...view, extra: true }), null);
  assert.equal(parseBotTaskView({ ...view, originThreadId: 'group:g1' }), null);
  assert.equal(parseBotTaskView({ ...view, verificationReason: 'made_up' }), null);

  const list = { items: [view], nextCursor: 'tc_1', syncedAt: 1200 };
  assert.deepEqual(parseBotTaskListResponse(list), list);
  assert.equal(parseBotTaskListResponse({ items: [view, view], syncedAt: 1200 }), null);

  const detail = { task: view, commands: [view.latestCommand], pendingHints: [], files: [], syncedAt: 1200 };
  assert.deepEqual(parseBotTaskGetResponse(detail), detail);
  assert.equal(parseBotTaskGetResponse({ ...detail, pendingHints: [{ taskId: 'other', sessionId: 's', kind: 'question', interactionKey: 'k1', state: 'open' }] }), null);

  const events = {
    taskId: 'task_1',
    revision: 2,
    events: [{
      taskId: 'task_1', seq: 1, kind: 'task_prepared', source: 'human', revision: 1,
      recordedAt: 900, summary: '已准备任务预览', state: 'confirming',
    }],
    nextSeq: 1,
    hasMore: false,
    resetRequired: false,
    syncedAt: 1200,
  };
  assert.deepEqual(parseBotTaskEventsResponse(events), events);
  assert.equal(parseBotTaskEventsResponse({ ...events, events: [{ ...events.events[0], taskId: 'task_other' }] }), null);

  const ctx = {
    items: [{
      messageId: 'm1', threadId: 'main:bot_1:acc_1', spaceId, sourceRevision: 1,
      source: 'human', text: '  保留原样\n```\ncode\n```\n禁止推送  ', deniedActions: ['publishMR'],
    }],
    digest,
    revision: 1,
    deniedActions: ['publishMR'],
  };
  assert.deepEqual(parseBotTaskContextReadResponse(ctx), ctx);
  assert.equal(parseBotTaskContextReadResponse({ ...ctx, digest: 'bad' }), null);

  assert.deepEqual(parseBotTaskStatusReceipt({ requestId: `task_${'d'.repeat(64)}`, phase: 'unknown' }), {
    requestId: `task_${'d'.repeat(64)}`, phase: 'unknown',
  });
  assert.equal(parseBotTaskStatusReceipt({ requestId: `task_${'d'.repeat(64)}`, phase: 'unknown', sessionId: 's1' }), null);
  assert.deepEqual(parseBotTaskStatusReceipt({
    requestId: `task_${'d'.repeat(64)}`, phase: 'completed', sessionId: 's1', turnId: 'turn_1', sourceSeq: 7,
  }), {
    requestId: `task_${'d'.repeat(64)}`, phase: 'completed', sessionId: 's1', turnId: 'turn_1', sourceSeq: 7,
  });
  // Strict TaskJournal.validReceipt invariants:
  assert.equal(parseBotTaskStatusReceipt({ requestId: `task_${'d'.repeat(64)}`, phase: 'completed', sessionId: 's1' }), null);
  assert.equal(parseBotTaskStatusReceipt({ requestId: `task_${'d'.repeat(64)}`, phase: 'running', sessionId: 's1', turnId: 'turn_1' }), null);
  assert.equal(parseBotTaskStatusReceipt({ requestId: `task_${'d'.repeat(64)}`, phase: 'failed', sessionId: 's1', sourceSeq: 3 }), null);
  assert.equal(parseBotTaskStatusReceipt({ requestId: `task_${'d'.repeat(64)}`, phase: 'cancelled', sessionId: 's1' }), null);
  assert.deepEqual(parseBotTaskStatusReceipt({ requestId: `task_${'d'.repeat(64)}`, phase: 'cancelled', sessionId: 's1', sourceSeq: 4 }), {
    requestId: `task_${'d'.repeat(64)}`, phase: 'cancelled', sessionId: 's1', sourceSeq: 4,
  });
  assert.equal(parseBotTaskStatusReceipt({ requestId: `task_${'d'.repeat(64)}`, phase: 'bound', sessionId: 's1', turnId: 't1' }), null);
  assert.equal(parseBotTaskStatusReceipt({ requestId: `task_${'d'.repeat(64)}`, phase: 'bound', sessionId: 's1', sourceSeq: 0 }), null);
  assert.deepEqual(parseBotTaskStatusReceipt({ requestId: `task_${'d'.repeat(64)}`, phase: 'bound', sessionId: 's1' }), {
    requestId: `task_${'d'.repeat(64)}`, phase: 'bound', sessionId: 's1',
  });
  assert.deepEqual(parseBotTaskStatusReceipt({ requestId: `task_${'d'.repeat(64)}`, phase: 'accepted', sessionId: 's1' }), {
    requestId: `task_${'d'.repeat(64)}`, phase: 'accepted', sessionId: 's1',
  });
});

test('P4-B interaction correlation contracts: taskInteractions coupling, task/pending zero-body parser, and notification dedup key', async () => {
  const proto = await import('../src/index.ts');
  assert.ok(proto.BRIDGE_CAPABILITIES.includes(proto.CAP_PENDING_INTERACTION_KEY));
  assert.ok(proto.BOT_TASK_METHODS.includes('task/pending'));
  assert.equal(proto.BOT_CAP_TASK_INTERACTIONS, 'bot/v1/task-interactions');

  // taskInteractions requires tasksView + BOT_CAP_TASK_INTERACTIONS, independent of tasksExecute
  const okCtx = baseContext({
    negotiatedCaps: [
      BOT_CAP_CORE, proto.BOT_CAP_THREADS, BOT_CAP_DSH_DISPATCH, BOT_CAP_MANAGED_SKILLS,
      BOT_CAP_TASKS, BOT_CAP_TASKS_VIEW, proto.BOT_CAP_TASK_INTERACTIONS,
    ],
    tasksView: true,
    taskInteractions: true,
  });
  assert.equal(parseBotContextV1(okCtx)?.taskInteractions, true);
  assert.equal(parseBotContextV1({ ...okCtx, tasksView: undefined }), null);

  // task/pending wire parser rejects pendingId and sensitive approval/question bodies
  const validPending = {
    taskId: 'task_1',
    sessionId: 'sess_1',
    revision: 3,
    hints: [{ taskId: 'task_1', sessionId: 'sess_1', kind: 'approval', interactionKey: 'ik_abc123', state: 'open', expiresAt: 9_999 }],
  };
  assert.deepEqual(proto.parseBotTaskPendingResponse(validPending), validPending);
  assert.equal(proto.parseBotTaskPendingResponse({
    ...validPending,
    hints: [{ ...validPending.hints[0], pendingId: 'p_secret' }],
  }), null);
  assert.equal(proto.parseBotTaskPendingResponse({
    ...validPending,
    hints: [{ ...validPending.hints[0], commandText: 'rm -rf /' }],
  }), null);
  assert.equal(proto.parseBotTaskPendingResponse({
    ...validPending,
    hints: [{ ...validPending.hints[0], questions: [] }],
  }), null);

  // BotTaskEventItem accepts interactionKey + pendingKind on pending_opened/pending_closed
  const pendingEvent = {
    taskId: 'task_1', seq: 2, kind: 'pending_opened', source: 'dsh', revision: 2,
    recordedAt: 1500, summary: '宿主发起了审批请求', interactionKey: 'ik_abc123', pendingKind: 'approval',
    state: 'waiting_approval',
  };
  assert.deepEqual(parseBotTaskEventsResponse({
    taskId: 'task_1', revision: 2, events: [pendingEvent], nextSeq: 2, hasMore: false, resetRequired: false, syncedAt: 1600,
  })?.events[0], pendingEvent);

  assert.equal(
    proto.pendingInteractionNotificationKey('h_1', 's_1', 'ik_1'),
    proto.pendingInteractionNotificationKey('h_1', 's_1', 'ik_1'),
  );
  assert.notEqual(
    proto.pendingInteractionNotificationKey('h_1', 's_1', 'ik_1'),
    proto.pendingInteractionNotificationKey('h_1', 's_1', 'ik_2'),
  );
});

test('old nodes may echo task anchors but cannot assert the marker without view and execute', () => {
  const caps = [...baseContext().negotiatedCaps, BOT_CAP_TASKS_EXECUTE, 'bot/v1/task-anchors'];
  const context = baseContext({ negotiatedCaps: caps, tasksExecute: true });
  assert.equal(parseBotContextV1(context)?.taskAnchors, undefined);
  assert.equal(parseBotContextV1({ ...context, taskAnchors: true })?.taskAnchors, true);
  for (const key of ['tasksView', 'tasksExecute']) {
    const invalid = { ...context, taskAnchors: true };
    delete invalid[key];
    assert.equal(parseBotContextV1(invalid), null);
  }
  assert.equal(parseBotContextV1({ ...context, taskAnchors: true, negotiatedCaps: caps.slice(0, -1) }), null);
});

test('long task anchors preserve the exact overlap and reject conflicting command identities', () => {
  const task = { ...sampleTaskView(), bindingRevision: 2 };
  const command = i => ({ ...task.latestCommand, revision: 2, commandId: i.toString(16).padStart(64, '0'),
    requestId: `task_${(i + 10000).toString(16).padStart(64, '0')}`, sessionId: task.target.sessionId });
  const bind = { ...command(0), revision: 1, kind: 'bind', phase: 'bound', needsVerification: false };
  delete bind.verificationReason;
  const first = command(1);
  for (const total of [201, 202, 500, 1000, 5000]) {
    const commands = Array.from({ length: 200 }, (_, i) => command(total - 200 + i));
    const detail = { task: { ...task, latestCommand: commands.at(-1) }, commands,
      commandAnchors: { bind, first, total }, files: [], pendingHints: [], syncedAt: 1 };
    assert.deepEqual(parseBotTaskGetResponse(detail), detail);
    for (const change of [{ total: 200 }, { total: 1.1 }, { extra: true }, { first: commands[1] },
      { first: { ...first, requestId: bind.requestId } }, { bind: { ...bind, sessionId: 'other' } },
      { first: { ...first, revision: 1 } }, { bind: { ...bind, phase: 'completed' } }, { total: total === 201 ? 202 : 201 }]) {
      assert.equal(parseBotTaskGetResponse({ ...detail, commandAnchors: { bind, first, total, ...change } }), null);
    }
    assert.equal(parseBotTaskGetResponse({ ...detail, commands: commands.slice(1) }), null);
    assert.equal(parseBotTaskGetResponse({ ...detail, task }), null);
  }
});

test('command read binds all three coordinates and requires explicit negotiation', () => {
  const caps = [...baseContext().negotiatedCaps, BOT_CAP_TASKS_EXECUTE, proto.BOT_CAP_TASK_ANCHORS, proto.BOT_CAP_TASK_COMMAND_READ];
  const context = baseContext({ negotiatedCaps: caps, tasksExecute: true, taskAnchors: true });
  assert.equal(parseBotContextV1(context)?.taskCommandRead, undefined);
  const active = { ...context, taskCommandRead: true };
  assert.equal(parseBotContextV1(active)?.taskCommandRead, true);
  assert.equal(parseBotContextV1({ ...active, negotiatedCaps: caps.slice(0, -1) }), null);
  assert.equal(parseBotContextV1({ ...active, taskAnchors: undefined }), null);
  const { taskId, latestCommand: command } = sampleTaskView();
  const ref = { taskId, commandId: command.commandId, requestId: command.requestId };
  const args = { threadId: 'main', ...ref };
  const method = 'bot/task/command/get';
  assert.ok(proto.checkTaskArgs(method, args));
  assert.ok(!proto.isTaskExecuteRpcMethod(method));
  assert.ok(!proto.checkTaskArgs(method, { ...args, actions: ['send'] }));
  assert.deepEqual(proto.parseBotTaskCommandReadResponse({ taskId, command }, ref), { taskId, command });
  for (const key of Object.keys(ref)) {
    assert.ok(!proto.checkTaskArgs(method, { ...args, [key]: undefined }));
    assert.equal(proto.parseBotTaskCommandReadResponse({ taskId, command }, { ...ref, [key]: 'other' }), null);
  }
});
