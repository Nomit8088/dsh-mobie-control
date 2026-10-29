import test from 'node:test';
import assert from 'node:assert/strict';
import { buildModelSelection, canApplyConfig, commitModelSelection, modelEffortLabel } from '../src/ui/codex/model-selection.ts';

const reasoning = { id: 'reasoning', provider: 'p', model: 'r', label: 'Reasoner', reasoningEfforts: ['low', 'high'] };
const plain = { id: 'plain', provider: 'p', model: 'plain', label: 'Plain' };
const scope = { hostId: 'host-1', generation: 7, sessionId: 'session-1', mode: 'session' };
function fixture(mode = 'session', overrides = {}) {
  let state = {
    currentHostId: scope.hostId, activeSessionId: scope.sessionId,
    phase: { kind: 'ready', generation: scope.generation },
    controlsLoading: false, controlsSaving: false, creatingSession: false, sending: false,
    sessionSettings: { sessionId: scope.sessionId, running: false, blank: false },
    controlCatalog: { models: [reasoning, plain], canSelectModel: true }, ...overrides,
  };
  const writes = [];
  return {
    scope: { ...scope, mode }, writes,
    actions: {
      getState: () => state,
      setCreateModel: (value) => { writes.push(['new', value]); },
      updateSessionSettings: async (patch) => { writes.push(['session', patch]); return true; },
    },
    update: (patch) => { state = { ...state, ...patch }; },
  };
}

test('model and explicit effort are committed together exactly once in both modes', async () => {
  for (const mode of ['new', 'session']) {
    const f = fixture(mode);
    assert.equal(await commitModelSelection(f.actions, f.scope, reasoning, 'high'), true);
    const model = { provider: 'p', model: 'r', reasoningEffort: 'high' };
    assert.deepEqual(f.writes, mode === 'new' ? [['new', model]] : [['session', { model }]]);
  }
});

test('choosing default removes any previous effort and supports models without reasoningEfforts', async () => {
  for (const option of [reasoning, plain, { ...plain, reasoningEfforts: [] }]) {
    const f = fixture('session');
    f.update({ sessionSettings: { sessionId: scope.sessionId, running: false, model: { provider: 'p', model: 'r', reasoningEffort: 'high' } } });
    assert.equal(await commitModelSelection(f.actions, f.scope, option), true);
    assert.deepEqual(f.writes, [['session', { model: { provider: option.provider, model: option.model } }]]);
  }
  assert.equal(modelEffortLabel(undefined), '模型默认');
  assert.equal(modelEffortLabel({ provider: 'p', model: 'r' }), '模型默认');
  assert.equal(modelEffortLabel({ provider: 'p', model: 'r', reasoningEffort: 'high' }), 'high');
});

test('an effort named default remains an explicit catalog value', () => {
  const option = { ...reasoning, reasoningEfforts: ['default'] };
  assert.deepEqual(buildModelSelection(option, 'default'), { provider: 'p', model: 'r', reasoningEffort: 'default' });
  assert.deepEqual(buildModelSelection(option), { provider: 'p', model: 'r' });
});

test('unsupported efforts and cross-model carryover cannot be submitted', async () => {
  for (const [option, effort] of [[reasoning, 'removed'], [plain, 'high']]) {
    const f = fixture();
    assert.equal(await commitModelSelection(f.actions, f.scope, option, effort), false);
    assert.deepEqual(f.writes, []);
  }
});

test('host default is available only for new sessions and clears the whole selection', async () => {
  const f = fixture('new', { controlCatalog: null });
  assert.equal(await commitModelSelection(f.actions, f.scope, undefined), true);
  assert.deepEqual(f.writes, [['new', undefined]]);
  const session = fixture();
  assert.equal(await commitModelSelection(session.actions, session.scope, undefined), false);
  assert.deepEqual(session.writes, []);
});

test('busy or loading state blocks explicit and default submissions in both modes', async () => {
  for (const mode of ['new', 'session']) {
    for (const flag of ['controlsLoading', 'controlsSaving', 'creatingSession', 'sending']) {
      const f = fixture(mode, { [flag]: true });
      assert.equal(canApplyConfig(f.actions.getState(), f.scope), false);
      assert.equal(await commitModelSelection(f.actions, f.scope, reasoning, 'low'), false);
      assert.equal(await commitModelSelection(f.actions, f.scope, undefined), false);
      assert.deepEqual(f.writes, []);
    }
  }
});

test('unread, mismatched, missing, and running sessions block changes', async () => {
  for (const sessionSettings of [null, { sessionId: 'other', running: false }, { sessionId: scope.sessionId, running: true }]) {
    const f = fixture('session', { sessionSettings });
    assert.equal(await commitModelSelection(f.actions, f.scope, reasoning, 'high'), false);
    assert.deepEqual(f.writes, []);
  }
  const missing = fixture('session', { activeSessionId: null, sessionSettings: null });
  assert.equal(await commitModelSelection(missing.actions, { ...missing.scope, sessionId: null }, reasoning), false);
});

test('old picker callbacks cannot affect another host, connection generation, session, or offline state', async () => {
  for (const mode of ['new', 'session']) {
    for (const change of [
      { currentHostId: 'host-2' }, { phase: { kind: 'ready', generation: 8 } },
      { activeSessionId: 'session-2' }, { phase: { kind: 'offline' } },
    ]) {
      const f = fixture(mode); f.update(change);
      assert.equal(await commitModelSelection(f.actions, f.scope, reasoning, 'high'), false);
      assert.equal(await commitModelSelection(f.actions, f.scope, undefined), false);
      assert.deepEqual(f.writes, []);
    }
  }
});

test('catalog refresh must still permit the same model identity and chosen effort', async () => {
  for (const controlCatalog of [null,
    { models: [reasoning], canSelectModel: false },
    { models: [], canSelectModel: true },
    { models: [{ ...reasoning, model: 'reassigned' }], canSelectModel: true },
    { models: [{ ...reasoning, reasoningEfforts: ['low'] }], canSelectModel: true },
  ]) {
    const f = fixture(); f.update({ controlCatalog });
    assert.equal(await commitModelSelection(f.actions, f.scope, reasoning, 'high'), false);
    assert.deepEqual(f.writes, []);
  }
});

test('draft configuration callbacks cannot apply to a new draft, binding, or frozen selection', async () => {
  const draftScope = { ...scope, mode: 'new', sessionId: null, draftId: 'draft-1', bindingId: 'binding-1' };
  for (const change of [
    { localDraft: { id: 'draft-2' } },
    { localDraft: null },
    { localDraft: { id: 'draft-1', selection: {} } },
    { hosts: [{ binding: { hostId: scope.hostId, bindingId: 'binding-2' } }] },
  ]) {
    const f = fixture('new', { activeSessionId: null, localDraft: { id: 'draft-1' }, hosts: [{ binding: { hostId: scope.hostId, bindingId: 'binding-1' } }] });
    assert.equal(canApplyConfig(f.actions.getState(), draftScope), true);
    f.update(change);
    assert.equal(await commitModelSelection(f.actions, draftScope, reasoning, 'high'), false);
    assert.equal(await commitModelSelection(f.actions, draftScope, undefined), false);
    assert.deepEqual(f.writes, []);
  }
});

test('failed session updates remain failed without a second write or fallback', async () => {
  const f = fixture();
  f.actions.updateSessionSettings = async (patch) => { f.writes.push(patch); return false; };
  assert.equal(await commitModelSelection(f.actions, f.scope, reasoning, 'high'), false);
  assert.equal(f.writes.length, 1);
});
