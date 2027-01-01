import assert from 'node:assert/strict';
import test from 'node:test';
import { validateBotRuntimeConfig } from '../lib/config.js';
import { ToolTraces } from '../lib/tool-trace.js';

const empty = { schemaVersion: 1, state: 'unavailable' };
const result = { schemaVersion: 1, state: 'available', modelRequests: 1, discoveries: 0, businessCalls: 0,
  elapsedMs: 1, events: [], truncated: false };

test('independent trace opt-in needs private records, never enables approval or work lookup', () => {
  const config = privateChat => validateBotRuntimeConfig({ nodeId: `bn_${'1'.repeat(32)}`, platformId: 'plat_1',
    platformOrigin: 'https://example.test', dataDir: '/tmp/cetus-cfg-test', privateChat });
  assert.equal(config().privateChat.toolTrace, undefined);
  assert.throws(() => config({ toolTrace: 'true' }));
  assert.throws(() => config({ records: false, toolTrace: true }));
  const on = config({ approval: false, toolTrace: true });
  assert.equal(on.privateChat.toolTrace, true);
  assert.equal(on.privateChat.approval, false);
  assert.ok(!on.readToolTrial?.enabled);
});

test('only 20 most recent turns survive; reads never refresh expiry or mutate the engine result', () => {
  let now = 0;
  const traces = new ToolTraces(() => now, () => 'original');
  const late = traces.begin('thread', '0');
  for (let i = 1; i <= 20; i++) traces.begin('thread', String(i))(String(i), result);
  late('0', result);
  assert.deepEqual(traces.read('thread', '0'), empty);
  assert.deepEqual(traces.read('other', '1'), empty);
  now = 1_799_999;
  for (let i = 1; i <= 20; i++) {
    assert.deepEqual(traces.read('thread', String(i)), result);
    assert.notEqual(traces.read('thread', String(i)), result);
  }
  now++;
  assert.deepEqual(traces.read('thread', '20'), empty);
});

test('thread reset, auth revision, expiry, malformed snapshots and late completions fail closed', () => {
  let now = 0, grant = 'A';
  const traces = new ToolTraces(() => now, () => grant);
  const late = traces.begin('one', 'a');
  traces.begin('two', 'b')('b', result);
  traces.clear('one');
  late('a', result);
  assert.deepEqual(traces.read('one', 'a'), empty);
  assert.deepEqual(traces.read('two', 'b'), result);
  const changed = traces.begin('two', 'c');
  grant = 'B';
  changed('c', result);
  grant = 'A';
  for (const id of ['b', 'c']) assert.deepEqual(traces.read('two', id), empty);
  traces.begin('two', 'd')('d', { ...result, body: 'private' });
  assert.deepEqual(traces.read('two', 'd'), empty);
  const expired = traces.begin('two', 'e');
  now += 1_800_000;
  expired('e', result);
  assert.deepEqual(traces.read('two', 'e'), empty);
  grant = undefined;
  assert.equal(traces.begin('two', 'f'), undefined);
});
