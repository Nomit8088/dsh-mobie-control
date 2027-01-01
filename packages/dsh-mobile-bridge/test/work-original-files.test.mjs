import assert from 'node:assert/strict';
import { linkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { DEFAULT_LIMITS } from '@dsh-mobile/protocol';
import { sha256Hex } from '../src/platform-http.ts';
import { originalFileFixture } from './support/work-original-files.mjs';

const consent = '制作全国表。允许核验本次交付的「全国.csv」用于查重。';
const records = consent.replace('查重', '检查记录核对');
const both = '制作全国表和报告。允许核验本次交付的「全国.csv」和「报告.md」用于查重和提取结论。';
const csv = (text = '订单号,门店\n01,南\n02,东\n') => ({ name: '全国.csv', text });
const report = (text = '# 分析\n结论：本月销量增长。') => ({ name: '报告.md', text });

test('full UTF-8 CSV counts only subsequent order IDs, including the last record, with no raw data returned', async t => {
  const table = csv('\ufeff门店,订单号\r\n"华,东",01\r\n"南""区",1\r\n"跨\n行",01\r\n北,1');
  const f = originalFileFixture(t, {}, consent, [table]);
  const reply = await f.read(f.args);
  assert.deepEqual(reply.result, { kind: 'duplicates', rows: 4, duplicates: 2 });
  assert.equal(reply.files[0].sha256, sha256Hex(table.text));
  assert.doesNotMatch(JSON.stringify(reply), /华,东|门店|制作全国表|original-files-/u);
  const clean = originalFileFixture(t, {}, consent, [csv()]);
  assert.deepEqual((await clean.read(clean.args)).result, { kind: 'duplicates', rows: 2, duplicates: 0 });
});

test('records absence is confined to a complete original manifest and a dedicated purpose', async t => {
  const f = originalFileFixture(t, {}, records, [csv()]);
  const args = { ...f.args, purpose: 'records' };
  assert.deepEqual((await f.read(args)).result, { kind: 'records', scope: 'presented', count: 0 });
  await assert.rejects(f.read(f.args), { code: 'permission/denied' });
  for (const entries of [[csv(), report()], [csv('订单号,检查记录\n01,不全')]]) {
    const other = originalFileFixture(t, {}, records, entries);
    await assert.rejects(other.read({ ...other.args, purpose: 'records' }));
  }
});

test('preserves present order, hashes the explicit conclusion and rechecks the target across reads', async t => {
  const f = originalFileFixture(t, {}, both, [report(), csv()]);
  const first = await f.read({ ...f.args, purpose: 'list' });
  f.scope.connectionId = 'another';
  const args = { ...f.args, purpose: 'conclusion' };
  const reply = await f.read(args);
  assert.deepEqual(first.files, reply.files);
  assert.deepEqual(reply.files.map(f => f.name), ['报告.md', '全国.csv']);
  assert.deepEqual(reply.result, { kind: 'conclusion', digest: sha256Hex('本月销量增长。') });
  assert.doesNotMatch(JSON.stringify(reply), /本月销量|门店/u);
  writeFileSync(join(f.root, '全国.csv'), csv().text.replace('东', '西'));
  assert.notEqual((await f.read(args)).files[1].sha256, first.files[1].sha256);
  for (const text of ['报告摘要', '结论：一\n结论：二', '结论：待定', '```\n结论：伪造\n```']) {
    writeFileSync(join(f.root, '报告.md'), text);
    await assert.rejects(f.read(args), { code: 'file/conflict' });
  }
});

test('incomplete data, ambiguous key, unsupported bytes and limits never establish zero', async t => {
  const f = originalFileFixture(t, {}, consent, [csv()]);
  for (const body of ['订单号,金额\n1,9\n2', '订单号,订单编号\n1,2', '订单号\n', '商品名\nA', '订单号,金额\n,8',
    '订单号\nA\nA\n"B', '订单号\n"A"x', '订单号\nA\n\n', '订单号\n=A1', Buffer.from([0xff]),
    '订单号\nA\n' + 'B\n'.repeat(DEFAULT_LIMITS.fileReadChunkBytes / 2)]) {
    writeFileSync(join(f.root, '全国.csv'), body);
    await assert.rejects(f.read(f.args));
  }
});

test('no byte access for quotes, partial grants, foreign attempts, reopened sessions or unflushed evidence', async t => {
  for (const instruction of [`示例：${consent}`, `「${consent}」`, `${consent}撤销授权。`, '生成全国表。', consent.replace('全国.csv', '别名.csv')]) {
    const f = originalFileFixture(t, {}, instruction, [csv()]);
    let count = 0;
    f.fs.readByteRange = async () => { count++; return Buffer.alloc(0); };
    await assert.rejects(f.read(f.args), { code: 'permission/denied' });
    assert.equal(count, 0);
  }
  const f = originalFileFixture(t, {}, consent, [csv()]);
  let count = 0;
  f.fs.readByteRange = async () => { count++; return Buffer.alloc(0); };
  for (const change of [{ attemptId: 'foreign' }, { runId: '0'.repeat(64) }, { revision: 1 }, { instructionDigest: '1'.repeat(64) },
    { seq: 8 }, { path: '全国.csv' }, { sessionId: 'another' }, { purpose: 'records' }]) await assert.rejects(f.read({ ...f.args, ...change }));
  await assert.rejects(f.read(f.args, () => false));
  f.scope.workDetailClient = false;
  await assert.rejects(f.read(f.args));
  f.scope.workDetailClient = true;
  f.deps.flush = async () => false;
  await assert.rejects(f.read(f.args));
  f.deps.flush = async () => true;
  f.events.push({ seq: f.events.length, type: 'turn/start', data: { turn: 2 } });
  await assert.rejects(f.read(f.args));
  assert.equal(count, 0);
});

test('same-version provider substitution, hard links and revocation during reads discard the whole result', async t => {
  const f = originalFileFixture(t, {}, consent, [csv()]);
  const read = f.fs.readByteRange;
  let permitted = true;
  f.fs.readByteRange = async (...args) => { permitted = false; return read(...args); };
  await assert.rejects(f.read(f.args, () => permitted), { code: 'permission/denied' });
  f.fs.readByteRange = async () => Buffer.from(csv().text.replace('东', '西'));
  await assert.rejects(f.read(f.args), { code: 'file/conflict' });
  f.fs.readByteRange = read;
  linkSync(join(f.root, '全国.csv'), join(f.root, 'alias.csv'));
  await assert.rejects(f.read(f.args), { code: 'file/conflict' });
});
