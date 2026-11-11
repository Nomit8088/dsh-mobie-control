import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppStore } from '../src/store/store.ts';
import { createFakeDeps, makeFakeHost, makeFakeSession } from '../src/store/fake-client.ts';

const tick = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const image = { localId: 'draft-image', kind: 'image', name: 'image.jpg', mediaType: 'image/jpeg', uri: 'file:///draft.jpg', byteLength: 4 };
const calls = (deps, method) => deps.client.calls.filter((call) => call.method === method);
async function fixture(options = {}) {
  const deps = createFakeDeps({ hosts: [makeFakeHost(), makeFakeHost({ hostId: 'other', bindingId: 'other-binding' })], sessions: [makeFakeSession({ sessionId: 'existing' })], ...options });
  deps.readAttachmentBytes = async () => new Uint8Array(4);
  const store = createAppStore(deps);
  await store.getState().init(); await tick();
  return { deps, store, state: () => store.getState() };
}

test('opening and leaving repeated local drafts never creates a host session or sends to the previous active session', async () => {
  const { deps, state } = await fixture();
  try {
    await state().openSession('existing');
    for (let index = 0; index < 3; index++) {
      assert.equal(await state().createSession(), true);
      assert.equal(state().activeSessionId, null);
      assert.deepEqual(state().routes.at(-1), { name: 'draft', draftId: state().localDraft.id });
      state().leaveChat();
      assert.equal(state().localDraft, null);
      assert.ok(['hosts', 'sessions'].includes(state().routes.at(-1).name));
    }
    assert.equal(calls(deps, 'createSession').length, 0);
    assert.equal(calls(deps, 'sendMessage').length, 0);
  } finally { state().dispose(); }
});

test('first send applies selected controls before prompt and then clears draft and busy flags', async () => {
  const { deps, state } = await fixture();
  try {
    state().setCreateModel({ provider: 'fake', model: 'default', reasoningEffort: 'high' });
    state().setCreatePreset('default'); state().setCreatePermission('ask');
    assert.equal(await state().createSession(), true);
    assert.equal(calls(deps, 'createSession').length, 0);
    assert.equal(await state().sendChatMessage('first message', 'queue'), true);
    assert.equal(calls(deps, 'createSession').length, 1);
    const methods = deps.client.calls.map((call) => call.method);
    assert.ok(methods.indexOf('updateSessionSettings') < methods.indexOf('sendMessage'));
    assert.equal(calls(deps, 'sendMessage')[0].args.sessionId, 's_created_1');
    assert.equal(state().activeSessionId, 's_created_1');
    assert.equal(state().routes.at(-1).name, 'chat');
    assert.equal(state().localDraft, null);
    assert.equal(state().creatingSession, false);
    assert.equal(state().sending, false);
  } finally { state().dispose(); }
});

test('settings failure retains created identity and composer seed; retry never creates another session', async () => {
  const { deps, state } = await fixture();
  const update = deps.client.updateSessionSettings.bind(deps.client);
  try {
    state().setCreatePermission('ask'); await state().createSession();
    deps.client.updateSessionSettings = async () => { throw new Error('settings failed'); };
    assert.equal(await state().sendChatMessage('keep this text', 'queue', [image]), false);
    assert.equal(state().localDraft.sessionId, 's_created_1');
    assert.equal(state().localDraft.status, 'created');
    assert.equal(state().localDraft.text, 'keep this text');
    assert.equal(state().localDraft.attachments[0].localId, image.localId);
    assert.equal(state().routes.at(-1).name, 'draft');
    assert.equal(state().activeSessionId, null);
    assert.equal(calls(deps, 'sendContent').length, 0);
    deps.client.updateSessionSettings = update;
    assert.equal(await state().sendChatMessage('keep this text', 'queue', [image]), true);
    assert.equal(calls(deps, 'createSession').length, 1);
    assert.equal(calls(deps, 'sendContent')[0].args.sessionId, 's_created_1');
  } finally { state().dispose(); }
});

test('subscription failure after creation retries the known session without creating again', async () => {
  const { deps, state } = await fixture();
  const open = deps.client.openSession.bind(deps.client);
  try {
    await state().createSession();
    deps.client.openSession = async () => { throw new Error('subscribe failed'); };
    assert.equal(await state().sendChatMessage('hello', 'queue'), false);
    assert.equal(state().localDraft.sessionId, 's_created_1');
    deps.client.openSession = open;
    assert.equal(await state().sendChatMessage('hello', 'queue'), true);
    assert.equal(calls(deps, 'createSession').length, 1);
  } finally { state().dispose(); }
});

