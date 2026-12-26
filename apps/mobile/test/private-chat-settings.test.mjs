import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import { BOT_CAP_CORE, BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_REPLY_ACTIONS, BOT_CAP_DISPATCH_CONFIG } from '@dsh-mobile/protocol';
import * as flags from '../src/chat/private-chat-variant.ts';
import { createTaskHarness } from './support/bot-task-harness.mjs';

test('device preferences persist, take effect at next launch, and gate actual offers after module import', async t => {
  let raw = null;
  const store = { get: async () => raw, set: async (_, value) => { raw = value; } };
  const launch = () => flags.initPrivateChatSettings(store);
  const check = async (chat, actions, dispatch) => {
    const h = await createTaskHarness(t, { caps: [BOT_CAP_CORE] });
    await h.store.openBot(h.nodeId, h.botId);
    const caps = h.observedOffers[0].caps;
    assert.deepEqual([flags.PRIVATE_CHAT_V2, flags.REPLY_ACTIONS, flags.DISPATCH_CONFIG], [chat, actions, dispatch]);
    assert.deepEqual([BOT_CAP_PRIVATE_RECORDS, BOT_CAP_PRIVATE_APPROVAL, BOT_CAP_REPLY_ACTIONS, BOT_CAP_DISPATCH_CONFIG]
      .map(cap => caps.includes(cap)), [chat, chat, actions, dispatch]);
  };
  await launch();
  const { chat, actions, dispatch } = flags.effectivePrivateChat({ chat: true, actions: true, dispatch: true });
  await check(chat, actions, dispatch);
  for (const [name, states] of [['dispatch', [chat, actions, false]], ['actions', [chat, false, false]], ['chat', [false, false, false]]]) {
    await flags.savePrivateChatSetting(name, false);
    await check(chat, actions, dispatch);
    await launch();
    await check(...states);
    await flags.savePrivateChatSetting(name, true);
    await launch();
    await check(chat, actions, dispatch);
  }
});

test('unreadable preferences fail closed and rejected writes do not show a saved switch', async () => {
  const bad = { get: async () => '{"chat":"true"}', set: async () => { throw Error('disk'); } };
  await flags.initPrivateChatSettings(bad);
  assert.equal(flags.PRIVATE_CHAT_V2, false);
  assert.match(flags.getPrivateChatSettings().error, /读取/);
  if (flags.privateChatBuild.chat) {
    await flags.savePrivateChatSetting('chat', true);
    assert.equal(flags.getPrivateChatSettings().saved.chat, false);
    assert.match(flags.getPrivateChatSettings().error, /保存失败/);
    assert.equal(flags.getPrivateChatSettings().busy, false);
  }
});

test('settings switches explain build limits and preserve a disabled child when restoring the parent', async () => {
  const source = readFileSync(new URL('../src/screens/SettingsScreen.tsx', import.meta.url), 'utf8');
  const from = source.indexOf('function PrivateChatSettings()');
  assert.match(source.slice(0, from), /<PrivateChatSettings \/>/);
  const body = ts.transpileModule(source.slice(from, source.indexOf('const settingsStyles', from)), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const jsx = (_, props) => props;
  const env = { ...flags, require: () => ({ jsx, jsxs: jsx }), exports: {}, useSyncExternalStore: (_, get) => get(),
    ManagementRow: 'row', ManagementGroup: 'group', CodexSwitch: 'switch' };
  await flags.initPrivateChatSettings({ get: async () => null, set: async () => {} });
  const render = () => compileFunction(body + '\nreturn PrivateChatSettings();', Object.keys(env))(...Object.values(env));
  const switches = () => render().children.map(row => row.value);
  assert.deepEqual(switches().map(s => s.accessibilityLabel), ['新版私聊', '回复快捷操作', '派发前配置']);
  if (!Object.values(flags.privateChatBuild).every(Boolean)) {
    const blocked = Object.values(flags.privateChatBuild).indexOf(false);
    assert.match(switches()[blocked].accessibilityHint, /安装包/);
    assert.ok(switches().slice(blocked).every(s => s.disabled && !s.value));
    return;
  }
  const change = async (index, value) => {
    switches()[index].onValueChange(value);
    assert.ok(switches().every(s => s.disabled));
    await Promise.resolve();
  };
  await change(2, false);
  await change(0, false);
  assert.ok(switches().slice(1).every(s => s.disabled && !s.value));
  await change(0, true);
  assert.deepEqual(switches().map(s => s.value), [true, true, false]);
  assert.match(render().hint, /重新启动/);
});
