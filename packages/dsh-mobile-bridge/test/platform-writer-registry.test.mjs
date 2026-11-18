import assert from 'node:assert/strict';
import test from 'node:test';
import { ProviderWriterRegistry } from '../src/platform-writer-registry.ts';

test('retired writer cannot use a replacement registration for the same owner', async () => {
  const registry = new ProviderWriterRegistry();
  const owner = {};
  const first = registry.register(owner);
  assert.throws(() => registry.register(owner), /already registered/);
  first.retire();
  const next = registry.register(owner);
  first.retire();
  await assert.rejects(first.run(async () => assert.fail()), /closed/);
  assert.equal(await next.run(async () => 1), 1);
  assert.equal(registry.status().registered, 1);
});

test('stopping rejects new work immediately and drains through physical completion or error', async () => {
  const registry = new ProviderWriterRegistry();
  const writer = registry.register({});
  const flush = Promise.withResolvers();
  const active = writer.run(() => flush.promise);
  const drain = registry.stop();
  let drained = false;
  void drain.then(() => { drained = true; });
  await assert.rejects(writer.run(async () => assert.fail()), /closed/);
  assert.equal(drained, false);
  const observed = assert.rejects(active, /flush failure/);
  flush.reject(new Error('flush failure'));
  await observed;
  await drain;
  assert.equal(registry.status().active, 0);
  assert.equal(registry.status().allWritersFenced, false);
});

test('unattributed disk changes close cooperative admission for the rest of the generation', async () => {
  const registry = new ProviderWriterRegistry();
  const writer = registry.register({});
  registry.observeUnattributedChange();
  assert.throws(() => registry.register({}), /closed/);
  await assert.rejects(writer.run(async () => assert.fail()), /closed/);
  assert.equal(registry.status().unattributed, true);
});
