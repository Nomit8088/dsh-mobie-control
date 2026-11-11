/** Execute the real configuration component; mock only React hooks, native leaves and the store provider. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { codexColors } from '../src/ui/codex/palette.ts';

const componentUrl = new URL('../src/ui/codex/DshControlPanel.tsx', import.meta.url).href;
const paletteUrl = new URL('../src/ui/codex/palette.ts', import.meta.url).href;
const stubUrl = 'live-permission-test:native';
const runtimeKey = '__livePermissionUiTest';
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === componentUrl && !['./model-selection.ts', './permission-labels.ts', 'react/jsx-runtime'].includes(specifier)) {
      return { url: stubUrl, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === stubUrl) return { format: 'module', shortCircuit: true, source: `
      const runtime=()=>globalThis.${runtimeKey};
      export const useState=initial=>runtime().useState(initial);
      export const useEffect=(effect,deps)=>runtime().useEffect(effect,deps);
      export const useAppStore=selector=>selector(runtime().state);
      export const useAppStoreApi=()=>runtime().store;
      export const useCodexColors=()=>runtime().colors;
      export const Alert={alert:(...args)=>runtime().alerts.push(args)};
      export const Text='Text',View='View',ActionButton='ActionButton',DshConfigBar='DshConfigBar',
        DshSelectionSheet='DshSelectionSheet',NativeSelectSheet='NativeSelectSheet',
        InfoIcon='InfoIcon',PermissionAutoReviewIcon='PermissionAutoReviewIcon',
        PermissionFullAccessIcon='PermissionFullAccessIcon',PermissionReadOnlyIcon='PermissionReadOnlyIcon',
        PermissionWorkspaceWriteIcon='PermissionWorkspaceWriteIcon',WorkspaceActivityBadges='WorkspaceActivityBadges';
      export const text=(fontSize,options={})=>({fontSize,...options});
      export {metrics} from ${JSON.stringify(paletteUrl)};
      export const isPendingRespondable=()=>false,pendingCreateWorkspace=()=>undefined,
        workspaceActivity=()=>({byKey:new Map()}),workspaceActivityBadges=()=>[],UNGROUPED_KEY='ungrouped';
    ` };
    if (url === componentUrl) return { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: true },
    }).outputText };
    return next(url, context);
  },
});
let DshSessionConfig;
try { ({ DshSessionConfig } = await import(componentUrl)); } finally { hooks.deregister(); }

function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (tree === null || typeof tree !== 'object') return [];
  return [tree, ...nodes(tree.props?.children)];
}
function fixture({ mode = 'session', ...overrides } = {}) {
  const runtime = {
    colors: codexColors('dark'), alerts: [], calls: [], slots: [], cursor: 0, effects: [], dirty: false,
    useState(initial) {
      const index = this.cursor++;
      if (!(index in this.slots)) this.slots[index] = { value: initial };
      const slot = this.slots[index];
      return [slot.value, value => { slot.value = typeof value === 'function' ? value(slot.value) : value; this.dirty = true; }];
    },
    useEffect(effect, deps) {
      const index = this.cursor++;
      const previous = this.slots[index];
      if (previous && deps.every((value, i) => Object.is(value, previous[i]))) return;
      this.slots[index] = deps;
      this.effects.push(effect);
    },
  };
  runtime.state = {
    phase: { kind: 'ready', generation: 1 }, currentHostId: 'host-a', activeSessionId: mode === 'new' ? null : 'session-a',
    hosts: [{ binding: { hostId: 'host-a', bindingId: 'binding-a' } }],
    controlsLoading: false, controlsSaving: false, creatingSession: false, sending: false, localDraft: null, routes: [{ name: 'chat' }],
    sessionSettings: { sessionId: 'session-a', running: true, blank: false, permission: 'workspace-write' },
    controlCatalog: {
      models: [{ id: 'p/m', provider: 'p', model: 'm', label: 'Model' }], presets: [],
      permissions: [{ id: 'workspace-write', label: 'Workspace Write' }, { id: 'danger-full-access', label: 'Full access' }],
      canSelectPermission: true, canSelectModel: true, canSelectPreset: false,
    },
    refreshControlCatalog: async () => {}, refreshSessionSettings: async () => {},
    updateSessionSettings: async patch => { runtime.calls.push(patch); return true; },
    setCreatePermission: permission => { runtime.calls.push({ permission }); },
    ...overrides,
  };
  runtime.store = { getState: () => runtime.state };
  let tree;
  function render() {
    globalThis[runtimeKey] = runtime;
    let passes = 0;
    do {
      assert.ok(passes++ < 10, 'effects must settle');
      runtime.dirty = false; runtime.cursor = 0; runtime.effects = [];
      tree = DshSessionConfig({ mode });
      for (const effect of runtime.effects) effect();
    } while (runtime.dirty);
    return tree;
  }
  const find = type => nodes(tree).find(node => node.type === type)?.props;
  const item = key => find('DshConfigBar').items.find(row => row.key === key);
  function openPermission() {
    render();
    assert.equal(item('permission').disabled, false);
    item('permission').onPress(); render();
    return find('NativeSelectSheet');
  }
  async function confirm() {
    const alert = runtime.alerts.at(-1);
    assert.ok(alert, 'selection must open a confirmation');
    assert.equal(alert[0], '确认启用完全权限？');
    const action = alert[2].find(button => button.text === '启用完全权限');
    assert.equal(action.style, 'destructive');
    action.onPress();
    await new Promise(resolve => setImmediate(resolve));
    render();
  }
  return { runtime, render, find, item, openPermission, confirm };
}

test('running and sending sessions can confirm full permissions while model changes remain blocked', async () => {
  const f = fixture({ sending: true });
  const sheet = f.openPermission();
  assert.equal(f.item('model').disabled, true);
  assert.equal(sheet.visible, true);
  assert.equal(sheet.busy, false);
  assert.equal(sheet.rows.find(row => row.id === 'danger-full-access').disabled, false);
  sheet.onSelect('danger-full-access');
  assert.deepEqual(f.runtime.calls, [], 'no mutation before explicit confirmation');
  await f.confirm();
  assert.deepEqual(f.runtime.calls, [{ permission: 'danger-full-access' }]);
  assert.equal(f.find('NativeSelectSheet').visible, false);

  const model = fixture();
  model.render(); model.item('model').onPress(); model.render();
  const modelSheet = model.find('DshSelectionSheet');
  assert.equal(modelSheet.options.find(row => row.id === 'model:p/m').disabled, true);
  await modelSheet.onSelect('model:p/m');
  assert.deepEqual(model.runtime.calls, []);
});

test('generation beginning after the permission confirmation opens does not invalidate the selection', async () => {
  const f = fixture({ sessionSettings: { sessionId: 'session-a', running: false, blank: false } });
  f.openPermission().onSelect('danger-full-access');
  f.runtime.state.sending = true;
  f.runtime.state.sessionSettings.running = true;
  await f.confirm();
  assert.deepEqual(f.runtime.calls, [{ permission: 'danger-full-access' }]);
});

test('deferred confirmations recheck host, binding, connection, session and loading guards', async () => {
  for (const invalidate of [
    state => { state.currentHostId = 'host-b'; },
    state => { state.hosts = [{ binding: { hostId: 'host-a', bindingId: 'binding-b' } }]; },
    state => { state.phase = { kind: 'ready', generation: 2 }; },
    state => { state.phase = { kind: 'offline' }; },
    state => { state.activeSessionId = 'session-b'; },
    state => { state.sessionSettings = { sessionId: 'session-b', running: true, blank: false }; },
    state => { state.sessionSettings = null; },
    state => { state.controlsLoading = true; },
    state => { state.controlsSaving = true; },
    state => { state.creatingSession = true; },
    state => { state.controlCatalog = null; },
    state => { state.controlCatalog = { ...state.controlCatalog, canSelectPermission: false }; },
    state => { state.controlCatalog = { ...state.controlCatalog, permissions: [] }; },
  ]) {
    const f = fixture({ sending: true });
    f.openPermission().onSelect('danger-full-access');
    invalidate(f.runtime.state);
    await f.confirm();
    assert.deepEqual(f.runtime.calls, []);
  }
});

test('missing session settings or permission capability disables permission rows', () => {
  for (const overrides of [
    { sessionSettings: null },
    { sessionSettings: { sessionId: 'session-b', running: true, blank: false } },
    { controlCatalog: null },
  ]) {
    const f = fixture(overrides);
    const sheet = f.openPermission();
    assert.ok(sheet.rows.every(row => row.disabled));
    sheet.onSelect('danger-full-access');
    assert.equal(f.runtime.alerts.length, 0);
    assert.deepEqual(f.runtime.calls, []);
  }
});

test('new-session permission settings retain sending and frozen draft guards', async () => {
  const busy = fixture({ mode: 'new', sending: true });
  busy.render();
  assert.equal(busy.item('permission').disabled, true);
  const frozen = fixture({ mode: 'new', routes: [{ name: 'draft' }], localDraft: { id: 'draft-a', selection: {} } });
  frozen.render();
  assert.equal(frozen.item('permission').disabled, true);

  for (const invalidate of [
    state => { state.sending = true; },
    state => { state.localDraft = { id: 'draft-b' }; },
    state => { state.localDraft.selection = {}; },
  ]) {
    const f = fixture({ mode: 'new', localDraft: { id: 'draft-a' } });
    f.openPermission().onSelect('danger-full-access');
    invalidate(f.runtime.state);
    await f.confirm();
    assert.deepEqual(f.runtime.calls, []);
  }
  const f = fixture({ mode: 'new' });
  f.openPermission().onSelect('danger-full-access');
  await f.confirm();
  assert.deepEqual(f.runtime.calls, [{ permission: 'danger-full-access' }]);
});
