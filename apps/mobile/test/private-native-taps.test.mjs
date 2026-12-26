import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import * as navigation from '../src/store/notification-navigation.ts';

const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const load = compileFunction(ts.transpileModule(read('src/native/platform-notification-taps.ts'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, ['require', 'exports']);
const destination = { kind: 'bot-confirm', nodeId: `bn_${'2'.repeat(32)}`, botId: 'coder', threadId: 'original', confirmId: 'third' };
const id = `bpe_${'3'.repeat(64)}`;
const flush = () => new Promise(resolve => setImmediate(resolve));
function fixture(t, patch = {}, onAck, enabled = true, login = 'alice') {
  const AppState = { currentState: 'active', addEventListener: () => ({ remove() {} }) };
  const taps = {};
  load(name => name === 'react-native' ? { AppState } : name.endsWith('notification-navigation.ts') ? navigation : { PRIVATE_CHAT_V2: enabled }, taps);
  const action = { actionId: 'open-hint', eventId: 'nonce', id, expiresAt: Date.now() + 10_000, eventDestination: destination, ...patch };
  const opens = [], ack = [];
  const scope = { login };
  const native = { addListener: (_, refresh) => { scope.refresh = refresh; return { remove() {} }; },
    drainNotificationActions: async () => scope.login && !ack.length ? [action] : [],
    ackNotificationActions: async ids => { ack.push(...ids); onAck?.(scope); } };
  const stop = taps.createPlatformNotificationTaps(native, () => scope.login)(assert.fail, (...args) => opens.push(args));
  t.after(stop);
  return { stop, opens, ack, scope };
}

test('verified login wakes the active observer after cold launch only once', async t => {
  const f = fixture(t, {}, undefined, true, null);
  await flush();
  assert.deepEqual(f.opens, []);
  assert.deepEqual(f.ack, []);
  f.scope.login = 'alice';
  f.scope.refresh();
  f.scope.refresh();
  await flush();
  assert.deepEqual(f.ack, ['nonce']);
  assert.equal(f.opens.length, 1);
  assert.equal(f.opens[0][4], true);
});

for (const actionId of ['open', 'open-hint']) test(`${actionId} drains original non-first card and fences delayed visibility`, async t => {
  const f = fixture(t, { actionId });
  await flush();
  assert.deepEqual(f.ack, ['nonce']);
  assert.equal(f.opens.length, 1);
  const [target, expiresAt, current, eventId] = f.opens[0];
  assert.deepEqual(target, destination);
  assert.equal(eventId, id);
  assert.ok(expiresAt > Date.now());
  const results = [];
  const intent = navigation.approvalNavigation(target, 1, current, result => results.push(result));
  assert.equal(intent.confirmId, 'third');
  assert.deepEqual(results, []);
  f.scope.login = 'bob';
  intent.finish('visible');
  assert.deepEqual(results, ['cancelled']);
});

test('drop account switch during ack, expired hints, cancelled startup and non-card targets', async t => {
  const switched = fixture(t, {}, scope => { scope.login = 'bob'; });
  const cancelled = fixture(t);
  const disabled = fixture(t, {}, undefined, false);
  cancelled.stop();
  const invalid = [{ expiresAt: Date.now() - 1 }, { expiresAt: NaN }, { eventDestination: { ...destination, threadId: undefined } },
    { eventDestination: { ...destination, kind: 'bot-chat' } }, { eventDestination: { ...destination, confirmId: '' } }].map(p => fixture(t, p));
  await flush();
  for (const f of [switched, cancelled, disabled, ...invalid]) assert.deepEqual(f.opens, []);
});

test('Android production intent capture, login recovery, cancellation and JS navigation use the same inbox', () => {
  const path = 'modules/dsh-mobile-native/android/src/main/java/dev/dshmobile/nativemod/';
  const native = read(path + 'CetusNotifications.kt');
  const bridge = read(path + 'DshMobileNativeModule.kt');
  for (const name of ['restore', 'capture', 'login', 'drain', 'ack', 'cancel']) assert.ok(native.includes(`approvalTaps.${name}(`), name);
  assert.ok(native.includes('action.optString("processEpoch") != platformInbox.processEpoch'));
  assert.ok(bridge.includes('notifications().cancelEventNotification('));
  assert.ok(bridge.includes('notifications().captureActivityIntent(appContext.currentActivity?.intent)'));
  assert.ok(read('src/screens/AppNavigator.tsx').includes('notificationCenter?.isRevoked('));
});
