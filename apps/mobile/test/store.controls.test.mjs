import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppStore } from '../src/store/store.ts';
import { presetPreferenceKey } from '../src/store/scope.ts';
import { createFakeDeps, makeFakeHost, makeFakeSession, createTestChatReducer } from '../src/store/fake-client.ts';
import { AppClientImpl } from '../src/protocol/app-client.ts';

const tick = () => new Promise((resolve) => setImmediate(resolve));
const model = { provider: 'fake', model: 'default', reasoningEffort: 'high' };
function deferred() { let resolve; let reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
async function fixture(options = {}, settingsStore) {
  const deps = createFakeDeps({ sessions: [makeFakeSession({ sessionId: 's_1' }), makeFakeSession({ sessionId: 's_2' })], ...options });
  if (settingsStore !== undefined) deps.settingsStore = settingsStore;
  const store = createAppStore(deps);
  await store.getState().init();
  await tick();
  return { deps, store, state: () => store.getState() };
}

test('ready loads controls; selected settings apply on first send rather than draft creation', async () => {
  const { deps, state, store } = await fixture();
  try {
    assert.equal(state().controlCatalog.canSelectModel, true);
    state().setCreateModel(model); state().setCreatePreset('default'); state().setCreatePermission('ask');
    assert.equal(await state().createSession(), true);
    assert.equal(deps.client.calls.some((call) => call.method === 'createSession'), false);
    assert.equal(await state().sendChatMessage('first message', 'queue'), true);
    const created = deps.client.calls.find((call) => call.method === 'createSession');
    assert.equal(created.args.agentPreset, 'default');
    assert.equal(state().sessionSettings.sessionId, state().activeSessionId);
    assert.deepEqual(state().sessionSettings.model, model);
    assert.equal(state().sessionSettings.permission, 'ask');
    assert.equal(state().sessionSettings.preset, 'default');
    assert.equal(deps.client.calls.some((call) => call.method === 'sendMessage'), true);
  } finally { store.getState().dispose(); }
});

test('unsupported choices block creation instead of silently choosing defaults', async () => {
  for (const selected of ['model', 'preset', 'permission']) {
    const { deps, state, store } = await fixture({ controlCatalog: null });
    try {
      if (selected === 'model') state().setCreateModel(model);
      if (selected === 'preset') state().setCreatePreset('missing');
      if (selected === 'permission') state().setCreatePermission('missing');
      assert.equal(await state().createSession(), false);
      assert.match(state().controlsError, /不支持/);
      assert.equal(deps.client.calls.some((call) => call.method === 'createSession'), false);
    } finally { state().dispose(); }
  }
});

test('failed or unapplied settings retain the draft and never send a first prompt', async () => {
  for (const mismatch of [false, true]) {
    const { deps, state } = await fixture({ failSettingsUpdate: new Error('settings rejected') });
    try {
      if (mismatch) deps.client.updateSessionSettings = async (patch) => ({ sessionId: patch.sessionId, blank: true, running: false });
      state().setCreateModel(model);
      assert.equal(await state().createSession(), true);
      assert.equal(await state().sendChatMessage('first message', 'queue'), false);
      assert.match(state().controlsError, mismatch ? /未应用/ : /rejected/);
      assert.equal(state().creatingSession, false);
      assert.equal(state().controlsSaving, false);
      assert.equal(deps.client.calls.some((call) => call.method === 'sendMessage'), false);
      assert.equal(deps.client.calls.filter((call) => call.method === 'createSession').length, 1);
    } finally { state().dispose(); }
  }
});

test('remembered and explicit ungrouped sentinels never leak as workspaceId', async () => {
  for (const explicit of [false, true]) {
    const { deps, state } = await fixture();
    try {
      if (!explicit) state().setCreateWorkspace('__ungrouped__');
      assert.equal(await state().createSession(explicit ? { workspaceId: '__ungrouped__' } : {}), true);
      assert.equal(await state().sendChatMessage('first message', 'queue'), true);
      const args = deps.client.calls.find((call) => call.method === 'createSession').args;
      assert.equal(args.allowUngrouped, true);
      assert.equal('workspaceId' in args, false);
    } finally { state().dispose(); }
  }
});

test('stale catalog responses cannot overwrite a switched host or disposed store', async () => {
  const hostA = makeFakeHost(); const hostB = makeFakeHost({ hostId: 'host-b', hostName: 'B' });
  for (const dispose of [false, true]) {
    const { deps, state, store } = await fixture({ hosts: [hostA, hostB] });
    const old = deferred();
    deps.client.controlCatalog = () => old.promise;
    const pending = state().refreshControlCatalog();
    if (dispose) state().dispose();
    else {
      deps.client.controlCatalog = async () => ({ models: [], presets: [], permissions: [], canSelectModel: false, canSelectPreset: false, canSelectPermission: false, canManageWorkspaces: false });
      await state().selectHost(hostB.hostId); await tick();
    }
    old.resolve({ models: [], presets: [], permissions: [], canSelectModel: true, canSelectPreset: true, canSelectPermission: true, canManageWorkspaces: true });
    await pending;
    assert.equal(state().controlCatalog?.canSelectModel ?? false, false);
    assert.equal(state().controlsLoading, false);
    store.getState().dispose();
  }
});

test('session settings reads and updates are scoped to the active session and busy updates are not duplicated', async () => {
  const { deps, state } = await fixture();
  try {
    await state().openSession('s_1'); await tick();
    const pendingRead = deferred(); deps.client.sessionSettings = () => pendingRead.promise;
    const read = state().refreshSessionSettings();
    await state().openSession('s_2');
    pendingRead.resolve({ sessionId: 's_1', preset: 'old', blank: false, running: false }); await read; await tick();
    assert.notEqual(state().sessionSettings?.sessionId, 's_1');
    const write = deferred(); let writes = 0;
    deps.client.updateSessionSettings = () => { writes++; return write.promise; };
    const first = state().updateSessionSettings({ permission: 'ask' });
    assert.equal(await state().updateSessionSettings({ permission: 'auto' }), false);
    write.resolve({ sessionId: 's_2', permission: 'ask', blank: false, running: false });
    assert.equal(await first, true); assert.equal(writes, 1);
  } finally { state().dispose(); }
});

test('metrics polls deduplicate requests and reject an old session response; raw wrappers reach the reducer', async () => {
  const { deps, state } = await fixture();
  const applied = [];
  deps.createChatReducer = (id) => {
    const target = createTestChatReducer(id);
    return { ...target, applyProjections(value) { applied.push([id, value]); target.applyProjections(value); } };
  };
  try {
    await state().openSession('s_1'); await tick();
    const wait = deferred(); let calls = 0;
    deps.client.sessionProjections = () => { calls++; return wait.promise; };
    const first = state().refreshSessionMetrics(); await state().refreshSessionMetrics(); assert.equal(calls, 1);
    await state().openSession('s_2');
    const wrapper = { kind: 'sequenced', asOfSeq: 5, values: { usage: { inputTokens: 12 } } };
    wait.resolve(wrapper); await first;
    assert.deepEqual(applied, []);
    deps.client.sessionProjections = async () => wrapper;
    await state().refreshSessionMetrics();
    assert.deepEqual(applied, [['s_2', wrapper]]);
  } finally { state().dispose(); }
});

test('missing optional create preset echo requires authoritative settings confirmation', async () => {
  for (const confirmed of [true, false]) {
    const { deps, state } = await fixture();
    try {
      const create = deps.client.createSession.bind(deps.client);
      deps.client.createSession = async (options) => {
        const result = await create(options);
        const { agentPreset, ...withoutEcho } = result;
        return withoutEcho;
      };
      if (!confirmed) deps.client.sessionSettings = async (sessionId) => ({ sessionId, preset: 'other', blank: true, running: false });
      state().setCreatePreset('default');
      assert.equal(await state().createSession(), true);
      assert.equal(await state().sendChatMessage('first message', 'queue'), confirmed);
      if (confirmed) assert.equal(state().sessionSettings.preset, 'default');
      else assert.match(state().controlsError, /无法确认/);
      assert.equal(deps.client.calls.some((call) => call.method === 'sendMessage'), confirmed);
    } finally { state().dispose(); }
  }
});

function preferenceStore(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    async get(key) { return values.get(key) ?? null; },
    async set(key, value) { values.set(key, value); },
    async delete(key) { values.delete(key); },
    async keys() { return [...values.keys()]; },
  };
}

