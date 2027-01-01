import test from 'node:test';
import assert from 'node:assert/strict';
import { ReadQueue } from '../lib/engine/read-queue.js';

const free = () => {};
const signal = new AbortController().signal;
const single = { source: 'a', limit: 1 };
const tick = () => new Promise(resolve => setImmediate(resolve));

for (const mode of ['serial','mutex','unregistered','abort','full']) {
  test(`停止等待后物理读取仍占位 ${mode}`, { timeout: 2000 }, async t => {
    const queue = new ReadQueue(Date.now), start = Date.now(), calls = [], wait = Promise.withResolvers();
    const mark = name => calls.push([name, Date.now() - start]);
    const controller = new AbortController();
    const first = mode === 'mutex' ? { ...single, resource:'screen' } : mode === 'unregistered' ? { source:'b' } : single;
    const next = mode === 'mutex' ? { source:'b', resource:'screen', limit:2 } : mode === 'full' ? {source:'d', limit:2} : single;
    const others = mode === 'full' ? ['b','c'].map(source => queue.run({ source, limit:2 }, source, signal, free, () => wait.promise)) : [];
    const running = queue.run(first, 'old', controller.signal, free, async stop => {
      mark('first-start'); await wait.promise; assert.ok(stop.aborted); mark('first-end'); return 'late';
    }, 20);
    const queued = queue.run(next, 'new', signal, free, async () => { mark('next-start'); return 'new'; }, 300);
    if (mode === 'abort') controller.abort();
    await assert.rejects(running, { name: mode === 'abort' ? 'AbortError' : 'TimeoutError' });
    await assert.rejects(queue.run(first, 'old', signal, free, async () => mark('retry')));
    await tick(); assert.deepEqual(calls.map(c => c[0]), ['first-start']);
    wait.resolve(); assert.equal(await queued, 'new'); await Promise.all(others);
    assert.deepEqual(calls.map(c => c[0]), ['first-start','first-end','next-start']);
    t.diagnostic(JSON.stringify(calls)); queue.close();
  });
}

test('不响应停止的读取不阻塞回合结束，等待项独立超时、失权或取消', async t => {
  for (const mode of ['timeout','abort','revoke','close']) {
    const q = new ReadQueue(Date.now), gate = Promise.withResolvers(), ac = new AbortController();
    let access = true, sent = 0;
    const first = q.run(single, 'running', signal, free, () => { sent++; return gate.promise; }, 10);
    const queued = q.run(single, 'queued', ac.signal, () => { if (!access) throw Error('revoked'); }, async () => sent++, 50);
    await assert.rejects(first, { name:'TimeoutError' });
    if (mode === 'abort') ac.abort();
    if (mode === 'revoke') { access = false; gate.resolve(); }
    if (mode === 'close') q.close();
    await assert.rejects(queued, mode === 'timeout' ? {name:'TimeoutError'} : mode === 'revoke' ? /revoked/ : {name:'AbortError'});
    assert.equal(sent, 1); q.close(); gate.resolve(); await tick(); assert.equal(sent, 1);
    t.diagnostic(`${mode} sent=${sent}`);
  }
});

test('排队共用回合截止时间，独立相同动作只共享在途结果', async () => {
  let clock = 0, calls = 0;
  const q = new ReadQueue(() => clock), gate = Promise.withResolvers();
  const read = key => q.run(single, key, signal, free, async () => { calls++; return gate.promise; });
  clock = 29000;
  const done = Promise.allSettled([read('a'), read('a'), read('b')]);
  clock += 1001; gate.resolve('late');
  assert.equal(calls, 1);
  assert.deepEqual((await done).map(x => x.reason?.name), Array(3).fill('TimeoutError'));
  assert.equal(calls, 1); q.close();
});
