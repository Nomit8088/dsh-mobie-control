import assert from 'node:assert/strict';
import test from 'node:test';
import { BotTaskSnapshotCache } from '../src/store/bot-task-cache.ts';

const locks = 'bot.dispatch.locks.v1', guard = 'bot.dispatch.locks.guard.v1';
function store() {
  const data = new Map();
  return { data, get: async k => data.get(k) ?? null, set: async (k,v) => data.set(k,v),
    async commitDispatchLocks(old, prior, raw, digest) {
      if ((data.get(locks) ?? null) !== old || (data.get(guard) ?? null) !== prior) throw Error('stale');
      data.set(locks,raw); data.set(guard,digest);
    } };
}
async function open(storage, key) {
  const cache = new BotTaskSnapshotCache(storage);
  await cache.init(null);
  cache.dispatchLocks.set(key.repeat(64),'a'.repeat(64));
  cache.dispatchLocks.set('a'.repeat(64),'pending');
  return cache;
}
test('native transaction refusal never falls back to individual writes', async () => {
  const storage = store(); storage.commitDispatchLocks = async () => { throw Error('disk full'); };
  const cache = await open(storage,'b');
  await assert.rejects(cache.saveDispatchLocks());
  assert.equal(storage.data.size,0);
});
test('CAS preserves the first writer across independent JS runtimes', async () => {
  const storage = store();
  const a = await open(storage,'b'), b = await open(storage,'c');
  await a.saveDispatchLocks(); await assert.rejects(b.saveDispatchLocks());
  assert.equal(JSON.parse(storage.data.get(locks))[0][0],'b'.repeat(64));
});

test('missing transaction support freezes dispatch, even with a working key/value writer', async () => {
  const storage = store(); delete storage.commitDispatchLocks;
  const cache = await open(storage,'b');
  await assert.rejects(cache.saveDispatchLocks(), /transaction unavailable/);
  assert.equal(cache.dispatchLocks.get('failed'),'1');
  assert.equal(storage.data.size,0);
});

test('two module instances sharing an atomic backend have one winner', async () => {
  const storage = store();
  const {BotTaskSnapshotCache: Other} = await import('../src/store/bot-task-cache.ts?runtime2');
  const a = await open(storage,'b'), b = new Other(storage);
  await b.init(null);
  b.dispatchLocks.set('c'.repeat(64),'d'.repeat(64));
  b.dispatchLocks.set('d'.repeat(64),'pending');
  const results = await Promise.allSettled([a.saveDispatchLocks(),b.saveDispatchLocks()]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length,1);
  const reopened = new Other(storage); await reopened.init(null);
  assert.deepEqual(reopened.dispatchLocks,results[0].status === 'fulfilled' ? a.dispatchLocks : b.dispatchLocks);
});