test('preset preference persists per host and explicit default removes the saved preference', async () => {
  const hostA = makeFakeHost(); const hostB = makeFakeHost({ hostId: 'host-b', hostName: 'B' });
  const keyA = presetPreferenceKey(hostA);
  const keyB = presetPreferenceKey(hostB);
  const storage = preferenceStore({ [keyA]: 'default' });
  const { state } = await fixture({ hosts: [hostA, hostB] }, storage);
  try {
    assert.equal(state().createPreset, 'default');
    await state().selectHost(hostB.hostId); await tick();
    assert.equal(state().createPreset, undefined);
    state().setCreatePreset('default'); await tick();
    assert.equal(storage.values.get(keyB), 'default');
    await state().selectHost(hostA.hostId); await tick();
    assert.equal(state().createPreset, 'default');
    state().setCreatePreset(undefined); await tick();
    assert.equal(storage.values.has(keyA), false);
    assert.equal(storage.values.get(keyB), 'default');
  } finally { state().dispose(); }
});

test('late preference hydration never overwrites a newer user selection', async () => {
  const wait = deferred(); const storage = preferenceStore();
  storage.get = key => key.startsWith('dsh-mobile.create-preset.') ? wait.promise : Promise.resolve(null);
  const { state } = await fixture({}, storage);
  try {
    assert.equal(state().presetPreferenceLoading, true);
    state().setCreatePreset('default');
    wait.resolve('old-preset'); await tick();
    assert.equal(state().createPreset, 'default');
    assert.equal(state().presetPreferenceLoading, false);
    assert.equal(await state().createSession(), true);
  } finally { state().dispose(); }
});