test('unknown create outcome blocks both retry and leaving/reopening in the same binding/workspace', async () => {
  const { deps, state } = await fixture({ failCreate: new Error('timeout after request was written') });
  try {
    await state().createSession();
    assert.equal(await state().sendChatMessage('preserve me', 'queue'), false);
    assert.equal(state().localDraft.status, 'uncertain');
    assert.match(state().sendError, /阻止重复创建/);
    assert.equal(await state().sendChatMessage('preserve me', 'queue'), false);
    state().leaveChat(); await state().createSession();
    assert.equal(state().localDraft.status, 'uncertain');
    assert.equal(await state().sendChatMessage('try again', 'queue'), false);
    assert.equal(calls(deps, 'createSession').length, 1);
  } finally { state().dispose(); }
});

test('duplicate first-send clicks share one creation and do not send the second message', async () => {
  const { deps, state } = await fixture();
  const gate = deferred(); const create = deps.client.createSession.bind(deps.client); let creates = 0;
  deps.client.createSession = async (...args) => { creates++; await gate.promise; return create(...args); };
  try {
    await state().createSession();
    const first = state().sendChatMessage('first', 'queue');
    assert.equal(await state().sendChatMessage('second', 'queue'), false);
    assert.equal(creates, 1); gate.resolve();
    assert.equal(await first, true);
    assert.equal(calls(deps, 'sendMessage').length, 1);
    assert.equal(calls(deps, 'sendMessage')[0].args.text, 'first');
  } finally { state().dispose(); }
});

test('late creation cannot open or send after switching the host or binding', async () => {
  for (const change of ['host', 'binding']) {
    const { deps, store, state } = await fixture(); const gate = deferred();
    deps.client.createSession = () => gate.promise;
    try {
      await state().createSession(); const first = state().sendChatMessage('old computer', 'queue');
      if (change === 'host') await state().selectHost('other');
      else store.setState({ hosts: state().hosts.map((row) => ({ ...row, binding: { ...row.binding, bindingId: 'replacement' } })) });
      gate.resolve({ sessionId: 'late-session' });
      assert.equal(await first, false);
      assert.equal(calls(deps, 'openSession').length, 0);
      assert.equal(calls(deps, 'sendMessage').length, 0);
      assert.notEqual(state().activeSessionId, 'late-session');
    } finally { state().dispose(); }
  }
});

test('workspace change while create is in flight never sends to the old or newly selected workspace', async () => {
  const workspace = (workspaceId) => ({ workspaceId, title: workspaceId, path: `D:/${workspaceId}`, sessionCount: 0 });
  const { deps, state } = await fixture({ workspaces: [workspace('w1'), workspace('w2')], defaultWorkspaceId: 'w1' });
  const gate = deferred(); deps.client.createSession = () => gate.promise;
  try {
    await state().createSession(); const first = state().sendChatMessage('old workspace', 'queue');
    state().selectWorkspace('w2'); gate.resolve({ sessionId: 'old-workspace-session' });
    assert.equal(await first, false);
    assert.equal(calls(deps, 'openSession').length, 0);
    assert.equal(calls(deps, 'sendMessage').length, 0);
    assert.equal(state().localDraft.workspaceId, 'w1');
  } finally { state().dispose(); }
});

test('attachment prompt failure reuses committed upload and request id in the same created session', async () => {
  const { deps, state } = await fixture({ failSendContent: new Error('lost prompt response') });
  try {
    await state().createSession();
    assert.equal(await state().sendChatMessage('with image', 'queue', [{ ...image, attachmentId: 'foreign-session-id' }]), false);
    const first = calls(deps, 'sendContent')[0];
    assert.equal(first.args.sessionId, 's_created_1');
    assert.notEqual(first.args.content[1].attachmentId, 'foreign-session-id');
    assert.equal(state().localDraft.text, 'with image');
    deps.client.setFailSendContent(undefined);
    assert.equal(await state().retryLastSend(), true);
    assert.equal(calls(deps, 'createSession').length, 1);
    assert.equal(calls(deps, 'uploadAttachment').length, 1);
    assert.equal(calls(deps, 'sendContent')[1].args.requestId, first.args.requestId);
    assert.equal(state().localDraft, null);
  } finally { state().dispose(); }
});

