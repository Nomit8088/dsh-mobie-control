import assert from 'node:assert/strict';
import test from 'node:test';
import { parseBotWorkViewFrame } from '@dsh-mobile/protocol';
import { workFile, workOrder, workSelection } from '../src/chat/work-order.ts';

const task = { ref: 'a', label: 'Mac · 销售表', observedAt: 30, evidence: ['ea'], artifact: 'unverified' };
const win = { ref: 'b', label: 'Windows · 销售表', observedAt: 10, evidence: ['eb'], artifact: 'readable', entryRef: 'fb' };
const mac = { ref: 'c', label: 'Mac · 销售表副本', observedAt: 20, evidence: ['ec'], artifact: 'declared', entryRef: 'fc' };
function view(items = [task, win, mac], patch = {}) {
  const frame = parseBotWorkViewFrame({ t: 'bot/work/view', schemaVersion: 1, threadId: 'main:demo:abc', requestId: 'q',
    seq: 1, phase: 'final', outcome: 'found', coverage: 'partial', viewRef: 'v', items, ...patch });
  assert.ok(frame);
  return frame;
}
const at = ordinal => ({ viewRef: 'v', ordinal });

test('双机同名销售表按手机展示顺序分别编号，任务和文件都回传协议原位', () => {
  const order = workOrder(view(undefined, { outcome: 'choose' }));
  assert.deepEqual(order.tasks.map(p => [p.ref, p.ordinal, p.fileOrdinal]), [['a', 1, undefined], ['b', 2, 1], ['c', 3, 2]]);
  assert.deepEqual(order.files, [order.tasks[1], order.tasks[2]]);
  for (const [text, expected] of [
    ['第一个呢？', 1], ['我说的是第二个，做完没？', 2], ['第二个的另一台电脑上那份呢？', 2],
    ['第一个文件发我看看', 2], ['刚才列表里第二份还有吗？', 3], ['第 ２ 项的文件', 2],
    ['不是第一份，是第二份', 3], ['第二项不对，改问第一项', 1], ['第一项，我说的是第二项', 2],
  ]) assert.deepEqual(workSelection(order, text), at(expected), text);
  for (const text of ['那份销售表', '另一台呢？', '昨天的任务']) assert.equal(workSelection(order, text), undefined);
  assert.equal(JSON.stringify(order).includes('销售表'), false);
});

test('部分结果更新和追加不换位，独立刷新反序不覆盖旧列表', () => {
  const initial = view([task, win], { phase: 'partial' });
  const first = workOrder(initial);
  const final = view([{ ...task, observedAt: 100, run: 'ended' }, win, mac], { seq: 2 });
  const order = workOrder(final, first);
  assert.deepEqual(order.tasks.slice(0, 2), first.tasks);
  assert.deepEqual(workSelection(order, '第一份'), at(2));
  assert.deepEqual(workOrder(final), order);
  const refreshed = workOrder(view([mac, win, task], { viewRef: 'w', requestId: 'r' }));
  assert.deepEqual(workSelection(refreshed, '第一份'), { viewRef: 'w', ordinal: 1 });
  initial.items.reverse();
  assert.deepEqual(workSelection(first, '第一份'), at(2));
  assert.equal(workSelection(first, '第二份'), 'choose');
  assert.equal(workOrder(view(undefined, { seq: 3 }), order), null);
});

test('同请求失序、缩短、换机、换入口或文件挤占原序均需重选', () => {
  const first = workOrder(view([task, win], { phase: 'partial' }));
  for (const patch of [{ seq: 1 }, { seq: 3 }, { requestId: 'r' }, { threadId: 'main:demo:other' }, { viewRef: 'w' }]) {
    assert.equal(workOrder(view(undefined, { seq: 2, ...patch }), first), null);
  }
  for (const items of [[win, task], [task], [task, { ...win, ref: 'other' }], [task, { ...win, entryRef: 'new' }],
    [{ ...task, artifact: 'declared' }, win], [task, { ...win, artifact: 'unverified' }]]) {
    assert.equal(workOrder(view(items, { seq: 2 }), first), null);
  }
  assert.equal(workOrder(view([], { coverage: 'complete', count: 0 })), null);
  assert.equal(workOrder({ outcome: 'choose', prompt: '请重新选择' }), null);
  assert.equal(workOrder({ outcome: 'unavailable' }), null);
});

test('丢失原序、超出可见范围、否定和歧义均不猜；序号限协议页内', () => {
  const order = workOrder(view());
  for (const text of ['第一项还是第二项？', '第一项和第二份', '不是第二个', '第二十一个', '第0份', '第4项', '第三份',
    '我说的是第一项还是第二项？', '不是第一份或第二份', '第一项，不是第二项', '第一项、第二项，改成第三项']) {
    assert.equal(workSelection(order, text), 'choose', text);
  }
  assert.equal(workSelection(null, '第二个的另一台电脑上那份呢？'), 'choose');
  assert.equal(workSelection(undefined, '刚才列表里第二份还有吗？'), 'choose');
  const page = workOrder(view(Array.from({ length: 20 }, (_, i) => ({ ...task, ref: `item${i}` }))));
  assert.deepEqual(workSelection(page, '第十一项'), at(11));
  assert.deepEqual(workSelection(page, '第二十个'), at(20));
});

test('清单只说明可查看，发我看看须由 App 按原入口重核权限和版本', () => {
  const [position, declared] = workOrder(view()).files;
  const proof = { ...position, authorized: true, version: 'v1', currentVersion: 'v1', opened: true };
  assert.equal(workFile(position, win), 'viewable');
  assert.equal(workFile(declared, mac), 'original');
  assert.equal(workFile(position, win, proof), 'open');
  for (const change of [{ authorized: false }, { version: '' }, { currentVersion: 'v2' }, { opened: false },
    { viewRef: 'w' }, { ordinal: 1 }, { ref: 'c' }, { entryRef: 'fc' }]) {
    assert.equal(workFile(position, win, { ...proof, ...change }), 'original');
  }
  for (const item of [{ ...win, entryRef: undefined }, { ...win, entryRef: 'new' }, { ...win, ref: 'new' },
    { ...win, artifact: 'unverified' }, { ...win, facts: [{ kind: 'pending', text: '待确认', evidence: ['eb'] }] }]) {
    assert.equal(workFile(position, item, proof), 'original');
  }
  for (const entryRef of ['fc', 'v', 'a', 'eb']) {
    const item = { ...win, entryRef };
    const duplicate = workOrder(view([task, item, mac]));
    assert.equal(workFile(duplicate.files[0], item, { ...proof, entryRef }), 'original');
  }
});

test('正文只认原件同版完整实读，缺失、版本变化、证据冲突均不能称已读', () => {
  const position = workOrder(view()).files[0];
  const proof = { ...position, authorized: true, version: 'v1', currentVersion: 'v1', opened: true, readVersion: 'v1', complete: true };
  const content = { kind: 'content', text: '原件内容', evidence: ['eb'] };
  const item = { ...win, facts: [content] };
  assert.equal(workFile(position, item, proof), 'read');
  assert.equal(workFile(position, item), 'viewable');
  assert.equal(workFile(position, win, proof), 'original');
  for (const change of [{ complete: false }, { readVersion: 'v2' }, { currentVersion: 'v2' }, { readVersion: undefined }]) {
    assert.equal(workFile(position, item, { ...proof, ...change }), 'original');
  }
  for (const facts of [[{ ...content, kind: 'recap' }], [{ ...content, evidence: ['wrong'] }], [content, { ...content, text: '冲突' }]]) {
    assert.equal(workFile(position, { ...win, facts }, proof), 'original');
  }
});