test('home creation waits for preference hydration before selecting a preset', async () => {
  const wait = deferred(); const storage = preferenceStore(); storage.get = key => key.startsWith('dsh-mobile.create-preset.') ? wait.promise : Promise.resolve(null);
  const { deps, state } = await fixture({}, storage);
  try {
    const create = state().createSession(); await tick();
    assert.equal(deps.client.calls.some((call) => call.method === 'createSession'), false);
    wait.resolve('default');
    assert.equal(await create, true);
    assert.equal(await state().sendChatMessage('first message', 'queue'), true);
    assert.equal(deps.client.calls.find((call) => call.method === 'createSession').args.agentPreset, 'default');
  } finally { state().dispose(); }
});

test('failed preference hydration blocks creation until the user explicitly chooses a default', async () => {
  const storage = preferenceStore(); storage.get = async key => { if (key.startsWith('dsh-mobile.create-preset.')) throw new Error('preference read failed'); return null; };
  const { deps, state } = await fixture({}, storage);
  try {
    assert.equal(await state().createSession(), false);
    assert.match(state().controlsError, /preference read failed/);
    assert.equal(deps.client.calls.some((call) => call.method === 'createSession'), false);
    state().setCreatePreset(undefined);
    assert.equal(await state().createSession(), true);
  } finally { state().dispose(); }
});

test('a stale saved preset cannot silently fall back to a host default', async () => {
  const host = makeFakeHost(); const storage = preferenceStore({ [presetPreferenceKey(host)]: 'removed-preset' });
  const { deps, state } = await fixture({}, storage);
  try {
    assert.equal(state().createPreset, 'removed-preset');
    assert.equal(await state().createSession(), false);
    assert.match(state().controlsError, /不支持所选预设/);
    assert.equal(deps.client.calls.some((call) => call.method === 'createSession'), false);
  } finally { state().dispose(); }
});

test('a late old-host preset read cannot overwrite the new host preference', async () => {
  const hostA = makeFakeHost(); const hostB = makeFakeHost({ hostId: 'host-b', hostName: 'B' });
  const keyA = presetPreferenceKey(hostA);
  const wait = deferred(); const storage = preferenceStore({ [presetPreferenceKey(hostB)]: 'default' });
  const get = storage.get.bind(storage);
  storage.get = (key) => key === keyA ? wait.promise : get(key);
  const { state } = await fixture({ hosts: [hostA, hostB] }, storage);
  try {
    await state().selectHost(hostB.hostId); await tick();
    wait.resolve('old-preset'); await tick();
    assert.equal(state().createPreset, 'default');
    assert.equal(state().presetPreferenceLoading, false);
  } finally { state().dispose(); }
});

test('a new draft lists workspace skills and does not execute commands before a session exists', async () => {
  const { deps, state } = await fixture();
  try {
    deps.client.skillList = async (target) => {
      deps.client.calls.push({ method: 'skillList', args: target });
      return { skills: [{ name: 'obsidian-sync', description: 'notes', modelInvocable: true }] };
    };
    assert.equal(await state().createSession({ workspaceId: 'ws-1' }), true);
    const palette = await state().loadSessionPalette();
    assert.equal(palette.commands.length, 0);
    assert.match(palette.commandsError, /会话创建后/);
    assert.equal(palette.skills[0].name, 'obsidian-sync');
    assert.deepEqual(deps.client.calls.find((call) => call.method === 'skillList').args, { draft: true, workspaceId: 'ws-1' });
    assert.equal(deps.client.calls.some((call) => call.method === 'commandList'), false);
    await assert.rejects(state().executeSessionCommand({ requestId: 'r_01234567', name: 'compact' }), /电脑未连接/);
  } finally { state().dispose(); }
});

test('real client control methods are capability gated and use the normalized RPC arguments', async () => {
  const client = new AppClientImpl({ events: {} });
  const calls = [];
  const caps = ['control/catalog', 'session/settings/get', 'session/settings/update', 'session/projections'];
  client.connection = { isReady: true, hello: { caps }, rpc: async (method, args) => { calls.push([method, args]); return { method }; } };
  assert.deepEqual(client.capabilities, caps);
  await client.controlCatalog(); await client.sessionSettings('s'); await client.updateSessionSettings({ sessionId: 's', permission: 'ask' });
  await client.sessionProjections('s');
  assert.deepEqual(calls.map(([method]) => method), caps);
  assert.equal(typeof client.createWorkspace, 'undefined');
  assert.equal(typeof client.renameWorkspace, 'undefined');
  assert.equal(typeof client.removeWorkspace, 'undefined');
  client.connection.hello.caps = [];
  assert.equal(await client.controlCatalog(), null); assert.equal(await client.sessionSettings('s'), null);
  const before = calls.length;
  await assert.rejects(client.updateSessionSettings({ sessionId: 's', permission: 'ask' }), /不支持/);
  await assert.rejects(client.sessionProjections('s'), /不支持/);
  assert.equal(calls.length, before);
});