test('only explicit abandonment authorizes another local draft after an uncertain creation', async () => {
  const { deps, state } = await fixture({ failCreate: new Error('timeout') });
  try {
    await state().createSession(); await state().sendChatMessage('unknown', 'queue');
    const oldId = state().localDraft.id;
    assert.equal(await state().abandonUncertainDraft(), true);
    assert.notEqual(state().localDraft.id, oldId);
    assert.equal(state().localDraft.status, 'editing');
    assert.equal(calls(deps, 'createSession').length, 1, 'abandonment itself only creates a local draft');
    assert.equal(await state().abandonUncertainDraft(), false);
    deps.client.setFailCreate(undefined);
    assert.equal(await state().sendChatMessage('explicit new conversation', 'queue'), true);
    assert.equal(calls(deps, 'createSession').length, 2);
  } finally { state().dispose(); }
});

test('reconnect invalidates the first send but retains a late known identity for retry', async () => {
  const { deps, state } = await fixture(); const gate = deferred();
  const create = deps.client.createSession.bind(deps.client);
  deps.client.createSession = () => gate.promise;
  try {
    await state().createSession(); const first = state().sendChatMessage('same host after reconnect', 'queue');
    const phase = { ...state().phase, generation: state().phase.generation + 1 };
    deps.client.emitPhase({ kind: 'reconnecting', attempt: 1 }); deps.client.emitPhase(phase);
    gate.resolve(await create({}));
    assert.equal(await first, false);
    assert.equal(state().localDraft.sessionId, 's_created_1');
    assert.equal(calls(deps, 'sendMessage').length, 0);
    assert.equal(await state().sendChatMessage('same host after reconnect', 'queue'), true);
    assert.equal(calls(deps, 'createSession').length, 1);
  } finally { state().dispose(); }
});

test('leaving while create is pending keeps the scope locked until explicit abandonment', async () => {
  const { deps, state } = await fixture(); const gate = deferred(); let creates = 0;
  deps.client.createSession = () => { creates++; return gate.promise; };
  try {
    await state().createSession(); const pending = state().sendChatMessage('old draft', 'queue');
    state().leaveChat(); await state().createSession();
    assert.equal(state().localDraft.status, 'uncertain');
    assert.equal(await state().sendChatMessage('must not duplicate', 'queue'), false);
    assert.equal(creates, 1);
    gate.resolve({ sessionId: 'late-known' }); assert.equal(await pending, false);
    assert.equal(calls(deps, 'sendMessage').length, 0);
  } finally { state().dispose(); }
});

test('an abandoned old create settling never clears the newer uncertain operation', async () => {
  for (const settleOld of ['success', 'failure']) {
    const { deps, state } = await fixture(); const old = deferred(), newer = deferred(); let creates = 0;
    deps.client.createSession = () => ++creates === 1 ? old.promise : newer.promise;
    try {
      await state().createSession(); const first = state().sendChatMessage('old request', 'queue');
      state().leaveChat(); await state().createSession();
      assert.equal(await state().abandonUncertainDraft(), true);
      const second = state().sendChatMessage('explicit new request', 'queue');
      newer.reject(new Error('new request timeout')); assert.equal(await second, false);
      if (settleOld === 'success') old.resolve({ sessionId: 'old-created' });
      else old.reject(new Error('old request failed'));
      assert.equal(await first, false);
      state().leaveChat(); await state().createSession();
      assert.equal(state().localDraft.status, 'uncertain');
      assert.equal(await state().sendChatMessage('must remain blocked', 'queue'), false);
      assert.equal(creates, 2);
    } finally { state().dispose(); }
  }
});

test('opening an existing session from draft never exposes a released draft route to the mounted screen', async () => {
  const { deps, store, state } = await fixture(); const gate = deferred();
  const open = deps.client.openSession.bind(deps.client); let released = 0;
  try {
    await state().createSession();
    const unsubscribe = store.subscribe((next) => {
      const route = next.routes.at(-1);
      if (route?.name === 'draft' && next.localDraft === null && next.activeSessionId === null) {
        released++; next.leaveChat();
      }
    });
    deps.client.openSession = async (...args) => { await gate.promise; return open(...args); };
    const pending = state().openSession('existing');
    // Navigation now paints the chat/cache immediately, before subscribe resolves.
    assert.equal(state().routes.at(-1).name, 'chat');
    assert.equal(state().activeSessionId, 'existing');
    assert.equal(state().localDraft, null);
    assert.equal(released, 0);
    gate.resolve(); await pending;
    assert.equal(released, 0);
    assert.equal(state().activeSessionId, 'existing');
    assert.equal(state().routes.at(-1).name, 'chat');
    assert.equal(state().routes.some((route) => route.name === 'draft'), false);
    unsubscribe(); state().leaveChat();
    assert.ok(['hosts', 'sessions'].includes(state().routes.at(-1).name));
  } finally { state().dispose(); }
});

test('composer retry after first prompt failure keeps the request identity', async () => {
  const { deps, state } = await fixture({ failSend: new Error('lost send response') });
  try {
    await state().createSession();
    assert.equal(await state().sendChatMessage('same message', 'queue'), false);
    const requestId = state().lastSendAttempt.requestId;
    deps.client.setFailSend(undefined);
    assert.equal(await state().sendChatMessage('same message', 'queue'), true);
    assert.equal(calls(deps, 'sendMessage')[1].args.requestId, requestId);
    assert.equal(calls(deps, 'createSession').length, 1);
  } finally { state().dispose(); }
});

test('materialized draft retries frozen controls even after caller state changes', async () => {
  const { deps, store, state } = await fixture(); const open = deps.client.openSession.bind(deps.client);
  try {
    state().setCreatePermission('ask'); await state().createSession();
    deps.client.openSession = async () => { throw new Error('subscribe failed after settings applied'); };
    assert.equal(await state().sendChatMessage('same selection', 'queue'), false);
    assert.equal(state().localDraft.selection.permission, 'ask');
    state().setCreatePermission(undefined); state().setCreatePreset('default');
    assert.equal(state().createPermission, 'ask');
    assert.equal(state().createPreset, undefined);
    store.setState({ createPermission: undefined });
    deps.client.openSession = open;
    assert.equal(await state().sendChatMessage('same selection', 'queue'), true);
    assert.equal(calls(deps, 'updateSessionSettings').at(-1).args.permission, 'ask');
    assert.equal(calls(deps, 'createSession').length, 1);
  } finally { state().dispose(); }
});

test('attach failure with authoritative created session id retains it for the next send', async () => {
  const error = Object.assign(new Error('attach failed'), { code: 'workspace/attach-failed', details: { sessionId: 'known-ungrouped' } });
  const { deps, state } = await fixture({ failCreate: error });
  try {
    await state().createSession();
    assert.equal(await state().sendChatMessage('retained target', 'queue'), false);
    assert.equal(state().localDraft.sessionId, 'known-ungrouped');
    assert.equal(state().localDraft.status, 'created');
    deps.client.setFailCreate(undefined);
    assert.equal(await state().sendChatMessage('retained target', 'queue'), true);
    assert.equal(calls(deps, 'createSession').length, 1);
    assert.equal(calls(deps, 'sendMessage')[0].args.sessionId, 'known-ungrouped');
  } finally { state().dispose(); }
});

test('new local draft navigation never waits for old subscription network teardown', async () => {
  const { deps, state } = await fixture(); const gate = deferred();
  try {
    await state().openSession('existing');
    deps.client.closeSession = () => gate.promise;
    const opening = state().createSession();
    await tick();
    assert.equal(state().routes.at(-1).name, 'draft');
    assert.notEqual(state().localDraft, null);
    assert.equal(await opening, true);
    gate.resolve();
    assert.equal(calls(deps, 'createSession').length, 0);
  } finally { gate.resolve(); state().dispose(); }
});

test('leaving a draft during attachment byte reading cannot send or leak upload state into another session', async () => {
  const { deps, state } = await fixture(); const gate = deferred();
  deps.readAttachmentBytes = () => gate.promise;
  try {
    await state().createSession(); const first = state().sendChatMessage('with image', 'queue', [image]);
    for (let index = 0; index < 5 && state().activeSessionId === null; index++) await tick();
    await state().openSession('existing');
    gate.resolve(new Uint8Array(4));
    assert.equal(await first, false);
    assert.equal(calls(deps, 'uploadAttachment').length, 0);
    assert.equal(calls(deps, 'sendContent').length, 0);
    assert.equal(state().activeSessionId, 'existing');
    assert.deepEqual(state().attachmentUploads, {});
    assert.equal(state().lastSendAttempt, undefined);
  } finally { state().dispose(); }
});
